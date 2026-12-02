import { createApp, h } from 'vue';
import { createRouter, createWebHistory, RouterView } from 'vue-router';
import PrimeVue from 'primevue/config';
import Host from './Host.vue';
const router = createRouter({
  history: createWebHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: Host }],
});
createApp({ render: () => h(RouterView) })
  .use(PrimeVue, { unstyled: true })
  .use(router)
  .mount('#app');
