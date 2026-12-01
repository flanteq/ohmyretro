<script setup>
import { onBeforeUnmount } from 'vue';
import Modal from './Modal.vue';
import { confirmation, dismissConfirmation } from '../lib/confirmation';
import { t } from '../lib/i18n';
onBeforeUnmount(() => dismissConfirmation());
</script>
<template>
  <Modal
    v-if="confirmation"
    :key="confirmation.instanceKey"
    :title="confirmation.title"
    :show-close="false"
    :return-focus="confirmation.returnFocus"
    class="confirmation-dialog"
    @close="dismissConfirmation()"
  >
    <p v-if="confirmation.message" class="confirmation-message">
      {{ confirmation.message }}
    </p>
    <div class="modal-actions">
      <button
        type="button"
        class="button secondary"
        autofocus
        @click="dismissConfirmation()"
      >
        {{ confirmation.cancelLabel || t('app.back') }}
      </button>
      <button
        type="button"
        class="button"
        :class="confirmation.danger ? 'danger' : 'primary'"
        @click="dismissConfirmation(true)"
      >
        {{ confirmation.confirmLabel || t('app.continue') }}
      </button>
    </div>
  </Modal>
</template>
