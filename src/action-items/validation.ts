import { InputError, object, page, uuid } from '../common/runtime-validation';
import { validateCommand } from '../boards/board-command.types';
import {
  ACTION_ITEM_LIMITS,
  ACTION_ITEM_STATUSES,
  ActionItemCommand,
  ActionItemOperation,
  PersonalActionItemDashboardQuery,
  PersonalActionItemQuery,
  PersonalActionItemSectionsQuery,
} from './types';

export function personalActionItemQuery(
  requested?: unknown,
  filter: unknown = 'all',
  sort: unknown = 'retro_date',
): PersonalActionItemQuery {
  if (!['all', 'overdue', 'unfinished'].includes(filter as string))
    throw new InputError('VALIDATION_ERROR', 'filter', 'INVALID_VALUE');
  if (!['retro_date', 'deadline'].includes(sort as string))
    throw new InputError('VALIDATION_ERROR', 'sort', 'INVALID_VALUE');
  return {
    page: Math.min(page(requested, 'page'), 2147483647),
    filter: filter as PersonalActionItemQuery['filter'],
    sort: sort as PersonalActionItemQuery['sort'],
  };
}

export function personalActionItemDashboardQuery(
  input: Record<string, unknown>,
): PersonalActionItemDashboardQuery {
  keys(input, ['view', 'page', 'filter', 'sort']);
  if (input.view !== 'dashboard')
    throw new InputError('VALIDATION_ERROR', 'view', 'INVALID_VALUE');
  const filter = input.filter === undefined ? 'all' : input.filter;
  if (!['all', 'overdue', ...ACTION_ITEM_STATUSES].includes(filter as string))
    throw new InputError('VALIDATION_ERROR', 'filter', 'INVALID_VALUE');
  return {
    ...personalActionItemQuery(
      input.page,
      'all',
      input.sort === undefined ? 'deadline' : input.sort,
    ),
    view: 'dashboard',
    filter: filter as PersonalActionItemDashboardQuery['filter'],
  };
}

export function personalActionItemSectionsQuery(
  input: Record<string, unknown>,
): PersonalActionItemSectionsQuery {
  if (input.view !== 'sections')
    throw new InputError('VALIDATION_ERROR', 'view', 'INVALID_VALUE');
  for (const field of ['page', 'filter'])
    if (input[field] !== undefined)
      throw new InputError('VALIDATION_ERROR', field, 'INVALID_VALUE');
  const tasksFilter =
    input.tasksFilter === undefined ? 'unfinished' : input.tasksFilter;
  if (
    !['unfinished', 'all', ...ACTION_ITEM_STATUSES].includes(
      tasksFilter as never,
    )
  )
    throw new InputError('VALIDATION_ERROR', 'tasksFilter', 'INVALID_VALUE');
  return {
    view: 'sections',
    tasksFilter: tasksFilter as PersonalActionItemSectionsQuery['tasksFilter'],
    sort: personalActionItemQuery(undefined, 'all', input.sort).sort,
    overduePage: Math.min(page(input.overduePage, 'overduePage'), 2147483647),
    tasksPage: Math.min(page(input.tasksPage, 'tasksPage'), 2147483647),
  };
}

function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new InputError();
}
export function revision(
  value: unknown,
  field = 'expectedVersion',
  zero = false,
) {
  if (
    typeof value !== 'string' ||
    !(zero ? /^(0|[1-9][0-9]{0,18})$/ : /^[1-9][0-9]{0,18}$/).test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_VALUE');
}
function date(value: unknown) {
  if (value === null) return;
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000')
  )
    throw new InputError('VALIDATION_ERROR', 'dueDate', 'INVALID_VALUE');
  const parsed = new Date(value + 'T00:00:00Z');
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString() !== value + 'T00:00:00.000Z'
  )
    throw new InputError('VALIDATION_ERROR', 'dueDate', 'INVALID_VALUE');
}
function metadata(value: Record<string, unknown>, create: boolean) {
  for (const key of ['title', 'description'] as const) {
    if (!create && value[key] === undefined) continue;
    if (typeof value[key] !== 'string')
      throw new InputError('VALIDATION_ERROR', key, 'INVALID_TYPE');
    const text = value[key];
    if (
      text.includes('\0') ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
        text,
      )
    )
      throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
    if (key === 'title' && !text.trim())
      throw new InputError('VALIDATION_ERROR', key, 'REQUIRED');
    if (
      Array.from(key === 'title' ? text.trim() : text).length >
      ACTION_ITEM_LIMITS[key]
    )
      throw new InputError(
        'VALIDATION_ERROR',
        key,
        'TEXT_TOO_LONG',
        ACTION_ITEM_LIMITS[key],
      );
  }
  if (value.assigneeId !== undefined && value.assigneeId !== null)
    uuid(value.assigneeId, 'assigneeId');
  if (value.dueDate !== undefined) date(value.dueDate);
}
export function actionItemInput(
  op: ActionItemOperation,
  value: unknown,
): ActionItemCommand {
  object(value);
  const extra =
    op === 'action-item:create'
      ? ['sourceCardId', 'title', 'description', 'assigneeId', 'dueDate']
      : op === 'action-item:update'
        ? ['actionItemId', 'expectedVersion', 'patch']
        : op === 'action-item:delete'
          ? ['actionItemId', 'expectedVersion', 'confirmed']
          : ['actionItemId', 'expectedVersion', 'status'];
  keys(value, [
    'boardId',
    'commandId',
    'issuedAt',
    'expectedLifecycleGeneration',
    'joinRequestId',
    ...extra,
  ]);
  uuid(value.boardId, 'boardId');
  validateCommand(value as ActionItemCommand);
  if (op === 'action-item:create') {
    if (value.sourceCardId !== undefined && value.sourceCardId !== null)
      uuid(value.sourceCardId, 'sourceCardId');
    metadata(value, true);
  } else {
    uuid(value.actionItemId, 'actionItemId');
    revision(value.expectedVersion);
    if (op === 'action-item:update') {
      object(value.patch);
      keys(value.patch, ['title', 'description', 'assigneeId', 'dueDate']);
      if (!Object.keys(value.patch).length) throw new InputError();
      metadata(value.patch, false);
    } else if (op === 'action-item:delete') {
      if (value.confirmed !== true)
        throw new InputError('VALIDATION_ERROR', 'confirmed', 'INVALID_VALUE');
    } else if (!ACTION_ITEM_STATUSES.includes(value.status as never))
      throw new InputError('VALIDATION_ERROR', 'status', 'INVALID_VALUE');
  }
  const canonical = {
    ...value,
    boardId: (value.boardId as string).toLowerCase(),
  } as ActionItemCommand;
  for (const key of ['actionItemId', 'sourceCardId', 'assigneeId'] as const)
    if (typeof canonical[key] === 'string')
      canonical[key] = canonical[key].toLowerCase();
  if (canonical.patch)
    canonical.patch = {
      ...canonical.patch,
      ...(typeof canonical.patch.assigneeId === 'string'
        ? { assigneeId: canonical.patch.assigneeId.toLowerCase() }
        : {}),
    };
  return canonical;
}
