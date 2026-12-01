import { COLUMN_COLORS } from '../columns/column-colors';
import { BOARD_PROTOCOL } from '../boards/board-protocol';

export type Issue = { field: string; code: string; max?: number };
export class InputError extends Error {
  readonly details: { issues: Issue[] };
  constructor(
    code = 'VALIDATION_ERROR',
    field = 'body',
    issue = 'INVALID_TYPE',
    max?: number,
  ) {
    super(code);
    this.details = {
      issues: [{ field, code: issue, ...(max === undefined ? {} : { max }) }],
    };
  }
}
export function object(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new InputError();
}
export function uuid(value: unknown, field: string) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_UUID');
}
export function text(
  value: unknown,
  field: string,
  max: number,
  empty = 'VALIDATION_ERROR',
  long = 'VALIDATION_ERROR',
  name = false,
) {
  if (typeof value !== 'string')
    throw new InputError(empty, field, 'INVALID_TYPE');
  if (value.includes('\0'))
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_VALUE');
  if ((name ? value.trim() : value).length > max)
    throw new InputError(long, field, 'TEXT_TOO_LONG', max);
  if (!value.trim()) throw new InputError(empty, field, 'REQUIRED');
}
export function integer(
  value: unknown,
  field: string,
  min: number,
  max: number,
  code = 'VALIDATION_ERROR',
) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new InputError(code, field, 'OUT_OF_RANGE', max);
}
export function page(value: unknown, field: string) {
  if (value === undefined) return 1;
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]*$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw new InputError(
      'VALIDATION_ERROR',
      field,
      'OUT_OF_RANGE',
      Number.MAX_SAFE_INTEGER,
    );
  return Number(value);
}
export function password(value: unknown, fresh: boolean) {
  if (fresh && (value === undefined || value === null || value === '')) return;
  if (typeof value !== 'string')
    throw new InputError('VALIDATION_ERROR', 'password', 'INVALID_TYPE');
  if (fresh && (value.includes('\0') || !value.trim()))
    throw new InputError('VALIDATION_ERROR', 'password', 'INVALID_VALUE');
  if (fresh && Buffer.byteLength(value, 'utf8') > 72)
    throw new InputError(
      'BOARD_PASSWORD_TOO_LONG',
      'password',
      'TEXT_TOO_LONG',
      72,
    );
}
export function optionalBoolean(value: unknown, field: string) {
  if (value !== undefined && typeof value !== 'boolean')
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_TYPE');
}
export function rejectAnonymousUpdate(value: unknown) {
  object(value);
  if (Object.prototype.hasOwnProperty.call(value, 'anonymous'))
    throw new InputError('VALIDATION_ERROR', 'anonymous', 'IMMUTABLE');
}
export function boardCreate(value: {
  name: string;
  columns: string[];
  column_names: string[];
  column_colors?: string[];
  password?: string | null;
  hide_ideas?: boolean;
  hide_votes?: boolean;
  anonymous?: boolean;
}) {
  optionalBoolean(value.anonymous, 'anonymous');
  optionalBoolean(value.hide_ideas, 'hide_ideas');
  optionalBoolean(value.hide_votes, 'hide_votes');
  text(
    value.name,
    'board_name',
    150,
    'BOARD_EMPTY_NAME',
    'VALIDATION_ERROR',
    true,
  );
  if (
    !Array.isArray(value.columns) ||
    value.columns.length < 2 ||
    value.columns.length > 5 ||
    new Set(value.columns).size !== value.columns.length ||
    value.columns.some((x) => typeof x !== 'string' || !/^[0-4]$/.test(x))
  )
    throw new InputError('BOARD_TOO_LESS_COLUMNS', 'columns', 'INVALID_VALUE');
  if (!Array.isArray(value.column_names) || value.column_names.length > 5)
    throw new InputError(
      'BOARD_NOT_ALL_COLUMN_NAMES',
      'column_names',
      'INVALID_VALUE',
    );
  for (const slot of value.columns)
    text(
      value.column_names[Number(slot)],
      'column_names',
      100,
      'BOARD_NOT_ALL_COLUMN_NAMES',
      'VALIDATION_ERROR',
      true,
    );
  if (
    value.column_colors !== undefined &&
    (!Array.isArray(value.column_colors) ||
      value.column_colors.length > 5 ||
      value.columns.some(
        (slot) =>
          !COLUMN_COLORS.includes(
            value.column_colors![
              Number(slot)
            ] as (typeof COLUMN_COLORS)[number],
          ),
      ))
  )
    throw new InputError(
      'BOARD_INVALID_COLUMN_COLOR',
      'column_colors',
      'INVALID_VALUE',
    );
  password(value.password, true);
}
export function boardShape(event: string, value: unknown) {
  object(value);
  rejectAnonymousUpdate(value);
  if (
    value.expectedLifecycleGeneration !== undefined &&
    (typeof value.expectedLifecycleGeneration !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(value.expectedLifecycleGeneration) ||
      BigInt(value.expectedLifecycleGeneration) > 9223372036854775807n)
  )
    throw new InputError(
      'VALIDATION_ERROR',
      'expectedLifecycleGeneration',
      'INVALID_VALUE',
    );
  uuid(value.boardId, 'boardId');
  uuid(value.joinRequestId, 'joinRequestId');
  if (event.startsWith('board:')) uuid(value.requestId, 'requestId');
  if (event === 'board:cue') {
    const allowed = new Set([
      'boardId',
      'joinRequestId',
      'requestId',
      'expectedLifecycleGeneration',
      'epoch',
      'commandId',
      'issuedAt',
    ]);
    for (const key of Object.keys(value))
      if (!allowed.has(key))
        throw new InputError('VALIDATION_ERROR', key, 'UNKNOWN_FIELD');
    uuid(value.epoch, 'epoch');
    if (typeof value.expectedLifecycleGeneration !== 'string')
      throw new InputError();
  }
  if (event === 'board:join') {
    if (value.boardProtocol !== BOARD_PROTOCOL)
      throw new InputError(
        'PROTOCOL_MISMATCH',
        'boardProtocol',
        'INVALID_VALUE',
      );
    if (
      typeof value.admissionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.admissionId,
      ) ||
      !['enter', 'resume'].includes(value.admissionMode as string)
    )
      throw new InputError(
        'PROTOCOL_MISMATCH',
        'admissionId',
        'INVALID_ADMISSION',
      );
  }
  if (event.startsWith('presentation:')) {
    const businessFields: Record<string, string[]> = {
      'presentation:start': ['targetCardId', 'expectedVersion'],
      'presentation:stop': ['sessionId', 'expectedTargetGeneration'],
      'presentation:switch': [
        'sessionId',
        'expectedTargetGeneration',
        'targetCardId',
      ],
      'presentation:reaction': [
        'sessionId',
        'expectedTargetGeneration',
        'emoji',
      ],
      'presentation:hand:set': ['sessionId', 'raised', 'expectedHandRevision'],
      'presentation:hand:lower': [
        'sessionId',
        'userId',
        'expectedHandRevision',
      ],
    };
    const allowed = new Set([
      'boardId',
      'joinRequestId',
      'commandId',
      'issuedAt',
      'expectedLifecycleGeneration',
      'epoch',
      ...(businessFields[event] ?? []),
    ]);
    for (const key of Object.keys(value))
      if (!allowed.has(key))
        throw new InputError('VALIDATION_ERROR', key, 'UNKNOWN_FIELD');
    uuid(value.epoch, 'epoch');
    if (event === 'presentation:start') {
      uuid(value.targetCardId, 'targetCardId');
      integer(
        value.expectedVersion,
        'expectedVersion',
        0,
        Number.MAX_SAFE_INTEGER,
      );
    } else {
      uuid(value.sessionId, 'sessionId');
      if (
        [
          'presentation:stop',
          'presentation:switch',
          'presentation:reaction',
        ].includes(event)
      )
        integer(
          value.expectedTargetGeneration,
          'expectedTargetGeneration',
          1,
          Number.MAX_SAFE_INTEGER,
        );
      if (event === 'presentation:switch')
        uuid(value.targetCardId, 'targetCardId');
      if (
        event === 'presentation:hand:set' ||
        event === 'presentation:hand:lower'
      ) {
        if (
          event === 'presentation:hand:lower' ||
          value.expectedHandRevision !== null
        )
          uuid(value.expectedHandRevision, 'expectedHandRevision');
        if (event === 'presentation:hand:lower') uuid(value.userId, 'userId');
        else if (typeof value.raised !== 'boolean')
          throw new InputError('VALIDATION_ERROR', 'raised');
      }
      if (
        event === 'presentation:reaction' &&
        ![
          'like',
          'dislike',
          'heart',
          'angry',
          'celebrate',
          'clap',
          'think',
        ].includes(value.emoji as string)
      )
        throw new InputError('VALIDATION_ERROR', 'emoji', 'INVALID_VALUE');
    }
  }
  const fields =
    event.startsWith('card:') || event.startsWith('comment:') ? ['cardId'] : [];
  if (event === 'card:create') fields.splice(0, 1, 'columnId');
  if (event === 'comment:delete') fields.push('commentId');
  if (event === 'card:move' || event === 'card:group')
    fields.push('fromColumn', 'toColumn');
  if (event === 'card:group') fields.push('toCard');
  if (event === 'role:set') fields.push('userId');
  if (event.startsWith('card:edit:') && event !== 'card:edit:start')
    fields.push('editId');
  for (const field of fields) uuid(value[field], field);
  if (event === 'board:progress') {
    uuid(value.subscriptionId, 'subscriptionId');
    if (value.known !== undefined) {
      object(value.known);
      uuid(value.known.epoch, 'known.epoch');
      integer(
        value.known.revision,
        'known.revision',
        0,
        Number.MAX_SAFE_INTEGER,
      );
    }
  }
}
export function boardSemantic(event: string, value: Record<string, unknown>) {
  if (
    event === 'timer:auto-transition:set' &&
    typeof value.enabled !== 'boolean'
  )
    throw new InputError('VALIDATION_ERROR', 'enabled', 'INVALID_TYPE');
  if (event === 'visibility:set') {
    if (!['ideas', 'votes'].includes(value.mode as string))
      throw new InputError('VALIDATION_ERROR', 'mode', 'INVALID_VALUE');
    if (typeof value.hidden !== 'boolean')
      throw new InputError('VALIDATION_ERROR', 'hidden', 'INVALID_TYPE');
  }
  if (event === 'card:create' || event === 'card:edit:save')
    text(value.text, 'text', 8000, 'CARD_EMPTY_TEXT', 'CARD_TEXT_TOO_LONG');
  if (event === 'comment:create')
    text(
      value.text,
      'text',
      4000,
      'COMMENT_EMPTY_TEXT',
      'COMMENT_TEXT_TOO_LONG',
    );
  if (event === 'timer:start')
    integer(value.minutes, 'minutes', 1, 240, 'TIMER_INVALID_DURATION');
  if (event === 'likes:limit')
    integer(value.limit, 'limit', 0, 1000, 'LIKES_INVALID_LIMIT');
  if (event === 'card:like' && typeof value.liked !== 'boolean')
    throw new InputError('PROTOCOL_MISMATCH', 'liked', 'INVALID_TYPE');
  if (
    event === 'role:set' &&
    !['moderator', 'participant', 'readonly'].includes(value.role as string)
  )
    throw new InputError('ROLE_SET_MODERATOR_DENIED', 'role', 'INVALID_VALUE');
  if (
    event === 'phase:set' &&
    !['created', 'brainstorm', 'voting', 'discussion', 'closed'].includes(
      value.targetPhase as string,
    )
  )
    throw new InputError(
      'PHASE_INVALID_TARGET',
      'targetPhase',
      'INVALID_VALUE',
    );
}
