<script setup>
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../lib/i18n';
import { api } from '../lib/api';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import {
  isRevocableGrant,
  sharingPurpose,
  sharingKey,
  sharingPath,
} from '../lib/ai-profile-sharing';
import { captureSession, isSessionCurrent, notify } from '../lib/session';
import { requestErrorCode } from '../lib/request-error';
import Modal from './Modal.vue';
import ChoiceDropdown from './ChoiceDropdown.vue';

const props = defineProps({
  profiles: { type: Array, required: true },
  profile: Object,
  returnFocus: Object,
});
const emit = defineEmits(['reload-profiles', 'close']);
const m = (key) => t('app.aiSummary.' + key);
const inbox = inject(sharingKey);
const actor = captureSession();
let disposed = false;
const current = () => !disposed && isSessionCurrent(actor);
const rows = computed(() =>
  (inbox.data.value?.incoming || []).filter((row) =>
    props.profile
      ? isRevocableGrant(row) && row.profileId === props.profile.id
      : row.status === 'pending',
  ),
);
const listTitle = computed(() =>
  m(props.profile ? 'profileAccessTitle' : 'incomingSharing'),
);
const actionTitles = {
  accept: 'shareProfile',
  decline: 'declineRequest',
  revoke: 'revokeAccess',
};
const list = ref(null),
  form = ref(null),
  dialog = ref(null),
  profileId = ref(''),
  limit = ref(1),
  busy = ref(false),
  error = ref('');
const purpose = computed(() => sharingPurpose(dialog.value?.row));
const selected = computed(() =>
  props.profiles.find((p) => p.id === profileId.value),
);
const readyForRequest = (profile) =>
  (purpose.value?.operation === 'summary'
    ? profile?.personalReadiness
    : profile?.analyticsReadiness
  )?.generationRouteReady === true;
const profileOptions = computed(() => [
  ...(!profileId.value
    ? [{ value: '', label: m('chooseProfile'), disabled: true }]
    : []),
  ...props.profiles
    .filter((p) => p.type === purpose.value?.profileType)
    .map((p) => ({
      value: p.id,
      label: p.name + (p.route?.model ? ' · ' + p.route.model : ''),
      disabled: !readyForRequest(p),
    })),
]);
const ready = computed(() =>
  profileOptions.value.some((option) => !option.disabled),
);
const validApproval = computed(
  () =>
    selected.value?.type === purpose.value?.profileType &&
    readyForRequest(selected.value) &&
    Number.isSafeInteger(limit.value) &&
    limit.value >= 1 &&
    limit.value <= 2147483647,
);
function open(row, action) {
  error.value = '';
  profileId.value = '';
  limit.value = 1;
  dialog.value = { row, action };
  nextTick(() => form.value?.focus({ preventScroll: true }));
}
function rowKey(row) {
  return row.id;
}
function closeAction() {
  const { row, action } = dialog.value;
  dialog.value = null;
  nextTick(() => {
    const trigger = list.value?.querySelector(
      `[data-entry="${rowKey(row)}"] [data-action="${action}"]`,
    );
    (trigger || list.value)?.focus({ preventScroll: true });
  });
}
function requestClose() {
  if (busy.value) return;
  if (dialog.value) closeAction();
  else emit('close');
}
async function submit() {
  if (busy.value || !dialog.value || !stillActionable.value || !current())
    return;
  const { row, action } = dialog.value;
  if (action === 'accept' && !validApproval.value) return;
  busy.value = true;
  error.value = '';
  try {
    await api(sharingPath + '/' + encodeURIComponent(row.id) + '/' + action, {
      method: 'POST',
      body:
        action === 'accept'
          ? {
              profileId: selected.value.id,
              expectedProfileRevision: selected.value.revision,
              limit: limit.value,
            }
          : {},
      isCurrent: current,
    });
    if (!current()) return;
    await inbox.refresh();
    if (!current()) return;
    closeAction();
    notify(
      m(
        {
          accept: 'accessGranted',
          decline: 'requestDeclined',
          revoke: 'accessRevoked',
        }[action],
      ),
    );
  } catch (failure) {
    if (!current()) return;
    error.value = requestErrorCode(failure);
    await inbox.refresh();
    if (!current()) return;
    if (
      [
        'AI_PROFILE_VERSION_CONFLICT',
        'AI_PROFILE_NOT_FOUND',
        'AI_SHARING_UNAVAILABLE',
      ].includes(error.value)
    ) {
      profileId.value = '';
      emit('reload-profiles');
    }
  } finally {
    if (current()) busy.value = false;
  }
}
const openRow = computed(() =>
  inbox.data.value?.incoming.find((row) => row.id === dialog.value?.row.id),
);
const stillActionable = computed(
  () =>
    openRow.value &&
    (dialog.value?.action === 'revoke'
      ? isRevocableGrant(openRow.value)
      : openRow.value.status === 'pending' &&
        !!purpose.value &&
        purpose.value.operation === sharingPurpose(openRow.value)?.operation),
);
watch(
  () => [selected.value?.id, selected.value?.revision],
  ([id, revision], [oldId, oldRevision]) => {
    if (id && id === oldId && revision !== oldRevision) profileId.value = '';
  },
);
onBeforeUnmount(() => {
  disposed = true;
});
</script>
<template>
  <Modal
    :title="dialog ? m(actionTitles[dialog.action]) : listTitle"
    :return-focus="returnFocus"
    :close-disabled="busy"
    @close="requestClose"
  >
    <section
      v-if="!dialog"
      ref="list"
      class="sharing-list-view"
      tabindex="-1"
      :aria-label="listTitle"
    >
      <p v-if="profile" class="sharing-profile-name">
        {{ m('profileAccessLabel') }} <strong>{{ profile.name }}</strong>
      </p>
      <p v-else-if="rows.length" class="hint">{{ m('incomingSharingHint') }}</p>
      <p
        v-if="inbox.error.value"
        class="ai-notice read-retry-notice"
        role="status"
      >
        {{ m('sharingReadFailed') }}
        <button
          type="button"
          class="button secondary"
          :disabled="inbox.loading.value"
          @click="inbox.refresh"
        >
          {{ t('app.retry') }}
        </button>
      </p>
      <p v-else-if="!inbox.data.value" class="hint" role="status">
        {{ m('loading') }}
      </p>
      <p v-else-if="!rows.length" class="hint" role="status">
        {{ m(profile ? 'noProfileAccess' : 'noPendingRequests') }}
      </p>
      <ul
        v-if="rows.length"
        class="sharing-list"
        :class="{ 'sharing-grants-list': profile }"
      >
        <li v-for="row in rows" :key="rowKey(row)" :data-entry="rowKey(row)">
          <div class="sharing-requester">
            <strong>{{ row.requester.name }}</strong>
            <div v-if="sharingPurpose(row)" class="hint">
              {{ m(sharingPurpose(row).label) }}
            </div>
          </div>
          <span v-if="profile" class="hint sharing-quota">
            {{
              m('grantUsage')
                .replace('{used}', row.used)
                .replace('{limit}', row.limit)
            }}
          </span>
          <div class="ai-actions">
            <button
              v-if="profile"
              type="button"
              class="button danger-outline"
              data-action="revoke"
              :aria-label="m('revokeAccess')"
              @click="open(row, 'revoke')"
            >
              {{ m('revokeShort') }}
            </button>
            <template v-else>
              <button
                type="button"
                class="button danger-outline"
                data-action="decline"
                :aria-label="m('declineRequest')"
                @click="open(row, 'decline')"
              >
                {{ m('declineShort') }}
              </button>
              <button
                type="button"
                class="button primary"
                data-action="accept"
                :aria-label="m('shareProfile')"
                @click="open(row, 'accept')"
              >
                {{ m('shareShort') }}
              </button>
            </template>
          </div>
        </li>
      </ul>
      <div class="modal-actions">
        <button type="button" class="button secondary" @click="requestClose">
          {{ t('app.close') }}
        </button>
      </div>
    </section>
    <form
      v-else
      ref="form"
      tabindex="-1"
      class="ai-settings-form"
      @submit.prevent="submit"
    >
      <dl class="ai-route-meta">
        <template v-if="purpose"
          ><dt>{{ m('purpose') }}</dt>
          <dd>{{ m(purpose.label) }}</dd></template
        >
        <dt>{{ m('accessRecipient') }}</dt>
        <dd>
          {{ dialog.row.requester.name }}
          <small class="hint">{{ dialog.row.requester.id }}</small>
        </dd>
        <template v-if="dialog.row.profileName"
          ><dt>{{ m('profileName') }}</dt>
          <dd>{{ dialog.row.profileName }}</dd></template
        >
      </dl>
      <template v-if="dialog.action === 'accept'">
        <div class="form-field">
          <span>{{
            m(
              purpose?.profileType === 'embedding'
                ? 'yourEmbeddingProfile'
                : 'yourProfile',
            )
          }}</span>
          <ChoiceDropdown
            v-model="profileId"
            :label="
              m(
                purpose?.profileType === 'embedding'
                  ? 'yourEmbeddingProfile'
                  : 'yourProfile',
              )
            "
            :options="profileOptions"
            :disabled="busy || !ready"
          />
        </div>
        <div v-if="!ready" class="hint">
          {{
            m(
              purpose?.profileType === 'embedding'
                ? 'configureEmbeddingBeforeSharing'
                : 'configureBeforeSharing',
            )
          }}
          <button type="button" class="text-button" @click="emit('close')">
            {{ m('ownProfilesTitle') }}
          </button>
        </div>
        <label class="form-field"
          >{{ m('allowedRuns')
          }}<input
            v-model.number="limit"
            type="number"
            inputmode="numeric"
            min="1"
            max="2147483647"
            step="1"
            required
            :disabled="busy"
        /></label>
        <p class="ai-notice ai-disclosure">
          {{
            m(
              purpose?.operation === 'summary'
                ? 'allowConditions'
                : 'allowAnalyticsConditions',
            )
          }}
        </p>
      </template>
      <p v-else-if="dialog.action === 'revoke'" class="hint">
        {{ m('revokeConditions') }}
      </p>
      <p v-if="error || !stillActionable" role="status" class="ai-notice">
        {{ aiErrorMessage(error || 'AI_SHARING_STATE_CHANGED', t) }}
      </p>
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="busy"
          @click="requestClose"
        >
          {{ t('app.cancel') }}
        </button>
        <button
          :class="['button', dialog.action === 'accept' ? 'primary' : 'danger']"
          :disabled="
            busy ||
            !stillActionable ||
            (dialog.action === 'accept' && !validApproval)
          "
        >
          {{
            m(
              {
                accept: 'grantAccess',
                decline: 'declineRequest',
                revoke: 'revokeAccess',
              }[dialog.action],
            )
          }}
        </button>
      </div>
    </form>
  </Modal>
</template>
<style scoped>
.ai-settings-form {
  grid-template-columns: minmax(0, 1fr);
}
.sharing-list-view {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
}
.sharing-list-view p {
  margin: 0;
}
.sharing-list .ai-actions {
  gap: var(--space-2);
}
.sharing-list-view > .modal-actions {
  margin-top: 0;
}
.sharing-profile-name {
  overflow-wrap: anywhere;
}
.sharing-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-block: var(--space-2);
}
.sharing-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.sharing-grants-list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) fit-content(45%) minmax(0, 1fr);
}
.sharing-grants-list .ai-actions {
  justify-self: end;
}
.sharing-list li + li {
  border-top: var(--border-width) solid var(--line);
}
.sharing-requester {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sharing-quota {
  text-align: center;
  overflow-wrap: anywhere;
}
.ai-route-meta dd,
.ai-settings-form .hint {
  overflow-wrap: anywhere;
}
@media (max-width: 540px) {
  .sharing-list .ai-actions {
    justify-content: flex-start;
  }
  .sharing-grants-list .button {
    padding-inline: var(--space-3);
  }
}
@media (max-width: 420px) {
  .sharing-grants-list li {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: var(--space-1);
  }
  .sharing-quota {
    grid-column: 1;
    grid-row: 2;
    text-align: start;
  }
  .sharing-grants-list .ai-actions {
    grid-column: 2;
    grid-row: 1 / span 2;
  }
}
</style>
