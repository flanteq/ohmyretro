import { expect } from '@playwright/test';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
  PHASE_TRANSITIONS,
} from '../../../src/boards/boards.policy';
import { aiBoard, aiFixture } from './r16-ai-summary-fixture';

const profilePath = '/api/preferences/ai-profiles';
const summaryPath = `/api/boards/${aiBoard}/ai-summary`;
export const personalEndpoint = 'https://personal.example/v1';
export const fastProfileId = '81000000-0000-4000-8000-000000000001';
export const detailedProfileId = '81000000-0000-4000-8000-000000000002';
export const createdProfileId = '81000000-0000-4000-8000-000000000004';
const jobId = '81000000-0000-4000-8000-000000000005';
const openAiEndpoint = 'https://api.openai.com/v1';
const anthropicEndpoint = 'https://api.anthropic.com/v1';

const matchesPath = (path) => (url) =>
  url.pathname === path || url.pathname.startsWith(`${path}/`);

function normalizedRoute(route, type) {
  if (route.provider === 'cloudflare-workers-ai') {
    const path = type === 'embedding' ? 'v1' : 'run';
    return {
      ...route,
      baseUrl: `https://api.cloudflare.com/client/v4/accounts/${route.accountId}/ai/${path}`,
    };
  }
  return {
    ...route,
    baseUrl:
      route.baseUrl ??
      (route.provider === 'anthropic' ? anthropicEndpoint : openAiEndpoint),
  };
}

const requiresKey = (route) =>
  route.provider !== 'openai-compatible' || route.authMode !== 'none';

function readiness(route, keyConfigured) {
  const credentialsReady = !requiresKey(route) || keyConfigured;
  const modelSelected = Boolean(route.model);
  return {
    credentialsReady,
    modelSelected,
    generationRouteReady: credentialsReady && modelSelected,
    canDiscoverModels: credentialsReady,
    reason: !credentialsReady
      ? 'AI_CREDENTIAL_INVALID'
      : modelSelected
        ? null
        : 'AI_MODEL_REQUIRED',
  };
}

function profile(id, name, model, isDefault) {
  const route = {
    provider: 'openai-compatible',
    baseUrl: personalEndpoint,
    model,
    authMode: 'none',
  };
  return {
    id,
    name,
    type: 'generative',
    revision: '1',
    routeRevision: '1',
    isDefault,
    route,
    transportMode: 'direct',
    keyConfigured: false,
    personalReadiness: readiness(route, false),
  };
}

export async function aiProfilesFixture(
  page,
  {
    language = 'en',
    theme = 'light',
    enabled = true,
    profileSharing = false,
    analytics = false,
    embeddingAllowedTransportModes = ['global_proxy'],
    savedAnthropicKey = false,
    savedOptionalKey = false,
    fastModel = 'fast-model',
    detailedModel = 'detail-model',
    fastName = 'Fast summaries',
    noDefault = false,
    systemAvailable = true,
    systemProvider = 'openai-compatible',
    catalogUnavailable = false,
    catalogRequiresKey,
    allowedTransportModes = ['direct', 'global_proxy'],
  } = {},
) {
  const inherited = await aiFixture(page, { language, theme, enabled });
  const detailed = profile(
    detailedProfileId,
    'Detailed summaries',
    detailedModel,
    false,
  );
  if (savedAnthropicKey) {
    detailed.route = {
      provider: 'anthropic',
      model: detailedModel,
      baseUrl: anthropicEndpoint,
      authMode: 'api_key',
    };
  }
  detailed.keyConfigured = savedAnthropicKey || savedOptionalKey;
  detailed.personalReadiness = readiness(
    detailed.route,
    detailed.keyConfigured,
  );
  const profiles = [
    profile(fastProfileId, fastName, fastModel, !noDefault),
    detailed,
  ];
  const profileReads = [];
  const profileWrites = [];
  const suppliedKeys = new WeakMap();
  let createdCatalogReady = catalogRequiresKey === undefined;
  const catalogReads = [];
  const previews = [];
  const previewGates = [];
  const jobs = [];
  const acceptedJobs = [];
  const tokens = new Map();
  const systemRoute = {
    source: 'server_default',
    provider: systemProvider,
    model: 'system-model',
    recipient: {
      origin: 'https://system.example',
      basePath: '/v1',
      downstreamKnown: false,
    },
    transportMode: 'direct',
    authMode: 'none',
    credentialGeneration: '0',
    requestProfile: { tokenParameter: 'max_completion_tokens' },
  };
  const systemQuota = {
    kind: 'system_daily',
    available: systemAvailable,
    limit: 3,
    used: systemAvailable ? 1 : 3,
    remaining: systemAvailable ? 2 : 0,
    timeZone: 'Europe/Moscow',
    localDate: '2026-11-26',
    nextAvailableAt: '2026-11-26T21:00:00.000Z',
  };

  function snapshot() {
    const state = inherited.snapshot();
    return {
      ...state,
      ...(profileSharing
        ? {
            capabilities: {
              ...state.capabilities,
              canRequestSharedProfile: true,
            },
          }
        : {}),
      quota: systemQuota,
      routeOptions: {
        profiles,
        defaultProfileId: profiles.find((item) => item.isDefault)?.id ?? null,
        system: {
          route: systemRoute,
          quota: systemQuota,
          errorCode: systemQuota.available ? null : 'AI_DAILY_QUOTA_EXCEEDED',
        },
        unavailableReason: enabled ? null : 'AI_DISABLED',
      },
    };
  }

  await page.route('**/api/ui', (intercept) =>
    intercept.fulfill({
      json: {
        providers: {},
        ...(analytics ? { aiAnalyticsAvailable: true } : {}),
        displayTimeZone: 'Europe/Moscow',
        serverTime: Date.now(),
        features: {
          aiSummary: { enabled, personalProfiles: true, profileSharing },
        },
        policies: {
          global: GLOBAL_POLICY,
          board: BOARD_POLICY,
          phase: PHASE_POLICY,
          transitions: PHASE_TRANSITIONS,
        },
      },
    }),
  );

  await page.route(matchesPath(profilePath), async (intercept) => {
    const request = intercept.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    const reply = (json, status = 200) => intercept.fulfill({ json, status });
    expect(request.headers()['x-session-id']).toBe('ai-fixture-session');
    if (method === 'GET' && pathname === profilePath) {
      profileReads.push(pathname);
      return reply({
        profiles: analytics
          ? profiles.map((p) => ({
              ...p,
              analyticsReadiness: p.personalReadiness,
            }))
          : profiles,
        allowedTransportModes,
        cryptoAvailable: true,
        globalEnabled: enabled,
        ...(analytics
          ? {
              embeddingEnabled: true,
              embeddingAllowedTransportModes,
              generativeEnabled: true,
              generativeAllowedTransportModes: allowedTransportModes,
            }
          : {}),
      });
    }

    const [id, action] = pathname
      .slice(profilePath.length)
      .split('/')
      .filter(Boolean);
    if (method === 'GET' && action === 'models') {
      const current = profiles.find((item) => item.id === id);
      const expectedRevision = searchParams.get('expectedRevision');
      catalogReads.push({ id, expectedRevision });
      if (!current) return reply({ code: 'AI_PROFILE_NOT_FOUND' }, 404);
      if (expectedRevision !== current.revision)
        return reply({ code: 'AI_PROFILE_VERSION_CONFLICT' }, 409);
      if (!current.personalReadiness.canDiscoverModels)
        return reply({ code: 'AI_CATALOG_NOT_READY' }, 422);
      if (
        catalogUnavailable ||
        (id === createdProfileId && !createdCatalogReady)
      )
        return reply({ code: 'AI_CATALOG_UNAVAILABLE' }, 502);
      const model =
        current.type === 'embedding'
          ? {
              id:
                current.route.provider === 'cloudflare-workers-ai'
                  ? '@cf/baai/bge-base-en-v1.5'
                  : 'synthetic-embed-v1',
              label: 'Synthetic embedding model',
            }
          : {
              id: 'synthetic-catalog-model',
              label: 'Synthetic catalog model',
            };
      return reply({
        models: [model],
        complete: true,
        cached: false,
        profileRevision: current.revision,
      });
    }
    const body = request.postDataJSON();
    const write = { method, id, action, body };
    if (body.apiKey) {
      const { value, ...operation } = body.apiKey;
      suppliedKeys.set(write, value);
      write.body = { ...body, apiKey: operation };
    }
    profileWrites.push(write);
    if (method === 'POST' && !id) {
      if (!allowedTransportModes.includes(body.transportMode))
        return reply({ code: 'AI_TRANSPORT_FORBIDDEN' }, 422);
      const route = normalizedRoute(body.route, body.type);
      const keyConfigured = body.apiKey.operation === 'replace';
      if (requiresKey(route) && !keyConfigured)
        return reply({ code: 'AI_PROFILE_KEY_REQUIRED' }, 422);
      if (catalogRequiresKey !== undefined)
        createdCatalogReady = body.apiKey.value === catalogRequiresKey;
      const created = profile(
        createdProfileId,
        body.name,
        body.route.model,
        profiles.length === 0,
      );
      created.type = body.type;
      created.route = route;
      created.transportMode = body.transportMode;
      created.keyConfigured = keyConfigured;
      created.personalReadiness = readiness(
        created.route,
        created.keyConfigured,
      );
      profiles.push(created);
      return reply({ profile: created }, 201);
    }
    const index = profiles.findIndex((item) => item.id === id);
    if (index < 0) return reply({ code: 'AI_PROFILE_NOT_FOUND' }, 404);
    const current = profiles[index];
    if (body.expectedRevision !== current.revision)
      return reply({ code: 'AI_PROFILE_VERSION_CONFLICT' }, 409);
    if (method === 'PUT' && action === 'default') {
      for (const item of profiles)
        if (item.isDefault !== (item === current)) {
          item.isDefault = item === current;
          item.revision = String(BigInt(item.revision) + 1n);
        }
      return reply({ profile: current });
    }
    if (method === 'PUT' && !action) {
      if (!allowedTransportModes.includes(body.transportMode))
        return reply({ code: 'AI_TRANSPORT_FORBIDDEN' }, 422);
      if (
        Object.hasOwn(body, 'isDefault') &&
        typeof body.isDefault !== 'boolean'
      )
        return reply({ code: 'VALIDATION_ERROR' }, 400);
      const { operation } = body.apiKey;
      const route = normalizedRoute(body.route, current.type);
      if (
        route.provider !== current.route.provider &&
        current.keyConfigured &&
        operation === 'keep'
      )
        return reply({ code: 'AI_PROFILE_KEY_CHANGE_REQUIRED' }, 422);
      const keyConfigured =
        operation === 'keep' ? current.keyConfigured : operation === 'replace';
      if (requiresKey(route) && !keyConfigured)
        return reply({ code: 'AI_PROFILE_KEY_REQUIRED' }, 422);
      if (
        id === createdProfileId &&
        catalogRequiresKey !== undefined &&
        operation !== 'keep'
      )
        createdCatalogReady = body.apiKey.value === catalogRequiresKey;
      const isDefault = body.isDefault ?? current.isDefault;
      if (isDefault && !current.isDefault) {
        const previous = profiles.find((item) => item.isDefault);
        if (previous) {
          previous.isDefault = false;
          previous.revision = String(BigInt(previous.revision) + 1n);
        }
      }
      const routeChanged =
        operation !== 'keep' ||
        body.transportMode !== current.transportMode ||
        ['provider', 'baseUrl', 'model', 'authMode', 'accountId'].some(
          (field) => route[field] !== current.route[field],
        );
      const changed =
        routeChanged ||
        body.name !== current.name ||
        isDefault !== current.isDefault;
      const updated = {
        ...current,
        name: body.name,
        route,
        transportMode: body.transportMode,
        isDefault,
        revision: changed
          ? String(BigInt(current.revision) + 1n)
          : current.revision,
        routeRevision: routeChanged
          ? String(BigInt(current.routeRevision) + 1n)
          : current.routeRevision,
        keyConfigured,
        personalReadiness: readiness(route, keyConfigured),
      };
      profiles[index] = updated;
      return reply({ profile: updated });
    }
    if (method === 'DELETE' && !action) {
      profiles.splice(index, 1);
      return reply({ deletedId: id });
    }
    throw new Error(
      `Unexpected AI profile fixture operation ${method} ${pathname}`,
    );
  });

  await page.route(matchesPath(summaryPath), async (intercept) => {
    const request = intercept.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const reply = (json, status = 200) => intercept.fulfill({ json, status });
    if (method === 'GET' && pathname === summaryPath) return reply(snapshot());
    if (method === 'POST' && pathname === `${summaryPath}/preview`) {
      const body = request.postDataJSON();
      expect(request.headers()['x-session-id']).toBe('ai-fixture-session');
      previews.push(body);
      const selection = body.selection;
      const selected = profiles.find(
        (item) => item.id === selection?.profileId,
      );
      const system = selection?.source === 'system';
      if (!system && !selected)
        return reply({ code: 'AI_PROFILE_NOT_FOUND' }, 404);
      if (selected && !selected.personalReadiness.generationRouteReady)
        return reply({ code: selected.personalReadiness.reason }, 422);
      const previewToken = `fixture-preview-${previews.length}`;
      tokens.set(previewToken, {
        selection,
        routeRevision: selected?.routeRevision,
        commandId: body.commandId,
      });
      const route = selected
        ? {
            ...systemRoute,
            source: 'user_override',
            model: selected.route.model,
            recipient: {
              ...systemRoute.recipient,
              origin: 'https://personal.example',
            },
          }
        : systemRoute;
      const response = {
        ...body,
        protocol: 'ai-summary-v1',
        boardId: aiBoard,
        revision: snapshot().revision,
        previewToken,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        route,
        ...(selected
          ? {
              profileName: selected.name,
              profileRevision: selected.routeRevision,
            }
          : {}),
        contextScope: 'cards-counts-v2',
        contextBytes: 100,
        quota: selected
          ? { kind: 'personal_exempt', available: true }
          : systemQuota,
        limits: {},
        warnings: [],
        consentVersion: 1,
      };
      const gate = previewGates.shift();
      if (!gate) return reply(response);
      gate.receive(response);
      await gate.released;
      try {
        return await reply(response);
      } finally {
        gate.complete();
      }
    }
    if (method === 'POST' && pathname === `${summaryPath}/jobs`) {
      const body = request.postDataJSON();
      expect(request.headers()['x-session-id']).toBe('ai-fixture-session');
      jobs.push(body);
      const consent = tokens.get(body.previewToken);
      expect(consent?.commandId).toBe(body.commandId);
      if (
        consent.selection.source === 'profile' &&
        profiles.find((item) => item.id === consent.selection.profileId)
          ?.routeRevision !== consent.routeRevision
      )
        return reply(
          {
            ok: false,
            status: 'rejected',
            commandId: body.commandId,
            code: 'AI_CONFIRMATION_CHANGED',
            message: 'AI_CONFIRMATION_CHANGED',
          },
          409,
        );
      acceptedJobs.push(consent.selection);
      inherited.queue();
      const state = snapshot();
      return reply(
        {
          protocol: 'ai-summary-v1',
          ok: true,
          status: 'applied',
          boardId: aiBoard,
          revision: state.revision,
          commandId: body.commandId,
          replayed: false,
          receipt: {
            jobId,
            acceptedRevision: state.revision,
            status: 'applied',
          },
          aiSummary: state,
        },
        202,
      );
    }
    return intercept.fallback();
  });

  return {
    ...inherited,
    profileReads,
    profileWrites,
    matchesKey(write, expected) {
      return suppliedKeys.get(write) === expected;
    },
    catalogReads,
    previews,
    jobs,
    acceptedJobs,
    deferNextPreview() {
      const { promise: received, resolve: receive } = Promise.withResolvers();
      const { promise: released, resolve: release } = Promise.withResolvers();
      const { promise: completed, resolve: complete } = Promise.withResolvers();
      previewGates.push({ receive, released, complete });
      return { received, release, completed };
    },
    profileState(id) {
      return structuredClone(profiles.find((item) => item.id === id));
    },
    removeProfile(id) {
      const index = profiles.findIndex((item) => item.id === id);
      expect(index).toBeGreaterThanOrEqual(0);
      profiles.splice(index, 1);
    },
  };
}
