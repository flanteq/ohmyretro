import { BoardCapacity, RECONNECT_GRACE_MS } from './board-capacity';
import { BoardCapacityError, commandError } from './board-command.types';

describe('BoardCapacity single-instance admission', () => {
  let clock: jest.SpyInstance;
  beforeEach(() => {
    clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
  });
  afterEach(() => clock.mockRestore());
  const input = (boardId = 'one', userId = 'actor', socketId = 'socket') => ({
    boardId,
    userId,
    socketId,
    sessionId: `session:${userId}`,
    sessionExpiresAt: 100000,
    admissionId: `admission:${socketId}`,
    generation: 1,
  });
  it('counts pending joins across boards synchronously and aborts only the failed attempt', () => {
    const capacity = new BoardCapacity(1, 2);
    const pending = capacity.reserve(input());
    expect(capacity.snapshot()).toEqual({
      used: 1,
      max: 1,
      free: 0,
      perBoardMax: 2,
      asOf: 1000,
    });
    expect(() => capacity.reserve(input('two'))).toThrow(BoardCapacityError);
    expect(capacity.reserve(input('one', 'foreign', 'second'))).toBeDefined();
    capacity.abort(pending);
    expect(capacity.snapshot().used).toBe(1);
  });
  it('reserves one identity during takeover and preserves the old owner on abort', () => {
    const capacity = new BoardCapacity(1, 1);
    const original = capacity.reserve(input());
    capacity.promote(original);
    const failed = capacity.reserve(input('one', 'actor', 'failed'));
    capacity.abort(failed);
    expect(original.state).toBe('binding');
    const replacement = capacity.reserve(input('one', 'actor', 'replacement'));
    capacity.promote(replacement);
    capacity.detach(original.socketId, true);
    expect(original.state).toBe('released');
    expect(capacity.snapshot().used).toBe(1);
    try {
      capacity.reserve(input('one', 'foreign'));
    } catch (error) {
      expect(commandError(error)).toMatchObject({
        code: 'BOARD_CAPACITY',
        capacityScope: 'per-board',
      });
    }
  });
  it('keeps reconnect reservations until the original deadline, including on failed retry', () => {
    const capacity = new BoardCapacity(1, 1);
    const original = capacity.reserve(input());
    capacity.promote(original);
    capacity.detach(original.socketId, true);
    clock.mockReturnValue(2000);
    const failed = capacity.reserve(input('one', 'actor', 'retry'));
    capacity.abort(failed);
    capacity.detach(original.socketId, true);
    expect(original.deadline).toBe(1000 + RECONNECT_GRACE_MS);
    clock.mockReturnValue(8999);
    expect(capacity.snapshot().used).toBe(1);
    clock.mockReturnValue(9000);
    expect(capacity.snapshot().used).toBe(0);
    expect(capacity.stopVersion('one')).toBeDefined();
    expect(capacity.reserve(input('two'))).toBeDefined();
  });
  it('a successful resume replaces its reserve at a full board/global cap', () => {
    const capacity = new BoardCapacity(1, 1);
    const old = capacity.reserve(input());
    capacity.promote(old);
    capacity.detach(old.socketId, true);
    const resumed = capacity.reserve(input('one', 'actor', 'resumed'));
    capacity.promote(resumed);
    clock.mockReturnValue(9000);
    expect(capacity.snapshot().used).toBe(1);
    expect(old.state).toBe('released');
  });
  it('terminal leave and session revocation immediately release owned reserves', () => {
    const capacity = new BoardCapacity(2, 2);
    const a = capacity.reserve(input());
    capacity.promote(a);
    capacity.detach(a.socketId, false);
    expect(capacity.snapshot().used).toBe(0);
    const b = capacity.reserve(input('two'));
    capacity.promote(b);
    capacity.detach(b.socketId, true);
    capacity.releaseSession(b.sessionId);
    expect(capacity.snapshot().used).toBe(0);
  });
  it('cancelled pending tokens never promote after a late completion', () => {
    const capacity = new BoardCapacity(1, 1);
    const pending = capacity.reserve(input());
    capacity.cancelPending(pending.socketId);
    expect(capacity.snapshot().used).toBe(0);
    capacity.reserve(input('two'));
    expect(() => capacity.promote(pending)).toThrow('BOARD_NOT_JOINED');
  });
  it('expires even a connected token at session expiry without relying on callback timing', () => {
    const capacity = new BoardCapacity(1, 1);
    const token = capacity.reserve({ ...input(), sessionExpiresAt: 1500 });
    capacity.promote(token);
    clock.mockReturnValue(1500);
    expect(capacity.snapshot().used).toBe(0);
    expect(token.state).toBe('released');
  });
  it('acknowledges only the matching empty version and collects settled runtime history', () => {
    const capacity = new BoardCapacity(1, 1);
    const first = capacity.reserve(input());
    capacity.abort(first);
    const oldVersion = capacity.stopVersion('one')!;
    const second = capacity.reserve(input());
    capacity.abort(second);
    const newVersion = capacity.stopVersion('one')!;
    expect(newVersion).not.toBe(oldVersion);
    capacity.finishStop('one', oldVersion);
    expect(capacity.stopCandidates()).toEqual(['one']);
    capacity.finishStop('one', newVersion);
    expect(capacity.stopCandidates()).toEqual([]);
    expect(capacity.stopVersion('one')).toBeUndefined();
  });
  it('delete cancels all associated attempts and reservations', () => {
    const capacity = new BoardCapacity(1, 2);
    const token = capacity.reserve(input());
    capacity.delete('one');
    expect(() => capacity.promote(token)).toThrow('BOARD_NOT_JOINED');
    expect(capacity.stopCandidates()).toEqual([]);
    expect(capacity.snapshot().free).toBe(1);
  });
});
