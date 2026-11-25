import { boardTime } from './board-command';
import {
  businessToday,
  applicationTimeZone,
  calendarDay,
} from './display-time';
import { DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES } from '../../../src/action-items/development-policy.ts';

export const ACTION_ITEM_STATUSES = [
  'open',
  'in_progress',
  'done',
  'cancelled',
];
export const actionItemActive = (item) =>
  ['open', 'in_progress'].includes(item.status);
export const actionItemMatchesFilter = (item, filter, today) =>
  filter === 'overdue'
    ? actionItemOverdue(item, today)
    : filter === 'unfinished'
      ? actionItemActive(item)
      : true;
export const sourceActionItems = (items, cardId) =>
  items.filter((item) => item.sourceCardId === cardId);
export const actionItemCounts = (items = []) => ({
  done: items.filter((item) => item.status === 'done').length,
  total: items.filter((item) => item.status !== 'cancelled').length,
});
export const actionItemSummaryCounts = (board) => {
  const done = Number(board.actionItemsDone) || 0;
  return { done, total: done + (Number(board.actionItemsOpen) || 0) };
};
export const actionItemRatio = (items) => {
  const { done, total } = actionItemCounts(items);
  return `${done}/${total}`;
};
export function actionItemToday(today, now) {
  if (now !== undefined)
    return calendarDay(now, applicationTimeZone.value || 'UTC');
  return (
    businessToday.value ||
    (validCalendarDate(today) ? today : calendarDay(boardTime(), 'UTC'))
  );
}
export function actionItemDueDateError(form, initial, today) {
  if (DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES) return '';
  return form.dueDate &&
    form.dueDate !== initial?.dueDate &&
    form.dueDate < today
    ? 'dateInPast'
    : '';
}
export function actionItemDueDateMinimum(form, initial, today) {
  if (DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES) return '2000-01-01';
  return form.dueDate &&
    form.dueDate === initial?.dueDate &&
    form.dueDate < today
    ? form.dueDate
    : today;
}
// Presentation only: never project routing, authority, source text or draft data.
export function actionItemRowProjection(summary, ...candidates) {
  const validVersion = (value) =>
    typeof value === 'string' && /^[1-9]\d*$/.test(value);
  if (summary.missing || !summary.boardId || !validVersion(summary.version))
    return summary;
  let latest = summary;
  for (const candidate of candidates) {
    if (
      !candidate ||
      candidate.id !== summary.id ||
      candidate.boardId !== summary.boardId ||
      !validVersion(candidate.version)
    )
      continue;
    if (
      validVersion(latest.version) &&
      BigInt(candidate.version) < BigInt(latest.version)
    )
      continue;
    latest = candidate;
  }
  if (latest === summary) return summary;
  return {
    ...summary,
    title: latest.title,
    status: latest.status,
    assignee: latest.assignee,
    dueDate: latest.dueDate,
    version: latest.version,
  };
}
export const isUuid = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function validCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
export function formatActionDate(value, locale) {
  if (!value || !validCalendarDate(value)) return '';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}
export const actionItemOverdue = (item, now) =>
  Boolean(
    item.dueDate &&
    actionItemActive(item) &&
    item.dueDate <
      actionItemToday(
        typeof now === 'string' ? now : '',
        typeof now === 'number' ? now : undefined,
      ),
  );
export function actionItemForm(item) {
  return {
    title: item?.title || '',
    description: item?.description || '',
    assigneeId: item?.assigneeId || '',
    dueDate: item?.dueDate || '',
  };
}
export function actionItemFormError(form, { initial, today } = {}) {
  if (!form.title.trim()) return 'titleRequired';
  if ([...form.title.trim()].length > 200) return 'titleLong';
  if ([...form.description].length > 8000) return 'descriptionLong';
  if (form.title.includes('\0') || form.description.includes('\0'))
    return 'invalidText';
  if (form.dueDate && !validCalendarDate(form.dueDate)) return 'invalidDate';
  if (today) return actionItemDueDateError(form, initial, today);
  return '';
}
export const actionItemPayload = (form) => ({
  title: form.title.trim(),
  description: form.description,
  assigneeId: form.assigneeId || null,
  dueDate: form.dueDate || null,
});
export function actionItemPatch(form, initial) {
  const current = actionItemPayload(form),
    before = actionItemPayload(initial);
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) => value !== before[key]),
  );
}
// The draft's version belongs to the form's original values, never to a newer
// read used to refresh capabilities. Only explicit reconciliation changes it.
export const actionItemDraftConflicts = (baseVersion, item) =>
  Boolean(baseVersion && item && baseVersion !== item.version);
export function actionItemUpdateIntent(
  id,
  baseVersion,
  form,
  initial,
  uncertain,
) {
  return (
    uncertain || {
      operation: 'action-item:update',
      payload: {
        actionItemId: id,
        expectedVersion: baseVersion,
        patch: actionItemPatch(form, initial),
      },
    }
  );
}
export function reapplyActionItemDraft(form, initial, item, uncertain) {
  if (uncertain) return null;
  const latest = actionItemForm(item);
  return {
    baseVersion: item.version,
    initial: latest,
    form: actionItemForm({ ...item, ...actionItemPatch(form, initial) }),
  };
}
export function assigneeLabel(assignee, people = []) {
  if (!assignee) return '';
  const same = people.filter((person) => person?.name === assignee.name);
  return new Set(same.map((person) => person.id)).size > 1
    ? `${assignee.name} · ${assignee.discriminator || assignee.id}`
    : assignee.name;
}
