<script setup>
import { onMounted, onBeforeUnmount, ref, computed, watch } from 'vue';
import { Editor } from '@tiptap/core';
import { t } from '../lib/i18n';
import {
  summaryToEditorDocument,
  editorToSummaryDocument,
} from '../lib/summary-editor-adapter';
import {
  summaryEditorExtensions,
  summarySelectionInList,
  summaryActiveList,
} from '../lib/summary-editor-extensions';
const props = defineProps({ document: Object, disabled: Boolean });
const emit = defineEmits(['change', 'invalid']);
const host = ref(null),
  tick = ref(0);
let editor;
const m = (key) => t(`app.aiSummary.${key}`);
const tools = computed(() => {
  void tick.value;
  const activeList = editor && summaryActiveList(editor.state);
  const inList = editor && summarySelectionInList(editor.state);
  return [
    {
      name: 'paragraph',
      label: m('paragraph'),
      text: '¶',
      active: editor?.isActive('paragraph') && !inList,
      run: () => editor.chain().focus().setSummaryParagraph().run(),
    },
    ...[1, 2, 3].map((level) => ({
      name: `heading${level}`,
      label: `${m('heading')} ${level}`,
      text: `H${level}`,
      unavailable: inList,
      active: editor?.isActive('heading', { level }),
      run: () => editor.chain().focus().toggleHeading({ level }).run(),
    })),
    {
      name: 'bold',
      label: m('bold'),
      text: 'B',
      active: editor?.isActive('bold'),
      run: () => editor.chain().focus().toggleBold().run(),
    },
    {
      name: 'bulletList',
      label: m('bulletList'),
      text: '• ≡',
      active: activeList === 'bulletList',
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      name: 'orderedList',
      label: m('orderedList'),
      text: '1. ≡',
      active: activeList === 'orderedList',
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      name: 'undo',
      label: m('undo'),
      text: '↶',
      unavailable: !editor?.can().undo(),
      run: () => editor.chain().focus().undo().run(),
    },
    {
      name: 'redo',
      label: m('redo'),
      text: '↷',
      unavailable: !editor?.can().redo(),
      run: () => editor.chain().focus().redo().run(),
    },
  ];
});
function toolbarKey(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = [
    ...event.currentTarget.querySelectorAll('button:not(:disabled)'),
  ];
  let index = buttons.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  index =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) %
          buttons.length;
  buttons[index]?.focus();
}
onMounted(() => {
  editor = new Editor({
    element: host.value,
    extensions: summaryEditorExtensions(() => emit('invalid')),
    content: summaryToEditorDocument(props.document),
    editable: !props.disabled,
    enableInputRules: false,
    enablePasteRules: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': m('editorText'),
        spellcheck: 'true',
      },
    },
    onTransaction: () => tick.value++,
    onUpdate: ({ editor: current }) =>
      emit('change', editorToSummaryDocument(current.getJSON())),
  });
  tick.value++;
});
watch(
  () => props.disabled,
  (value) => editor?.setEditable(!value, false),
);
onBeforeUnmount(() => editor?.destroy());
defineExpose({
  focus: () => editor?.commands.focus(),
  document: () => editorToSummaryDocument(editor.getJSON()),
});
</script>

<template>
  <div class="summary-editor">
    <div
      class="summary-editor-toolbar"
      role="toolbar"
      :aria-label="m('formatting')"
      @keydown="toolbarKey"
    >
      <button
        v-for="tool in tools"
        :key="tool.name"
        type="button"
        class="summary-editor-tool"
        :class="{ 'is-bold': tool.name === 'bold' }"
        :aria-label="tool.label"
        :title="tool.label"
        :aria-pressed="
          ['undo', 'redo'].includes(tool.name)
            ? undefined
            : Boolean(tool.active)
        "
        :disabled="disabled || tool.unavailable"
        @mousedown.prevent
        @click="tool.run"
      >
        {{ tool.text }}
      </button>
    </div>
    <div ref="host" class="summary-editor-host" />
  </div>
</template>

<style scoped>
.summary-editor {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-control);
  overflow: hidden;
}
.summary-editor-toolbar {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  padding: 5px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-soft);
}
.summary-editor-tool {
  min-width: 34px;
  min-height: 34px;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.summary-editor-tool[aria-pressed='true'] {
  background: var(--primary-soft);
  border-color: var(--primary);
}
.summary-editor-tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.summary-editor-tool:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}
.summary-editor-tool.is-bold {
  font-weight: 800;
}
.summary-editor-host {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: var(--muted) var(--surface-soft);
}
.summary-editor:focus-within {
  border-color: var(--primary);
}
.summary-editor-host:focus-within {
  box-shadow: inset 0 0 0 1px var(--primary);
}
.summary-editor-host :deep(.tiptap) {
  min-height: 180px;
  padding: var(--space-3);
  outline: none;
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.summary-editor-host :deep(p) {
  margin: 0 0 10px;
}
.summary-editor-host :deep(h1) {
  font-size: 19px;
}
.summary-editor-host :deep(h2) {
  font-size: 17px;
}
.summary-editor-host :deep(h3) {
  font-size: 15px;
}
.summary-editor-host :deep(:is(h1, h2, h3)) {
  line-height: 1.4;
  margin: var(--space-4) 0 var(--space-2);
}
.summary-editor-host :deep(:is(ul, ol)) {
  padding-inline-start: var(--space-6);
}
.summary-editor-host :deep(:last-child) {
  margin-bottom: 0;
}
@media (max-width: 540px) {
  .summary-editor-tool {
    min-height: 40px;
    min-width: 35px;
  }
}
</style>
