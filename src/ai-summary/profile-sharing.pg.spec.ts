import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import { commandIntent, r3Describe, r3Fixture } from '../../test/r3-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { SqlClock } from './clock';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';

const profileForm = {
  name: 'Shared fixture',
  route: {
    provider: 'openai-compatible',
    model: 'shared-fixture-model',
    baseUrl: 'https://llm.example.invalid/v1',
    authMode: 'bearer',
  },
  transportMode: 'direct',
  apiKey: { operation: 'replace', value: 'synthetic-shared-profile-key' },
};

r3Describe('AI profile sharing on isolated PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let service: AiSummaryService;
  let owner: AuthUserExtended;
  let provider: AuthUserExtended;
  let boardId: string;

  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  beforeEach(async () => {
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM auth_sessions; DELETE FROM users',
    );
    const config = testConfig({
      ai: { summary: { ...syntheticAiSummary(), default: null } },
    });
    service = new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      config,
    );
    owner = await f.user('google');
    provider = await f.user('github');
    boardId = (await nonemptyAiBoard(f, owner, 'closed')).id;
  });
  afterAll(async () => {
    await f?.close();
  });

  const request = () =>
    service.requestSharing(owner, boardId, { profileOwnerId: provider.sub });
  const createProfile = () =>
    service.profiles.write(provider, { ...profileForm, type: 'generative' });
  type Profile = Awaited<ReturnType<typeof createProfile>>['profile'];
  const approval = (profile: Profile, limit: number) => ({
    profileId: profile.id,
    expectedProfileRevision: profile.revision,
    limit,
  });
  async function grantTo(
    profile: Profile,
    limit: number,
    requester = owner,
    board = boardId,
    profileOwner = provider,
  ) {
    const {
      sharing: { id },
    } = await service.requestSharing(requester, board, {
      profileOwnerId: profileOwner.sub,
    });
    await service.sharing.accept(profileOwner, id, approval(profile, limit));
    return id;
  }
  async function approve(limit = 1) {
    const { profile } = await createProfile();
    return { grantId: await grantTo(profile, limit), profile };
  }
  async function preview(id: string, grantId: string, actor = owner) {
    const intent = commandIntent();
    const result = await service.preview(actor, id, {
      ...intent,
      selection: { source: 'shared', grantId },
    });
    return {
      result,
      input: { ...intent, previewToken: result.previewToken, confirmed: true },
    };
  }
  const remaining = async () =>
    (await service.sharing.inbox(owner)).outgoing[0].remaining;
  async function usage() {
    return (
      await f.observer.query<{ state: string }>(
        'SELECT state FROM ai_profile_usage ORDER BY state',
      )
    ).rows.map((row) => row.state);
  }
  function worker() {
    return new AiSummaryWorker(service, {
      preflight: jest.fn().mockResolvedValue(undefined),
      execute: jest
        .fn()
        .mockResolvedValue({ kind: 'success', text: 'SYNTHETIC RESULT' }),
    });
  }
  async function waitForBlockedTransactions(pid: number, expected: number) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { rows } = await f.observer.query<{ count: number }>(
        `WITH RECURSIVE blocked(pid) AS (
           SELECT $1::int
           UNION
           SELECT activity.pid FROM pg_stat_activity activity JOIN blocked
             ON blocked.pid=ANY(pg_blocking_pids(activity.pid))
           WHERE activity.datname=current_database()
         ) SELECT count(*)::int AS count FROM blocked WHERE pid<>$1`,
        [pid],
      );
      if (rows[0].count >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Expected ${expected} transactions waiting on PostgreSQL`);
  }

  it('only presents participating candidates and grants no board access to an external profile owner', async () => {
    const member = await f.user('google');
    await f.boards.roleSet(boardId, member.sub, 'moderator', 'public');
    expect(await service.sharingRecipients(owner, boardId)).toEqual({
      recipients: [{ id: member.sub, name: member.name }],
    });
    await expect(service.sharingRecipients(member, boardId)).rejects.toThrow(
      'AI_OWNER_REQUIRED',
    );
    const initial = await service.read(owner, boardId);
    expect(initial.capabilities.canRequestSharedProfile).toBe(true);
    expect(initial.routeOptions?.system.route).toBeNull();
    const [first, repeat] = await Promise.all([request(), request()]);
    expect(first).toEqual(repeat);
    const inbox = await service.sharing.inbox(provider);
    expect(inbox).toEqual({
      incoming: [first.sharing],
      outgoing: [],
      pendingIncomingCount: 1,
    });
    expect(Object.keys(first.sharing).sort()).toEqual([
      'id',
      'operation',
      'profileOwner',
      'profileType',
      'requester',
      'status',
    ]);
    expect(JSON.stringify(inbox)).not.toContain(boardId);
    await expect(
      service.sharing.decide(member, first.sharing.id, {}, 'decline'),
    ).rejects.toThrow('AI_SHARING_NOT_FOUND');
    await expect(
      service.sharing.decide(provider, first.sharing.id, {}, 'decline'),
    ).resolves.toMatchObject({ sharing: { status: 'declined' } });
    expect((await service.sharing.inbox(provider)).pendingIncomingCount).toBe(
      0,
    );
  });

  it('reserves one slot on concurrent boards, replays a command and returns a pre-send cancellation', async () => {
    const second = (await nonemptyAiBoard(f, owner, 'closed')).id;
    const { grantId } = await approve();
    const [one, two] = await Promise.all([
      preview(boardId, grantId),
      preview(second, grantId),
    ]);
    expect(one.result).toMatchObject({
      profileName: profileForm.name,
      remaining: 1,
      route: {
        model: profileForm.route.model,
        recipient: { origin: 'https://llm.example.invalid' },
      },
    });
    expect(JSON.stringify(one.result)).not.toContain(profileForm.apiKey.value);
    const branches = [
      { id: boardId, input: one.input },
      { id: second, input: two.input },
    ];
    const queued = await Promise.allSettled(
      branches.map(({ id, input }) => service.enqueue(owner, id, input)),
    );
    const acceptedIndex = queued.findIndex(
      (value) => value.status === 'fulfilled',
    );
    expect(acceptedIndex).toBeGreaterThanOrEqual(0);
    const rejected = queued[1 - acceptedIndex];
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { message: 'AI_SHARING_LIMIT_EXCEEDED' },
    });
    const accepted = branches[acceptedIndex];
    const replay = await service.enqueue(owner, accepted.id, accepted.input);
    expect(replay.replayed).toBe(true);
    expect(await usage()).toEqual(['reserved']);
    expect(await remaining()).toBe(0);
    expect((await service.sharing.inbox(owner)).outgoing[0]).toMatchObject({
      used: 0,
      remaining: 0,
      limit: 1,
    });
    expect((await service.sharing.inbox(provider)).incoming[0]).toMatchObject({
      used: 0,
      remaining: 0,
      limit: 1,
    });
    await service.cancel(
      owner,
      accepted.id,
      replay.receipt.jobId,
      commandIntent(),
    );
    expect(await usage()).toEqual(['released']);
    expect(await remaining()).toBe(1);
  });

  it('shows the approved profile identity and consumed usage to the appropriate parties', async () => {
    const outsider = await f.user('google');
    const { profile: sameName } = await createProfile();
    const model = 'second-fixture-model';
    const { profile } = await service.profiles.write(provider, {
      ...profileForm,
      type: 'generative',
      route: { ...profileForm.route, model },
    });
    expect(profile.name).toBe(sameName.name);
    expect(profile.id).not.toBe(sameName.id);
    const {
      sharing: { id },
    } = await request();
    await service.sharing.accept(provider, id, {
      profileId: profile.id,
      expectedProfileRevision: profile.revision,
      limit: 1,
    });
    const shared = {
      id,
      status: 'accepted',
      operation: 'summary',
      profileType: 'generative',
      requester: { id: owner.sub, name: owner.name },
      profileOwner: { id: provider.sub, name: provider.name },
      profileName: profile.name,
      profileId: profile.id,
      used: 0,
      remaining: 1,
      limit: 1,
    };
    expect((await service.sharing.inbox(provider)).incoming).toEqual([shared]);
    expect((await service.sharing.inbox(owner)).outgoing).toEqual([
      { ...shared, provider: profileForm.route.provider, model },
    ]);
    expect(await service.sharing.inbox(outsider)).toEqual({
      incoming: [],
      outgoing: [],
      pendingIncomingCount: 0,
    });
    const settings = syntheticAiSummary();
    const withChangedBinding = new AiSummaryService(
      service.repo,
      f.sessions,
      testConfig({
        ai: {
          summary: {
            ...settings,
            encryption: {
              ...settings.encryption,
              identityKey: Buffer.alloc(32, 7).toString('base64'),
            },
          },
        },
      }),
    );
    expect((await withChangedBinding.sharing.inbox(owner)).outgoing).toEqual([
      shared,
    ]);
    await service.enqueue(owner, boardId, (await preview(boardId, id)).input);
    const w = worker();
    expect(await w.intent((await w.prepare())!)).not.toBeNull();
    const exhausted = { ...shared, used: 1, remaining: 0 };
    expect((await service.sharing.inbox(provider)).incoming).toEqual([
      exhausted,
    ]);
    expect((await service.sharing.inbox(owner)).outgoing).toEqual([exhausted]);
  });

  it('projects metadata from an approved legacy profile', async () => {
    await service.profilePut(provider, {
      expectedRevision: '0',
      route: profileForm.route,
      transportMode: profileForm.transportMode,
      apiKey: profileForm.apiKey,
    });
    const [legacy] = (await service.profiles.read(provider)).profiles;
    const { sharing } = await request();
    await service.sharing.accept(provider, sharing.id, {
      profileId: legacy.id,
      expectedProfileRevision: legacy.revision,
      limit: 2,
    });
    expect((await service.sharing.inbox(owner)).outgoing).toMatchObject([
      {
        provider: profileForm.route.provider,
        model: profileForm.route.model,
        used: 0,
      },
    ]);
    expect((await service.sharing.inbox(provider)).incoming).toMatchObject([
      { profileId: legacy.id, used: 0 },
    ]);
  });

  it('pools repeat approvals by profile and recipient and revokes every grant in that group', async () => {
    const second = (await nonemptyAiBoard(f, owner, 'closed')).id;
    const { grantId: first, profile } = await approve();
    const next = await grantTo(profile, 2);
    const { profile: sameName } = await createProfile();
    const otherProfileGrant = await grantTo(sameName, 4);
    const otherRecipient = await f.user('google');
    const otherBoard = (await nonemptyAiBoard(f, otherRecipient, 'closed')).id;
    const otherRecipientGrant = await grantTo(
      profile,
      5,
      otherRecipient,
      otherBoard,
    );
    const otherProvider = await f.user('github');
    const { profile: otherProvidersProfile } = await service.profiles.write(
      otherProvider,
      { ...profileForm, type: 'generative' },
    );
    const otherProviderGrant = await grantTo(
      otherProvidersProfile,
      6,
      owner,
      boardId,
      otherProvider,
    );

    const options = async () =>
      (await service.read(owner, boardId)).routeOptions?.sharedProfiles;
    const aggregated = (await options())!.find(
      (choice) => choice.profileId === profile.id,
    )!;
    expect(await options()).toHaveLength(3);
    expect(aggregated.remaining).toBe(3);
    expect((await preview(boardId, first)).result.remaining).toBe(3);
    await service.enqueue(
      owner,
      boardId,
      (await preview(boardId, first)).input,
    );
    const w = worker();
    await w.finish((await w.intent((await w.prepare())!))!, {
      kind: 'success',
      text: 'Completed using the first grant',
    });
    await service.enqueue(owner, second, (await preview(second, next)).input);

    const totals = {
      status: 'accepted',
      profileId: profile.id,
      limit: 3,
      used: 1,
      remaining: 1,
    };
    const ownerWithUsage = (
      await service.sharing.inbox(provider)
    ).incoming.filter(
      (row) =>
        row.requester.id === owner.sub &&
        'profileId' in row &&
        row.profileId === profile.id,
    );
    const recipientWithUsage = (
      await service.sharing.inbox(owner)
    ).outgoing.filter(
      (row) => 'profileId' in row && row.profileId === profile.id,
    );
    expect(ownerWithUsage).toMatchObject([totals]);
    expect(recipientWithUsage).toMatchObject([totals]);
    expect(
      (await options())!.find((choice) => choice.profileId === profile.id),
    ).toMatchObject({
      available: true,
      grantId: next,
      remaining: 1,
    });
    await expect(preview(boardId, first)).rejects.toThrow(
      'AI_SHARING_LIMIT_EXCEEDED',
    );
    expect((await preview(boardId, next)).result.remaining).toBe(1);
    await expect(
      service.sharing.decide(otherProvider, next, {}, 'revoke'),
    ).rejects.toThrow('AI_SHARING_NOT_FOUND');

    const { sharing: pending } = await request();
    await service.sharing.decide(provider, next, {}, 'revoke');
    expect(await w.prepare()).toBeNull();
    expect(await usage()).toEqual(['consumed', 'released']);
    expect((await service.read(owner, second)).lastJobOutcome).toMatchObject({
      errorCode: 'AI_SHARING_UNAVAILABLE',
    });
    const revoked = (await service.sharing.inbox(owner)).outgoing.filter(
      (row) => row.status === 'revoked',
    );
    expect(revoked.map((row) => row.id).sort()).toEqual([first, next].sort());
    expect((await options())!.map(({ grantId }) => grantId).sort()).toEqual(
      [otherProfileGrant, otherProviderGrant].sort(),
    );
    expect(
      (await preview(otherBoard, otherRecipientGrant, otherRecipient)).result
        .remaining,
    ).toBe(5);
    expect((await service.sharing.inbox(provider)).pendingIncomingCount).toBe(
      1,
    );

    await service.sharing.accept(provider, pending.id, approval(profile, 7));
    await service.sharing.decide(provider, next, {}, 'revoke');
    expect((await preview(boardId, pending.id)).result.remaining).toBe(7);
    expect(await usage()).toEqual(['consumed', 'released']);
  });

  it.each(['accept', 'revoke'] as const)(
    'orders concurrent approval and group revoke when %s reaches the lock first',
    async (firstToLock) => {
      const { grantId, profile } = await approve();
      const { sharing: pending } = await request();
      const blocker = await f.pool.connect();
      const accept = () =>
        service.sharing.accept(provider, pending.id, approval(profile, 2));
      const revoke = () =>
        service.sharing.decide(provider, grantId, {}, 'revoke');
      const operations =
        firstToLock === 'accept' ? [accept, revoke] : [revoke, accept];
      const results: Promise<PromiseSettledResult<unknown>[]>[] = [];
      try {
        await blocker.query('BEGIN');
        const { rows } = await blocker.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        await service.repo.profile(blocker, provider.sub);
        for (const operation of operations) {
          results.push(Promise.allSettled([operation()]));
          await waitForBlockedTransactions(rows[0].pid, results.length);
        }
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.all(results);
      }
      expect(
        (await Promise.all(results)).flat().map((result) => result.status),
      ).toEqual(['fulfilled', 'fulfilled']);
      const accepted = (await service.sharing.inbox(owner)).outgoing.filter(
        (row) => row.status === 'accepted',
      );
      expect(accepted).toMatchObject(
        firstToLock === 'accept'
          ? []
          : [{ id: pending.id, limit: 2, remaining: 2 }],
      );
    },
  );

  it.each([
    ['enqueue', 'revoke'],
    ['enqueue', 'launch'],
    ['intent', 'revoke'],
    ['intent', 'launch'],
  ] as const)(
    'orders %s on a sibling grant with group revoke when %s reaches the lock first',
    async (operation, firstToLock) => {
      const { grantId, profile } = await approve();
      const sibling = await grantTo(profile, 1);
      const { input } = await preview(boardId, sibling);
      const w = worker();
      let prepared: Awaited<ReturnType<typeof w.prepare>> = null;
      if (operation === 'intent') {
        await service.enqueue(owner, boardId, input);
        prepared = await w.prepare();
        expect(prepared).not.toBeNull();
      }
      const launch = () =>
        prepared ? w.intent(prepared) : service.enqueue(owner, boardId, input);
      const revoke = () =>
        service.sharing.decide(provider, grantId, {}, 'revoke');
      const blocker = await f.pool.connect();
      const results: Promise<PromiseSettledResult<unknown>[]>[] = [];
      try {
        await blocker.query('BEGIN');
        const { rows } = await blocker.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        await blocker.query(
          'SELECT id FROM ai_profile_sharing WHERE id=$1 FOR UPDATE',
          [sibling],
        );
        for (const action of firstToLock === 'revoke'
          ? [revoke, launch]
          : [launch, revoke]) {
          results.push(Promise.allSettled([action()]));
          await waitForBlockedTransactions(rows[0].pid, results.length);
        }
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.all(results);
      }
      const outcomes = (await Promise.all(results)).flat();
      const [revoked, launched] =
        firstToLock === 'revoke' ? outcomes : outcomes.reverse();
      expect(revoked.status).toBe('fulfilled');
      if (firstToLock === 'launch') {
        expect(launched).toMatchObject({
          status: 'fulfilled',
          value: expect.any(Object) as unknown,
        });
        expect(await usage()).toEqual([
          operation === 'intent' ? 'consumed' : 'reserved',
        ]);
      } else if (operation === 'intent') {
        expect(launched).toEqual({ status: 'fulfilled', value: null });
        expect(await usage()).toEqual(['released']);
      } else {
        expect(launched).toMatchObject({
          status: 'rejected',
          reason: { message: 'AI_SHARING_UNAVAILABLE' },
        });
        expect(await usage()).toEqual([]);
      }
      expect(await w.prepare()).toBeNull();
      if (firstToLock === 'launch' && operation === 'enqueue') {
        expect(await usage()).toEqual(['released']);
      }
      expect(
        (await service.read(owner, boardId)).routeOptions?.sharedProfiles,
      ).toEqual([]);
    },
  );

  it('keeps approval on rename, invalidates a changed key, and returns a reservation before intent', async () => {
    const { grantId, profile } = await approve();
    await grantTo(profile, 2);
    const preparedPreview = await preview(boardId, grantId);
    const renamed = (
      await service.profiles.write(
        provider,
        {
          ...profileForm,
          name: 'Renamed',
          expectedRevision: profile.revision,
          apiKey: { operation: 'keep' },
        },
        profile.id,
      )
    ).profile;
    expect(
      (await service.read(owner, boardId)).routeOptions?.sharedProfiles,
    ).toMatchObject([
      { profileName: 'Renamed', available: true, remaining: 3 },
    ]);
    await service.enqueue(owner, boardId, preparedPreview.input);
    const w = worker();
    const prepared = await w.prepare();
    expect(prepared).not.toBeNull();
    await service.profiles.write(
      provider,
      {
        ...profileForm,
        name: 'Reconfigured',
        expectedRevision: renamed.revision,
        apiKey: { operation: 'replace', value: 'different-synthetic-key' },
      },
      profile.id,
    );
    expect(await w.intent(prepared!)).toBeNull();
    expect((await service.sharing.inbox(owner)).outgoing).toMatchObject([
      { status: 'invalidated', remaining: 2, profileName: profileForm.name },
      { status: 'invalidated', remaining: 1, profileName: profileForm.name },
    ]);
    expect(await usage()).toEqual(['released']);
  });

  it('preserves a committed charge, blocks retries after revoke and accepts a result already sent', async () => {
    const second = (await nonemptyAiBoard(f, owner, 'closed')).id;
    const { grantId } = await approve(2);
    const w = worker();
    await service.enqueue(
      owner,
      boardId,
      (await preview(boardId, grantId)).input,
    );
    const first = await w.intent((await w.prepare())!);
    expect(first?.credentials.apiKey).toBe(profileForm.apiKey.value);
    const retry = {
      kind: 'definiteRetry' as const,
      notBefore: new Date().toISOString(),
      code: 'AI_UPSTREAM_TEMPORARY',
    };
    await w.finish(first!, retry);
    await service.enqueue(
      owner,
      second,
      (await preview(second, grantId)).input,
    );
    const secondPermit = await w.intent((await w.prepare())!);
    expect(secondPermit).not.toBeNull();
    await service.sharing.decide(provider, grantId, {}, 'revoke');
    expect(
      await w.finish(secondPermit!, {
        kind: 'success',
        text: 'Synthetic result after revoke',
      }),
    ).toBe(true);
    await f.pool.query(
      'UPDATE ai_summary_jobs SET next_attempt_at=clock_timestamp() WHERE board_id=$1',
      [boardId],
    );
    expect(await w.prepare()).toBeNull();
    expect(await usage()).toEqual(['consumed', 'consumed']);
    expect((await service.read(owner, second)).savedResult?.state).toBe(
      'complete',
    );
    expect((await service.read(owner, boardId)).lastJobOutcome).toMatchObject({
      errorCode: 'AI_SHARING_UNAVAILABLE',
    });
    await f.pool.query('DELETE FROM boards WHERE id=$1 OR id=$2', [
      boardId,
      second,
    ]);
    expect(await usage()).toEqual(['consumed', 'consumed']);
  });
});
