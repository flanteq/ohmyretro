import { beforeEach, describe, expect, it, vi } from 'vitest';
const cleanup = vi.hoisted(() => []);
vi.mock('vue', async (original) => ({
  ...(await original()),
  onBeforeUnmount: (callback) => cleanup.push(callback),
}));
import { nextTick, watch } from 'vue';
import { usePresentationPanels } from '../src/lib/usePresentationPanels';
const flush = async () => {
  for (let i = 0; i < 8; i++) await nextTick();
};
function fixture({ narrow = false, reduce = false } = {}) {
  const focus = vi.fn(),
    frames = [];
  vi.stubGlobal('window', {
    matchMedia: (query) => ({
      matches: query.includes('reduce') ? reduce : narrow,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  vi.stubGlobal('document', {
    activeElement: {},
    querySelector: () => ({ focus }),
  });
  const panel = usePresentationPanels();
  panel.body.value = {
    inert: false,
    contains: () => false,
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    getAnimations: () => [],
    animate: (keyframes) => {
      let resolve;
      const finished = new Promise((done) => {
        resolve = done;
      });
      frames.push({ keyframes, resolve });
      return { finished };
    },
  };
  return { panel, frames, focus };
}
beforeEach(() => {
  cleanup.length = 0;
});
describe('one reserved presentation slot', () => {
  it('fully leaves before entering, while reserving the slot throughout replacement', async () => {
    const { panel, frames } = fixture();
    const open = panel.setRight('cards');
    await flush();
    frames.shift().resolve();
    await open;
    const gaps = [];
    const stop = watch(
      panel.active,
      (value) => {
        if (!value) gaps.push(panel.reserved.value);
      },
      { flush: 'sync' },
    );
    const replace = panel.setRight('controls');
    await flush();
    expect(panel.active.value).toBe('cards');
    expect(panel.reserved.value).toBe(true);
    frames.shift().resolve();
    await flush();
    expect(panel.active.value).toBe('controls');
    expect(gaps).toEqual([true]);
    expect(panel.reserved.value).toBe(true);
    frames.shift().resolve();
    await replace;
    stop();
    expect(panel.body.value.inert).toBe(false);
    const close = panel.setRight(null, true);
    await flush();
    frames.shift().resolve();
    await close;
    expect(panel.active.value).toBeNull();
    expect(panel.reserved.value).toBe(false);
    await flush();
    expect(panel.active.value).toBeNull();
  });
  it('coalesces rapid requests to the last choice without opening an obsolete panel', async () => {
    const { panel, frames } = fixture();
    const first = panel.setRight('cards');
    await flush();
    frames.shift().resolve();
    await first;
    const pending = panel.setRight('controls');
    await flush();
    panel.setRight('cards');
    panel.setRight('controls');
    frames.shift().resolve();
    await flush();
    expect(panel.active.value).toBe('controls');
    frames.shift().resolve();
    await pending;
    expect(panel.body.value.inert).toBe(false);
  });
  it('has no animation delay with reduced motion and never automatically reopens cards', async () => {
    const { panel, frames, focus } = fixture({ reduce: true });
    await panel.setRight('cards');
    await panel.setRight('controls');
    await panel.setRight(null, true);
    expect(frames).toEqual([]);
    expect(panel.active.value).toBeNull();
    expect(panel.reserved.value).toBe(false);
    expect(focus).toHaveBeenCalled();
  });
  it('keeps desktop people independent and mobile people waits for the right close', async () => {
    const desktop = fixture({ reduce: true });
    await desktop.panel.setPeople(true);
    await desktop.panel.setRight('cards');
    expect(desktop.panel.people.value).toBe(true);
    const mobile = fixture({ narrow: true });
    const opening = mobile.panel.setRight('cards');
    await flush();
    mobile.frames.shift().resolve();
    await opening;
    const people = mobile.panel.setPeople(true);
    await flush();
    expect(mobile.panel.people.value).toBe(false);
    mobile.frames.shift().resolve();
    await people;
    expect(mobile.panel.active.value).toBeNull();
    expect(mobile.panel.people.value).toBe(true);
  });
});
