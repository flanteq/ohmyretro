import { emptyPresentationHands, isPresentationId } from './presentation-state';
import { visibilityFields } from './board-visibility';
export const emptyPresentation = () => ({
  version: 0,
  sessionId: null,
  targetCardId: null,
  leaderLostDeadline: null,
  targetGeneration: null,
  visitedRootCardIds: [],
});
export function validPresentation(value) {
  if (!value || !Number.isSafeInteger(value.version) || value.version < 0)
    return false;
  if (
    !Array.isArray(value.visitedRootCardIds) ||
    value.visitedRootCardIds.length > 10000 ||
    !value.visitedRootCardIds.every(isPresentationId) ||
    new Set(value.visitedRootCardIds).size !== value.visitedRootCardIds.length
  )
    return false;
  if (value.sessionId === null)
    return (
      value.targetCardId === null &&
      value.leaderLostDeadline === null &&
      value.targetGeneration === null &&
      !value.visitedRootCardIds.length
    );
  const id = (item) =>
    typeof item === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      item,
    );
  return (
    Number.isSafeInteger(value.targetGeneration) &&
    value.targetGeneration > 0 &&
    value.visitedRootCardIds.includes(value.targetCardId) &&
    id(value.sessionId) &&
    id(value.targetCardId) &&
    (value.leaderLostDeadline === null ||
      (Number.isSafeInteger(value.leaderLostDeadline) &&
        value.leaderLostDeadline > 0))
  );
}
export function replaceById(items, patch) {
  patch = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  const index = items.findIndex((item) => item.id === patch.id);
  if (index < 0) items.push(patch);
  else items[index] = { ...items[index], ...patch };
}
export function applyBoardEvent(state, event, payload) {
  if (event === 'state:presentation' && validPresentation(payload)) {
    if (
      state.presentation?.sessionId !== payload.sessionId ||
      !payload.sessionId
    )
      state.presentationHands = emptyPresentationHands(payload.sessionId);
    state.presentation = {
      ...payload,
      visitedRootCardIds: [...payload.visitedRootCardIds],
    };
  }
  if (event === 'event:action-item:delete') {
    state.actionItems = (state.actionItems || []).filter(
      (item) => item.id !== payload.id,
    );
    state.actionItemDeletion = {
      id: payload.id,
      epoch: (state.actionItemDeletion?.epoch || 0) + 1,
    };
  }
  if (event === 'event:action-item:upsert') {
    const item = { ...payload };
    delete item.capabilities;
    const items = state.actionItems || (state.actionItems = []);
    const index = items.findIndex((entry) => entry.id === item.id);
    if (index < 0) items.push(item);
    else items[index] = item;
  }
  if (['event:role:set', 'state:board:phase'].includes(event)) {
    state.actionItemAuthority = (state.actionItemAuthority || 0) + 1;
    for (const item of state.actionItems || []) delete item.capabilities;
    delete state.board.actionItemCapabilities;
    delete state.board.continuation;
  }
  const updateCard = (card) => card && replaceById(state.cards, card);
  if (event === 'event:card:create') updateCard(payload);
  if (event === 'event:card:like') updateCard(payload);
  if (event === 'event:card:update') updateCard(payload);
  if (event === 'event:card:editing') {
    state.edits = (state.edits || []).filter(
      (edit) =>
        edit.cardId !== payload.cardId ||
        (payload.released && edit.editId !== payload.editId),
    );
    if (!payload.released) state.edits.push(payload);
  }
  if (event === 'event:card:delete') {
    state.cards = state.cards.filter((card) => card.id !== payload.card.id);
    state.comments = state.comments.filter(
      (comment) => comment.card !== payload.card.id,
    );
    payload.affectedChildren?.forEach(updateCard);
    updateCard(payload.affectedParent);
  }
  if (event === 'event:card:move') {
    updateCard(payload.card);
    payload.affectedChildren?.forEach(updateCard);
    updateCard(payload.extraData?.fromParent);
  }
  if (event === 'event:card:group') {
    updateCard(payload.card);
    payload.affectedChildren?.forEach(updateCard);
    updateCard(payload.extraData?.fromParent);
    updateCard(payload.extraData?.toParent);
  }
  if (event === 'event:comment:create') {
    updateCard({ id: payload.card.id, comments: payload.card.comments });
    replaceById(state.comments, payload.comment);
  }
  if (event === 'event:comment:delete') {
    updateCard({ id: payload.card.id, comments: payload.card.comments });
    state.comments = state.comments.filter(
      (comment) => comment.id !== payload.comment.id,
    );
  }
  if (event === 'event:client:join')
    replaceById(state.users, { ...payload, status: 'online' });
  if (event === 'event:client:left') {
    const user = state.users.find((user) => user.id === payload.id);
    if (user) user.status = 'offline';
  }
  if (event === 'event:client:update') replaceById(state.users, payload);
  if (event === 'event:role:set') {
    const user = state.users.find((user) => user.id === payload.client);
    if (user) user.role = payload.role;
  }
  if (event === 'state:timer') state.board.timers = payload;
  if (event === 'state:likes:limit') state.board.max_likes = payload.max_likes;
  if (['state:board:visibility', 'state:board:phase'].includes(event))
    for (const key of visibilityFields)
      if (typeof payload[key] === 'boolean') state.board[key] = payload[key];
  if (event === 'state:board:phase') {
    state.board.phase = payload.phase;
    if ('timers' in payload) state.board.timers = payload.timers;
  }
  if (event === 'event:icebreakers:renew') state.icebreakers = payload;
}
export const boardEvents = [
  'state:presentation',
  'state:presentation:hand',
  'event:action-item:delete',
  'event:action-item:upsert',
  'event:card:update',
  'event:card:editing',
  'event:card:create',
  'event:card:like',
  'event:card:delete',
  'event:card:move',
  'event:card:group',
  'event:comment:create',
  'event:comment:delete',
  'event:client:join',
  'event:client:left',
  'event:client:update',
  'event:role:set',
  'state:timer',
  'state:likes:limit',
  'state:board:visibility',
  'state:board:phase',
  'event:icebreakers:renew',
];
export function sortCards(cards, rule) {
  return [...cards].sort(
    (a, b) =>
      (rule === 'like'
        ? (b.likes?.length || 0) - (a.likes?.length || 0)
        : rule === 'comments'
          ? Number(b.comments || 0) - Number(a.comments || 0)
          : 0) ||
      new Date(a.created) - new Date(b.created) ||
      a.id.localeCompare(b.id),
  );
}
