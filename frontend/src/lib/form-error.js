import { nextTick, reactive, ref, useId } from 'vue';

export function useFormError() {
  const form = ref(null);
  const state = reactive({ id: useId(), field: '', message: '' });
  function clear() {
    state.message = '';
    state.field = '';
  }
  function attributes(field) {
    const invalid = state.field === field && Boolean(state.message);
    return {
      'data-form-field': field,
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? state.id : undefined,
    };
  }
  function fieldControl(field) {
    return Array.from(
      form.value?.querySelectorAll('[data-form-field]') || [],
    ).find((element) => element.dataset.formField === field);
  }
  function edited(event) {
    if (state.message && fieldControl(state.field)?.contains(event.target))
      clear();
  }
  async function show(message, field = '') {
    if (!message || !form.value?.isConnected) return;
    const control = field && fieldControl(field);
    state.field = control ? field : '';
    state.message = message;
    await nextTick();
    const root = form.value;
    if (!root?.isConnected || state.message !== message) return;
    const activeDialog = document.activeElement?.closest('dialog[open]');
    if (activeDialog && activeDialog !== root.closest('dialog')) return;
    const target =
      control && !control.matches(':disabled')
        ? control
        : root.querySelector('[data-form-error]');
    target?.focus();
  }
  return { form, state, clear, attributes, edited, show };
}
