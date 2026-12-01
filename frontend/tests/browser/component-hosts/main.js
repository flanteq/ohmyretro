import { createApp, h } from 'vue';
import { createRouter, createWebHistory, RouterView } from 'vue-router';
import Host from './Host.vue';
const router = createRouter({
  history: createWebHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: Host }],
});
createApp({ render: () => h(RouterView) })
  .use(router)
  .mount('#app');
