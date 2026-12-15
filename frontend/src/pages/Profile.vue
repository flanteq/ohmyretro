<script setup>
import {
  ref,
  computed,
  inject,
  watch,
  nextTick,
  onBeforeUnmount,
  useId,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../lib/api';
import {
  session,
  notify,
  report,
  reportMessage,
  loadSession,
  captureSession,
  isSessionCurrent,
  savePreferences,
  reloadPreferences,
} from '../lib/session';
import { t, locale } from '../lib/i18n';
import LanguageFlag from '../components/LanguageFlag.vue';
import Avatar from '../components/Avatar.vue';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';
import FormError from '../components/FormError.vue';
import ChoiceDropdown from '../components/ChoiceDropdown.vue';
import PaletteSwatch from '../components/PaletteSwatch.vue';
import {
  DEFAULT_VISUAL_STYLE,
  paletteForStyle,
  preferences,
  supportedPalettes,
  VISUAL_STYLES,
} from '../lib/preferences';
import { PALETTE_PRESETS } from '../lib/palettes';
import { applicationTimeZone, readDeviceTimeZone } from '../lib/display-time';
import { requestErrorCode } from '../lib/request-error';
import AiSummarySettings from '../components/AiSummarySettings.vue';
import AiProfiles from '../components/AiProfiles.vue';
import { newAiProfileHash } from '../lib/ai-profiles';
import {
  sharingEnabled,
  sharingKey,
  sharingRequestsHash,
} from '../lib/ai-profile-sharing';
import { useModalDiscard } from '../lib/modal-discard';
import { useFormError } from '../lib/form-error';
const route = useRoute();
const router = useRouter();
const tabsId = useId();
const sharingInbox = inject(sharingKey);
const tabList = ref(null);
const selfId = ref(null);
const languageOptions = [
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' },
];
const providerName = computed(() => {
  const key = `app.authProvider.${session.user?.type}`;
  const name = t(key);
  return name === key ? '' : name;
});
const aiAvailable = computed(
  () =>
    session.user?.type !== 'guest' &&
    (session.config?.features?.aiSummary?.enabled === true ||
      session.config?.aiAnalyticsAvailable === true),
);
const namedProfiles = computed(
  () =>
    session.config?.features?.aiSummary?.personalProfiles === true ||
    session.config?.aiAnalyticsAvailable === true,
);
const accessAvailable = computed(
  () => aiAvailable.value && namedProfiles.value && sharingEnabled.value,
);
const profileTabs = computed(() => [
  { id: 'personalization', label: t('app.profileTabs.personalization') },
  ...(aiAvailable.value
    ? [
        {
          id: 'ai',
          label: t(
            accessAvailable.value
              ? 'app.aiSummary.profilesTitle'
              : 'app.profileTabs.aiFeatures',
          ),
          requestsCount: accessAvailable.value
            ? sharingInbox.data.value?.pendingIncomingCount || 0
            : 0,
        },
      ]
    : []),
]);
const activeTab = computed(
  () =>
    (route.query.tab === 'access' && accessAvailable.value
      ? 'ai'
      : profileTabs.value.find(({ id }) => id === route.query.tab)?.id) ||
    'personalization',
);
const openRequests = computed(
  () =>
    accessAvailable.value &&
    activeTab.value === 'ai' &&
    route.hash === sharingRequestsHash,
);
const openCreate = computed(
  () =>
    namedProfiles.value &&
    activeTab.value === 'ai' &&
    route.hash === newAiProfileHash,
);
async function selectTab(tab, focus = false) {
  const { tab: previous, ...query } = route.query;
  if (tab !== 'personalization') query.tab = tab;
  const hash =
    tab !== 'ai' && [sharingRequestsHash, newAiProfileHash].includes(route.hash)
      ? ''
      : route.hash;
  if (previous !== query.tab)
    await router.replace({ path: route.path, query, hash });
  if (focus) {
    await nextTick();
    tabList.value?.querySelector('[aria-selected="true"]')?.focus();
  }
}
function clearProfileAction(hash) {
  if (route.hash === hash)
    return router.replace({ path: route.path, query: route.query });
}
async function copyId() {
  const id = session.user?.id;
  if (!id) return;
  const current = captureSession();
  try {
    await navigator.clipboard.writeText(id);
    if (isSessionCurrent(current)) notify(t('app.aiSummary.idCopied'));
  } catch {
    if (!isSessionCurrent(current) || !selfId.value) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(selfId.value);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}
function navigateTabs(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const tabs = profileTabs.value;
  const current = tabs.findIndex(({ id }) => id === activeTab.value);
  const offset = event.key === 'ArrowLeft' ? -1 : 1;
  let index = (current + offset + tabs.length) % tabs.length;
  if (event.key === 'Home') index = 0;
  if (event.key === 'End') index = tabs.length - 1;
  selectTab(tabs[index].id, true);
}
watch(activeTab, (tab, previous) => {
  if (tab === 'personalization' && route.query.tab === previous)
    selectTab(tab, true);
});
const cropping = ref(false),
  canvas = ref(null),
  scale = ref(1),
  busy = ref(false),
  fileInput = ref(null),
  uploadButton = ref(null),
  offsetX = ref(0),
  offsetY = ref(0),
  cropBaseline = ref(null);
const cropError = useFormError();
const cropHintId = useId();
const { form: cropForm } = cropError;
let image, sourceUrl, pointer;
const actorSession = captureSession();
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
const cropSnapshot = () =>
  JSON.stringify([scale.value, offsetX.value, offsetY.value]);
const cropDiscard = useModalDiscard({
  isCurrent,
  isDirty: () =>
    cropBaseline.value !== null && cropSnapshot() !== cropBaseline.value,
});
const cropCloseDisabled = computed(
  () => busy.value || cropDiscard.pending.value,
);
async function closeCrop() {
  if (
    cropCloseDisabled.value ||
    !(await cropDiscard.allowClose()) ||
    busy.value ||
    !cropDiscard.isCurrent()
  )
    return;
  cleanup();
}
// Keep draft and revision on the same server snapshot until Save or a conflict read.
const preferenceBaseline = ref(
  preferences.value ?? {
    revision: '0',
    palette: 'default',
    timeZone: 'auto',
    visualStyle: DEFAULT_VISUAL_STYLE,
  },
);
function editablePreferences(value) {
  return {
    palette: value.palette,
    timeZone: value.timeZone,
    visualStyle: value.visualStyle,
  };
}
const draft = ref(editablePreferences(preferenceBaseline.value));
const selectablePalettes = computed(() =>
  supportedPalettes(draft.value.visualStyle),
);
const selectedPalette = computed(() =>
  paletteForStyle(draft.value.visualStyle, draft.value.palette),
);
const timeZone = computed({
  get: () => draft.value.timeZone ?? '__application__',
  set: (value) => {
    draft.value.timeZone = value === '__application__' ? null : value;
  },
});
const preferencesBusy = ref(false),
  preferencesConflict = ref(false),
  preferencesFailed = ref(false);
const preferencePatch = computed(() =>
  Object.fromEntries(
    Object.entries(draft.value).filter(
      ([field, value]) =>
        value !== preferenceBaseline.value[field] &&
        (field !== 'palette' || selectablePalettes.value.includes(value)),
    ),
  ),
);
const preferencesChanged = computed(
  () => Object.keys(preferencePatch.value).length > 0,
);
function adoptPreferences(value, edits = {}) {
  draft.value = { ...editablePreferences(value), ...edits };
  preferenceBaseline.value = value;
}
const paletteOptions = computed(() => {
  if (selectedPalette.value === null)
    return [{ value: '', label: t('app.preferences.paletteFromStyle') }];
  return PALETTE_PRESETS.filter((preset) =>
    selectablePalettes.value.includes(preset.value),
  ).map((preset) => ({
    value: preset.value,
    label: t(`app.preferences.${preset.labelKey}`),
  }));
});
const visualStyleOptions = computed(() =>
  VISUAL_STYLES.map((value) => ({
    value,
    label: t(`app.preferences.${value}`),
  })),
);
const zoneOptions = computed(() => {
  let zones;
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [
      'UTC',
      'Europe/Moscow',
      'Europe/London',
      'America/New_York',
      'Asia/Tokyo',
    ];
  }
  const choices = [
    { value: 'auto', label: t('app.preferences.device') },
    {
      value: '__application__',
      label: `${t('app.preferences.application')} · ${applicationTimeZone.value}`,
    },
    ...[
      ...new Set([
        'UTC',
        readDeviceTimeZone(),
        applicationTimeZone.value,
        timeZone.value,
        ...zones,
      ]),
    ]
      .filter((value) => value && !['auto', '__application__'].includes(value))
      .map((value) => ({ value, label: value })),
  ];
  return choices;
});
watch(
  () => preferences.value,
  (value) => {
    if (value && !preferencesChanged.value) adoptPreferences(value);
  },
);
async function savePersonalPreferences() {
  if (preferencesBusy.value || !preferencesChanged.value || !isCurrent())
    return;
  preferencesBusy.value = true;
  preferencesFailed.value = false;
  preferencesConflict.value = false;
  try {
    const value = await savePreferences(
      preferenceBaseline.value.revision,
      preferencePatch.value,
    );
    if (!isCurrent() || !value) return;
    adoptPreferences(value);
    notify(t('app.preferences.saved'));
  } catch (error) {
    if (!isCurrent()) return;
    if (requestErrorCode(error) === 'PREFERENCES_VERSION_CONFLICT') {
      preferencesConflict.value = true;
      try {
        const value = await reloadPreferences();
        if (isCurrent() && value)
          adoptPreferences(value, preferencePatch.value);
      } catch (refreshError) {
        if (isCurrent()) {
          preferencesFailed.value = true;
          report(refreshError);
        }
      }
    } else {
      preferencesFailed.value = true;
      report(error);
    }
  } finally {
    preferencesBusy.value = false;
  }
}
function cleanup() {
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = null;
  image = null;
  cropping.value = false;
  cropBaseline.value = null;
  cropError.clear();
  pointer = null;
}
onBeforeUnmount(() => {
  disposed = true;
  cleanup();
});
function draw() {
  if (!canvas.value || !image) return;
  const ratio = Math.max(256 / image.width, 256 / image.height) * scale.value;
  const width = image.width * ratio,
    height = image.height * ratio;
  offsetX.value = Math.max(
    -(width - 256) / 2,
    Math.min((width - 256) / 2, offsetX.value),
  );
  offsetY.value = Math.max(
    -(height - 256) / 2,
    Math.min((height - 256) / 2, offsetY.value),
  );
  const ctx = canvas.value.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.drawImage(
    image,
    (256 - width) / 2 + offsetX.value,
    (256 - height) / 2 + offsetY.value,
    width,
    height,
  );
}
async function select(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    notify(t('app.avatarTooLarge'), true);
    return;
  }
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    notify(t('app.invalidImage'), true);
    return;
  }
  cleanup();
  sourceUrl = URL.createObjectURL(file);
  image = new Image();
  const selectedImage = image;
  image.onload = async () => {
    if (!isCurrent() || image !== selectedImage) return;
    scale.value = 1;
    offsetX.value = offsetY.value = 0;
    cropping.value = true;
    await nextTick();
    if (!isCurrent() || image !== selectedImage) return;
    draw();
    cropBaseline.value = cropSnapshot();
  };
  image.onerror = () => {
    if (!isCurrent() || image !== selectedImage) return;
    cleanup();
    notify(t('app.invalidImage'), true);
  };
  image.src = sourceUrl;
}
function panStart(event) {
  if (busy.value) return;
  canvas.value.setPointerCapture(event.pointerId);
  pointer = { x: event.clientX, y: event.clientY };
}
function pan(event) {
  if (!pointer) return;
  const ratio = 256 / canvas.value.getBoundingClientRect().width;
  movePhoto(
    (event.clientX - pointer.x) * ratio,
    (event.clientY - pointer.y) * ratio,
  );
  pointer = { x: event.clientX, y: event.clientY };
}
function movePhoto(dx, dy) {
  if (busy.value) return;
  offsetX.value += dx;
  offsetY.value += dy;
  draw();
}
const arrowSteps = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
function panWithKeyboard(event) {
  const direction = arrowSteps[event.key];
  if (!direction || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  const step = event.shiftKey ? 16 : 1;
  movePhoto(direction[0] * step, direction[1] * step);
}
async function save() {
  if (busy.value || !isCurrent()) return;
  busy.value = true;
  cropError.clear();
  try {
    const blob = await new Promise((resolve) =>
      canvas.value.toBlob(resolve, 'image/png'),
    );
    if (!blob) throw new Error('AVATAR_NO_FILE');
    if (!isCurrent()) return;
    const body = new FormData();
    body.append('avatar', blob, 'avatar.png');
    await api('/api/users/avatar', { method: 'POST', body });
    if (!isCurrent()) return;
    await loadSession(true);
    if (!isCurrent()) return;
    cleanup();
    notify(t('app.avatarSaved'));
  } catch (error) {
    if (isCurrent()) await cropError.show(reportMessage(error));
  } finally {
    busy.value = false;
  }
}
async function remove() {
  if (busy.value || !isCurrent()) return;
  busy.value = true;
  try {
    await api('/api/users/avatar', { method: 'DELETE' });
    if (!isCurrent()) return;
    await loadSession(true);
  } catch (error) {
    if (isCurrent()) report(error);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="workspace-page profile-page">
    <div class="page-heading">
      <div>
        <span class="eyebrow">{{ t('app.identity.feelAtHome') }}</span>
        <h1>{{ t('app.profile') }}</h1>
      </div>
    </div>
    <section class="panel profile-panel">
      <div class="profile-identity">
        <Avatar :user="session.user" large />
        <div class="profile-identity-details">
          <h2>{{ session.user.name }}</h2>
          <span v-if="providerName" class="muted">{{ providerName }}</span>
          <div
            v-if="accessAvailable && session.user.id"
            class="profile-user-id"
          >
            <span class="muted">{{ t('app.aiSummary.myIdLabel') }}</span>
            <button
              type="button"
              class="text-button profile-user-id-copy"
              :aria-label="t('app.aiSummary.copyId')"
              :title="t('app.aiSummary.copyId')"
              @click="copyId"
            >
              <span ref="selfId">{{ session.user.id }}</span>
              <Icon name="copy" :size="14" />
            </button>
          </div>
        </div>
      </div>
      <div
        ref="tabList"
        class="profile-tabs"
        role="tablist"
        :aria-label="t('app.profileTabs.label')"
        @keydown="navigateTabs"
      >
        <button
          v-for="tab in profileTabs"
          :id="`${tabsId}-${tab.id}-tab`"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          :aria-controls="`${tabsId}-${tab.id}-panel`"
          :aria-label="
            tab.requestsCount
              ? tab.label +
                ' · ' +
                t('app.aiSummary.pendingRequestsCount').replace(
                  '{count}',
                  tab.requestsCount,
                )
              : undefined
          "
          :tabindex="activeTab === tab.id ? 0 : -1"
          @click="selectTab(tab.id)"
        >
          {{ tab.label }}
          <span
            v-if="tab.requestsCount"
            class="status-badge"
            aria-hidden="true"
            >{{ tab.requestsCount > 99 ? '99+' : tab.requestsCount }}</span
          >
        </button>
      </div>
      <div
        :id="`${tabsId}-personalization-panel`"
        class="profile-tab-panel profile-personalization"
        role="tabpanel"
        :aria-labelledby="`${tabsId}-personalization-tab`"
        :hidden="activeTab !== 'personalization'"
      >
        <div
          v-if="session.user.type !== 'guest'"
          class="profile-preference-field profile-avatar"
        >
          <span>{{ t('ui.labels.avatar') }}</span>
          <div class="input-row">
            <input
              ref="fileInput"
              type="file"
              accept="image/png,image/jpeg"
              hidden
              :aria-label="t('app.upload')"
              @change="select"
            /><button
              ref="uploadButton"
              class="button secondary"
              :disabled="busy"
              @click="fileInput.click()"
            >
              <Icon name="image" />{{ t('app.upload') }}</button
            ><button
              v-if="session.user.avatarUrl"
              class="text-button danger-text"
              :disabled="busy"
              @click="remove"
            >
              {{ t('app.removeAvatar') }}
            </button>
          </div>
          <p class="hint">{{ t('app.avatarHint') }}</p>
        </div>
        <div class="profile-preference-field profile-language">
          <span>{{ t('app.language') }}</span
          ><ChoiceDropdown
            v-model="locale"
            :label="t('app.language')"
            :options="languageOptions"
          >
            <template #selection="{ option }"
              ><LanguageFlag v-if="option" :code="option.value"
            /></template>
            <template #option="{ option }"
              ><LanguageFlag :code="option.value" /><span>{{
                option.label
              }}</span></template
            >
          </ChoiceDropdown>
        </div>
        <form
          class="profile-preferences"
          @submit.prevent="savePersonalPreferences"
        >
          <h3>{{ t('app.preferences.title') }}</h3>
          <p class="muted">{{ t('app.preferences.hint') }}</p>
          <div class="profile-preference-field">
            <span>{{ t('app.preferences.visualStyle') }}</span>
            <ChoiceDropdown
              v-model="draft.visualStyle"
              :label="t('app.preferences.visualStyle')"
              :options="visualStyleOptions"
              :disabled="preferencesBusy"
            />
          </div>
          <div class="profile-preference-field">
            <span>{{ t('app.preferences.palette') }}</span>
            <ChoiceDropdown
              :model-value="selectedPalette ?? ''"
              :label="t('app.preferences.palette')"
              :options="paletteOptions"
              :disabled="preferencesBusy || selectedPalette === null"
              @update:model-value="draft.palette = $event"
            >
              <template #selection="{ option }"
                ><PaletteSwatch v-if="option?.value" :value="option.value"
              /></template>
              <template #option="{ option }"
                ><PaletteSwatch :value="option.value" /><span>{{
                  option.label
                }}</span></template
              >
            </ChoiceDropdown>
          </div>
          <div class="profile-preference-field">
            <span>{{ t('app.preferences.timeZone') }}</span>
            <ChoiceDropdown
              v-model="timeZone"
              :label="t('app.preferences.timeZone')"
              :options="zoneOptions"
              :disabled="preferencesBusy"
              searchable
              :search-label="t('app.preferences.searchZone')"
              :search-placeholder="t('app.preferences.searchZonePlaceholder')"
              :empty-label="t('app.preferences.noZones')"
            />
          </div>
          <p
            v-if="preferencesConflict"
            role="status"
            class="profile-preferences-notice"
          >
            {{ t('app.preferences.conflict') }}
          </p>
          <p v-if="preferencesFailed" role="status" class="danger-text">
            {{ t('app.preferences.failed') }}
          </p>
          <button
            class="button primary"
            type="submit"
            :disabled="preferencesBusy || !preferencesChanged"
          >
            {{ preferencesBusy ? t('app.saving') : t('app.save') }}
          </button>
        </form>
      </div>
      <AiProfiles
        v-if="aiAvailable && namedProfiles"
        :tabs-id="tabsId"
        :active-tab="activeTab"
        :access-available="accessAvailable"
        :open-requests="openRequests"
        :open-create="openCreate"
        @close-requests="clearProfileAction(sharingRequestsHash)"
        @consume-create="clearProfileAction(newAiProfileHash)"
      />
      <div
        v-else-if="aiAvailable"
        :id="`${tabsId}-ai-panel`"
        class="profile-tab-panel"
        role="tabpanel"
        :aria-labelledby="`${tabsId}-ai-tab`"
        :hidden="activeTab !== 'ai'"
      >
        <AiSummarySettings />
      </div>
    </section>
    <Modal
      v-if="cropping"
      :title="t('app.avatarCrop')"
      :return-focus="uploadButton"
      :close-disabled="cropCloseDisabled"
      @close="closeCrop"
      ><div ref="cropForm">
        <div class="crop-preview">
          <canvas
            ref="canvas"
            width="256"
            height="256"
            tabindex="0"
            autofocus
            role="application"
            :aria-label="t('app.avatarPosition')"
            :aria-describedby="cropHintId"
            :aria-disabled="busy"
            @keydown="panWithKeyboard"
            @pointerdown="panStart"
            @pointermove="pan"
            @pointerup="pointer = null"
            @pointercancel="pointer = null"
          ></canvas>
          <p :id="cropHintId" class="hint">{{ t('app.avatarPositionHint') }}</p>
        </div>
        <label class="form-field"
          >{{ t('app.scale')
          }}<input
            v-model.number="scale"
            type="range"
            min="1"
            max="4"
            step="0.01"
            :disabled="busy"
            @input="draw"
        /></label>
        <FormError :error="cropError.state" />
        <div class="modal-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="cropCloseDisabled"
            @click="closeCrop"
          >
            {{ t('app.cancel') }}</button
          ><button
            type="button"
            class="button primary"
            :disabled="busy"
            @click="save"
          >
            {{ busy ? t('app.saving') : t('app.save') }}
          </button>
        </div>
      </div></Modal
    >
  </div>
</template>
<style scoped>
.crop-preview {
  gap: var(--space-3);
  text-align: center;
}
.crop-preview canvas {
  box-shadow: 0 0 0 1px var(--line);
}
.crop-preview canvas:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 3px;
}
</style>
