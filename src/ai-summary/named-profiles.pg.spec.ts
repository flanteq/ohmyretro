import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import {
  commandIntent,
  gate,
  r3Describe,
  r3Fixture,
} from '../../test/r3-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { CatalogService } from './catalog.service';
import type { CatalogExecutor } from './catalog.types';
import { SqlClock } from './clock';
import type { JobRow, ProfileRow } from './types';

const route = {
  provider: 'openai-compatible',
  baseUrl: 'https://llm.example.invalid/v1',
  authMode: 'bearer',
};
const fixtureAi = syntheticAiSummary();
const config = testConfig({
  ai: {
    summary: {
      ...fixtureAi,
      egress: {
        ...fixtureAi.egress,
        rules: [
          ...fixtureAi.egress.rules,
          ...['openai', 'anthropic'].map((provider) => ({
            ...fixtureAi.egress.rules[0],
            id: provider,
            endpointOrigin: `https://api.${provider}.com`,
          })),
          {
            ...fixtureAi.egress.rules[0],
            id: 'cloudflare',
            endpointOrigin: 'https://api.cloudflare.com',
            basePath: '/client/v4/accounts/synthetic/ai/run',
          },
        ],
      },
    },
  },
});

function form(name: string, model = name, key = 'synthetic-personal-key') {
  return {
    name,
    route: { ...route, model },
    transportMode: 'direct',
    apiKey: { operation: 'replace', value: key },
  };
}

function keepForm(name: string, model = name) {
  return { ...form(name, model), apiKey: { operation: 'keep' } };
}

r3Describe('Named AI profiles on isolated PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended;
  let service: AiSummaryService;
  const create = async (name: string, model = name, key?: string) =>
    (
      await service.profiles.write(owner, {
        ...form(name, model, key),
        type: 'generative',
      })
    ).profile;
  const selected = (profileId: string) => ({
    source: 'profile' as const,
    profileId,
  });
  const profileIntent = async (boardId: string, profileId: string) => {
    const command = commandIntent();
    const preview = await service.preview(owner, boardId, {
      ...command,
      selection: selected(profileId),
    });
    const input = {
      ...command,
      previewToken: preview.previewToken,
      confirmed: true,
    };
    return { preview, input };
  };
  const job = async (id: string) =>
    (
      await fixture.observer.query<JobRow>(
        'SELECT * FROM ai_summary_jobs WHERE id=$1',
        [id],
      )
    ).rows[0];
  const worker = () =>
    new AiSummaryWorker(service, {
      preflight: jest.fn().mockResolvedValue(undefined),
      execute: jest
        .fn()
        .mockResolvedValue({ kind: 'success', text: 'SYNTHETIC RESULT' }),
    });

  beforeAll(async () => {
    fixture = await r3Fixture();
    service = new AiSummaryService(
      new AiSummaryRepository(fixture.pool, new SqlClock()),
      fixture.sessions,
      config,
    );
  }, 30000);
  beforeEach(async () => {
    await fixture.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await fixture.user('google');
  });
  afterAll(async () => {
    await fixture?.close();
  });

  it('serializes first creation and default CAS, preserves route revisions, and leaves no replacement on delete', async () => {
    const [one, two] = await Promise.all([create('One'), create('Two')]);
    const initiallyDefault = one.isDefault ? one : two;
    const replacement = one.isDefault ? two : one;
    expect([one, two].filter((profile) => profile.isDefault)).toHaveLength(1);
    const promote = () =>
      service.profiles.change(
        owner,
        replacement.id,
        { expectedRevision: replacement.revision },
        false,
      );
    const outcomes = await Promise.allSettled([promote(), promote()]);
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejection = outcomes.find((outcome) => outcome.status === 'rejected');
    const reason: unknown = rejection?.reason;
    expect(reason).toMatchObject({ message: 'AI_PROFILE_VERSION_CONFLICT' });
    const saved = await service.profiles.read(owner);
    expect(saved.profiles).toEqual([
      expect.objectContaining({
        id: replacement.id,
        isDefault: true,
        revision: '2',
        routeRevision: '1',
      }),
      expect.objectContaining({
        id: initiallyDefault.id,
        isDefault: false,
        revision: '2',
        routeRevision: '1',
      }),
    ]);
    expect(JSON.stringify(saved)).not.toContain('synthetic-personal-key');
    await expect(
      service.profiles.change(
        owner,
        replacement.id,
        { expectedRevision: '2' },
        true,
      ),
    ).resolves.toEqual({ deletedId: replacement.id });
    const third = await create('Third');
    expect(third.isDefault).toBe(false);
    expect(
      (await service.profiles.read(owner)).profiles.every(
        (profile) => !profile.isDefault,
      ),
    ).toBe(true);
  });

  it('updates and clears the default in a profile edit without rewriting ciphertext or incrementing route revisions for default-only changes', async () => {
    const first = await create('First');
    const second = await create('Second');
    const ciphertext = async () =>
      (
        await fixture.observer.query<
          Pick<ProfileRow, 'secret_envelope' | 'credential_generation'>
        >(
          'SELECT secret_envelope,credential_generation FROM user_ai_named_profiles WHERE user_id=$1 ORDER BY id',
          [owner.sub],
        )
      ).rows;
    const originalKeys = await ciphertext();

    await expect(
      service.profiles.write(
        owner,
        {
          ...keepForm('First renamed', 'First'),
          expectedRevision: first.revision,
        },
        first.id,
      ),
    ).resolves.toMatchObject({
      profile: { isDefault: true, revision: '2', routeRevision: '1' },
    });
    const promote = {
      ...keepForm('Second', 'Updated model'),
      expectedRevision: second.revision,
      isDefault: true,
    };
    const { profile: promoted } = await service.profiles.write(
      owner,
      promote,
      second.id,
    );
    expect(promoted).toMatchObject({
      route: { model: 'Updated model' },
      isDefault: true,
      revision: '2',
      routeRevision: '2',
    });
    expect((await service.profiles.read(owner)).profiles).toMatchObject([
      { id: second.id, isDefault: true, revision: '2', routeRevision: '2' },
      { id: first.id, isDefault: false, revision: '3', routeRevision: '1' },
    ]);

    const clear = {
      ...promote,
      expectedRevision: promoted.revision,
      isDefault: false,
    };
    await expect(
      service.profiles.write(
        owner,
        { ...clear, expectedRevision: second.revision },
        second.id,
      ),
    ).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
    await expect(
      service.profiles.write(owner, clear, second.id),
    ).resolves.toMatchObject({
      profile: { isDefault: false, revision: '3', routeRevision: '2' },
    });
    await expect(
      service.profiles.write(
        owner,
        { ...clear, expectedRevision: '3' },
        second.id,
      ),
    ).resolves.toMatchObject({
      profile: { isDefault: false, revision: '3', routeRevision: '2' },
    });
    expect((await service.profiles.read(owner)).profiles).toMatchObject([
      { id: first.id, isDefault: false, revision: '3', routeRevision: '1' },
      { id: second.id, isDefault: false, revision: '3', routeRevision: '2' },
    ]);
    expect(await ciphertext()).toEqual(originalKeys);
  });

  it('serializes concurrent default edits and scopes default changes to the current owner', async () => {
    const first = await create('First');
    const second = await create('Second');
    const otherOwner = await fixture.user('google');
    const foreign = await service.profiles.write(otherOwner, {
      ...form('Other'),
      type: 'generative',
    });
    const promote = () =>
      service.profiles.write(
        owner,
        {
          ...keepForm('Second'),
          expectedRevision: second.revision,
          isDefault: true,
        },
        second.id,
      );
    const outcomes = await Promise.allSettled([promote(), promote()]);
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    const reason: unknown = outcomes.find(
      (outcome) => outcome.status === 'rejected',
    )?.reason;
    expect(reason).toMatchObject({ message: 'AI_PROFILE_VERSION_CONFLICT' });
    await expect(
      service.profiles.write(
        otherOwner,
        { ...keepForm('First'), expectedRevision: '2', isDefault: true },
        first.id,
      ),
    ).rejects.toThrow('AI_PROFILE_NOT_FOUND');
    expect((await service.profiles.read(owner)).profiles).toMatchObject([
      { id: second.id, isDefault: true, revision: '2', routeRevision: '1' },
      { id: first.id, isDefault: false, revision: '2', routeRevision: '1' },
    ]);
    expect((await service.profiles.read(otherOwner)).profiles).toEqual([
      foreign.profile,
    ]);
  });

  it('rejects invalid toggles and rolls back both profile updates if the edit transaction fails', async () => {
    await create('First');
    const second = await create('Second');
    const before = await service.profiles.read(owner);
    const edit = {
      ...keepForm('Second renamed', 'Second'),
      expectedRevision: second.revision,
    };
    for (const isDefault of [null, 'false', 0]) {
      expect(() =>
        service.profiles.write(owner, { ...edit, isDefault }, second.id),
      ).toThrow('VALIDATION_ERROR');
    }
    expect(() =>
      service.profiles.write(owner, {
        ...form('Third'),
        type: 'generative',
        isDefault: false,
      }),
    ).toThrow('VALIDATION_ERROR');
    await expect(
      service.profiles.write(
        owner,
        { ...edit, isDefault: true, apiKey: { operation: 'replace' } },
        second.id,
      ),
    ).rejects.toThrow('VALIDATION_ERROR');
    const finalCheck = jest
      .spyOn(fixture.sessions, 'final')
      .mockRejectedValueOnce(new Error('synthetic final fence failure'));
    try {
      await expect(
        service.profiles.write(owner, { ...edit, isDefault: true }, second.id),
      ).rejects.toThrow('synthetic final fence failure');
      expect(finalCheck).toHaveBeenCalledTimes(1);
    } finally {
      finalCheck.mockRestore();
    }
    expect(await service.profiles.read(owner)).toEqual(before);
  });

  it('toggles an imported profile without changing its backing singleton or key', async () => {
    const legacy = await service.profilePut(owner, {
      expectedRevision: '0',
      route: { ...route, model: 'legacy-model' },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'synthetic-legacy-key' },
    });
    const {
      profiles: [imported],
    } = await service.profiles.read(owner);
    const backingRow = async () =>
      (
        await fixture.observer.query<ProfileRow>(
          'SELECT * FROM user_ai_profiles WHERE user_id=$1',
          [owner.sub],
        )
      ).rows[0];
    const before = await backingRow();
    const edit = {
      ...keepForm(imported.name, 'legacy-model'),
      expectedRevision: imported.revision,
    };
    await expect(
      service.profiles.write(owner, { ...edit, isDefault: false }, imported.id),
    ).resolves.toMatchObject({
      profile: {
        isDefault: false,
        revision: '2',
        routeRevision: legacy.revision,
      },
    });
    await expect(
      service.profiles.write(
        owner,
        { ...edit, expectedRevision: '2', isDefault: true },
        imported.id,
      ),
    ).resolves.toMatchObject({
      profile: {
        isDefault: true,
        revision: '3',
        routeRevision: legacy.revision,
      },
    });
    expect(await backingRow()).toEqual(before);
    expect(await service.profileGet(owner)).toEqual(legacy);
  });

  it('uses the owner-approved frozen selection even if the default changes before enqueue or intent', async () => {
    const board = await nonemptyAiBoard(fixture, owner, 'closed');
    const one = await create('First', 'first-model', 'first-fixture-key');
    const two = await create('Second', 'second-model', 'second-fixture-key');
    const other = await fixture.user('google');
    await fixture.boards.roleSet(board.id, other.sub, 'moderator', 'public');
    const intent = await profileIntent(board.id, one.id);
    expect(intent.preview).toMatchObject({
      selection: selected(one.id),
      profileName: 'First',
      profileRevision: '1',
      route: { model: 'first-model', source: 'user_override' },
    });
    const switched = await service.profiles.write(
      owner,
      {
        ...keepForm('Second', 'second-model'),
        expectedRevision: two.revision,
        isDefault: true,
      },
      two.id,
    );
    expect(switched).toMatchObject({
      profile: { id: two.id, isDefault: true },
    });
    const ownerView = await service.read(owner, board.id);
    expect(ownerView.routeOptions).toMatchObject({
      defaultProfileId: two.id,
      profiles: [{ id: two.id }, { id: one.id }],
      system: { route: { source: 'server_default' }, errorCode: null },
    });
    expect(await service.read(other, board.id)).not.toHaveProperty(
      'routeOptions',
    );
    await expect(
      service.profiles.change(other, one.id, { expectedRevision: '1' }, true),
    ).rejects.toThrow('AI_PROFILE_NOT_FOUND');
    const accepted = await service.enqueue(owner, board.id, intent.input);
    const id = accepted.receipt.jobId;
    await expect(
      service.profiles.write(
        owner,
        {
          ...keepForm('First', 'first-model'),
          expectedRevision: '2',
          isDefault: true,
        },
        one.id,
      ),
    ).resolves.toMatchObject({
      profile: { isDefault: true, routeRevision: '1' },
    });
    expect(await job(id)).toMatchObject({
      profile_revision: '1',
      route_snapshot: { selection: selected(one.id), model: 'first-model' },
      route_source: 'user_override',
    });
    const engine = worker();
    const prepared = (await engine.prepare())!;
    expect(prepared.job.id).toBe(id);
    const permit = (await engine.intent(prepared))!;
    expect(permit.credentials.apiKey).toBe('first-fixture-key');
    expect(
      await engine.finish(permit, {
        kind: 'success',
        text: 'SYNTHETIC RESULT',
      }),
    ).toBe(true);
    expect((await job(id)).state).toBe('succeeded');
  });

  it.each(['edit', 'delete'])(
    'invalidates a prepared named job after profile %s before the send permit',
    async (operation) => {
      const profile = await create('Frozen');
      const board = await nonemptyAiBoard(fixture, owner, 'closed');
      const intent = await profileIntent(board.id, profile.id);
      const accepted = await service.enqueue(owner, board.id, intent.input);
      const engine = worker();
      const prepared = (await engine.prepare())!;
      if (operation === 'edit')
        await service.profiles.write(
          owner,
          { ...form('Frozen', 'different-model'), expectedRevision: '1' },
          profile.id,
        );
      else
        await service.profiles.change(
          owner,
          profile.id,
          { expectedRevision: '1' },
          true,
        );
      await expect(engine.intent(prepared)).resolves.toBeNull();
      expect(await job(accepted.receipt.jobId)).toMatchObject({
        state: 'failed',
        outcome_code: 'AI_ROUTE_CHANGED',
        attempt_count: 0,
      });
    },
  );

  it('rejects a stale explicit consent before enqueue without accepting a job', async () => {
    const profile = await create('Original');
    const board = await nonemptyAiBoard(fixture, owner, 'closed');
    const intent = await profileIntent(board.id, profile.id);
    await service.profiles.write(
      owner,
      { ...form('Original', 'new-model'), expectedRevision: '1' },
      profile.id,
    );
    await expect(
      service.enqueue(owner, board.id, intent.input),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
    expect(
      (
        await fixture.observer.query(
          'SELECT 1 FROM ai_summary_jobs WHERE board_id=$1',
          [board.id],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('lets a recorded send settle after deletion, but refuses a retry for the missing profile', async () => {
    const profile = await create('Running');
    const board = await nonemptyAiBoard(fixture, owner, 'closed');
    const intent = await profileIntent(board.id, profile.id);
    const accepted = await service.enqueue(owner, board.id, intent.input);
    const engine = worker();
    const permit = (await engine.intent((await engine.prepare())!))!;
    await service.profiles.change(
      owner,
      profile.id,
      { expectedRevision: '1' },
      true,
    );
    expect(await engine.heartbeat(permit)).toBe(true);
    expect(
      await engine.finish(permit, {
        kind: 'definiteRetry',
        code: 'AI_UPSTREAM_TEMPORARY',
        notBefore: new Date().toISOString(),
      }),
    ).toBe(true);
    expect((await job(accepted.receipt.jobId)).state).toBe('retry_wait');
    await service.read(owner, board.id);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      outcome_code: 'AI_ROUTE_CHANGED',
      attempt_count: 1,
    });
  });

  it('keeps explicit system and old no-selection envelopes distinct after legacy edits', async () => {
    const board = await nonemptyAiBoard(fixture, owner, 'closed');
    const old = await service.profilePut(owner, {
      expectedRevision: '0',
      route: { ...route, model: 'old-model' },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'legacy-fixture-key' },
    });
    const {
      profiles: [imported],
    } = await service.profiles.read(owner);
    expect(imported).toMatchObject({
      route: { model: 'old-model' },
      isDefault: true,
      keyConfigured: true,
    });
    const legacy = await service.preview(owner, board.id, commandIntent());
    expect(legacy).toMatchObject({
      route: { model: 'old-model', source: 'user_override' },
    });
    expect(legacy).not.toHaveProperty('selection');
    const command = commandIntent();
    const system = await service.preview(owner, board.id, {
      ...command,
      selection: { source: 'system' },
    });
    await service.profilePut(owner, { expectedRevision: old.revision }, true);
    expect((await service.profiles.read(owner)).profiles).toEqual([]);
    const accepted = await service.enqueue(owner, board.id, {
      ...command,
      previewToken: system.previewToken,
      confirmed: true,
    });
    const engine = worker();
    const permit = (await engine.intent((await engine.prepare())!))!;
    expect(permit.credentials.apiKey).toBe('synthetic-system-key');
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      route_snapshot: {
        selection: { source: 'system' },
        model: 'fixture-model',
      },
    });
    await engine.finish(permit, { kind: 'success', text: 'SYNTHETIC RESULT' });
  });

  it('pins standard provider URLs and keeps only the exact existing legacy Anthropic endpoint', async () => {
    const createFixed = (
      provider: string,
      authMode: string,
      baseUrl?: string,
    ) =>
      service.profiles.write(owner, {
        ...form(provider),
        type: 'generative',
        route: {
          provider,
          authMode,
          model: 'model',
          ...(baseUrl ? { baseUrl } : {}),
        },
      });
    await expect(createFixed('openai', 'bearer')).resolves.toMatchObject({
      profile: {
        route: { provider: 'openai', baseUrl: 'https://api.openai.com/v1' },
      },
    });
    await expect(createFixed('anthropic', 'api_key')).resolves.toMatchObject({
      profile: {
        route: {
          provider: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
        },
      },
    });
    await expect(
      createFixed('openai', 'bearer', route.baseUrl),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    await expect(
      createFixed('anthropic', 'api_key', route.baseUrl),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    await service.profilePut(owner, {
      expectedRevision: '0',
      route: {
        provider: 'anthropic',
        authMode: 'api_key',
        baseUrl: route.baseUrl,
        model: 'previous',
      },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'anthropic-fixture-key' },
    });
    const legacy = (await service.profiles.read(owner)).profiles.find(
      (profile) => profile.route.model === 'previous',
    )!;
    const edited = await service.profiles.write(
      owner,
      {
        ...form('Legacy'),
        apiKey: { operation: 'keep' },
        route: {
          provider: 'anthropic',
          authMode: 'api_key',
          model: 'renamed-model',
        },
        expectedRevision: legacy.revision,
      },
      legacy.id,
    );
    expect(edited.profile.route.baseUrl).toBe(route.baseUrl);
    expect((await service.profileGet(owner)).override).toMatchObject({
      baseUrl: route.baseUrl,
      model: 'renamed-model',
    });
  });

  it.each([
    { provider: 'openai', authMode: 'bearer' },
    { provider: 'anthropic', authMode: 'api_key' },
    {
      provider: 'cloudflare-workers-ai',
      authMode: 'bearer',
      accountId: 'synthetic',
    },
    route,
  ])(
    'requires a new key when creating $provider with $authMode',
    async (protectedRoute) => {
      const draft = {
        ...form('Protected'),
        type: 'generative',
        route: protectedRoute,
      };
      for (const apiKey of [
        { operation: 'remove' },
        { operation: 'replace', value: '' },
        { operation: 'replace', value: ' \t\u00a0' },
      ]) {
        await expect(
          service.profiles.write(owner, { ...draft, apiKey }),
        ).rejects.toThrow('AI_PROFILE_KEY_REQUIRED');
      }
      expect((await service.profiles.read(owner)).profiles).toEqual([]);
    },
  );

  it('requires a replacement key for a protected provider change and preserves its exact bytes', async () => {
    const { profile: original } = await service.profiles.write(owner, {
      ...form('Anthropic'),
      type: 'generative',
      route: { provider: 'anthropic', authMode: 'api_key', model: 'first' },
    });
    const stored = async () =>
      (
        await fixture.observer.query<ProfileRow>(
          'SELECT *, id AS profile_id FROM user_ai_named_profiles WHERE id=$1',
          [original.id],
        )
      ).rows[0];
    const before = await stored();
    const change = {
      ...form('OpenAI'),
      route: { provider: 'openai', authMode: 'bearer', model: 'second' },
      expectedRevision: original.revision,
    };
    await expect(
      service.profiles.write(
        owner,
        { ...change, apiKey: { operation: 'keep' } },
        original.id,
      ),
    ).rejects.toThrow('AI_PROFILE_KEY_CHANGE_REQUIRED');
    await expect(
      service.profiles.write(
        owner,
        { ...change, apiKey: { operation: 'remove' } },
        original.id,
      ),
    ).rejects.toThrow('AI_PROFILE_KEY_REQUIRED');
    expect(await stored()).toEqual(before);
    expect((await service.profiles.read(owner)).profiles).toEqual([original]);

    const replacement = ' synthetic-openai-key ';
    const { profile } = await service.profiles.write(
      owner,
      { ...change, apiKey: { operation: 'replace', value: replacement } },
      original.id,
    );
    expect(profile).toMatchObject({
      route: { provider: 'openai', model: 'second' },
      revision: '2',
      routeRevision: '2',
      keyConfigured: true,
    });
    expect(
      service.routes.personalConnection(owner.sub, await stored()).credentials
        .apiKey,
    ).toBe(replacement);
    await expect(
      service.profiles.write(
        owner,
        {
          ...change,
          expectedRevision: profile.revision,
          route: { ...route, model: 'compatible' },
          apiKey: { operation: 'keep' },
        },
        original.id,
      ),
    ).rejects.toThrow('AI_PROFILE_KEY_CHANGE_REQUIRED');
  });

  it('rejects removing a required key before changing the default and permits compatible none', async () => {
    const first = await create('First');
    const second = await create('Second');
    const before = await service.profiles.read(owner);
    const removeKey = {
      ...form('Second'),
      expectedRevision: second.revision,
      isDefault: true,
      apiKey: { operation: 'remove' },
    };
    await expect(
      service.profiles.write(owner, removeKey, second.id),
    ).rejects.toThrow('AI_PROFILE_KEY_REQUIRED');
    expect(await service.profiles.read(owner)).toEqual(before);
    expect(before.profiles[0]).toMatchObject({ id: first.id, isDefault: true });

    const none = { ...route, model: 'Second', authMode: 'none' };
    await expect(
      service.profiles.write(owner, { ...removeKey, route: none }, second.id),
    ).resolves.toMatchObject({
      profile: {
        isDefault: true,
        keyConfigured: false,
        route: { authMode: 'none' },
      },
    });
    await expect(
      service.profiles.write(owner, {
        ...form('Public endpoint'),
        type: 'generative',
        route: none,
        apiKey: { operation: 'remove' },
      }),
    ).resolves.toMatchObject({
      profile: {
        isDefault: false,
        keyConfigured: false,
        route: { authMode: 'none' },
      },
    });
  });

  it('loads a keyless migrated profile and repairs it via the named API', async () => {
    const legacy = await service.profilePut(owner, {
      expectedRevision: '0',
      route: { ...route, model: 'historical' },
      transportMode: 'direct',
      apiKey: { operation: 'remove' },
    });
    const {
      profiles: [keyless],
    } = await service.profiles.read(owner);
    expect(keyless).toMatchObject({
      keyConfigured: false,
      route: { authMode: 'bearer' },
    });
    const repair = {
      ...keepForm(keyless.name, 'historical'),
      expectedRevision: keyless.revision,
    };
    await expect(
      service.profiles.write(
        owner,
        { ...repair, isDefault: false },
        keyless.id,
      ),
    ).rejects.toThrow('AI_PROFILE_KEY_REQUIRED');
    expect(await service.profileGet(owner)).toEqual(legacy);
    expect((await service.profiles.read(owner)).profiles).toEqual([keyless]);
    await expect(
      service.profiles.write(
        owner,
        {
          ...repair,
          apiKey: { operation: 'replace', value: 'synthetic-repair-key' },
        },
        keyless.id,
      ),
    ).resolves.toMatchObject({
      profile: {
        id: keyless.id,
        isDefault: true,
        keyConfigured: true,
        revision: '2',
      },
    });
    expect(await service.profileGet(owner)).toMatchObject({
      keyConfigured: true,
      revision: '2',
    });
    await expect(
      service.profiles.change(
        owner,
        keyless.id,
        { expectedRevision: '2' },
        true,
      ),
    ).resolves.toEqual({ deletedId: keyless.id });
  });

  it('protects the migrated profile through the legacy settings API and keeps its key for model-only edits', async () => {
    const start = {
      expectedRevision: '0',
      route: { ...route, model: 'old-compatible-model' },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'synthetic-legacy-key' },
    };
    const original = await service.profilePut(owner, start);
    const {
      profiles: [named],
    } = await service.profiles.read(owner);
    const edit = {
      ...start,
      expectedRevision: original.revision,
      route: { ...start.route, model: 'new-compatible-model' },
      apiKey: { operation: 'keep' },
    };
    const sameProvider = await service.profilePut(owner, edit);
    expect(sameProvider).toMatchObject({
      revision: '2',
      credentialGeneration: original.credentialGeneration,
      keyConfigured: true,
    });
    const switchProvider = {
      ...edit,
      expectedRevision: sameProvider.revision,
      route: { ...edit.route, baseUrl: 'https://api.openai.com/v1' },
    };
    await expect(service.profilePut(owner, switchProvider)).rejects.toThrow(
      'AI_PROFILE_KEY_CHANGE_REQUIRED',
    );
    expect(await service.profileGet(owner)).toEqual(sameProvider);
    await expect(
      service.profilePut(owner, {
        ...switchProvider,
        apiKey: { operation: 'remove' },
      }),
    ).resolves.toMatchObject({ revision: '3', keyConfigured: false });
    expect((await service.profiles.read(owner)).profiles).toMatchObject([
      {
        id: named.id,
        route: { provider: 'openai' },
        keyConfigured: false,
        routeRevision: '3',
      },
    ]);
  });

  it('uses separate catalogue credentials and rechecks the exact named revision after I/O', async () => {
    const [one, two] = await Promise.all([
      create('First', 'first-model', 'one-key'),
      create('Second', 'second-model', 'two-key'),
    ]);
    const sent = gate(),
      release = gate();
    const list = jest
      .fn<
        ReturnType<CatalogExecutor['list']>,
        Parameters<CatalogExecutor['list']>
      >()
      .mockImplementationOnce(async () => {
        sent.release();
        await release.wait;
        return { models: [{ id: 'old' }], complete: true };
      })
      .mockResolvedValue({ models: [{ id: 'second' }], complete: true });
    const catalogue = new CatalogService(
      service.repo,
      fixture.sessions,
      config,
      { list },
    );
    const abort = new AbortController();
    const lookup = (profile: typeof one) =>
      catalogue.list(owner, profile.revision, abort.signal, {
        profileId: profile.id,
      });
    const stale = lookup(one);
    const check = expect(stale).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
    try {
      await sent.wait;
      await service.profiles.write(
        owner,
        {
          ...form('First', 'first-model', 'new-key'),
          expectedRevision: one.revision,
        },
        one.id,
      );
    } finally {
      release.release();
    }
    await check;
    await expect(lookup(two)).resolves.toMatchObject({
      models: [{ id: 'second' }],
      cached: false,
    });
    expect(list.mock.calls.map((call) => call[1].apiKey)).toEqual([
      'one-key',
      'two-key',
    ]);
    await expect(lookup(two)).resolves.toMatchObject({ cached: true });
    await expect(
      catalogue.list(owner, two.revision, abort.signal, {
        profileId: two.id,
        fresh: true,
      }),
    ).resolves.toMatchObject({ cached: false });
    expect(list).toHaveBeenCalledTimes(3);
  });
});
