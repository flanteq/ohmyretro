<script setup>
import {
  ref,
  computed,
  nextTick,
  onMounted,
  onBeforeUnmount,
  watch,
} from 'vue';
import { api } from '../lib/api';
import { AI_PROFILES_PATH, profilePath } from '../lib/ai-profiles';
import { aiRevision } from '../lib/ai-summary';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import { confirmAction } from '../lib/confirmation';
import { requestErrorCode } from '../lib/request-error';
import { captureSession, isSessionCurrent, notify } from '../lib/session';
import { t } from '../lib/i18n';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import { useModalDiscard } from '../lib/modal-discard';
import AiSummarySettings from './AiSummarySettings.vue';

const m = (key) => t('app.aiSummary.' + key);
const formRef = ref(null);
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
const listHeading = ref(null);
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
          item.type !== 'generative' ||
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
  const profiles = config.value.profiles;
  if (item.isDefault) {
    const previous = profiles.find(
      (entry) => entry.isDefault && entry.id !== item.id,
    );
    if (previous) previous.isDefault = false;
  }
  const index = profiles.findIndex((entry) => entry.id === item.id);
  if (index < 0) profiles.push(item);
  else profiles[index] = item;
  if (keepOpen) {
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
onMounted(load);
onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
});
</script>
<template>
  <div class="ai-profile" :aria-busy="busy">
    <div class="profiles-header">
      <h3 ref="listHeading" tabindex="-1">{{ m('profilesTitle') }}</h3>
      <button
        v-if="config"
        type="button"
        class="button primary"
        :disabled="busy"
        @click="openEditor('generative', null, $event.currentTarget)"
      >
        <Icon name="plus" :size="16" />{{ m('createProfile') }}
      </button>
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
      <p v-if="!config.profiles.length" class="hint">
        {{ m('emptyGenerative') }}
      </p>
      <ul v-else class="profile-list">
        <li v-for="item in config.profiles" :key="item.id">
          <span class="profile-row-name" :title="item.name">{{
            item.name
          }}</span>
          <div class="profile-badges">
            <span class="status-badge status-badge-muted">{{
              m('generative')
            }}</span>
            <span v-if="item.isDefault" class="status-badge">{{
              m('profileDefault')
            }}</span>
          </div>
          <div class="ai-actions">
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
            @saved="saved"
            @reload="load"
            @close="requestClose"
          />
        </fieldset>
      </Modal>
    </template>
  </div>
</template>
<style scoped>
.ai-profile {
  gap: 10px;
}
.profiles-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.profiles-header h3 {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
}
.profile-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(13.75rem, max-content) auto;
  column-gap: var(--space-3);
}
.profile-list li {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  padding-block: var(--space-3);
  overflow-wrap: anywhere;
}
.profile-list li + li {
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
@media (max-width: 700px) {
  .profiles-header {
    gap: var(--space-2);
  }
  .profile-list {
    grid-template-columns: minmax(0, 1fr);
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
