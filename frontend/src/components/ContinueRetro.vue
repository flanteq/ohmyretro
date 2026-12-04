<script setup>
import { ref, computed, onMounted, onBeforeUnmount, useId } from 'vue';
import { useRouter, onBeforeRouteLeave } from 'vue-router';
import Modal from './Modal.vue';
import FormError from './FormError.vue';
import { useBoardFormError } from '../lib/board-form-error';
import BoardColumnFields from './BoardColumnFields.vue';
import VisibilityOptions from './VisibilityOptions.vue';
import AnonymityOption from './AnonymityOption.vue';
import BoardCapacity from './BoardCapacity.vue';
import HintTooltip from './HintTooltip.vue';
import { createBoardCapacity } from '../lib/board-capacity';
import { api, createBoardApiScope } from '../lib/api';
import { createSeriesResource } from '../lib/retro-series';
import { captureSession, isSessionCurrent } from '../lib/session';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import { rememberCreatedBoard } from '../lib/board-creation';
import { validateText, validateBoardPassword } from '../lib/input-validation';
import { t } from '../lib/i18n';
import { capturedLifecycle } from '../lib/board-lifecycle';
import { useModalDiscard } from '../lib/modal-discard';
const props = defineProps({
  boardId: { type: String, required: true },
  capacity: Object,
});
const emit = defineEmits(['close', 'changed', 'denied', 'refresh-capacity']);
const router = useRouter(),
  actor = captureSession();
let disposed = false,
  navigating = false,
  seeded = false;
const current = () => !disposed && isSessionCurrent(actor);
const errors = useBoardFormError();
const { form } = errors;
const passwordId = useId(),
  passwordHintId = useId();
const localCapacity = props.capacity
  ? null
  : createBoardCapacity({ request: api, isCurrent: current });
const capacityState = computed(() => props.capacity || localCapacity.state);
async function refreshCapacity() {
  if (props.capacity) return emit('refresh-capacity');
  if (localCapacity.state.loading) return;
  try {
    await localCapacity.read('/api/boards/my?view=all&page=1');
  } catch {
    /* Advisory availability must not block creation. */
  }
}
const context = createSeriesResource({
  isCurrent: current,
  onDenied: () => emit('denied'),
});
const mutate = createBoardApiScope(actor.actorId, current);
const name = ref(''),
  seriesName = ref(''),
  columns = ref([]),
  password = ref('');
const blindMode = ref(false);
const anonymous = ref(false);
const busy = ref(false),
  unknown = ref(false),
  expired = ref(false),
  gone = ref(false),
  stale = ref(false),
  submitted = ref(null);
const data = computed(() => context.state.data);
const formSnapshot = () =>
  JSON.stringify({
    name: name.value,
    seriesName: seriesName.value,
    columns: columns.value,
    password: password.value,
    blindMode: blindMode.value,
    anonymous: anonymous.value,
  });
let initialForm;
const discard = useModalDiscard({
  isCurrent: current,
  isDirty: () => initialForm !== undefined && formSnapshot() !== initialForm,
});
const closeDisabled = computed(
  () => busy.value || unknown.value || discard.pending.value,
);
const locked = computed(() => busy.value || unknown.value || expired.value);
const canSubmit = computed(
  () =>
    !context.state.loading &&
    !context.state.error &&
    !stale.value &&
    data.value?.continuation?.canContinue &&
    !gone.value,
);
async function refresh() {
  if (locked.value) return;
  const result = await context.read(
    `/api/boards/${props.boardId}/continuation`,
  );
  if (!result) return;
  stale.value = false;
  if (!seeded) {
    columns.value = result.seed.columns.map((column) => ({ ...column }));
    anonymous.value = result.seed.anonymous === true;
    seeded = true;
    initialForm = formSnapshot();
  }
}
async function close() {
  if (
    closeDisabled.value ||
    !(await discard.allowClose()) ||
    busy.value ||
    unknown.value ||
    !discard.isCurrent()
  )
    return;
  emit('close');
}
async function create() {
  if (busy.value || expired.value || (!unknown.value && !canSubmit.value))
    return;
  errors.clear();
  if (!unknown.value) {
    const invalid =
      (!data.value.series &&
        validateText(seriesName.value, {
          field: 'seriesName',
          max: 150,
          name: true,
        })) ||
      validateText(name.value, {
        field: 'name',
        max: 150,
        name: true,
        emptyCode: 'BOARD_EMPTY_NAME',
      }) ||
      columns.value
        .map((column, index) =>
          validateText(column.name, {
            field: `columns.${index}.name`,
            max: 100,
            name: true,
          }),
        )
        .find(Boolean) ||
      validateBoardPassword(password.value);
    if (invalid) return errors.showFailure(invalid);
    submitted.value = {
      ...capturedLifecycle(context.lifecycleGeneration),
      expectedContinuationVersion: data.value.continuation.version,
      board: {
        hide_ideas: blindMode.value,
        hide_votes: blindMode.value,
        anonymous: anonymous.value,
        name: name.value.trim(),
        columns: columns.value.map((column) => ({
          name: column.name.trim(),
          color: column.color,
        })),
        access: password.value
          ? { mode: 'protected', password: password.value }
          : { mode: 'public' },
      },
      ...(!data.value.series ? { seriesName: seriesName.value.trim() } : {}),
    };
  }
  busy.value = true;
  try {
    const result = await mutate(`/api/boards/${props.boardId}/continue`, {
      boardId: props.boardId,
      operation: 'http:board:continue',
      method: 'POST',
      body: submitted.value,
    });
    if (!current()) return;
    unknown.value = result.status === 'unknown';
    expired.value = result.code === 'COMMAND_EXPIRED';
    if (boardCommandApplied(result)) {
      unknown.value = false;
      submitted.value = null;
      password.value = '';
      emit('changed');
      const id = result.result?.refs?.boardId;
      if (result.result?.resourceGone || !id) {
        gone.value = true;
        return;
      }
      rememberCreatedBoard(id, actor);
      navigating = true;
      emit('close');
      await router.push(`/board/${id}`);
    } else {
      if (
        ['SERIES_CONTINUATION_STALE', 'SERIES_CONTINUATION_CONFLICT'].includes(
          result.code,
        )
      )
        stale.value = true;
      errors.showFailure(boardCommandError(result));
    }
  } catch (error) {
    // API scope normally returns an unknown outcome, keep the original business
    // payload on an unexpected transport failure too.
    if (current()) {
      unknown.value = true;
      errors.showFailure(error);
    }
  } finally {
    busy.value = false;
  }
}
onMounted(() => {
  refresh();
  if (localCapacity) refreshCapacity();
});
onBeforeRouteLeave(() => navigating || (!busy.value && !unknown.value));
function beforeUnload(event) {
  if (busy.value || unknown.value) {
    event.preventDefault();
    event.returnValue = '';
  }
}
window.addEventListener('beforeunload', beforeUnload);
onBeforeUnmount(() => {
  disposed = true;
  password.value = '';
  submitted.value = null;
  context.dispose();
  localCapacity?.dispose();
  mutate.dispose();
  window.removeEventListener('beforeunload', beforeUnload);
});
</script>

<template>
  <Modal
    :title="t('app.series.continue')"
    class="continue-retro-dialog"
    :close-disabled="closeDisabled"
    @close="close"
  >
    <BoardCapacity
      :state="capacityState"
      compact
      class="continuation-capacity"
      @refresh="refreshCapacity"
    />
    <p v-if="context.state.loading" role="status">{{ t('app.loading') }}</p>
    <template v-else-if="context.state.error">
      <p role="status">{{ t('app.unavailable') }}</p>
      <button class="button secondary" @click="refresh">
        {{ t('app.retry') }}
      </button>
    </template>
    <template v-else-if="data">
      <p v-if="data.series" class="board-form-context continuation-series">
        <span class="hint">{{ t('app.series.series') }}: </span>
        <strong>{{ data.series.name }}</strong>
      </p>
      <p v-if="gone" class="action-item-notice" role="status">
        {{ t('app.series.gone') }}
      </p>
      <template v-else-if="!data.continuation.canContinue">
        <p role="status">
          {{
            t(
              data.continuation.unavailableReason === 'occupied'
                ? 'app.series.occupied'
                : 'app.series.forbidden',
            )
          }}
        </p>
        <RouterLink
          v-if="data.continuation.existingBoard"
          class="button secondary"
          :to="`/board/${data.continuation.existingBoard.id}`"
          >{{ t('app.series.openNext') }}</RouterLink
        >
      </template>
      <form
        v-else
        ref="form"
        class="form-stack"
        novalidate
        @input="errors.edited"
        @change="errors.edited"
        @submit.prevent="create"
      >
        <p class="hint">{{ t('app.series.inheritance') }}</p>
        <fieldset class="series-form-fields" :disabled="locked">
          <label v-if="!data.series"
            >{{ t('app.series.seriesName')
            }}<input
              v-model="seriesName"
              v-bind="errors.attributes('seriesName')"
              maxlength="150"
              required
          /></label>
          <FormError :error="errors.state" field="seriesName" />
          <label
            >{{ t('app.series.childName')
            }}<input
              v-model="name"
              v-bind="errors.attributes('name')"
              maxlength="150"
              required
              autofocus
          /></label>
          <FormError :error="errors.state" field="name" />
          <BoardColumnFields
            v-model="columns"
            :errors="errors"
            :name-field="(index) => `columns.${index}.name`"
            :disabled="locked"
          />
          <VisibilityOptions v-model="blindMode" :disabled="locked" />
          <AnonymityOption v-model="anonymous" :disabled="locked" />
          <div class="form-field">
            <div class="form-label-with-hint">
              <label :for="passwordId">{{ t('app.access') }}</label>
              <HintTooltip
                :id="passwordHintId"
                :label="t('app.access')"
                :text="t('app.boardHint')"
                :disabled="locked"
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
        </fieldset>
        <p v-if="unknown || expired" class="action-item-notice" role="status">
          {{ t(expired ? 'app.series.expired' : 'app.series.unknown') }}
        </p>
        <p v-if="stale" class="action-item-notice" role="status">
          {{ t('app.series.stale') }}
        </p>
        <FormError :error="errors.state" />
        <div class="modal-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="closeDisabled"
            @click="close"
          >
            {{ t('app.cancel') }}
          </button>
          <button
            v-if="stale"
            type="button"
            class="button secondary"
            @click="refresh"
          >
            {{ t('app.refreshData') }}
          </button>
          <button
            v-else
            type="submit"
            class="button primary"
            :disabled="busy || expired || (!unknown && !canSubmit)"
          >
            {{
              busy
                ? t('app.saving')
                : unknown
                  ? t('app.retry')
                  : t(
                      data.continuation.mode === 'replacement'
                        ? 'app.series.replacement'
                        : 'ui.buttons.createBoard',
                    )
            }}
          </button>
        </div>
      </form>
    </template>
  </Modal>
</template>
