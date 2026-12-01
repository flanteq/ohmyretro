import { api } from './api';
import { confirmAction } from './confirmation';
import { boardCommandApplied } from './board-command';
import { t } from './i18n';
import { boardGeneration, capturedLifecycle } from './board-lifecycle';

// A stale preview always asks again. Unknown outcomes retry the same receipt
// through the caller's mounted mutation scope before reading another preview.
export function createBoardDeletion({
  mutate,
  isCurrent,
  request = api,
  confirm = confirmAction,
  isGuest = () => true,
}) {
  const pending = new Map();
  return async (boardId) => {
    while (isCurrent()) {
      let body = pending.get(boardId);
      if (!body) {
        const guest = isGuest();
        const preview = await request(
          `/api/boards/${boardId}/delete-confirmation`,
        );
        const generation = boardGeneration(preview);
        if (!isCurrent()) return null;
        const message = t(
          guest ? 'app.actionItems.deleteMessage' : 'app.trash.deleteMessage',
        )
          .replace('{total}', preview.actionItemsTotal ?? 0)
          .replace('{open}', preview.actionItemsOpen);
        if (
          !(await confirm(
            t(guest ? 'app.confirmDelete' : 'app.trash.deleteTitle'),
            {
              message,
              cancelLabel: t('app.doNotDelete'),
              confirmLabel: t(guest ? 'app.delete' : 'app.trash.move'),
              danger: true,
            },
          )) ||
          !isCurrent()
        )
          return null;
        body = {
          ...capturedLifecycle(generation),
          expectedRevision: preview.commitRevision,
          confirmedActionItemsTotal: preview.actionItemsTotal,
        };
      }
      const outcome = await mutate(`/api/boards/${boardId}`, {
        boardId,
        operation: 'board:delete',
        method: 'DELETE',
        body,
      });
      if (!isCurrent()) return null;
      if (outcome.status === 'unknown') pending.set(boardId, body);
      else pending.delete(boardId);
      if (
        [
          'BOARD_DELETE_CONFIRMATION_REQUIRED',
          'BOARD_DELETE_CONFIRMATION_CHANGED',
        ].includes(outcome.code)
      )
        continue;
      if (boardCommandApplied(outcome)) pending.delete(boardId);
      return outcome;
    }
    return null;
  };
}
