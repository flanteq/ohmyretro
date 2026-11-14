import { describe, expect, it } from 'vitest';
import {
  acceptBoardEvent,
  acceptBoardSnapshot,
  createBoardStream,
  restartBoardStream,
} from '../src/lib/board-stream';

const meta = (revision, patch = {}) => ({
  boardId: 'board-a',
  subscriptionId: 'stream-a',
  epoch: 'process-a',
  revision,
  ...patch,
});
const event = (
  revision,
  changes = [
    { event: 'event:card:create', payload: { id: `card-${revision}` } },
  ],
  patch = {},
) => ({ ...meta(revision, patch), changes });
const snapshot = (revision, patch = {}) => ({
  ...meta(revision, patch),
  board: { id: 'board-a' },
  cards: [],
});
const install = (stream, frame = snapshot(0)) =>
  acceptBoardSnapshot(stream, frame, stream.generation).stream;
const deliver = (stream, frame) =>
  acceptBoardEvent(stream, frame, stream.generation);

it('delivers update, release and phase as one ordered batch without interpreting domain payloads', () => {
  const initial = install(createBoardStream('board-a'));
  const changes = [
    { event: 'event:card:update', payload: { id: 'card', text: 'Saved' } },
    {
      event: 'event:card:editing',
      payload: { cardId: 'card', editId: 'lease', released: true },
    },
    { event: 'state:board:phase', payload: { phase: 'closed', timers: null } },
  ];
  const accepted = deliver(initial, event(1, changes));
  expect(accepted.kind).toBe('applied');
  expect(accepted.batches).toHaveLength(1);
  expect(accepted.batches[0].changes).toEqual(changes);
  expect(accepted.stream.cursor.revision).toBe(1);
  expect(initial.cursor.revision).toBe(0);
  expect(accepted.needsSync).toBe(false);
});

it('buffers reordered pre-snapshot batches and emits only the contiguous successors of the snapshot', () => {
  let stream = createBoardStream('board-a');
  stream = deliver(stream, event(4)).stream;
  stream = deliver(stream, event(2)).stream;
  stream = deliver(stream, event(3)).stream;
  stream = deliver(stream, event(3)).stream;
  expect(stream.buffer).toHaveLength(3);
  const accepted = acceptBoardSnapshot(stream, snapshot(2), stream.generation);
  expect(accepted.snapshot.cards).toEqual([]);
  expect(accepted.batches.map((batch) => batch.revision)).toEqual([3, 4]);
  expect(accepted.stream.cursor.revision).toBe(4);
  expect(accepted.stream.buffer).toEqual([]);
  expect(accepted.needsSync).toBe(false);
});

it('does not roll back on duplicate events or a stale same-stream snapshot', () => {
  const stream = install(createBoardStream('board-a'), snapshot(9));
  for (const revision of [0, 8, 9]) {
    const accepted = deliver(stream, event(revision));
    expect(accepted.stream).toBe(stream);
    expect(accepted.batches).toEqual([]);
    expect(accepted.needsSync).toBe(false);
  }
  expect(acceptBoardSnapshot(stream, snapshot(8), stream.generation).kind).toBe(
    'stale',
  );
});

it('holds a gap and later batches until a snapshot resolves it, never applying a batch partially', () => {
  const stream = install(createBoardStream('board-a'), snapshot(2));
  const gap = deliver(stream, event(4));
  expect(gap.kind).toBe('gap');
  expect(gap.batches).toEqual([]);
  expect(gap.stream.cursor.revision).toBe(2);
  expect(gap.needsSync).toBe(true);
  const held = deliver(gap.stream, event(5));
  expect(held.batches).toEqual([]);
  const accepted = acceptBoardSnapshot(
    held.stream,
    snapshot(3),
    held.stream.generation,
  );
  expect(accepted.batches.map((batch) => batch.revision)).toEqual([4, 5]);
  expect(accepted.needsSync).toBe(false);
});

it('does not pretend a snapshot repaired a remaining buffer gap', () => {
  const stream = deliver(createBoardStream('board-a'), event(4)).stream;
  const accepted = acceptBoardSnapshot(stream, snapshot(1), stream.generation);
  expect(accepted.batches).toEqual([]);
  expect(accepted.stream.cursor.revision).toBe(1);
  expect(accepted.stream.buffer).toHaveLength(1);
  expect(accepted.needsSync).toBe(true);
});

it('installs a new subscription at revision zero, discarding the old subscription buffer', () => {
  const old = install(createBoardStream('board-a'), snapshot(40));
  let stream = restartBoardStream(old);
  stream = deliver(stream, event(41)).stream;
  stream = deliver(
    stream,
    event(1, undefined, { subscriptionId: 'stream-b' }),
  ).stream;
  const accepted = acceptBoardSnapshot(
    stream,
    snapshot(0, { subscriptionId: 'stream-b' }),
    stream.generation,
  );
  expect(accepted.stream.cursor).toEqual(
    meta(1, { subscriptionId: 'stream-b' }),
  );
  expect(accepted.batches.map((batch) => batch.revision)).toEqual([1]);
  expect(accepted.needsSync).toBe(false);
  const delayedOld = deliver(accepted.stream, event(42));
  expect(delayedOld.kind).toBe('subscription');
  expect(delayedOld.stream).toBe(accepted.stream);
});

it('requires a new snapshot after a process epoch changes rather than applying the event', () => {
  const stream = install(createBoardStream('board-a'), snapshot(20));
  const reset = deliver(stream, event(1, undefined, { epoch: 'process-b' }));
  expect(reset.kind).toBe('epoch');
  expect(reset.needsSync).toBe(true);
  expect(reset.batches).toEqual([]);
  const pending = restartBoardStream(reset.stream);
  const accepted = acceptBoardSnapshot(
    pending,
    snapshot(0, { epoch: 'process-b', subscriptionId: 'stream-b' }),
    pending.generation,
  );
  expect(accepted.stream.cursor.epoch).toBe('process-b');
  expect(accepted.stream.cursor.revision).toBe(0);
  expect(accepted.needsSync).toBe(false);
});

it('fences old connection/sync callbacks even if their revision is newer', () => {
  const old = install(createBoardStream('board-a'));
  const stream = restartBoardStream(old);
  const oldEvent = acceptBoardEvent(stream, event(100), old.generation);
  const oldSnapshot = acceptBoardSnapshot(
    stream,
    snapshot(100),
    old.generation,
  );
  for (const rejected of [oldEvent, oldSnapshot]) {
    expect(rejected.kind).toBe('generation');
    expect(rejected.stream).toBe(stream);
    expect(rejected.snapshot).toBeNull();
    expect(rejected.batches).toEqual([]);
  }
});

it('ignores other boards without triggering synchronization or contaminating the buffer', () => {
  const stream = createBoardStream('board-b');
  const rejectedEvent = deliver(stream, event(1));
  const rejectedSnapshot = acceptBoardSnapshot(
    stream,
    snapshot(1),
    stream.generation,
  );
  for (const rejected of [rejectedEvent, rejectedSnapshot]) {
    expect(rejected.kind).toBe('board');
    expect(rejected.stream).toBe(stream);
    expect(rejected.needsSync).toBe(false);
  }
});

it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid revision %s',
  (revision) => {
    const stream = install(createBoardStream('board-a'));
    const rejected = deliver(stream, event(revision));
    expect(rejected.kind).toBe('invalid');
    expect(rejected.batches).toEqual([]);
    expect(rejected.stream.cursor.revision).toBe(0);
    expect(rejected.needsSync).toBe(true);
    expect(
      acceptBoardSnapshot(stream, snapshot(revision), stream.generation).kind,
    ).toBe('invalid');
  },
);

it.each([{ subscriptionId: '' }, { epoch: '' }, { revision: '1' }])(
  'rejects malformed metadata %j',
  (patch) => {
    const stream = createBoardStream('board-a');
    expect(deliver(stream, event(1, undefined, patch)).kind).toBe('invalid');
  },
);

it.each([
  { changes: [] },
  { changes: [{ event: 'event:card:create' }] },
  { changes: [{ event: '', payload: null }] },
])('rejects malformed/empty public batches %j', ({ changes }) => {
  const stream = install(createBoardStream('board-a'));
  const rejected = deliver(stream, event(1, changes));
  expect(rejected.kind).toBe('invalid');
  expect(rejected.needsSync).toBe(true);
  expect(rejected.batches).toEqual([]);
});

it('bounds the pre-snapshot buffer by count and requires a fresh sync after overflow', () => {
  let stream = createBoardStream('board-a', { maxBufferedBatches: 2 });
  stream = deliver(stream, event(1)).stream;
  stream = deliver(stream, event(2)).stream;
  const overflow = deliver(stream, event(3));
  expect(overflow.kind).toBe('overflow');
  expect(overflow.stream.buffer).toEqual([]);
  expect(overflow.stream.bufferedBytes).toBe(0);
  expect(overflow.needsSync).toBe(true);
  const unsafe = acceptBoardSnapshot(
    overflow.stream,
    snapshot(0),
    overflow.stream.generation,
  );
  expect(unsafe.needsSync).toBe(true);
  const clean = restartBoardStream(overflow.stream);
  expect(
    acceptBoardSnapshot(clean, snapshot(3), clean.generation).needsSync,
  ).toBe(false);
});

it('bounds buffered UTF-8 bytes and cannot be defeated by a multibyte payload', () => {
  const stream = createBoardStream('board-a', { maxBufferedBytes: 200 });
  const rejected = deliver(
    stream,
    event(1, [
      { event: 'event:card:create', payload: { text: 'я'.repeat(150) } },
    ]),
  );
  expect(rejected.kind).toBe('overflow');
  expect(rejected.stream.bufferedBytes).toBe(0);
  expect(rejected.needsSync).toBe(true);
});

it('captures a buffered batch immutably and retains null payloads', () => {
  const original = event(1, [{ event: 'state:timer', payload: null }]);
  const stream = deliver(createBoardStream('board-a'), original).stream;
  original.changes[0].payload = { is_running: true };
  const accepted = acceptBoardSnapshot(stream, snapshot(0), stream.generation);
  expect(accepted.batches[0].changes[0].payload).toBeNull();
});

it('does not mutate an earlier buffer or its ordering when installing a snapshot', () => {
  let stream = createBoardStream('board-a');
  stream = deliver(stream, event(2)).stream;
  stream = deliver(stream, event(1)).stream;
  const saved = structuredClone(stream);
  acceptBoardSnapshot(stream, snapshot(0), stream.generation);
  expect(stream).toEqual(saved);
});

describe('programmer configuration validation', () => {
  it.each([
    { maxBufferedBatches: 0 },
    { maxBufferedBytes: -1 },
    { maxBufferedBytes: 1.5 },
  ])('rejects %j', (options) => {
    expect(() => createBoardStream('board-a', options)).toThrow(TypeError);
  });
});

it('accepts a same-revision needsSync control without applying an empty business batch', () => {
  const stream = install(createBoardStream('board-a'), snapshot(4));
  const control = deliver(stream, event(4, [], { needsSync: true }));
  expect(control.kind).toBe('needs-sync');
  expect(control.needsSync).toBe(true);
  expect(control.batches).toEqual([]);
  expect(control.stream.cursor.revision).toBe(4);
  const staleControl = deliver(
    stream,
    event(4, [], { needsSync: true, subscriptionId: 'old' }),
  );
  expect(staleControl.kind).toBe('subscription');
  expect(staleControl.needsSync).toBe(false);
});
