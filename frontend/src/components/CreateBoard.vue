<script setup>
import { ref, computed, onBeforeUnmount, useId } from 'vue';
import { useRouter } from 'vue-router';
import Modal from './Modal.vue';
import FormError from './FormError.vue';
import { useBoardFormError } from '../lib/board-form-error';
import BoardCapacity from './BoardCapacity.vue';
import { rememberCreatedBoard } from '../lib/board-creation';
import { useModalDiscard } from '../lib/modal-discard';
import ChoiceDropdown from './ChoiceDropdown.vue';
import VisibilityOptions from './VisibilityOptions.vue';
import AnonymityOption from './AnonymityOption.vue';
import HintTooltip from './HintTooltip.vue';
import { createBoardApiScope } from '../lib/api';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import { session, captureSession, isSessionCurrent } from '../lib/session';
import { t } from '../lib/i18n';
import {
  INPUT_LIMITS,
  validateText,
  validateBoardPassword,
} from '../lib/input-validation';
import { DEFAULT_COLUMN_COLORS } from '../../../src/columns/column-colors';
import BoardColumnFields from './BoardColumnFields.vue';
defineProps({ capacity: { type: Object, required: true } });
const emit = defineEmits(['close', 'refresh-capacity']);
const router = useRouter();
const passwordId = useId(),
  passwordHintId = useId();
const templateDescriptionId = useId();
const actorId = session.user.id;
const actorSession = captureSession();
const errors = useBoardFormError();
const { form } = errors;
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
  errors.clear();
  columns.value = templates.value[template.value].columns.map(
    (name, index) => ({
      name,
      color: DEFAULT_COLUMN_COLORS[index],
    }),
  );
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
  if (busy.value || !discard.isCurrent()) return;
  errors.clear();
  const invalid =
    validateText(name.value, {
      field: 'name',
      max: INPUT_LIMITS.boardName,
      name: true,
      emptyCode: 'BOARD_EMPTY_NAME',
    }) ||
    (columns.value.length < 2 && { code: 'BOARD_TOO_LESS_COLUMNS' }) ||
    columns.value
      .map((column, index) =>
        validateText(column.name, {
          field: `column_names.${index}`,
          max: INPUT_LIMITS.columnName,
          name: true,
          emptyCode: 'BOARD_NOT_ALL_COLUMN_NAMES',
        }),
      )
      .find(Boolean) ||
    validateBoardPassword(password.value);
  if (invalid) {
    errors.showFailure(invalid);
    return;
  }
  busy.value = true;
  try {
    const board = await mutate('/api/boards', {
      operation: 'board:create',
      method: 'POST',
      body: {
        board_name: name.value.trim(),
        columns: columns.value.map((_, index) => String(index)),
        column_names: columns.value.map((column) => column.name.trim()),
        column_colors: columns.value.map((column) => column.color),
        password: password.value || null,
        hide_ideas: blindMode.value,
        hide_votes: blindMode.value,
        anonymous: anonymous.value,
      },
    });
    if (!discard.isCurrent()) return;
    if (!boardCommandApplied(board)) {
      if (board.status !== 'cancelled')
        errors.showFailure(boardCommandError(board));
      return;
    }
    if (board.boardId && !board.result?.resourceGone && !board.resourceGone)
      rememberCreatedBoard(board.boardId, actorSession);
    emit('close');
    await router.push(
      board.result?.resourceGone || board.resourceGone || !board.boardId
        ? '/myboards'
        : `/board/${board.boardId}`,
    );
  } catch (error) {
    if (discard.isCurrent()) errors.showFailure(error);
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
    ><form
      ref="form"
      class="form-stack"
      novalidate
      @input="errors.edited"
      @change="errors.edited"
      @submit.prevent="create"
    >
      <BoardCapacity
        :state="capacity"
        compact
        @refresh="emit('refresh-capacity')"
      />
      <label
        >{{ t('ui.placeholders.boardName')
        }}<input
          v-model="name"
          v-bind="errors.attributes('name')"
          :placeholder="t('app.boardName')"
          :maxlength="INPUT_LIMITS.boardName"
          autofocus
          required
      /></label>
      <FormError :error="errors.state" field="name" />
      <div
        class="form-field"
        role="group"
        :aria-label="t('app.template')"
        :aria-describedby="templateDescriptionId"
      >
        <span class="form-field-label">{{ t('app.template') }}</span>
        <ChoiceDropdown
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
        <p :id="templateDescriptionId" class="board-form-context">
          {{ templates[template].description }}
        </p>
      </div>
      <BoardColumnFields
        v-model="columns"
        :errors="errors"
        :name-field="(index) => `column_names.${index}`"
        :disabled="busy"
      />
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
          v-bind="errors.attributes('password')"
          type="password"
          :placeholder="t('app.optionalPassword')"
          autocomplete="new-password"
        />
        <FormError :error="errors.state" field="password" />
      </div>
      <p v-if="session.user.type === 'guest'" class="hint">
        {{ t('app.expiration') }}
      </p>
      <FormError :error="errors.state" />
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="closeDisabled"
          @click="close"
        >
          {{ t('app.cancel') }}</button
        ><button type="submit" class="button primary" :disabled="busy">
          {{ busy ? t('app.saving') : t('ui.buttons.createBoard') }}
        </button>
      </div>
    </form></Modal
  >
</template>
