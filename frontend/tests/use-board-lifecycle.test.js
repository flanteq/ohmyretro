import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const harness = vi.hoisted(() => ({
  hooks: [],
  socket: null,
  replace: vi.fn(),
}));
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
vi.mock('vue', async () => ({
  ...(await vi.importActual('vue')),
  onBeforeUnmount: (callback) => harness.hooks.push(callback),
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: harness.replace }),
}));
vi.mock('socket.io-client', () => ({ io: () => harness.socket }));
vi.mock('../src/lib/session', async () => {
  const { reactive } = await vi.importActual('vue');
  const session = reactive({
    user: { id: 'alice' },
    sessionId: 'session',
    generation: 0,
    suspended: false,
    config: {
      policies: { global: { 'card:edit': ['owner'] }, board: {}, phase: {} },
    },
  });
  return {
    session,
    notify: vi.fn(),
    report: vi.fn(),
    endSession: vi.fn(),
    refreshSession: vi.fn(),
    captureSession: () => ({
      actorId: session.user.id,
      sessionId: session.sessionId,
      generation: session.generation,
    }),
    isSessionCurrent: (actor) =>
      actor.actorId === session.user.id &&
      actor.sessionId === session.sessionId &&
      actor.generation === session.generation,
  };
});
import { effectScope, nextTick } from 'vue';
import { session } from '../src/lib/session';
import { useBoard } from '../src/lib/useBoard';
const scopes = [],
  boardId = 'board',
  cardId = 'card';
let values;
class Socket {
  connected = false;
  frames = [];
  handlers = new Map();
  on(event, callback) {
    this.handlers.set(event, callback);
    return this;
  }
  fire(event, value) {
    this.handlers.get(event)?.(value);
  }
  connect() {
    this.connected = true;
    this.fire('connect');
  }
  disconnect() {
    this.connected = false;
    this.fire('disconnect');
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  timeout() {
    return this;
  }
  emit(event, payload, callback) {
    this.frames.push({ event, payload, callback });
  }
  latest(event) {
    return this.frames.filter((frame) => frame.event === event).at(-1);
  }
}
function mount(generation) {
  const socket = (harness.socket = new Socket()),
    scope = effectScope();
  scopes.push(scope);
  const board = scope.run(() => useBoard(boardId));
  board.bootstrap(
    generation === undefined ? {} : { lifecycleGeneration: generation },
  );
  board.connect();
  socket.connect();
  respondJoin({ board, socket }, generation);
  return { board, socket };
}
function respondJoin({ socket }, generation, overrides = {}) {
  const join = socket.latest('board:join');
  const capability =
    generation === undefined ? {} : { lifecycleGeneration: generation };
  join.callback(null, {
    ...join.payload,
    ok: true,
    boardProtocol: 'anonymous-v3',
    ...capability,
  });
  socket.fire('board:state', {
    ...join.payload,
    boardProtocol: 'anonymous-v3',
    epoch: 'epoch',
    subscriptionId: 'subscription',
    revision: 0,
    board: {
      id: boardId,
      name: 'Synthetic',
      phase: 'brainstorm',
      ...capability,
    },
    columns: [{ id: 'ideas', name: 'Ideas' }],
    cards: [
      { id: cardId, column: 'ideas', author: 'alice', text: 'Server text' },
    ],
    comments: [],
    edits: [],
    actionItems: [],
    icebreakers: [],
    ownEdit: null,
    users: [{ id: session.user.id, name: 'Synthetic actor', role: 'owner' }],
    presentation: {
      version: 0,
      sessionId: null,
      targetCardId: null,
      targetGeneration: null,
      leaderLostDeadline: null,
      visitedRootCardIds: [],
    },
    presentationHands: {
      sessionId: null,
      version: 0,
      entries: [],
      ownHand: null,
    },
    ...overrides,
  });
}
async function begin(scope, generation, editId) {
  const pending = scope.board.beginEdit(scope.board.rawState.cards[0]);
  const frame = scope.socket.latest('card:edit:start');
  expect(frame).toBeTruthy();
  scope.board.rawState.edits = [{ cardId, editId, userId: session.user.id }];
  frame.callback(null, {
    ok: true,
    status: 'applied',
    commandId: frame.payload.commandId,
    edit: { cardId, editId },
    ...(generation === undefined ? {} : { lifecycleGeneration: generation }),
  });
  expect(await pending).toBe(true);
  await nextTick();
  return frame;
}
beforeEach(() => {
  vi.useFakeTimers();
  harness.hooks = [];
  harness.replace.mockClear();
  session.user = { id: 'alice' };
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  });
  const document = new EventTarget();
  Object.assign(document, {
    visibilityState: 'visible',
    title: '',
    querySelector: () => null,
  });
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  for (const callback of harness.hooks) callback();
  for (const scope of scopes.splice(0)) scope.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it.each([undefined, '0', '2'])(
  'binds new socket joins and edit requests to capability %s without inventing absent fields',
  async (generation) => {
    const scope = mount(generation);
    expect(scope.board.ready.value).toBe(true);
    const join = scope.socket.latest('board:join').payload;
    expect(join.expectedLifecycleGeneration).toBe(generation);
    if (generation === undefined)
      expect(join).not.toHaveProperty('expectedLifecycleGeneration');
    const edit = await begin(scope, generation, 'lease');
    expect(edit.payload.expectedLifecycleGeneration).toBe(generation);
    await vi.advanceTimersByTimeAsync(10000);
    expect(
      scope.socket.latest('card:edit:heartbeat').payload
        .expectedLifecycleGeneration,
    ).toBe(generation);
    scope.board.presence('card:grab', cardId);
    expect(
      scope.socket.latest('card:grab').payload.expectedLifecycleGeneration,
    ).toBe(generation);
  },
);
it('retires old leases/producers and preserves actor-isolated text for a manual new lease after restore/reload', async () => {
  const old = mount('0');
  await begin(old, '0', 'old-lease');
  old.board.activeEdit.value.text = 'Interrupted manual draft';
  expect(old.board.bootstrap({ lifecycleGeneration: '2' })).toBe(false);
  await nextTick();
  expect(old.board.activeEdit.value).toBe(null);
  const heartbeats = old.socket.frames.filter(
    (frame) => frame.event === 'card:edit:heartbeat',
  ).length;
  await vi.advanceTimersByTimeAsync(20000);
  expect(
    old.socket.frames.filter((frame) => frame.event === 'card:edit:heartbeat'),
  ).toHaveLength(heartbeats);
  expect(values.get('retro-card-edit:alice:board:card')).toBe(
    'Interrupted manual draft',
  );
  expect(harness.replace).toHaveBeenCalledWith('/myboards');
  session.user = { id: 'bob' };
  await nextTick();
  const second = mount('2');
  await begin(second, '2', 'bob-new-lease');
  expect(second.board.activeEdit.value.text).toBe('Server text');
  session.user = { id: 'alice' };
  await nextTick();
  const reloaded = mount('2');
  const edit = await begin(reloaded, '2', 'alice-new-lease');
  expect(edit.payload.expectedLifecycleGeneration).toBe('2');
  expect(reloaded.board.activeEdit.value.editId).toBe('alice-new-lease');
  expect(reloaded.board.activeEdit.value.text).toBe('Interrupted manual draft');
  expect(
    reloaded.socket.frames.some((frame) => frame.event === 'card:edit:save'),
  ).toBe(false);
});
it('retries the exact legacy command after reconnect even when capability zero is now published', async () => {
  const scope = mount(undefined);
  const pending = scope.board.command('phase:set', { targetPhase: 'voting' });
  const original = scope.socket.latest('phase:set');
  scope.board.bootstrap({ lifecycleGeneration: '0' });
  scope.socket.disconnect();
  scope.socket.connect();
  respondJoin(scope, '0');
  const retry = scope.socket.latest('phase:set');
  expect(retry.payload.commandId).toBe(original.payload.commandId);
  expect(retry.payload).not.toHaveProperty('expectedLifecycleGeneration');
  retry.callback(null, {
    ok: true,
    status: 'applied',
    commandId: retry.payload.commandId,
    lifecycleGeneration: '0',
  });
  expect((await pending).ok).toBe(true);
});
it('does not apply or retry a late command ACK from a retired board generation', async () => {
  const scope = mount('0');
  const pending = scope.board.command('phase:set', { targetPhase: 'voting' });
  const old = scope.socket.latest('phase:set');
  scope.board.bootstrap({ lifecycleGeneration: '2' });
  expect((await pending).status).toBe('cancelled');
  old.callback(null, {
    ok: true,
    status: 'applied',
    commandId: old.payload.commandId,
    lifecycleGeneration: '0',
  });
  expect(
    scope.socket.frames.filter((frame) => frame.event === 'phase:set'),
  ).toHaveLength(1);
  expect(scope.board.ready.value).toBe(false);
});
it.each([
  'card:create',
  'card:delete',
  'card:like',
  'card:move',
  'card:group',
  'card:edit:start',
  'card:edit:save',
  'comment:create',
  'comment:delete',
  'action-item:create',
  'action-item:update',
  'action-item:delete',
  'action-item:status:set',
  'timer:start',
  'timer:stop',
  'likes:limit',
  'role:set',
  'visibility:set',
  'phase:set',
  'icebreaker:renew',
  'presentation:start',
  'presentation:stop',
  'presentation:switch',
])(
  'freezes generation on the shared socket command producer %s',
  async (event) => {
    const scope = mount('2');
    const pending = scope.board.command(
      event,
      event === 'card:like' ? { cardId, liked: true } : {},
    );
    const frame = scope.socket.latest(event);
    expect(frame.payload.expectedLifecycleGeneration).toBe('2');
    frame.callback(null, {
      ok: true,
      status: 'applied',
      commandId: frame.payload.commandId,
      lifecycleGeneration: '2',
    });
    expect((await pending).ok).toBe(true);
  },
);
it.each(['alice', 'bob'])(
  'keeps text for a %s-owned card across abrupt reload and requires a fresh lease after reconnect',
  async (author) => {
    const first = mount('2');
    first.board.rawState.cards[0].author = author;
    await begin(first, '2', 'original-lease');
    first.board.activeEdit.value.text = 'Draft before hard reload';
    // A hard reload may skip component cleanup entirely.
    expect(values.get('retro-card-edit:alice:board:card')).toBe(
      'Draft before hard reload',
    );
    const reloaded = mount('2');
    expect(reloaded.board.activeEdit.value).toBe(null);
    expect(
      reloaded.socket.frames.some((frame) =>
        frame.event.startsWith('card:edit:'),
      ),
    ).toBe(false);
    await begin(reloaded, '2', 'reloaded-lease');
    expect(reloaded.board.activeEdit.value.text).toBe(
      'Draft before hard reload',
    );
    reloaded.socket.disconnect();
    await nextTick();
    expect(reloaded.board.activeEdit.value).toBe(null);
    reloaded.socket.connect();
    respondJoin(reloaded, '2', {
      ownEdit: { cardId, editId: 'reloaded-lease' },
      edits: [{ cardId, editId: 'reloaded-lease', userId: 'alice' }],
    });
    expect(reloaded.board.activeEdit.value).toBe(null);
    await begin(reloaded, '2', 'fresh-lease');
    expect(reloaded.board.activeEdit.value.editId).toBe('fresh-lease');
    expect(reloaded.board.activeEdit.value.text).toBe(
      'Draft before hard reload',
    );
    expect(
      reloaded.socket.frames.some((frame) => frame.event === 'card:edit:save'),
    ).toBe(false);
    first.board.cancelEdit();
    reloaded.board.cancelEdit();
  },
);
it('rejects malformed bootstrap generations before connecting a producer', () => {
  const socket = (harness.socket = new Socket()),
    scope = effectScope();
  scopes.push(scope);
  const board = scope.run(() => useBoard(boardId));
  expect(board.bootstrap({ lifecycleGeneration: '02' })).toBe(false);
  board.connect();
  expect(socket.frames).toHaveLength(0);
  expect(board.ready.value).toBe(false);
  expect(board.failure.value.code).toBe('PROTOCOL_MISMATCH');
});
