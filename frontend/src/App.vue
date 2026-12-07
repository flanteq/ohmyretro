<script setup>
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
const currentRoute = useRoute();
import { session, toasts, logout } from './lib/session';
import { t } from './lib/i18n';
import LanguageMenu from './components/LanguageMenu.vue';
import Icon from './components/Icon.vue';
import BrandMark from './components/BrandMark.vue';
import Avatar from './components/Avatar.vue';
import ConfirmationDialog from './components/ConfirmationDialog.vue';
import { dismissConfirmation } from './lib/confirmation';
import { preferences } from './lib/preferences';
defineProps({ navigationRecovery: Object, retryNavigation: Function });
watch(
  () => currentRoute.path,
  () => dismissConfirmation(),
);
function savedTheme() {
  try {
    return localStorage.getItem('retro-theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}
const theme = ref(savedTheme());
watch(
  [theme, () => preferences.palette],
  ([value, palette]) => {
    document.documentElement.dataset.theme = value;
    document.documentElement.dataset.palette = palette;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        'content',
        getComputedStyle(document.documentElement)
          .getPropertyValue('--bg')
          .trim(),
      );
    try {
      localStorage.setItem('retro-theme', value);
    } catch {
      /* Optional. */
    }
  },
  { immediate: true },
);
</script>
<template>
  <div
    class="app-shell"
    :class="{ 'board-shell': currentRoute.path.startsWith('/board/') }"
  >
    <header class="app-header" :class="{ 'has-session': session.user }">
      <RouterLink
        :to="session.user ? '/myboards' : '/'"
        class="brand"
        aria-label="OhMyRetro"
        ><span class="brand-mark"><BrandMark :size="22" /></span
        ><span
          >ohmy<span class="brand-light">retro</span
          ><span class="brand-dot">.</span></span
        ></RouterLink
      >
      <nav v-if="session.user" class="main-nav" :aria-label="t('app.boards')">
        <RouterLink to="/myboards"
          ><Icon name="boards" />{{ t('app.boards') }}</RouterLink
        >
        <RouterLink to="/my-action-items"
          ><Icon name="checklist" />{{
            t('app.actionItems.myTitle')
          }}</RouterLink
        >
      </nav>
      <div class="header-actions">
        <LanguageMenu />
        <button
          class="icon-button"
          :title="t('app.theme')"
          :aria-label="t('app.theme')"
          @click="theme = theme === 'light' ? 'dark' : 'light'"
        >
          <Icon :name="theme === 'light' ? 'moon' : 'sun'" />
        </button>
        <template v-if="session.user"
          ><RouterLink
            to="/profile"
            class="profile-link"
            :title="t('app.profile')"
            ><Avatar :user="session.user" /><span>{{
              session.user.name
            }}</span></RouterLink
          ><button
            class="icon-button"
            :title="t('app.logout')"
            :aria-label="t('app.logout')"
            @click="logout"
          >
            <Icon name="logout" /></button
        ></template>
      </div>
    </header>
    <main class="app-main">
      <div
        v-if="navigationRecovery.target && !session.suspended"
        :class="
          currentRoute.matched.length
            ? 'action-item-notice read-retry-notice'
            : 'empty-state'
        "
      >
        <span role="alert">{{ t('app.unavailable') }}</span>
        <button
          class="button secondary"
          :disabled="navigationRecovery.busy"
          @click="retryNavigation"
        >
          {{ t('app.retry') }}
        </button>
      </div>
      <RouterView v-slot="{ Component, route }"
        ><component :is="Component" v-if="!session.suspended" :key="route.path"
      /></RouterView>
    </main>
    <ConfirmationDialog />
    <div class="toast-region" role="status" aria-live="polite">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="toast"
        :class="{ 'toast-error': toast.error }"
      >
        <Icon :name="toast.error ? 'close' : 'check'" /><span>{{
          toast.message
        }}</span
        ><button
          class="icon-button"
          :aria-label="t('app.close')"
          @click="toasts.splice(toasts.indexOf(toast), 1)"
        >
          <Icon name="close" :size="14" />
        </button>
      </div>
    </div>
  </div>
</template>
