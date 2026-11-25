import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const harness = vi.hoisted(() => ({
  sockets: [],
  unmounts: [],
  report: vi.fn(),
  logout: vi.fn(),
  refresh: vi.fn(),
  router: vi.fn(),
  boardNotice: vi.fn(),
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
          brainstorm: {
            'card:edit': ['owner', 'moderator'],
            'card:edit:own': ['participant'],
          },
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
vi.mock('../src/lib/board-notice', () => ({
  setBoardNotice: harness.boardNotice,
}));
import { effectScope, nextTick, watch } from 'vue';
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
  boardProtocol: 'anonymous-v3',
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
    presentationHands: patch.presentationHands || {
      sessionId: patch.presentation?.sessionId || null,
      version: 0,
      entries: [],
      ownHand: patch.presentation?.sessionId
        ? { raised: false, revision: null }
        : null,
    },
    ...cursor,
    requestId: request.data.requestId,
    serverTime: Date.now(),
  });
  request.reply({
    ok: true,
    boardProtocol: 'anonymous-v3',
    ...cursor,
    requestId: request.data.requestId,
  });
}
function mount({ snapshot = true } = {}) {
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
  if (snapshot) sync(fixture);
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
const anonymousState = (mine = true) => ({
  board: { ...state().board, anonymous: true, phase: 'brainstorm' },
  cards: [
    {
      id: 'one',
      text: 'Original',
      column: 'a',
      parent: null,
      isMine: mine,
      likesCount: 0,
      likedByMe: false,
    },
  ],
  users: [{ id: 'me', role: 'moderator' }],
});
async function anonymousEditor(f, editId = 'private-one') {
  const pending = f.board.beginEdit(f.board.state.cards[0]);
  const call = commands(f).at(-1);
  const edit = { cardId: 'one', editId };
  batch(f, [
    { event: 'event:card:editing', payload: { cardId: 'one', editing: true } },
    { event: 'state:edit:own', payload: edit },
  ]);
  ack(f, call, {
    edit: {
      ...edit,
      userId: 'legacy',
      socketId: 'legacy',
      name: 'Legacy name',
    },
  });
  expect(await pending).toBe(true);
  return f.board.activeEdit.value;
}
const latestJoin = (fixture) =>
  fixture.socket.calls.filter((call) => call.event === 'board:join').at(-1);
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

describe('bounded read recovery', () => {
  beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0));
  afterEach(() => vi.restoreAllMocks());
  const reads = (f, event) =>
    f.socket.calls.filter((call) => call.event === event);
  const last = (f, event) => reads(f, event).at(-1);
  const focus = () =>
    window.addEventListener.mock.calls.find(([name]) => name === 'focus')[1]();
  const limited = (call, extra = {}, scoped = true) =>
    call.reply({
      ok: false,
      status: 'rejected',
      code: 'RATE_LIMITED',
      retryable: false,
      retryAfterMs: 1000,
      correlationId: 'read-limit',
      serverTime: Date.now(),
      ...(scoped
        ? {
            requestId: call.data.requestId,
            boardId: call.data.boardId,
            joinRequestId: call.data.joinRequestId,
          }
        : {}),
      ...extra,
    });
  const exhaustSync = (f) => {
    f.board.retry();
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(1000);
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(2000);
    limited(last(f, 'board:sync'));
  };

  it.each([true, false])(
    'bounds progress RATE_LIMITED without sync, including scoped=%s ACKs',
    async (scoped) => {
      const f = mount();
      const claim = latestJoin(f).data.admissionId;
      focus();
      limited(last(f, 'board:progress'), {}, scoped);
      focus();
      vi.advanceTimersByTime(999);
      expect(reads(f, 'board:progress')).toHaveLength(1);
      vi.advanceTimersByTime(1);
      limited(last(f, 'board:progress'), {}, scoped);
      vi.advanceTimersByTime(2000);
      limited(last(f, 'board:progress'), {}, scoped);
      expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
      const count = f.socket.calls.length;
      focus();
      vi.advanceTimersByTime(30000);
      expect(f.socket.calls).toHaveLength(count);
      expect(reads(f, 'board:sync')).toHaveLength(0);
      const changed = like(f);
      ack(f, commands(f).at(-1));
      expect((await changed).status).toBe('applied');
      expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
      f.board.retry();
      f.board.retry();
      expect(reads(f, 'board:progress')).toHaveLength(4);
      const retry = last(f, 'board:progress');
      retry.reply({
        ok: true,
        ...f.cursor,
        requestId: retry.data.requestId,
        serverTime: Date.now(),
      });
      expect(f.board.readFailure.value).toBeNull();
      expect(latestJoin(f).data.admissionId).toBe(claim);
      expect(reads(f, 'board:join')).toHaveLength(1);
    },
  );

  it.each([true, false])(
    'keeps the quiet editor and rejects queued work only at sync exhaustion (scoped=%s)',
    async (scoped) => {
      const f = mount();
      const start = f.board.beginEdit({ id: 'one', text: 'Original' });
      const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
      batch(f, [{ event: 'event:card:editing', payload: edit }]);
      ack(f, commands(f)[0], { edit });
      await start;
      const editor = f.board.activeEdit.value;
      editor.text = 'Unsent draft';
      const binding = latestJoin(f).data.joinRequestId;
      f.board.retry();
      limited(last(f, 'board:sync'), {}, scoped);
      const queued = like(f);
      let settled = false;
      queued.then(() => (settled = true));
      await flush();
      expect(settled).toBe(false);
      expect(commands(f)).toHaveLength(1);
      vi.advanceTimersByTime(1000);
      limited(last(f, 'board:sync'), {}, scoped);
      expect(f.board.readFailure.value).toBeNull();
      vi.advanceTimersByTime(2000);
      const oldRead = last(f, 'board:sync');
      limited(oldRead, {}, scoped);
      expect((await queued).code).toBe('RATE_LIMITED');
      expect(f.board.busy.value).toBe(false);
      expect(f.board.ready.value).toBe(true);
      expect(f.board.activeEdit.value).toBe(editor);
      expect(editor.text).toBe('Unsent draft');
      expect((await like(f, false)).code).toBe('RATE_LIMITED');
      vi.advanceTimersByTime(7000);
      expect(last(f, 'card:edit:heartbeat').data.editId).toBe('lease');
      f.board.retry();
      f.board.retry();
      expect(reads(f, 'board:sync')).toHaveLength(4);
      // The prior snapshot cannot complete the explicit manual attempt.
      f.socket.server('board:state', {
        ...state(),
        board: { ...state().board, name: 'Stale attempt' },
        ...f.cursor,
        requestId: oldRead.data.requestId,
        ownEdit: { cardId: 'one', editId: 'lease' },
        edits: [edit],
      });
      oldRead.reply({ ok: false, code: 'RATE_LIMITED' });
      expect(f.board.state.board.name).not.toBe('Stale attempt');
      expect(f.board.busy.value).toBe(false);
      sync(f, { ownEdit: { cardId: 'one', editId: 'lease' }, edits: [edit] });
      expect(f.board.readFailure.value).toBeNull();
      expect(f.board.activeEdit.value).toBe(editor);
      expect(latestJoin(f).data.joinRequestId).toBe(binding);
      expect(reads(f, 'board:join')).toHaveLength(1);
    },
  );

  it('releases the existing queue after automatic quiet recovery without losing the editor', async () => {
    const f = mount();
    const start = f.board.beginEdit({ id: 'one', text: 'Original' });
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    await start;
    const editor = f.board.activeEdit.value;
    editor.text = 'Local draft';
    f.board.retry();
    limited(last(f, 'board:sync'));
    const pending = like(f);
    await flush();
    expect(commands(f)).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    sync(f, { ownEdit: { cardId: 'one', editId: 'lease' }, edits: [edit] });
    ack(f, commands(f)[1]);
    expect((await pending).status).toBe('applied');
    expect(f.board.activeEdit.value).toBe(editor);
    expect(editor.text).toBe('Local draft');
    expect(f.board.readFailure.value).toBeNull();
    expect(reads(f, 'board:sync')).toHaveLength(2);
    vi.advanceTimersByTime(2000);
    expect(reads(f, 'board:sync')).toHaveLength(2);
  });

  it('retains prior sent uncertainty when its manual retry is still queued at a second exhaustion', async () => {
    const f = mount();
    const first = like(f);
    const original = commands(f)[0];
    exhaustSync(f);
    expect((await first).code).toBe('COMMIT_UNKNOWN');
    f.board.retry();
    const queuedRetry = like(f);
    vi.advanceTimersByTime(1000);
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(1000);
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(2000);
    limited(last(f, 'board:sync'));
    expect((await queuedRetry).code).toBe('COMMIT_UNKNOWN');
    expect(commands(f)).toHaveLength(1);
    f.board.retry();
    vi.advanceTimersByTime(1000);
    sync(f);
    const retry = like(f);
    const resent = commands(f).at(-1);
    expect(resent.data.commandId).toBe(original.data.commandId);
    expect(resent.data.issuedAt).toBe(original.data.issuedAt);
    ack(f, resent);
    expect((await retry).status).toBe('applied');
  });

  it('uses the remaining progress budget for a real gap and cannot refill it with events or focus', async () => {
    const f = mount();
    focus();
    limited(last(f, 'board:progress'));
    batch(
      f,
      [{ event: 'event:card:update', payload: { id: 'one', text: 'Gap' } }],
      2,
    );
    focus();
    vi.advanceTimersByTime(1000);
    expect(reads(f, 'board:progress')).toHaveLength(1);
    expect(reads(f, 'board:sync')).toHaveLength(1);
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(2000);
    limited(last(f, 'board:sync'));
    expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
    const count = f.socket.calls.length;
    batch(f, [
      { event: 'event:card:update', payload: { id: 'one', text: 'Later' } },
    ]);
    focus();
    vi.advanceTimersByTime(30000);
    expect(f.socket.calls).toHaveLength(count);
    expect((await like(f)).code).toBe('RATE_LIMITED');
  });

  it('gates a later authoritative gap after progress-only exhaustion without a new offer', async () => {
    const f = mount();
    focus();
    limited(last(f, 'board:progress'), { retryAfterMs: 6000 });
    expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
    const pending = like(f);
    const call = commands(f).at(-1);
    batch(
      f,
      [{ event: 'event:card:update', payload: { id: 'one', text: 'Gap' } }],
      2,
    );
    expect((await pending).code).toBe('COMMIT_UNKNOWN');
    ack(f, call);
    expect(reads(f, 'board:sync')).toHaveLength(0);
    expect((await like(f)).code).toBe('RATE_LIMITED');
  });

  it('honors retryAfter and a 20s deadline even when later read ACKs time out', () => {
    const f = mount();
    focus();
    limited(last(f, 'board:progress'), { retryAfterMs: 4000 });
    vi.advanceTimersByTime(3999);
    expect(reads(f, 'board:progress')).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(reads(f, 'board:progress')).toHaveLength(2);
    // Both remaining attempts lose their ACK; the deadline still stops recovery.
    vi.advanceTimersByTime(16000);
    expect(reads(f, 'board:progress')).toHaveLength(3);
    expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
    const count = f.socket.calls.length;
    vi.advanceTimersByTime(60000);
    expect(f.socket.calls).toHaveLength(count);
  });

  it('does not refill the budget when a snapshot still has an unresolved buffered gap', () => {
    const f = mount();
    f.board.retry();
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(1000);
    const read = last(f, 'board:sync');
    f.socket.server('board:event', {
      ...f.cursor,
      revision: 2,
      changes: [
        { event: 'event:card:update', payload: { id: 'one', text: 'Gap' } },
      ],
    });
    f.socket.server('board:state', {
      ...state(),
      ...f.cursor,
      requestId: read.data.requestId,
      serverTime: Date.now(),
    });
    read.reply({ ok: true, ...f.cursor, requestId: read.data.requestId });
    expect(reads(f, 'board:sync')).toHaveLength(2);
    vi.advanceTimersByTime(2000);
    limited(last(f, 'board:sync'));
    expect(reads(f, 'board:sync')).toHaveLength(3);
    expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
    vi.advanceTimersByTime(30000);
    expect(reads(f, 'board:sync')).toHaveLength(3);
  });

  it.each(['board:progress', 'board:sync'])(
    'does not shorten a server cooldown when explicit retry follows %s exhaustion',
    (kind) => {
      const f = mount();
      if (kind === 'board:sync') f.board.retry();
      else focus();
      limited(last(f, kind), { retryAfterMs: 6000 });
      expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
      vi.advanceTimersByTime(2000);
      f.board.retry();
      f.board.retry();
      expect(reads(f, kind)).toHaveLength(1);
      vi.advanceTimersByTime(3999);
      expect(reads(f, kind)).toHaveLength(1);
      focus();
      vi.advanceTimersByTime(1);
      expect(reads(f, kind)).toHaveLength(2);
      expect(reads(f, 'board:join')).toHaveLength(1);
    },
  );

  it('preserves an immutable sent intent and a proven applied ACK at exhaustion', async () => {
    const f = mount();
    const uncertain = like(f);
    const call = commands(f)[0];
    exhaustSync(f);
    expect((await uncertain).code).toBe('COMMIT_UNKNOWN');
    ack(f, call);
    f.board.retry();
    vi.advanceTimersByTime(1000);
    sync(f);
    const retry = like(f);
    const same = commands(f).at(-1);
    expect(same.data.commandId).toBe(call.data.commandId);
    expect(same.data.issuedAt).toBe(call.data.issuedAt);
    ack(f, same, { needsSync: true });
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(1000);
    limited(last(f, 'board:sync'));
    vi.advanceTimersByTime(2000);
    limited(last(f, 'board:sync'));
    expect((await retry).status).toBe('applied');
    expect(f.board.state.cards[0].likes).toEqual([]);
    expect(f.board.busy.value).toBe(false);
  });

  it('completes already-running REST with its actual late confirmed outcome after exhaustion', async () => {
    const f = mount();
    let finish;
    const rest = f.board.runExclusive(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await flush();
    exhaustSync(f);
    expect(f.board.busy.value).toBe(true);
    finish({
      ok: true,
      status: 'applied',
      needsSync: true,
      result: { retained: true },
    });
    expect(await rest).toMatchObject({
      status: 'applied',
      result: { retained: true },
    });
    expect(f.board.busy.value).toBe(false);
    expect(f.board.readFailure.value?.code).toBe('RATE_LIMITED');
    expect(reads(f, 'board:sync')).toHaveLength(3);
  });

  it.each(['disconnect', 'actor', 'session', 'terminal', 'unmount'])(
    'cancels delayed recovery and ignores the prior ACK after %s',
    async (boundary) => {
      const f = mount();
      focus();
      const old = last(f, 'board:progress');
      limited(old);
      if (boundary === 'disconnect') f.socket.server('disconnect');
      if (boundary === 'actor') harness.session.user = { id: 'other' };
      if (boundary === 'session') harness.session.sessionId = 'other-session';
      if (boundary === 'unmount') f.unmount();
      if (boundary === 'terminal') {
        f.socket.server('exception', { code: 'BOARD_CONNECTION_EXPIRED' });
      }
      await flush();
      old.reply({ ok: false, code: 'RATE_LIMITED', retryAfterMs: 1000 });
      const count = f.socket.calls.length;
      vi.advanceTimersByTime(30000);
      expect(f.socket.calls).toHaveLength(count);
      expect(f.board.readFailure.value).toBeNull();
    },
  );

  it('cancels recovery across a logical binding change while retaining the admission claim', () => {
    const f = mount();
    const claim = latestJoin(f).data.admissionId;
    const binding = latestJoin(f).data.joinRequestId;
    focus();
    const old = last(f, 'board:progress');
    limited(old);
    vi.advanceTimersByTime(1000);
    const current = last(f, 'board:progress');
    current.reply({
      ok: false,
      boardId: 'board',
      joinRequestId: current.data.joinRequestId,
      requestId: current.data.requestId,
      code: 'BOARD_NOT_JOINED',
    });
    expect(latestJoin(f).data.joinRequestId).not.toBe(binding);
    expect(latestJoin(f).data.admissionId).toBe(claim);
    expect(latestJoin(f).data.admissionMode).toBe('resume');
    sync(f);
    old.reply({ ok: false, code: 'RATE_LIMITED' });
    vi.advanceTimersByTime(1000);
    expect(reads(f, 'board:progress')).toHaveLength(2);
    expect(f.board.readFailure.value).toBeNull();
  });

  it('does not apply legacy RATE_LIMITED metadata from a mismatched or old connection ACK', () => {
    const f = mount();
    focus();
    const old = last(f, 'board:progress');
    limited(old, { boardId: 'foreign' });
    vi.advanceTimersByTime(1000);
    expect(f.board.readFailure.value).toBeNull();
    expect(reads(f, 'board:progress')).toHaveLength(1);
    f.socket.server('disconnect');
    f.socket.server('connect');
    sync(f);
    old.reply({ ok: false, code: 'RATE_LIMITED' });
    vi.advanceTimersByTime(1000);
    expect(reads(f, 'board:sync')).toHaveLength(0);
    expect(f.board.readFailure.value).toBeNull();
    expect(latestJoin(f).data.admissionMode).toBe('resume');
  });
});

describe('board admission', () => {
  it('resumes an accepted first entry whose snapshot and ACK were lost', () => {
    const f = mount({ snapshot: false });
    const first = latestJoin(f);
    f.socket.server('disconnect');
    f.socket.server('connect');
    expect(latestJoin(f).data).toMatchObject({
      admissionId: first.data.admissionId,
      admissionMode: 'resume',
    });
    sync(f);
    expect(f.board.ready.value).toBe(true);
    expect(harness.router).not.toHaveBeenCalled();
  });

  it.each(['BOARD_CONNECTION_EXPIRED', 'BOARD_CONNECTION_REPLACED'])(
    'never turns a first enter without snapshot or ACK into fresh takeover after %s',
    (code) => {
      const f = mount({ snapshot: false });
      const first = latestJoin(f);
      f.socket.server('disconnect');
      f.socket.server('connect');
      const resume = latestJoin(f);
      expect(resume.data.admissionId).toBe(first.data.admissionId);
      expect(resume.data.admissionMode).toBe('resume');
      resume.reply({ ok: false, ...resume.data, code });
      expect(harness.boardNotice).toHaveBeenLastCalledWith(
        'me',
        'board',
        code,
        undefined,
      );
      // The first transport can deliver its snapshot and ACK after replacement.
      sync(f, { cards: [{ id: 'late', text: 'Must not return' }] });
      first.reply({ ok: true, ...first.data });
      f.board.retry();
      vi.advanceTimersByTime(30000);
      expect(f.board.state.cards).toEqual([]);
      expect(harness.router).toHaveBeenLastCalledWith('/myboards');
      expect(
        f.socket.calls.filter((call) => call.event === 'board:join'),
      ).toHaveLength(2);
    },
  );

  it('enters once and resumes the same claim after reconnect or logical rejoin', () => {
    const f = mount();
    const first = latestJoin(f);
    expect(first.data.admissionMode).toBe('enter');
    expect(first.data.admissionId).toMatch(/^[0-9a-f-]{36}$/);
    f.socket.server('disconnect');
    f.socket.server('connect');
    const resumed = latestJoin(f);
    expect(resumed.data.admissionMode).toBe('resume');
    expect(resumed.data.admissionId).toBe(first.data.admissionId);
    sync(f);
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
    expect(latestJoin(f).data.admissionMode).toBe('resume');
    expect(latestJoin(f).data.admissionId).toBe(first.data.admissionId);
  });

  it.each(['BOARD_CONNECTION_REPLACED', 'BOARD_CONNECTION_EXPIRED'])(
    'ends a missed control from the resume ACK %s without stealing again',
    async (code) => {
      const f = mount();
      const pending = like(f);
      const old = commands(f)[0];
      f.socket.server('disconnect');
      f.socket.server('connect');
      const resume = latestJoin(f);
      resume.reply({ ok: false, ...resume.data, code });
      expect((await pending).status).toBe('cancelled');
      expect(harness.boardNotice).toHaveBeenLastCalledWith(
        'me',
        'board',
        code,
        'Stream test',
      );
      expect(harness.router).toHaveBeenLastCalledWith('/myboards');
      expect(harness.logout).not.toHaveBeenCalled();
      const count = f.socket.calls.length;
      ack(f, old);
      f.board.retry();
      f.socket.server('connect');
      vi.advanceTimersByTime(30000);
      expect(f.socket.calls).toHaveLength(count);
      expect(f.board.state.cards).toEqual([]);
    },
  );

  it('accepts admission control during quiet sync and ignores foreign scope or duplicate controls', async () => {
    const f = mount();
    const first = latestJoin(f);
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    const start = f.board.beginEdit({ id: 'one', text: 'Original' });
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    await start;
    f.board.activeEdit.value.text = 'Allowed to discard';
    const signal = {
      ...f.cursor,
      event: 'event:board:connection:replaced',
      payload: {
        code: 'BOARD_CONNECTION_REPLACED',
        admissionId: first.data.admissionId,
      },
    };
    f.socket.server('board:signal', { ...signal, boardId: 'another-board' });
    f.socket.server('board:signal', {
      ...signal,
      joinRequestId: 'another-binding',
    });
    f.socket.server('board:signal', {
      ...signal,
      payload: { ...signal.payload, admissionId: 'another-claim' },
    });
    expect(f.board.ready.value).toBe(true);
    f.board.retry();
    sync(f, { edits: [edit], ownEdit: { cardId: 'one', editId: 'lease' } });
    expect(f.cursor.subscriptionId).not.toBe(signal.subscriptionId);
    f.socket.server('board:signal', signal);
    f.socket.server('board:signal', signal);
    expect(f.board.activeEdit.value).toBeNull();
    expect(harness.boardNotice).toHaveBeenLastCalledWith(
      'me',
      'board',
      'BOARD_CONNECTION_REPLACED',
      'Stream test',
    );
    expect(f.board.state.board).toEqual({});
    expect(f.board.isCurrent()).toBe(false);
    expect(harness.router).toHaveBeenCalledTimes(1);
  });

  it('recovers a missed control through progress and cancels sent work from a terminal command ACK', async () => {
    const f = mount();
    const pending = like(f);
    const command = commands(f)[0];
    ack(f, command, {
      ok: false,
      status: 'rejected',
      code: 'BOARD_CONNECTION_REPLACED',
    });
    expect((await pending).status).toBe('cancelled');
    expect(f.board.isCurrent()).toBe(false);
    const other = mount();
    vi.advanceTimersByTime(5000);
    const probe = other.socket.calls
      .filter((call) => call.event === 'board:progress')
      .at(-1);
    probe.reply({
      ok: false,
      ...other.cursor,
      requestId: probe.data.requestId,
      code: 'BOARD_CONNECTION_REPLACED',
    });
    expect(other.board.isCurrent()).toBe(false);
  });

  it('pauses full admission until a manual fresh entry and never upgrades a protocol error automatically', () => {
    const f = mount();
    f.socket.server('disconnect');
    f.socket.server('connect');
    const full = latestJoin(f);
    full.reply({
      ok: false,
      ...full.data,
      code: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    });
    expect(f.board.failure.value).toMatchObject({
      message: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    });
    expect(f.board.status.value).toBe('paused');
    const count = f.socket.calls.length;
    vi.advanceTimersByTime(30000);
    f.socket.server('connect');
    expect(f.socket.calls).toHaveLength(count);
    f.board.retry();
    const manual = latestJoin(f);
    expect(manual.data.admissionId).not.toBe(full.data.admissionId);
    expect(manual.data.admissionMode).toBe('enter');
    manual.reply({ ok: false, ...manual.data, code: 'PROTOCOL_MISMATCH' });
    const reload = vi.fn();
    window.location = { reload };
    f.board.retry();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(latestJoin(f)).toBe(manual);
  });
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
  it('keeps the editor and lease for local validation failure and a structured server rejection', async () => {
    const f = mount();
    const start = f.board.beginEdit({ id: 'one', text: 'Original' });
    const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f)[0], { edit });
    await start;
    const editor = f.board.activeEdit.value;
    editor.text = 'я'.repeat(8001);
    expect(await f.board.saveEdit()).toBe(false);
    expect(commands(f)).toHaveLength(1);
    expect(f.board.activeEdit.value).toBe(editor);
    expect(editor.editId).toBe('lease');
    expect(editor.text).toHaveLength(8001);
    editor.text = 'Unsent valid draft';
    const saved = f.board.saveEdit();
    ack(f, commands(f)[1], {
      ok: false,
      status: 'rejected',
      code: 'VALIDATION_ERROR',
      message: 'unsafe server detail',
      retryable: false,
      correlationId: 'diagnostic',
      details: { issues: [{ field: 'text', code: 'INVALID_VALUE' }] },
    });
    expect((await saved).status).toBe('rejected');
    expect(f.board.activeEdit.value).toBe(editor);
    expect(editor.text).toBe('Unsent valid draft');
    expect(harness.report).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: 'VALIDATION_ERROR',
        correlationId: 'diagnostic',
        details: { issues: [{ field: 'text', code: 'INVALID_VALUE' }] },
      }),
    );
  });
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
      needsSync: false,
      serverTime: Date.now(),
    });
    expect(
      f.socket.calls.filter((call) => call.event === 'board:sync'),
    ).toHaveLength(1);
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

describe('progress compares its ACK with the currently applied stream', () => {
  const probes = (f) =>
    f.socket.calls.filter((call) => call.event === 'board:progress');
  const snapshots = (f) =>
    f.socket.calls.filter((call) => call.event === 'board:sync');
  const probe = (f) => {
    window.addEventListener.mock.calls.find(([name]) => name === 'focus')[1]();
    return probes(f).at(-1);
  };
  const reply = (f, call, extra = {}) =>
    call.reply({
      ok: true,
      ...f.cursor,
      requestId: call.data.requestId,
      needsSync: false,
      serverTime: Date.now(),
      ...extra,
    });

  it.each([0, 1])(
    'keeps a draft and mutation receipt when applied deltas catch up with or pass a delayed ACK (ahead=%s)',
    async (ahead) => {
      const f = mount();
      const started = f.board.beginEdit({ id: 'one', text: 'Original' });
      const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
      batch(f, [{ event: 'event:card:editing', payload: edit }]);
      ack(f, commands(f)[0], { edit });
      expect(await started).toBe(true);
      const editor = f.board.activeEdit.value;
      editor.text = 'Unsent draft';
      const pending = probe(f);
      const sent = like(f);
      batch(f, [
        { event: 'event:card:like', payload: { id: 'one', likes: ['me'] } },
      ]);
      const responseHead = { ...f.cursor };
      if (ahead)
        batch(f, [
          {
            event: 'event:card:update',
            payload: { id: 'one', text: 'Newer committed text' },
          },
        ]);
      ack(f, commands(f)[1]);
      expect((await sent).status).toBe('applied');
      expect(pending.data.known.revision).toBeLessThan(responseHead.revision);
      reply(f, pending, responseHead);
      await flush();
      expect(snapshots(f)).toHaveLength(0);
      expect(f.board.activeEdit.value).toBe(editor);
      expect(editor.text).toBe('Unsent draft');
      expect(f.board.state.cards[0].likes).toEqual(['me']);
      if (ahead)
        expect(f.board.state.cards[0].text).toBe('Newer committed text');
      expect(f.board.ready.value).toBe(true);
      expect(f.board.busy.value).toBe(false);
      expect(commands(f)).toHaveLength(2);
      expect(
        f.socket.calls.filter((call) => call.event === 'card:edit:cancel'),
      ).toHaveLength(0);
    },
  );

  it.each([
    ['forced repair', { needsSync: true }],
    ['another epoch', { epoch: 'replacement-process' }],
    ['another subscription', { subscriptionId: 'replacement-subscription' }],
  ])('repairs %s even when the revision has caught up', (_, extra) => {
    const f = mount();
    const pending = probe(f);
    batch(f, [
      { event: 'event:card:update', payload: { id: 'one', text: 'Latest' } },
    ]);
    reply(f, pending, extra);
    expect(snapshots(f)).toHaveLength(1);
    expect(f.board.ready.value).toBe(true);
    expect(f.board.busy.value).toBe(false);
  });

  it.each(['requestId', 'boardId', 'joinRequestId'])(
    'ignores a forced repair ACK with a foreign %s',
    (field) => {
      const f = mount();
      const pending = probe(f);
      reply(f, pending, { needsSync: true, [field]: 'foreign' });
      expect(snapshots(f)).toHaveLength(0);
      expect(f.board.ready.value).toBe(true);
    },
  );

  it.each(['resnapshot', 'reconnect'])(
    'does not let an old progress ACK repair or clear the newer recovery after %s',
    (boundary) => {
      const f = mount();
      const old = probe(f);
      const oldCursor = { ...f.cursor };
      if (boundary === 'reconnect') {
        f.socket.server('disconnect');
        f.socket.server('connect');
      } else f.board.retry();
      sync(f);
      const current = probe(f);
      const before = snapshots(f).length;
      reply(f, old, { ...oldCursor, needsSync: true });
      expect(snapshots(f)).toHaveLength(before);
      reply(f, current, { revision: f.cursor.revision + 1 });
      expect(snapshots(f)).toHaveLength(before + 1);
      expect(f.board.ready.value).toBe(true);
      expect(f.board.busy.value).toBe(false);
    },
  );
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
describe('transient icebreaker renewal', () => {
  const initial = ['icebreakers.original'];
  const renewed = ['icebreakers.next', 'icebreakers.another'];
  const setup = () => {
    const f = mount({ snapshot: false });
    sync(f, {
      board: { ...state().board, phase: 'created' },
      icebreakers: initial,
    });
    return f;
  };
  const replySuccess = (call) =>
    call.reply({
      ok: true,
      commandId: call.data.commandId,
      joinRequestId: call.data.joinRequestId,
    });

  it('accepts the correlated transient ACK after applying the renewal event without a false error', async () => {
    const f = setup();
    const pending = f.board.command('icebreaker:renew');
    const call = commands(f)[0];
    batch(f, [{ event: 'event:icebreakers:renew', payload: renewed }]);
    replySuccess(call);
    expect(await pending).toMatchObject({
      ok: true,
      status: 'applied',
      commandId: call.data.commandId,
      joinRequestId: call.data.joinRequestId,
    });
    expect(f.board.state.icebreakers).toEqual(renewed);
    expect(f.board.busy.value).toBe(false);
    expect(f.board.ready.value).toBe(true);
    expect(harness.report).not.toHaveBeenCalled();
    expect(
      f.socket.calls.filter((call) => call.event === 'board:sync'),
    ).toHaveLength(0);
    expect(commands(f)).toHaveLength(1);
  });

  it.each(['uncorrelated success', 'unknown ACK', 'lost ACK'])(
    'keeps %s unknown and resnapshots without automatically regenerating again',
    async (mode) => {
      const f = setup();
      const pending = f.board.command('icebreaker:renew');
      const call = commands(f)[0];
      batch(f, [{ event: 'event:icebreakers:renew', payload: renewed }]);
      if (mode === 'uncorrelated success') call.reply({ ok: true });
      else if (mode === 'unknown ACK')
        call.reply({
          ok: false,
          status: 'unknown',
          code: 'COMMIT_UNKNOWN',
          retryable: true,
          commandId: call.data.commandId,
          joinRequestId: call.data.joinRequestId,
        });
      else vi.advanceTimersByTime(10000);
      expect(await pending).toMatchObject({
        ok: false,
        status: 'unknown',
        code: 'COMMIT_UNKNOWN',
        commandId: call.data.commandId,
      });
      expect(harness.report).toHaveBeenCalledTimes(1);
      expect(harness.report).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'COMMIT_UNKNOWN' }),
      );
      expect(f.board.state.icebreakers).toEqual(renewed);
      expect(
        f.socket.calls.filter((call) => call.event === 'board:sync'),
      ).toHaveLength(1);
      sync(f, {
        board: { ...state().board, phase: 'created' },
        icebreakers: renewed,
      });
      await flush();
      expect(f.board.state.icebreakers).toEqual(renewed);
      expect(f.board.busy.value).toBe(false);
      expect(f.board.ready.value).toBe(true);
      expect(commands(f)).toHaveLength(1);
    },
  );

  it('ignores an old binding renewal ACK without settling a new renewal or replaying the old one', async () => {
    const f = setup();
    const first = f.board.command('icebreaker:renew');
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
    expect((await first).ok).toBe(false);
    sync(f, {
      board: { ...state().board, phase: 'created' },
      icebreakers: initial,
    });
    expect(commands(f)).toHaveLength(1);
    const pending = f.board.command('icebreaker:renew');
    const current = commands(f)[1];
    expect(current.data.joinRequestId).not.toBe(old.data.joinRequestId);
    expect(current.data.commandId).not.toBe(old.data.commandId);
    const reports = harness.report.mock.calls.length;
    replySuccess(old);
    expect(f.board.busy.value).toBe(true);
    expect(f.board.state.icebreakers).toEqual(initial);
    expect(harness.report).toHaveBeenCalledTimes(reports);
    batch(f, [{ event: 'event:icebreakers:renew', payload: renewed }]);
    replySuccess(current);
    expect((await pending).ok).toBe(true);
    expect(f.board.state.icebreakers).toEqual(renewed);
    expect(f.board.busy.value).toBe(false);
    expect(commands(f)).toHaveLength(2);
  });
});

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

it('reuses bootstrap config on first connect and refreshes it once on transport reconnect', () => {
  const f = mount();
  expect(harness.refresh).not.toHaveBeenCalled();
  f.socket.server('disconnect');
  f.socket.server('connect');
  expect(harness.refresh).toHaveBeenCalledTimes(1);
  expect(harness.refresh).toHaveBeenCalledWith(
    expect.objectContaining({
      actorId: 'me',
      sessionId: 'session-one',
      generation: 0,
    }),
  );
  sync(f);
  expect(harness.refresh).toHaveBeenCalledTimes(1);
  expect(commands(f)).toHaveLength(0);
});

const presentationSession = '11111111-1111-4111-8111-111111111111';
const visibilityFlags = (patch = {}) => ({
  hide_ideas: false,
  hide_votes: false,
  ...patch,
});
function visibilityControl(f, patch) {
  batch(f, [
    {
      event: 'state:board:visibility',
      payload: { id: 'board', ...visibilityFlags(patch) },
    },
  ]);
}
it.each([true, false])(
  'allowed populated reveal retains raw state, no sync and the editor (ideas=%s)',
  async (ideas) => {
    const f = mount({ snapshot: false });
    sync(f, {
      board: {
        ...state().board,
        phase: 'brainstorm',
        ...visibilityFlags(ideas ? { hide_ideas: true } : { hide_votes: true }),
      },
      cards: [
        ...state().cards,
        {
          id: 'foreign',
          author: 'other',
          text: 'Foreign text',
          likes: ideas ? [] : ['me', 'other'],
        },
      ],
    });
    const cardId = ideas ? 'one' : 'foreign';
    const started = f.board.beginEdit(
      f.board.rawState.cards.find((card) => card.id === cardId),
    );
    const edit = { cardId, editId: 'blind-lease', userId: 'me', name: 'Me' };
    batch(f, [{ event: 'event:card:editing', payload: edit }]);
    ack(f, commands(f).at(-1), { edit });
    await started;
    const editor = f.board.activeEdit.value;
    editor.text = 'Preserved allowed draft';
    const readsBefore = f.socket.calls.filter((call) =>
      ['board:join', 'board:sync'].includes(call.event),
    ).length;
    if (ideas) {
      expect(f.board.state.cards.map((card) => card.id)).toEqual(['one']);
      batch(f, [
        {
          event: 'event:card:update',
          payload: { id: 'foreign', text: 'Fresh hidden text' },
        },
      ]);
      expect(f.board.state.cards).toHaveLength(1);
      expect(
        f.board.rawState.cards.find((card) => card.id === 'foreign').text,
      ).toBe('Fresh hidden text');
    } else {
      expect(
        f.board.state.cards.find((card) => card.id === 'foreign').likes,
      ).toBeNull();
    }
    visibilityControl(f, {});
    await flush();
    expect(f.board.activeEdit.value).toBe(editor);
    expect(editor.text).toBe('Preserved allowed draft');
    expect(f.board.activeEdit.value.editId).toBe(edit.editId);
    expect(f.board.state.cards.find((card) => card.id === 'foreign').text).toBe(
      ideas ? 'Fresh hidden text' : 'Foreign text',
    );
    expect(
      f.board.rawState.cards.find((card) => card.id === 'foreign').likes,
    ).toEqual(ideas ? [] : ['me', 'other']);
    expect(f.board.usedLikes.value).toBe(ideas ? 0 : 1);
    expect(
      f.socket.calls.filter((call) =>
        ['board:join', 'board:sync'].includes(call.event),
      ),
    ).toHaveLength(readsBefore);
    expect(
      f.socket.calls.some((call) => call.event === 'card:edit:cancel'),
    ).toBe(false);
  },
);
it.each(['created', 'brainstorm'])(
  'initial Blind %s snapshot never exposes foreign cards in the display projection',
  async (phase) => {
    const f = mount({ snapshot: false });
    const seen = [];
    const stop = (await import('vue')).watch(
      () => f.board.state.cards.map((card) => card.id),
      (ids) => seen.push(ids),
      { flush: 'sync' },
    );
    sync(f, {
      board: {
        ...state().board,
        phase,
        hide_ideas: true,
        hide_votes: true,
      },
      cards: [
        ...state().cards.map((card) => ({ ...card, likes: ['me', 'other'] })),
        {
          id: 'foreign',
          author: 'other',
          text: 'Full transport data',
          likes: [],
        },
      ],
    });
    expect(f.board.rawState.cards).toHaveLength(2);
    expect(f.board.state.cards.map((card) => card.id)).toEqual(['one']);
    expect(seen.flat()).not.toContain('foreign');
    expect(f.board.state.cards[0].likes).toBeNull();
    expect(f.board.state.cards[0].likedByMe).toBe(true);
    expect(f.board.usedLikes.value).toBe(1);
    expect(
      f.board.state.cards.find((card) => card.id === 'foreign'),
    ).toBeUndefined();
    expect(
      f.board.rawState.cards.find((card) => card.id === 'foreign').text,
    ).toBe('Full transport data');
    stop();
  },
);

it('reveals a populated preparation view from ordinary flags without a new snapshot', async () => {
  const f = mount({ snapshot: false });
  sync(f, {
    board: {
      ...state().board,
      phase: 'created',
      hide_ideas: true,
      hide_votes: true,
    },
    cards: [
      ...state().cards,
      {
        id: 'foreign',
        author: 'other',
        text: 'Retained source',
        likes: ['other'],
      },
    ],
  });
  const readsBefore = f.socket.calls.filter((call) =>
    ['board:join', 'board:sync'].includes(call.event),
  ).length;
  expect(f.board.state.cards.map((card) => card.id)).toEqual(['one']);
  visibilityControl(f, { hide_ideas: false, hide_votes: false });
  await flush();
  expect(f.board.state.cards).toBe(f.board.rawState.cards);
  expect(
    f.board.state.cards.find((card) => card.id === 'foreign'),
  ).toMatchObject({ text: 'Retained source', likes: ['other'] });
  expect(
    f.socket.calls.filter((call) =>
      ['board:join', 'board:sync'].includes(call.event),
    ),
  ).toHaveLength(readsBefore);
});
it('Blind vote view masks full ordinary updates while quota and reveal use the live backing state', () => {
  const f = mount({ snapshot: false });
  sync(f, { board: { ...state().board, hide_votes: true } });
  batch(f, [
    {
      event: 'event:card:like',
      payload: { id: 'one', likes: ['me', 'other'] },
    },
  ]);
  expect(f.board.rawState.cards[0].likes).toEqual(['me', 'other']);
  expect(f.board.state.cards[0].likes).toBeNull();
  expect(f.board.state.cards[0].likedByMe).toBe(true);
  expect(f.board.usedLikes.value).toBe(1);
  visibilityControl(f, {});
  expect(f.board.state.cards[0].likes).toEqual(['me', 'other']);
});
it('a permitted vote reveal preserves a late foreign START when ideas are public', async () => {
  const f = mount({ snapshot: false });
  sync(f, {
    board: { ...state().board, phase: 'brainstorm', hide_votes: true },
  });
  f.board.rawState.cards[0].author = 'other';
  const started = f.board.beginEdit(f.board.rawState.cards[0]);
  const request = commands(f).at(-1);
  const edit = {
    cardId: 'one',
    editId: 'late-lease',
    userId: 'me',
    name: 'Me',
  };
  batch(f, [{ event: 'event:card:editing', payload: edit }]);
  visibilityControl(f, {});
  ack(f, request, { edit });
  expect(await started).toBe(true);
  expect(f.board.activeEdit.value.editId).toBe(edit.editId);
  expect(f.socket.calls.some((call) => call.event === 'card:edit:cancel')).toBe(
    false,
  );
});
it('a queued foreign UI intent remains eligible during an allowed vote reveal', async () => {
  const f = mount({ snapshot: false });
  sync(f, { board: { ...state().board, hide_votes: true } });
  f.board.rawState.cards.push({
    id: 'foreign',
    author: 'other',
    text: 'Foreign',
    likes: [],
  });
  const first = like(f);
  const firstCall = commands(f).at(-1);
  const pendingDelete = f.board.command('card:delete', { cardId: 'foreign' });
  visibilityControl(f, {});
  ack(f, firstCall);
  await first;
  const actual = commands(f).at(-1);
  expect(actual.event).toBe('card:delete');
  ack(f, actual);
  expect((await pendingDelete).status).toBe('applied');
});
it('a queued own UI intent remains eligible through an allowed vote reveal', async () => {
  const f = mount({ snapshot: false });
  sync(f, { board: { ...state().board, hide_votes: true } });
  const first = like(f);
  const firstCall = commands(f).at(-1);
  const ownDelete = f.board.command('card:delete', { cardId: 'one' });
  visibilityControl(f, {});
  ack(f, firstCall);
  await first;
  const actual = commands(f).at(-1);
  expect(actual.event).toBe('card:delete');
  ack(f, actual);
  expect((await ownDelete).status).toBe('applied');
});
it('Blind view retains comment actions on visible cards instead of interpreting a comment id as a card id', () => {
  const f = mount({ snapshot: false });
  sync(f, {
    board: { ...state().board, phase: 'brainstorm', hide_ideas: true },
  });
  const global = harness.session.config.policies.global;
  harness.session.config.policies.global = {
    ...global,
    'comment:delete': ['owner'],
  };
  try {
    expect(
      f.board.can('comment:delete', {
        id: 'comment',
        card: 'one',
        author: 'me',
      }),
    ).toBe(true);
    expect(
      f.board.can('comment:delete', {
        id: 'comment',
        card: 'foreign',
        author: 'me',
      }),
    ).toBe(false);
  } finally {
    harness.session.config.policies.global = global;
  }
});
const presentationTarget = '22222222-2222-4222-8222-222222222222';
const presentation = (version, sessionId = presentationSession) => ({
  version,
  sessionId,
  targetCardId: sessionId ? presentationTarget : null,
  targetGeneration: sessionId ? 1 : null,
  visitedRootCardIds: sessionId ? [presentationTarget] : [],
  leaderLostDeadline: null,
});
function discussion() {
  const f = mount({ snapshot: false });
  sync(f, { board: { ...state().board, phase: 'discussion' } });
  return f;
}
it.each([undefined, 'visibility-v1', 'presentation-v2'])(
  'Prep-capable protocol rejects old %s snapshots without changing the identity',
  (boardProtocol) => {
    const f = mount({ snapshot: false });
    expect(latestJoin(f).data.boardProtocol).toBe('anonymous-v3');
    sync(f, { boardProtocol });
    expect(f.board.ready.value).toBe(false);
    expect(f.board.failure.value.message).toBe('PROTOCOL_MISMATCH');
    expect(f.socket.connected).toBe(false);
    expect(f.board.state.cards).toEqual([]);
    expect(harness.session.sessionId).toBe('session-one');
    expect(harness.logout).not.toHaveBeenCalled();
  },
);
it('authoritative start before a missing ACK frees Stop without pretending this caller won the same-target race', async () => {
  const f = discussion();
  const start = f.board.startPresentation(presentationTarget);
  const pendingStart = commands(f).at(-1);
  expect(pendingStart.data).toMatchObject({
    epoch: 'process',
    expectedVersion: 0,
    targetCardId: presentationTarget,
  });
  // Another leader may have won this exact target. The frame proves the state,
  // not ownership/applied status of our unanswered command.
  batch(f, [{ event: 'state:presentation', payload: presentation(1) }]);
  expect((await start).status).toBe('unknown');
  expect(f.board.busy.value).toBe(false);
  expect(harness.report).not.toHaveBeenCalled();
  const stop = f.board.stopPresentation();
  const pendingStop = commands(f).at(-1);
  expect(pendingStop.event).toBe('presentation:stop');
  expect(pendingStop.data.sessionId).toBe(presentationSession);
  pendingStart.reply({
    ok: false,
    code: 'PRESENTATION_ALREADY_ACTIVE',
    commandId: pendingStart.data.commandId,
  });
  expect(f.board.state.presentation).toEqual(presentation(1));
  const next = '33333333-3333-4333-8333-333333333333';
  // Followers may receive stop and another leader's start in one Vue flush.
  batch(f, [
    { event: 'state:presentation', payload: presentation(2, null) },
    { event: 'state:presentation', payload: presentation(3, next) },
  ]);
  expect((await stop).status).toBe('unknown');
  ack(f, pendingStop);
  expect(f.board.state.presentation).toEqual(presentation(3, next));
  expect(f.board.busy.value).toBe(false);
  const newStop = f.board.stopPresentation();
  const newCall = commands(f).at(-1);
  expect(newCall.data.sessionId).toBe(next);
  expect(newCall.data.commandId).not.toBe(pendingStop.data.commandId);
  ack(f, newCall);
  await newStop;
  expect(f.board.state.presentation).toEqual(presentation(3, next));
});
it('unobserved presentation retry keeps its immutable command and a late old ACK cannot replace the authoritative state', async () => {
  const f = discussion();
  const pending = f.board.startPresentation(presentationTarget);
  const original = commands(f).at(-1);
  original.reply(undefined, new Error('TIMEOUT'));
  sync(f, { board: { ...state().board, phase: 'discussion' } });
  const retry = commands(f).at(-1);
  expect(retry.data.commandId).toBe(original.data.commandId);
  expect(retry.data.expectedVersion).toBe(0);
  batch(f, [{ event: 'state:presentation', payload: presentation(1) }]);
  expect((await pending).status).toBe('unknown');
  original.reply({
    ok: true,
    commandId: original.data.commandId,
    presentation: presentation(0),
  });
  expect(f.board.state.presentation).toEqual(presentation(1));
});
it('current retry binding can observe a presentation after reconnect without accepting a late old ACK', async () => {
  const f = discussion();
  const pending = f.board.startPresentation(presentationTarget);
  const old = commands(f).at(-1);
  f.socket.server('disconnect');
  f.socket.server('connect');
  sync(f, { board: { ...state().board, phase: 'discussion' } });
  const resent = commands(f).at(-1);
  expect(resent.data.commandId).toBe(old.data.commandId);
  expect(resent.data.joinRequestId).not.toBe(old.data.joinRequestId);
  batch(f, [{ event: 'state:presentation', payload: presentation(1) }]);
  expect((await pending).status).toBe('unknown');
  old.reply({
    ok: false,
    commandId: old.data.commandId,
    code: 'PRESENTATION_STALE',
  });
  expect(f.board.state.presentation).toEqual(presentation(1));
  expect(f.board.busy.value).toBe(false);
});
it('discussion pauses the existing editor object, stops SAVE/heartbeat and never auto-resumes its old lease', async () => {
  const f = mount();
  const started = f.board.beginEdit({ id: 'one', text: 'Original' });
  const edit = { cardId: 'one', editId: 'lease', userId: 'me', name: 'Me' };
  batch(f, [{ event: 'event:card:editing', payload: edit }]);
  ack(f, commands(f)[0], { edit });
  await started;
  await flush();
  const existing = f.board.activeEdit.value;
  existing.text = 'Retained private input';
  batch(f, [{ event: 'state:board:phase', payload: { phase: 'discussion' } }]);
  await flush();
  expect(f.board.activeEdit.value).toBe(existing);
  expect(f.board.editPaused.value).toBe(true);
  expect(f.board.editUsable.value).toBe(false);
  expect(await f.board.saveEdit()).toBe(false);
  vi.advanceTimersByTime(10000);
  expect(
    f.socket.calls.filter((call) => call.event === 'card:edit:heartbeat'),
  ).toHaveLength(0);
  expect(existing.text).toBe('Retained private input');
  batch(f, [{ event: 'state:board:phase', payload: { phase: 'voting' } }]);
  await flush();
  expect(f.board.editUsable.value).toBe(false);
  expect(f.board.activeEdit.value).toBe(existing);
  f.board.cancelEdit();
  expect(f.board.activeEdit.value).toBeNull();
});
it('a malformed presentation change rejects the whole client batch before an earlier card patch can be applied', () => {
  const f = mount();
  batch(f, [
    {
      event: 'event:card:update',
      payload: { id: 'one', text: 'Partial update must not appear' },
    },
    {
      event: 'state:presentation',
      payload: {
        version: 1,
        sessionId: null,
        targetCardId: presentationTarget,
        leaderLostDeadline: null,
      },
    },
  ]);
  expect(f.board.state.cards[0].text).toBe('Original');
  expect(f.board.state.presentation).toEqual(state().presentation);
  expect(f.socket.calls.some((call) => call.event === 'board:sync')).toBe(true);
});

describe('comment pending visual metadata', () => {
  it('keeps comment exclusivity and clears its visual reason after the correlated ACK', async () => {
    const f = mount();
    const comment = f.board.command('comment:create', {
      cardId: 'one',
      text: 'One comment',
    });
    expect(f.board.busy.value).toBe(true);
    expect(f.board.commentOnlyBusy.value).toBe(true);
    expect((await f.board.command('timer:start', { minutes: 10 })).code).toBe(
      'COMMAND_BUSY',
    );
    expect(commands(f)).toHaveLength(1);
    ack(f, commands(f)[0]);
    expect((await comment).status).toBe('applied');
    expect(f.board.busy.value).toBe(false);
    expect(f.board.commentOnlyBusy.value).toBe(false);
  });
  it('classifies a queued comment behind a background like without changing delivery order', async () => {
    const f = mount();
    const vote = like(f);
    const comment = f.board.command('comment:create', {
      cardId: 'one',
      text: 'Queued comment',
    });
    expect(f.board.commentOnlyBusy.value).toBe(true);
    expect(commands(f).map((call) => call.event)).toEqual(['card:like']);
    ack(f, commands(f)[0]);
    expect(commands(f).map((call) => call.event)).toEqual([
      'card:like',
      'comment:create',
    ]);
    expect(f.board.busy.value).toBe(true);
    expect(f.board.commentOnlyBusy.value).toBe(true);
    ack(f, commands(f)[1]);
    await Promise.all([vote, comment]);
    expect(f.board.commentOnlyBusy.value).toBe(false);
    const timer = f.board.command('timer:stop');
    expect(f.board.busy.value).toBe(true);
    expect(f.board.commentOnlyBusy.value).toBe(false);
    ack(f, commands(f)[2]);
    await timer;
  });
  it('does not classify an exclusive REST operation and clears comment metadata on cancellation', async () => {
    const f = mount();
    let finish;
    const rest = f.board.runExclusive(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await flush();
    expect(f.board.busy.value).toBe(true);
    expect(f.board.commentOnlyBusy.value).toBe(false);
    finish({ ok: true, status: 'applied' });
    await rest;
    const comment = f.board.command('comment:create', {
      cardId: 'one',
      text: 'Cancelled comment',
    });
    expect(f.board.commentOnlyBusy.value).toBe(true);
    f.unmount();
    expect((await comment).status).toBe('cancelled');
    expect(f.board.busy.value).toBe(false);
    expect(f.board.commentOnlyBusy.value).toBe(false);
  });
});

describe('R12 exact anonymous ownership', () => {
  it('checks the final private lease once for an entire release/acquire batch', async () => {
    const f = mount({ snapshot: false });
    sync(f, anonymousState());
    const editor = await anonymousEditor(f);
    const observed = [];
    const stop = watch(f.board.editUsable, (usable) => observed.push(usable), {
      flush: 'sync',
    });
    batch(f, [
      {
        event: 'event:card:editing',
        payload: { cardId: 'one', editing: false },
      },
      { event: 'state:edit:own', payload: null },
      {
        event: 'event:card:editing',
        payload: { cardId: 'one', editing: true },
      },
      {
        event: 'state:edit:own',
        payload: { cardId: 'one', editId: editor.editId },
      },
    ]);
    await flush();
    expect(observed).toEqual([]);
    expect(f.board.activeEdit.value).toBe(editor);
    expect(f.board.editUsable.value).toBe(true);
    stop();
  });
  const showing = () => ({
    version: 1,
    sessionId: '11111111-1111-4111-8111-111111111111',
    targetCardId: '22222222-2222-4222-8222-222222222222',
    targetGeneration: 1,
    leaderLostDeadline: null,
    visitedRootCardIds: ['22222222-2222-4222-8222-222222222222'],
  });
  it('accepts anonymous reactions and derives a self cooldown from ACK and rate limits', async () => {
    const f = mount({ snapshot: false });
    sync(f, { ...anonymousState(), presentation: showing() });
    const sent = f.board.sendPresentationReaction('heart');
    ack(f, commands(f).at(-1));
    await sent;
    expect(f.board.reactionUntil.value).toBe(Date.now() + 8000);
    f.socket.server('board:signal', {
      ...f.cursor,
      event: 'event:presentation:reaction',
      payload: {
        sessionId: showing().sessionId,
        targetGeneration: 1,
        eventId: '33333333-3333-4333-8333-333333333333',
        emoji: 'heart',
        createdAt: Date.now(),
        expiresAt: Date.now() + 2000,
      },
    });
    expect(f.board.reactions.value).toHaveLength(1);
    expect(f.board.reactions.value[0]).not.toHaveProperty('actorId');
    vi.advanceTimersByTime(8000);
    const limited = f.board.sendPresentationReaction('heart');
    const call = commands(f).at(-1);
    call.reply({
      ok: false,
      commandId: call.data.commandId,
      code: 'RATE_LIMITED',
      retryAfterMs: 2500,
    });
    await limited;
    expect(f.board.reactionUntil.value).toBe(Date.now() + 2500);
  });
  it('a late successful reaction ACK cannot affect a replacement binding', async () => {
    const f = mount({ snapshot: false });
    sync(f, { ...anonymousState(), presentation: showing() });
    const sent = f.board.sendPresentationReaction('heart');
    const call = commands(f).at(-1);
    f.socket.server('disconnect');
    f.socket.server('connect');
    sync(f, { ...anonymousState(), presentation: showing() });
    ack(f, call);
    await sent;
    expect(f.board.reactionUntil.value).toBe(0);
  });
  it.each([true, false])(
    'keeps only an eligible own editor through demotion (mine=%s)',
    async (mine) => {
      const f = mount({ snapshot: false });
      sync(f, anonymousState(mine));
      const original = await anonymousEditor(f);
      original.text = 'Unsaved private draft';
      expect(original).not.toHaveProperty('userId');
      expect(original).not.toHaveProperty('socketId');
      batch(f, [
        {
          event: 'event:role:set',
          payload: { client: 'me', role: 'participant' },
        },
        ...(!mine
          ? [
              {
                event: 'event:card:editing',
                payload: { cardId: 'one', editing: false },
              },
              { event: 'state:edit:own', payload: null },
            ]
          : []),
      ]);
      await flush();
      if (mine) {
        expect(f.board.activeEdit.value).toBe(original);
        expect(original.text).toBe('Unsaved private draft');
        expect(f.board.editUsable.value).toBe(true);
        expect(
          commands(f).filter((call) => call.event === 'card:edit:start'),
        ).toHaveLength(1);
      } else {
        expect(f.board.activeEdit.value).toBeNull();
        expect(f.board.editUsable.value).toBe(false);
      }
    },
  );
  it('a release then another socket acquire on the same card cannot retain the old editor', async () => {
    const f = mount({ snapshot: false });
    sync(f, anonymousState());
    await anonymousEditor(f);
    batch(f, [
      {
        event: 'event:card:editing',
        payload: { cardId: 'one', editing: false },
      },
      { event: 'state:edit:own', payload: null },
      {
        event: 'event:card:editing',
        payload: { cardId: 'one', editing: true },
      },
    ]);
    await flush();
    expect(f.board.isCardLocked('one')).toBe(true);
    expect(f.board.activeEdit.value).toBeNull();
    expect(f.board.rawState.edits).toEqual([{ cardId: 'one', editing: true }]);
  });
  it('recovers a lost START using private snapshot ownEdit without editor user IDs', async () => {
    const f = mount({ snapshot: false });
    sync(f, anonymousState());
    const pending = f.board.beginEdit(f.board.state.cards[0]);
    f.board.retry();
    sync(f, {
      ...anonymousState(),
      edits: [{ cardId: 'one', editing: true }],
      ownEdit: { cardId: 'one', editId: 'private-recovered' },
    });
    expect(await pending).toBe(true);
    expect(f.board.activeEdit.value.editId).toBe('private-recovered');
    expect(
      commands(f).filter((call) => call.event === 'card:edit:start'),
    ).toHaveLength(1);
  });
  it('a second socket of the same identity sees occupancy without obtaining a private lease', () => {
    const f = mount({ snapshot: false });
    sync(f, {
      ...anonymousState(),
      edits: [{ cardId: 'one', editing: true }],
      ownEdit: null,
    });
    expect(f.board.can('card:edit', f.board.state.cards[0])).toBe(true);
    expect(f.board.isCardLocked('one')).toBe(true);
    expect(f.board.editUsable.value).toBe(false);
    expect(f.board.activeEdit.value).toBeNull();
  });
  it('uses self flags through Blind, patches, sorting and budget without raw author or voter IDs', () => {
    const f = mount({ snapshot: false });
    sync(f, {
      ...anonymousState(),
      board: { ...anonymousState().board, hide_ideas: true, hide_votes: true },
      cards: [
        ...anonymousState().cards.map((card) => ({
          ...card,
          author: 'legacy',
          likes: ['legacy'],
          likesCount: 2,
          likedByMe: true,
        })),
        {
          id: 'other',
          text: 'Foreign',
          isMine: false,
          likesCount: 1,
          likedByMe: true,
        },
      ],
    });
    expect(f.board.state.cards.map((card) => card.id)).toEqual(['one']);
    expect(f.board.state.cards[0].likesCount).toBeNull();
    expect(f.board.usedLikes.value).toBe(2);
    expect(f.board.rawState.cards[0]).not.toHaveProperty('author');
    expect(f.board.rawState.cards[0]).not.toHaveProperty('likes');
    batch(f, [
      {
        event: 'event:card:like',
        payload: { id: 'one', column: 'a', likesCount: 1, likedByMe: false },
      },
    ]);
    expect(f.board.rawState.cards[0]).toMatchObject({
      isMine: true,
      text: 'Original',
      likesCount: 1,
    });
    expect(f.board.usedLikes.value).toBe(1);
  });
});
