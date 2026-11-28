import { INPUT_LIMITS } from './input-validation';

const key = (actorId, boardId, cardId) =>
  `retro-card-edit:${actorId}:${boardId}:${cardId}`;
// Only text survives an interrupted lifecycle; never an editId, socket or TTL.
export function cardEditDraft(actorId, boardId, cardId, storage) {
  if (storage === undefined) {
    try {
      storage = globalThis.localStorage;
    } catch {
      /* Optional draft storage. */
    }
  }
  const name = key(actorId, boardId, cardId);
  return {
    read() {
      try {
        const value = storage?.getItem(name);
        return typeof value === 'string' &&
          value.length <= INPUT_LIMITS.cardText * 2
          ? value
          : null;
      } catch {
        return null;
      }
    },
    write(text) {
      try {
        if (
          typeof text === 'string' &&
          text.length <= INPUT_LIMITS.cardText * 2
        )
          storage?.setItem(name, text);
      } catch {
        /* Optional draft storage. */
      }
    },
    clear() {
      try {
        storage?.removeItem(name);
      } catch {
        /* Optional draft storage. */
      }
    },
  };
}
