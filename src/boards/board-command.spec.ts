import { randomUUID } from 'node:crypto';
import {
  BoardCapacityError,
  commandError,
  commandFingerprint,
  validateCommand,
  validateUnseen,
} from './board-command.types';
import { BoardCoordinator } from './board-coordinator';

const intent = (time = Date.now()) => ({
  issuedAt: time,
  commandId: `${time}:${randomUUID()}`,
});
describe('R3 immutable commands and atomic view stream', () => {
  it('projects capacity scope only from the typed business error', () => {
    expect(
      commandError(new BoardCapacityError('concurrent-boards')),
    ).toMatchObject({
      ok: false,
      status: 'rejected',
      retryable: false,
      code: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    });
    expect(
      commandError(
        Object.assign(new Error('BOARD_CAPACITY'), {
          capacityScope: 'concurrent-boards',
          private: 'secret',
        }),
      ),
    ).not.toHaveProperty('capacityScope');
    expect(
      commandError(
        Object.assign(new BoardCapacityError('per-board'), {
          commitUnknown: true,
        }),
      ),
    ).not.toHaveProperty('capacityScope');
  });
  const previous = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'r3-unit-test-only';
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  it('binds timestamp to ID, rejects expired unseen intent and clock skew', () => {
    const command = intent();
    validateCommand(command);
    expect(() =>
      validateCommand({ ...command, issuedAt: command.issuedAt + 1 }),
    ).toThrow('PROTOCOL_MISMATCH');
    expect(() => validateUnseen(intent(Date.now() - 600001))).toThrow(
      'COMMAND_EXPIRED',
    );
    expect(() => validateUnseen(intent(Date.now() + 120001))).toThrow(
      'COMMAND_CLOCK_SKEW',
    );
  });
  it('fingerprints canonical business input including passwords without persisting bytes', () => {
    expect(commandFingerprint('create', { b: 2, password: 'a', a: 1 })).toBe(
      commandFingerprint('create', { a: 1, b: 2, password: 'a' }),
    );
    expect(commandFingerprint('create', { password: 'a' })).not.toBe(
      commandFingerprint('create', { password: 'b' }),
    );
    expect(commandFingerprint('create', { password: 'a' })).not.toContain(
      'password',
    );
  });
  it('never publishes arbitrary uppercase SQL/credential errors', () => {
    expect(commandError(new Error('PRIVATE_DATABASE_PASSWORD'))).toMatchObject({
      code: 'SERVER_ERROR',
      retryable: false,
    });
    expect(
      commandError(
        Object.assign(new Error('transport'), { commitUnknown: true }),
      ),
    ).toMatchObject({
      status: 'unknown',
      code: 'COMMIT_UNKNOWN',
      retryable: true,
    });
  });
  it('batches update then release before ACK; publisher throw does not skip recipients or cleanup', async () => {
    const coordinator = new BoardCoordinator();
    const order: string[] = [];
    const frames: { changes: { event: string }[] }[] = [];
    coordinator.subscribe('one', 'board', 'binding1');
    coordinator.subscribe('two', 'board', 'binding2');
    coordinator.setStreamPublisher((socket, event, payload) => {
      order.push(socket);
      if (socket === 'one') throw new Error('notify');
      frames.push(payload as { changes: { event: string }[] });
    });
    await coordinator.run('board', () => {
      coordinator.emit('board', 'event:card:update', {
        id: 'card',
        text: 'saved',
      });
      const edit = coordinator.edits.acquire(
        'board',
        'card',
        'one',
        'actor',
        'name',
      );
      coordinator.edits.cancel('board', 'card', edit.editId, 'one');
      order.push('cleanup');
      return Promise.resolve();
    });
    order.push('ACK');
    expect(order).toEqual(['cleanup', 'one', 'two', 'ACK']);
    expect(frames[0].changes.map((change) => change.event)).toEqual([
      'event:card:update',
      'event:card:editing',
      'event:card:editing',
    ]);
    expect(coordinator.needsSync('one')).toBe(true);
    expect(coordinator.cursor('two')?.revision).toBe(1);
    expect(coordinator.edits.snapshot('board')).toEqual([]);
    coordinator.edits.destroy();
  });
  it('does not advance a subscription for filtered empty changes, resets only its cursor on snapshot', async () => {
    const c = new BoardCoordinator();
    c.subscribe('one', 'board', 'binding');
    c.subscribe('two', 'board', 'other');
    c.setStreamPublisher(() => {});
    await c.run('board', () => {
      c.emit('board', 'state:likes:count', 1, 'one');
      return Promise.resolve();
    });
    expect(c.cursor('one')?.revision).toBe(1);
    expect(c.cursor('two')?.revision).toBe(0);
    const old = c.cursor('one');
    c.subscribe('one', 'board', 'binding');
    expect(c.cursor('one')).toMatchObject({
      revision: 0,
      joinRequestId: 'binding',
      epoch: c.epoch,
    });
    expect(c.cursor('one')?.subscriptionId).not.toBe(old?.subscriptionId);
  });
});
