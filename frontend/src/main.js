import { createApp, reactive } from 'vue';
import {
  createRouter,
  createWebHistory,
  isNavigationFailure,
  NavigationFailureType,
} from 'vue-router';
import PrimeVue from 'primevue/config';
import App from './App.vue';
import Login from './pages/Login.vue';
import MyBoards from './pages/MyBoards.vue';
import MySeries from './pages/MySeries.vue';
import MyActionItems from './pages/MyActionItems.vue';
import Board from './pages/Board.vue';
import Profile from './pages/Profile.vue';
import NotFound from './pages/NotFound.vue';
import { loadSession, session, safeRedirect } from './lib/session';
import { appPath } from './lib/app-path';
import './style.css';

export const router = createRouter({
  history: createWebHistory(appPath('/')),
  routes: [
    { path: '/', component: Login },
    { path: '/myboards', component: MyBoards, meta: { auth: true } },
    {
      path: '/my-action-items',
      component: MyActionItems,
      meta: { auth: true },
    },
    {
      path: '/my-series/:seriesId?',
      name: 'my-series',
      component: MySeries,
      meta: { auth: true },
    },
    { path: '/board/:id', component: Board, meta: { auth: true } },
    { path: '/profile', component: Profile, meta: { auth: true } },
    { path: '/:pathMatch(.*)*', component: NotFound },
  ],
});
const navigationRecovery = reactive({ target: null, busy: false });
let latestNavigation;
router.beforeEach(async (to) => {
  latestNavigation = to;
  try {
    await loadSession();
  } catch {
    if (to === latestNavigation) navigationRecovery.target = to.fullPath;
    return false;
  }
  if (session.suspended) return false;
  if (to.meta.auth && !session.user)
    return { path: '/', query: { redirect: to.fullPath } };
  if (to.name === 'my-series' && session.user?.type === 'guest')
    return '/myboards';
  if (to.path === '/' && session.user) {
    return safeRedirect(to.query.redirect);
  }
});
router.afterEach((_to, _from, failure) => {
  if (
    !failure ||
    isNavigationFailure(failure, NavigationFailureType.duplicated)
  )
    navigationRecovery.target = null;
});
router.onError((_error, to) => {
  navigationRecovery.target = to.fullPath;
});
async function retryNavigation() {
  if (!navigationRecovery.target || navigationRecovery.busy) return;
  navigationRecovery.busy = true;
  try {
    await router.push(navigationRecovery.target);
  } catch {
    // The router's error handler keeps the failed target available for retry.
  } finally {
    navigationRecovery.busy = false;
  }
}
createApp(App, { navigationRecovery, retryNavigation })
  .use(PrimeVue, { unstyled: true })
  .use(router)
  .mount('#app');
