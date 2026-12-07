import { computed, ref, watch } from 'vue';
import { captureSession, isSessionCurrent, session } from './session';

export function readBoardText(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    // Distinguish an unavailable store from a key another tab removed.
    return undefined;
  }
}

export function writeBoardText(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

const drafts = new Map();
watch(
  [
    () => session.user?.id,
    () => session.sessionId,
    () => session.generation,
    () => session.suspended,
  ],
  () => drafts.clear(),
  { flush: 'sync' },
);

export function boardComposerDraft(boardId, key) {
  const captured = captureSession();
  const memoryKey = `${boardId}:${key}`;
  const cached = drafts.get(memoryKey);
  const stored = cached?.pending ? undefined : readBoardText(key);
  if (stored) drafts.set(memoryKey, { text: stored, pending: false });
  else if (stored !== undefined) drafts.delete(memoryKey);
  const text = ref(stored === undefined ? cached?.text || '' : stored || '');

  return computed({
    get: () => text.value,
    set(value) {
      if (!isSessionCurrent(captured)) return;
      text.value = value;
      const saved = writeBoardText(key, value);
      if (value || !saved)
        drafts.set(memoryKey, { text: value, pending: !saved });
      else drafts.delete(memoryKey);
    },
  });
}
