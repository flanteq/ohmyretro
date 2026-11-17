import { afterEach, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
const harness = vi.hoisted(() => ({
  session: {
    user: { id: 'actor-a' },
    sessionId: 'session-a',
    generation: 0,
    suspended: false,
  },
}));
vi.mock('../src/lib/session', async () => {
  const { reactive } = await import('vue');
  harness.session = reactive(harness.session);
  return {
    session: harness.session,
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
import {
  rememberCreatedBoard,
  claimCreatedBoard,
  showCreatedBoardCapacity,
  createdBoardNotice,
  dismissCreatedBoardNotice,
} from '../src/lib/board-creation';
afterEach(() => {
  dismissCreatedBoardNotice();
  harness.session.user = { id: 'actor-a' };
  harness.session.sessionId = 'session-a';
  harness.session.generation = 0;
  harness.session.suspended = false;
});
it('claims creation once across modal unmount and retains success on admission failure', () => {
  rememberCreatedBoard('new-board');
  const created = claimCreatedBoard('new-board');
  expect(created?.boardId).toBe('new-board');
  expect(claimCreatedBoard('new-board')).toBeNull();
  expect(
    showCreatedBoardCapacity(created, {
      message: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    }),
  ).toBe(true);
  expect(createdBoardNotice.value).toMatchObject({
    boardId: 'new-board',
    capacityScope: 'concurrent-boards',
  });
  dismissCreatedBoardNotice();
  expect(createdBoardNotice.value).toBeNull();
});
it('leaves direct entry and unrelated failures without a false creation success', () => {
  expect(
    showCreatedBoardCapacity(claimCreatedBoard('direct'), {
      message: 'BOARD_CAPACITY',
    }),
  ).toBe(false);
  rememberCreatedBoard('new-board');
  const created = claimCreatedBoard('new-board');
  expect(showCreatedBoardCapacity(created, { message: 'NETWORK_ERROR' })).toBe(
    false,
  );
  expect(createdBoardNotice.value).toBeNull();
  expect(
    showCreatedBoardCapacity(created, {
      message: 'BOARD_CAPACITY',
      capacityScope: 'unsafe',
    }),
  ).toBe(true);
  expect(createdBoardNotice.value.capacityScope).toBe('per-board');
});
it('invalidates both pending markers and notices for a new session of the same actor', async () => {
  rememberCreatedBoard('new-board');
  const claimed = claimCreatedBoard('new-board');
  showCreatedBoardCapacity(claimed, { message: 'BOARD_CAPACITY' });
  rememberCreatedBoard('another-board');
  harness.session.generation++;
  await nextTick();
  expect(claimCreatedBoard('another-board')).toBeNull();
  expect(createdBoardNotice.value).toBeNull();
  expect(showCreatedBoardCapacity(claimed, { message: 'BOARD_CAPACITY' })).toBe(
    false,
  );
});
it('does not carry creation into a different board navigation', () => {
  rememberCreatedBoard('new-board');
  expect(claimCreatedBoard('other-board')).toBeNull();
  expect(claimCreatedBoard('new-board')).toBeNull();
});
