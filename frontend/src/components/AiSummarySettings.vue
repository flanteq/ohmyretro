<script setup>
import {
  computed,
  onMounted,
  onBeforeUnmount,
  reactive,
  ref,
  watch,
} from 'vue';
import { api } from '../lib/api';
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
const changed = computed(
  () => connectionValues() !== baseline.value || keyOperation.value !== 'keep',
);
const modelReady = computed(
  () =>
    form.source === 'personal' &&
    profile.value?.override &&
    profile.value.personalReadiness?.credentialsReady,
);
const catalog = createModelCatalog({
  request: api,
  current,
  profile: () => profile.value,
  eligible: () =>
    Boolean(
      modelReady.value &&
      !changed.value &&
      !busy.value &&
      profile.value?.personalReadiness?.canDiscoverModels,
    ),
});
const modelChanged = computed(
  () => form.model !== (profile.value?.override?.model || ''),
);
const savedKeyTargetChanged = computed(
  () =>
    profile.value?.keyConfigured &&
    form.authMode !== 'none' &&
    keyOperation.value === 'keep' &&
    modelTarget(form) !== modelTarget(profile.value.override),
);
const sourceOptions = computed(() => [
  { value: 'server', label: m('server') },
  { value: 'personal', label: m('personal') },
]);
const providers = [
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'cloudflare-workers-ai', label: 'Cloudflare Workers AI' },
];
const modes = computed(() =>
  (profile.value?.allowedTransportModes || []).map((value) => ({
    value,
    label: m(value),
  })),
);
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
    source: route ? 'personal' : 'server',
    provider: route?.provider || 'openai-compatible',
    model: route?.model || '',
    baseUrl: route?.baseUrl || '',
    accountId: route?.accountId || '',
    authMode: route?.authMode || 'bearer',
    transportMode: value.transportMode,
  };
}
function reset(value = profile.value) {
  if (!value) return;
  resetting = true;
  Object.assign(form, profileForm(value));
  resetting = false;
  baseline.value = connectionValues();
  secret.value = '';
  keyOperation.value = 'keep';
  conflict.value = false;
}
async function load() {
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
  const sameTarget = modelTarget(route) === modelTarget(profile.value.override);
  if (route) {
    const savedModel = profile.value.override?.model;
    if (modelOnly) route.model = form.model;
    else if (sameTarget && savedModel) route.model = savedModel;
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
          operation: modelOnly ? 'keep' : route ? keyOperation.value : 'remove',
          ...(!modelOnly && route && keyOperation.value === 'replace'
            ? { value: secret.value }
            : {}),
        },
      };
  catalog.invalidate(modelOnly);
  busy.value = true;
  error.value = '';
  conflict.value = false;
  try {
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
    if (value === 'anthropic') form.baseUrl = 'https://api.anthropic.com/v1';
    else if (value === 'openai-compatible') form.baseUrl = '';
    if (form.authMode !== 'none' || value !== 'openai-compatible')
      form.authMode = value === 'anthropic' ? 'api_key' : 'bearer';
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
      @submit.prevent="save()"
      :aria-busy="busy || loading"
    >
      <p class="hint">{{ m('settingsHint') }}</p>
      <p v-if="loading" role="status">{{ m('loading') }}</p>
      <template v-if="profile">
        <p v-if="!profile.globalEnabled" class="ai-notice">
          {{ m('disabled') }}
        </p>
        <p v-if="!profile.cryptoAvailable" class="ai-notice">
          {{ m('cryptoUnavailable') }}
        </p>
        <div class="profile-preference-field">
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
            v-if="form.provider !== 'cloudflare-workers-ai'"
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
          <label v-else class="profile-preference-field"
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
          <div class="profile-preference-field">
            <span>{{ m('key') }}</span>
            <div>
              <div class="ai-key-state">
                <button
                  type="button"
                  class="text-button"
                  :disabled="busy || !profile.cryptoAvailable"
                  @click="keyOperation = 'replace'"
                >
                  {{
                    m(profile.keyConfigured ? 'replaceKey' : 'setKey')
                  }}</button
                ><button
                  v-if="profile.keyConfigured"
                  type="button"
                  class="text-button danger-text"
                  :disabled="busy || loading || conflict"
                  @click="removeSavedKey"
                >
                  {{ m('removeKey') }}
                </button>
              </div>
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
            v-if="keyOperation === 'replace'"
            class="profile-preference-field"
            ><span>{{ m(profile.keyConfigured ? 'keyInput' : 'key') }}</span
            ><input
              v-model="secret"
              type="password"
              autocomplete="new-password"
              :disabled="busy"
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
          v-if="!profile.allowedTransportModes.includes('direct')"
          class="hint"
        >
          {{ m('connectionHint') }}
        </p>
        <p v-if="!profile.effectiveRoute" class="hint">
          {{ m('routeUnavailable') }}
        </p>
        <dl
          v-else-if="routeMatchesSource"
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
        <div class="ai-actions">
          <button
            class="button primary ai-save-connection"
            type="submit"
            :disabled="busy || loading || !changed || conflict"
          >
            {{
              busy
                ? m('working')
                : m(
                    form.source === 'personal'
                      ? 'saveConnection'
                      : 'saveSettings',
                  )
            }}</button
          ><button
            class="button secondary"
            type="button"
            :disabled="busy"
            @click="reset()"
          >
            {{ m('resetDraft') }}
          </button>
        </div>
        <button
          v-if="profile.override || profile.keyConfigured"
          class="text-button danger-text ai-delete-settings"
          type="button"
          :disabled="busy"
          @click="save(true)"
        >
          {{ m('deleteOverride') }}
        </button>
        <p v-if="profile.override" class="hint">{{ m('deleteHint') }}</p>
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
      v-if="modelReady"
      class="ai-settings-form ai-model-form"
      :aria-label="m('modelStep')"
      @submit.prevent="save(false, true)"
    >
      <p v-if="changed" class="hint">{{ m('saveConnectionFirst') }}</p>
      <AiModelField
        v-model="form.model"
        :disabled="busy || changed || conflict"
        :catalog="catalog.state"
        @discover="catalog.read()"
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
