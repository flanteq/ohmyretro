import { afterEach, expect, it, vi } from 'vitest';
import {
  createBoardCapacity,
  CAPACITY_FRESH_MS,
  validCapacity,
} from '../src/lib/board-capacity';
const snapshot = (asOf = 1000, used = 12) => ({
  used,
  max: 30,
  free: 30 - used,
  perBoardMax: 50,
  asOf,
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const instances = [];
function setup(request) {
  const value = createBoardCapacity({ request, isCurrent: () => true });
  instances.push(value);
  return value;
}
afterEach(() => {
  instances.splice(0).forEach((value) => value.dispose());
  vi.useRealTimers();
});
it('shares identical inflight list/form/refresh reads, without merging pagination queries', async () => {
  const a = deferred(),
    b = deferred();
  const request = vi
    .fn()
    .mockReturnValueOnce(a.promise)
    .mockReturnValueOnce(b.promise);
  const value = setup(request);
  const first = value.read('/my?page=1');
  expect(value.read('/my?page=1')).toBe(first);
  const second = value.read('/my?page=2');
  await Promise.resolve();
  expect(request).toHaveBeenCalledTimes(2);
  b.resolve({ columns: ['new page'], capacity: snapshot(2000) });
  await second;
  a.resolve({ columns: ['old page'], capacity: snapshot(1000, 30) });
  await first;
  expect(value.state.snapshot).toEqual(snapshot(2000));
  expect(value.state.loading).toBe(false);
});
it('marks stale once after monotonic freshness without a network poll or reset from older data', async () => {
  vi.useFakeTimers();
  const request = vi
    .fn()
    .mockResolvedValueOnce({ capacity: snapshot(2000) })
    .mockResolvedValue({ capacity: snapshot(1000) });
  const value = setup(request);
  await value.read('/my');
  vi.advanceTimersByTime(CAPACITY_FRESH_MS - 1000);
  await value.read('/my');
  expect(value.state.snapshot).toEqual(snapshot(2000));
  expect(value.state.stale).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(value.state.stale).toBe(true);
  vi.advanceTimersByTime(60000);
  expect(request).toHaveBeenCalledTimes(2);
});
it('keeps a good snapshot as stale on failed refresh and allows an explicit retry', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ capacity: snapshot() })
    .mockRejectedValueOnce(new Error('NETWORK_ERROR'))
    .mockResolvedValue({ capacity: snapshot(2000, 30) });
  const value = setup(request);
  await value.read('/my');
  await expect(value.read('/my')).rejects.toThrow('NETWORK_ERROR');
  expect(value.state).toMatchObject({
    snapshot: snapshot(),
    loading: false,
    failed: true,
    stale: true,
  });
  await value.read('/my');
  expect(value.state).toMatchObject({
    snapshot: snapshot(2000, 30),
    failed: false,
    stale: false,
  });
});
it('never invents zero capacity from a missing, malformed or failed response', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ columns: [] })
    .mockResolvedValueOnce({ capacity: { ...snapshot(), free: 29 } })
    .mockRejectedValueOnce(new Error('NETWORK_ERROR'));
  const value = setup(request);
  await value.read('/my');
  expect(value.state).toMatchObject({ snapshot: null, failed: true });
  await value.read('/my');
  expect(value.state.snapshot).toBeNull();
  await expect(value.read('/my')).rejects.toThrow();
  expect(value.state).toMatchObject({
    snapshot: null,
    failed: true,
    loading: false,
  });
});
it('rejects mixed snapshots and projects out unrelated identity data', async () => {
  for (const invalid of [
    null,
    {},
    { ...snapshot(), used: -1 },
    { ...snapshot(), max: 0 },
    { ...snapshot(), used: 31, free: -1 },
    { ...snapshot(), perBoardMax: 1.2 },
    { ...snapshot(), asOf: Infinity },
  ])
    expect(validCapacity(invalid)).toBe(false);
  const value = setup(
    vi
      .fn()
      .mockResolvedValue({ capacity: { ...snapshot(), boards: ['private'] } }),
  );
  await value.read('/my');
  expect(value.state.snapshot).toEqual(snapshot());
});
it('discards a response after session invalidation or unmount and clears the snapshot', async () => {
  const pending = deferred();
  let current = true;
  const value = createBoardCapacity({
    request: () => pending.promise,
    isCurrent: () => current,
  });
  instances.push(value);
  const first = value.read('/my');
  current = false;
  value.dispose();
  pending.resolve({ capacity: snapshot() });
  expect(await first).toBeNull();
  expect(value.state).toMatchObject({
    snapshot: null,
    loading: false,
    failed: false,
  });
});
it('retains old snapshot only as stale when the next successful list omits capacity', async () => {
  const value = setup(
    vi
      .fn()
      .mockResolvedValueOnce({ capacity: snapshot() })
      .mockResolvedValueOnce({ columns: [] }),
  );
  await value.read('/my');
  expect(await value.read('/my')).toEqual({ columns: [] });
  expect(value.state).toMatchObject({
    snapshot: snapshot(),
    failed: true,
    stale: true,
  });
});
it('invalidates old inflight reads without letting their finally erase a fresh shared request or metrics', async () => {
  const old = deferred(),
    fresh = deferred();
  const request = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  const value = setup(request);
  const first = value.read('/my');
  await Promise.resolve();
  value.invalidateReads();
  const second = value.read('/my');
  await Promise.resolve();
  old.resolve({ columns: ['old private board'], capacity: snapshot(9999, 30) });
  await first;
  expect(value.read('/my')).toBe(second);
  expect(value.state.snapshot).toBeNull();
  expect(value.state.loading).toBe(true);
  fresh.resolve({ columns: ['fresh board'], capacity: snapshot(2000, 10) });
  await second;
  expect(request).toHaveBeenCalledTimes(2);
  expect(value.state.snapshot).toEqual(snapshot(2000, 10));
  expect(value.state.loading).toBe(false);
});
