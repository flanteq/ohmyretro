import { createHash } from 'node:crypto';
import type { AnalyticsSourceSnapshot } from './source';

export class AnalyticsReviewError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export type ModerationAction =
  | { kind: 'edit'; topicId: string; title: string; observation: string }
  | { kind: 'resolve' | 'reopen'; topicId: string }
  | { kind: 'exclude' | 'restore'; topicId: string; cardId: string }
  | {
      kind: 'decide_match';
      proposalId: string;
      choiceId: string | null;
      resolutionDecision?: 'keep' | 'reopen';
    }
  | {
      kind: 'decide_recurrence';
      proposalId: string;
      decision: 'confirm' | 'dismiss';
    }
  | {
      kind: 'decide_recurrence_card';
      proposalId: string;
      cardId: string;
      decision: 'exclude' | 'include' | 'confirm';
    };

export type TopicState = {
  status: 'open' | 'resolved';
  resolutionId: string | null;
  resolvedAt: string | null;
  reopenedAt: string | null;
};

export type TopicMember = {
  boardId: string;
  cardId: string;
  versionDigest: string;
};

export type KnownMember = TopicMember & TopicState & { topicId: string };
export type DismissedEvidence = TopicMember & {
  topicId: string;
  resolutionId: string;
};

export type RecurrenceCard = DismissedEvidence & {
  decision: 'pending' | 'include' | 'confirm' | 'exclude' | 'dismiss';
};

export function analyticsCardVersion(
  columnId: string,
  columnName: string | undefined,
  parentId: string | null,
  text: string,
) {
  return createHash('sha256')
    .update(JSON.stringify([columnId, columnName, parentId, text]))
    .digest('hex');
}

export function snapshotMembers(snapshot: AnalyticsSourceSnapshot) {
  return new Map(
    snapshot.meetings.flatMap((meeting) => {
      const columns = new Map(
        meeting.columns.map(({ id, name }) => [id, name]),
      );
      return meeting.cards.map(
        ({ id, columnId, parentId, text }) =>
          [
            id.toLowerCase(),
            {
              boardId: meeting.id,
              cardId: id,
              versionDigest: analyticsCardVersion(
                columnId,
                columns.get(columnId),
                parentId,
                text,
              ),
            },
          ] as const,
      );
    }),
  );
}

export type TopicExclusion = { topicId: string; cardId: string };
