<script setup>
import { onBeforeUnmount } from 'vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
import { captureSession, isSessionCurrent, notify } from '../lib/session';
import { createSeriesResource } from '../lib/retro-series';
import { t } from '../lib/i18n';
const props = defineProps({
  boardId: { type: String, required: true },
  isCurrent: { type: Function, required: true },
  disabled: Boolean,
  continuationEligible: Boolean,
  hasOtherActions: Boolean,
});
const actor = captureSession();
let disposed = false,
  preparation = 0;
const current = () => !disposed && props.isCurrent() && isSessionCurrent(actor);
const context = createSeriesResource({ isCurrent: current });
async function prepare() {
  if (!current() || props.disabled) return false;
  if (!props.continuationEligible) return true;
  const intent = ++preparation;
  const result = await context.read(
    `/api/boards/${props.boardId}/continuation`,
  );
  if (!current() || props.disabled || intent !== preparation) return false;
  if (
    !result ||
    result.boardId !== props.boardId ||
    typeof result.continuation?.canContinue !== 'boolean'
  ) {
    notify(t('app.series.actionsFailed'), true);
    return false;
  }
  if (!result.continuation.canContinue && !props.hasOtherActions) {
    notify(t('app.series.noActions'));
    return false;
  }
  return true;
}
function cancelPreparation() {
  ++preparation;
}
onBeforeUnmount(() => {
  disposed = true;
  ++preparation;
  context.dispose();
});
</script>
<template>
  <Dropdown
    trigger-class="icon-button"
    :label="t('app.actions')"
    align="end"
    action-menu
    :disabled="disabled || !current()"
    :before-open="prepare"
    @close="cancelPreparation"
  >
    <template #trigger><Icon name="more" /></template>
    <template #default="{ close }"
      ><slot
        :close="close"
        :can-continue="
          continuationEligible &&
          context.state.data?.continuation?.canContinue === true
        "
    /></template>
  </Dropdown>
</template>
