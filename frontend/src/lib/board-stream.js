const encoder = new TextEncoder();

const identifier = (value) => typeof value === 'string' && value.length > 0;
const validMeta = (frame) =>
  frame !== null &&
  typeof frame === 'object' &&
  identifier(frame.boardId) &&
  identifier(frame.subscriptionId) &&
  identifier(frame.epoch) &&
  Number.isSafeInteger(frame.revision) &&
  frame.revision >= 0;
const cursorOf = ({ boardId, subscriptionId, epoch, revision }) => ({
  boardId,
  subscriptionId,
  epoch,
  revision,
});
const sameStream = (left, right) =>
  left.subscriptionId === right.subscriptionId && left.epoch === right.epoch;
const result = (stream, kind, batches = [], snapshot = null) => ({
  stream,
  kind,
  batches,
  snapshot,
  needsSync: stream.needsSync,
});

export function createBoardStream(
  boardId,
  { maxBufferedBatches = 128, maxBufferedBytes = 256 * 1024 } = {},
) {
  if (
    !identifier(boardId) ||
    !Number.isSafeInteger(maxBufferedBatches) ||
    maxBufferedBatches < 1 ||
    !Number.isSafeInteger(maxBufferedBytes) ||
    maxBufferedBytes < 1
  )
    throw new TypeError('Invalid board stream options');
  return {
    boardId,
    generation: 0,
    cursor: null,
    awaitingSnapshot: true,
    needsSync: false,
    overflowed: false,
    buffer: [],
    bufferedBytes: 0,
    maxBufferedBatches,
    maxBufferedBytes,
  };
}

// The caller fences asynchronous callbacks with the generation captured for
// their connection/sync attempt. Domain state stays outside this reducer.
export function restartBoardStream(stream) {
  if (!Number.isSafeInteger(stream.generation + 1))
    throw new RangeError('Board stream generation overflow');
  return {
    ...stream,
    generation: stream.generation + 1,
    awaitingSnapshot: true,
    needsSync: false,
    overflowed: false,
    buffer: [],
    bufferedBytes: 0,
  };
}

function rejectFrame(stream, kind) {
  return result({ ...stream, awaitingSnapshot: true, needsSync: true }, kind);
}

function storedBatch(frame) {
  try {
    const json = JSON.stringify(frame);
    const batch = JSON.parse(json);
    if (
      !validMeta(batch) ||
      !Array.isArray(batch.changes) ||
      batch.changes.length === 0 ||
      !batch.changes.every(
        (change) =>
          change !== null &&
          typeof change === 'object' &&
          identifier(change.event) &&
          Object.hasOwn(change, 'payload'),
      )
    )
      return null;
    return { batch, bytes: encoder.encode(json).byteLength };
  } catch {
    return null;
  }
}

function bufferBatch(stream, entry, kind) {
  if (
    stream.buffer.some(
      ({ batch }) =>
        sameStream(batch, entry.batch) &&
        batch.revision === entry.batch.revision,
    )
  )
    return result(stream, 'duplicate');
  if (
    stream.buffer.length + 1 > stream.maxBufferedBatches ||
    stream.bufferedBytes + entry.bytes > stream.maxBufferedBytes
  )
    return result(
      {
        ...stream,
        awaitingSnapshot: true,
        needsSync: true,
        overflowed: true,
        buffer: [],
        bufferedBytes: 0,
      },
      'overflow',
    );
  return result(
    {
      ...stream,
      buffer: [...stream.buffer, entry],
      bufferedBytes: stream.bufferedBytes + entry.bytes,
    },
    kind,
  );
}

export function acceptBoardEvent(stream, frame, generation) {
  if (generation !== stream.generation) return result(stream, 'generation');
  if (frame?.boardId !== stream.boardId) return result(stream, 'board');
  if (!validMeta(frame)) return rejectFrame(stream, 'invalid');
  const cursor = stream.cursor;
  if (cursor && !stream.awaitingSnapshot) {
    if (frame.subscriptionId !== cursor.subscriptionId)
      return result(stream, 'subscription');
    if (frame.epoch !== cursor.epoch) return rejectFrame(stream, 'epoch');
  }
  if (frame.needsSync === true) return rejectFrame(stream, 'needs-sync');
  if (cursor && sameStream(cursor, frame) && frame.revision <= cursor.revision)
    return result(stream, 'duplicate');
  const entry = storedBatch(frame);
  if (!entry) return rejectFrame(stream, 'invalid');
  if (stream.awaitingSnapshot) return bufferBatch(stream, entry, 'buffered');
  if (frame.revision !== cursor.revision + 1)
    return bufferBatch(
      { ...stream, awaitingSnapshot: true, needsSync: true },
      entry,
      'gap',
    );
  return result({ ...stream, cursor: cursorOf(frame) }, 'applied', [
    entry.batch,
  ]);
}

export function acceptBoardSnapshot(stream, frame, generation) {
  if (generation !== stream.generation) return result(stream, 'generation');
  if (frame?.boardId !== stream.boardId) return result(stream, 'board');
  if (!validMeta(frame)) return rejectFrame(stream, 'invalid');
  if (
    stream.cursor &&
    sameStream(stream.cursor, frame) &&
    frame.revision < stream.cursor.revision
  )
    return result(stream, 'stale');
  const pending = stream.buffer
    .filter(
      ({ batch }) =>
        sameStream(batch, frame) && batch.revision > frame.revision,
    )
    .sort((left, right) => left.batch.revision - right.batch.revision);
  const batches = [];
  let cursor = cursorOf(frame),
    index = 0;
  while (
    index < pending.length &&
    pending[index].batch.revision === cursor.revision + 1
  ) {
    const { batch } = pending[index++];
    batches.push(batch);
    cursor = cursorOf(batch);
  }
  const remaining = pending.slice(index);
  const needsSync = stream.overflowed || remaining.length > 0;
  return result(
    {
      ...stream,
      cursor,
      awaitingSnapshot: needsSync,
      needsSync,
      buffer: remaining,
      bufferedBytes: remaining.reduce((total, entry) => total + entry.bytes, 0),
    },
    'snapshot',
    batches,
    frame,
  );
}
