import { validateConfig } from '../../scripts/app-config.cjs';
import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { syntheticAiSummary } from '../../test/config-fixture';
import { gate, r3Describe, r3Fixture } from '../../test/r3-fixture';
import { AnalyticsVectorCapability } from '../ai-analytics/capability';
import { AnalyticsRoutes } from '../ai-analytics/routes';
import type { AuthUserExtended } from '../auth/auth.context';
import { CatalogService } from './catalog.service';
import type { CatalogExecutor } from './catalog.types';
import { SqlClock } from './clock';
import { SUMMARY_SHARING } from './profile-sharing';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';

const config = (summaryEnabled: boolean) =>
  validateConfig({
    version: 1,
    app: { publicOrigins: ['https://retro.example.invalid'] },
    database: { host: 'db', name: 'isolated_test', user: 'test', password: '' },
    auth: { jwtSecret: 'isolated-test-only' },
    integrations: {
      proxy: {
        type: 'https',
        host: 'proxy.example.invalid',
        port: 3128,
        allowedCidrs: ['192.0.2.0/24'],
      },
    },
    ai: {
      summary: { ...syntheticAiSummary(), enabled: summaryEnabled },
      analytics: {
        enabled: true,
        egress: {
          requireProxy: true,
          rules: [
            {
              id: 'models',
              endpointOrigin: 'https://models.example.invalid',
              basePath: '/v1',
              allowPublicAddresses: true,
            },
            {
              id: 'cloudflare',
              endpointOrigin: 'https://api.cloudflare.com',
              basePath: '/client/v4/accounts/synthetic-own/ai',
              allowPublicAddresses: true,
            },
          ],
        },
      },
    },
  });

const modelRoute = {
  provider: 'openai-compatible',
  model: 'synthetic-model',
  baseUrl: 'https://models.example.invalid/v1',
  authMode: 'bearer',
};
const form = {
  name: 'Synthetic profile',
  route: modelRoute,
  transportMode: 'global_proxy',
  apiKey: { operation: 'replace', value: 'synthetic-profile-secret' },
};

r3Describe('Analytics profile management and stage-specific grants', () => {
  let fixture: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended;
  let requester: AuthUserExtended;

  const setup = (summaryEnabled = false, storageReady = true) => {
    const settings = config(summaryEnabled);
    const capability = new AnalyticsVectorCapability(settings, fixture.pool);
    jest.spyOn(capability, 'storageReady', 'get').mockReturnValue(storageReady);
    const repo = new AiSummaryRepository(fixture.pool, new SqlClock());
    return {
      api: new AiSummaryService(repo, fixture.sessions, settings, capability),
      catalog: (executor: CatalogExecutor) =>
        new CatalogService(
          repo,
          fixture.sessions,
          settings,
          executor,
          undefined,
          capability,
        ),
    };
  };
  const service = (summaryEnabled = false, storageReady = true) =>
    setup(summaryEnabled, storageReady).api;

  beforeAll(async () => {
    fixture = await r3Fixture();
  }, 30000);
  beforeEach(async () => {
    owner = await fixture.user('github');
    requester = await fixture.user('google');
  });
  afterAll(async () => {
    await fixture?.close();
  });

  it('gates embedding on storage and enforces the Analytics endpoint and proxy policy', async () => {
    const api = service();
    const unavailable = service(false, false);
    const request = { ...form, type: 'embedding' };
    await expect(unavailable.profiles.write(owner, request)).rejects.toThrow(
      'AI_PROFILE_TYPE_MISMATCH',
    );
    await expect(
      api.profiles.write(owner, { ...request, transportMode: 'direct' }),
    ).rejects.toThrow('AI_TRANSPORT_FORBIDDEN');
    await expect(
      api.profiles.write(owner, {
        ...request,
        route: { ...modelRoute, baseUrl: 'https://llm.example.invalid/v1' },
      }),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    await expect(
      api.profiles.write(owner, {
        ...request,
        route: {
          provider: 'anthropic',
          model: 'synthetic',
          authMode: 'api_key',
        },
      }),
    ).rejects.toThrow('AI_PROFILE_TYPE_MISMATCH');
    await expect(
      api.profiles.write(owner, {
        ...request,
        route: { ...modelRoute, model: undefined },
        apiKey: { operation: 'remove' },
      }),
    ).rejects.toThrow('AI_PROFILE_KEY_REQUIRED');
    const { profile: partial } = await api.profiles.write(owner, {
      ...request,
      route: { ...modelRoute, model: undefined },
    });
    expect(partial.route).not.toHaveProperty('model');
    expect(partial).toMatchObject({
      keyConfigured: true,
      personalReadiness: {
        modelSelected: false,
        generationRouteReady: false,
        canDiscoverModels: true,
        reason: 'AI_MODEL_REQUIRED',
      },
    });
    expect(partial.analyticsReadiness).toEqual(partial.personalReadiness);
    const analytics = new AnalyticsRoutes(api.config, api, fixture.sessions);
    await expect(
      fixture.sessions.read(owner, (db) =>
        analytics.resolve(db, owner.sub, 'embedding', {
          source: 'profile',
          profileId: partial.id,
        }),
      ),
    ).rejects.toThrow('AI_MODEL_REQUIRED');
    const share = await fixture.sessions.read(requester, (db) =>
      analytics.requestSharing(db, requester, 'embedding', owner.sub),
    );
    await expect(
      api.sharing.accept(owner, share.sharing.id, {
        profileId: partial.id,
        expectedProfileRevision: partial.revision,
        limit: 1,
      }),
    ).rejects.toThrow('AI_MODEL_REQUIRED');
    expect((await api.sharing.inbox(owner)).incoming).toEqual([
      expect.objectContaining({ id: share.sharing.id, status: 'pending' }),
    ]);
    const { profile: first } = await api.profiles.write(
      owner,
      {
        name: request.name,
        route: request.route,
        transportMode: request.transportMode,
        expectedRevision: partial.revision,
        apiKey: { operation: 'keep' },
      },
      partial.id,
    );
    const { profile: other } = await api.profiles.write(owner, {
      ...request,
      name: 'Other',
    });
    const { profile: generative } = await api.profiles.write(owner, {
      ...form,
      type: 'generative',
    });
    expect(first).toMatchObject({
      type: 'embedding',
      isDefault: true,
      keyConfigured: true,
      analyticsReadiness: {
        generationRouteReady: true,
        canDiscoverModels: true,
      },
    });
    expect(generative).toMatchObject({
      type: 'generative',
      isDefault: true,
      analyticsReadiness: { generationRouteReady: true },
      personalReadiness: { generationRouteReady: false, reason: 'AI_DISABLED' },
    });
    const listed = await api.profiles.read(owner);
    expect(listed).toMatchObject({
      globalEnabled: false,
      generativeEnabled: true,
      embeddingEnabled: true,
      generativeAllowedTransportModes: ['global_proxy'],
      embeddingAllowedTransportModes: ['global_proxy'],
    });
    expect(JSON.stringify(listed)).not.toContain(form.apiKey.value);
    const { profile: updated } = await api.profiles.write(
      owner,
      {
        ...form,
        name: 'Renamed',
        expectedRevision: other.revision,
        apiKey: { operation: 'keep' },
      },
      other.id,
    );
    expect(updated).toMatchObject({
      name: 'Renamed',
      routeRevision: other.routeRevision,
    });
    await expect(
      api.profiles.change(
        owner,
        updated.id,
        { expectedRevision: other.revision },
        false,
      ),
    ).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
    const madeDefault = await api.profiles.change(
      owner,
      updated.id,
      { expectedRevision: updated.revision },
      false,
    );
    expect(madeDefault).toMatchObject({
      profile: { id: other.id, type: 'embedding', isDefault: true },
    });
    expect(
      (await api.profiles.read(owner)).profiles
        .filter((profile) => profile.isDefault)
        .map(({ id }) => id),
    ).toEqual([other.id, generative.id]);
    await expect(
      unavailable.profiles.change(
        owner,
        first.id,
        { expectedRevision: first.revision },
        true,
      ),
    ).rejects.toThrow('AI_DISABLED');
    const afterDefault = (await api.profiles.read(owner)).profiles.find(
      ({ id }) => id === first.id,
    )!;
    await expect(
      api.profiles.change(
        owner,
        afterDefault.id,
        { expectedRevision: afterDefault.revision },
        true,
      ),
    ).resolves.toEqual({ deletedId: first.id });
    expect(
      (await unavailable.profiles.read(owner)).profiles.map(({ type }) => type),
    ).toEqual(['generative']);
  });

  it('uses the saved embedding key and Analytics policy, fencing requests across profile changes', async () => {
    const { api, catalog } = setup();
    const unavailable = setup(false, false);
    const { profile } = await api.profiles.write(owner, {
      ...form,
      type: 'embedding',
      route: { ...modelRoute, model: undefined },
    });
    const sent = gate();
    const release = gate();
    const result = { models: [{ id: 'synthetic-vector' }], complete: true };
    const list = jest
      .fn<
        ReturnType<CatalogExecutor['list']>,
        Parameters<CatalogExecutor['list']>
      >()
      .mockImplementationOnce(async () => {
        sent.release();
        await release.wait;
        return result;
      })
      .mockResolvedValue(result);
    const models = catalog({ list });
    const signal = new AbortController().signal;
    const options = { profileId: profile.id };
    await expect(
      models.list(requester, profile.revision, signal, options),
    ).rejects.toThrow('AI_PROFILE_NOT_FOUND');
    await expect(models.list(owner, '0', signal, options)).rejects.toThrow(
      'AI_PROFILE_VERSION_CONFLICT',
    );
    await expect(
      unavailable
        .catalog({ list })
        .list(owner, profile.revision, signal, options),
    ).rejects.toThrow('AI_DISABLED');
    expect(list).not.toHaveBeenCalled();

    const stale = expect(
      models.list(owner, profile.revision, signal, options),
    ).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
    await sent.wait;
    const updated = await api.profiles
      .write(
        owner,
        {
          ...form,
          expectedRevision: profile.revision,
          apiKey: { operation: 'replace', value: 'synthetic-rotated-key' },
        },
        profile.id,
      )
      .finally(release.release);
    await stale;

    await expect(
      models.list(owner, updated.profile.revision, signal, options),
    ).resolves.toEqual({
      ...result,
      profileRevision: updated.profile.revision,
      cached: false,
    });
    await expect(
      models.list(owner, updated.profile.revision, signal, options),
    ).resolves.toMatchObject({ cached: true });
    expect(list.mock.calls.map((call) => call[1].apiKey)).toEqual([
      form.apiKey.value,
      'synthetic-rotated-key',
    ]);
    expect(list.mock.calls[0][3]).toMatchObject({
      enabled: true,
      egress: api.config.ai!.analytics!.egress,
      proxy: api.config.ai!.analytics!.proxy,
    });
    await fixture.sessions.revoke(owner.session!);
    await expect(
      models.list(owner, updated.profile.revision, signal, options),
    ).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('creates, discovers and shares a Cloudflare embedding route using Analytics policy', async () => {
    const { api, catalog } = setup();
    const route = {
      provider: 'cloudflare-workers-ai',
      accountId: 'synthetic-own',
      authMode: 'bearer',
    };
    const request = { ...form, type: 'embedding', route };
    const baseUrl =
      'https://api.cloudflare.com/client/v4/accounts/synthetic-own/ai/v1';
    const model = '@cf/vendor/embedding';
    await expect(
      api.profiles.write(owner, {
        ...request,
        route: { ...route, accountId: 'outside-policy' },
      }),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    const created = (await api.profiles.write(owner, request)).profile;
    expect(created).toMatchObject({
      type: 'embedding',
      route: { ...route, baseUrl },
      personalReadiness: { canDiscoverModels: true, modelSelected: false },
    });
    const list = jest
      .fn<
        ReturnType<CatalogExecutor['list']>,
        Parameters<CatalogExecutor['list']>
      >()
      .mockResolvedValue({ models: [{ id: model }], complete: true });
    const catalogService = catalog({ list });
    const signal = new AbortController().signal;
    const options = { profileId: created.id };
    await expect(
      catalogService.list(requester, created.revision, signal, options),
    ).rejects.toThrow('AI_PROFILE_NOT_FOUND');
    await expect(
      catalogService.list(owner, created.revision, signal, options),
    ).resolves.toMatchObject({ models: [{ id: model }], cached: false });
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ ...route, baseUrl }),
      expect.objectContaining({ apiKey: form.apiKey.value }),
      signal,
      expect.objectContaining({ egress: api.config.ai!.analytics!.egress }),
    );
    const updated = (
      await api.profiles.write(
        owner,
        {
          name: created.name,
          expectedRevision: created.revision,
          route: { ...route, baseUrl, model },
          transportMode: form.transportMode,
          apiKey: { operation: 'keep' },
        },
        created.id,
      )
    ).profile;
    expect(updated).toMatchObject({
      route: { ...route, baseUrl, model },
      analyticsReadiness: { generationRouteReady: true },
    });
    await expect(
      catalogService.list(owner, updated.revision, signal, options),
    ).resolves.toMatchObject({
      cached: true,
      profileRevision: updated.revision,
    });
    const analytics = new AnalyticsRoutes(api.config, api, fixture.sessions);
    const personal = await fixture.sessions.read(owner, (db) =>
      analytics.resolve(db, owner.sub, 'embedding', {
        source: 'profile',
        profileId: updated.id,
      }),
    );
    expect(personal.route).toMatchObject({ ...route, baseUrl, model });
    const { sharing } = await fixture.sessions.read(requester, (db) =>
      analytics.requestSharing(db, requester, 'embedding', owner.sub),
    );
    await api.sharing.accept(owner, sharing.id, {
      profileId: updated.id,
      expectedProfileRevision: updated.revision,
      limit: 1,
    });
    const shared = await fixture.sessions.read(requester, (db) =>
      analytics.resolve(
        db,
        requester.sub,
        'embedding',
        { source: 'shared', grantId: sharing.id },
        { secrets: true },
      ),
    );
    expect(shared.route).toMatchObject({ ...route, baseUrl, model });
    expect(shared.credentials.apiKey).toBe(form.apiKey.value);
    expect(shared.cache.spaceKey).not.toBe(personal.cache.spaceKey);
  });

  it('isolates stages through approval, execution and revocation without changing Summary defaults', async () => {
    const api = service(true);
    const analytics = new AnalyticsRoutes(api.config, api, fixture.sessions);
    const { profile: embedding } = await api.profiles.write(owner, {
      ...form,
      type: 'embedding',
    });
    const { profile: generative } = await api.profiles.write(owner, {
      ...form,
      type: 'generative',
    });
    const board = await nonemptyAiBoard(fixture, requester, 'closed');
    const requestAnalytics = (stage: 'embedding' | 'generative') =>
      fixture.sessions.read(requester, (db) =>
        analytics.requestSharing(db, requester, stage, owner.sub),
      );
    const requestSummary = (operation?: string) =>
      api.requestSharing(requester, board.id, {
        profileOwnerId: owner.sub,
        operation,
      });
    const [embeddingRequest, repeat, generativeRequest, summaryRequest] =
      await Promise.all([
        requestAnalytics('embedding'),
        requestAnalytics('embedding'),
        requestAnalytics('generative'),
        requestSummary(),
      ]);
    expect(repeat).toEqual(embeddingRequest);
    await expect(requestSummary('summary')).resolves.toEqual(summaryRequest);
    expect(() => requestSummary('analytics_embedding')).toThrow(
      'VALIDATION_ERROR',
    );
    const limit = 2;
    const approve = ({
      id,
      revision,
    }: Pick<typeof embedding, 'id' | 'revision'>) => ({
      profileId: id,
      expectedProfileRevision: revision,
      limit,
    });
    const embeddingId = embeddingRequest.sharing.id;
    const generativeId = generativeRequest.sharing.id;
    await expect(
      api.sharing.accept(requester, embeddingId, approve(embedding)),
    ).rejects.toThrow('AI_SHARING_NOT_FOUND');
    await expect(
      api.sharing.accept(owner, embeddingId, approve(generative)),
    ).rejects.toThrow('AI_PROFILE_TYPE_MISMATCH');
    await expect(
      api.sharing.accept(owner, summaryRequest.sharing.id, approve(generative)),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    await api.sharing.accept(owner, embeddingId, approve(embedding));
    await api.sharing.accept(owner, generativeId, approve(generative));
    const outgoing = (await api.sharing.inbox(requester)).outgoing;
    expect(outgoing).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: embeddingId,
          operation: 'analytics_embedding',
          profileType: 'embedding',
          model: modelRoute.model,
        }),
        expect.objectContaining({
          id: generativeId,
          operation: 'analytics_generative',
          profileType: 'generative',
          model: modelRoute.model,
        }),
        expect.objectContaining({
          id: summaryRequest.sharing.id,
          operation: 'summary',
          profileType: 'generative',
          status: 'pending',
        }),
      ]),
    );
    expect(JSON.stringify(outgoing)).not.toContain(board.id);
    const route = (stage: 'embedding' | 'generative', grantId: string) =>
      fixture.sessions.read(requester, (db) =>
        analytics.resolve(db, requester.sub, stage, {
          source: 'shared',
          grantId,
        }),
      );
    await expect(route('embedding', embeddingId)).resolves.toMatchObject({
      route: { transportMode: 'global_proxy' },
    });
    await expect(route('generative', embeddingId)).rejects.toThrow(
      'AI_SHARING_UNAVAILABLE',
    );
    await expect(
      fixture.sessions.read(requester, (db) =>
        api.sharing.resolve(
          db,
          requester.sub,
          SUMMARY_SHARING,
          generativeId,
          'preview',
        ),
      ),
    ).rejects.toThrow('AI_SHARING_UNAVAILABLE');
    const disabled = service(true, false);
    expect(
      (await disabled.sharing.inbox(requester)).outgoing.find(
        ({ id }) => id === embeddingId,
      ),
    ).not.toHaveProperty('model');
    await disabled.sharing.decide(owner, embeddingId, {}, 'revoke');
    await expect(route('embedding', embeddingId)).rejects.toThrow(
      'AI_SHARING_UNAVAILABLE',
    );
    await expect(route('generative', generativeId)).resolves.toMatchObject({
      route: { transportMode: 'global_proxy' },
    });
  });
});
