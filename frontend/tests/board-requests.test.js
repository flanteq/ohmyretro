import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  sockets: [],
  unmounts: [],
  report: vi.fn(),
  logout: vi.fn(),
  session: {
    user: { id: 'me' },
    config: {
      policies: { global: { 'card:like': ['owner'], 'card:edit': ['owner'] } },
    },
  },
}));
vi.mock('vue', async (original) => ({
  ...(await original()),
  onBeforeUnmount: (callback) => harness.unmounts.push(callback),
}));
vi.mock('socket.io-client', () => ({
  io: () => {
    const socket = new Socket();
    harness.sockets.push(socket);
    return socket;
  },
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../src/lib/session', () => ({
  session: harness.session,
  notify: vi.fn(),
  report: harness.report,
  logout: harness.logout,
}));
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));

import { effectScope } from 'vue';
import { useBoard } from '../src/lib/useBoard';

class Socket {
  connected = false;
  handlers = new Map();
  requests = [];
  sends = [];
  maxInFlight = 0;
  timeoutMs = 0;
  throwEvent = null;
  on(event, callback) {
    const listeners = this.handlers.get(event) || [];
    listeners.push(callback);
    this.handlers.set(event, listeners);
  }
  server(event, payload) {
    if (event === 'disconnect') this.connected = false;
    if (event === 'connect') this.connected = true;
    for (const callback of this.handlers.get(event) || []) callback(payload);
  }
  connect() {
    this.server('connect');
  }
  disconnect() {
    this.server('disconnect');
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  timeout(ms) {
    this.timeoutMs = ms;
    return this;
  }
  emit(event, data, callback) {
    this.sends.push({ event, data });
    if (!callback) return this;
    if (event === this.throwEvent) throw new Error('NETWORK_ERROR');
    const call = { event, data, finished: false };
    call.reply = (error, response) => {
      clearTimeout(call.timer);
      call.finished = true;
      // Deliver duplicate/late callbacks too: the consumer must reject them.
      callback(error, response);
    };
    call.timer = setTimeout(
      () => call.reply(new Error('ACK timeout')),
      this.timeoutMs,
    );
    this.requests.push(call);
    this.maxInFlight = Math.max(
      this.maxInFlight,
      this.requests.filter((request) => !request.finished).length,
    );
    return this;
  }
}

const fixtures = [];
const snapshot = () => ({
  board: { id: 'board', name: 'Queue test', phase: 'voting' },
  cards: [{ id: 'one', author: 'me', likes: [] }],
  columns: [],
  comments: [],
  users: [{ id: 'me', role: 'owner' }],
  edits: [],
});
function mountBoard() {
  const scope = effectScope();
  const board = scope.run(() => useBoard('board'));
  const beforeUnmount = harness.unmounts.at(-1);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    beforeUnmount();
    scope.stop();
  };
  fixtures.push({ unmount });
  board.connect();
  const socket = harness.sockets.at(-1);
  socket.server('board:state', snapshot());
  return { board, socket, unmount };
}
const success = { ok: true };
const like = (board, cardId = 'one') => board.command('card:like', { cardId });
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { title: '' });
  harness.sockets.length = 0;
  harness.unmounts.length = 0;
  harness.report.mockClear();
  harness.logout.mockClear();
});
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.unmount();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('board request ordering and lifecycle', () => {
  it('accepts management behind a quiet like and keeps its busy ownership through the like ACK', async () => {
    const { board, socket } = mountBoard();
    const vote = like(board);
    expect(board.busy.value).toBe(false);
    const timer = board.command('timer:start', { minutes: 4 });
    expect(board.busy.value).toBe(true);
    expect(socket.requests.map((call) => call.event)).toEqual(['card:like']);
    socket.requests[0].reply(null, success);
    expect(socket.requests.map((call) => call.event)).toEqual([
      'card:like',
      'timer:start',
    ]);
    expect(socket.requests[1].data).toEqual({ boardId: 'board', minutes: 4 });
    expect(board.busy.value).toBe(true);
    socket.requests[1].reply(null, success);
    await expect(vote).resolves.toBe(true);
    await expect(timer).resolves.toBe(true);
    expect(board.busy.value).toBe(false);
    expect(socket.maxInFlight).toBe(1);
  });

  it('also serializes enabled likes behind foreground work without a global busy pulse', async () => {
    const { board, socket } = mountBoard();
    const timer = board.command('timer:stop');
    const first = like(board, 'one');
    const second = like(board, 'two');
    expect(socket.requests).toHaveLength(1);
    socket.requests[0].reply(null, success);
    expect(board.busy.value).toBe(false);
    socket.requests[1].reply(null, success);
    expect(board.busy.value).toBe(false);
    socket.requests[2].reply(null, success);
    expect(await Promise.all([timer, first, second])).toEqual([
      true,
      true,
      true,
    ]);
    expect(socket.requests.map((call) => call.event)).toEqual([
      'timer:stop',
      'card:like',
      'card:like',
    ]);
    expect(socket.maxInFlight).toBe(1);
  });

  it('coalesces pending same-card likes and ignores duplicate ACKs', async () => {
    const { board, socket } = mountBoard();
    const first = like(board);
    const duplicate = like(board);
    const second = like(board, 'two');
    expect(socket.requests).toHaveLength(1);
    socket.requests[0].reply(null, success);
    expect(socket.requests).toHaveLength(2);
    socket.requests[0].reply(null, { ok: false, message: 'ACCESS_DENIED' });
    expect(socket.requests).toHaveLength(2);
    expect(harness.report).not.toHaveBeenCalled();
    socket.requests[1].reply(null, success);
    expect(await Promise.all([first, duplicate, second])).toEqual([
      true,
      true,
      true,
    ]);
    expect(socket.maxInFlight).toBe(1);
  });

  it.each([
    ['card:create', { columnId: 'column', text: 'One draft' }],
    ['comment:create', { cardId: 'one', text: 'One comment draft' }],
  ])(
    'keeps the synchronous duplicate guard for %s, including while queued behind a like',
    async (event, data) => {
      const { board, socket } = mountBoard();
      const vote = like(board);
      const create = board.command(event, data);
      const duplicate = board.command(event, data);
      await expect(duplicate).resolves.toBe(false);
      expect(socket.requests).toHaveLength(1);
      socket.requests[0].reply(null, success);
      expect(socket.requests.map((call) => call.event)).toEqual([
        'card:like',
        event,
      ]);
      socket.requests[1].reply(null, success);
      expect(await Promise.all([vote, create])).toEqual([true, true]);
      expect(socket.requests).toHaveLength(2);
      expect(socket.maxInFlight).toBe(1);
    },
  );

  it('reports a negative server ACK once and then sends the next queued command', async () => {
    const { board, socket } = mountBoard();
    const timer = board.command('timer:start', { minutes: 4 });
    const vote = like(board);
    socket.requests[0].reply(null, { ok: false, message: 'ACCESS_DENIED' });
    await expect(timer).resolves.toBe(false);
    expect(socket.requests[1].event).toBe('card:like');
    expect(board.busy.value).toBe(false);
    socket.requests[1].reply(null, success);
    await expect(vote).resolves.toBe(true);
    expect(harness.report).toHaveBeenCalledTimes(1);
    expect(harness.report.mock.calls[0][0].message).toBe('ACCESS_DENIED');
    expect(socket.maxInFlight).toBe(1);
  });

  it('drops the queue on timeout without changing ready or requiring Retry, and rejects a stale ACK', async () => {
    const { board, socket } = mountBoard();
    const vote = like(board);
    const queued = board.command('timer:start', { minutes: 4 });
    const old = socket.requests[0];
    vi.advanceTimersByTime(10000);
    expect(await Promise.all([vote, queued])).toEqual([false, false]);
    expect(socket.requests).toHaveLength(1);
    expect(board.ready.value).toBe(true);
    expect(board.busy.value).toBe(false);
    expect(harness.report.mock.calls[0][0].message).toBe('NETWORK_ERROR');
    const explicit = board.command('timer:stop');
    expect(socket.requests).toHaveLength(2);
    old.reply(null, success);
    expect(board.busy.value).toBe(true);
    socket.server('exception', { message: 'ACCESS_DENIED' });
    await expect(explicit).resolves.toBe(false);
    expect(board.busy.value).toBe(false);
    expect(harness.report).toHaveBeenCalledTimes(2);
    expect(
      socket.sends.filter((call) => call.event === 'board:join'),
    ).toHaveLength(1);
  });

  it.each(['disconnect', 'auth:logout'])(
    'drops active and queued work on %s without replay or late-ACK interference',
    async (event) => {
      const { board, socket } = mountBoard();
      const vote = like(board);
      const queued = board.command('timer:start', { minutes: 4 });
      const old = socket.requests[0];
      socket.server(event);
      expect(await Promise.all([vote, queued])).toEqual([false, false]);
      expect(socket.requests).toHaveLength(1);
      if (event === 'auth:logout') {
        expect(harness.logout).toHaveBeenCalledTimes(1);
        await expect(board.command('timer:stop')).resolves.toBe(false);
        old.reply(null, success);
        expect(socket.requests).toHaveLength(1);
        return;
      }
      if (event === 'disconnect') {
        await expect(board.command('timer:stop')).resolves.toBe(false);
        socket.server('connect');
        socket.server('board:state', snapshot());
      }
      expect(socket.requests).toHaveLength(1);
      const explicit = board.command('timer:stop');
      old.reply(null, success);
      expect(board.busy.value).toBe(true);
      socket.server('exception', { message: 'ACCESS_DENIED' });
      await expect(explicit).resolves.toBe(false);
      expect(socket.requests.map((call) => call.event)).toEqual([
        'card:like',
        'timer:stop',
      ]);
    },
  );

  it('retains an active ACK across a same-connection snapshot but never sends the old queue', async () => {
    const { board, socket } = mountBoard();
    const vote = like(board);
    const oldQueued = board.command('timer:start', { minutes: 4 });
    socket.server('board:state', snapshot());
    await expect(oldQueued).resolves.toBe(false);
    const explicit = board.command('timer:stop');
    expect(socket.requests).toHaveLength(1);
    socket.requests[0].reply(null, success);
    await expect(vote).resolves.toBe(true);
    expect(socket.requests.map((call) => call.event)).toEqual([
      'card:like',
      'timer:stop',
    ]);
    expect(board.busy.value).toBe(true);
    socket.requests[1].reply(null, success);
    await expect(explicit).resolves.toBe(true);
    expect(socket.maxInFlight).toBe(1);
  });

  it.each([true, false])(
    'validates pending edit-start ACK against the new snapshot lease (matching=%s)',
    async (matching) => {
      const { board, socket } = mountBoard();
      const edit = { cardId: 'one', editId: 'lease', userId: 'me' };
      const start = board.beginEdit({ id: 'one', text: 'Draft source' });
      const refreshed = snapshot();
      refreshed.cards[0].text = 'Snapshot text';
      refreshed.edits = matching ? [edit] : [];
      socket.server('board:state', refreshed);
      expect(socket.requests).toHaveLength(1);
      socket.requests[0].reply(null, { ok: true, edit });
      await expect(start).resolves.toBe(matching);
      expect(board.activeEdit.value).toEqual(
        matching ? { ...edit, text: 'Snapshot text' } : null,
      );
      expect(
        socket.sends.filter((call) => call.event === 'card:edit:cancel'),
      ).toHaveLength(0);
    },
  );

  it('drops queued work and refuses new commands after unmount', async () => {
    const { board, socket, unmount } = mountBoard();
    const vote = like(board);
    const queued = board.command('timer:stop');
    const old = socket.requests[0];
    unmount();
    expect(await Promise.all([vote, queued])).toEqual([false, false]);
    old.reply(null, success);
    socket.connected = true;
    await expect(board.command('timer:start', { minutes: 4 })).resolves.toBe(
      false,
    );
    board.connect();
    expect(socket.requests).toHaveLength(1);
    expect(harness.sockets).toHaveLength(1);
    expect(harness.report).not.toHaveBeenCalled();
  });

  it('cancels queued commands if the transport throws during emission', async () => {
    const { board, socket } = mountBoard();
    const vote = like(board);
    const timer = board.command('timer:start', { minutes: 4 });
    const next = like(board, 'two');
    socket.throwEvent = 'timer:start';
    socket.requests[0].reply(null, success);
    expect(await Promise.all([vote, timer, next])).toEqual([
      true,
      false,
      false,
    ]);
    expect(socket.requests).toHaveLength(1);
    expect(board.busy.value).toBe(false);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it('runs confirmed REST management only after the like ACK and keeps later likes behind it', async () => {
    const { board, socket } = mountBoard();
    let finishRest;
    const rest = vi.fn(
      () =>
        new Promise((resolve) => {
          finishRest = resolve;
        }),
    );
    const vote = like(board);
    const close = board.runExclusive(rest);
    const duplicateClose = board.runExclusive(rest);
    const next = like(board, 'two');
    await expect(duplicateClose).resolves.toBe(false);
    expect(rest).not.toHaveBeenCalled();
    socket.requests[0].reply(null, success);
    await flush();
    expect(rest).toHaveBeenCalledTimes(1);
    expect(board.busy.value).toBe(true);
    expect(socket.requests).toHaveLength(1);
    finishRest();
    await expect(close).resolves.toBe(true);
    expect(socket.requests[1].event).toBe('card:like');
    socket.requests[1].reply(null, success);
    expect(await Promise.all([vote, next])).toEqual([true, true]);
  });

  it('never starts a cancelled queued REST callback and ignores completion of already sent REST', async () => {
    const { board, socket } = mountBoard();
    const vote = like(board);
    const neverSend = vi.fn();
    const cancelled = board.runExclusive(neverSend);
    socket.server('board:state', snapshot());
    await expect(cancelled).resolves.toBe(false);
    expect(socket.requests).toHaveLength(1);
    socket.requests[0].reply(null, success);
    await expect(vote).resolves.toBe(true);
    await flush();
    expect(neverSend).not.toHaveBeenCalled();
    let finishRest;
    const activeRest = board.runExclusive(
      () =>
        new Promise((resolve) => {
          finishRest = resolve;
        }),
    );
    await flush();
    socket.server('disconnect');
    socket.server('connect');
    socket.server('board:state', snapshot());
    await expect(activeRest).resolves.toBe(false);
    const explicit = board.command('timer:stop');
    finishRest();
    await flush();
    expect(board.busy.value).toBe(true);
    socket.requests.at(-1).reply(null, success);
    await expect(explicit).resolves.toBe(true);
  });

  it('reports a REST failure once and releases foreground busy', async () => {
    const { board } = mountBoard();
    const close = board.runExclusive(() =>
      Promise.reject(new Error('NETWORK_ERROR')),
    );
    await expect(close).resolves.toBe(false);
    expect(board.busy.value).toBe(false);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });
});
