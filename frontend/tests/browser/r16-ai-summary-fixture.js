import { expect } from '@playwright/test';
import { parseSocketPacket } from './r3-helpers';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
  PHASE_TRANSITIONS,
} from '../../../src/boards/boards.policy';

export const aiActor = '11111111-1111-4111-8111-111111111111';
export const aiBoard = '22222222-2222-4222-8222-222222222222';
const itemId = (n) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const baseTime = '2026-11-26T08:00:00.000Z';
export const syntheticKey = 'synthetic-only-ai-key-never-a-real-credential';

// Public, deterministic fixtures against the actual compiled Vue application.
// All API/provider state is local. No real auth, provider, database or worker IO.
export async function aiFixture(page, options = {}) {
  // Docker network-none reports offline even though local intercepted requests
  // work. Model connectivity explicitly; product pause-on-offline stays active.
  await page.addInitScript(() => {
    window.aiFixtureOnline = true;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => window.aiFixtureOnline,
    });
  });
  const prefix = options.prefix || '';
  let role = options.role || 'owner',
    phase = options.phase || 'closed',
    revision = 9007199254740993n,
    active = options.active
      ? { id: '33333333-3333-4333-8333-333333333333', status: options.active }
      : null;
  let result =
    options.result === false
      ? null
      : {
          generationId: '44444444-4444-4444-8444-444444444444',
          state: options.savedState || 'complete',
          generatedAt: baseTime,
          ...(options.markdown
            ? {
                contentFormat: 'markdown',
                document: {
                  version: 'summary-document-v1',
                  blocks: [
                    {
                      type: 'paragraph',
                      runs: [
                        { type: 'strong', text: 'Synthetic saved Markdown' },
                      ],
                    },
                  ],
                },
              }
            : {}),
          text:
            'Сохранённый итог команды.\n\n<iframe src="https://invalid.example">literal text only</iframe>\n\n' +
            'Следующий шаг команды. '.repeat(100),
        };
  let outcome = options.notice
    ? {
        jobId: '55555555-5555-4555-8555-555555555555',
        outcome: typeof options.notice === 'string' ? options.notice : 'failed',
        errorCode: 'AI_GENERATION_FAILED',
        finishedAt: baseTime,
        retryAllowed: true,
      }
    : null;
  let profile = {
    revision: '1',
    override: options.override || null,
    transportMode: options.transportMode || 'direct',
    allowedTransportModes: options.allowedTransportModes || [
      'direct',
      'global_proxy',
    ],
    keyConfigured: options.keyConfigured ?? Boolean(options.override),
    credentialGeneration: '0',
    cryptoAvailable: true,
    globalEnabled: options.enabled !== false,
    effectiveRoute: null,
  };
  function personalReadiness() {
    if (!profile.override) return null;
    const credentialsReady =
      profile.override.authMode === 'none' ||
      (profile.keyConfigured && profile.cryptoAvailable);
    const modelSelected = Boolean(profile.override.model);
    return {
      credentialsReady,
      modelSelected,
      generationRouteReady:
        credentialsReady && modelSelected && profile.globalEnabled,
      canDiscoverModels: credentialsReady && profile.globalEnabled,
      reason: !profile.globalEnabled
        ? 'AI_DISABLED'
        : !credentialsReady
          ? 'AI_CREDENTIAL_INVALID'
          : !modelSelected
            ? 'AI_MODEL_REQUIRED'
            : null,
    };
  }
  const profileState = () => ({
    ...profile,
    personalReadiness: personalReadiness(),
    effectiveRoute:
      profile.override && !profile.override.model ? null : route(),
  });
  let tokenNumber = 0,
    avatarUrl = null,
    loseAck = false,
    holdRead,
    releaseRead,
    quotaDenied = false,
    readDenied = false,
    settingsConflict = false,
    lookupMissing = false;
  let lookupExpired = false;
  let holdDeleteAck = false,
    releaseDeleteAck,
    failNextRead = false;
  const requests = [],
    commands = [],
    errors = [],
    receipts = new Map(),
    previews = [],
    mutations = [],
    profileMutations = [],
    preferenceMutations = [],
    avatarMutations = [],
    connections = new Map();
  let preferences = {
    revision: '0',
    visualStyle: options.visualStyle,
    palette: options.palette || 'default',
    timeZone: null,
  };
  let engine,
    binding,
    socketBoard = aiBoard,
    streamRevision = 0;
  const route = () => ({
    source: profile.override ? 'user_override' : 'server_default',
    provider: profile.override?.provider || 'openai-compatible',
    model: profile.override?.model || 'fixture-model-with-a-long-safe-name',
    recipient: {
      origin: 'https://configured.example',
      basePath: profile.override
        ? options.personalBasePath || '/v1'
        : options.serverBasePath || '/',
      downstreamKnown: false,
    },
    transportMode: profile.transportMode,
    authMode: profile.override?.authMode || options.authMode || 'none',
    credentialGeneration: profile.credentialGeneration,
    requestProfile: { tokenParameter: 'max_completion_tokens' },
  });
  const quota = () => ({
    kind: profile.override ? 'personal_exempt' : 'system_daily',
    available: !quotaDenied,
    ...(!profile.override
      ? {
          timeZone: 'Europe/Moscow',
          localDate: '2026-11-26',
          nextAvailableAt: '2026-11-26T21:00:00.000Z',
          ...(options.systemDailyLimit === undefined
            ? {}
            : {
                limit: options.systemDailyLimit,
                used: quotaDenied ? options.systemDailyLimit : 0,
                remaining: quotaDenied ? 0 : options.systemDailyLimit,
              }),
        }
      : {}),
  });
  const board = (id) => ({
    id,
    name: 'Итог встречи команды — длинное имя для проверки',
    phase,
    isGuest: Boolean(options.guestBoard),
    anonymous: false,
    hide_ideas: false,
    hide_votes: false,
    max_likes: 5,
    actionItemCapabilities: { canCreate: true },
    ...(options.series ? { series: options.series } : {}),
    ...(options.continuation ? { continuation: { canContinue: true } } : {}),
  });
  function snapshot(id = aiBoard) {
    const owner = role === 'owner';
    return {
      protocol: 'ai-summary-v1',
      boardId: id,
      revision: String(revision),
      status: active?.status || result?.state || null,
      activeJob: active
        ? {
            ...active,
            createdAt: baseTime,
            deadlineAt: '2026-11-27T08:00:00.000Z',
            ...(active.status === 'pending'
              ? { nextAttemptAt: '2026-11-26T10:00:00.000Z' }
              : {}),
          }
        : null,
      savedResult: result
        ? {
            ...result,
            ...(owner
              ? { provider: route().provider, model: route().model }
              : {}),
          }
        : null,
      capabilities: {
        canGenerate:
          owner &&
          phase === 'closed' &&
          !active &&
          options.enabled !== false &&
          !quotaDenied &&
          !options.guestBoard &&
          options.registered !== false,
        canCancel: owner && active?.status === 'queued',
        canDeleteResult:
          owner &&
          options.registered !== false &&
          !options.guestBoard &&
          Boolean(result) &&
          !active,
        reopenBlocked: Boolean(active),
        unavailableReason: active
          ? 'AI_GENERATION_ACTIVE'
          : quotaDenied
            ? 'AI_DAILY_QUOTA_EXCEEDED'
            : options.enabled === false
              ? 'AI_DISABLED'
              : phase !== 'closed'
                ? 'AI_NOT_CLOSED'
                : owner
                  ? null
                  : 'AI_OWNER_REQUIRED',
      },
      ...(owner
        ? { quota: quota(), ...(outcome ? { lastJobOutcome: outcome } : {}) }
        : {}),
    };
  }
  function metadata(id) {
    const state = snapshot(id);
    return {
      protocol: state.protocol,
      revision: state.revision,
      status: state.status,
      savedResultState: result?.state || null,
      generatedAt: result?.generatedAt || null,
      ...(role === 'owner'
        ? {
            ownerNotice: Boolean(outcome),
            ownerOutcome: outcome?.outcome || null,
          }
        : {}),
    };
  }
  function send(packet, connection = engine) {
    connection.packets.push(packet);
    connection.waiting.splice(0).forEach((resolve) => resolve());
  }
  function publishChange(event, payload) {
    if (!engine) return;
    streamRevision++;
    send(
      '42' +
        JSON.stringify([
          'board:event',
          {
            boardId: socketBoard,
            epoch: 'ai-ui-epoch',
            subscriptionId: 'ai-ui-subscription',
            revision: streamRevision,
            joinRequestId: binding,
            changes: [{ event, payload }],
          },
        ]),
    );
  }
  function boardSnapshot(payload) {
    return {
      ...payload,
      boardProtocol: 'anonymous-v3',
      boardId: socketBoard,
      epoch: 'ai-ui-epoch',
      subscriptionId: 'ai-ui-subscription',
      revision: streamRevision,
      board: board(socketBoard),
      columns: [
        { id: 'ideas', name: 'Что получилось', style: 'mint' },
        { id: 'next', name: 'Что попробуем', style: 'coral' },
      ],
      cards: options.cards || [
        {
          id: '66666666-6666-4666-8666-666666666666',
          column: 'ideas',
          author: aiActor,
          text: 'Обычная карточка команды',
          parent: null,
          likes: [],
          created_at: baseTime,
        },
      ],
      comments: [],
      users: [
        { id: aiActor, name: 'UI fixture owner', role, status: 'online' },
      ],
      icebreakers: options.icebreakers || [],
      edits: [],
      ownEdit: null,
      actionItems: options.actionItems || [],
      presentation: {
        version: 0,
        sessionId: null,
        targetCardId: null,
        leaderLostDeadline: null,
        targetGeneration: null,
        visitedRootCardIds: [],
      },
      presentationHands: {
        sessionId: null,
        version: 0,
        entries: [],
        ownHand: null,
      },
      today: '2026-11-26',
      timeZone: 'Europe/Moscow',
      serverTime: Date.now(),
    };
  }
  await page.addInitScript(
    ({ language, theme }) => {
      document.cookie = `lang=${language};path=/`;
      localStorage.setItem('retro-theme', theme);
    },
    { language: options.language || 'ru', theme: options.theme || 'light' },
  );
  page.on('pageerror', (error) => errors.push(error.message));
  if (prefix)
    await page.route(`**${prefix}/**`, async (intercept) => {
      const request = intercept.request(),
        url = new URL(request.url());
      const logical = url.pathname.slice(prefix.length);
      if (request.isNavigationRequest()) {
        const response = await intercept.fetch({ url: `${url.origin}/` });
        const html = (await response.text())
          .replace(
            /(<base\s+id="ohmyretro-base"\s+href=")[^"]*(")/,
            `$1${prefix}/$2`,
          )
          .replace(
            /(<meta\s+name="ohmyretro-base-path"\s+content=")[^"]*(")/,
            `$1${prefix}$2`,
          );
        return intercept.fulfill({ response, body: html });
      }
      if (logical.startsWith('/assets/') || logical === '/icon.png')
        return intercept.fulfill({
          response: await intercept.fetch({ url: `${url.origin}${logical}` }),
        });
      throw Error(
        `Unexpected prefixed UI fixture request ${request.method()} ${url.pathname}`,
      );
    });
  await page.route('**/socket.io/**', async (intercept) => {
    const request = intercept.request(),
      url = new URL(request.url());
    expect(url.pathname).toBe(`${prefix}/socket.io/`);
    let body = 'ok';
    if (request.method() === 'POST') {
      const connection = connections.get(url.searchParams.get('sid'));
      for (const raw of (request.postData() || '').split('\x1e')) {
        if (raw.startsWith('40'))
          send('40' + JSON.stringify({ sid: 'ai-socket' }), connection);
        const packet = parseSocketPacket(raw);
        if (!packet?.event) continue;
        commands.push(packet);
        if (options.taskCommand && packet.event.startsWith('action-item:')) {
          const outcome = await options.taskCommand(packet);
          if (outcome.ok && outcome.value) {
            streamRevision++;
            send(
              '42' +
                JSON.stringify([
                  'board:event',
                  {
                    boardId: socketBoard,
                    epoch: 'ai-ui-epoch',
                    subscriptionId: 'ai-ui-subscription',
                    revision: streamRevision,
                    joinRequestId: binding,
                    changes: [
                      {
                        event: 'event:action-item:upsert',
                        payload: outcome.value,
                      },
                    ],
                  },
                ]),
              connection,
            );
          }
          send(
            `43${packet.ack}${JSON.stringify([{ ...outcome, commandId: packet.payload.commandId }])}`,
            connection,
          );
          continue;
        }
        if (packet.ack)
          send(
            `43${packet.ack}${JSON.stringify([{ ok: true, ...packet.payload, epoch: 'ai-ui-epoch', revision: streamRevision, serverTime: Date.now() }])}`,
            connection,
          );
        if (['board:join', 'board:sync'].includes(packet.event)) {
          binding = packet.payload.joinRequestId;
          socketBoard = packet.payload.boardId;
          send(
            '42' +
              JSON.stringify(['board:state', boardSnapshot(packet.payload)]),
            connection,
          );
        }
      }
    } else if (!url.searchParams.has('sid')) {
      const sid = `ai-engine-${connections.size + 1}`;
      engine = { packets: [], waiting: [] };
      connections.set(sid, engine);
      body =
        '0' +
        JSON.stringify({
          sid,
          upgrades: [],
          pingInterval: 60000,
          pingTimeout: 60000,
        });
    } else {
      const connection = connections.get(url.searchParams.get('sid'));
      if (!connection.packets.length)
        await new Promise((resolve) => connection.waiting.push(resolve));
      body = connection.packets.splice(0).join('\x1e');
    }
    await intercept.fulfill({ status: 200, contentType: 'text/plain', body });
  });
  await page.route('**/api/**', async (intercept) => {
    const request = intercept.request(),
      pathname = new URL(request.url()).pathname;
    expect(pathname.startsWith(`${prefix}/api/`)).toBe(true);
    const path = pathname.slice(prefix.length),
      method = request.method();
    const body =
      method === 'GET' || path === '/api/users/avatar'
        ? null
        : request.postDataJSON();
    requests.push({ path, method });
    const reply = (json, status = 200) => intercept.fulfill({ json, status });
    if (path === '/api/boards/series/mine' && method === 'GET')
      return reply({ series: [] });
    if (path === '/api/boards/trash' && method === 'GET')
      return reply({ items: [], pagination: { total: 0, page: 1, pages: 1 } });
    if (path === '/api/users/avatar') {
      avatarMutations.push(method);
      avatarUrl =
        method === 'POST' ? `${prefix}/avatars/synthetic-avatar.png` : null;
      return reply({ ok: true });
    }
    if (path === '/api/auth/me')
      return reply({
        sessionId: 'ai-fixture-session',
        user:
          options.authenticated === false
            ? null
            : {
                sub: aiActor,
                name: 'UI fixture owner',
                type: options.registered === false ? 'guest' : 'ldap',
                ...(avatarUrl ? { avatarUrl } : {}),
              },
      });
    if (path === '/api/ui')
      return reply({
        providers: {},
        displayTimeZone: 'Europe/Moscow',
        serverTime: Date.now(),
        features: { aiSummary: { enabled: options.enabled !== false } },
        policies: {
          global: GLOBAL_POLICY,
          board: BOARD_POLICY,
          phase: PHASE_POLICY,
          transitions: PHASE_TRANSITIONS,
        },
      });
    if (path === '/api/preferences') {
      if (method === 'PATCH') {
        preferenceMutations.push(body);
        expect(body.expectedRevision).toBe(preferences.revision);
        preferences = {
          ...preferences,
          ...body.patch,
          revision: String(BigInt(preferences.revision) + 1n),
        };
      }
      return reply({
        ...preferences,
        effectiveTimeZone: preferences.timeZone || 'Europe/Moscow',
        applicationTimeZone: 'Europe/Moscow',
      });
    }
    if (path === '/api/preferences/ai-summary/models') {
      const expected = new URL(request.url()).searchParams.get(
        'expectedRevision',
      );
      if (expected !== profile.revision)
        return reply({ code: 'AI_PROFILE_VERSION_CONFLICT' }, 409);
      if (options.catalogError)
        return reply(
          { code: options.catalogError },
          options.catalogError === 'AI_CATALOG_RATE_LIMITED' ? 429 : 502,
        );
      return reply({
        profileRevision: expected,
        models: options.catalogModels || [
          { id: 'synthetic-model-a', label: 'Synthetic A' },
          { id: 'synthetic-model-b', label: 'Synthetic B' },
        ],
        complete: options.catalogComplete !== false,
        cached: false,
      });
    }
    if (path === '/api/preferences/ai-summary') {
      if (method === 'GET') return reply(profileState());
      profileMutations.push(body);
      if (settingsConflict || body.expectedRevision !== profile.revision) {
        settingsConflict = false;
        profile.revision = String(BigInt(profile.revision) + 1n);
        return reply(
          {
            code: 'AI_PROFILE_VERSION_CONFLICT',
            message: 'AI_PROFILE_VERSION_CONFLICT',
          },
          409,
        );
      }
      profile = {
        ...profile,
        revision: String(BigInt(profile.revision) + 1n),
        override: method === 'DELETE' ? null : body.route,
        transportMode:
          method === 'DELETE' ? profile.transportMode : body.transportMode,
        keyConfigured:
          method === 'DELETE' ||
          !body.route ||
          body.apiKey.operation === 'remove'
            ? false
            : body.apiKey.operation === 'replace'
              ? true
              : profile.keyConfigured,
      };
      return reply(profileState());
    }
    if (path === '/api/boards/my') {
      return reply({
        columns: [
          {
            id: 'all',
            style: {},
            boards: Array.from({ length: options.tiles || 1 }, (_, n) => {
              const id = n === 0 ? aiBoard : itemId(n + 1);
              return {
                ...board(id),
                role,
                board_type: 'public',
                owner_name: 'UI fixture owner',
                members_count: '1',
                cards_count: 1,
                created_at: baseTime,
                actionItemsTotal: 0,
                actionItemsDone: 0,
                actionItemsOpen: 0,
                aiSummary: metadata(id),
                ...(options.continuation
                  ? { continuation: { canContinue: true } }
                  : {}),
              };
            }),
            pagination: { total: options.tiles || 1, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 0,
          max: 8,
          free: 8,
          perBoardMax: 20,
          asOf: Date.now(),
        },
        seriesOptions: [],
      });
    }
    const match = path.match(/^\/api\/boards\/([^/]+)\/ai-summary(.*)$/);
    if (match) {
      const id = match[1],
        suffix = match[2];
      if (readDenied)
        return reply({ code: 'ACCESS_DENIED', message: 'ACCESS_DENIED' }, 403);
      if (!suffix && method === 'GET') {
        if (failNextRead) {
          failNextRead = false;
          return reply({ code: 'READ_FAILED' }, 500);
        }
        const captured = snapshot(id);
        if (holdRead) {
          holdRead = false;
          await new Promise((resolve) => (releaseRead = resolve));
        }
        return reply(captured);
      }
      if (suffix === '/preview') {
        previews.push(body);
        const value = {
          protocol: 'ai-summary-v1',
          boardId: id,
          revision: String(revision),
          ...body,
          previewToken: `synthetic-preview-${++tokenNumber}`,
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          route: route(),
          contextScope: 'cards-counts-v2',
          contextBytes: 100,
          quota: quota(),
          limits: {},
          warnings: [],
          consentVersion: 1,
        };
        return reply(value);
      }
      if (suffix.startsWith('/commands/')) {
        if (lookupExpired)
          return reply(
            { code: 'COMMAND_EXPIRED', message: 'COMMAND_EXPIRED' },
            409,
          );
        const commandId = decodeURIComponent(suffix.slice('/commands/'.length));
        const receipt = receipts.get(commandId);
        if (!receipt || lookupMissing)
          return reply(
            { code: 'AI_COMMAND_NOT_FOUND', message: 'AI_COMMAND_NOT_FOUND' },
            404,
          );
        if (receipt.operation === 'ai:delete_result')
          return reply({
            ...receipt,
            replayed: true,
            revision: String(revision),
          });
        return reply({
          ...receipt,
          aiSummary: snapshot(id),
          revision: String(revision),
        });
      }
      if (method === 'POST' && suffix === '/result/delete') {
        mutations.push({ body, suffix });
        let receipt = receipts.get(body.commandId);
        if (!receipt) {
          const error = active
            ? 'AI_GENERATION_ACTIVE'
            : result && result.generationId !== body.generationId
              ? 'AI_RESULT_CHANGED'
              : null;
          if (error)
            return reply(
              {
                ok: false,
                status: 'rejected',
                commandId: body.commandId,
                code: error,
                message: error,
              },
              409,
            );
          const status = result ? 'applied' : 'noop';
          if (result) {
            result = null;
            revision++;
          }
          receipt = {
            protocol: 'ai-summary-v1',
            ok: true,
            operation: 'ai:delete_result',
            status,
            boardId: id,
            revision: String(revision),
            commandId: body.commandId,
            replayed: false,
            receipt: {
              generationId: body.generationId,
              acceptedRevision: String(revision),
              status,
            },
          };
          receipts.set(body.commandId, receipt);
        }
        if (holdDeleteAck) {
          holdDeleteAck = false;
          await new Promise((resolve) => (releaseDeleteAck = resolve));
        }
        return loseAck
          ? reply(
              {
                ok: false,
                status: 'unknown',
                code: 'COMMIT_UNKNOWN',
                message: 'COMMIT_UNKNOWN',
                commandId: body.commandId,
                retryable: true,
              },
              503,
            )
          : reply(receipt);
      }
      if (
        method === 'POST' &&
        (suffix === '/jobs' || suffix.endsWith('/cancel'))
      ) {
        mutations.push({ body, suffix });
        let receipt = receipts.get(body.commandId);
        if (!receipt) {
          if (suffix.endsWith('/cancel') && active?.status === 'pending')
            return reply(
              {
                ok: false,
                status: 'rejected',
                commandId: body.commandId,
                code: 'AI_ALREADY_STARTED',
                message: 'AI_ALREADY_STARTED',
              },
              409,
            );
          revision++;
          if (suffix === '/jobs') {
            active = {
              id: '33333333-3333-4333-8333-333333333333',
              status: 'queued',
            };
            outcome = null;
          } else {
            active = null;
            outcome = {
              jobId: '33333333-3333-4333-8333-333333333333',
              errorCode: 'AI_CANCELLED',
              outcome: 'cancelled',
              finishedAt: baseTime,
              retryAllowed: true,
            };
          }
          receipt = {
            protocol: 'ai-summary-v1',
            boardId: id,
            ok: true,
            status: 'applied',
            commandId: body.commandId,
            replayed: false,
            receipt: {
              jobId: '33333333-3333-4333-8333-333333333333',
              acceptedRevision: String(revision),
              status: 'applied',
            },
          };
          receipts.set(body.commandId, receipt);
        }
        if (loseAck)
          return reply(
            {
              ok: false,
              status: 'unknown',
              code: 'COMMIT_UNKNOWN',
              message: 'COMMIT_UNKNOWN',
              commandId: body.commandId,
              retryable: true,
            },
            503,
          );
        return reply(
          { ...receipt, revision: String(revision), aiSummary: snapshot(id) },
          suffix === '/jobs' ? 202 : 200,
        );
      }
      throw Error(`Unexpected AI fixture route ${method} ${path}`);
    }
    if (path.endsWith('/view'))
      return reply({ board: { name: board().name }, needsAccess: false });
    if (path.endsWith('/continuation'))
      return reply({
        boardId: aiBoard,
        continuation: {
          canContinue: Boolean(
            options.continuation && !options.continuationDenied,
          ),
        },
      });
    if (path.endsWith('/export/status'))
      return reply({
        canExport: phase === 'closed',
        closed: phase === 'closed',
        authorsAllowed: true,
        formats: ['pdf', 'markdown'],
        aiSummary: {
          savedResultState: result?.state || null,
          included: phase === 'closed' && result?.state === 'complete',
        },
      });
    if (path.endsWith('/export') && method === 'POST')
      return intercept.fulfill({
        contentType: 'text/markdown',
        headers: { 'Content-Disposition': 'attachment; filename=fixture.md' },
        body: '# fixture\n' + (result?.state === 'complete' ? result.text : ''),
      });
    if (path.endsWith('/action-items/assignee-candidates'))
      return reply({ candidates: [] });
    if (path.endsWith('/reopen') || path.endsWith('/close')) {
      phase = path.endsWith('/reopen') ? 'created' : 'closed';
      return reply({ ok: true, status: 'applied', commandId: body.commandId });
    }
    throw Error(`Unexpected UI fixture route ${method} ${path}`);
  });
  return {
    requests,
    setAppearance(palette, theme) {
      options.palette = palette;
      preferences.palette = palette;
      options.theme = theme;
    },
    async setOnline(value) {
      await page.evaluate((online) => {
        window.aiFixtureOnline = online;
        window.dispatchEvent(new Event(online ? 'online' : 'offline'));
      }, value);
    },
    commands,
    previews,
    mutations,
    profileMutations,
    preferenceMutations,
    avatarMutations,
    setEnabled(value) {
      options.enabled = value;
    },
    errors,
    snapshot,
    sendBoardSignal(event, payload, cursor = {}) {
      send(
        '42' +
          JSON.stringify([
            'board:signal',
            {
              boardId: socketBoard,
              joinRequestId: binding,
              subscriptionId: 'ai-ui-subscription',
              epoch: 'ai-ui-epoch',
              revision: streamRevision,
              ...cursor,
              event,
              payload,
            },
          ]),
      );
    },
    finish(text = 'Новый успешный итог') {
      active = null;
      outcome = null;
      result = {
        ...result,
        generationId: '77777777-7777-4777-8777-777777777777',
        state: 'complete',
        text,
        generatedAt: baseTime,
      };
      revision++;
    },
    pending() {
      if (active) active.status = 'pending';
      revision++;
    },
    queue() {
      active = { id: '33333333-3333-4333-8333-333333333333', status: 'queued' };
      revision++;
    },
    fail() {
      active = null;
      outcome = {
        jobId: '33333333-3333-4333-8333-333333333333',
        errorCode: 'AI_ATTEMPT_LIMIT_REACHED',
        outcome: 'failed',
        finishedAt: baseTime,
        retryAllowed: true,
      };
      revision++;
    },
    setRole(value) {
      role = value;
      revision++;
      publishChange('event:role:set', { client: aiActor, role });
    },
    setPhase(value) {
      phase = value;
      revision++;
      publishChange('state:board:phase', { phase });
    },
    bumpUnrelated() {
      revision++;
    },
    stale() {
      result.state = 'stale';
      revision++;
    },
    setQuotaDenied(value) {
      quotaDenied = value;
      revision++;
    },
    loseAck(value = true) {
      loseAck = value;
    },
    lookupMissing(value = true) {
      lookupMissing = value;
    },
    expireLookup() {
      lookupExpired = true;
    },
    holdDeleteAck() {
      holdDeleteAck = true;
    },
    releaseDeleteAck() {
      releaseDeleteAck?.();
    },
    failNextRead() {
      failNextRead = true;
    },
    holdRead() {
      holdRead = true;
    },
    releaseRead() {
      releaseRead?.();
    },
    denyRead() {
      readDenied = true;
    },
    conflictSettings() {
      settingsConflict = true;
    },
    get connections() {
      return connections.size;
    },
  };
}

export async function openAiBoard(page, prefix = '') {
  await page.goto(`${prefix}/board/${aiBoard}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
export function consentTableValue(table, name) {
  return table
    .getByRole('rowheader', { name, exact: true })
    .locator('..')
    .getByRole('cell');
}

export async function openAiViewer(page) {
  const pathname = new URL(page.url()).pathname;
  if (!pathname.endsWith('/myboards')) {
    const prefix = pathname.replace(/\/(?:board\/[^/]+|myboards)\/?$/, '');
    await page.goto(`${prefix}/myboards`);
  }
  await expect(page.locator('.board-tile').first()).toBeVisible();
  await page
    .locator(
      '.tile-actions button[aria-label="Действия"], .tile-actions button[aria-label="Actions"]',
    )
    .first()
    .click();
  const language = await page.locator('html').getAttribute('lang');
  await page
    .getByRole('menuitem', {
      name: language === 'ru' ? 'ИИ-сводка' : 'AI Summary',
      exact: true,
    })
    .click();
  await expect(page.locator('.ai-summary-dialog')).toBeVisible();
}
