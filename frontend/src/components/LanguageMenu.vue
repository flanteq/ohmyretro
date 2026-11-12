<script setup>
import { ref, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { t, locale } from '../lib/i18n';
import Icon from './Icon.vue';
import LanguageFlag from './LanguageFlag.vue';
const root = ref(null),
  trigger = ref(null),
  open = ref(false);
const languages = [
  { code: 'ru', name: 'Русский' },
  { code: 'en', name: 'English' },
];
function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}
async function toggle() {
  if (open.value) return close();
  open.value = true;
  await nextTick();
  root.value?.querySelector('[aria-checked="true"]')?.focus();
}
function choose(code) {
  locale.value = code;
  close(true);
}
function outside(event) {
  if (!root.value?.contains(event.target)) close();
}
function keyboard(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    close(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...root.value.querySelectorAll('[role="menuitemradio"]')];
  const index = items.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
          items.length;
  event.preventDefault();
  items[next]?.focus();
}
onMounted(() => document.addEventListener('pointerdown', outside, true));
onBeforeUnmount(() =>
  document.removeEventListener('pointerdown', outside, true),
);
</script>
<template>
  <div
    ref="root"
    class="language-dropdown"
    @keydown.esc.prevent="close(true)"
    @focusout="
      (event) => {
        if (!root.contains(event.relatedTarget)) close();
      }
    "
  >
    <button
      ref="trigger"
      type="button"
      class="language-trigger"
      :aria-label="t('app.language')"
      :data-language="locale"
      :title="languages.find((language) => language.code === locale)?.name"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="toggle"
      @keydown.down.prevent="!open && toggle()"
      @keydown.up.prevent="!open && toggle()"
    >
      <LanguageFlag :code="locale" /><Icon name="down" :size="13" />
    </button>
    <div
      v-if="open"
      class="language-menu"
      role="menu"
      :aria-label="t('app.language')"
      @keydown="keyboard"
    >
      <button
        v-for="language in languages"
        :key="language.code"
        type="button"
        role="menuitemradio"
        :aria-checked="locale === language.code"
        @click="choose(language.code)"
      >
        <LanguageFlag :code="language.code" />{{ language.name
        }}<Icon v-if="locale === language.code" name="check" :size="15" />
      </button>
    </div>
  </div>
</template>
