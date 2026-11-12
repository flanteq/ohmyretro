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
      @click="
        (event) => {
          const box = dialog.getBoundingClientRect();
          if (
            event.target === dialog &&
            (event.clientX < box.left ||
              event.clientX > box.right ||
              event.clientY < box.top ||
              event.clientY > box.bottom)
          )
            emit('close');
        }
      "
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
