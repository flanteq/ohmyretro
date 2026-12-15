<script setup>
import { computed } from 'vue';
import { formatCreatedDate } from '../lib/my-boards-search';
import { t, locale } from '../lib/i18n';
const props = defineProps({
  range: { type: Array, required: true },
  meetingCount: { type: Number, required: true },
  coverage: { type: Object, default: null },
});
const label = computed(() => {
  const [first, last] = props.range;
  const from = formatCreatedDate(first.createdAt, locale.value);
  const to = formatCreatedDate(last.createdAt, locale.value);
  const number = props.meetingCount;
  const category = new Intl.PluralRules(locale.value).select(number);
  const count = props.coverage?.partial
    ? t('app.analytics.meetingScopePartial').replace('{count}', number)
    : `${number}\u00a0${t('app.analytics.meetingNoun')[category]}`;
  return t(
    from === to
      ? 'app.analytics.meetingScopeSingle'
      : 'app.analytics.meetingScope',
  )
    .replace('{count}', count)
    .replace('{from}', from)
    .replace('{to}', to);
});
</script>
<template>
  <span>{{ label }}</span>
</template>
