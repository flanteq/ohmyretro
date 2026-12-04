<script setup>
defineProps({
  error: { type: Object, required: true },
  field: { type: String, default: '' },
});
</script>
<template>
  <p
    v-if="error.message && error.field === field"
    :id="error.id"
    data-form-error
    class="form-field-error"
    role="alert"
    tabindex="-1"
  >
    {{ error.message }}
  </p>
</template>
