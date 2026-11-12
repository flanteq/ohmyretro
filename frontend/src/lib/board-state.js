export function replaceById(items, patch) {
  patch = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  const index = items.findIndex((item) => item.id === patch.id);
  if (index < 0) items.push(patch);
  else items[index] = { ...items[index], ...patch };
}
export function applyBoardEvent(state, event, payload) {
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
  if (event === 'state:board:phase') {
    state.board.phase = payload.phase;
    if ('timers' in payload) state.board.timers = payload.timers;
  }
  if (event === 'event:icebreakers:renew') state.icebreakers = payload;
}
export const boardEvents = [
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
