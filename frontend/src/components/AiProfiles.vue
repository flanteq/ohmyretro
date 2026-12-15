<script setup>
import {
  ref,
  shallowRef,
  inject,
  computed,
  nextTick,
  onMounted,
  onBeforeUnmount,
  watch,
} from 'vue';
import { api } from '../lib/api';
import {
  AI_PROFILES_PATH,
  profilePath,
  aiRouteProviderLabel,
} from '../lib/ai-profiles';
import { aiRevision } from '../lib/ai-summary';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import { confirmAction } from '../lib/confirmation';
import { requestErrorCode } from '../lib/request-error';
import {
  session,
  captureSession,
  isSessionCurrent,
  notify,
} from '../lib/session';
import { t } from '../lib/i18n';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import { useModalDiscard } from '../lib/modal-discard';
import AiSummarySettings from './AiSummarySettings.vue';
import AiSharingInbox from './AiSharingInbox.vue';
import {
  isRevocableGrant,
  sharingKey,
  sharingPurpose,
} from '../lib/ai-profile-sharing';

const props = defineProps({
  tabsId: { type: String, required: true },
  activeTab: { type: String, required: true },
  accessAvailable: Boolean,
  openRequests: Boolean,
  openCreate: Boolean,
});
const emit = defineEmits(['close-requests', 'consume-create']);
const m = (key) => t('app.aiSummary.' + key);
const formRef = ref(null);
const analyticsAvailable = computed(
  () => session.config?.aiAnalyticsAvailable === true,
);
const config = ref(null),
  editing = ref(null),
  busy = ref(false),
  error = ref('');
const actor = captureSession();
let disposed = false,
  sequence = 0,
  controller;
const returnTo = ref(null);
const current = () => !disposed && isSessionCurrent(actor);
const editor = computed(() =>
  editing.value && config.value
    ? {
        config: config.value,
        type: editing.value.type,
        creating: editing.value.creating,
        item: config.value.profiles.find(
          (item) => item.id === editing.value.id,
        ),
      }
    : null,
);
const visibleProfiles = computed(() =>
  (config.value?.profiles || []).filter(
    (p) => analyticsAvailable.value || p.type === 'generative',
  ),
);
const listHeading = ref(null);
const requestsButton = ref(null);
const createButton = ref(null);
const sharingView = shallowRef(null);
const inbox = inject(sharingKey);
const pendingCount = computed(
  () => inbox.data.value?.pendingIncomingCount || 0,
);
const delegated = computed(() => {
  const counts = new Map();
  for (const grant of inbox.data.value?.incoming || []) {
    if (grant.profileId && isRevocableGrant(grant)) {
      const count = counts.get(grant.profileId) || 0;
      counts.set(grant.profileId, count + Number(grant.remaining > 0));
    }
  }
  return counts;
});
const received = computed(() =>
  (inbox.data.value?.outgoing || []).filter(
    (row) =>
      sharingPurpose(row) &&
      row.status === 'accepted' &&
      row.remaining > 0 &&
      row.provider &&
      row.model,
  ),
);
function openSharing(profile, trigger) {
  sharingView.value = { profile, trigger: trigger || listHeading.value };
}
function closeSharing() {
  const trigger = sharingView.value?.trigger;
  sharingView.value = null;
  if (props.openRequests) emit('close-requests');
  nextTick(() => {
    if (!trigger?.isConnected) listHeading.value?.focus();
  });
}
watch(
  () => [
    props.activeTab,
    props.accessAvailable,
    props.openRequests,
    editing.value,
  ],
  ([tab, available, requested, editingProfile], previous = []) => {
    if (tab !== 'ai' || !available) sharingView.value = null;
    else if (requested && !editingProfile && !sharingView.value)
      openSharing(null, requestsButton.value);
    else if (!requested && previous[2] && !sharingView.value?.profile)
      sharingView.value = null;
  },
  { immediate: true, flush: 'post' },
);

const discard = useModalDiscard({
  isCurrent: current,
  isDirty: () => Boolean(formRef.value?.dirty),
});
const closeDisabled = computed(
  () => busy.value || formRef.value?.busy || discard.pending.value,
);
async function requestClose() {
  if (
    !closeDisabled.value &&
    (await discard.allowClose()) &&
    !closeDisabled.value
  )
    closeEditor();
}
function openEditor(type, item, trigger) {
  returnTo.value = trigger;
  editing.value = { type, id: item?.id, creating: !item };
  error.value = '';
}
function closeEditor() {
  editing.value = null;
}
async function load() {
  if (!current()) return false;
  const own = ++sequence;
  controller?.abort();
  controller = new AbortController();
  busy.value = true;
  error.value = '';
  try {
    const value = await api(AI_PROFILES_PATH, {
      cache: 'no-store',
      signal: controller.signal,
      isCurrent: current,
    });
    if (!current() || sequence !== own) return false;
    if (
      !Array.isArray(value.profiles) ||
      !Array.isArray(value.allowedTransportModes) ||
      value.profiles.some(
        (item) =>
          !item?.id ||
          !['generative', 'embedding'].includes(item.type) ||
          !item.route ||
          !aiRevision(item.revision),
      )
    )
      throw new Error('PROTOCOL_MISMATCH');
    if (
      editing.value?.id &&
      !value.profiles.some((item) => item.id === editing.value.id)
    )
      closeEditor();
    config.value = value;
    return true;
  } catch (failure) {
    if (current() && sequence === own) error.value = requestErrorCode(failure);
    return false;
  } finally {
    if (current() && sequence === own) busy.value = false;
  }
}
async function saved(item, keepOpen = false) {
  if (!current() || !item?.id) return;
  if (props.accessAvailable) inbox.refresh();
  const profiles = config.value.profiles;
  if (item.isDefault) {
    const previous = profiles.find(
      (entry) =>
        entry.type === item.type && entry.isDefault && entry.id !== item.id,
    );
    if (previous) previous.isDefault = false;
  }
  const index = profiles.findIndex((entry) => entry.id === item.id);
  if (index < 0) profiles.push(item);
  else profiles[index] = item;
  if (keepOpen) {
    editing.value.type = item.type;
    editing.value.id = item.id;
    return;
  }
  closeEditor();
  await load();
  if (current() && document.activeElement === document.body)
    returnTo.value?.focus({ preventScroll: true });
}
async function deleteProfile(item) {
  if (!current() || busy.value || !aiRevision(item.revision)) return;
  busy.value = true;
  error.value = '';
  try {
    if (
      !(await confirmAction(
        m('deleteProfileTitle').replace('{name}', item.name),
        {
          confirmLabel: t('app.delete'),
          cancelLabel: t('app.doNotDelete'),
          danger: true,
        },
      )) ||
      !current()
    )
      return;
    await api(profilePath(item.id), {
      method: 'DELETE',
      body: { expectedRevision: item.revision },
      isCurrent: current,
    });
    if (!current()) return;
    if (props.accessAvailable) inbox.refresh();
    await load();
    notify(m('profileDeleted'));
    nextTick(() => listHeading.value?.focus());
  } catch (failure) {
    if (!current()) return;
    const code = requestErrorCode(failure);
    if (['AI_PROFILE_VERSION_CONFLICT', 'AI_PROFILE_NOT_FOUND'].includes(code))
      await load();
    if (current()) error.value = code;
  } finally {
    if (current()) busy.value = false;
  }
}
watch(
  () => isSessionCurrent(actor),
  (valid) => {
    if (!valid) {
      controller?.abort();
      config.value = editing.value = null;
    }
  },
  { flush: 'sync' },
);
watch(
  () =>
    props.openCreate &&
    props.activeTab === 'ai' &&
    Boolean(config.value) &&
    !busy.value,
  (ready) => {
    if (!ready || !current() || editing.value || sharingView.value) return;
    openEditor('generative', null, createButton.value);
    emit('consume-create');
  },
  { flush: 'post', immediate: true },
);
onMounted(load);
onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
});
</script>
<template>
  <div
    :id="`${tabsId}-ai-panel`"
    class="profile-tab-panel ai-profile"
    role="tabpanel"
    :aria-labelledby="`${tabsId}-ai-tab`"
    :hidden="activeTab !== 'ai'"
    :aria-busy="busy"
  >
    <div class="profiles-header">
      <h3 ref="listHeading" tabindex="-1">{{ m('ownProfilesTitle') }}</h3>
      <div class="ai-actions profiles-header-actions">
        <button
          v-if="accessAvailable && pendingCount"
          ref="requestsButton"
          type="button"
          class="button secondary"
          @click="openSharing(null, $event.currentTarget)"
        >
          {{ m('pendingRequestsCount').replace('{count}', pendingCount) }}
        </button>
        <button
          v-if="config"
          ref="createButton"
          type="button"
          class="button primary"
          :disabled="busy"
          @click="openEditor('generative', null, $event.currentTarget)"
        >
          <Icon name="plus" :size="16" />{{ m('createProfile') }}
        </button>
      </div>
    </div>
    <p v-if="busy && !config" role="status">{{ m('loading') }}</p>
    <p v-if="error" class="ai-notice read-retry-notice" role="status">
      {{ aiErrorMessage(error, t) }}
      <button
        type="button"
        class="button secondary"
        :disabled="busy"
        @click="load"
      >
        {{ t('app.retry') }}
      </button>
    </p>
    <template v-if="config">
      <p v-if="!visibleProfiles.length" class="hint">
        {{ m(analyticsAvailable ? 'emptyProfiles' : 'emptyGenerative') }}
      </p>
      <ul v-else class="profile-list">
        <li v-for="item in visibleProfiles" :key="item.id">
          <span class="profile-row-name" :title="item.name">{{
            item.name
          }}</span>
          <div class="profile-badges">
            <span class="status-badge status-badge-muted">{{
              m(item.type)
            }}</span>
            <span v-if="item.isDefault" class="status-badge">{{
              m('profileDefault')
            }}</span>
            <span
              v-if="accessAvailable && delegated.get(item.id)"
              class="status-badge status-badge-muted"
              >{{
                m('delegatedCount').replace('{count}', delegated.get(item.id))
              }}</span
            >
          </div>
          <div class="ai-actions">
            <button
              v-if="accessAvailable && delegated.has(item.id)"
              type="button"
              class="button secondary"
              @click="openSharing(item, $event.currentTarget)"
            >
              {{ m('manageAccess') }}
            </button>
            <button
              type="button"
              class="button secondary"
              :disabled="busy"
              @click="openEditor(item.type, item, $event.currentTarget)"
            >
              {{ t('app.edit') }}
            </button>
            <button
              type="button"
              class="button danger-outline"
              :disabled="busy"
              @click="deleteProfile(item)"
            >
              {{ t('app.delete') }}
            </button>
          </div>
        </li>
      </ul>
      <Modal
        v-if="editor"
        :title="m(editor.creating ? 'createProfile' : 'editProfile')"
        :return-focus="returnTo"
        :close-disabled="closeDisabled"
        @close="requestClose"
      >
        <p v-if="error" class="ai-notice" role="status">
          {{ aiErrorMessage(error, t) }}
        </p>
        <fieldset
          class="profile-editor-fields"
          :disabled="busy || discard.pending.value"
        >
          <AiSummarySettings
            ref="formRef"
            :named="editor"
            :analytics-available="
              analyticsAvailable && config.embeddingEnabled === true
            "
            :has-granted-access="
              accessAvailable && delegated.has(editor.item?.id)
            "
            @saved="saved"
            @reload="load"
            @close="requestClose"
          />
        </fieldset>
      </Modal>
    </template>
    <template v-if="accessAvailable">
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
      <section v-if="received.length" class="received-profiles">
        <h3>{{ m('receivedProfiles') }}</h3>
        <ul class="received-list">
          <li v-for="grant in received" :key="grant.id">
            <span class="profile-row-name" :title="grant.profileName">{{
              grant.profileName
            }}</span>
            <dl class="received-profile-details">
              <div
                v-if="
                  analyticsAvailable ||
                  sharingPurpose(grant).operation !== 'summary'
                "
              >
                <dt>{{ m('purpose') }}:</dt>
                <dd>{{ m(sharingPurpose(grant).label) }}</dd>
              </div>
              <div>
                <dt>{{ m('sharingOwner') }}:</dt>
                <dd>{{ grant.profileOwner.name }}</dd>
              </div>
              <div>
                <dt>{{ m('usedRuns') }}:</dt>
                <dd>
                  {{
                    m('usedOutOfLimit')
                      .replace('{used}', grant.used)
                      .replace('{limit}', grant.limit)
                  }}
                </dd>
              </div>
              <div>
                <dt>{{ m('provider') }}:</dt>
                <dd>{{ aiRouteProviderLabel(grant) }}</dd>
              </div>
              <div>
                <dt>{{ m('model') }}:</dt>
                <dd>{{ grant.model }}</dd>
              </div>
            </dl>
          </li>
        </ul>
      </section>
      <AiSharingInbox
        v-if="sharingView"
        :profiles="visibleProfiles"
        :profile="sharingView.profile"
        :return-focus="sharingView.trigger"
        @reload-profiles="load"
        @close="closeSharing"
      />
    </template>
  </div>
</template>
<style scoped>
.ai-profile {
  grid-template-columns: minmax(0, 1fr) minmax(0, 14rem) auto;
  gap: 10px var(--space-3);
}
.ai-profile > *,
.received-profiles > * {
  grid-column: 1 / -1;
}
.profiles-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.profiles-header h3,
.received-profiles h3 {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
}
.profiles-header-actions {
  flex-wrap: wrap;
}
.received-profiles {
  margin-top: var(--space-3);
  padding-top: var(--space-4);
  border-top: var(--border-width) solid var(--line);
  row-gap: 0;
}
.received-profile-details {
  grid-column: 2 / -1;
  min-width: 0;
  contain: inline-size;
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}
.received-profile-details dt,
.received-profile-details dd {
  display: inline;
  margin: 0;
}
.received-profile-details dt {
  margin-inline-end: var(--space-1);
  color: var(--muted);
}
.profile-list,
.received-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.profile-list,
.received-profiles,
.received-list,
.profile-list li,
.received-list li {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
}
.profile-list li,
.received-list li {
  align-items: center;
  padding-block: var(--space-3);
  overflow-wrap: anywhere;
}
.received-list li {
  align-items: start;
}
.profile-list li + li,
.received-list li + li {
  border-top: 1px solid var(--line);
}
.profile-row-name {
  min-width: 0;
  font-size: 15px;
  line-height: 21px;
  font-weight: 400;
}
.profile-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) 6px;
}
.profile-badges > span {
  white-space: nowrap;
}
.profile-list .ai-actions {
  gap: 6px;
}
.profile-editor-fields {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
@media (min-width: 761px) {
  .ai-profile:has(.received-list):not(:has(.profile-list)) {
    grid-template-columns: minmax(0, 14rem) minmax(0, 1fr);
  }
}
@media (max-width: 760px) {
  .ai-profile {
    grid-template-columns: minmax(0, 1fr);
  }
  .received-list li {
    row-gap: var(--space-1);
  }
  .received-profile-details {
    grid-column: 1 / -1;
  }

  .profiles-header {
    gap: var(--space-2);
  }
  .profiles-header:has(.profiles-header-actions > button:only-child) {
    flex-wrap: nowrap;
  }
  .profiles-header-actions > button:only-child {
    white-space: nowrap;
  }
  .profile-list li {
    row-gap: 6px;
  }
  .profile-badges {
    flex-wrap: wrap;
  }
  .profile-list li .ai-actions {
    justify-content: flex-start;
  }
}
</style>
