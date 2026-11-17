import { RateLimiter } from '../auth/rate-limiter';
import { BoardSnapshotReadBudget } from './board-snapshot-read-budget';

describe('BoardSnapshotReadBudget', () => {
  it('shares sync/progress per-socket capacity and releases exactly once', () => {
    const rates = new RateLimiter();
    const budget = new BoardSnapshotReadBudget(rates);
    const first = budget.acquire('a', 'b', 's');
    const second = budget.acquire('a', 'b', 's');
    expect(() => budget.acquire('a', 'b', 's')).toThrow('RATE_LIMITED');
    first();
    first();
    const third = budget.acquire('a', 'b', 's');
    second();
    third();
    expect(budget.pendingSockets).toBe(0);
    const releases = Array.from({ length: 32 }, () => rates.admit('a', 'b'));
    expect(() => rates.admit('a', 'b')).toThrow('RATE_LIMITED');
    releases.forEach((release) => release());
  });

  it.each([
    ['actor', 32, (i: number) => ['a', 'b', `s${i}`]],
    ['board', 256, (i: number) => [`a${i}`, 'b', `s${i}`]],
    ['global', 2048, (i: number) => [`a${i}`, `b${i}`, `s${i}`]],
  ] as const)(
    'enforces the shared %s pending bound and permits writes after actual completion',
    (_name, limit, keys) => {
      const rates = new RateLimiter();
      const budget = new BoardSnapshotReadBudget(rates);
      const releases = Array.from({ length: limit }, (_, i) => {
        const [actor, board, socket] = keys(i);
        return budget.acquire(actor, board, socket);
      });
      const [actor, board, socket] = keys(limit);
      expect(() => budget.acquire(actor, board, socket)).toThrow(
        'RATE_LIMITED',
      );
      expect(() => rates.admit(actor, board)).toThrow('RATE_LIMITED');
      releases.shift()!();
      const write = rates.admit(actor, board);
      write();
      releases.forEach((release) => release());
      expect(budget.pendingSockets).toBe(0);
      const read = budget.acquire(actor, board, socket);
      read();
    },
  );

  it('does not steal shared capacity on a socket denial or erase pending work on shutdown', () => {
    const rates = new RateLimiter();
    const budget = new BoardSnapshotReadBudget(rates);
    const releases = [
      budget.acquire('a', 'b', 's'),
      budget.acquire('a', 'b', 's'),
    ];
    expect(() => budget.acquire('a', 'b', 's')).toThrow('RATE_LIMITED');
    const writes = Array.from({ length: 30 }, () => rates.admit('a', 'b'));
    expect(() => rates.admit('a', 'b')).toThrow('RATE_LIMITED');
    budget.close();
    expect(budget.pendingSockets).toBe(1);
    expect(() => budget.acquire('z', 'z', 'z')).toThrow('RATE_LIMITED');
    expect(() => rates.admit('a', 'b')).toThrow('RATE_LIMITED');
    releases.forEach((release) => release());
    writes.forEach((release) => release());
    expect(budget.pendingSockets).toBe(0);
  });
});
