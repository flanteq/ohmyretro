<script setup>
import {
  computed,
  nextTick,
  onMounted,
  onBeforeUnmount,
  reactive,
  ref,
  watch,
} from 'vue';
import { api } from '../lib/api';
import { profilePath, AI_PROFILES_PATH, aiProviders } from '../lib/ai-profiles';
import {
  captureSession,
  isSessionCurrent,
  session,
  notify,
} from '../lib/session';
import { aiRevision } from '../lib/ai-summary';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import { requestErrorCode } from '../lib/request-error';
import { confirmAction } from '../lib/confirmation';
import { t } from '../lib/i18n';
import ChoiceDropdown from './ChoiceDropdown.vue';
import AiModelField from './AiModelField.vue';
import Icon from './Icon.vue';
import {
  modelTarget,
  validModelId,
  createModelCatalog,
} from '../lib/ai-models';

// Named profiles reuse the established connection editor and catalog.
const props = defineProps({
  named: Object,
  hasGrantedAccess: Boolean,
  analyticsAvailable: Boolean,
});
const emit = defineEmits(['saved', 'close', 'reload']);
const name = ref(props.named?.item?.name || '');
const nameInput = ref(null);
const modelField = ref(null);
const defaultProfile = ref(false);
const profileType = ref(
  props.named?.item?.type ?? props.named?.type ?? 'generative',
);
const embedding = computed(() => profileType.value === 'embedding');
const m = (key) => t(`app.aiSummary.${key}`);
const actor = captureSession();
let disposed = false,
  sequence = 0,
  controller,
  resetting = false;
const current = () => !disposed && isSessionCurrent(actor);
const loading = ref(false),
  busy = ref(false),
  profile = ref(null),
  error = ref(''),
  conflict = ref(false),
  secret = ref(''),
  keyOperation = ref('keep'),
  keyRemovalPending = ref(false);
const form = reactive({
  source: 'server',
  provider: 'openai-compatible',
  model: '',
  baseUrl: '',
  accountId: '',
  authMode: 'bearer',
  transportMode: 'direct',
});
const connectionValues = (value = form) =>
  JSON.stringify({
    source: value.source,
    provider: value.provider,
    baseUrl: value.baseUrl,
    accountId: value.accountId,
    authMode: value.authMode,
    transportMode: value.transportMode,
  });
const baseline = ref('');
const connectionChanged = computed(
  () =>
    connectionValues() !== baseline.value ||
    keyOperation.value !== 'keep' ||
    Boolean(secret.value),
);
const changed = computed(
  () =>
    connectionChanged.value ||
    (props.named &&
      (profileType.value !== props.named.type ||
        name.value.trim() !== (props.named.item?.name || '') ||
        defaultProfile.value !== Boolean(props.named.item?.isDefault) ||
        form.model !== (props.named.item?.route.model || ''))),
);
defineExpose({
  dirty: changed,
  busy: computed(() => busy.value || keyRemovalPending.value),
});
const modelReady = computed(
  () =>
    form.source === 'personal' &&
    profile.value?.override &&
    profile.value.personalReadiness?.credentialsReady,
);
const catalog = createModelCatalog({
  request: api,
  path: () =>
    props.named
      ? profilePath(props.named.item.id) + '/models'
      : '/api/preferences/ai-summary/models',
  current,
  profile: () => profile.value,
  eligible: () =>
    Boolean(
      modelReady.value &&
      !connectionChanged.value &&
      !busy.value &&
      profile.value?.personalReadiness?.canDiscoverModels,
    ),
});
const modelChanged = computed(
  () => form.model !== (profile.value?.override?.model || ''),
);
const modelChangeRevokesAccess = computed(
  () =>
    props.hasGrantedAccess &&
    form.model.trim() !== (props.named?.item?.route.model || ''),
);
const providerChanged = computed(() =>
  Boolean(
    profile.value?.override &&
    form.provider !== profile.value.override.provider,
  ),
);
const hasCurrentKey = computed(() =>
  Boolean(profile.value?.keyConfigured && !providerChanged.value),
);
const usesKey = computed(() => form.authMode !== 'none');
const savedKeyTargetChanged = computed(
  () =>
    hasCurrentKey.value &&
    usesKey.value &&
    keyOperation.value === 'keep' &&
    modelTarget(form) !== modelTarget(profile.value.override),
);
const keyRequired = computed(() => Boolean(props.named) && usesKey.value);
const needsNewKey = computed(
  () =>
    keyRequired.value &&
    (!hasCurrentKey.value ||
      form.authMode !== profile.value.override.authMode ||
      modelTarget(form) !== modelTarget(profile.value.override)),
);
const selectedKeyOperation = computed(() => {
  if (needsNewKey.value) return 'replace';
  if (!usesKey.value) return providerChanged.value ? 'remove' : 'keep';
  if (providerChanged.value && keyOperation.value === 'keep') return 'remove';
  return keyOperation.value;
});
const canSetKey = computed(() => usesKey.value && !needsNewKey.value);
const canRemoveKey = computed(() => hasCurrentKey.value && !keyRequired.value);
const choosingModel = computed(() =>
  Boolean(props.named?.creating && props.named.item),
);
const modelRequired = computed(
  () => choosingModel.value && !connectionChanged.value,
);
const invalidNamedProfile = computed(
  () =>
    Boolean(props.named) &&
    ((embedding.value && !props.analyticsAvailable) ||
      !name.value.trim() ||
      !profile.value?.allowedTransportModes.includes(form.transportMode) ||
      (selectedKeyOperation.value === 'replace' &&
        (!secret.value.trim() || !profile.value?.cryptoAvailable)) ||
      (modelRequired.value && !form.model.trim()) ||
      (form.model.trim().length > 0 && !validModelId(form.model))),
);
const saveLabel = computed(() => {
  if (busy.value) return m('working');
  if (!props.named)
    return m(form.source === 'personal' ? 'saveConnection' : 'saveSettings');
  if (props.named.creating)
    return t(choosingModel.value ? 'app.save' : 'app.continue');
  return m('saveProfile');
});
const sourceOptions = computed(() => [
  { value: 'server', label: m('server') },
  { value: 'personal', label: m('personal') },
]);
const providers = computed(() =>
  aiProviders.filter((option) =>
    embedding.value
      ? ['openai', 'openai-compatible', 'cloudflare-workers-ai'].includes(
          option.value,
        )
      : props.named || option.value !== 'openai',
  ),
);
function changeType(value) {
  if (
    busy.value ||
    conflict.value ||
    props.named?.item ||
    !props.analyticsAvailable ||
    !['embedding', 'generative'].includes(value)
  )
    return;
  if (value !== profileType.value) form.model = '';
  profileType.value = value;
  const allowed = allowedNamedModes();
  if (!allowed.includes(form.transportMode)) form.transportMode = allowed[0];
  if (!providers.value.some((p) => p.value === form.provider))
    form.provider = 'openai';
}
const modes = computed(() => {
  const allowed = profile.value?.allowedTransportModes || [];
  const options = allowed.map((value) => ({
    value,
    label: m(value),
  }));
  if (props.named && !allowed.includes('direct'))
    options.unshift({
      value: 'direct',
      label: m('directForbidden'),
      disabled: true,
    });
  return options;
});
const routeMatchesSource = computed(
  () =>
    profile.value?.effectiveRoute?.source ===
    (form.source === 'server' ? 'server_default' : 'user_override'),
);
const recipient = computed(() => {
  const route = profile.value?.effectiveRoute;
  return route
    ? route.recipient.origin +
        (route.source === 'server_default' ? '' : route.recipient.basePath)
    : '';
});
const authentication = computed(() => [
  {
    value: form.provider === 'anthropic' ? 'api_key' : 'bearer',
    label: m('keyAuth'),
  },
  ...(form.provider === 'openai-compatible'
    ? [{ value: 'none', label: m('noAuth') }]
    : []),
]);
function validate(value) {
  if (
    !value ||
    !aiRevision(value.revision) ||
    !Array.isArray(value.allowedTransportModes) ||
    typeof value.keyConfigured !== 'boolean' ||
    typeof value.cryptoAvailable !== 'boolean'
  )
    throw new Error('PROTOCOL_MISMATCH');
  const readiness = value.personalReadiness;
  if (
    value.override
      ? !readiness ||
        ![
          'credentialsReady',
          'modelSelected',
          'generationRouteReady',
          'canDiscoverModels',
        ].every((key) => typeof readiness[key] === 'boolean') ||
        ![
          null,
          'AI_DISABLED',
          'AI_CREDENTIAL_INVALID',
          'AI_ENDPOINT_FORBIDDEN',
          'AI_TRANSPORT_FORBIDDEN',
          'AI_ROUTE_UNAVAILABLE',
          'AI_MODEL_REQUIRED',
        ].includes(readiness.reason)
      : readiness !== null
  )
    throw new Error('PROTOCOL_MISMATCH');
  return value;
}
function profileForm(value) {
  const route = value.override;
  return {
    source: route || props.named ? 'personal' : 'server',
    provider: route?.provider || (props.named ? 'openai' : 'openai-compatible'),
    model: route?.model || '',
    baseUrl: route?.baseUrl || (props.named ? 'https://api.openai.com/v1' : ''),
    accountId: route?.accountId || '',
    authMode: route?.authMode || 'bearer',
    transportMode: value.transportMode,
  };
}
function reset(value = profile.value) {
  if (!value) return;
  resetting = true;
  name.value = props.named?.item?.name || '';
  defaultProfile.value = Boolean(props.named?.item?.isDefault);
  Object.assign(form, profileForm(value));
  resetting = false;
  baseline.value = connectionValues();
  secret.value = '';
  keyOperation.value = 'keep';
  conflict.value = false;
}
function allowedNamedModes() {
  const config = props.named.config;
  return (
    (embedding.value
      ? config.embeddingAllowedTransportModes
      : (config.generativeAllowedTransportModes ??
        config.allowedTransportModes)) || []
  );
}
function showNamedProfile(focus = 'name') {
  const { item, config } = props.named;
  catalog.invalidate();
  error.value = '';
  profile.value = {
    override: item?.route || null,
    revision: item?.revision,
    transportMode: item?.transportMode || allowedNamedModes()[0],
    keyConfigured: Boolean(item?.keyConfigured),
    personalReadiness:
      !config.globalEnabled &&
      config.generativeEnabled &&
      !embedding.value &&
      item?.analyticsReadiness
        ? { ...item.analyticsReadiness, canDiscoverModels: false }
        : item?.personalReadiness,
    get allowedTransportModes() {
      return allowedNamedModes();
    },
    get globalEnabled() {
      return embedding.value
        ? config.embeddingEnabled
        : (config.generativeEnabled ?? config.globalEnabled);
    },
    cryptoAvailable: config.cryptoAvailable,
  };
  reset();
  nextTick(() => {
    if (focus === 'model') modelField.value?.focus({ preventScroll: false });
    else nameInput.value?.focus({ preventScroll: true });
  });
}
watch(
  () => props.named?.item,
  (item) => {
    if (!item || !current()) return;
    showNamedProfile(
      props.named.creating && !item.route.model ? 'model' : 'name',
    );
  },
);
async function load() {
  if (props.named) {
    if (conflict.value || error.value) emit('reload');
    else showNamedProfile();
    return;
  }
  if (!current() || busy.value || keyRemovalPending.value) return;
  catalog.invalidate();
  const own = ++sequence;
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  error.value = '';
  try {
    const value = validate(
      await api('/api/preferences/ai-summary', {
        cache: 'no-store',
        signal: controller.signal,
        isCurrent: current,
      }),
    );
    if (!current() || own !== sequence) return;
    profile.value = value;
    reset(value);
  } catch (failure) {
    if (current() && own === sequence) error.value = requestErrorCode(failure);
  } finally {
    if (current() && own === sequence) loading.value = false;
  }
}
async function save(remove = false, modelOnly = false) {
  if (
    !current() ||
    busy.value ||
    keyRemovalPending.value ||
    !profile.value ||
    (conflict.value && !remove)
  )
    return;
  if (
    modelOnly &&
    (!modelReady.value || changed.value || !validModelId(form.model))
  )
    return;
  if (
    remove &&
    !(await confirmAction(m('deleteSettingsTitle'), {
      cancelLabel: t('app.doNotDelete'),
      message: m('deleteSettingsMessage'),
      confirmLabel: m('deleteOverride'),
      danger: true,
    }))
  )
    return;
  if (!current()) return;
  const expectedRevision = profile.value.revision;
  const route =
    form.source === 'server'
      ? null
      : {
          provider: form.provider,
          ...(form.provider === 'cloudflare-workers-ai'
            ? { accountId: form.accountId.trim() }
            : { baseUrl: form.baseUrl.trim() }),
          authMode: form.authMode,
        };
  if (props.named && ['anthropic', 'openai'].includes(form.provider))
    delete route.baseUrl;
  const sameTarget = modelTarget(route) === modelTarget(profile.value.override);
  if (route) {
    const savedModel = profile.value.override?.model;
    if (modelOnly) route.model = form.model;
    else if (sameTarget && savedModel) route.model = savedModel;
  }
  if (invalidNamedProfile.value) return;
  if (
    props.named &&
    embedding.value &&
    (!props.analyticsAvailable ||
      !providers.value.some((p) => p.value === form.provider))
  )
    return;
  if (props.named && !modelOnly) {
    if (form.model.trim()) route.model = form.model.trim();
    else delete route.model;
  }
  const modelDraft = form.model;
  const body = remove
    ? { expectedRevision }
    : {
        expectedRevision,
        route: modelOnly
          ? { ...profile.value.override, model: form.model }
          : route,
        transportMode: modelOnly
          ? profile.value.transportMode
          : form.transportMode,
        apiKey: {
          operation: modelOnly
            ? 'keep'
            : route
              ? selectedKeyOperation.value
              : 'remove',
          ...(!modelOnly && route && selectedKeyOperation.value === 'replace'
            ? { value: secret.value }
            : {}),
        },
      };
  catalog.invalidate(modelOnly);
  busy.value = true;
  error.value = '';
  conflict.value = false;
  try {
    if (props.named) {
      const item = props.named.item;
      const namedBody = { ...body, name: name.value.trim() };
      if (item && defaultProfile.value !== item.isDefault)
        namedBody.isDefault = defaultProfile.value;
      if (!item) {
        delete namedBody.expectedRevision;
        namedBody.type = profileType.value;
        if (namedBody.apiKey.operation === 'keep')
          namedBody.apiKey = { operation: 'remove' };
      }
      const result = await api(item ? profilePath(item.id) : AI_PROFILES_PATH, {
        method: item ? 'PUT' : 'POST',
        body: namedBody,
        isCurrent: current,
      });
      if (current()) {
        secret.value = '';
        const keepOpen = props.named.creating && !route.model;
        if (!keepOpen) notify(m('savedSettings'));
        emit('saved', result.profile, keepOpen);
      }
      return;
    }
    const value = validate(
      await api('/api/preferences/ai-summary', {
        method: remove ? 'DELETE' : 'PUT',
        body,
        isCurrent: current,
      }),
    );
    if (!current()) return;
    profile.value = value;
    reset(value);
    if (!remove && !modelOnly && sameTarget) form.model = modelDraft;
    notify(m('savedSettings'));
  } catch (failure) {
    if (!current()) return;
    secret.value = '';
    keyOperation.value = 'keep';
    if (requestErrorCode(failure) === 'AI_PROFILE_VERSION_CONFLICT')
      conflict.value = true;
    else error.value = requestErrorCode(failure);
  } finally {
    if (current()) busy.value = false;
  }
  if (current() && !remove && !modelOnly && !error.value && !conflict.value)
    catalog.read();
}
async function removeSavedKey() {
  if (
    !current() ||
    busy.value ||
    loading.value ||
    keyRemovalPending.value ||
    (props.named && (changed.value || keyRequired.value)) ||
    conflict.value ||
    !profile.value?.keyConfigured
  )
    return;
  const body = {
    expectedRevision: profile.value.revision,
    route: profile.value.override ? { ...profile.value.override } : null,
    transportMode: profile.value.transportMode,
    apiKey: { operation: 'remove' },
  };
  keyRemovalPending.value = true;
  let removed = false;
  try {
    const accepted = await confirmAction(m('deleteKeyTitle'), {
      cancelLabel: t('app.doNotDelete'),
      message: m('deleteKeyMessage'),
      confirmLabel: m('removeKey'),
      danger: true,
    });
    if (
      !accepted ||
      !current() ||
      busy.value ||
      loading.value ||
      conflict.value ||
      profile.value?.revision !== body.expectedRevision ||
      !profile.value?.keyConfigured
    )
      return;
    busy.value = true;
    error.value = '';
    secret.value = '';
    keyOperation.value = 'keep';
    catalog.invalidate();
    if (props.named) {
      const result = await api(profilePath(props.named.item.id), {
        method: 'PUT',
        body: { ...body, name: props.named.item.name },
        isCurrent: current,
      });
      if (current()) {
        notify(m('keyRemoved'));
        emit('saved', result.profile, true);
      }
      return;
    }
    const value = validate(
      await api('/api/preferences/ai-summary', {
        method: 'PUT',
        body,
        isCurrent: current,
      }),
    );
    if (!current()) return;
    profile.value = value;
    baseline.value = connectionValues(profileForm(value));
    removed = true;
    notify(m('keyRemoved'));
  } catch (failure) {
    if (!current()) return;
    if (requestErrorCode(failure) === 'AI_PROFILE_VERSION_CONFLICT')
      conflict.value = true;
    else error.value = requestErrorCode(failure);
  } finally {
    keyRemovalPending.value = false;
    if (current()) busy.value = false;
  }
  if (removed && current()) catalog.read();
}
watch(
  () => [connectionValues(), keyOperation.value, secret.value],
  () => catalog.invalidate(),
  { flush: 'sync' },
);
watch(
  () => catalog.state.error,
  (value) => {
    if (value === 'AI_PROFILE_VERSION_CONFLICT') conflict.value = true;
  },
);
watch(
  () => form.provider,
  (value) => {
    if (resetting) return;
    secret.value = '';
    keyOperation.value = 'keep';
    const savedRoute = profile.value?.override;
    if (savedRoute?.provider === value) {
      form.baseUrl = savedRoute.baseUrl || '';
      form.accountId = savedRoute.accountId || '';
      form.authMode = savedRoute.authMode;
      return;
    }
    if (value === 'openai') form.baseUrl = 'https://api.openai.com/v1';
    else if (value === 'anthropic')
      form.baseUrl = 'https://api.anthropic.com/v1';
    else if (value === 'openai-compatible') form.baseUrl = '';
    if (form.authMode !== 'none' || value !== 'openai-compatible')
      form.authMode = value === 'anthropic' ? 'api_key' : 'bearer';
  },
  { flush: 'sync' },
);
watch(
  () => form.authMode,
  () => {
    if (!resetting) {
      secret.value = '';
      keyOperation.value = 'keep';
    }
  },
  { flush: 'sync' },
);
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!current()) {
      secret.value = '';
      profile.value = null;
      catalog.invalidate();
      controller?.abort();
    }
  },
  { flush: 'sync' },
);
onMounted(load);
onBeforeUnmount(() => {
  disposed = true;
  sequence++;
  catalog.invalidate();
  controller?.abort();
  secret.value = '';
  profile.value = null;
});
</script>

<template>
  <section class="ai-profile" :aria-label="m('settings')">
    <form
      class="ai-settings-form"
      :class="{ 'ai-profile-editor-form': named }"
      @submit.prevent="save()"
      :aria-busy="busy || loading"
    >
      <p v-if="!named" class="hint">{{ m('settingsHint') }}</p>
      <p v-if="loading" role="status">{{ m('loading') }}</p>
      <template v-if="profile">
        <p v-if="!profile.globalEnabled" class="ai-notice">
          {{ m('disabled') }}
        </p>
        <p v-if="!profile.cryptoAvailable" class="ai-notice">
          {{ m('cryptoUnavailable') }}
        </p>
        <label v-if="named" class="profile-preference-field ai-profile-name">
          <span>{{ m('profileName') }}</span>
          <input
            v-model="name"
            ref="nameInput"
            required
            maxlength="80"
            :disabled="busy || conflict"
            autofocus
          />
        </label>
        <div v-if="named" class="profile-preference-field">
          <span>{{ m('profileType') }}</span>
          <ChoiceDropdown
            :model-value="profileType"
            @update:model-value="changeType"
            :label="m('profileType')"
            :options="[
              { value: 'generative', label: m('generative') },
              {
                value: 'embedding',
                label: m(
                  analyticsAvailable ? 'embedding' : 'embeddingUnavailable',
                ),
                disabled: !analyticsAvailable,
              },
            ]"
            :disabled="busy || conflict || Boolean(named.item)"
          />
        </div>
        <div v-else class="profile-preference-field">
          <span>{{ m('source') }}</span
          ><ChoiceDropdown
            v-model="form.source"
            :label="m('source')"
            :options="sourceOptions"
            :disabled="busy"
          />
        </div>
        <template v-if="form.source === 'personal'">
          <div class="profile-preference-field">
            <span>{{ m('provider') }}</span
            ><ChoiceDropdown
              v-model="form.provider"
              :label="m('provider')"
              :options="providers"
              :disabled="busy"
            />
          </div>
          <label
            v-if="
              form.provider === 'openai-compatible' ||
              (!named && form.provider === 'anthropic')
            "
            class="profile-preference-field"
            ><span>{{ m('endpoint') }}</span
            ><input
              v-model="form.baseUrl"
              type="url"
              :disabled="busy"
              required
              maxlength="2048"
              placeholder="https://ai.example.net/v1"
              autocomplete="off"
          /></label>
          <label
            v-else-if="form.provider === 'cloudflare-workers-ai'"
            class="profile-preference-field"
            ><span>{{ m('account') }}</span
            ><input
              v-model="form.accountId"
              :disabled="busy"
              required
              maxlength="128"
              autocomplete="off"
          /></label>
          <div class="profile-preference-field">
            <span>{{ m('authentication') }}</span
            ><ChoiceDropdown
              v-model="form.authMode"
              :label="m('authentication')"
              :options="authentication"
              :disabled="busy"
            />
          </div>
          <div
            v-if="
              canSetKey ||
              canRemoveKey ||
              (profile.keyConfigured && providerChanged) ||
              savedKeyTargetChanged
            "
            class="profile-preference-field"
          >
            <span>{{ m('key') }}</span>
            <div>
              <div v-if="canSetKey || canRemoveKey" class="ai-key-state">
                <button
                  v-if="canSetKey"
                  type="button"
                  class="text-button"
                  :disabled="busy || !profile.cryptoAvailable"
                  @click="keyOperation = 'replace'"
                >
                  {{ m(hasCurrentKey ? 'replaceKey' : 'setKey') }}</button
                ><button
                  v-if="canRemoveKey"
                  type="button"
                  class="text-button danger-text"
                  :disabled="busy || loading || conflict || (named && changed)"
                  @click="removeSavedKey"
                >
                  {{ m('removeKey') }}
                </button>
              </div>
              <p
                v-if="profile.keyConfigured && providerChanged"
                class="ai-notice ai-provider-key-warning"
                role="status"
              >
                {{
                  m(
                    keyRequired
                      ? 'providerChangedRequiredKey'
                      : 'providerChangedKey',
                  )
                }}
              </p>
              <p v-if="savedKeyTargetChanged" class="hint" role="status">
                {{
                  m(
                    form.provider === 'cloudflare-workers-ai'
                      ? 'accountChangedKey'
                      : 'endpointChangedKey',
                  )
                }}
              </p>
            </div>
          </div>
          <label
            v-if="selectedKeyOperation === 'replace'"
            class="profile-preference-field"
            ><span>{{
              m(hasCurrentKey && !needsNewKey ? 'keyInput' : 'key')
            }}</span
            ><input
              v-model="secret"
              :key="named ? form.provider : undefined"
              type="password"
              autocomplete="new-password"
              :disabled="
                busy || Boolean(named && (!profile.cryptoAvailable || conflict))
              "
              required
              maxlength="8192"
          /></label>
        </template>
        <div class="profile-preference-field">
          <span>{{ m('connection') }}</span
          ><ChoiceDropdown
            v-model="form.transportMode"
            :label="m('connection')"
            :options="modes"
            :disabled="busy"
          />
        </div>
        <p
          v-if="!named && !profile.allowedTransportModes.includes('direct')"
          class="hint"
        >
          {{ m('connectionHint') }}
        </p>
        <div v-if="named?.item && !named.creating" class="visibility-options">
          <label>
            <input
              v-model="defaultProfile"
              type="checkbox"
              role="switch"
              class="blind-switch"
              :disabled="busy || conflict"
            />{{ m('defaultProfileSwitch') }}
          </label>
        </div>
        <div v-if="named?.item">
          <AiModelField
            ref="modelField"
            v-model="form.model"
            hide-hint
            :required="modelRequired"
            :catalog="catalog.state"
            :disabled="busy || conflict"
            :allow-catalog="
              Boolean(
                modelReady &&
                !connectionChanged &&
                profile.personalReadiness?.canDiscoverModels,
              )
            "
            @discover="catalog.read($event)"
          />
          <div v-if="hasGrantedAccess" role="status">
            <p
              v-if="modelChangeRevokesAccess"
              class="ai-notice ai-disclosure ai-model-access-warning"
            >
              {{ m('modelChangeRevokesAccess') }}
            </p>
          </div>
          <p
            v-if="
              profile.personalReadiness?.reason &&
              profile.personalReadiness.reason !== 'AI_MODEL_REQUIRED'
            "
            class="hint"
          >
            {{ aiErrorMessage(profile.personalReadiness.reason, t) }}
          </p>
          <p
            v-if="
              profile.override?.provider === 'anthropic' &&
              profile.override.baseUrl !== 'https://api.anthropic.com/v1' &&
              form.provider === 'anthropic'
            "
            class="hint"
          >
            {{ m('recipient') }} · {{ profile.override.baseUrl }}
          </p>
        </div>
        <p v-if="!named && !profile.effectiveRoute" class="hint">
          {{ m('routeUnavailable') }}
        </p>
        <dl
          v-else-if="!named && routeMatchesSource"
          class="ai-route-meta ai-settings-recipient"
        >
          <dt>{{ m('recipient') }}</dt>
          <dd>
            {{ recipient }}
          </dd>
        </dl>
        <p v-if="conflict" role="status" class="ai-notice read-retry-notice">
          <span>{{ m('conflict') }}</span>
          <button
            class="button secondary data-read-button"
            type="button"
            :disabled="loading || busy || keyRemovalPending"
            @click="load"
          >
            <Icon name="refresh" :size="16" />{{ m('reloadSettings') }}
          </button>
        </p>
        <div
          class="ai-actions"
          :class="{
            'modal-actions': named,
            'profile-create-actions': named?.creating,
          }"
        >
          <button
            class="button primary ai-save-connection"
            type="submit"
            :disabled="
              busy || loading || !changed || conflict || invalidNamedProfile
            "
          >
            {{ saveLabel }}</button
          ><button
            v-if="!named?.creating"
            class="button secondary"
            type="button"
            :disabled="busy"
            @click="reset()"
          >
            {{ m('resetDraft') }}
          </button>
          <button
            v-if="named"
            type="button"
            class="button secondary"
            :disabled="busy"
            @click="emit('close')"
          >
            {{ t('app.close') }}
          </button>
        </div>
        <button
          v-if="!named && (profile.override || profile.keyConfigured)"
          class="text-button danger-text ai-delete-settings"
          type="button"
          :disabled="busy"
          @click="save(true)"
        >
          {{ m('deleteOverride') }}
        </button>
        <p v-if="!named && profile.override" class="hint">
          {{ m('deleteHint') }}
        </p>
      </template>
      <p v-if="error" role="status" class="ai-notice read-retry-notice">
        <span>{{ aiErrorMessage(error, t) }}</span>
        <button
          class="button secondary data-read-button"
          type="button"
          :disabled="loading || busy || keyRemovalPending"
          @click="load"
        >
          <Icon name="refresh" :size="16" />{{ t('app.retry') }}
        </button>
      </p>
    </form>
    <form
      v-if="!named && modelReady"
      class="ai-settings-form ai-model-form"
      :aria-label="m('modelStep')"
      @submit.prevent="save(false, true)"
    >
      <p v-if="changed" class="hint">{{ m('saveConnectionFirst') }}</p>
      <AiModelField
        v-model="form.model"
        :disabled="busy || changed || conflict"
        :catalog="catalog.state"
        @discover="catalog.read($event)"
      />
      <div class="ai-actions">
        <button
          class="button primary ai-save-model"
          type="submit"
          :disabled="
            busy ||
            loading ||
            changed ||
            conflict ||
            !modelChanged ||
            !validModelId(form.model)
          "
        >
          {{ busy ? m('working') : m('saveModel') }}
        </button>
        <button
          class="button secondary ai-refresh-models"
          type="button"
          :disabled="
            busy ||
            changed ||
            conflict ||
            catalog.state.loading ||
            !profile.personalReadiness?.canDiscoverModels
          "
          @click="catalog.read(true)"
        >
          <Icon name="refresh" :size="16" />{{ m('refreshModels') }}
        </button>
      </div>
    </form>
  </section>
</template>
<style scoped>
.ai-profile-editor-form {
  gap: var(--modal-section-gap);
}
.ai-settings-form .modal-actions {
  justify-content: flex-end;
  margin-top: 0;
}
.ai-disclosure.ai-model-access-warning {
  margin-block-start: var(--modal-section-gap);
}
.profile-create-actions .button {
  padding-inline: var(--space-3);
}
.ai-delete-settings {
  justify-self: start;
  width: fit-content;
  max-width: 100%;
  text-align: left;
}
.ai-model-form {
  border-top: 1px solid var(--line);
  padding-top: 18px;
}
</style>
