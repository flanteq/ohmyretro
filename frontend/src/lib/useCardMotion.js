import { nextTick, onMounted, onBeforeUnmount, watch } from 'vue';

const timing = { duration: 280, easing: 'cubic-bezier(.2, .75, .25, 1)' };
const selector = '.column-cards > [data-card-id]';

function intersects(rect, bounds) {
  return (
    rect.right > bounds.left &&
    rect.left < bounds.right &&
    rect.bottom > bounds.top &&
    rect.top < bounds.bottom
  );
}

function visibleBounds(element, viewport) {
  const list = element.parentElement.getBoundingClientRect();
  return {
    left: Math.max(list.left, viewport.left, 0),
    right: Math.min(list.right, viewport.right, window.innerWidth),
    top: Math.max(list.top, viewport.top, 0),
    bottom: Math.min(list.bottom, viewport.bottom, window.innerHeight),
  };
}

// FLIP for retained nodes; a floating copy bridges Vue's separate column lists.
// Capture only when the rendered order changes, never for presence/busy updates.
export function useCardMotion(
  root,
  layout,
  dragging,
  visibilityEpoch = () => 0,
) {
  const running = new Map();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let generation = 0;
  let visibilityChanging = false;

  function stop() {
    generation++;
    for (const entry of running.values()) entry.cancel();
    running.clear();
  }
  // A visual clone may contain text/comments from a previous public view.
  watch(
    visibilityEpoch,
    () => {
      visibilityChanging = true;
      stop();
      nextTick(() => {
        visibilityChanging = false;
      });
    },
    { flush: 'sync' },
  );

  function track(id, visual, animation, cleanup) {
    const entry = {
      visual,
      cancel: () => {
        animation.cancel();
        finish();
      },
    };
    function finish() {
      if (running.get(id) !== entry) return;
      running.delete(id);
      cleanup();
    }
    running.set(id, entry);
    animation.onfinish = finish;
    animation.oncancel = finish;
  }

  function capture(destinations) {
    const result = new Map();
    if (!root.value) return result;
    const viewport = root.value.getBoundingClientRect();
    for (const element of root.value.querySelectorAll(selector)) {
      const id = element.dataset.cardId;
      const active = running.get(id);
      const rect = (active?.visual || element).getBoundingClientRect();
      const bounds = visibleBounds(element, viewport);
      if (!intersects(rect, bounds) && !active) continue;
      const column = element.closest('[data-column-id]').dataset.columnId;
      const floating = active && active.visual !== element;
      const clone =
        destinations.get(id) !== column || floating
          ? element.cloneNode(true)
          : null;
      const colors = clone
        ? Object.fromEntries(
            ['--card-bg', '--card-border', '--column-accent'].map((name) => [
              name,
              getComputedStyle(element).getPropertyValue(name),
            ]),
          )
        : null;
      result.set(id, { element, rect, clone, bounds, colors });
    }
    return result;
  }

  function fly(id, before, element, after, viewport) {
    const clone = before.clone;
    // Clones must inherit the source column's theme, but never duplicate controls.
    for (const [name, value] of Object.entries(before.colors))
      clone.style.setProperty(name, value);
    clone.classList.remove(
      'card-motion-hidden',
      'card-moving',
      'card-grabbed',
      'is-drop-card',
    );
    for (const node of [
      clone,
      ...clone.querySelectorAll('[id], [data-card-id]'),
    ]) {
      node.removeAttribute('id');
      node.removeAttribute('data-card-id');
    }
    clone.classList.add('card-motion-ghost');
    clone.inert = true;
    clone.setAttribute('aria-hidden', 'true');
    const layer = document.createElement('div');
    layer.className = 'card-motion-layer';
    const left = Math.max(viewport.left, 0),
      top = Math.max(viewport.top, before.bounds.top, 0);
    const right = Math.min(viewport.right, window.innerWidth),
      bottom = Math.min(
        viewport.bottom,
        before.bounds.bottom,
        window.innerHeight,
      );
    Object.assign(layer.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.max(0, right - left)}px`,
      height: `${Math.max(0, bottom - top)}px`,
    });
    Object.assign(clone.style, {
      position: 'absolute',
      margin: '0',
      left: `${before.rect.left - left}px`,
      top: `${before.rect.top - top}px`,
      width: `${before.rect.width}px`,
      transformOrigin: 'top left',
    });
    layer.append(clone);
    document.body.append(layer);
    element.classList.add('card-motion-hidden');
    const animation = clone.animate(
      [
        { transform: 'translate(0, 0) scale(1, 1)' },
        {
          transform: `translate(${after.left - before.rect.left}px, ${after.top - before.rect.top}px) scale(${after.width / before.rect.width}, ${after.height / before.rect.height})`,
        },
      ],
      timing,
    );
    track(id, clone, animation, () => {
      layer.remove();
      element.classList.remove('card-motion-hidden');
    });
  }

  watch(
    () => JSON.stringify(layout()),
    async () => {
      if (reducedMotion.matches || dragging() || visibilityChanging) {
        stop();
        return;
      }
      const destinations = new Map(
        layout().flatMap(([column, ids]) => ids.map((id) => [id, column])),
      );
      const before = capture(destinations);
      stop();
      if (!before.size) return;
      const ticket = generation;
      await nextTick();
      if (
        ticket !== generation ||
        !root.value ||
        dragging() ||
        reducedMotion.matches
      )
        return;
      const viewport = root.value.getBoundingClientRect();
      // Read all final positions before starting animations (no layout read/write loop).
      const after = [...root.value.querySelectorAll(selector)].map(
        (element) => ({
          element,
          rect: element.getBoundingClientRect(),
          bounds: visibleBounds(element, viewport),
        }),
      );
      for (const { element, rect, bounds } of after) {
        const id = element.dataset.cardId,
          previous = before.get(id);
        if (!previous || !intersects(rect, bounds)) continue;
        const dx = previous.rect.left - rect.left,
          dy = previous.rect.top - rect.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        if (previous.clone) {
          fly(id, previous, element, rect, viewport);
        } else {
          element.classList.add('card-moving');
          const animation = element.animate(
            [
              { transform: `translate(${dx}px, ${dy}px)` },
              { transform: 'translate(0, 0)' },
            ],
            timing,
          );
          track(id, element, animation, () =>
            element.classList.remove('card-moving'),
          );
        }
      }
    },
    { flush: 'pre' },
  );
  watch(
    dragging,
    (active) => {
      if (active) stop();
    },
    { flush: 'sync' },
  );
  // Sidebar transitions can resize the columns without a window resize.
  watch(
    root,
    (element, _, onCleanup) => {
      if (!element) return;
      const observer = new ResizeObserver(stop);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    },
    { flush: 'post' },
  );

  onMounted(() => {
    document.addEventListener('dragstart', stop, true);
    document.addEventListener('scroll', stop, true);
    window.addEventListener('resize', stop);
    reducedMotion.addEventListener('change', stop);
  });
  onBeforeUnmount(() => {
    stop();
    document.removeEventListener('dragstart', stop, true);
    document.removeEventListener('scroll', stop, true);
    window.removeEventListener('resize', stop);
    reducedMotion.removeEventListener('change', stop);
  });
  return { stop };
}
