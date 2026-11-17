import { ref } from 'vue';

const storageKey = 'retro-board-exit';
const terminalCodes = new Set([
  'BOARD_CONNECTION_REPLACED',
  'BOARD_CONNECTION_EXPIRED',
]);
try {
  sessionStorage.removeItem(storageKey);
} catch {
  // A legacy saved notice must never prevent the current in-memory flash.
}

export const boardNotice = ref(null);
export function setBoardNotice(actorId, boardId, code, boardName) {
  if (!terminalCodes.has(code)) return;
  boardNotice.value = {
    actorId,
    boardId,
    code,
    ...(typeof boardName === 'string' && boardName.trim() ? { boardName } : {}),
  };
}
export function dismissBoardNotice(actorId) {
  if (boardNotice.value?.actorId !== actorId) return;
  boardNotice.value = null;
}
