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
  dismissConfirmation();
  confirmation.value = {
    title,
    ...options,
    instanceKey: ++confirmationSequence,
  };
  return new Promise((resolve) => {
    resolveConfirmation = resolve;
  });
}
