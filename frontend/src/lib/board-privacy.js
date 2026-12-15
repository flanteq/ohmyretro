// These are client-side guards for stale state, not a substitute for server
// projection: forbidden identity fields must never arrive over the wire.
const pick = (value, keys) =>
  value && typeof value === 'object'
    ? Object.fromEntries(
        keys
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, value[key]]),
      )
    : value;
const cardFields = [
  'id',
  'text',
  'column',
  'created',
  'parent',
  'children',
  'comments',
  'likesCount',
  'isMine',
  'likedByMe',
  'old_parent',
  'from_parent',
  'groupedChild',
];
export const anonymousCard = (value) => pick(value, cardFields);
export const anonymousComment = (value) =>
  pick(value, ['id', 'text', 'card', 'created', 'isMine']);
export const ownEdit = (value) =>
  value &&
  typeof value.cardId === 'string' &&
  value.cardId &&
  typeof value.editId === 'string' &&
  value.editId
    ? pick(value, ['cardId', 'editId'])
    : null;
export const anonymousEdit = (value) => pick(value, ['cardId', 'editing']);
export const anonymousReaction = (value) =>
  pick(value, [
    'eventId',
    'sessionId',
    'targetGeneration',
    'emoji',
    'createdAt',
    'expiresAt',
  ]);
// An inherited task can originate from an anonymous ancestor. Only personal
// detail reads also use the source column's name and color in the preview.
export const sourceItem = (item) =>
  item?.sourceCard
    ? { ...item, sourceCard: pick(item.sourceCard, ['id', 'text']) }
    : item;
export const personalSourceItem = (item) =>
  item?.sourceCard
    ? {
        ...item,
        sourceCard: pick(item.sourceCard, [
          'id',
          'text',
          'columnName',
          'columnColor',
        ]),
      }
    : item;
export function sourceRead(value) {
  if (!value) return value;
  return {
    ...value,
    ...(value.actionItem ? { actionItem: sourceItem(value.actionItem) } : {}),
    ...(value.value ? { value: sourceItem(value.value) } : {}),
    ...(Array.isArray(value.items)
      ? { items: value.items.map(sourceItem) }
      : {}),
    ...(value.sections
      ? {
          sections: Object.fromEntries(
            Object.entries(value.sections).map(([key, section]) => [
              key,
              { ...section, items: section.items.map(sourceItem) },
            ]),
          ),
        }
      : {}),
  };
}

export function anonymousSnapshot(snapshot) {
  const actionItems = (snapshot.actionItems || []).map(sourceItem);
  if (!snapshot?.board?.anonymous) return { ...snapshot, actionItems };
  return {
    ...snapshot,
    cards: (snapshot.cards || []).map(anonymousCard),
    comments: (snapshot.comments || []).map(anonymousComment),
    edits: (snapshot.edits || []).map(anonymousEdit),
    ownEdit: ownEdit(snapshot.ownEdit),
    actionItems,
  };
}

export function anonymousChange(event, payload) {
  if (!payload) return payload;
  if (event === 'state:edit:own') return ownEdit(payload);
  if (event === 'event:card:editing') return anonymousEdit(payload);
  if (
    ['event:card:create', 'event:card:update', 'event:card:like'].includes(
      event,
    )
  )
    return anonymousCard(payload);
  if (
    ['event:card:move', 'event:card:group', 'event:card:delete'].includes(event)
  )
    return {
      ...(payload.card ? { card: anonymousCard(payload.card) } : {}),
      ...(payload.affectedChildren
        ? { affectedChildren: payload.affectedChildren.map(anonymousCard) }
        : {}),
      ...(payload.affectedParent
        ? { affectedParent: anonymousCard(payload.affectedParent) }
        : {}),
      ...(payload.extraData
        ? {
            extraData: {
              ...(payload.extraData.fromParent
                ? { fromParent: anonymousCard(payload.extraData.fromParent) }
                : {}),
              ...(payload.extraData.toParent
                ? { toParent: anonymousCard(payload.extraData.toParent) }
                : {}),
            },
          }
        : {}),
    };
  if (['event:comment:create', 'event:comment:delete'].includes(event))
    return {
      card: anonymousCard(payload.card),
      comment: anonymousComment(payload.comment),
    };
  return payload;
}

export function anonymousFrame(frame, anonymous) {
  if (!Array.isArray(frame?.changes)) return frame;
  return {
    ...frame,
    changes: frame.changes.map(({ event, payload }) => ({
      event,
      // Self fields also identify projected payloads received before the first
      // snapshot. Ordinary board DTOs keep their existing wire shape.
      payload:
        event === 'event:action-item:upsert'
          ? sourceItem(payload)
          : anonymous ||
              event === 'state:edit:own' ||
              typeof payload?.isMine === 'boolean' ||
              typeof payload?.likedByMe === 'boolean' ||
              typeof payload?.editing === 'boolean' ||
              typeof payload?.card?.isMine === 'boolean' ||
              typeof payload?.comment?.isMine === 'boolean'
            ? anonymousChange(event, payload)
            : payload,
    })),
  };
}
