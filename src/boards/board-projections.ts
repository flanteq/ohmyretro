// Allowlisted internal publications and final viewer projections. Author data
// stays available for server policy and is removed at the anonymous wire boundary.
export function pick<T extends object, K extends keyof T>(
  value: T,
  keys: readonly K[],
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys)
    if (
      Object.prototype.hasOwnProperty.call(value, key) &&
      value[key] !== undefined
    )
      out[key] = value[key];
  return out;
}
const BOARD = [
  'lifecycleGeneration',
  'anonymous',
  'hide_ideas',
  'hide_votes',
  'timer_auto_transition',
  'id',
  'name',
  'created_at',
  'phase',
  'max_likes',
  'is_guest',
  'isGuest',
  'series',
  'continuation',
  'expires_at',
  'board_type',
  'owner_id',
  'owner_name',
  'columns_count',
  'cards_count',
  'members_count',
  'role',
  'timers',
  'actionItemsTotal',
  'actionItemsOpen',
  'actionItemsDone',
  'actionItemCapabilities',
] as const;
const EDIT = ['cardId', 'editId', 'userId', 'name', 'released'] as const;
const REFS = [
  'boardId',
  'cardId',
  'commentId',
  'actionItemId',
  'previousBoardId',
  'seriesId',
] as const;
const ACTION_ITEM = [
  'id',
  'boardId',
  'sourceCardId',
  'title',
  'description',
  'assigneeId',
  'dueDate',
  'status',
  'version',
  'createdAt',
  'updatedAt',
] as const;
export function projectActionItemCore(value: unknown) {
  return fields(value, ACTION_ITEM);
}
export function projectActionItem(value: unknown, viewer = false) {
  const source = record(value);
  return {
    ...fields(value, ACTION_ITEM),
    assignee:
      source.assignee === null || source.assignee === undefined
        ? null
        : fields(source.assignee, ['id', 'name', 'discriminator']),
    ...(viewer
      ? {
          capabilities: fields(source.capabilities, [
            'canEditMetadata',
            'canDelete',
            'allowedStatuses',
          ]),
        }
      : {}),
  };
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('SERVER_ERROR');
  return value as Record<string, unknown>;
}
function fields<const K extends string>(
  value: unknown,
  keys: readonly K[],
): Partial<Record<K, unknown>> | null {
  return value === null ? null : pick(record(value), keys);
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('SERVER_ERROR');
  return value as unknown[];
}
export function projectTimer(value: unknown): unknown {
  return Array.isArray(value)
    ? []
    : fields(value, [
        'board_id',
        'duration_minutes',
        'started_at',
        'is_running',
      ]);
}
export function projectBoard<T extends object>(
  value: T,
): Pick<T, Extract<keyof T, (typeof BOARD)[number]>> {
  const result = pick(
    value,
    BOARD.filter((k) => k in value) as Extract<
      keyof T,
      (typeof BOARD)[number]
    >[],
  );
  if ('series' in result)
    (result as { series: unknown }).series = fields(result.series, [
      'id',
      'name',
    ]);
  if ('continuation' in result)
    (result as { continuation: unknown }).continuation = fields(
      result.continuation,
      ['canContinue', 'unavailableReason'],
    );
  if ('timers' in result)
    (result as { timers: unknown }).timers = projectTimer(result.timers);
  if ('actionItemCapabilities' in result)
    (result as { actionItemCapabilities: unknown }).actionItemCapabilities =
      fields(result.actionItemCapabilities, [
        'canCreate',
        'createUnavailableReason',
      ]);
  return result;
}
export function projectCard(value: unknown) {
  return fields(value, [
    'id',
    'text',
    'column',
    'author',
    'created',
    'likes',
    'comments',
    'children',
    'parent',
  ]);
}
export function projectPlacement(value: unknown) {
  return fields(value, ['id', 'column', 'parent', 'from_parent']);
}
export function projectRegroup(value: unknown) {
  return fields(value, [
    'id',
    'text',
    'column',
    'author',
    'created',
    'likes',
    'comments',
    'children',
    'parent',
    'old_parent',
  ]);
}
export function projectComment(value: unknown) {
  return fields(value, ['id', 'text', 'card', 'author', 'created']);
}
export function projectPresence(value: unknown) {
  return fields(value, ['id', 'name', 'avatarUrl', 'status', 'role']);
}
export function projectEdit<T extends object>(value: T) {
  return pick(
    value,
    EDIT.filter((k) => k in value) as Extract<keyof T, (typeof EDIT)[number]>[],
  );
}

// This context is server-owned. It is never part of a wire envelope or cache key.
export type BoardViewer = { anonymous: boolean; userId: string };
export type OwnCardEdit = { cardId: string; editId: string };
export function projectOwnEdit(value: unknown): OwnCardEdit | null {
  if (value === null) return null;
  const source = record(value);
  if (typeof source.cardId !== 'string' || typeof source.editId !== 'string')
    throw new Error('SERVER_ERROR');
  return { cardId: source.cardId, editId: source.editId };
}
// Only transient event arrays enter this index. Snapshot cache accounting and
// lifetime stay unchanged; preparing a snapshot reads its votes once per viewer.
const eventVoteIndexes = new WeakMap<object, ReadonlySet<string>>();
function anonymousVotes(
  value: unknown,
  viewer: BoardViewer,
  indexVotes = false,
) {
  const likes = list(value);
  const cached = indexVotes ? eventVoteIndexes.get(likes) : undefined;
  if (cached)
    return { likesCount: likes.length, likedByMe: cached.has(viewer.userId) };
  if (!likes.every((id) => typeof id === 'string'))
    throw new Error('SERVER_ERROR');
  if (indexVotes) {
    const ids = new Set(likes);
    eventVoteIndexes.set(likes, ids);
    return { likesCount: likes.length, likedByMe: ids.has(viewer.userId) };
  }
  return { likesCount: likes.length, likedByMe: likes.includes(viewer.userId) };
}
export function projectCardForViewer(
  value: unknown,
  viewer: BoardViewer,
  indexVotes = false,
) {
  if (!viewer.anonymous || value === null) return projectCard(value);
  const source = record(value);
  return {
    ...fields(source, [
      'id',
      'text',
      'column',
      'created',
      'comments',
      'children',
      'parent',
      'old_parent',
    ]),
    ...anonymousVotes(source.likes, viewer, indexVotes),
    isMine: source.author === viewer.userId,
  };
}
export function projectCommentForViewer(value: unknown, viewer: BoardViewer) {
  if (!viewer.anonymous || value === null) return projectComment(value);
  const source = record(value);
  return {
    ...fields(source, ['id', 'text', 'card', 'created']),
    isMine: source.author === viewer.userId,
  };
}
function projectEditForViewer(value: unknown, viewer: BoardViewer) {
  const source = record(value);
  return viewer.anonymous
    ? { cardId: source.cardId, editing: source.released !== true }
    : projectEdit(source);
}

export function projectPresentation(value: unknown) {
  return fields(value, [
    'version',
    'sessionId',
    'targetCardId',
    'leaderLostDeadline',
    'targetGeneration',
    'visitedRootCardIds',
  ]);
}
function projectPresentationHand(value: unknown) {
  return fields(value, [
    'sessionId',
    'version',
    'userId',
    'raised',
    'revision',
    'raisedAt',
  ]);
}
function projectPresentationHands(value: unknown) {
  const source = record(value);
  return {
    ...fields(value, ['sessionId', 'version']),
    entries: list(source.entries).map((entry) =>
      fields(entry, ['userId', 'revision', 'raisedAt']),
    ),
    ownHand: fields(source.ownHand, ['raised', 'revision']),
  };
}
export function projectRefs<T extends object>(value: T) {
  return pick(
    value,
    REFS.filter((k) => k in value) as Extract<keyof T, (typeof REFS)[number]>[],
  );
}

// Keys and values are reachable only while the immutable SQL core (or an
// in-flight response using its arrays) is reachable. Never trust caller flags.
const preparedCommon = new WeakMap<
  object,
  {
    columns: readonly unknown[];
    cards: readonly unknown[];
    comments: readonly unknown[];
    actionItems: readonly unknown[];
  }
>();
export const PREPARED_COMMON_OVERHEAD_BYTES = 256;

export function prepareSnapshotCommon(value: {
  columns: unknown;
  cards: unknown;
  comments: unknown;
  actionItems?: unknown;
}) {
  const clone = (input: unknown): unknown => {
    if (input instanceof Date) return input.toISOString();
    if (Array.isArray(input)) return Object.freeze(input.map(clone));
    if (input && typeof input === 'object')
      return Object.freeze(
        Object.fromEntries(
          Object.entries(input).map(([key, item]) => [key, clone(item)]),
        ),
      );
    return input;
  };
  const common = Object.freeze({
    columns: Object.freeze(
      list(value.columns).map((column) =>
        clone(
          fields(column, [
            'id',
            'board_id',
            'name',
            'style',
            'position',
            'created_at',
          ]),
        ),
      ),
    ),
    cards: Object.freeze(
      list(value.cards).map((card) => clone(projectCard(card))),
    ),
    comments: Object.freeze(
      list(value.comments).map((comment) => clone(projectComment(comment))),
    ),
    actionItems: Object.freeze(
      list(value.actionItems ?? []).map((item) =>
        clone(projectActionItemCore(item)),
      ),
    ),
  });
  preparedCommon.set(common.columns, common);
  return common;
}

export function projectSnapshot(value: unknown, viewer?: BoardViewer) {
  const source = record(value);
  const out = fields(value, [
    'board',
    'columns',
    'cards',
    'comments',
    'actionItems',
    'users',
    'userLikes',
    'boardId',
    'joinRequestId',
    'subscriptionId',
    'epoch',
    'revision',
    'requestId',
    'serverTime',
    'todayUtc',
    'today',
    'timeZone',
    'ownEdit',
    'edits',
    'icebreakers',
    'boardProtocol',
    'presentation',
    'presentationHands',
  ])!;
  if ('presentation' in source)
    out.presentation = projectPresentation(source.presentation);
  if ('presentationHands' in source)
    out.presentationHands = projectPresentationHands(source.presentationHands);
  out.board = projectBoard(record(source.board));
  const common = Array.isArray(source.columns)
    ? preparedCommon.get(source.columns)
    : undefined;
  if (
    !viewer?.anonymous &&
    common &&
    common.cards === source.cards &&
    common.comments === source.comments
  ) {
    out.columns = common.columns;
    out.cards = common.cards;
    out.comments = common.comments;
  } else {
    out.columns = list(source.columns).map((c) =>
      fields(c, ['id', 'board_id', 'name', 'style', 'position', 'created_at']),
    );
    out.cards = list(source.cards).map((card) =>
      viewer ? projectCardForViewer(card, viewer) : projectCard(card),
    );
    out.comments = list(source.comments).map((comment) =>
      viewer
        ? projectCommentForViewer(comment, viewer)
        : projectComment(comment),
    );
  }
  out.users = list(source.users).map(projectPresence);
  out.actionItems = list(source.actionItems ?? []).map((item) =>
    projectActionItem(item, true),
  );
  out.edits = list(source.edits).map((edit) =>
    viewer ? projectEditForViewer(edit, viewer) : projectEdit(record(edit)),
  );
  out.ownEdit = fields(source.ownEdit, ['cardId', 'editId']);
  out.icebreakers = strings(source.icebreakers);
  out.userLikes = count(source.userLikes);
  return out;
}
function strings(value: unknown): string[] {
  const result = list(value);
  if (!result.every((x): x is string => typeof x === 'string'))
    throw new Error('SERVER_ERROR');
  return result;
}
function count(value: unknown): number | string {
  if (
    (typeof value === 'string' && /^[0-9]+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  )
    return value;
  throw new Error('SERVER_ERROR');
}
export function projectEvent(event: string, value: unknown): unknown {
  if (event === 'state:edit:own') return projectOwnEdit(value);
  if (event === 'state:likes:count') return count(value);
  if (event === 'event:icebreakers:renew') return strings(value);
  if (event === 'event:card:grab' || event === 'event:card:release') {
    if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value))
      throw new Error('SERVER_ERROR');
    return value;
  }
  if (event === 'state:timer') return projectTimer(value);
  const source = record(value);
  switch (event) {
    case 'event:board:cue':
      return fields(value, [
        'eventId',
        'lifecycleGeneration',
        'createdAt',
        'expiresAt',
      ]);
    case 'state:presentation':
      return projectPresentation(value);
    case 'state:presentation:hand':
      return projectPresentationHand(value);
    case 'event:presentation:reaction':
      return fields(value, [
        'sessionId',
        'targetGeneration',
        'eventId',
        'actorId',
        'emoji',
        'createdAt',
        'expiresAt',
      ]);
    case 'event:action-item:upsert':
      return projectActionItem(value);
    case 'event:action-item:delete':
      return fields(value, ['id', 'boardId']);
    case 'event:card:create':
      return projectCard(value);
    case 'event:card:update':
      return fields(value, ['id', 'text']);
    case 'event:card:like':
      return fields(value, ['id', 'column', 'likes']);
    case 'event:card:editing':
      return projectEdit(source);
    case 'event:card:delete':
      return {
        card: projectPlacement(source.card),
        affectedChildren: list(source.affectedChildren).map(projectPlacement),
        affectedParent: projectCard(source.affectedParent),
      };
    case 'event:card:move': {
      const extra = record(source.extraData);
      return {
        card: projectPlacement(source.card),
        affectedChildren: list(source.affectedChildren).map(projectPlacement),
        extraData: {
          fromColumn: extra.fromColumn,
          fromParent: projectCard(extra.fromParent),
        },
      };
    }
    case 'event:card:group': {
      const extra = record(source.extraData);
      return {
        card: projectCard(source.card),
        affectedChildren: list(source.affectedChildren).map(projectRegroup),
        extraData: {
          fromParent: projectCard(extra.fromParent),
          toParent: projectCard(extra.toParent),
        },
      };
    }
    case 'event:comment:create':
      return {
        card: projectCard(source.card),
        comment: projectComment(source.comment),
      };
    case 'event:comment:delete':
      return {
        card: projectCard(source.card),
        comment: fields(source.comment, ['id']),
      };
    case 'event:client:join':
    case 'event:client:update':
      return projectPresence(value);
    case 'event:client:left':
      return fields(value, ['id']);
    case 'event:role:set':
      return fields(value, ['client', 'role']);
    case 'event:series:invalidate':
      return fields(value, ['boardId']);
    case 'event:board:delete':
      return fields(value, ['boardId', 'reason', 'lifecycleGeneration']);
    case 'event:board:expired':
      return fields(value, ['code']);
    case 'state:board:visibility':
    case 'state:board:timer-settings':
    case 'state:board:phase':
      return projectBoard(source);
    case 'state:likes:limit':
      return fields(value, ['id', 'max_likes']);
    default:
      throw new Error('SERVER_ERROR');
  }
}

// Input is the allowlisted internal publication, before any socket receives it.
// The same policy covers every nested full entity. Placement/text patches retain
// their existing partial-update semantics.
export function projectEventForViewer(
  event: string,
  value: unknown,
  viewer: BoardViewer,
): unknown {
  if (!viewer.anonymous) return value;
  if (event === 'state:edit:own') return projectOwnEdit(value);
  if (event === 'event:card:create')
    return projectCardForViewer(value, viewer, true);
  if (event === 'event:card:editing')
    return projectEditForViewer(value, viewer);
  if (event === 'event:card:like') {
    const source = record(value);
    return {
      ...fields(source, ['id', 'column']),
      ...anonymousVotes(source.likes, viewer, true),
    };
  }
  if (event === 'event:presentation:reaction')
    return fields(value, [
      'sessionId',
      'targetGeneration',
      'eventId',
      'emoji',
      'createdAt',
      'expiresAt',
    ]);
  if (event === 'event:card:group') {
    const source = record(value),
      extra = record(source.extraData);
    return {
      card: projectCardForViewer(source.card, viewer, true),
      affectedChildren: list(source.affectedChildren).map((card) =>
        projectCardForViewer(card, viewer, true),
      ),
      extraData: {
        fromParent: projectCardForViewer(extra.fromParent, viewer, true),
        toParent: projectCardForViewer(extra.toParent, viewer, true),
      },
    };
  }
  if (event === 'event:card:move') {
    const source = record(value),
      extra = record(source.extraData);
    return {
      card: projectPlacement(source.card),
      affectedChildren: list(source.affectedChildren).map(projectPlacement),
      extraData: {
        fromColumn: extra.fromColumn,
        fromParent: projectCardForViewer(extra.fromParent, viewer, true),
      },
    };
  }
  if (event === 'event:card:delete') {
    const source = record(value);
    return {
      card: projectPlacement(source.card),
      affectedChildren: list(source.affectedChildren).map(projectPlacement),
      affectedParent: projectCardForViewer(source.affectedParent, viewer, true),
    };
  }
  if (event === 'event:comment:create' || event === 'event:comment:delete') {
    const source = record(value);
    return {
      card: projectCardForViewer(source.card, viewer, true),
      comment:
        event === 'event:comment:create'
          ? projectCommentForViewer(source.comment, viewer)
          : fields(source.comment, ['id']),
    };
  }
  return value;
}
