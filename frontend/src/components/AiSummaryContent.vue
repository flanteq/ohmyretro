<script setup>
import { computed, h } from 'vue';
import { summaryPresentation } from '../lib/ai-summary-document';

const props = defineProps({ result: { type: Object, required: true } });
const presentation = computed(() => summaryPresentation(props.result));
const renderRuns = (runs) =>
  runs.map((run) => (run.type === 'strong' ? h('strong', run.text) : run.text));
function renderBlock(block) {
  if (block.type === 'paragraph') return h('p', renderRuns(block.runs));
  if (block.type === 'heading')
    return h(`h${block.level + 3}`, renderRuns(block.runs));
  return h(
    block.ordered ? 'ol' : 'ul',
    block.ordered ? { start: block.start } : null,
    block.items.map((item) => h('li', item.blocks.map(renderBlock))),
  );
}
const SummaryBlocks = ({ blocks }) => blocks.map(renderBlock);
</script>

<template>
  <div v-if="presentation.document" class="ai-summary-document">
    <SummaryBlocks :blocks="presentation.document.blocks" />
  </div>
  <pre v-else class="ai-summary-text">{{ presentation.text }}</pre>
</template>
