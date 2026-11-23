<script setup>
import { t } from '../lib/i18n';
import { canConfigureVisibility } from '../lib/board-visibility';
const props = defineProps({ board: { type: Object, required: true } });
const hidden = (mode) =>
  props.board.state.board[mode === 'ideas' ? 'hide_ideas' : 'hide_votes'] ===
  true;
function change(event, mode) {
  const desired = event.target.checked;
  event.target.checked = hidden(mode);
  if (
    !canConfigureVisibility(
      props.board.state.board,
      mode,
      props.board.rawState?.cards,
      desired,
    ) ||
    props.board.busy.value
  )
    return;
  props.board.command('visibility:set', { mode, hidden: desired });
}
</script>
<template>
  <section
    class="control-section visibility-options"
    aria-labelledby="visibility-title"
  >
    <h3 id="visibility-title">{{ t('app.visibility.title') }}</h3>
    <p id="visibility-hint" class="hint">
      {{ t('app.visibility.switchHint') }}
    </p>
    <div
      v-for="mode in ['ideas', 'votes']"
      :key="mode"
      class="visibility-setting"
    >
      <label>
        <input
          type="checkbox"
          role="switch"
          class="blind-switch"
          :checked="hidden(mode)"
          :disabled="
            board.busy.value ||
            !canConfigureVisibility(
              board.state.board,
              mode,
              board.rawState?.cards,
            )
          "
          aria-describedby="visibility-hint"
          @change="change($event, mode)"
        />
        {{ t(`app.visibility.${mode}`) }}
      </label>
    </div>
  </section>
</template>
