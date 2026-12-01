import { shallowRef } from 'vue';

export const confirmation = shallowRef(null);
let resolveConfirmation;
let confirmationSequence = 0;

export function dismissConfirmation(accepted = false) {
  const resolve = resolveConfirmation;
  resolveConfirmation = null;
  confirmation.value = null;
  resolve?.(accepted);
}

export function confirmAction(title, options = {}) {
  const returnFocus = globalThis.document?.activeElement;
  dismissConfirmation();
  confirmation.value = {
    title,
    ...options,
    instanceKey: ++confirmationSequence,
    returnFocus,
  };
  return new Promise((resolve) => {
    resolveConfirmation = resolve;
  });
}
