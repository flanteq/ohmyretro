<script setup>
import { ref, onMounted, onBeforeUnmount, useId } from 'vue';
import { t } from '../lib/i18n';
import Icon from './Icon.vue';
defineProps({ title: String });
defineOptions({ inheritAttrs: false });
const emit = defineEmits(['close']);
const dialog = ref(null);
const titleId = useId();
let previousFocus;
function backdropClick(event) {
  const element = event.currentTarget;
  // An inner control may have unmounted the dialog before its click bubbles.
  if (!element || event.target !== element) return;
  const box = element.getBoundingClientRect();
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
    emit('close');
}
onMounted(() => {
  previousFocus = document.activeElement;
  dialog.value.showModal();
});
onBeforeUnmount(() => {
  dialog.value?.close();
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
});
</script>
<template>
  <Teleport to="body"
    ><dialog
      ref="dialog"
      v-bind="$attrs"
      class="modal"
      :aria-labelledby="titleId"
      @cancel.prevent="emit('close')"
      @click="backdropClick"
    >
      <div class="modal-header">
        <h2 :id="titleId">{{ title }}</h2>
        <button
          class="icon-button"
          :aria-label="t('app.close')"
          @click="emit('close')"
        >
          <Icon name="close" />
        </button>
      </div>
      <slot /></dialog
  ></Teleport>
</template>
