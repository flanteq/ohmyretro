import { ref, watch } from 'vue';
import { session, captureSession, isSessionCurrent } from './session';

let pending = null;
export const createdBoardNotice = ref(null);
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    pending = null;
    createdBoardNotice.value = null;
  },
  { flush: 'sync' },
);
export function rememberCreatedBoard(boardId, captured = captureSession()) {
  if (boardId && isSessionCurrent(captured)) pending = { boardId, captured };
}
export function claimCreatedBoard(boardId) {
  const value = pending;
  pending = null;
  return value?.boardId === boardId && isSessionCurrent(value.captured)
    ? value
    : null;
}
export function showCreatedBoardCapacity(created, failure) {
  if (
    !created ||
    !isSessionCurrent(created.captured) ||
    failure?.message !== 'BOARD_CAPACITY'
  )
    return false;
  createdBoardNotice.value = {
    ...created,
    capacityScope:
      failure.capacityScope === 'concurrent-boards'
        ? 'concurrent-boards'
        : 'per-board',
  };
  return true;
}
export function dismissCreatedBoardNotice() {
  createdBoardNotice.value = null;
}
