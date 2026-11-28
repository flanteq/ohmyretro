import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import PrimeVue from 'primevue/config';
import App from './App.vue';
import Login from './pages/Login.vue';
import MyBoards from './pages/MyBoards.vue';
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
    { path: '/board/:id', component: Board, meta: { auth: true } },
    { path: '/profile', component: Profile, meta: { auth: true } },
    { path: '/:pathMatch(.*)*', component: NotFound },
  ],
});
router.beforeEach(async (to) => {
  await loadSession();
  if (session.suspended) return false;
  if (to.meta.auth && !session.user)
    return { path: '/', query: { redirect: to.fullPath } };
  if (to.path === '/' && session.user) {
    return safeRedirect(to.query.redirect);
  }
});
router.onError(() => {
  const root = document.getElementById('app');
  if (!root.childElementCount) {
    const button = document.createElement('button');
    button.textContent = 'Connection failed · Retry';
    button.onclick = () => location.reload();
    root.append(button);
  }
});
createApp(App).use(PrimeVue, { unstyled: true }).use(router).mount('#app');
