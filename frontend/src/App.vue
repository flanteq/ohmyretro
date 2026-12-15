<script setup>
import { computed, provide, ref, watch } from 'vue';
import { mySeriesKey, useMySeries } from './lib/my-series';
import { sharingKey, useSharingInbox } from './lib/ai-profile-sharing';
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
import { paletteForStyle, preferences } from './lib/preferences';
const inbox = useSharingInbox();
provide(sharingKey, inbox);
const mySeries = useMySeries(currentRoute);
provide(mySeriesKey, mySeries);
const incomingCount = computed(
  () => inbox.data.value?.pendingIncomingCount || 0,
);
const profileLabel = computed(() =>
  incomingCount.value
    ? t('app.aiSummary.incomingCount').replace('{count}', incomingCount.value)
    : t('app.profile'),
);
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
  [theme, () => preferences.palette, () => preferences.visualStyle],
  ([value, palette, visualStyle]) => {
    document.documentElement.dataset.theme = value;
    document.documentElement.dataset.visualStyle = visualStyle;
    const activePalette = paletteForStyle(visualStyle, palette);
    if (activePalette === null) delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = activePalette;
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
      <nav
        v-if="session.user"
        class="main-nav"
        :aria-label="t('app.mainNavigation')"
      >
        <RouterLink to="/myboards"
          ><Icon name="boards" />{{ t('app.boards') }}</RouterLink
        >
        <RouterLink to="/my-action-items"
          ><Icon name="checklist" />{{
            t('app.actionItems.myTitle')
          }}</RouterLink
        >
        <RouterLink
          v-if="mySeries.state.rows?.length"
          to="/my-series"
          :class="{ 'router-link-active': currentRoute.name === 'my-series' }"
          :aria-current="currentRoute.name === 'my-series' ? 'page' : undefined"
          ><Icon name="group" />{{ t('app.series.myTitle') }}</RouterLink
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
            :title="profileLabel"
            :aria-label="profileLabel"
            ><Avatar :user="session.user" /><b
              v-if="incomingCount"
              class="incoming-count"
              aria-hidden="true"
              >{{ incomingCount > 99 ? '99+' : incomingCount }}</b
            ><span>{{ session.user.name }}</span></RouterLink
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
        ><component
          :is="Component"
          v-if="!session.suspended"
          :key="route.name === 'my-series' ? route.name : route.path"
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

<style scoped>
.profile-link {
  position: relative;
}
.incoming-count {
  position: absolute;
  inset-inline-start: 18px;
  top: -5px;
  padding-inline: 4px;
  min-width: 16px;
  border-radius: var(--radius-round);
  color: var(--surface);
  background: var(--primary);
  font-size: 11px;
  line-height: 16px;
  text-align: center;
}
@media (min-width: 761px) and (max-width: 880px) {
  .app-header:has(.main-nav > a:nth-child(3)) {
    padding-inline: var(--space-3);
    gap: var(--space-3);
  }
  .main-nav:has(> a:nth-child(3)) {
    gap: var(--space-3);
  }
  .main-nav:has(> a:nth-child(3)) > a {
    gap: var(--space-1);
  }
}
@media (max-width: 400px) {
  .main-nav:has(> a:nth-child(3)) {
    gap: var(--space-3);
  }
  .main-nav:has(> a:nth-child(3)) > a {
    gap: var(--space-1);
  }
}
@media (max-width: 359px) {
  .main-nav:has(> a:nth-child(3)) :deep(svg) {
    display: none;
  }
}
</style>
