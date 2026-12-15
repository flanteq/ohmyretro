<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../lib/api';
import { sharingKey, sharingPurpose } from '../lib/ai-profile-sharing';
import { assigneeLabel } from '../lib/action-items';
import { aiGenerationId } from '../lib/ai-summary';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import { captureSession, isSessionCurrent, notify } from '../lib/session';
import { requestErrorCode } from '../lib/request-error';
import { t } from '../lib/i18n';
import Modal from './Modal.vue';
import ChoiceDropdown from './ChoiceDropdown.vue';

const props = defineProps({
  boardId: { type: String, required: true },
  returnFocus: Object,
  operation: { type: String, default: 'summary' },
});
const emit = defineEmits(['close']);
const inbox = inject(sharingKey);
const m = (key) => t('app.aiSummary.' + key);
const recipients = ref([]),
  selected = ref(''),
  typedId = ref(''),
  error = ref(''),
  readError = ref(false),
  busy = ref(false);
const actor = captureSession();
const lifetime = new AbortController();
const current = () => !lifetime.signal.aborted && isSessionCurrent(actor);
const analytics = props.operation !== 'summary';
const purpose = sharingPurpose({ operation: props.operation });
const base =
  '/api/boards/' +
  encodeURIComponent(props.boardId) +
  (analytics ? '/series/analytics' : '/ai-summary');
const options = computed(() => [
  ...(!selected.value
    ? [{ value: '', label: m('choosePerson'), disabled: true }]
    : []),
  ...recipients.value.map((person) => ({
    value: person.id,
    label: assigneeLabel(person, recipients.value),
  })),
  { value: 'manual', label: m('enterPersonId') },
]);
const ownerId = computed(() =>
  selected.value === 'manual'
    ? typedId.value.trim().toLowerCase()
    : selected.value,
);
const pending = computed(() =>
  inbox.data.value?.outgoing.some(
    (row) =>
      row.status === 'pending' &&
      sharingPurpose(row)?.operation === props.operation &&
      row.profileOwner.id === ownerId.value,
  ),
);
const canSend = computed(
  () =>
    Boolean(purpose) &&
    aiGenerationId(ownerId.value) &&
    ownerId.value !== actor.actorId &&
    !pending.value &&
    !busy.value,
);
async function load() {
  readError.value = false;
  try {
    const data = await api(
      base +
        '/sharing-recipients' +
        (analytics ? '?operation=' + props.operation : ''),
      {
        cache: 'no-store',
        signal: lifetime.signal,
        isCurrent: current,
      },
    );
    if (current()) {
      if (!Array.isArray(data.recipients)) throw new Error('PROTOCOL_MISMATCH');
      recipients.value = data.recipients;
      if (!data.recipients.length && !selected.value) selected.value = 'manual';
    }
  } catch {
    if (current()) {
      readError.value = true;
      if (!selected.value) selected.value = 'manual';
    }
  }
}
async function send() {
  if (!canSend.value || !current()) return;
  busy.value = true;
  error.value = '';
  try {
    await api(base + '/sharing-requests', {
      method: 'POST',
      body: {
        profileOwnerId: ownerId.value,
        ...(analytics ? { operation: props.operation } : {}),
      },
      isCurrent: current,
    });
    if (!current()) return;
    inbox.refresh();
    notify(m('requestSent'));
    emit('close');
  } catch (failure) {
    if (current()) {
      error.value = requestErrorCode(failure);
      inbox.refresh();
    }
  } finally {
    if (current()) busy.value = false;
  }
}
onMounted(load);
onBeforeUnmount(() => lifetime.abort());
</script>
<template>
  <Modal
    :title="m('requestConnection')"
    :return-focus="returnFocus"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <form class="ai-settings-form" @submit.prevent="send">
      <p v-if="purpose" class="sharing-purpose">
        {{ m('purpose') }} · <strong>{{ m(purpose.label) }}</strong>
      </p>
      <p class="hint">
        {{ m(analytics ? 'requestAnalyticsScope' : 'requestScope') }}
      </p>
      <div class="form-field">
        <span>{{ m('sharingOwner') }}</span>
        <ChoiceDropdown
          v-model="selected"
          :label="m('sharingOwner')"
          :options="options"
          :disabled="busy"
        />
      </div>
      <label v-if="selected === 'manual'" class="form-field"
        >{{ m('personId') }}
        <input
          v-model="typedId"
          :disabled="busy"
          autocomplete="off"
          spellcheck="false"
          maxlength="36"
          required
        />
        <span class="hint">{{ m('askForId') }}</span>
      </label>
      <p v-if="readError" class="hint read-retry-notice">
        {{ m('recipientsFailed') }}
        <button class="text-button" type="button" @click="load">
          {{ t('app.retry') }}
        </button>
      </p>
      <p v-if="pending || error" class="ai-notice" role="status">
        {{ pending ? m('alreadyRequested') : aiErrorMessage(error, t) }}
      </p>
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="busy"
          @click="emit('close')"
        >
          {{ t('app.cancel') }}
        </button>
        <button class="button primary" :disabled="!canSend">
          {{ m('sendRequest') }}
        </button>
      </div>
    </form>
  </Modal>
</template>
