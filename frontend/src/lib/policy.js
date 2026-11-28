import { groupedChild, isMine } from './board-visibility';
export const roleRank = { owner: 3, moderator: 2, participant: 1, readonly: 0 };
export function can(policies, role, phase, userId, action, subject) {
  if (!role || !policies) return false;
  // Global placement grants must not reopen content on a completed board.
  if (
    phase === 'closed' &&
    (action.startsWith('card:') || action.startsWith('comment:'))
  )
    return false;
  if (action === 'comment:create' && groupedChild(subject)) return false;
  if (policies.global?.[action]?.includes(role)) return true;
  const own = isMine(subject, userId);
  const actions = policies.board?.[role] || [];
  const phaseRules = policies.phase?.[phase] || {};
  return (
    ((actions.includes(action) || (own && actions.includes(`${action}:own`))) &&
      (phaseRules[action]?.includes(role) ||
        (own && phaseRules[`${action}:own`]?.includes(role)))) ||
    false
  );
}
export function assignableRoles(actorRole, targetRole, actorId, targetId) {
  if (
    !['owner', 'moderator'].includes(actorRole) ||
    actorId === targetId ||
    targetRole === 'owner' ||
    roleRank[targetRole] >= roleRank[actorRole]
  )
    return [];
  return ['moderator', 'participant', 'readonly'].filter(
    (role) => roleRank[role] < roleRank[actorRole],
  );
}
