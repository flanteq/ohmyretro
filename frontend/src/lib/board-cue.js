import { DEV_BOARD_CUE_CLICK_THRESHOLD } from '../../../src/development/flags.ts';

export function createBoardCueCounter(
  trigger,
  threshold = DEV_BOARD_CUE_CLICK_THRESHOLD,
) {
  let clicks = 0,
    sent = false,
    disposed = false;
  return {
    click() {
      if (disposed || sent) return false;
      if (++clicks < threshold) return false;
      sent = true;
      trigger();
      return true;
    },
    dispose() {
      disposed = true;
      clicks = 0;
    },
  };
}

export function validBoardCue(value, generation, now) {
  return Boolean(
    value &&
    typeof value.eventId === 'string' &&
    /^[0-9a-f-]{36}$/i.test(value.eventId) &&
    value.lifecycleGeneration === generation &&
    Number.isSafeInteger(value.createdAt) &&
    Number.isSafeInteger(value.expiresAt) &&
    value.expiresAt === value.createdAt + 4500 &&
    value.createdAt <= now + 1000 &&
    value.expiresAt > now &&
    value.createdAt >= now - 4500 &&
    Object.keys(value).length === 4,
  );
}

// Stable geometry is keyed to the one ephemeral signal, never to a render tick.
export function cueParticles(eventId) {
  const seed = [...eventId].reduce(
    (value, char) => (value * 31 + char.charCodeAt(0)) >>> 0,
    0,
  );
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  return Array.from({ length: 300 }, (_, index) => {
    const side = index % 2;
    const angle = ((28 + random() * 56) * Math.PI) / 180;
    const speed = (100 + random() * 80) * 0.85;
    const gravity = 95 + random() * 60;
    const duration = 2.4 + random() * 0.8;
    const velocityX = Math.cos(angle) * speed;
    const velocityY = Math.sin(angle) * speed;
    const spin = (random() < 0.5 ? -1 : 1) * (360 + random() * 1080);
    const shape = Math.floor(random() * 3);
    const width = (4 + random() * 5) * 1.12;
    const style = {
      '--cue-side': side ? '100%' : '0%',
      '--cue-x': `${(side ? -1 : 1) * velocityX * duration}vmin`,
      '--cue-turn': `${spin}deg`,
      '--cue-tilt': `${random() * 180}deg`,
      '--cue-delay': `${random() * 240}ms`,
      '--cue-duration': `${duration * 1000}ms`,
      '--cue-width': `${width}px`,
      '--cue-height': `${shape === 0 ? (6 + random() * 8) * 1.12 : width}px`,
      '--cue-radius': shape === 1 ? '50%' : shape === 2 ? '0' : '1px',
      '--cue-color': [
        '#ff3b57',
        '#ff8c24',
        '#ffe23b',
        '#42e875',
        '#27d9ee',
        '#5287ff',
        '#b86bff',
        '#ff65be',
      ][Math.floor(random() * 8)],
    };
    // Sample a ballistic path once. CSS interpolates GPU transforms; no frame
    // callback, DOM measurement or per-frame allocation is needed.
    for (let step = 1; step <= 8; step++) {
      const time = (duration * step) / 8;
      style[`--cue-y${step}`] =
        `${-velocityY * time + (gravity * time * time) / 2}vmin`;
    }
    return {
      key: `${eventId}:${index}`,
      style,
    };
  });
}
