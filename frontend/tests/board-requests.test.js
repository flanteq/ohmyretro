import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const harness = vi.hoisted(() => ({
  sockets: [],
  unmounts: [],
  report: vi.fn(),
  logout: vi.fn(),
  refresh: vi.fn(),
  router: vi.fn(),
  session: {
    user: { id: 'me' },
    sessionId: 'session-one',
    generation: 0,
    suspended: false,
    config: {
      policies: {
        global: { 'card:like': ['owner', 'participant'] },
        board: {
          owner: ['card:edit'],
          moderator: ['card:edit'],
          participant: ['card:edit:own'],
        },
        phase: {
          voting: {
            'card:edit': ['owner', 'moderator'],
            'card:edit:own': ['participant'],
          },
        },
      },
    },
  },
}));
vi.mock('vue', async (original) => ({
  ...(await original()),
  onBeforeUnmount: (callback) => harness.unmounts.push(callback),
}));
vi.mock('socket.io-client', () => ({
  io: (options) => {
    const socket = new Socket();
    socket.options = options;
    harness.sockets.push(socket);
    return socket;
  },
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: harness.router }),
}));
vi.mock('../src/lib/session', async () => {
  const { reactive } = await import('vue');
  harness.session = reactive(harness.session);
  return {
    session: harness.session,
    notify: vi.fn(),
    report: harness.report,
    endSession: harness.logout,
    refreshSession: harness.refresh,
    captureSession: () => ({
      actorId: harness.session.user?.id,
      sessionId: harness.session.sessionId,
      generation: harness.session.generation,
    }),
    isSessionCurrent: (captured) =>
      !harness.session.suspended &&
      captured.actorId === harness.session.user?.id &&
      captured.sessionId === harness.session.sessionId &&
      captured.generation === harness.session.generation,
  };
});
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
import { effectScope, nextTick } from 'vue';
import { useBoard } from '../src/lib/useBoard';
import { observeBoardServerTime } from '../src/lib/board-command';
class Socket {
  connected = false;
  handlers = new Map();
  calls = [];
  timeoutMs = 0;
  on(event, callback) {
    const list = this.handlers.get(event) || [];
    list.push(callback);
    this.handlers.set(event, list);
  }
  server(event, value) {
    if (event === 'connect') this.connected = true;
    if (event === 'disconnect') this.connected = false;
    for (const callback of this.handlers.get(event) || []) callback(value);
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
    const call = { event, data };
    this.calls.push(call);
    if (callback) {
      call.reply = (response, error = null) => {
        clearTimeout(call.timer);
        call.done = true;
        callback(error, response);
      };
      call.timer = setTimeout(
        () => call.reply(undefined, new Error('TIMEOUT')),
        this.timeoutMs,
      );
    }
    return this;
  }
}
const state = () => ({
  board: { id: 'board', name: 'Stream test', phase: 'voting' },
  columns: [],
  cards: [{ id: 'one', text: 'Original', author: 'me', likes: [] }],
  comments: [],
  users: [{ id: 'me', role: 'owner' }],
  edits: [],
  ownEdit: null,
});
const active = [];
function sync(fixture, patch = {}) {
  const request = fixture.socket.calls
    .filter((call) => ['board:join', 'board:sync'].includes(call.event))
    .at(-1);
  const cursor = {
    boardId: 'board',
    joinRequestId: request.data.joinRequestId,
    subscriptionId: `subscription-${++fixture.sequence}`,
    epoch: 'process',
    revision: 0,
  };
  fixture.cursor = cursor;
  fixture.socket.server('board:state', {
    ...state(),
    ...patch,
    ...cursor,
    requestId: request.data.requestId,
    serverTime: Date.now(),
  });
  request.reply({ ok: true, ...cursor, requestId: request.data.requestId });
}
function mount() {
  const scope = effectScope();
  const board = scope.run(() => useBoard('board'));
  const callback = harness.unmounts.at(-1);
  let gone = false;
  const unmount = () => {
    if (!gone) {
      gone = true;
      callback();
      scope.stop();
    }
  };
  active.push(unmount);
  board.connect();
  const fixture = {
    board,
    socket: harness.sockets.at(-1),
    unmount,
    sequence: 0,
  };
  sync(fixture);
  return fixture;
}
const commands = (fixture) =>
  fixture.socket.calls.filter(
    (call) =>
      ![
        'board:join',
        'board:sync',
        'board:progress',
        'card:edit:cancel',
      ].includes(call.event),
  );
function ack(fixture, call, extra = {}) {
  call.reply({
    ok: true,
    status: 'applied',
    commandId: call.data.commandId,
    result: { refs: {} },
    stream: fixture.cursor,
    ...extra,
  });
}
function batch(fixture, changes, skip = 1) {
  fixture.cursor = {
    ...fixture.cursor,
    revision: fixture.cursor.revision + skip,
  };
  fixture.socket.server('board:event', { ...fixture.cursor, changes });
}
const like = (fixture, liked = true, cardId = 'one') =>
  fixture.board.command('card:like', { cardId, liked });
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T10:00:00Z'));
  observeBoardServerTime(Date.now());
  vi.stubGlobal('document', {
    title: '',
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  harness.sockets.length = 0;
  harness.unmounts.length = 0;
  harness.report.mockClear();
  harness.logout.mockClear();
  harness.refresh.mockClear();
  harness.router.mockClear();
  harness.session.user = { id: 'me' };
  harness.session.sessionId = 'session-one';
  harness.session.generation = 0;
  harness.session.suspended = false;
});
afterEach(() => {
  active.splice(0).forEach((unmount) => unmount());
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('persistent request ordering', () => {
  it('keeps a like quiet, accepts management behind it and retains foreground busy ownership', async () => {
    const f = mount();
    const vote = like(f);
    expect(f.board.busy.value).toBe(false);
    const timer = f.board.command('timer:start', { minutes: 4 });
    expect(f.board.busy.value).toBe(true);
    expect(commands(f).map((call) => call.event)).toEqual(['card:like']);
    ack(f, commands(f)[0]);
    expect(f.board.busy.value).toBe(true);
    expect(commands(f).map((call) => call.event)).toEqual([
      'card:like',
      'timer:start',
    ]);
    ack(f, commands(f)[1]);
    expect((await vote).ok).toBe(true);
    expect((await timer).ok).toBe(true);
    expect(f.board.busy.value).toBe(false);
  });
  it('serializes true→false→true and coalesces only a matching last desired state', async () => {
    const f = mount();
    const a = like(f, true),
      b = like(f, false),
      c = like(f, true),
      duplicate = like(f, true);
    expect(commands(f)).toHaveLength(1);
    ack(f, commands(f)[0]);
    ack(f, commands(f)[1]);
    ack(f, commands(f)[2]);
    expect(commands(f).map((call) => call.data.liked)).toEqual([
      true,
      false,
      true,
    ]);
    expect(commands(f)[0].data.commandId).not.toBe(
      commands(f)[2].data.commandId,
    );
    for (const result of await Promise.all([a, b, c, duplicate]))
      expect(result.ok).toBe(true);
    expect(f.board.busy.value).toBe(false);
  });
  it.each([
    ['card:create', { columnId: 'column', text: 'Draft' }],
    ['comment:create', { cardId: 'one', text: 'Draft' }],
  ])(
    'prevents synchronous duplicate submission of %s while queued',
    async (event, payload) => {
      const f = mount();
      const vote = like(f),
        first = f.board.command(event, payload),
        duplicate = f.board.command(event, payload);
      expect((await duplicate).code).toBe('COMMAND_BUSY');
      ack(f, commands(f)[0]);
      ack(f, commands(f)[1]);
      expect(commands(f).map((call) => call.event)).toEqual([
        'card:like',
        event,
      ]);
      expect((await first).ok).toBe(true);
      await vote;
    },
  );
  it('reports a correlated denial once and ignores duplicate ACKs or unrelated exceptions', async () => {
    const f = mount();
    const vote = like(f),
      next = f.board.command('timer:stop');
    const old = commands(f)[0];
    ack(f, old);
    f.socket.server('exception', { message: 'ACCESS_DENIED' });
    old.reply({
      ok: false,
      status: 'rejected',
      commandId: old.data.commandId,
      code: 'ACCESS_DENIED',
    });
    expect(f.board.busy.value).toBe(true);
    expect(harness.report).not.toHaveBeenCalled();
    commands(f)[1].reply({
      ok: false,
      status: 'rejected',
      commandId: commands(f)[1].data.commandId,
      code: 'ACCESS_DENIED',
    });
    expect((await next).status).toBe('rejected');
    expect((await vote).ok).toBe(true);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });
  it('retries the same immutable intent after timeout and reconciles without merging stale receipt DTO', async () => {
    const f = mount();
    const payload = { columnId: 'column', text: 'Captured' };
    const sent = f.board.command('card:create', payload);
    payload.text = 'Changed';
    const first = commands(f)[0];
    vi.advanceTimersByTime(10000);
    sync(f, { board: { id: 'board', name: 'Latest', phase: 'closed' } });
    const retry = commands(f)[1];
    expect(retry.data.commandId).toBe(first.data.commandId);
    expect(retry.data.issuedAt).toBe(first.data.issuedAt);
    expect(retry.data.text).toBe('Captured');
    first.reply({ ok: false, commandId: first.data.commandId });
    expect(f.board.busy.value).toBe(true);
    ack(f, retry, {
      replayed: true,
      result: { refs: { cardId: 'created' }, card: { text: 'Obsolete' } },
    });
    expect((await sent).ok).toBe(true);
    expect(f.board.state.board.phase).toBe('closed');
    expect(f.board.state.cards[0].text).toBe('Original');
  });
  it('returns unknown after two auto sends and permits one explicit retry of that same intent', async () => {
    const f = mount();
    const payload = { columnId: 'column', text: 'Once' };
    const sent = f.board.command('card:create', payload);
    const unknown = (call) =>
      call.reply({
        ok: false,
        status: 'unknown',
        retryable: true,
        commandId: call.data.commandId,
        code: 'COMMIT_UNKNOWN',
      });
    unknown(commands(f)[0]);
    sync(f);
    unknown(commands(f)[1]);
    expect((await sent).status).toBe('unknown');
    expect(commands(f)).toHaveLength(2);
    sync(f);
    const manual = f.board.command('card:create', payload);
    expect(commands(f)).toHaveLength(3);
    expect(commands(f)[2].data.commandId).toBe(commands(f)[0].data.commandId);
    unknown(commands(f)[2]);
    expect((await manual).status).toBe('unknown');
    expect(commands(f)).toHaveLength(3);
    sync(f);
    vi.setSystemTime(Date.now() + 600001);
    const expired = await f.board.command('card:create', payload);
    expect(expired.code).toBe('COMMAND_EXPIRED');
    expect(commands(f)).toHaveLength(3);
  });
  it('carries only sent durable work across reconnect and rejects old connection ACKs', async () => {
    const f = mount();
    const sent = like(f),
      queued = f.board.command('timer:stop');
    const first = commands(f)[0];
    f.socket.server('disconnect');
    expect((await queued).code).toBe('NETWORK_ERROR');
    f.socket.server('connect');
    sync(f);
    const retry = commands(f)[1];
    expect(retry.data.commandId).toBe(first.data.commandId);
    expect(retry.data.joinRequestId).not.toBe(first.data.joinRequestId);
    ack(f, first);
    expect(f.board.busy.value).toBe(false);
    ack(f, retry);
    expect((await sent).ok).toBe(true);
    expect(commands(f).map((call) => call.event)).toEqual([
      'card:like',
      'card:like',
    ]);
  });
  it.each(['auth:logout', 'unmount'])(
    'never replays after %s or accepts a late ACK',
    async (boundary) => {
      const f = mount();
      const sent = like(f),
        queued = f.board.command('timer:stop');
      const old = commands(f)[0];
      if (boundary === 'unmount') f.unmount();
      else f.socket.server('auth:logout');
      expect((await sent).status).toBe('cancelled');
      expect((await queued).status).toBe('cancelled');
      ack(f, old);
      expect(commands(f)).toHaveLength(1);
      expect(f.board.busy.value).toBe(false);
    },
  );
  it('keeps confirmed REST management behind a like and later likes behind its response', async () => {
    const f = mount();
    let finish;
    const run = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const vote = like(f),
      rest = f.board.runExclusive(run),
      after = like(f, false);
    expect(run).not.toHaveBeenCalled();
    ack(f, commands(f)[0]);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(commands(f)).toHaveLength(1);
    finish({ ok: true, status: 'applied' });
    await flush();
    ack(f, commands(f)[1]);
    expect((await rest).ok).toBe(true);
    await Promise.all([vote, after]);
  });
});

describe('snapshot recovery and leases', () => {
  it('recovers a last lost event from progress without pulsing busy or losing a same-socket editor draft', async () => {
    const f = mount();
    const start = f.board.beginEdit({ id: 'one', text: 'Original' });
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    expect(await start).toBe(true);
    const originalEditor = f.board.activeEdit.value;
    originalEditor.text = 'Unsaved';
    vi.advanceTimersByTime(5000);
    const probe = f.socket.calls
      .filter((call) => call.event === 'board:progress')
      .at(-1);
    probe.reply({
      ok: true,
      ...f.cursor,
      requestId: probe.data.requestId,
      revision: f.cursor.revision + 1,
      serverTime: Date.now(),
    });
    expect(f.board.busy.value).toBe(false);
    expect(f.board.ready.value).toBe(true);
    sync(f, {
      edits: [edit],
      ownEdit: { cardId: 'one', editId: 'lease' },
      cards: [{ id: 'one', author: 'me', text: 'Latest', likes: [] }],
    });
    expect(f.board.activeEdit.value).toBe(originalEditor);
    expect(f.board.activeEdit.value.text).toBe('Unsaved');
    expect(f.board.state.cards[0].text).toBe('Latest');
    expect(
      f.socket.calls.filter((call) => call.event === 'card:edit:cancel'),
    ).toHaveLength(0);
  });
  it('accepts a pending START ACK from the old subscription of the same binding after quiet resnapshot', async () => {
    const f = mount();
    const pending = f.board.beginEdit({ id: 'one', text: 'Original' });
    const call = commands(f)[0];
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    const oldCursor = { ...f.cursor };
    f.board.retry();
    sync(f, { edits: [edit], ownEdit: { cardId: 'one', editId: 'lease' } });
    ack(f, call, { edit, stream: oldCursor });
    expect(await pending).toBe(true);
    expect(f.board.activeEdit.value.editId).toBe('lease');
    expect(commands(f)).toHaveLength(1);
  });
  it('cancels an editor when the recovered lease or own permission is missing', async () => {
    const f = mount();
    const start = f.board.beginEdit({ id: 'one', text: 'Original' });
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    await start;
    f.board.retry();
    sync(f);
    expect(f.board.activeEdit.value).toBeNull();
  });
  it('ends a lost-delete BOARD_NOT_JOINED path with a logical rejoin and terminal clear, never a sync loop', () => {
    const f = mount();
    vi.advanceTimersByTime(5000);
    const probe = f.socket.calls
      .filter((call) => call.event === 'board:progress')
      .at(-1);
    probe.reply({
      ok: false,
      ...f.cursor,
      requestId: probe.data.requestId,
      code: 'BOARD_NOT_JOINED',
    });
    const rejoin = f.socket.calls
      .filter((call) => call.event === 'board:join')
      .at(-1);
    expect(rejoin.data.joinRequestId).not.toBe(probe.data.joinRequestId);
    rejoin.reply({
      ok: false,
      boardId: 'board',
      joinRequestId: rejoin.data.joinRequestId,
      requestId: rejoin.data.requestId,
      code: 'BOARD_NOT_FOUND',
    });
    expect(f.board.state.cards).toEqual([]);
    expect(f.board.state.comments).toEqual([]);
    expect(f.board.ready.value).toBe(false);
    expect(harness.router).toHaveBeenCalledWith('/myboards');
    const calls = f.socket.calls.length;
    vi.advanceTimersByTime(20000);
    expect(f.socket.calls).toHaveLength(calls);
  });
  it('checks immediately on focus and removes all timers/listeners on unmount', () => {
    const f = mount();
    const focus = window.addEventListener.mock.calls.find(
      ([name]) => name === 'focus',
    )[1];
    focus();
    expect(
      f.socket.calls.filter((call) => call.event === 'board:progress'),
    ).toHaveLength(1);
    f.unmount();
    const count = f.socket.calls.length;
    vi.advanceTimersByTime(20000);
    expect(f.socket.calls).toHaveLength(count);
    expect(window.removeEventListener).toHaveBeenCalledWith('focus', focus);
  });
});

it.each([true, false])(
  'preserves an eligible own lease after recovered demotion but cancels foreign (own=%s)',
  async (own) => {
    const f = mount();
    f.board.state.cards[0].author = own ? 'me' : 'other';
    const pending = f.board.beginEdit({ id: 'one', text: 'Original' });
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    await pending;
    const original = f.board.activeEdit.value;
    original.text = 'Keep draft';
    f.board.retry();
    sync(f, {
      cards: [
        {
          id: 'one',
          author: own ? 'me' : 'other',
          text: 'Original',
          likes: [],
        },
      ],
      users: [{ id: 'me', role: 'participant' }],
      edits: [edit],
      ownEdit: { cardId: 'one', editId: 'lease' },
    });
    await flush();
    if (own) {
      expect(f.board.activeEdit.value).toBe(original);
      expect(original.text).toBe('Keep draft');
    } else expect(f.board.activeEdit.value).toBeNull();
  },
);
it('does not replay START on a new connection and ignores its late old ACK', async () => {
  const f = mount();
  const start = f.board.beginEdit({ id: 'one', text: 'Original' });
  const old = commands(f)[0];
  f.socket.server('disconnect');
  expect(await start).toBe(false);
  f.socket.server('connect');
  sync(f);
  ack(f, old, { edit: { cardId: 'one', editId: 'old', userId: 'me' } });
  expect(f.board.activeEdit.value).toBeNull();
  expect(commands(f)).toHaveLength(1);
});
it('clears stale data and refuses pending replay when the account changes', async () => {
  const f = mount();
  const sent = like(f);
  const old = commands(f)[0];
  harness.session.user = { id: 'different-user' };
  await flush();
  expect((await sent).status).toBe('cancelled');
  ack(f, old);
  expect(f.board.state.cards).toEqual([]);
  expect(f.board.state.comments).toEqual([]);
  expect(commands(f)).toHaveLength(1);
});

it('keeps healthy idle progress quiet across repeated probes while an own editor remains open', async () => {
  const f = mount();
  const pending = f.board.beginEdit({ id: 'one', text: 'Original' });
  const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
  batch(f, [{ event: 'event:card:editing', payload: edit }]);
  ack(f, commands(f)[0], { edit });
  await pending;
  await flush();
  const editor = f.board.activeEdit.value;
  editor.text = 'Unsent';
  for (let index = 0; index < 3; index++) {
    vi.advanceTimersByTime(5000);
    const probe = f.socket.calls
      .filter((call) => call.event === 'board:progress')
      .at(-1);
    probe.reply({
      ok: true,
      ...f.cursor,
      requestId: probe.data.requestId,
      serverTime: Date.now(),
    });
    for (const heartbeat of f.socket.calls.filter(
      (call) => call.event === 'card:edit:heartbeat' && !call.done,
    ))
      heartbeat.reply({ ok: true });
    await flush();
    expect(f.board.busy.value).toBe(false);
    expect(f.board.ready.value).toBe(true);
    expect(f.board.activeEdit.value).toBe(editor);
  }
  expect(
    f.socket.calls.filter((call) => call.event === 'board:sync'),
  ).toHaveLength(0);
  expect(
    f.socket.calls.filter((call) => call.event === 'card:edit:cancel'),
  ).toHaveLength(0);
});

it('updates only transport binding when a pending durable intent crosses a logical rejoin', async () => {
  const f = mount();
  const sent = like(f);
  const old = commands(f)[0];
  vi.advanceTimersByTime(5000);
  const probe = f.socket.calls
    .filter((call) => call.event === 'board:progress')
    .at(-1);
  probe.reply({
    ok: false,
    ...f.cursor,
    requestId: probe.data.requestId,
    code: 'BOARD_NOT_JOINED',
  });
  sync(f);
  expect(commands(f)).toHaveLength(2);
  expect(commands(f)[1].data.commandId).toBe(old.data.commandId);
  expect(commands(f)[1].data.joinRequestId).not.toBe(old.data.joinRequestId);
  ack(f, old);
  ack(f, commands(f)[1]);
  expect((await sent).ok).toBe(true);
});

it('binds the handshake to the captured session and ignores another session logout', () => {
  const f = mount();
  expect(f.socket.options.auth).toEqual({ sessionId: 'session-one' });
  f.socket.server('auth:logout', { sessionId: 'another', reason: 'logout' });
  expect(f.board.ready.value).toBe(true);
  expect(harness.logout).not.toHaveBeenCalled();
});

it('cancels pending intents when the same actor gets a different session', async () => {
  const f = mount();
  const sent = like(f);
  const old = commands(f)[0];
  harness.session.sessionId = 'session-two';
  await nextTick();
  expect((await sent).status).toBe('cancelled');
  ack(f, old);
  expect(f.board.state.cards).toEqual([]);
  expect(f.board.isCurrent()).toBe(false);
});

it.each(['AUTH_UNAUTHORIZED', 'SESSION_CHANGED'])(
  'handles terminal connect_error %s without retrying board intents',
  async (code) => {
    const f = mount();
    const sent = like(f);
    f.socket.server('connect_error', { data: { code } });
    expect((await sent).status).toBe('cancelled');
    expect(f.board.ready.value).toBe(false);
    expect(commands(f)).toHaveLength(1);
    if (code === 'AUTH_UNAUTHORIZED')
      expect(harness.logout).toHaveBeenCalledTimes(1);
    else expect(harness.refresh).toHaveBeenCalledTimes(1);
  },
);
