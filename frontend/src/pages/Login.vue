<script setup>
import { ref, onBeforeUnmount, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { version } from '../../../package.json';
import { api } from '../lib/api';
import { appPath } from '../lib/app-path';
import {
  session,
  loadSession,
  report,
  safeRedirect,
  captureSession,
  isSessionCurrent,
} from '../lib/session';
import { t } from '../lib/i18n';
import {
  INPUT_LIMITS,
  validateText,
  validateLdapPassword,
} from '../lib/input-validation';
import Icon from '../components/Icon.vue';
const route = useRoute(),
  router = useRouter();
const name = ref(''),
  password = ref(''),
  mode = ref('guest'),
  busy = ref(false);
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
onMounted(() => {
  if (route.query.authError === 'AUTH_OAUTH_FAILED') {
    report(new Error('AUTH_OAUTH_FAILED'));
    const query = { ...route.query };
    delete query.authError;
    router.replace({ path: '/', query });
  }
});
async function login() {
  if (busy.value) return;
  const invalid =
    validateText(name.value, {
      field: 'username',
      max:
        mode.value === 'guest'
          ? INPUT_LIMITS.guestName
          : INPUT_LIMITS.ldapUsername,
      name: true,
      emptyCode: 'USERNAME_EMPTY',
      longCode: 'USERNAME_EMPTY',
    }) ||
    (mode.value === 'ldap' && validateLdapPassword(password.value));
  if (invalid) {
    report(invalid);
    return;
  }
  busy.value = true;
  const captured = captureSession();
  try {
    await api(`/api/auth/${mode.value}`, {
      method: 'POST',
      body:
        mode.value === 'guest'
          ? { username: name.value.trim() }
          : { username: name.value.trim(), password: password.value },
    });
    if (disposed || !isSessionCurrent(captured)) return;
    await loadSession(true, true);
    if (disposed || session.suspended) return;
    await router.replace(safeRedirect(route.query.redirect));
  } catch (error) {
    if (!disposed) report(error);
  } finally {
    busy.value = false;
  }
}
function oauth(provider) {
  return appPath(
    `/api/auth/${provider}?redirect=${encodeURIComponent(safeRedirect(route.query.redirect))}`,
  );
}
</script>
<template>
  <div class="login-page">
    <section class="login-story">
      <span class="eyebrow">{{ t('app.identity.reflectSpace') }}</span>
      <h1>{{ t('app.welcome') }}</h1>
      <p>{{ t('app.welcomeHint') }}</p>
      <div class="illustration" aria-hidden="true">
        <div class="note note-blue">
          <span>01</span><Icon name="sparkles" :size="36" /><i></i><i></i>
        </div>
        <div class="note note-peach">
          <span>02</span><Icon name="comments" :size="36" /><i></i><i></i>
        </div>
        <div class="note note-purple">
          <span>03</span><Icon name="next" :size="36" /><i></i><i></i>
        </div>
      </div>
      <span class="story-foot">{{ t('app.identity.reflectTogether') }}</span>
    </section>
    <section class="login-panel panel">
      <span class="eyebrow">{{ t('app.identity.hello') }}</span>
      <h2>{{ t('app.enter') }}</h2>
      <div v-if="session.config?.providers.ldap" class="segmented">
        <button
          :class="{ active: mode === 'guest' }"
          :aria-pressed="mode === 'guest'"
          @click="mode = 'guest'"
        >
          {{ t('ui.tabs.loginGuest') }}</button
        ><button
          :class="{ active: mode === 'ldap' }"
          :aria-pressed="mode === 'ldap'"
          @click="mode = 'ldap'"
        >
          {{ t('app.authProvider.ldap') }}
        </button>
      </div>
      <form class="form-stack" @submit.prevent="login">
        <label
          >{{ mode === 'guest' ? t('app.name') : t('ui.placeholders.username')
          }}<input
            v-model="name"
            :autocomplete="mode === 'guest' ? 'nickname' : 'username'"
            :placeholder="t('ui.placeholders.name')"
            :maxlength="
              mode === 'guest'
                ? INPUT_LIMITS.guestName
                : INPUT_LIMITS.ldapUsername
            "
            required /></label
        ><label v-if="mode === 'ldap'"
          >{{ t('app.password')
          }}<input
            v-model="password"
            type="password"
            autocomplete="current-password"
            required /></label
        ><button class="button primary full-width" :disabled="busy">
          {{
            busy
              ? t('app.loading')
              : mode === 'guest'
                ? t('ui.buttons.loginGuest')
                : t('ui.buttons.loginLdap')
          }}<Icon name="next" />
        </button>
      </form>
      <p v-if="mode === 'guest'" class="hint">{{ t('app.guestHint') }}</p>
      <template
        v-if="
          session.config?.providers.google || session.config?.providers.github
        "
        ><div class="divider">{{ t('app.or') }}</div>
        <div class="oauth-options">
          <a
            v-if="session.config.providers.google"
            class="button secondary"
            :href="oauth('google')"
            >{{ t('app.authProvider.google') }}</a
          ><a
            v-if="session.config.providers.github"
            class="button secondary"
            :href="oauth('github')"
            >{{ t('app.authProvider.github') }}</a
          >
        </div></template
      >
      <footer class="login-project hint">
        <a href="https://github.com/flanteq/ohmyretro" rel="noreferrer">{{
          t('app.projectGitHub')
        }}</a>
        <span>{{ t('app.version') }} {{ version }}</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.login-project {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-1) var(--space-3);
}
.login-project a {
  text-decoration: underline;
  text-underline-offset: 0.2em;
}
</style>
