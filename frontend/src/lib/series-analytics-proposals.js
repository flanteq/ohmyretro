export function groupAnalyticsProposals(proposals) {
  const groups = new Map();
  const recurringTopicIds = new Set();
  for (const item of proposals) {
    if (item.kind === 'match') {
      groups.set('match-' + item.id, { match: item });
      for (const choice of item.choices)
        if (
          choice.kind === 'existing' &&
          choice.hasRecurrence &&
          choice.topicId
        )
          recurringTopicIds.add(choice.topicId);
    } else if (item.kind === 'recurrence') {
      recurringTopicIds.add(item.topicId);
      if (!groups.has(item.topicId))
        groups.set(item.topicId, { proposals: [] });
      groups.get(item.topicId).proposals.push(item);
    }
  }
  return { groups, recurringTopicIds };
}
