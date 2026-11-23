import { ref, nextTick, onBeforeUnmount } from 'vue';

// The slot reserves its width until an explicit close. Only its content leaves.
export function usePresentationPanels() {
  const active = ref(null),
    reserved = ref(false),
    people = ref(false),
    body = ref(null);
  const media = window.matchMedia('(max-width: 1100px)');
  const narrow = ref(media.matches);
  let desired = null,
    running = null,
    generation = 0,
    disposed = false;
  const trigger = (name) =>
    document.querySelector(`[data-presentation-panel="${name}"]`);
  function focusTrigger(name) {
    trigger(name)?.focus({ preventScroll: true });
  }
  async function animate(enter) {
    const element = body.value;
    if (
      !element ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const animation = element.animate(
      [
        {
          opacity: enter ? 0 : 1,
          transform: `translateX(${enter ? 12 : 0}px)`,
        },
        {
          opacity: enter ? 1 : 0,
          transform: `translateX(${enter ? 0 : 12}px)`,
        },
      ],
      { duration: 170, easing: 'cubic-bezier(.2,.75,.25,1)' },
    );
    try {
      await animation.finished;
    } catch {
      /* A detached view cancels the animation. */
    }
  }
  function setRight(name, restoreFocus = false) {
    generation++;
    desired = name;
    if (name) {
      reserved.value = true;
      if (narrow.value) people.value = false;
    }
    if (restoreFocus) focusTrigger(active.value || name);
    if (running) return running;
    running = Promise.resolve()
      .then(async () => {
        try {
          while (!disposed && active.value !== desired) {
            if (active.value) {
              if (body.value?.contains(document.activeElement))
                focusTrigger(desired || active.value);
              if (body.value) {
                body.value.inert = true;
                body.value.setAttribute('aria-hidden', 'true');
              }
              await animate(false);
              active.value = null;
              await nextTick();
            }
            if (disposed) break;
            if (desired) {
              active.value = desired;
              await nextTick();
              await animate(true);
            }
          }
          if (!desired) reserved.value = false;
        } finally {
          if (body.value) {
            body.value.inert = false;
            body.value.removeAttribute('aria-hidden');
          }
        }
      })
      .finally(() => {
        running = null;
      });
    return running;
  }
  async function setPeople(open, restoreFocus = false) {
    const intent = ++generation;
    if (restoreFocus) focusTrigger('people');
    if (open && narrow.value) {
      people.value = false;
      const pending = setRight(null);
      const afterClose = generation;
      await pending;
      if (disposed || afterClose !== generation) return;
    } else if (intent !== generation) return;
    people.value = open;
  }
  function reset(leader = false) {
    people.value = !narrow.value;
    return setRight(leader && !narrow.value ? 'cards' : null);
  }
  function close() {
    people.value = false;
    return setRight(null);
  }
  function stop() {
    generation++;
    desired = null;
    active.value = null;
    reserved.value = false;
    people.value = false;
    for (const animation of body.value?.getAnimations() || [])
      animation.cancel();
    if (body.value) {
      body.value.inert = false;
      body.value.removeAttribute('aria-hidden');
    }
  }
  function toggle(name) {
    return setRight(desired === name ? null : name);
  }
  function escape(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (desired || active.value) {
      event.preventDefault();
      setRight(null, true);
    } else if (people.value) {
      event.preventDefault();
      setPeople(false, true);
    }
  }
  const resize = () => {
    narrow.value = media.matches;
    if (narrow.value) close();
  };
  media.addEventListener('change', resize);
  onBeforeUnmount(() => {
    disposed = true;
    desired = null;
    media.removeEventListener('change', resize);
    for (const animation of body.value?.getAnimations() || [])
      animation.cancel();
  });
  return {
    active,
    reserved,
    people,
    narrow,
    body,
    setRight,
    setPeople,
    reset,
    close,
    stop,
    toggle,
    escape,
  };
}
