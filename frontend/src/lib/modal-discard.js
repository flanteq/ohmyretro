import { ref, onBeforeUnmount } from 'vue';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from './confirmation';
import { t } from './i18n';

// One discard question belongs to one mounted form, including while its answer
// is pending. A late answer must never close a replacement form or session.
export function useModalDiscard({ isCurrent, isDirty }) {
  const pending = ref(false);
  let disposed = false,
    ownConfirmation;
  const current = () => !disposed && isCurrent();
  async function allowClose() {
    if (!current() || pending.value) return false;
    if (!isDirty()) return true;
    pending.value = true;
    try {
      const answer = confirmAction(t('app.discardChangesTitle'), {
        message: t('app.discardChangesMessage'),
        cancelLabel: t('app.keepEditing'),
        confirmLabel: t('app.discardChanges'),
        danger: true,
      });
      ownConfirmation = confirmation.value;
      return (await answer) && current();
    } finally {
      ownConfirmation = null;
      pending.value = false;
    }
  }
  onBeforeUnmount(() => {
    disposed = true;
    if (ownConfirmation && confirmation.value === ownConfirmation)
      dismissConfirmation();
  });
  return { pending, allowClose, isCurrent: current };
}
