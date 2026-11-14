import { CardEditLocks, CARD_EDIT_TTL } from './card-edit-locks';

describe('Card editing leases', () => {
  let locks: CardEditLocks;
  let emit: jest.Mock;
  beforeEach(() => {
    jest.useFakeTimers();
    emit = jest.fn();
    locks = new CardEditLocks(emit);
  });
  afterEach(() => {
    locks.destroy();
    jest.useRealTimers();
  });
  const acquire = (socket = 'tab-a') =>
    locks.acquire('board', 'card', socket, 'user', 'Name');
  it('isolates tabs even when they belong to the same account', () => {
    const edit = acquire();
    expect(() => acquire('tab-b')).toThrow('CARD_EDIT_LOCKED');
    expect(() => locks.renew('board', 'card', edit.editId, 'tab-b')).toThrow(
      'CARD_EDIT_EXPIRED',
    );
    locks.cancel('board', 'card', edit.editId, 'tab-b');
    expect(locks.snapshot('board')).toEqual([edit]);
    expect(locks.snapshot('another')).toEqual([]);
  });
  it('extends a lease on heartbeat and releases a vanished editor after the deadline', () => {
    const edit = acquire();
    jest.advanceTimersByTime(CARD_EDIT_TTL - 1000);
    locks.renew('board', 'card', edit.editId, 'tab-a');
    jest.advanceTimersByTime(CARD_EDIT_TTL - 1000);
    expect(locks.snapshot('board')).toEqual([edit]);
    jest.advanceTimersByTime(1000);
    expect(locks.snapshot('board')).toEqual([]);
    expect(emit).toHaveBeenLastCalledWith('board', {
      cardId: 'card',
      editId: edit.editId,
      released: true,
    });
  });
  it('does not allow an old cancel/save to affect a newer editing session', () => {
    const old = acquire();
    locks.releaseSocket('tab-a');
    const next = acquire();
    locks.cancel('board', 'card', old.editId, 'tab-a');
    expect(() =>
      locks.assertOwner('board', 'card', old.editId, 'tab-a'),
    ).toThrow('CARD_EDIT_EXPIRED');
    expect(locks.snapshot('board')).toEqual([next]);
  });
  it('serializes editing acquisition with in-flight structural mutations and recovers after a failure', async () => {
    let complete: () => void;
    const first = locks.run(
      'board',
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const acquiring = jest.fn(() => Promise.resolve(acquire()));
    const next = locks.run('board', acquiring);
    await Promise.resolve();
    expect(acquiring).not.toHaveBeenCalled();
    complete!();
    await first;
    await next;
    expect(acquiring).toHaveBeenCalledTimes(1);
    await expect(
      locks.run('board', () => Promise.reject(new Error('failed'))),
    ).rejects.toThrow('failed');
    await expect(locks.run('board', () => Promise.resolve(123))).resolves.toBe(
      123,
    );
  });
  it('releases only the affected user on role changes and the whole board on phase changes', () => {
    acquire();
    locks.acquire('board', 'other', 'tab-b', 'other', 'Other');
    locks.invalidate('board', 'user');
    expect(locks.snapshot('board').map((edit) => edit.cardId)).toEqual([
      'other',
    ]);
    locks.invalidate('board');
    expect(locks.snapshot('board')).toEqual([]);
  });
});
