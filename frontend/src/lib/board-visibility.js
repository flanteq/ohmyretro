export const visibilityFields = ['hide_ideas', 'hide_votes'];
export const ideasHidden = (board) =>
  ['created', 'brainstorm'].includes(board?.phase) && board.hide_ideas === true;
export const votesHidden = (board) =>
  ['created', 'brainstorm', 'voting'].includes(board?.phase) &&
  board.hide_votes === true;
export const groupedChild = (card) =>
  card?.groupedChild ?? Boolean(card?.parent);
export const isMine = (subject, actorId) =>
  typeof subject?.isMine === 'boolean'
    ? subject.isMine
    : Boolean(actorId && subject?.author === actorId);
export const likedByMe = (card, actorId) =>
  Array.isArray(card?.likes)
    ? card.likes.includes(actorId)
    : card?.likedByMe === true;
export const voteCount = (card) =>
  Array.isArray(card?.likes)
    ? card.likes.length
    : Number.isSafeInteger(card?.likesCount) && card.likesCount >= 0
      ? card.likesCount
      : null;
export const effectiveSort = (rule, board) =>
  rule === 'like' && votesHidden(board) ? 'time' : rule;
export function canConfigureVisibility(board, mode, rawCards, desired) {
  if (!['ideas', 'votes'].includes(mode)) return false;
  if (
    !['created', 'brainstorm', 'voting', 'discussion', 'closed'].includes(
      board?.phase,
    )
  )
    return false;
  const current =
    board[mode === 'ideas' ? 'hide_ideas' : 'hide_votes'] === true;
  const hidden = desired === undefined ? !current : desired;
  if (typeof hidden !== 'boolean') return false;
  // Reveals and noops are independent of the current entity count.
  if (hidden === current || !hidden) return true;
  if (!Array.isArray(rawCards)) return false;
  return mode === 'ideas'
    ? rawCards.length === 0
    : rawCards.every((card) => voteCount(card) === 0);
}

// Blind mode is a visual projection. Full ordinary state remains synchronized
// in memory and is available through API/WS; this is not confidentiality.
export function projectBoardView(state, actorId) {
  const hiddenIdeas = ideasHidden(state.board);
  const hiddenVotes = votesHidden(state.board);
  if (!hiddenIdeas && !hiddenVotes)
    return { cards: state.cards, comments: state.comments, edits: state.edits };
  let cards = hiddenIdeas
    ? state.cards.filter((card) => isMine(card, actorId))
    : state.cards;
  const ids = new Set(cards.map((card) => card.id));
  const comments = hiddenIdeas
    ? state.comments.filter((comment) => ids.has(comment.card))
    : state.comments;
  const edits = hiddenIdeas
    ? state.edits.filter((edit) => ids.has(edit.cardId))
    : state.edits;
  if (hiddenIdeas) {
    const children = new Map();
    for (const card of cards)
      if (card.parent)
        children.set(card.parent, (children.get(card.parent) || 0) + 1);
    cards = cards.map((card) => {
      const visible = {
        ...card,
        groupedChild: Boolean(card.parent),
        parent: ids.has(card.parent) ? card.parent : null,
      };
      for (const key of ['old_parent', 'from_parent'])
        if (visible[key] && !ids.has(visible[key])) delete visible[key];
      if ('children' in visible) visible.children = children.get(card.id) || 0;
      return visible;
    });
  }
  if (hiddenVotes)
    cards = cards.map((card) => ({
      ...card,
      likedByMe: likedByMe(card, actorId),
      likes: null,
      ...(state.board.anonymous ? { likesCount: null } : {}),
    }));
  return { cards, comments, edits };
}
