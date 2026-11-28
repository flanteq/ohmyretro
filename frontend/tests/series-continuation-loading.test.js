import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
const harness = vi.hoisted(() => ({
  state: { data: null, loading: true, error: null },
}));
// This fixture renders a browser's background refresh state. Run its mounted
// read before SSR serialization so the component establishes the matching
// board identity through its real refresh path.
vi.mock('vue', async () => {
  const vue = await vi.importActual('vue');
  return {
    ...vue,
    onMounted: (callback) =>
      vue.onServerPrefetch(async () => {
        callback();
        await vue.nextTick();
      }),
  };
});
vi.mock('../src/lib/session', () => ({
  captureSession: () => ({}),
  isSessionCurrent: () => true,
}));
vi.mock('../src/lib/retro-series', () => ({
  createSeriesResource: () => ({
    state: harness.state,
    read: vi.fn(async () => harness.state.data),
    dispose: vi.fn(),
  }),
}));
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
vi.mock('vue-router', () => ({
  RouterLink: {
    props: ['to'],
    setup:
      (props, { slots }) =>
      () =>
        h('a', { href: props.to }, slots.default?.()),
  },
}));
import SeriesContinuationAction from '../src/components/SeriesContinuationAction.vue';
const id = '11111111-1111-4111-8111-111111111111';
const render = (quietLoading = false) =>
  renderToString(
    createSSRApp(SeriesContinuationAction, { boardId: id, quietLoading }),
  );
beforeEach(() => {
  harness.state = { data: null, loading: true, error: null };
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
});
afterEach(() => {
  vi.unstubAllGlobals();
});
it('keeps the default visible loading status for other surfaces', async () => {
  const html = await render();
  expect(html).toContain('role="status"');
  expect(html).not.toContain('visually-hidden');
});
it('removes only a quiet background check without an available action from visual layout', async () => {
  const html = await render(true);
  expect(html).toContain('visually-hidden');
  expect(html).toContain('role="status"');
  expect(html).not.toContain('aria-hidden');
});
it.each([
  { canContinue: true },
  {
    canContinue: false,
    existingBoard: { id, url: `/board/${id}`, name: 'Next retro' },
  },
])(
  'retains visible loading feedback for an already known action %j',
  async (continuation) => {
    harness.state.data = { boardId: id, continuation };
    expect(await render(true)).not.toContain('visually-hidden');
  },
);
it('retains the visible retry action when the background check fails', async () => {
  harness.state.loading = false;
  harness.state.error = new Error('NETWORK_ERROR');
  const html = await render(true);
  expect(html).toContain('<button');
  expect(html).toContain('app.retry');
  expect(html).not.toContain('visually-hidden');
});
