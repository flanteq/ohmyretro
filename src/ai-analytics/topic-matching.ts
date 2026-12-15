import type { AnalyticsTopicScope } from './clustering';
import type { AnalyticsJobReport, CalculatedTopic } from './jobs';
import {
  snapshotMembers,
  type DismissedEvidence,
  type KnownMember,
  type RecurrenceCard,
  type TopicState,
} from './review';
import type { AnalyticsSourceSnapshot } from './source';
import { analyticsTopicMembership, type AnalyticsTopic } from './topics';

type Exclusion = { topicId: string; cardId: string };
type TopicGroups = {
  groups: string[][];
  byTopic: Map<string, string[][]>;
};
type ExistingTopicScope = AnalyticsTopicScope & {
  state: TopicState;
  pending: ReadonlySet<string>;
  reviewed: ReadonlySet<string>;
};
type ReportProposal = NonNullable<AnalyticsJobReport['proposals']>[number];
type ReportChoice = Extract<
  ReportProposal,
  { kind: 'match' }
>['choices'][number];

export function analyticsTopicScopes(
  snapshot: AnalyticsSourceSnapshot,
  known: readonly KnownMember[],
  exclusions: readonly Exclusion[],
  dismissed: readonly DismissedEvidence[],
  recurrenceCards: readonly RecurrenceCard[] = [],
): ExistingTopicScope[] {
  const versions = snapshotMembers(snapshot);
  const byTopic = new Map<
    string,
    {
      topicId: string;
      state: TopicState;
      anchors: Set<string>;
      excluded: Set<string>;
      pending: Set<string>;
      reviewed: Set<string>;
    }
  >();
  for (const { topicId, cardId, boardId, versionDigest, ...state } of known) {
    const current = versions.get(cardId);
    if (current?.boardId !== boardId || current.versionDigest !== versionDigest)
      continue;
    const entry = byTopic.get(topicId) ?? {
      topicId,
      state,
      anchors: new Set<string>(),
      excluded: new Set<string>(),
      pending: new Set<string>(),
      reviewed: new Set<string>(),
    };
    entry.anchors.add(cardId);
    byTopic.set(topicId, entry);
  }
  for (const { topicId, cardId } of exclusions) {
    const entry = byTopic.get(topicId);
    if (entry && versions.has(cardId)) entry.excluded.add(cardId);
  }
  for (const { topicId, cardId, resolutionId } of dismissed) {
    const entry = byTopic.get(topicId);
    if (
      entry?.state.status === 'resolved' &&
      entry.state.resolutionId === resolutionId &&
      versions.has(cardId)
    )
      entry.excluded.add(cardId);
  }
  for (const card of recurrenceCards) {
    const entry = byTopic.get(card.topicId);
    const current = versions.get(card.cardId);
    if (
      !entry ||
      entry.state.resolutionId !== card.resolutionId ||
      current?.boardId !== card.boardId ||
      current.versionDigest !== card.versionDigest
    )
      continue;
    if (card.decision === 'pending') entry.pending.add(card.cardId);
    else {
      entry.reviewed.add(card.cardId);
      if (card.decision === 'dismiss') entry.excluded.add(card.cardId);
    }
  }
  for (const entry of byTopic.values()) {
    for (const cardId of entry.excluded) entry.anchors.delete(cardId);
  }
  return [...byTopic.values()].filter(({ anchors }) => anchors.size);
}

type Membership = AnalyticsTopic & { topicId?: string };
type SourceCard = { boardId: string; createdAt: string };
type Variant = {
  topic: Membership;
  anchorMeetings: number;
  excludedHistoricalLink?: boolean;
};

function factTopic(
  topic: Membership,
  cards: ReadonlyMap<string, SourceCard>,
): CalculatedTopic & { cardIds: readonly string[] } {
  const sources = new Map<string, string>();
  for (const cardId of topic.cardIds) {
    const { boardId } = cards.get(cardId)!;
    if (!sources.has(boardId)) sources.set(boardId, cardId);
    if (sources.size === 6) break;
  }
  return {
    title: '',
    observation: '',
    textStale: true,
    meetings: topic.meetings,
    sources: [...sources].map(([boardId, cardId]) => ({ boardId, cardId })),
    cardIds: topic.cardIds,
  };
}

function overlappingVariants(variants: readonly Variant[]) {
  const parent = variants.map((_, index) => index);
  const byCard = new Map<string, number>();
  function root(index: number) {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  }
  for (const [index, { topic }] of variants.entries()) {
    for (const id of topic.cardIds) {
      const previous = byCard.get(id);
      if (previous === undefined) byCard.set(id, index);
      else parent[root(index)] = root(previous);
    }
  }
  const components = new Map<number, Variant[]>();
  for (const [index, variant] of variants.entries()) {
    const key = root(index);
    const group = components.get(key) ?? [];
    group.push(variant);
    components.set(key, group);
  }
  return components.values();
}

/** Use masked memberships for existing identities and the ordinary groups for new ones. */
export function planAnalyticsTopics(
  snapshot: AnalyticsSourceSnapshot,
  { groups, byTopic }: TopicGroups,
  scopes: readonly ExistingTopicScope[],
  exclusions: readonly Exclusion[],
  recurrenceCards: readonly RecurrenceCard[] = [],
) {
  const cards = new Map<string, SourceCard>(
    snapshot.meetings.flatMap(({ id, cards }) =>
      cards.map(
        ({ id: cardId, createdAt }) =>
          [cardId, { boardId: id, createdAt }] as const,
      ),
    ),
  );
  const byId = new Map(scopes.map((scope) => [scope.topicId, scope]));
  const anchors = new Set(scopes.flatMap((scope) => [...scope.anchors]));
  const excludedIds = new Set(exclusions.map(({ cardId }) => cardId));
  for (const { cardId, decision } of recurrenceCards) {
    if (decision === 'pending') excludedIds.add(cardId);
  }
  const variants: Variant[] = [];
  const raw = analyticsTopicMembership(snapshot, groups);
  const rawByCard = new Map(
    raw.flatMap((topic) => topic.cardIds.map((id) => [id, topic] as const)),
  );
  for (const topic of raw) {
    if (
      topic.meetings.length >= 2 &&
      !topic.cardIds.some((id) => anchors.has(id))
    )
      variants.push({
        topic,
        anchorMeetings: 0,
        excludedHistoricalLink: topic.cardIds.some((id) => excludedIds.has(id)),
      });
  }
  const candidateCount = new Map<string, number>();
  const scopedGroups = [...byTopic].flatMap(([topicId, sets]) =>
    sets.map((set) => ({ topicId, set })),
  );
  const scopedMembership = analyticsTopicMembership(
    snapshot,
    scopedGroups.map(({ set }) => set),
  );
  for (const [index, topic] of scopedMembership.entries()) {
    const { topicId } = scopedGroups[index];
    const scope = byId.get(topicId)!;
    if (
      topic.meetings.length < 2 &&
      !recurrenceEvidence(topic.cardIds, scope, cards).length
    )
      continue;
    candidateCount.set(topicId, (candidateCount.get(topicId) ?? 0) + 1);
    const anchorMeetings = new Set(
      topic.cardIds
        .filter((id) => scope.anchors.has(id))
        .map((id) => cards.get(id)!.boardId),
    ).size;
    variants.push({ topic: { ...topic, topicId }, anchorMeetings });
  }

  const ordinary: Membership[] = [];
  const proposals: ReportProposal[] = [];
  for (const alternatives of overlappingVariants(variants)) {
    const [only] = alternatives;
    const { topicId } = only.topic;
    if (alternatives.length === 1 && !topicId && !only.excludedHistoricalLink) {
      ordinary.push(only.topic);
      continue;
    }
    if (
      alternatives.length === 1 &&
      topicId &&
      candidateCount.get(topicId) === 1
    ) {
      const scope = byId.get(topicId)!;
      const { state } = scope;
      const evidence = recurrenceEvidence(only.topic.cardIds, scope, cards);
      if (evidence.length && state.resolutionId) {
        const prior = withoutEvidence(snapshot, only.topic, evidence);
        if (prior.meetings.length >= 2) ordinary.push(prior);
        proposals.push({
          kind: 'recurrence',
          topicId,
          resolutionId: state.resolutionId,
          evidenceCardIds: evidence,
          ...(only.topic.meetings.length >= 2 && {
            topic: factTopic(only.topic, cards),
          }),
        });
        continue;
      }
      if (only.anchorMeetings >= 2) {
        ordinary.push(only.topic);
        continue;
      }
    }

    const choices: ReportChoice[] = [];
    const newCompositions = new Set<string>();
    for (const { topic } of alternatives) {
      const full = factTopic(topic, cards);
      const key = topic.cardIds.join(',');
      if (topic.meetings.length >= 2 && !newCompositions.has(key)) {
        choices.push({ kind: 'new', topic: full });
        newCompositions.add(key);
      }
      if (!topic.topicId) continue;
      const scope = byId.get(topic.topicId)!;
      const { state } = scope;
      const evidence = recurrenceEvidence(topic.cardIds, scope, cards);
      const retained = evidence.length
        ? withoutEvidence(snapshot, topic, evidence)
        : topic;
      const recurrence =
        evidence.length && state.resolutionId
          ? {
              resolutionId: state.resolutionId,
              evidenceCardIds: evidence,
              ...(topic.meetings.length >= 2 && { topic: full }),
            }
          : undefined;
      if (retained.meetings.length >= 2 || recurrence)
        choices.push({
          kind: 'existing',
          topicId: topic.topicId,
          topic: factTopic(retained, cards),
          ...(recurrence && { recurrence }),
        });
    }
    if (choices.length) {
      const sourceGroups = new Set(
        alternatives.flatMap(({ topic }) =>
          topic.cardIds.map((id) => rawByCard.get(id)!),
        ),
      );
      const [group] = sourceGroups;
      proposals.push({
        kind: 'match',
        group:
          group && sourceGroups.size === 1 ? factTopic(group, cards) : null,
        choices,
      });
    }
  }
  return {
    ordinary,
    proposals,
    topics: ordinary.map((topic) => ({
      ...factTopic(topic, cards),
      ...(topic.topicId && { id: topic.topicId }),
    })),
  };
}

function recurrenceEvidence(
  cardIds: readonly string[],
  { state: { status, resolvedAt }, pending, reviewed }: ExistingTopicScope,
  cards: ReadonlyMap<string, SourceCard>,
) {
  // Both projections are fixed-width UTC timestamps with microseconds.
  return cardIds.filter(
    (id) =>
      !reviewed.has(id) &&
      (pending.has(id) ||
        (status === 'resolved' &&
          resolvedAt &&
          cards.get(id)!.createdAt > resolvedAt)),
  );
}

function withoutEvidence(
  snapshot: AnalyticsSourceSnapshot,
  topic: Membership,
  ids: string[],
) {
  const rejected = new Set(ids);
  const [retained] = analyticsTopicMembership(snapshot, [
    topic.cardIds.filter((id) => !rejected.has(id)),
  ]);
  return { ...retained, topicId: topic.topicId };
}
