import { timerDisplay } from './timer-display';

export const timerSoundPreferenceKey = (actorId) =>
  `retro-timer-sound:${actorId}`;
export function getTimerSoundStorage(getStorage = () => window.localStorage) {
  try {
    return getStorage();
  } catch {
    return null;
  }
}
export function readTimerSoundPreference(storage, actorId) {
  try {
    return storage.getItem(timerSoundPreferenceKey(actorId)) !== 'off';
  } catch {
    return true;
  }
}
export function writeTimerSoundPreference(storage, actorId, enabled) {
  try {
    storage.setItem(timerSoundPreferenceKey(actorId), enabled ? 'on' : 'off');
  } catch {
    // Storage restrictions must not prevent a local mute.
  }
}

// Only future second boundaries are eligible. The short audio-clock lookahead
// keeps timing steady without queuing a countdown that could replay on wake.
export function createTimerSound({
  getNow,
  createContext,
  onState = () => {},
}) {
  let context,
    wake,
    disposed = false,
    identity,
    deadline,
    audioState;
  let input = { enabled: true, connected: false, visible: true };
  let played = new Set();
  const nodes = new Set();
  const state = () =>
    !createContext
      ? 'unavailable'
      : context?.state === 'running'
        ? 'ready'
        : 'locked';
  function cancel() {
    clearTimeout(wake);
    wake = undefined;
    for (const node of nodes) {
      try {
        node.oscillator.stop();
      } catch {
        // An ended oscillator is already silent.
      }
      node.oscillator.disconnect();
      node.gain.disconnect();
    }
    nodes.clear();
  }
  function eligible() {
    return (
      !disposed &&
      input.enabled &&
      input.connected &&
      input.visible &&
      context?.state === 'running' &&
      timerDisplay(input.timer, getNow()).state === 'running'
    );
  }
  function schedule() {
    if (!eligible()) return;
    const now = getNow();
    let second = 10;
    while (
      second > 0 &&
      (played.has(second) || deadline - second * 1000 <= now + 5)
    )
      second--;
    if (!second) return;
    const target = deadline - second * 1000;
    const delay = target - now;
    if (delay > 100) {
      wake = setTimeout(schedule, delay - 100);
      return;
    }
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime + delay / 1000;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, start);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.045, start + 0.008);
    gain.gain.linearRampToValueAtTime(0, start + 0.07);
    oscillator.connect(gain);
    gain.connect(context.destination);
    const node = { oscillator, gain };
    nodes.add(node);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
      nodes.delete(node);
    };
    oscillator.start(start);
    oscillator.stop(start + 0.075);
    played.add(second);
    wake = setTimeout(schedule, delay + 80);
  }
  function contextChanged() {
    if (audioState === context?.state) return;
    audioState = context?.state;
    cancel();
    if (disposed) return;
    onState(state());
    schedule();
  }
  return {
    state,
    update(next) {
      if (disposed) return;
      const nextIdentity = `${next.phase}:${next.timer?.started_at}:${next.timer?.duration_minutes}`;
      const changed = nextIdentity !== identity;
      const wasEligible = eligible();
      const previousRunning = input.timer?.is_running;
      input = { ...next, timer: next.timer && { ...next.timer } };
      if (changed) {
        identity = nextIdentity;
        deadline =
          Date.parse(next.timer?.started_at) +
          next.timer?.duration_minutes * 60_000;
        played = new Set();
      }
      if (
        changed ||
        wasEligible !== eligible() ||
        previousRunning !== input.timer?.is_running
      ) {
        cancel();
        schedule();
      }
    },
    async unlock(event) {
      if (disposed || !event?.isTrusted || !input.enabled || !createContext)
        return;
      try {
        if (!context) {
          context = createContext();
          context.addEventListener('statechange', contextChanged);
        }
        if (context.state !== 'running') await context.resume();
        contextChanged();
      } catch {
        if (!disposed) onState('locked');
      }
    },
    dispose() {
      disposed = true;
      cancel();
      context?.removeEventListener('statechange', contextChanged);
      context?.close().catch(() => {});
    },
  };
}
