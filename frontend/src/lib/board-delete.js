import { api } from './api';
import { confirmAction } from './confirmation';
import { boardCommandApplied } from './board-command';
import { t } from './i18n';

// A stale preview always asks again. Unknown outcomes retry the same receipt
// through the caller's mounted mutation scope before reading another preview.
export function createBoardDeletion({
  mutate,
  isCurrent,
  request = api,
  confirm = confirmAction,
}) {
  const pending = new Map();
  return async (boardId) => {
    while (isCurrent()) {
      let body = pending.get(boardId);
      if (!body) {
        const preview = await request(
          `/api/boards/${boardId}/delete-confirmation`,
        );
        if (!isCurrent()) return null;
        const message = t('app.actionItems.deleteMessage')
          .replace('{total}', preview.actionItemsTotal)
          .replace('{open}', preview.actionItemsOpen);
        if (
          !(await confirm(t('app.confirmDelete'), {
            message,
            confirmLabel: t('app.delete'),
            danger: true,
          })) ||
          !isCurrent()
        )
          return null;
        body = {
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
