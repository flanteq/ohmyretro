<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import Modal from './Modal.vue';
import FormError from './FormError.vue';
import { api } from '../lib/api';
import { useBoardFormError } from '../lib/board-form-error';
import { t } from '../lib/i18n';
import { INPUT_LIMITS, validateText } from '../lib/input-validation';
import { captureSession, isSessionCurrent, report } from '../lib/session';

const props = defineProps({
  entity: { type: Object, required: true },
  series: Boolean,
});
const emit = defineEmits(['close', 'saved', 'denied']);
const actor = captureSession();
const controller = new AbortController();
const current = () => !controller.signal.aborted && isSessionCurrent(actor);
onBeforeUnmount(() => controller.abort());
const errors = useBoardFormError();
const { form } = errors;
const originalName = props.entity.name;
const name = ref(originalName);
const trimmedName = computed(() => name.value.trim());
const busy = ref(false);
const canSave = computed(
  () =>
    !busy.value &&
    trimmedName.value &&
    trimmedName.value !== originalName.trim(),
);
async function save() {
  if (!canSave.value || !current()) return;
  errors.clear();
  const invalid = validateText(name.value, {
    field: 'name',
    max: INPUT_LIMITS.boardName,
    name: true,
  });
  if (invalid) return errors.showFailure(invalid);
  busy.value = true;
  try {
    const { id } = props.entity;
    const result = await api(
      `/api/boards/${props.series ? 'series/' : ''}${id}/name`,
      {
        method: 'PATCH',
        body: { name: trimmedName.value },
        signal: controller.signal,
        isCurrent: current,
      },
    );
    if (!current()) return;
    if (
      result?.id !== id ||
      typeof result.name !== 'string' ||
      !result.name.trim()
    )
      throw new Error('PROTOCOL_MISMATCH');
    emit('saved', result);
  } catch (error) {
    if (!current()) return;
    if (error.status === 403 || error.status === 404) {
      report(error);
      emit('denied');
    } else errors.showFailure(error);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal
    :title="t(series ? 'app.renameSeries' : 'app.renameBoard')"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <form
      ref="form"
      class="form-stack"
      novalidate
      @input="errors.edited"
      @submit.prevent="save"
    >
      <label>
        {{ t('app.renameLabel') }}
        <input
          v-model="name"
          v-bind="errors.attributes('name')"
          :maxlength="INPUT_LIMITS.boardName"
          :disabled="busy"
          autofocus
          required
        />
      </label>
      <FormError :error="errors.state" field="name" />
      <FormError :error="errors.state" />
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="busy"
          @click="emit('close')"
        >
          {{ t('app.cancel') }}
        </button>
        <button type="submit" class="button primary" :disabled="!canSave">
          {{ t(busy ? 'app.saving' : 'app.save') }}
        </button>
      </div>
    </form>
  </Modal>
</template>
