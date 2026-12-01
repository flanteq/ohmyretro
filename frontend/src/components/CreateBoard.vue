<script setup>
import { ref, computed, onBeforeUnmount, useId } from 'vue';
import { useRouter } from 'vue-router';
import Modal from './Modal.vue';
import BoardCapacity from './BoardCapacity.vue';
import { rememberCreatedBoard } from '../lib/board-creation';
import { useModalDiscard } from '../lib/modal-discard';
import Icon from './Icon.vue';
import SelectMenu from './SelectMenu.vue';
import VisibilityOptions from './VisibilityOptions.vue';
import AnonymityOption from './AnonymityOption.vue';
import HintTooltip from './HintTooltip.vue';
import { createBoardApiScope } from '../lib/api';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  session,
  report,
  captureSession,
  isSessionCurrent,
} from '../lib/session';
import { t } from '../lib/i18n';
import {
  INPUT_LIMITS,
  validateText,
  validateBoardPassword,
} from '../lib/input-validation';
import {
  COLUMN_COLORS,
  DEFAULT_COLUMN_COLORS,
} from '../../../src/columns/column-colors';
defineProps({ capacity: { type: Object, required: true } });
const emit = defineEmits(['close', 'refresh-capacity']);
const router = useRouter();
const passwordId = useId(),
  passwordHintId = useId();
const actorId = session.user.id;
const actorSession = captureSession();
const mutate = createBoardApiScope(actorId, () =>
  isSessionCurrent(actorSession),
);
onBeforeUnmount(() => mutate.dispose());
const template = ref('classic_scrum'),
  name = ref(''),
  password = ref(''),
  blindMode = ref(false),
  anonymous = ref(false),
  busy = ref(false);
const templates = computed(() => t('pages.myboards.templates'));
const columns = ref([]);
function selectTemplate() {
  columns.value = Array.from({ length: 5 }, (_, i) => ({
    name: templates.value[template.value].columns[i] || '',
    color: columns.value[i]?.color || DEFAULT_COLUMN_COLORS[i],
    enabled: Boolean(templates.value[template.value].columns[i]),
  }));
}
selectTemplate();
const formSnapshot = () =>
  JSON.stringify({
    template: template.value,
    name: name.value,
    password: password.value,
    blindMode: blindMode.value,
    anonymous: anonymous.value,
    columns: columns.value,
  });
const initialForm = formSnapshot();
const discard = useModalDiscard({
  isCurrent: () => isSessionCurrent(actorSession),
  isDirty: () => formSnapshot() !== initialForm,
});
const closeDisabled = computed(() => busy.value || discard.pending.value);
async function close() {
  if (
    closeDisabled.value ||
    !(await discard.allowClose()) ||
    busy.value ||
    !discard.isCurrent()
  )
    return;
  emit('close');
}
async function create() {
  if (busy.value) return;
  const selected = columns.value
    .map((column, i) => (column.enabled ? String(i) : null))
    .filter((i) => i !== null);
  if (selected.length < 2) {
    report({ message: 'BOARD_TOO_LESS_COLUMNS' });
    return;
  }
  const invalid =
    validateText(name.value, {
      field: 'board_name',
      max: INPUT_LIMITS.boardName,
      name: true,
      emptyCode: 'BOARD_EMPTY_NAME',
    }) ||
    columns.value
      .map((column, index) =>
        column.enabled
          ? validateText(column.name, {
              field: `column_names.${index}`,
              max: INPUT_LIMITS.columnName,
              name: true,
              emptyCode: 'BOARD_NOT_ALL_COLUMN_NAMES',
            })
          : null,
      )
      .find(Boolean) ||
    validateBoardPassword(password.value);
  if (invalid) {
    report(invalid);
    return;
  }
  busy.value = true;
  try {
    const board = await mutate('/api/boards', {
      operation: 'board:create',
      method: 'POST',
      body: {
        board_name: name.value.trim(),
        columns: selected,
        column_names: columns.value.map((column) => column.name.trim()),
        column_colors: columns.value.map((column) => column.color),
        password: password.value || null,
        hide_ideas: blindMode.value,
        hide_votes: blindMode.value,
        anonymous: anonymous.value,
      },
    });
    if (!boardCommandApplied(board)) {
      if (board.status !== 'cancelled') report(boardCommandError(board));
      return;
    }
    if (!isSessionCurrent(actorSession)) return;
    if (board.boardId && !board.result?.resourceGone && !board.resourceGone)
      rememberCreatedBoard(board.boardId, actorSession);
    emit('close');
    await router.push(
      board.result?.resourceGone || board.resourceGone || !board.boardId
        ? '/myboards'
        : `/board/${board.boardId}`,
    );
  } catch (error) {
    report(error);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal
    :title="t('app.newBoard')"
    :close-disabled="closeDisabled"
    @close="close"
    ><form class="form-stack" @submit.prevent="create">
      <BoardCapacity
        :state="capacity"
        compact
        @refresh="emit('refresh-capacity')"
      />
      <label
        >{{ t('ui.placeholders.boardName')
        }}<input
          v-model="name"
          :placeholder="t('app.boardName')"
          :maxlength="INPUT_LIMITS.boardName"
          autofocus
          required
      /></label>
      <div class="form-field">
        <span>{{ t('app.template') }}</span>
        <SelectMenu
          v-model="template"
          :label="t('app.template')"
          :options="
            Object.entries(templates).map(([value, item]) => ({
              value,
              label: item.title,
            }))
          "
          @update:model-value="selectTemplate"
        />
      </div>
      <p class="hint">{{ templates[template].description }}</p>
      <fieldset>
        <legend>{{ t('app.columns') }}</legend>
        <div
          v-for="(column, index) in columns"
          :key="index"
          class="column-input"
        >
          <input
            v-model="column.enabled"
            type="checkbox"
            :aria-label="`${t('app.columns')} ${index + 1}`"
          /><input
            v-model="column.name"
            :required="column.enabled"
            :disabled="!column.enabled"
            :aria-label="`${t('ui.placeholders.columnName')} ${index + 1}`"
            :placeholder="t('ui.placeholders.columnName')"
            :maxlength="INPUT_LIMITS.columnName"
          /><SelectMenu
            v-model="column.color"
            class="column-color-select"
            :label="`${t('app.columnColor')} ${index + 1}`"
            :disabled="!column.enabled"
            :options="
              COLUMN_COLORS.map((color) => ({
                value: color,
                label: t(`app.colors.${color}`),
                color,
              }))
            "
          />
        </div>
      </fieldset>
      <VisibilityOptions v-model="blindMode" :disabled="busy" />
      <AnonymityOption v-model="anonymous" :disabled="busy" />
      <div class="form-field">
        <div class="form-label-with-hint">
          <label :for="passwordId">{{ t('app.access') }}</label>
          <HintTooltip
            :id="passwordHintId"
            :label="t('app.access')"
            :text="t('app.boardHint')"
            :disabled="busy"
          />
        </div>
        <input
          :id="passwordId"
          v-model="password"
          type="password"
          :placeholder="t('app.optionalPassword')"
          autocomplete="new-password"
        />
      </div>
      <p v-if="session.user.type === 'guest'" class="hint">
        {{ t('app.expiration') }}
      </p>
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="closeDisabled"
          @click="close"
        >
          {{ t('app.cancel') }}</button
        ><button class="button primary" :disabled="busy">
          <Icon name="plus" />{{
            busy ? t('app.saving') : t('ui.buttons.createBoard')
          }}
        </button>
      </div>
    </form></Modal
  >
</template>
