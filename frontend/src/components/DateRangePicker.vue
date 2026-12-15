<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import DatePicker from 'primevue/datepicker';
import Icon from './Icon.vue';
import { usePrimeVue } from 'primevue/config';

const props = defineProps({
  modelValue: {
    type: [Object, String],
    default: () => ({ createdFrom: '', createdTo: '' }),
  },
  language: { type: String, default: 'ru' },
  label: { type: String, default: '' },
  compactLabel: { type: String, default: '' },
  selectionMode: { type: String, default: 'range' },
  minimum: { type: String, default: '' },
  emptyLabel: { type: String, default: '' },
  disabled: Boolean,
});
const emit = defineEmits(['update:modelValue', 'open']);
const id = useId(),
  root = ref(null),
  trigger = ref(null),
  popup = ref(null);
const open = ref(false),
  draft = ref(null),
  error = ref(''),
  overlayTarget = ref('body'),
  popupStyle = ref({ visibility: 'hidden' });
let observer,
  placementFrame,
  opensAbove,
  openIntent = 0;
const primevue = usePrimeVue();
const text = (ru, en) => (props.language === 'ru' ? ru : en);
const locale = computed(() => (props.language === 'ru' ? 'ru-RU' : 'en-US'));
const single = computed(() => props.selectionMode === 'single');
const hasValue = computed(() =>
  single.value
    ? Boolean(props.modelValue)
    : Boolean(props.modelValue.createdFrom),
);
const emptyValueLabel = computed(
  () =>
    props.emptyLabel ||
    (single.value
      ? text('Не выбрано', 'Not selected')
      : text('Все даты', 'All dates')),
);
const title = computed(
  () =>
    props.label ||
    (single.value
      ? text('Дата', 'Date')
      : text('Дата создания', 'Created date')),
);
function key(date) {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function parse(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return null;
  const [y, m, d] = day.split('-').map(Number),
    value = new Date(2000, 0, 1);
  if (y < 2000 || y > 2199) return null;
  value.setFullYear(y, m - 1, d);
  value.setHours(0, 0, 0, 0);
  return key(value) === day ? value : null;
}
const valueLabel = computed(() => {
  if (single.value)
    return typeof props.modelValue === 'string' && props.modelValue
      ? props.modelValue
      : emptyValueLabel.value;
  const { createdFrom: from, createdTo: to } = props.modelValue;
  return from
    ? to
      ? `${from} — ${to}`
      : `${text('С', 'From')} ${from}`
    : title.value;
});
watch(
  locale,
  () => {
    const formatter = (options, date) =>
      new Intl.DateTimeFormat(locale.value, options).format(date);
    Object.assign(primevue.config.locale, {
      dayNames: Array.from({ length: 7 }, (_, i) =>
        formatter({ weekday: 'long' }, new Date(2024, 0, 7 + i)),
      ),
      dayNamesShort: Array.from({ length: 7 }, (_, i) =>
        formatter({ weekday: 'short' }, new Date(2024, 0, 7 + i)),
      ),
      dayNamesMin: Array.from({ length: 7 }, (_, i) =>
        formatter({ weekday: 'short' }, new Date(2024, 0, 7 + i)),
      ),
      monthNames: Array.from({ length: 12 }, (_, i) =>
        formatter({ month: 'long' }, new Date(2024, i, 1)),
      ),
      monthNamesShort: Array.from({ length: 12 }, (_, i) =>
        formatter({ month: 'short' }, new Date(2024, i, 1)),
      ),
      firstDayOfWeek: 1,
      chooseDate: title.value,
      chooseMonth: text('Выбрать месяц', 'Choose month'),
      chooseYear: text('Выбрать год', 'Choose year'),
      prevMonth: text('Предыдущий месяц', 'Previous month'),
      nextMonth: text('Следующий месяц', 'Next month'),
      prevYear: text('Предыдущий год', 'Previous year'),
      nextYear: text('Следующий год', 'Next year'),
      prevDecade: text('Предыдущее десятилетие', 'Previous decade'),
      nextDecade: text('Следующее десятилетие', 'Next decade'),
    });
  },
  { immediate: true },
);
function setFromModel() {
  if (single.value) {
    draft.value = parse(props.modelValue);
    error.value =
      props.modelValue && !draft.value
        ? text(
            'Выберите дату в пределах 2000–2199.',
            'Choose a date within 2000–2199.',
          )
        : '';
    return;
  }
  const start = parse(props.modelValue.createdFrom),
    end = parse(props.modelValue.createdTo);
  draft.value = start ? [start, end] : null;
  error.value =
    (props.modelValue.createdFrom && !start) ||
    (props.modelValue.createdTo && !end) ||
    (end && (!start || key(start) > key(end)))
      ? text(
          'Некорректный диапазон дат. Выберите даты заново.',
          'Invalid date range. Choose the dates again.',
        )
      : '';
}
const minDate = parse('2000-01-01'),
  maxDate = parse('2199-12-31');
const minimumDate = computed(() =>
  props.minimum > '2199-12-31' ? maxDate : parse(props.minimum) || minDate,
);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled && open.value) close(false);
  },
  { flush: 'sync' },
);
watch(
  [
    () => props.selectionMode,
    () => (single.value ? props.modelValue : props.modelValue.createdFrom),
    () => (single.value ? '' : props.modelValue.createdTo),
  ],
  () => {
    if (open.value) setFromModel();
  },
);
function inside(node) {
  return (
    node instanceof Node &&
    (root.value?.contains(node) || popup.value?.contains(node))
  );
}
function viewport() {
  const view = window.visualViewport;
  return {
    left: view?.offsetLeft || 0,
    top: view?.offsetTop || 0,
    width: view?.width || window.innerWidth,
    height: view?.height || window.innerHeight,
  };
}
function place() {
  if (!open.value || !trigger.value || !popup.value) return;
  const anchor = trigger.value.getBoundingClientRect(),
    view = viewport();
  const right = view.left + view.width,
    bottom = view.top + view.height;
  if (
    anchor.bottom <= view.top ||
    anchor.top >= bottom ||
    anchor.right <= view.left ||
    anchor.left >= right
  ) {
    close(false);
    return;
  }
  const margin = 8,
    gap = 6;
  const width = Math.min(300, view.width - margin * 2);
  const naturalHeight = popup.value.scrollHeight + 2;
  const below = Math.max(0, bottom - anchor.bottom - gap - margin),
    above = Math.max(0, anchor.top - view.top - gap - margin);
  // Keep the current side as long as it fits, including when switching views.
  if (opensAbove === undefined || naturalHeight > (opensAbove ? above : below))
    opensAbove = naturalHeight > below && above > below;
  const available = opensAbove ? above : below;
  // In short viewports the popup may overlap its anchor, while remaining fully scrollable.
  const maxHeight =
    available < 160 ? Math.max(1, view.height - margin * 2) : available;
  const height = Math.min(naturalHeight, maxHeight);
  const days = popup.value.querySelector('.range-day-view');
  popupStyle.value = {
    // Keep the navigation row stationary when a shorter period grid replaces the days.
    '--day-grid-height': days
      ? `${days.offsetHeight}px`
      : popupStyle.value['--day-grid-height'],
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    left: `${Math.max(view.left + margin, Math.min(anchor.left, right - width - margin))}px`,
    top: `${Math.max(view.top + margin, Math.min(opensAbove ? anchor.top - gap - height : anchor.bottom + gap, bottom - height - margin))}px`,
    visibility: 'visible',
  };
}
function schedulePlace() {
  if (!open.value || placementFrame) return;
  placementFrame = requestAnimationFrame(() => {
    placementFrame = null;
    place();
  });
}
function scrolled(event) {
  if (!popup.value?.contains(event.target)) schedulePlace();
}
function cleanupOverlay() {
  observer?.disconnect();
  observer = null;
  cancelAnimationFrame(placementFrame);
  placementFrame = null;
  document.removeEventListener('click', outside);
  document.removeEventListener('scroll', scrolled, true);
  window.removeEventListener('resize', schedulePlace);
  window.visualViewport?.removeEventListener('resize', schedulePlace);
  window.visualViewport?.removeEventListener('scroll', schedulePlace);
}
watch(
  open,
  (value) => {
    cleanupOverlay();
    if (!value) return;
    // Outside clicks close after their target runs, preserving a sibling dropdown's click.
    document.addEventListener('click', outside);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', schedulePlace);
    window.visualViewport?.addEventListener('resize', schedulePlace);
    window.visualViewport?.addEventListener('scroll', schedulePlace);
  },
  { flush: 'sync' },
);
async function show() {
  if (props.disabled) return;
  emit('open');
  const intent = ++openIntent;
  setFromModel();
  overlayTarget.value = root.value.closest('dialog') || 'body';
  opensAbove = undefined;
  popupStyle.value = { visibility: 'hidden' };
  open.value = true;
  await nextTick();
  if (!open.value || intent !== openIntent) return;
  place();
  await nextTick();
  if (!open.value || intent !== openIntent) return;
  observer = new ResizeObserver(schedulePlace);
  observer.observe(popup.value);
  popup.value?.focus({ preventScroll: true });
}
function close(restoreFocus = true) {
  ++openIntent;
  open.value = false;
  error.value = '';
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
}
function escape(event) {
  if (event.key !== 'Escape' || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  close();
}
function focusables(container) {
  return [
    ...container.querySelectorAll(
      'button, a[href], input, select, textarea, [tabindex]',
    ),
  ].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.disabled &&
      element.getClientRects().length &&
      !element.closest('[inert]') &&
      getComputedStyle(element).visibility !== 'hidden',
  );
}
function popupKeyboard(event) {
  escape(event);
  if (event.key !== 'Tab' || !open.value) return;
  const items = focusables(popup.value);
  if (
    event.shiftKey &&
    (event.target === popup.value || event.target === items[0])
  ) {
    event.preventDefault();
    event.stopPropagation();
    close();
  } else if (!event.shiftKey && event.target === items.at(-1)) {
    event.preventDefault();
    event.stopPropagation();
    const scope = trigger.value.closest('dialog') || document.body;
    const pageItems = focusables(scope).filter(
      (element) => !popup.value.contains(element),
    );
    const next =
      pageItems[pageItems.indexOf(trigger.value) + 1] || trigger.value;
    close(false);
    next.focus();
  }
}
function outside(event) {
  if (open.value && !inside(event.target)) close(false);
}
function update(value) {
  if (props.disabled) return;
  if (single.value) {
    error.value = '';
    draft.value =
      value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
    return;
  }
  const before = draft.value,
    next = Array.isArray(value) ? value : null;
  if (
    before?.[0] &&
    !before[1] &&
    next?.[0] &&
    !next[1] &&
    key(next[0]) < key(before[0])
  ) {
    error.value = text(
      'Окончание раньше начала. Выберите другую дату.',
      'End is before start. Choose another date.',
    );
    // New controlled prop reference resynchronizes the public model after the
    // SDK's standard range restart. No internal methods or DOM mutation.
    draft.value = [...before];
    return;
  }
  error.value = '';
  draft.value = next ? [...next] : null;
}
function apply() {
  if (error.value || props.disabled) return;
  if (single.value) {
    emit('update:modelValue', draft.value ? key(draft.value) : '');
    close();
    return;
  }
  emit('update:modelValue', {
    createdFrom: draft.value?.[0] ? key(draft.value[0]) : '',
    createdTo: draft.value?.[1] ? key(draft.value[1]) : '',
  });
  close();
}
function clear() {
  error.value = '';
  draft.value = null;
}
// PrimeVue 4.5.5's inline keyboard handler prevents native Tab and treats a
// horizontal week edge as a month edge. Its documented panel passthrough lets
// this leaf own those keys without calling private SDK methods. Only focus and
// roving tabindex change here; ARIA state always comes from the Vue template.
// Upgrade regression: Tab/ShiftTab, both week/month edges, Home/End and Escape.
function calendarKeydown(event) {
  if (event.key === 'Tab') {
    event.stopImmediatePropagation();
    return; // Preserve the browser's normal focus order in both directions.
  }
  const current = event.target.closest?.('[data-date]');
  if (!current || !popup.value?.contains(current)) return;
  const date = parse(current.dataset.date);
  if (!date) return;
  const destination = new Date(date.getTime());
  const dayStep = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -7,
    ArrowDown: 7,
  }[event.key];
  if (dayStep) destination.setDate(destination.getDate() + dayStep);
  else if (event.key === 'PageUp' || event.key === 'PageDown') {
    // Both SDK page-key variants navigate a month in day view. Compare its
    // first day so normal month transitions do not depend on day rollover.
    destination.setDate(1);
    destination.setMonth(
      destination.getMonth() + (event.key === 'PageUp' ? -1 : 1),
    );
  }
  // Page keys navigate a whole month: allow a month that is only partly above minimum.
  const lowerDestination = new Date(destination.getTime());
  if (event.key === 'PageUp' || event.key === 'PageDown')
    lowerDestination.setMonth(lowerDestination.getMonth() + 1, 0);
  if (
    lowerDestination.getTime() < minimumDate.value.getTime() ||
    destination.getTime() > maxDate.getTime()
  ) {
    // SDK navigation removes the current tab stop before checking limits.
    // Stop at the public date bounds while the current cell still owns focus.
    event.preventDefault();
    event.stopImmediatePropagation();
    current.focus({ preventScroll: true });
    return;
  }
  let target;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const nextKey = key(destination);
    // Month changes and their focus lifecycle remain the SDK's responsibility.
    if (nextKey.slice(0, 7) !== current.dataset.date.slice(0, 7)) return;
    target = popup.value.querySelector(`[data-date="${nextKey}"]`);
  } else if (event.key === 'Home' || event.key === 'End') {
    const cells = [
      ...current.closest('tr').querySelectorAll('[data-date]'),
    ].filter((cell) => cell.getAttribute('aria-disabled') !== 'true');
    target = event.key === 'Home' ? cells[0] : cells.at(-1);
  }
  if (!target || target.getAttribute('aria-disabled') === 'true') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  for (const cell of popup.value.querySelectorAll('[data-date]'))
    cell.tabIndex = -1;
  target.tabIndex = 0;
  target.focus({ preventScroll: true });
}
const pt = computed(() => ({
  panel: { onKeydownCapture: calendarKeydown },
  // The calendar section is a documented passthrough target. Keep its standard
  // class because PrimeVue's own unstyled initial-focus fallback queries it.
  calendar: { class: 'range-calendar p-datepicker-calendar' },
  header: { class: 'range-calendar-header' },
  title: { class: 'range-calendar-title' },
  pcPrevButton: { root: { class: 'button secondary range-nav' } },
  pcNextButton: { root: { class: 'button secondary range-nav' } },
  selectMonth: { class: 'button secondary' },
  selectYear: { class: 'button secondary' },
  dayView: { class: 'range-day-view', 'aria-label': title.value },
  dayCell: { role: 'presentation', 'aria-label': undefined },
  day: ({ context }) => {
    const value = new Date(2000, 0, 1);
    value.setFullYear(context.date.year, context.date.month, context.date.day);
    return {
      role: 'gridcell',
      class: 'range-day',
      'data-date': key(value),
      'data-p-selected': context.selected,
      'data-p-disabled': context.disabled,
      'aria-label': new Intl.DateTimeFormat(locale.value, {
        dateStyle: 'full',
      }).format(value),
    };
  },
  hiddenSelectedDay: { class: 'range-sr-only' },
  hiddenMonth: { class: 'range-sr-only' },
  hiddenYear: { class: 'range-sr-only' },
  monthView: { class: 'range-period-view' },
  yearView: { class: 'range-period-view' },
  month: { class: 'range-period' },
  year: { class: 'range-period' },
}));
onBeforeUnmount(() => {
  ++openIntent;
  cleanupOverlay();
});
</script>

<template>
  <div ref="root" class="date-range" @keydown.capture="escape">
    <button
      ref="trigger"
      type="button"
      class="button secondary field-control date-range-trigger"
      data-test="range-trigger"
      :aria-label="`${title}: ${hasValue ? valueLabel : emptyValueLabel}`"
      aria-haspopup="dialog"
      :disabled="disabled"
      :aria-expanded="open"
      :aria-controls="open ? `${id}-popup` : undefined"
      @click="open ? close() : show()"
    >
      <Icon name="calendar" :size="15" /><span
        ><template v-if="compactLabel"
          ><strong>{{ compactLabel }}:</strong>{{ ' '
          }}{{ hasValue ? valueLabel : emptyValueLabel }}</template
        ><template v-else>{{ valueLabel }}</template></span
      ><Icon name="down" :size="14" />
    </button>
    <Teleport :to="overlayTarget">
      <div
        v-if="open"
        :id="`${id}-popup`"
        ref="popup"
        class="date-range-popup"
        :style="popupStyle"
        @keydown.capture="popupKeyboard"
        role="dialog"
        tabindex="-1"
        :aria-labelledby="`${id}-title`"
        :aria-describedby="`${id}-hint`"
      >
        <strong :id="`${id}-title`">{{ title }}</strong>
        <DatePicker
          :model-value="draft"
          @update:model-value="update"
          :selection-mode="selectionMode"
          inline
          unstyled
          :show-time="false"
          :min-date="minimumDate"
          :max-date="maxDate"
          :manual-input="false"
          :show-other-months="true"
          :select-other-months="false"
          :pt="pt"
          :pt-options="{ mergeProps: false }"
        />
        <p :id="`${id}-hint`" class="date-range-hint">
          {{
            text(
              single
                ? 'Выберите дату.'
                : 'Выберите начало и, при необходимости, окончание.',
              single
                ? 'Choose a date.'
                : 'Choose a start and an optional end date.',
            )
          }}
        </p>
        <p v-if="error" class="date-range-error" role="alert">{{ error }}</p>
        <div class="date-range-actions">
          <button
            class="button secondary"
            type="button"
            data-test="clear-dates"
            @click="clear"
          >
            {{ text('Сбросить', 'Reset') }}
          </button>
          <button
            class="button secondary"
            type="button"
            data-test="cancel-range"
            @click="close"
          >
            {{ text('Отмена', 'Cancel') }}
          </button>
          <button
            type="button"
            class="button primary"
            data-test="apply-range"
            :disabled="disabled || !!error"
            @click="apply"
          >
            {{ text('Применить', 'Apply') }}
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.date-range {
  position: relative;
  min-width: 0;
}
.date-range-trigger {
  display: flex;
  align-items: center;
  gap: var(--control-gap);
  width: 100%;
  text-align: start;
  white-space: normal;
  overflow-wrap: anywhere;
}
.date-range-trigger > span {
  flex: 1;
  min-width: 0;
}
.date-range-trigger > svg {
  flex-shrink: 0;
}
.date-range-popup {
  position: fixed;
  z-index: 80;
  box-sizing: border-box;
  width: min(300px, calc(100vw - 16px));
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  box-shadow: var(--shadow-popover);
  padding: 10px;
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-panel);
  background: var(--surface);
  color: var(--text);
}
.date-range-popup:focus {
  outline: none;
}
.date-range-popup > strong {
  display: block;
  margin-bottom: var(--space-2);
}
.date-range-hint {
  font-size: 12px;
  color: var(--muted);
  margin: 6px 0 10px;
}
.date-range-error {
  color: var(--danger);
  font-size: 12px;
}
.date-range-actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
  margin-top: var(--space-2);
  justify-content: end;
}
.date-range-popup .button {
  min-height: 34px;
  padding: 6px 10px;
  font-size: 12px;
}
.date-range-actions > button:first-child {
  margin-right: auto;
}
:deep(.range-calendar) {
  width: 100%;
}
:deep(.range-calendar-header) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
:deep(.range-calendar-title) {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex-wrap: wrap;
}
:deep(.range-calendar-title button) {
  border-color: transparent;
  font-size: 12px;
  padding: 4px;
  min-height: 32px;
}
:deep(.range-nav) {
  width: 30px;
  min-height: 32px;
  padding: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
:deep(.range-nav svg) {
  width: 16px;
  height: 16px;
}
@media (pointer: coarse) {
  /* Keep the calendar header compact while extending the touch target. */
  :deep(.range-nav) {
    position: relative;
  }
  :deep(.range-nav::after) {
    content: '';
    position: absolute;
    inset: 50% auto auto 50%;
    width: var(--action-height);
    height: var(--action-height);
    transform: translate(-50%, -50%);
  }
}
:deep(.range-day-view) {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}
:deep(.range-day-view th) {
  padding: 6px 0;
  font-weight: 400;
  font-size: 11px;
  color: var(--muted);
}
:deep(.range-day-view td) {
  padding: 1px;
  text-align: center;
}
:deep(.range-day) {
  display: inline-flex;
  width: 100%;
  min-height: 32px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-control);
  cursor: pointer;
  font-size: 12px;
}
:deep(.range-day:hover) {
  background: var(--surface-soft);
}
:deep(.range-day[aria-selected='true']) {
  background: var(--primary);
  color: var(--surface);
}
:deep(.range-day:focus-visible),
:deep(.range-period:focus-visible) {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
:deep(.range-day[aria-disabled='true']) {
  opacity: 0.5;
  cursor: default;
}
:deep(.range-period-view) {
  display: grid;
  min-height: var(--day-grid-height, 0px);
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
:deep(.range-period) {
  display: grid;
  place-items: center;
  padding: 8px 3px;
  border-radius: var(--radius-control);
  text-align: center;
  cursor: pointer;
  font-size: 12px;
}
:deep(.range-period[aria-selected='true']) {
  background: var(--primary);
  color: var(--surface);
}
:deep(.range-sr-only) {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  :deep(*) {
    transition: none !important;
    animation: none !important;
  }
}
</style>
