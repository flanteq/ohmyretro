<script setup>
import { t } from '../lib/i18n';
</script>
<template>
  <div class="empty-state">
    <span class="eyebrow">404</span>
    <h1>{{ t('app.notFound') }}</h1>
    <RouterLink class="button secondary" to="/myboards">{{
      t('app.boards')
    }}</RouterLink>
  </div>
</template>
