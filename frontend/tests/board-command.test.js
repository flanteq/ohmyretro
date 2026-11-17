import { afterEach, expect, it, vi } from 'vitest';
import {
  boardUuid,
  boardTime,
  observeBoardServerTime,
  createBoardIntent,
  canAttemptBoardIntent,
  commandIdentity,
} from '../src/lib/board-command';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  observeBoardServerTime(Date.now());
});
it('uses secure random bytes for UUIDv4 on an HTTP host without randomUUID', () => {
  let seed = 0;
  const getRandomValues = vi.fn((bytes) => {
    bytes.fill(++seed);
    return bytes;
  });
  vi.stubGlobal('crypto', { getRandomValues });
  const first = boardUuid(),
    second = boardUuid();
  expect(first).toMatch(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  expect(first).not.toBe(second);
  expect(getRandomValues).toHaveBeenCalledTimes(2);
});
it('captures an immutable business intent with a server-time-bound ID', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T10:00:00Z'));
  observeBoardServerTime(Date.now() + 120000);
  const payload = { cardId: 'card', nested: { liked: true } };
  const intent = createBoardIntent('actor', 'board', 'card:like', payload);
  payload.nested.liked = false;
  expect(intent.payload.nested.liked).toBe(true);
  expect(Object.isFrozen(intent.payload.nested)).toBe(true);
  expect(intent.issuedAt).toBe(boardTime());
  expect(intent.commandId).toMatch(new RegExp(`^${intent.issuedAt}:`));
  expect(intent.commandId.length).toBeLessThanOrEqual(64);
  expect(canAttemptBoardIntent(intent, 1)).toBe(true);
  expect(canAttemptBoardIntent(intent, 2)).toBe(false);
  vi.setSystemTime(Date.now() + 600001);
  expect(canAttemptBoardIntent(intent, 0)).toBe(false);
});
it('compares unresolved payloads without depending on object property order', () => {
  expect(commandIdentity('operation', { a: 1, b: { c: 2 } })).toBe(
    commandIdentity('operation', { b: { c: 2 }, a: 1 }),
  );
  expect(commandIdentity('operation', { liked: true })).not.toBe(
    commandIdentity('operation', { liked: false }),
  );
});

import { api, boardApi, createBoardApiScope } from '../src/lib/api';
const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      Date: new Date().toUTCString(),
    },
  });
it('retries only an opted-in board mutation with exactly the same captured frame', async () => {
  const payload = { text: 'Captured', nested: { value: 1 } };
  const bodies = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path, options) => {
      bodies.push(JSON.parse(options.body));
      payload.text = 'New input';
      if (bodies.length === 1) throw new Error('Lost ACK');
      return reply({
        ok: true,
        status: 'applied',
        boardId: 'created',
        commandId: bodies[0].commandId,
      });
    }),
  );
  const outcome = await boardApi('/api/boards', {
    actorId: 'actor',
    operation: 'board:create',
    body: payload,
  });
  expect(outcome.ok).toBe(true);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[1].text).toBe('Captured');
});
it('keeps unknown intent in its mounted scope, then sends just one manual retry with the same ID', async () => {
  const bodies = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path, options) => {
      bodies.push(JSON.parse(options.body));
      throw new Error('Unavailable');
    }),
  );
  const mutate = createBoardApiScope('actor', () => true);
  const options = { operation: 'board:create', body: { board_name: 'Once' } };
  expect((await mutate('/api/boards', options)).status).toBe('unknown');
  expect(bodies).toHaveLength(2);
  expect((await mutate('/api/boards', options)).status).toBe('unknown');
  expect(bodies).toHaveLength(3);
  expect(new Set(bodies.map((body) => body.commandId)).size).toBe(1);
  mutate.dispose();
  expect((await mutate('/api/boards', options)).status).toBe('cancelled');
  expect(bodies).toHaveLength(3);
});
it('does not blanket-retry auth calls and never treats a rejected board outcome as applied', async () => {
  const fetch = vi.fn(async () => {
    throw new Error('Unavailable');
  });
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/auth/logout', { method: 'POST' })).rejects.toThrow(
    'NETWORK_ERROR',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockImplementation(async (_path, options) =>
    reply(
      {
        ok: false,
        status: 'rejected',
        code: 'ACCESS_DENIED',
        message: 'ACCESS_DENIED',
        commandId: JSON.parse(options.body).commandId,
      },
      403,
    ),
  );
  const outcome = await boardApi('/api/boards/board/close', {
    actorId: 'actor',
    boardId: 'board',
    operation: 'board:close',
  });
  expect(outcome.status).toBe('rejected');
  expect(outcome.ok).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps structured validation rejection separate from an unknown commit', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path, options) =>
      reply(
        {
          ok: false,
          status: 'rejected',
          code: 'VALIDATION_ERROR',
          message: 'VALIDATION_ERROR',
          commandId: JSON.parse(options.body).commandId,
          correlationId: 'diagnostic',
          details: {
            issues: [{ field: 'board_name', code: 'TEXT_TOO_LONG', max: 150 }],
          },
          retryable: false,
        },
        400,
      ),
    ),
  );
  const outcome = await boardApi('/api/boards', {
    actorId: 'actor',
    operation: 'board:create',
    body: { board_name: 'x'.repeat(151) },
  });
  expect(outcome).toMatchObject({
    status: 'rejected',
    code: 'VALIDATION_ERROR',
    correlationId: 'diagnostic',
    details: { issues: [{ field: 'board_name', max: 150 }] },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});
