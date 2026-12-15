import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { columnColor } from '../columns/column-colors';
import type {
  AnalyticsJob,
  AnalyticsJobReport,
  AnalyticsReportTopic,
  AnalyticsStoredReport,
  CalculatedRecurrence,
  CalculatedTopic,
} from './jobs';
import {
  analyticsCardVisibleSql,
  combinedCard,
  visibleAnalyticsCards,
  type PublishedCardsCursor,
} from './published-cards';
import {
  ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL,
  ANALYTICS_REPORT_SOURCES_CURRENT_SQL,
} from './report-availability';
import {
  analyticsCardVersion,
  AnalyticsReviewError,
  snapshotMembers,
  type DismissedEvidence,
  type KnownMember,
  type ModerationAction,
  type RecurrenceCard,
  type TopicExclusion,
  type TopicMember,
  type TopicState,
} from './review';
import {
  ANALYTICS_SOURCE_LIMITS,
  type AnalyticsSourceSnapshot,
} from './source';
import { readTopicTasks, type TopicTasksRequest } from './topic-tasks';

type Query = Pick<PoolClient, 'query'>;
type ReportRow = AnalyticsStoredReport & { available: boolean };
type Member = TopicMember & { order: number; createdAt: string };
type Composition = {
  title: string;
  observation: string;
  observationStale: boolean;
  members: Member[];
};
type CheckedTopic = Composition & { topicId: string };
type TopicText = Pick<Composition, 'title' | 'observation'>;
type RetainedMatchText = TopicText & {
  observationStale: boolean;
  members: [cardId: string, boardId: string, versionDigest: string][] | null;
};
type PresentedMember = Pick<Member, 'boardId' | 'cardId' | 'order'>;
type FoundGroup = Pick<Composition, 'title' | 'observation'> & {
  members: PresentedMember[];
};
type MatchChoice = {
  id: string;
  kind: 'existing' | 'new';
  key: string;
  topic: CheckedTopic;
  recurrence?: RecurrenceProposal;
  retainedText?: TopicText;
};
type MatchProposal = {
  id: string;
  kind: 'match';
  signature: string;
  group?: FoundGroup | null;
  choices: MatchChoice[];
};
type RecurrenceProposal = {
  id: string;
  kind: 'recurrence';
  topicId: string;
  resolutionId: string;
  evidence: Member[];
  topic?: CheckedTopic;
};
type Proposal = MatchProposal | RecurrenceProposal;
type AnalyticsPublication = {
  acceptedTopics: CheckedTopic[];
  pending: Proposal[];
};
export type PreparedAnalyticsReport = AnalyticsPublication & {
  jobId: string;
  generationTopics: CheckedTopic[];
};
type Version = { generationId: string | null; revision: string };
type CardRow = {
  boardId: string | null;
  cardId: string;
  order: number | null;
  text: string | null;
};
type RegistryTopic = TopicState & { id: string; title: string | null };

const NOT_FOUND = 'ANALYTICS_MODERATION_NOT_FOUND';
const CHANGED = 'ANALYTICS_MODERATION_CHANGED';
const SOURCE_CHANGED = 'ANALYTICS_MODERATION_SOURCE_CHANGED';
const CONFLICT = 'ANALYTICS_MODERATION_TOPIC_CONFLICT';
const COMPOSITION_UNAVAILABLE = 'ANALYTICS_MODERATION_COMPOSITION_UNAVAILABLE';
const LIMIT = 'ANALYTICS_MODERATION_LIMIT';
const PAGE_SIZE = 50;
const REPORT_LIMIT = 1024 * 1024;
const LEGACY_REPORT_STORAGE_LIMIT = (5 * REPORT_LIMIT) / 4;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const iso = (field: string) =>
  `to_char(${field} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function invalid(): never {
  throw new AnalyticsReviewError('ANALYTICS_JOB_INVALID');
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid();
  return value.toLowerCase();
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function meetingCount(members: readonly Member[]) {
  return new Set(members.map(({ boardId }) => boardId)).size;
}

function joinedMembers(...groups: (readonly Member[])[]) {
  return [
    ...new Map(
      groups.flatMap((group) =>
        group.map((member) => [member.cardId, member] as const),
      ),
    ).values(),
  ];
}

function memberKey(members: readonly TopicMember[]) {
  return digest(
    [...members]
      .sort((a, b) => a.cardId.localeCompare(b.cardId))
      .map(({ cardId, boardId, versionDigest }) => [
        cardId,
        boardId,
        versionDigest,
      ]),
  );
}

function sameMembers(retained: RetainedMatchText, members: readonly Member[]) {
  if (retained.members?.length !== members.length) return false;
  const byCard = new Map(members.map((member) => [member.cardId, member]));
  return retained.members.every(([cardId, boardId, versionDigest]) => {
    const member = byCard.get(cardId);
    return (
      member?.boardId === boardId && member.versionDigest === versionDigest
    );
  });
}

function membershipFacts(
  members: readonly Pick<Member, 'boardId' | 'cardId' | 'order'>[],
) {
  const groups = new Map<
    string,
    { id: string; order: number; cardCount: number }
  >();
  const first: AnalyticsReportTopic['sources'][number][] = [];
  for (const { boardId, cardId, order } of members) {
    const group = groups.get(boardId);
    if (group) group.cardCount++;
    else {
      groups.set(boardId, { id: boardId, order, cardCount: 1 });
      first.push({ boardId, cardId });
    }
  }
  const sources =
    first.length <= 6
      ? first
      : Array.from(
          { length: 6 },
          (_, i) => first[Math.round((i * (first.length - 1)) / 5)],
        );
  return { meetings: [...groups.values()], sources, cardCount: members.length };
}

function checkedComposition(
  topic: CalculatedTopic,
  cards: ReadonlyMap<string, Member>,
  minMeetings: number,
): Composition {
  const text = (value: string, limit: number) =>
    typeof value === 'string' &&
    value.length <= limit &&
    !value.includes('\0') &&
    (Boolean(value.trim()) || topic.textStale === true);
  if (
    !topic ||
    !text(topic.title, 200) ||
    !text(topic.observation, 4000) ||
    !isReadonlyArray(topic.cardIds) ||
    topic.cardIds.length > cards.size ||
    !isReadonlyArray(topic.meetings) ||
    !isReadonlyArray(topic.sources) ||
    topic.sources.length > 6
  )
    invalid();
  const ids = new Set(topic.cardIds.map(uuid));
  if (ids.size !== topic.cardIds.length) invalid();
  const members: Member[] = [];
  for (const id of ids) {
    const member = cards.get(id);
    if (!member) invalid();
    members.push(member);
  }
  members.sort(
    (a, b) =>
      a.order - b.order ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.cardId.localeCompare(b.cardId),
  );
  const facts = membershipFacts(members);
  const meetings = new Map(
    facts.meetings.map((meeting) => [meeting.id, meeting]),
  );
  if (
    facts.meetings.length < minMeetings ||
    topic.meetings.length !== meetings.size ||
    new Set(topic.meetings.map(({ id }) => id)).size !== meetings.size ||
    topic.meetings.some(({ id, order, cardCount }) => {
      const actual = meetings.get(id);
      return (
        !actual || actual.order !== order || actual.cardCount !== cardCount
      );
    }) ||
    topic.sources.some(
      ({ boardId, cardId }) =>
        !ids.has(cardId) || cards.get(cardId)?.boardId !== boardId,
    )
  )
    invalid();
  return {
    title: topic.title.trim(),
    observation: topic.observation.trim(),
    observationStale: topic.textStale === true,
    members,
  };
}

function checkResults(
  report: AnalyticsJobReport,
  snapshot: AnalyticsSourceSnapshot,
) {
  if (
    !isReadonlyArray(report?.topics) ||
    (report.proposals !== undefined && !isReadonlyArray(report.proposals)) ||
    report.topics.length + (report.proposals?.length ?? 0) >
      ANALYTICS_SOURCE_LIMITS.cards
  )
    invalid();
  const members = snapshotMembers(snapshot);
  const cards = new Map(
    snapshot.meetings.flatMap(({ order, cards }) =>
      cards.map(
        ({ id, createdAt }) =>
          [id, { ...members.get(id)!, order, createdAt }] as const,
      ),
    ),
  );
  const checkTopic = (
    topic: CalculatedTopic,
    topicId: string,
    minMeetings = 2,
  ): CheckedTopic => ({
    topicId,
    ...checkedComposition(topic, cards, minMeetings),
  });
  const checkRecurrence = (
    candidate: CalculatedRecurrence,
    topicId: string,
  ): RecurrenceProposal => {
    if (
      !isReadonlyArray(candidate.evidenceCardIds) ||
      !candidate.evidenceCardIds.length ||
      candidate.evidenceCardIds.length > cards.size
    )
      invalid();
    const ids = new Set(candidate.evidenceCardIds.map(uuid));
    if (ids.size !== candidate.evidenceCardIds.length) invalid();
    const evidence = [...ids].map((id) => {
      const card = cards.get(id);
      if (!card) invalid();
      return card;
    });
    const topic = candidate.topic && checkTopic(candidate.topic, topicId);
    if (
      topic &&
      evidence.some(
        ({ cardId }) => !topic.members.some((item) => item.cardId === cardId),
      )
    )
      invalid();
    return {
      kind: 'recurrence',
      id: randomUUID(),
      topicId,
      resolutionId: uuid(candidate.resolutionId),
      evidence,
      topic,
    };
  };
  const existing = new Set<string>();
  const topics = report.topics.map((topic) => {
    const topicId = topic?.id ? uuid(topic.id) : randomUUID();
    if (topic?.id) existing.add(topicId);
    return checkTopic(topic, topicId);
  });
  const proposals: Proposal[] = (report.proposals ?? []).map((proposal) => {
    if (proposal.kind === 'recurrence') {
      const topicId = uuid(proposal.topicId);
      existing.add(topicId);
      return checkRecurrence(proposal, topicId);
    }
    if (
      proposal.kind !== 'match' ||
      !isReadonlyArray(proposal.choices) ||
      !proposal.choices.length ||
      proposal.choices.length > ANALYTICS_SOURCE_LIMITS.cards
    )
      invalid();
    const choices: MatchChoice[] = proposal.choices.map((choice) => {
      if (choice.kind !== 'existing' && choice.kind !== 'new') invalid();
      const topicId =
        choice.kind === 'existing' ? uuid(choice.topicId) : randomUUID();
      if (choice.kind === 'existing') existing.add(topicId);
      if (choice.recurrence && choice.kind !== 'existing') invalid();
      const topic = checkTopic(
        choice.topic,
        topicId,
        choice.recurrence ? 0 : 2,
      );
      const recurrence =
        choice.recurrence && checkRecurrence(choice.recurrence, topicId);
      if (
        recurrence &&
        recurrence.evidence.some(({ cardId }) =>
          topic.members.some((m) => m.cardId === cardId),
        )
      )
        invalid();
      const key = digest([
        choice.kind,
        choice.topicId ?? null,
        topic.members.map(({ cardId, versionDigest }) => [
          cardId,
          versionDigest,
        ]),
      ]);
      return { id: randomUUID(), kind: choice.kind, key, topic, recurrence };
    });
    if (new Set(choices.map(({ key }) => key)).size !== choices.length)
      invalid();
    const signature = digest(choices.map(({ key }) => key).sort());
    let group: FoundGroup | null | undefined;
    if (proposal.group !== undefined && proposal.group !== null) {
      const { title, observation, members } = checkedComposition(
        proposal.group,
        cards,
        1,
      );
      group = {
        title,
        observation,
        members: members.map(({ boardId, cardId, order }) => ({
          boardId,
          cardId,
          order,
        })),
      };
    } else group = proposal.group;
    return { id: randomUUID(), kind: 'match', signature, group, choices };
  });
  if (
    Buffer.byteLength(JSON.stringify({ topics, proposals })) >
    8 * 1024 * 1024
  )
    throw new AnalyticsReviewError(LIMIT);
  return { topics, proposals, existing, cards };
}

function foundGroup({ group, choices }: MatchProposal): FoundGroup | null {
  if (group !== undefined) return group;
  const shared = choices.find(({ kind }) => kind === 'new')?.topic;
  if (!shared) return null;
  const memberIds = new Set(shared.members.map(({ cardId }) => cardId));
  for (const { topic, recurrence } of choices) {
    const members = [...topic.members, ...(recurrence?.evidence ?? [])];
    if (
      members.length !== memberIds.size ||
      members.some(({ cardId }) => !memberIds.has(cardId))
    )
      return null;
  }
  return shared;
}

export class AnalyticsReviewStore {
  async baseline(db: Query, seriesId: string): Promise<Version> {
    const {
      rows: [version],
    } = await db.query<Version>(
      `SELECT (SELECT generation_id FROM retro_analytics.reports WHERE series_id=$1) AS "generationId",
        coalesce((SELECT revision FROM retro_analytics.moderation_revisions WHERE series_id=$1),$1::uuid) AS revision`,
      [seriesId],
    );
    return version;
  }

  async advance(db: Query, seriesId: string, revision = randomUUID()) {
    await db.query(
      `INSERT INTO retro_analytics.moderation_revisions(series_id,revision) VALUES($1,$2)
       ON CONFLICT(series_id) DO UPDATE SET revision=EXCLUDED.revision`,
      [seriesId, revision],
    );
  }

  async findKnownMembers(
    db: Query,
    seriesId: string,
    cards: readonly string[],
  ) {
    const { rows } = await db.query<KnownMember>(
      `SELECT m.topic_id AS "topicId",m.board_id AS "boardId",m.card_id AS "cardId",
        m.version_digest AS "versionDigest",t.status,t.resolution_id AS "resolutionId",
        ${iso('t.resolved_at')} AS "resolvedAt",${iso('t.reopened_at')} AS "reopenedAt"
       FROM retro_analytics.topic_members m JOIN retro_analytics.topics t
         ON t.series_id=m.series_id AND t.id=m.topic_id
       WHERE m.series_id=$1 AND m.card_id=ANY($2::uuid[])`,
      [seriesId, cards],
    );
    return rows;
  }

  async findDismissed(db: Query, seriesId: string, cards: readonly string[]) {
    const { rows } = await db.query<DismissedEvidence>(
      `SELECT d.topic_id AS "topicId",d.resolution_id AS "resolutionId",d.board_id AS "boardId",
        d.card_id AS "cardId",d.version_digest AS "versionDigest"
       FROM retro_analytics.topic_recurrence_dismissals d JOIN retro_analytics.topics t
         ON t.series_id=d.series_id AND t.id=d.topic_id AND t.resolution_id=d.resolution_id
       WHERE d.series_id=$1 AND d.card_id=ANY($2::uuid[])`,
      [seriesId, cards],
    );
    return rows;
  }

  async findRecurrenceCards(
    db: Query,
    seriesId: string,
    cards: Iterable<TopicMember>,
  ) {
    const { rows } = await db.query<RecurrenceCard>(
      `SELECT d.topic_id AS "topicId",d.resolution_id AS "resolutionId",d.board_id AS "boardId",
        d.card_id AS "cardId",d.version_digest AS "versionDigest",d.decision
       FROM jsonb_to_recordset($2::jsonb) AS c("boardId" uuid,"cardId" uuid,"versionDigest" text)
       JOIN retro_analytics.topic_recurrence_cards d ON d.series_id=$1
         AND d.card_id=c."cardId" AND d.board_id=c."boardId" AND d.version_digest=c."versionDigest"
       JOIN retro_analytics.topics t ON t.series_id=d.series_id AND t.id=d.topic_id
         AND t.resolution_id=d.resolution_id`,
      [seriesId, JSON.stringify([...cards])],
    );
    return rows;
  }

  async findExclusions(db: Query, seriesId: string, cards: readonly string[]) {
    const { rows } = await db.query<TopicExclusion>(
      `SELECT topic_id AS "topicId",card_id AS "cardId" FROM retro_analytics.topic_card_exclusions
       WHERE series_id=$1 AND card_id=ANY($2::uuid[])`,
      [seriesId, cards],
    );
    return rows;
  }

  private async registry(
    db: Query,
    seriesId: string,
    topicIds: readonly string[],
  ) {
    const { rows } = await db.query<RegistryTopic>(
      `SELECT id,title,status,resolution_id AS "resolutionId",
        ${iso('resolved_at')} AS "resolvedAt",${iso('reopened_at')} AS "reopenedAt"
       FROM retro_analytics.topics WHERE series_id=$1 AND id=ANY($2::uuid[])`,
      [seriesId, topicIds],
    );
    return new Map(rows.map((topic) => [topic.id, topic]));
  }

  private async readReport(db: Query, seriesId: string) {
    const {
      rows: [report],
    } = await db.query<ReportRow>(
      `SELECT r.series_id AS "seriesId",r.generation_id AS "generationId",r.owner_id AS "ownerId",
        r.snapshot_digest AS "snapshotDigest",r.card_count AS "cardCount",r.manifest,r.document,
        r.generated_at AS "generatedAt",${ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL} AS available
       FROM retro_analytics.reports r WHERE r.series_id=$1`,
      [seriesId],
    );
    return report;
  }

  private async requireCurrentReport(
    db: Query,
    seriesId: string,
    report: ReportRow | undefined,
  ) {
    if (!report?.available) throw new AnalyticsReviewError(SOURCE_CHANGED);
    const {
      rows: [result],
    } = await db.query<{ current: boolean }>(
      `SELECT ${ANALYTICS_REPORT_SOURCES_CURRENT_SQL} AS current`,
      [seriesId],
    );
    if (!result.current) throw new AnalyticsReviewError(SOURCE_CHANGED);
    return report;
  }

  private async writeProposals(
    db: Query,
    seriesId: string,
    proposals: readonly Proposal[],
  ) {
    if (!proposals.length) return;
    if (
      proposals.some(
        (proposal) =>
          Buffer.byteLength(JSON.stringify(proposal)) > 2 * 1024 * 1024,
      )
    )
      throw new AnalyticsReviewError(LIMIT);
    await db.query(
      `INSERT INTO retro_analytics.moderation_proposals(series_id,id,payload)
       SELECT $1,(p->>'id')::uuid,p FROM jsonb_array_elements($2::jsonb) p`,
      [seriesId, JSON.stringify(proposals)],
    );
    await this.writeRecurrenceCards(
      db,
      seriesId,
      proposals.flatMap((proposal) =>
        proposal.kind === 'recurrence'
          ? proposal.evidence.map(
              (member): RecurrenceCard => ({
                ...member,
                topicId: proposal.topicId,
                resolutionId: proposal.resolutionId,
                decision: 'pending',
              }),
            )
          : [],
      ),
    );
  }

  private async writeRecurrenceCards(
    db: Query,
    seriesId: string,
    cards: readonly RecurrenceCard[],
  ) {
    if (!cards.length) return;
    await db.query(
      `INSERT INTO retro_analytics.topic_recurrence_cards AS existing
         (series_id,topic_id,resolution_id,board_id,card_id,version_digest,decision)
       SELECT DISTINCT $1::uuid,d."topicId",d."resolutionId",d."boardId",d."cardId",d."versionDigest",d.decision
       FROM jsonb_to_recordset($2::jsonb) AS d("topicId" uuid,"resolutionId" uuid,
         "boardId" uuid,"cardId" uuid,"versionDigest" text,decision text)
       ON CONFLICT(series_id,topic_id,resolution_id,card_id,version_digest) DO UPDATE
         SET decision=EXCLUDED.decision WHERE existing.decision='pending' AND EXCLUDED.decision<>'pending'`,
      [seriesId, JSON.stringify(cards)],
    );
  }

  private async writeTopics(
    db: Query,
    seriesId: string,
    boardIds: readonly string[],
    topics: readonly CheckedTopic[],
  ) {
    if (!topics.length) return;
    const topicIds = topics.map(({ topicId }) => topicId);
    await db.query(
      `INSERT INTO retro_analytics.topics(series_id,id,title)
       SELECT $1,t."topicId",NULLIF(t.title,'') FROM jsonb_to_recordset($2) AS t("topicId" uuid,title text)
       ON CONFLICT(series_id,id) DO UPDATE SET title=coalesce(EXCLUDED.title,topics.title)`,
      [
        seriesId,
        JSON.stringify(
          topics.map(({ topicId, title }) => ({ topicId, title })),
        ),
      ],
    );
    await db.query(
      `INSERT INTO retro_analytics.report_topics(series_id,topic_id,title,observation,observation_stale,composition_available)
       SELECT $1,t."topicId",coalesce(NULLIF(t.title,''),r.title,''),t.observation,t."observationStale",true
       FROM jsonb_to_recordset($2) AS t("topicId" uuid,title text,observation text,"observationStale" boolean)
       JOIN retro_analytics.topics r ON r.series_id=$1 AND r.id=t."topicId"
       ON CONFLICT(series_id,topic_id) DO UPDATE SET title=EXCLUDED.title,observation=EXCLUDED.observation,
         observation_stale=EXCLUDED.observation_stale,composition_available=true`,
      [
        seriesId,
        JSON.stringify(
          topics.map(({ topicId, title, observation, observationStale }) => ({
            topicId,
            title,
            observation,
            observationStale,
          })),
        ),
      ],
    );
    const used = topics.flatMap(({ topicId, members }) =>
      members.map((member) => ({ topicId, ...member })),
    );
    await db.query(
      `DELETE FROM retro_analytics.topic_members
       WHERE series_id=$1 AND topic_id=ANY($2::uuid[]) AND board_id=ANY($3::uuid[])`,
      [seriesId, topicIds, boardIds],
    );
    await db.query(
      `DELETE FROM retro_analytics.report_topic_members m WHERE series_id=$1 AND topic_id=ANY($2::uuid[])
       AND NOT EXISTS (SELECT 1 FROM retro_analytics.topic_card_exclusions e
         WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id)`,
      [seriesId, topicIds],
    );
    await db.query(
      `WITH members AS MATERIALIZED (
        SELECT m.* FROM jsonb_to_recordset($2) AS m("topicId" uuid,"boardId" uuid,"cardId" uuid,"versionDigest" text)
      ), recorded AS (
        INSERT INTO retro_analytics.report_topic_members(series_id,topic_id,board_id,card_id,version_digest)
        SELECT $1,"topicId","boardId","cardId","versionDigest" FROM members
      )
      INSERT INTO retro_analytics.topic_members(series_id,topic_id,board_id,card_id,version_digest)
      SELECT $1,"topicId","boardId","cardId","versionDigest" FROM members
      ON CONFLICT(series_id,topic_id,card_id) DO UPDATE SET
        board_id=EXCLUDED.board_id,version_digest=EXCLUDED.version_digest`,
      [seriesId, JSON.stringify(used)],
    );
  }

  private async updateDocument(
    db: Query,
    seriesId: string,
    manifest: AnalyticsStoredReport['manifest'],
    previous: readonly AnalyticsReportTopic[],
    first: readonly string[] = [],
    byteLimit = LEGACY_REPORT_STORAGE_LIMIT,
  ) {
    const { rows } = await db.query<{
      id: string;
      title: string;
      observation: string;
      observationStale: boolean;
      compositionAvailable: boolean;
      status: TopicState['status'];
      resolvedAt: Date | null;
      reopenedAt: Date | null;
      members: { boardId: string; cardId: string; order: number }[];
    }>(
      `WITH ord AS (
        SELECT id,"order" FROM jsonb_to_recordset($2) AS ord(id uuid,"order" int)
      ), included AS (
        SELECT m.topic_id,jsonb_agg(jsonb_build_object('boardId',m.board_id,'cardId',m.card_id,'order',ord."order")
          ORDER BY ord."order",c.created_at,m.card_id) AS members
        FROM retro_analytics.report_topic_members m
        JOIN ord ON ord.id=m.board_id JOIN public.column_cards c ON c.id=m.card_id
        WHERE m.series_id=$1 AND NOT EXISTS (
          SELECT 1 FROM retro_analytics.topic_card_exclusions e
          WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id
        ) GROUP BY m.topic_id
      )
      SELECT p.topic_id AS id,p.title,p.observation,p.observation_stale AS "observationStale",
        p.composition_available AS "compositionAvailable",t.status,t.resolved_at AS "resolvedAt",
        t.reopened_at AS "reopenedAt",coalesce(i.members,'[]'::jsonb) AS members
      FROM retro_analytics.report_topics p JOIN retro_analytics.topics t ON t.series_id=p.series_id AND t.id=p.topic_id
      LEFT JOIN included i ON i.topic_id=p.topic_id WHERE p.series_id=$1 ORDER BY p.topic_id`,
      [seriesId, JSON.stringify(manifest)],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const prior = new Map(previous.map((topic) => [topic.id, topic]));
    const ordered = new Set([
      ...first,
      ...previous.flatMap(({ id }) => (id ? [id] : [])),
      ...byId.keys(),
    ]);
    const topics = [...ordered].flatMap((id): AnalyticsReportTopic[] => {
      const row = byId.get(id);
      if (!row) return [];
      const {
        title,
        observation,
        observationStale,
        status,
        resolvedAt,
        reopenedAt,
      } = row;
      const topic = {
        id,
        title,
        observation,
        status,
        resolvedAt: resolvedAt?.toISOString() ?? null,
        reopenedAt: reopenedAt?.toISOString() ?? null,
        observationStale,
      };
      if (!row.compositionAvailable) {
        const old = prior.get(id);
        return old ? [{ ...old, ...topic }] : [];
      }
      const facts = membershipFacts(row.members);
      return facts.meetings.length >= 2 ? [{ ...topic, ...facts }] : [];
    });
    const document = JSON.stringify({ topics });
    if (Buffer.byteLength(document) > byteLimit)
      throw new AnalyticsReviewError(LIMIT);
    const saved = await db.query(
      `UPDATE retro_analytics.reports SET document=$2::jsonb
       WHERE series_id=$1 AND octet_length(($2::jsonb)::text) <= $3`,
      [seriesId, document, byteLimit],
    );
    if (!saved.rowCount) throw new AnalyticsReviewError(LIMIT);
  }

  private async retainedMatchTexts(
    db: Query,
    seriesId: string,
    boardIds: readonly string[] | null,
    topicIds: readonly string[],
  ) {
    if (!topicIds.length) return new Map<string, RetainedMatchText>();
    const { rows } = await db.query<RetainedMatchText & { topicId: string }>(
      `WITH previous AS MATERIALIZED (
         SELECT r.series_id FROM retro_analytics.reports r WHERE r.series_id=$1
           AND ${ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL}
           AND ($2::uuid[] IS NULL OR NOT EXISTS (
             SELECT 1 FROM jsonb_to_recordset(r.manifest) AS m(id uuid)
             WHERE NOT (m.id=ANY($2::uuid[]))))
       ), membership AS (
         SELECT m.topic_id,jsonb_agg(jsonb_build_array(m.card_id,m.board_id,m.version_digest) ORDER BY m.card_id) AS members
         FROM previous p JOIN retro_analytics.report_topic_members m USING(series_id)
         WHERE m.topic_id=ANY($3::uuid[]) AND NOT EXISTS (
           SELECT 1 FROM retro_analytics.topic_card_exclusions e
           WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id
         ) GROUP BY m.topic_id
       ), texts AS (
         SELECT t.topic_id AS id,t.title,t.observation,t.observation_stale,m.members,0 AS priority
         FROM previous p JOIN retro_analytics.report_topics t USING(series_id)
         LEFT JOIN membership m ON m.topic_id=t.topic_id
         WHERE t.topic_id=ANY($3::uuid[])
         UNION ALL
         SELECT (c.value->'topic'->>'topicId')::uuid,c.value->'retainedText'->>'title',
           c.value->'retainedText'->>'observation',true,NULL::jsonb,1
         FROM previous p JOIN retro_analytics.moderation_proposals m USING(series_id)
         CROSS JOIN LATERAL jsonb_array_elements(m.payload->'choices') c
         WHERE c.value ? 'retainedText' AND (c.value->'topic'->>'topicId')::uuid=ANY($3::uuid[])
       )
       SELECT DISTINCT ON (id) id AS "topicId",title,observation,observation_stale AS "observationStale",members FROM texts
       ORDER BY id,(NULLIF(observation,'') IS NULL),priority,title,observation`,
      [seriesId, boardIds, topicIds],
    );
    return new Map(rows.map(({ topicId, ...text }) => [topicId, text]));
  }

  private async recoverableMatches(
    db: Query,
    seriesId: string,
    newTopics: readonly CheckedTopic[],
  ) {
    if (!newTopics.length) return [];
    const { rows } = await db.query<{ topicId: string; members: Member[] }>(
      `SELECT d.topic_id AS "topicId",c.value->'topic'->'members' AS members
       FROM retro_analytics.reports r
       JOIN retro_analytics.moderation_proposals p USING(series_id)
       JOIN retro_analytics.topic_match_decisions d ON d.series_id=p.series_id AND d.signature=p.payload->>'signature'
       CROSS JOIN LATERAL jsonb_array_elements(p.payload->'choices') c
       WHERE r.series_id=$1 AND ${ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL}
         AND p.payload->>'kind'='match' AND c.value->>'key'=d.choice_key
         AND c.value->>'kind'='existing' AND c.value->'topic'->>'topicId'=d.topic_id::text
         AND NOT (c.value ? 'recurrence')`,
      [seriesId],
    );
    const byMembers = new Map<string, Set<string>>();
    for (const { topicId, members } of rows) {
      const key = memberKey(members);
      const targets = byMembers.get(key) ?? new Set<string>();
      targets.add(topicId);
      byMembers.set(key, targets);
    }
    return newTopics.flatMap((topic) => {
      const targets = byMembers.get(memberKey(topic.members));
      return targets?.size === 1 ? [{ topic, topicId: [...targets][0] }] : [];
    });
  }

  async planCalculation(
    db: Query,
    job: AnalyticsJob,
    snapshot: AnalyticsSourceSnapshot,
    result: AnalyticsJobReport,
  ) {
    const { topics, proposals, existing, cards } = checkResults(
      result,
      snapshot,
    );
    const { seriesId } = job;
    const boardIds = job.manifest.map(({ id }) => id);
    const cardIds = snapshot.meetings.flatMap(({ cards }) =>
      cards.map(({ id }) => id),
    );
    const states = await this.registry(db, seriesId, [...existing]);
    if (states.size !== existing.size) invalid();
    const exclusions = new Set(
      (await this.findExclusions(db, seriesId, cardIds)).map(
        ({ topicId, cardId }) => `${topicId}:${cardId}`,
      ),
    );
    const dismissed = new Set(
      (await this.findDismissed(db, seriesId, cardIds)).map(
        ({ topicId, resolutionId, cardId }) =>
          `${topicId}:${resolutionId}:${cardId}`,
      ),
    );
    const recurrenceCards = await this.findRecurrenceCards(
      db,
      seriesId,
      cards.values(),
    );
    const recurrenceByCard = new Map(
      recurrenceCards.map((card) => [`${card.topicId}:${card.cardId}`, card]),
    );
    const checkExclusions = (topic: CheckedTopic) => {
      if (
        topic.members.some(({ cardId }) =>
          exclusions.has(`${topic.topicId}:${cardId}`),
        )
      )
        invalid();
    };
    const checkEvidence = ({
      topicId,
      resolutionId,
      evidence,
      topic,
    }: RecurrenceProposal) => {
      const current = states.get(topicId);
      if (
        current?.resolutionId !== resolutionId ||
        !current.resolvedAt ||
        evidence.some(({ cardId, createdAt }) => {
          const key = `${topicId}:${cardId}`;
          const recorded = recurrenceByCard.get(key);
          return (
            exclusions.has(key) ||
            dismissed.has(`${topicId}:${resolutionId}:${cardId}`) ||
            (recorded
              ? recorded.decision !== 'pending'
              : current.status !== 'resolved' ||
                createdAt <= current.resolvedAt!)
          );
        })
      )
        invalid();
      if (topic) checkExclusions(topic);
    };
    const reservedTopics = new Map<string, CheckedTopic>();
    const reservedCards = new Map<string, string>();
    const canAccept = ({ topicId, members }: CheckedTopic) =>
      !members.some(
        ({ cardId }) =>
          (reservedCards.has(cardId) &&
            reservedCards.get(cardId) !== topicId) ||
          recurrenceByCard.get(`${topicId}:${cardId}`)?.decision === 'pending',
      );
    const reserve = (topic: CheckedTopic) => {
      reservedTopics.set(topic.topicId, topic);
      for (const { cardId } of topic.members)
        reservedCards.set(cardId, topic.topicId);
    };
    for (const topic of topics) {
      checkExclusions(topic);
      if (reservedTopics.has(topic.topicId) || !canAccept(topic))
        throw new AnalyticsReviewError(CONFLICT);
      reserve(topic);
    }
    const matches = proposals.filter(
      (proposal): proposal is MatchProposal => proposal.kind === 'match',
    );
    const recovered = await this.recoverableMatches(
      db,
      seriesId,
      topics.filter(({ topicId }) => !existing.has(topicId)),
    );
    const { rows } = await db.query<{
      signature: string;
      choiceKey: string | null;
      topicId: string | null;
    }>(
      `SELECT signature,choice_key AS "choiceKey",topic_id AS "topicId"
       FROM retro_analytics.topic_match_decisions WHERE series_id=$1
         AND (signature=ANY($2::text[]) OR choice_key=ANY($3::text[]))`,
      [
        seriesId,
        matches.map(({ signature }) => signature),
        matches.flatMap(({ choices }) => choices.map(({ key }) => key)),
      ],
    );
    const decisions = new Map(
      rows.map((decision) => [decision.signature, decision]),
    );
    const targetsByChoice = new Map<string, Set<string>>();
    for (const { choiceKey, topicId } of rows) {
      if (!choiceKey || !topicId) continue;
      const targets = targetsByChoice.get(choiceKey) ?? new Set<string>();
      targets.add(topicId);
      targetsByChoice.set(choiceKey, targets);
    }
    const priorTexts = await this.retainedMatchTexts(db, seriesId, boardIds, [
      ...new Set([
        ...matches.flatMap(({ choices }) =>
          choices
            .filter(({ kind }) => kind === 'existing')
            .map(({ topic }) => topic.topicId),
        ),
        ...rows.flatMap(({ topicId }) => (topicId ? [topicId] : [])),
        ...recovered.map(({ topicId }) => topicId),
      ]),
    ]);
    const mergeApproved = (
      topicId: string,
      approved: readonly CheckedTopic[],
    ) => {
      const basis = reservedTopics.get(topicId) ?? approved[0];
      const members = joinedMembers(
        basis.members,
        ...approved.map((topic) => topic.members),
      );
      const retained = priorTexts.get(topicId);
      const topic: CheckedTopic = {
        ...basis,
        topicId,
        members,
        title: retained?.title || basis.title,
        observation: retained?.observation || basis.observation,
        observationStale: retained?.observation
          ? retained.observationStale || !sameMembers(retained, members)
          : basis.observationStale || members.length !== basis.members.length,
      };
      const blocked = topic.members.some(({ cardId }) =>
        exclusions.has(`${topicId}:${cardId}`),
      );
      if (blocked || !canAccept(topic)) return false;
      reserve(topic);
      return true;
    };
    for (const { topic, topicId } of recovered) {
      reservedTopics.delete(topic.topicId);
      for (const { cardId } of topic.members) reservedCards.delete(cardId);
      if (!mergeApproved(topicId, [topic])) reserve(topic);
    }
    const pending: Proposal[] = [];
    const standalone = new Map<string, RecurrenceProposal>();
    const keepRecurrence = (proposal: RecurrenceProposal) => {
      const current = standalone.get(proposal.topicId);
      if (!current) {
        standalone.set(proposal.topicId, proposal);
        return;
      }
      const byCard = new Map(
        [...current.evidence, ...proposal.evidence].map((member) => [
          member.cardId,
          member,
        ]),
      );
      standalone.set(proposal.topicId, {
        ...current,
        evidence: [...byCard.values()],
        topic: current.topic ?? proposal.topic,
      });
    };
    for (const proposal of proposals) {
      if (proposal.kind === 'recurrence') {
        checkEvidence(proposal);
        keepRecurrence(proposal);
        continue;
      }
      for (const choice of proposal.choices) {
        checkExclusions(choice.topic);
        if (choice.recurrence) checkEvidence(choice.recurrence);
      }
      const decision = decisions.get(proposal.signature);
      if (decision && decision.choiceKey === null) continue;
      const approved = proposal.choices.flatMap((choice) => {
        const targets = decision
          ? choice.key === decision.choiceKey && decision.topicId
            ? [decision.topicId]
            : []
          : [...(targetsByChoice.get(choice.key) ?? [])];
        return targets
          .filter(
            (topicId) =>
              choice.kind === 'new' || choice.topic.topicId === topicId,
          )
          .map((topicId) => ({ choice, topicId }));
      });
      const [applied] = approved;
      if (
        applied &&
        approved.every(({ topicId }) => topicId === applied.topicId) &&
        mergeApproved(
          applied.topicId,
          approved.map(({ choice }) => choice.topic),
        )
      ) {
        for (const { choice } of approved) {
          if (choice.recurrence) keepRecurrence(choice.recurrence);
        }
        continue;
      }
      pending.push({
        ...proposal,
        choices: proposal.choices.map((choice) => {
          const retained = priorTexts.get(choice.topic.topicId);
          return {
            ...choice,
            ...(retained && {
              retainedText: {
                title: retained.title,
                observation: retained.observation,
              },
            }),
          };
        }),
      });
    }
    const carried = new Map<string, RecurrenceProposal>();
    for (const card of recurrenceCards) {
      const { topicId, cardId, resolutionId, versionDigest } = card;
      const member = cards.get(cardId);
      if (
        card.decision !== 'pending' ||
        member?.versionDigest !== versionDigest ||
        exclusions.has(`${topicId}:${cardId}`) ||
        dismissed.has(`${topicId}:${resolutionId}:${cardId}`)
      )
        continue;
      const proposal = carried.get(topicId) ?? {
        id: randomUUID(),
        kind: 'recurrence',
        topicId,
        resolutionId,
        evidence: [],
      };
      proposal.evidence.push(member);
      carried.set(topicId, proposal);
    }
    for (const proposal of carried.values()) keepRecurrence(proposal);
    pending.push(...standalone.values());
    const acceptedTopics = [...reservedTopics.values()];
    if (pending.length + acceptedTopics.length > ANALYTICS_SOURCE_LIMITS.cards)
      throw new AnalyticsReviewError(LIMIT);
    return { acceptedTopics, pending };
  }

  async prepareCalculation(
    db: Query,
    job: AnalyticsJob,
    snapshot: AnalyticsSourceSnapshot,
    result: AnalyticsJobReport,
  ): Promise<PreparedAnalyticsReport> {
    const publication = await this.planCalculation(db, job, snapshot, result);
    const previousTexts = await this.retainedMatchTexts(
      db,
      job.seriesId,
      null,
      publication.acceptedTopics.map(({ topicId }) => topicId),
    );
    const generationTopics: CheckedTopic[] = [];
    const acceptedTopics = publication.acceptedTopics.map((topic) => {
      // An accepted match can still have recurrence evidence awaiting a
      // decision. Its remaining composition may be below publication size.
      if (meetingCount(topic.members) < 2) return topic;
      const previous = previousTexts.get(topic.topicId);
      if (
        !previous?.title ||
        !previous.observation ||
        previous.observationStale ||
        !sameMembers(previous, topic.members)
      ) {
        const stale = { ...topic, observationStale: true };
        generationTopics.push(stale);
        return stale;
      }
      return {
        ...topic,
        title: previous.title,
        observation: previous.observation,
        observationStale: false,
      };
    });
    return {
      ...publication,
      jobId: job.id,
      acceptedTopics,
      generationTopics,
    };
  }

  async publishCalculation(
    db: Query,
    job: AnalyticsJob,
    snapshot: AnalyticsSourceSnapshot,
    { acceptedTopics, pending }: AnalyticsPublication,
  ) {
    const { seriesId } = job;
    const boardIds = job.manifest.map(({ id }) => id);
    const cardCount = snapshot.meetings.reduce(
      (count, meeting) => count + meeting.cards.length,
      0,
    );
    await db.query('DELETE FROM retro_analytics.reports WHERE series_id=$1', [
      seriesId,
    ]);
    await db.query(
      `INSERT INTO retro_analytics.reports(series_id,generation_id,owner_id,snapshot_digest,card_count,manifest,document)
       VALUES($1,$2,$3,$4,$5,$6,'{"topics":[]}')`,
      [
        seriesId,
        job.id,
        job.ownerId,
        job.snapshotDigest,
        cardCount,
        JSON.stringify(job.manifest),
      ],
    );
    const stored = await db.query(
      `INSERT INTO retro_analytics.report_sources(series_id,board_id,source_digest,available_generation)
       SELECT $1,id,retro_analytics.report_board_digest(id),lifecycle_generation
       FROM public.boards WHERE id=ANY($2::uuid[])`,
      [seriesId, boardIds],
    );
    if (stored.rowCount !== boardIds.length)
      throw new AnalyticsReviewError(SOURCE_CHANGED);
    await this.writeTopics(db, seriesId, boardIds, acceptedTopics);
    await this.writeProposals(db, seriesId, pending);
    await this.updateDocument(
      db,
      seriesId,
      job.manifest,
      [],
      acceptedTopics.map(({ topicId }) => topicId),
      REPORT_LIMIT,
    );
    await db.query(
      `INSERT INTO retro_analytics.report_publications(series_id,generation_id) VALUES($1,$2)
       ON CONFLICT(series_id) DO UPDATE SET generation_id=EXCLUDED.generation_id,review_revision=NULL,deleted=false`,
      [seriesId, job.id],
    );
    await this.advance(db, seriesId);
  }

  private async proposals(db: Query, seriesId: string): Promise<Proposal[]> {
    const { rows } = await db.query<{ payload: Proposal }>(
      'SELECT payload FROM retro_analytics.moderation_proposals WHERE series_id=$1 ORDER BY id',
      [seriesId],
    );
    return rows.map(({ payload }) => payload);
  }

  private async evidenceCards(
    db: Query,
    seriesId: string,
    userId: string,
    references: readonly Pick<Member, 'boardId' | 'cardId'>[],
  ) {
    const { rows } = await db.query<{
      boardId: string;
      cardId: string;
      text: string;
      meetingName: string | null;
      meetingDate: string;
      columnName: string;
      columnStyle: string;
      columnPosition: number;
    }>(
      `SELECT k.id AS "cardId",b.id AS "boardId",left(k.text,300) AS text,
              b.name AS "meetingName",${iso('b.created_at')} AS "meetingDate",
              c.name AS "columnName",c.style AS "columnStyle",c.position AS "columnPosition"
       FROM jsonb_to_recordset($2::jsonb) AS wanted("boardId" uuid,"cardId" uuid)
       JOIN public.column_cards k ON k.id=wanted."cardId"
       JOIN public.board_columns c ON c.id=k.column_id AND c.board_id=wanted."boardId"
       JOIN public.boards b ON b.id=c.board_id AND b.series_id=$1
       WHERE ${analyticsCardVisibleSql('$3')}`,
      [seriesId, JSON.stringify(references), userId],
    );
    return new Map(rows.map((row) => [`${row.boardId}:${row.cardId}`, row]));
  }

  async view(db: Query, seriesId: string, userId: string) {
    const { revision } = await this.baseline(db, seriesId);
    const report = await this.readReport(db, seriesId);
    const visible = new Map(
      (report?.available ? report.document.topics : []).map((topic) => [
        topic.id,
        topic,
      ]),
    );
    const { rows } = await db.query<{
      id: string;
      title: string;
      observation: string | null;
      status: TopicState['status'];
      resolvedAt: Date | null;
      reopenedAt: Date | null;
      compositionAvailable: boolean;
      observationStale: boolean;
      meetingCount: number;
      cardCount: number;
      excludedCount: number;
    }>(
      `WITH exclusions AS MATERIALIZED (
        SELECT topic_id,count(*)::int AS count FROM retro_analytics.topic_card_exclusions
        WHERE series_id=$1 GROUP BY topic_id
      ), included AS (
        SELECT m.topic_id,count(*)::int AS cards,count(DISTINCT m.board_id)::int AS meetings
        FROM retro_analytics.report_topic_members m WHERE m.series_id=$1 AND $2
          AND NOT EXISTS (SELECT 1 FROM retro_analytics.topic_card_exclusions e
            WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id)
        GROUP BY m.topic_id
      )
      SELECT t.id,coalesce(p.title,t.title,'') AS title,p.observation,t.status,t.resolved_at AS "resolvedAt",
        t.reopened_at AS "reopenedAt",coalesce(p.composition_available,false) AS "compositionAvailable",
        coalesce(p.observation_stale,false) AS "observationStale",coalesce(i.meetings,0) AS "meetingCount",
        coalesce(i.cards,0) AS "cardCount",coalesce(e.count,0) AS "excludedCount"
      FROM retro_analytics.topics t
      LEFT JOIN retro_analytics.report_topics p ON p.series_id=t.series_id AND p.topic_id=t.id AND $2
      LEFT JOIN exclusions e ON e.topic_id=t.id LEFT JOIN included i ON i.topic_id=t.id
      WHERE t.series_id=$1 AND (p.topic_id IS NOT NULL OR e.topic_id IS NOT NULL)
      ORDER BY lower(coalesce(p.title,t.title,'')),t.id`,
      [seriesId, Boolean(report?.available)],
    );
    let pending: Proposal[] = [];
    if (report?.available) {
      const {
        rows: [source],
      } = await db.query<{ current: boolean }>(
        `SELECT ${ANALYTICS_REPORT_SOURCES_CURRENT_SQL} AS current`,
        [seriesId],
      );
      if (source.current) pending = await this.proposals(db, seriesId);
    }
    const historyNames = await this.registry(
      db,
      seriesId,
      pending.flatMap((proposal) =>
        proposal.kind === 'recurrence'
          ? [proposal.topicId]
          : proposal.choices
              .filter(({ kind }) => kind === 'existing')
              .map(({ topic }) => topic.topicId),
      ),
    );
    const samples = <T extends PresentedMember>(members: readonly T[]) => {
      const byId = new Map(members.map((member) => [member.cardId, member]));
      return membershipFacts([...byId.values()]).sources.map(
        ({ cardId }) => byId.get(cardId)!,
      );
    };
    const choiceSamples = new Map(
      pending.flatMap((proposal) =>
        proposal.kind === 'match'
          ? proposal.choices.map(({ id, topic, recurrence }) => {
              const proposed = samples(topic.members);
              return [
                id,
                {
                  combined: recurrence
                    ? samples([...topic.members, ...recurrence.evidence])
                    : proposed,
                  proposed,
                  recurrence: samples(recurrence?.evidence ?? []),
                },
              ] as const;
            })
          : [],
      ),
    );
    const matchGroups = new Map(
      pending.flatMap((proposal) =>
        proposal.kind === 'match'
          ? [[proposal.id, foundGroup(proposal)] as const]
          : [],
      ),
    );
    const references = pending.flatMap((proposal) =>
      proposal.kind === 'recurrence'
        ? proposal.evidence
        : [
            ...(matchGroups.get(proposal.id)?.members ?? []),
            ...proposal.choices.flatMap(({ id }) => {
              const { combined, proposed, recurrence } = choiceSamples.get(id)!;
              return [...combined, ...proposed, ...recurrence];
            }),
          ],
    );
    const evidence = await this.evidenceCards(
      db,
      seriesId,
      userId,
      Array.from(
        new Map(
          references.map(({ boardId, cardId }) => [
            `${boardId}:${cardId}`,
            { boardId, cardId },
          ]),
        ).values(),
      ),
    );
    const meetingDates = new Map(
      report?.manifest.map(({ id, createdAt }) => [id, createdAt]),
    );
    const display = (
      { boardId, cardId, order }: PresentedMember,
      includeDetails: boolean,
    ) => {
      const card = evidence.get(`${boardId}:${cardId}`);
      return {
        boardId: card ? boardId : null,
        cardId,
        order: card ? order : null,
        text: card?.text ?? null,
        ...(includeDetails && card
          ? {
              meetingName: card.meetingName,
              meetingDate: meetingDates.get(boardId) ?? card.meetingDate,
              columnName: card.columnName,
              columnColor: columnColor(
                card.columnStyle,
                Math.max(0, card.columnPosition),
              ),
            }
          : {}),
      };
    };
    return {
      revision,
      topics: rows.map((row) => {
        const published = visible.get(row.id);
        return {
          ...row,
          observation: row.observation ?? '',
          published: Boolean(published),
          meetingCount: published?.meetings.length ?? row.meetingCount,
          cardCount:
            published?.meetings.reduce(
              (sum, { cardCount }) => sum + cardCount,
              0,
            ) ?? row.cardCount,
        };
      }),
      proposals: pending.map((proposal) => {
        if (proposal.kind === 'match') {
          const choices = proposal.choices.map((choice) => {
            const { id, kind, topic } = choice;
            const registered =
              kind === 'existing' ? historyNames.get(topic.topicId) : undefined;
            const { combined, proposed, recurrence } = choiceSamples.get(id)!;
            return {
              id,
              kind,
              topicId: kind === 'existing' ? topic.topicId : null,
              title: topic.title || registered?.title || '',
              ...(registered && {
                topicStatus: registered.status,
                topicResolvedAt: registered.resolvedAt,
              }),
              ...(choice.recurrence && { hasRecurrence: true }),
              observation: topic.observation,
              observationStale: topic.observationStale,
              meetingCount: meetingCount(topic.members),
              cardCount: topic.members.length,
              evidence: combined.map((member) => display(member, false)),
              proposedEvidence: proposed.map((member) => display(member, true)),
              recurrenceEvidence: recurrence.map((member) =>
                display(member, true),
              ),
            };
          });
          const group = matchGroups.get(proposal.id);
          const visibleMembers =
            group?.members.filter(({ boardId, cardId }) =>
              evidence.has(`${boardId}:${cardId}`),
            ) ?? [];
          return {
            id: proposal.id,
            kind: proposal.kind,
            title: visibleMembers.length ? group!.title : '',
            observation: visibleMembers.length ? group!.observation : '',
            cardCount: visibleMembers.length || null,
            meetingCount:
              new Set(visibleMembers.map(({ boardId }) => boardId)).size ||
              null,
            evidence: samples(visibleMembers).map((member) =>
              display(member, true),
            ),
            choices,
          };
        }
        const topic = historyNames.get(proposal.topicId);
        return {
          id: proposal.id,
          kind: proposal.kind,
          topicId: proposal.topicId,
          title: topic?.title ?? '',
          ...(topic && { status: topic.status, resolvedAt: topic.resolvedAt }),
          evidence: proposal.evidence.map((member) => display(member, true)),
        };
      }),
    };
  }

  private async publishedTopic(
    db: Query,
    seriesId: string,
    topicKey: string,
    generationId: string,
    cursor?: PublishedCardsCursor,
  ) {
    const report = await this.readReport(db, seriesId);
    if (!report?.available)
      throw new AnalyticsReviewError('ANALYTICS_REPORT_NOT_FOUND');
    if (report.generationId !== generationId)
      throw new AnalyticsReviewError('ANALYTICS_REPORT_CHANGED');
    const legacy = topicKey.startsWith('legacy-');
    const topic = legacy
      ? report.document.topics[Number(topicKey.slice('legacy-'.length))]
      : report.document.topics.find(({ id }) => id === topicKey);
    if (!topic || (legacy && topic.id))
      throw new AnalyticsReviewError(
        cursor
          ? 'ANALYTICS_REPORT_CHANGED'
          : 'ANALYTICS_REPORT_TOPIC_NOT_FOUND',
      );
    const membership =
      topic.id && (await this.hasComposition(db, seriesId, topic.id))
        ? topic.id
        : null;
    return { report, topic, membership };
  }

  async publishedCards(
    db: Query,
    seriesId: string,
    userId: string,
    sessionId: string,
    topicKey: string,
    generationId: string,
    cursor?: PublishedCardsCursor,
    combined?: { includeExcluded: boolean },
  ) {
    const { report, topic, membership } = await this.publishedTopic(
      db,
      seriesId,
      topicKey,
      generationId,
      cursor,
    );
    const mode = membership ? ('composition' as const) : ('examples' as const);
    if (combined)
      return this.combinedCardsPage(db, {
        seriesId,
        userId,
        sessionId,
        topicKey,
        report,
        mode,
        membership,
        examples: topic.sources,
        topicId: topic.id ?? null,
        includeExcluded: combined.includeExcluded,
        cursor,
      });

    const { revision: moderationRevision } = await this.baseline(db, seriesId);
    const page = await visibleAnalyticsCards(
      db,
      seriesId,
      userId,
      report.manifest,
      membership,
      membership ? [] : topic.sources,
      cursor?.after,
    );
    const revision = digest([
      sessionId,
      generationId,
      topicKey,
      moderationRevision,
      page.visibleDigest,
    ]);
    if (cursor && (cursor.revision !== revision || !page.afterVisible))
      throw new AnalyticsReviewError('ANALYTICS_REPORT_CHANGED');
    return {
      generationId,
      revision,
      mode,
      rows: page.rows.map(({ cardId, order, text, columnName, createdAt }) => ({
        cardId,
        order,
        text,
        columnName,
        createdAt,
      })),
      nextAfter: page.nextAfter,
    };
  }

  private async moderationTopic(db: Query, seriesId: string, topicId: string) {
    if (!(await this.registry(db, seriesId, [topicId])).size)
      throw new AnalyticsReviewError(NOT_FOUND);
    const report = await this.readReport(db, seriesId);
    const available = report?.available ? report : undefined;
    const published = available?.document.topics.find(
      ({ id }) => id === topicId,
    );
    const membership =
      available && (await this.hasComposition(db, seriesId, topicId))
        ? topicId
        : null;
    return { available, published, membership };
  }

  async combinedModerationCards(
    db: Query,
    seriesId: string,
    userId: string,
    sessionId: string,
    topicId: string,
    cursor?: PublishedCardsCursor,
  ) {
    const { available, published, membership } = await this.moderationTopic(
      db,
      seriesId,
      topicId,
    );
    return this.combinedCardsPage(db, {
      seriesId,
      userId,
      sessionId,
      topicKey: topicId,
      topicId,
      report: available,
      mode: published && !membership ? 'examples' : 'composition',
      membership,
      examples: published?.sources ?? [],
      includeExcluded: true,
      cursor,
    });
  }

  async publishedTasks(
    db: Query,
    seriesId: string,
    userId: string,
    sessionId: string,
    request: TopicTasksRequest & { generationId: string },
  ) {
    const { report, topic, membership } = await this.publishedTopic(
      db,
      seriesId,
      request.topicKey,
      request.generationId,
      request.cursor,
    );
    return readTopicTasks(db, {
      seriesId,
      userId,
      sessionId,
      report,
      topicId: topic.id ?? null,
      membership,
      examples: topic.sources,
      request,
    });
  }

  async moderationTasks(
    db: Query,
    seriesId: string,
    userId: string,
    sessionId: string,
    request: TopicTasksRequest,
  ) {
    const topicId = request.topicKey;
    const { available, published, membership } = await this.moderationTopic(
      db,
      seriesId,
      topicId,
    );
    if (!available)
      throw new AnalyticsReviewError('ANALYTICS_REPORT_NOT_FOUND');
    if (request.generationId && available.generationId !== request.generationId)
      throw new AnalyticsReviewError('ANALYTICS_REPORT_CHANGED');
    return readTopicTasks(db, {
      seriesId,
      userId,
      sessionId,
      report: available,
      topicId,
      membership,
      examples: published?.sources ?? [],
      request,
    });
  }

  private async combinedCardsPage(
    db: Query,
    {
      seriesId,
      userId,
      sessionId,
      topicKey,
      report,
      mode,
      membership,
      examples,
      topicId,
      includeExcluded,
      cursor,
    }: {
      seriesId: string;
      userId: string;
      sessionId: string;
      topicKey: string;
      report?: ReportRow;
      mode: 'composition' | 'examples';
      membership: string | null;
      examples: AnalyticsReportTopic['sources'];
      topicId: string | null;
      includeExcluded: boolean;
      cursor?: PublishedCardsCursor;
    },
  ) {
    const page = await visibleAnalyticsCards(
      db,
      seriesId,
      userId,
      report?.manifest ?? [],
      membership,
      membership ? [] : examples,
      cursor?.after,
      { topicId, includeExcluded },
    );
    const revision = digest([
      'combined',
      sessionId,
      seriesId,
      report?.generationId ?? null,
      topicKey,
      mode,
      includeExcluded ? (await this.baseline(db, seriesId)).revision : null,
      page.visibleDigest,
    ]);
    if (cursor && (cursor.revision !== revision || !page.afterVisible))
      throw new AnalyticsReviewError('ANALYTICS_REPORT_CHANGED');
    return {
      generationId: report?.generationId ?? null,
      revision,
      mode,
      rows: page.rows.map(combinedCard),
      nextAfter: page.nextAfter,
    };
  }

  private async hasComposition(db: Query, seriesId: string, topicId: string) {
    const { rowCount } = await db.query(
      `SELECT 1 FROM retro_analytics.report_topics WHERE series_id=$1 AND topic_id=$2 AND composition_available`,
      [seriesId, topicId],
    );
    return Boolean(rowCount);
  }

  async cards(
    db: Query,
    seriesId: string,
    topicId: string,
    userId: string,
    kind: 'included' | 'excluded',
    after?: string,
  ) {
    const { revision } = await this.baseline(db, seriesId);
    const report = await this.readReport(db, seriesId);
    if (!(await this.registry(db, seriesId, [topicId])).size)
      throw new AnalyticsReviewError(NOT_FOUND);
    if (kind === 'included') {
      if (
        !report?.available ||
        !(await this.hasComposition(db, seriesId, topicId))
      )
        throw new AnalyticsReviewError(COMPOSITION_UNAVAILABLE);
      const page = await visibleAnalyticsCards(
        db,
        seriesId,
        userId,
        report.manifest,
        topicId,
        [],
        after,
      );
      return {
        revision,
        rows: page.rows.map(({ boardId, cardId, order, text }) => ({
          boardId,
          cardId,
          order,
          text,
        })),
        nextAfter: page.nextAfter,
      };
    }
    const { rows } = await db.query<CardRow>(
      `WITH members AS (
        SELECT x.card_id FROM retro_analytics.topic_card_exclusions x
          WHERE x.series_id=$1 AND x.topic_id=$2
          AND ($3::uuid IS NULL OR x.card_id>$3)
        ORDER BY x.card_id LIMIT $4
      )
      SELECT CASE WHEN permitted.visible THEN b.id END AS "boardId",
        m.card_id AS "cardId",CASE WHEN permitted.visible THEN ord."order" END AS "order",
        CASE WHEN permitted.visible THEN k.text END AS text
      FROM members m JOIN public.column_cards k ON k.id=m.card_id
      JOIN public.board_columns c ON c.id=k.column_id JOIN public.boards b ON b.id=c.board_id
      LEFT JOIN jsonb_to_recordset($5) AS ord(id uuid,"order" int) ON ord.id=b.id
      CROSS JOIN LATERAL (
        SELECT b.series_id=$1 AND (${analyticsCardVisibleSql('$6')}) AS visible
      ) permitted
      ORDER BY m.card_id`,
      [
        seriesId,
        topicId,
        after ?? null,
        PAGE_SIZE + 1,
        JSON.stringify(report?.available ? report.manifest : []),
        userId,
      ],
    );
    const page = rows.slice(0, PAGE_SIZE);
    return {
      revision,
      rows: page,
      nextAfter: rows.length > PAGE_SIZE ? page.at(-1)!.cardId : null,
    };
  }

  private async switchStatus(
    db: Query,
    seriesId: string,
    topic: RegistryTopic,
    status: TopicState['status'],
    revision: string,
  ) {
    if (topic.status === status) return topic.resolutionId;
    const {
      rows: [updated],
    } = await db.query<{ resolutionId: string | null }>(
      `WITH updated AS (
        UPDATE retro_analytics.topics SET status=$3,
          resolution_id=CASE WHEN $3='resolved' THEN $4 ELSE resolution_id END,
          resolved_at=CASE WHEN $3='resolved' THEN clock_timestamp() ELSE resolved_at END,
          reopened_at=CASE WHEN $3='open' THEN clock_timestamp() ELSE reopened_at END
        WHERE series_id=$1 AND id=$2 RETURNING resolution_id
      )
      INSERT INTO retro_analytics.topic_status_history(series_id,topic_id,revision,status,resolution_id)
      SELECT $1,$2,$5,$3,resolution_id FROM updated RETURNING resolution_id AS "resolutionId"`,
      [seriesId, topic.id, status, randomUUID(), revision],
    );
    return updated.resolutionId;
  }

  private async assertFree(
    db: Query,
    seriesId: string,
    topic: CheckedTopic,
    newBranch: boolean,
  ) {
    const { rowCount } = await db.query(
      `SELECT 1 WHERE ($4 AND EXISTS (
        SELECT 1 FROM retro_analytics.report_topics WHERE series_id=$1 AND topic_id=$2
      )) OR EXISTS (
        SELECT 1 FROM retro_analytics.report_topic_members m
        WHERE m.series_id=$1 AND m.topic_id<>$2 AND m.card_id=ANY($3::uuid[])
        AND NOT EXISTS (SELECT 1 FROM retro_analytics.topic_card_exclusions e
          WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id)
      ) OR EXISTS (
        SELECT 1 FROM retro_analytics.topic_card_exclusions e
        WHERE e.series_id=$1 AND e.topic_id=$2 AND e.card_id=ANY($3::uuid[])
      )`,
      [
        seriesId,
        topic.topicId,
        topic.members.map(({ cardId }) => cardId),
        newBranch,
      ],
    );
    if (rowCount) throw new AnalyticsReviewError(CONFLICT);
  }

  // Remove affected alternatives and replace a changed recurrence with an
  // opaque new ID. An owner who read earlier evidence must review it again.
  private async invalidateProposals(
    db: Query,
    seriesId: string,
    topicId: string,
    {
      cardIds,
      resolutionId,
      preserveChoices = false,
      exceptId,
    }: {
      cardIds?: ReadonlySet<string>;
      resolutionId?: string | null;
      preserveChoices?: boolean;
      exceptId?: string;
    } = {},
  ) {
    const current = await this.proposals(db, seriesId);
    const changed: Proposal[] = [];
    const removed: string[] = [];
    const revise = (p: RecurrenceProposal): RecurrenceProposal | undefined => {
      if (p.topicId !== topicId) return p;
      if (!cardIds) {
        if (!resolutionId) return;
        return p.resolutionId === resolutionId
          ? p
          : { ...p, id: randomUUID(), resolutionId };
      }
      const evidence = p.evidence.filter(({ cardId }) => !cardIds.has(cardId));
      const members = p.topic?.members.filter(
        ({ cardId }) => !cardIds.has(cardId),
      );
      if (
        evidence.length === p.evidence.length &&
        members?.length === p.topic?.members.length
      )
        return p;
      if (!evidence.length) return;
      const topic =
        p.topic && members && meetingCount(members) >= 2
          ? { ...p.topic, members, observationStale: true }
          : undefined;
      return { ...p, id: randomUUID(), evidence, topic };
    };
    for (const proposal of current) {
      if (proposal.id === exceptId) continue;
      if (proposal.kind === 'recurrence') {
        const updated = revise(proposal);
        if (updated === proposal) continue;
        removed.push(proposal.id);
        if (updated) changed.push(updated);
      } else {
        const choices = proposal.choices.flatMap((choice): MatchChoice[] => {
          if (choice.topic.topicId !== topicId) return [choice];
          if (
            !preserveChoices &&
            cardIds &&
            choice.topic.members.some(({ cardId }) => cardIds.has(cardId))
          )
            return [];
          if (!choice.recurrence) return [choice];
          const recurrence = revise(choice.recurrence);
          // When the resolution changes, that alternative must be recalculated
          // to include any newly eligible evidence.
          if (!cardIds) return [];
          return recurrence === choice.recurrence
            ? [choice]
            : [{ ...choice, id: randomUUID(), recurrence }];
        });
        if (
          choices.length === proposal.choices.length &&
          choices.every((c, i) => c === proposal.choices[i])
        )
          continue;
        removed.push(proposal.id);
        if (choices.length)
          changed.push({
            ...proposal,
            id: randomUUID(),
            choices,
            signature: digest(choices.map(({ key }) => key).sort()),
          });
      }
    }
    if (!removed.length) return;
    await db.query(
      'DELETE FROM retro_analytics.moderation_proposals WHERE series_id=$1 AND id=ANY($2::uuid[])',
      [seriesId, removed],
    );
    await this.writeProposals(db, seriesId, changed);
  }

  private async changeCard(
    db: Query,
    seriesId: string,
    report: ReportRow | undefined,
    topicId: string,
    cardId: string,
    kind: 'exclude' | 'restore',
  ) {
    const {
      rows: [current],
    } = await db.query<{
      verified: boolean;
      excluded: boolean;
      busy: boolean;
      member: boolean;
    }>(
      `SELECT EXISTS (SELECT 1 FROM retro_analytics.report_topic_members
        WHERE series_id=$1 AND topic_id=$2 AND card_id=$3) AS verified,
        EXISTS (SELECT 1 FROM retro_analytics.topic_card_exclusions
          WHERE series_id=$1 AND topic_id=$2 AND card_id=$3) AS excluded,
        EXISTS (SELECT 1 FROM retro_analytics.report_topic_members m
          WHERE m.series_id=$1 AND m.topic_id<>$2 AND m.card_id=$3 AND NOT EXISTS (
            SELECT 1 FROM retro_analytics.topic_card_exclusions e
            WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id
          )) AS busy,
        EXISTS (SELECT 1 FROM retro_analytics.report_topics
          WHERE series_id=$1 AND topic_id=$2 AND composition_available) AS member`,
      [seriesId, topicId, cardId],
    );
    if (kind === 'exclude') {
      await this.requireCurrentReport(db, seriesId, report);
      if (current.excluded) return false;
      if (!current.verified) {
        const pending = await this.proposals(db, seriesId);
        const references = (p: RecurrenceProposal) =>
          p.topicId === topicId && p.evidence.some((m) => m.cardId === cardId);
        if (
          !pending.some((p) =>
            p.kind === 'recurrence'
              ? references(p)
              : p.choices.some(
                  ({ recurrence }) => recurrence && references(recurrence),
                ),
          )
        ) {
          throw new AnalyticsReviewError(
            current.member ? NOT_FOUND : COMPOSITION_UNAVAILABLE,
          );
        }
      }
      await db.query(
        'INSERT INTO retro_analytics.topic_card_exclusions(series_id,topic_id,card_id) VALUES($1,$2,$3)',
        [seriesId, topicId, cardId],
      );
      await this.invalidateProposals(db, seriesId, topicId, {
        cardIds: new Set([cardId]),
      });
    } else {
      if (!current.excluded) throw new AnalyticsReviewError(NOT_FOUND);
      if (current.verified) {
        const {
          rows: [sources],
        } = await db.query<{ current: boolean }>(
          `SELECT ${ANALYTICS_REPORT_SOURCES_CURRENT_SQL} AS current`,
          [seriesId],
        );
        if (!report?.available || !sources.current || current.busy) {
          // The rule is removed now. The card can rejoin after an eligible
          // calculation validates this relationship again.
          await db.query(
            'DELETE FROM retro_analytics.report_topic_members WHERE series_id=$1 AND topic_id=$2 AND card_id=$3',
            [seriesId, topicId, cardId],
          );
          current.verified = false;
        }
      }
      await db.query(
        'DELETE FROM retro_analytics.topic_card_exclusions WHERE series_id=$1 AND topic_id=$2 AND card_id=$3',
        [seriesId, topicId, cardId],
      );
    }
    if (current.verified)
      await db.query(
        'UPDATE retro_analytics.report_topics SET observation_stale=true WHERE series_id=$1 AND topic_id=$2',
        [seriesId, topicId],
      );
    return current.verified;
  }

  private async decide(
    db: Query,
    seriesId: string,
    ownerId: string,
    report: ReportRow,
    revision: string,
    action: Extract<ModerationAction, { proposalId: string }>,
  ) {
    const {
      rows: [stored],
    } = await db.query<{ payload: Proposal }>(
      'SELECT payload FROM retro_analytics.moderation_proposals WHERE series_id=$1 AND id=$2',
      [seriesId, action.proposalId],
    );
    if (!stored) throw new AnalyticsReviewError(NOT_FOUND);
    const proposal = stored.payload;
    const boardIds = report.manifest.map(({ id }) => id);
    if (action.kind === 'decide_match' && proposal.kind === 'match') {
      const choice = proposal.choices.find(({ id }) => id === action.choiceId);
      if (action.choiceId && !choice) throw new AnalyticsReviewError(NOT_FOUND);
      if (action.resolutionDecision !== undefined) {
        if (!choice || choice.kind !== 'existing') invalid();
        await this.acceptResolvedMatch(
          db,
          seriesId,
          ownerId,
          report,
          revision,
          proposal.id,
          choice,
          action.resolutionDecision,
        );
      } else if (choice) {
        await this.assertLiveMembers(db, seriesId, ownerId, report.manifest, [
          ...choice.topic.members,
          ...(choice.recurrence?.evidence ?? []),
        ]);
        const target =
          choice.kind === 'existing'
            ? (await this.registry(db, seriesId, [choice.topic.topicId])).get(
                choice.topic.topicId,
              )
            : undefined;
        if (choice.kind === 'existing' && !target)
          throw new AnalyticsReviewError(NOT_FOUND);
        if (
          choice.recurrence &&
          choice.recurrence.resolutionId !== target?.resolutionId
        )
          throw new AnalyticsReviewError(CHANGED);
        const merge = target?.status === 'open';
        const accepted = merge
          ? await this.mergeTopicMembers(
              db,
              seriesId,
              target,
              report.manifest,
              await this.matchMembers(
                db,
                seriesId,
                target.id,
                choice.topic.members,
                [],
              ),
              proposal.group === undefined ? choice.topic : undefined,
              proposal.group === undefined ? 'match' : undefined,
              choice.retainedText,
            )
          : {
              ...choice.topic,
              ...(choice.retainedText && {
                title: choice.retainedText.title || choice.topic.title,
                observation:
                  choice.retainedText.observation || choice.topic.observation,
                observationStale: true,
              }),
            };
        await this.assertFree(db, seriesId, accepted, !merge);
        await this.writeTopics(db, seriesId, boardIds, [accepted]);
        if (choice.recurrence)
          await this.appendRecurrence(db, seriesId, choice.recurrence);
      }
      await db.query(
        `INSERT INTO retro_analytics.topic_match_decisions(series_id,signature,choice_key,topic_id)
         VALUES($1,$2,$3,$4) ON CONFLICT(series_id,signature) DO UPDATE SET
         choice_key=EXCLUDED.choice_key,topic_id=EXCLUDED.topic_id`,
        [
          seriesId,
          proposal.signature,
          choice?.key ?? null,
          choice?.topic.topicId ?? null,
        ],
      );
    } else if (
      (action.kind === 'decide_recurrence' ||
        action.kind === 'decide_recurrence_card') &&
      proposal.kind === 'recurrence'
    ) {
      await this.decideRecurrence(
        db,
        seriesId,
        ownerId,
        report,
        revision,
        proposal,
        action,
      );
    } else {
      throw new AnalyticsReviewError(NOT_FOUND);
    }
    await db.query(
      'DELETE FROM retro_analytics.moderation_proposals WHERE series_id=$1 AND id=$2',
      [seriesId, action.proposalId],
    );
  }

  private async appendRecurrence(
    db: Query,
    seriesId: string,
    proposal: RecurrenceProposal,
  ) {
    const sameEpisode = (await this.proposals(db, seriesId)).filter(
      (pending): pending is RecurrenceProposal =>
        pending.kind === 'recurrence' &&
        pending.topicId === proposal.topicId &&
        pending.resolutionId === proposal.resolutionId,
    );
    if (!sameEpisode.length) {
      await this.writeProposals(db, seriesId, [proposal]);
      return;
    }
    const evidence = new Map(
      [...sameEpisode, proposal].flatMap(({ evidence }) =>
        evidence.map((member) => [member.cardId, member] as const),
      ),
    );
    await db.query(
      'DELETE FROM retro_analytics.moderation_proposals WHERE series_id=$1 AND id=ANY($2::uuid[])',
      [seriesId, sameEpisode.map(({ id }) => id)],
    );
    await this.writeProposals(db, seriesId, [
      { ...proposal, evidence: [...evidence.values()] },
    ]);
  }

  private async assertLiveMembers(
    db: Query,
    seriesId: string,
    ownerId: string,
    manifest: AnalyticsStoredReport['manifest'],
    selected: readonly Member[],
  ) {
    const { rows } = await db.query<{
      cardId: string;
      columnId: string;
      columnName: string;
      parentId: string | null;
      text: string;
      createdAt: string;
    }>(
      `SELECT k.id AS "cardId",c.id AS "columnId",c.name AS "columnName",
         k.parent_id AS "parentId",k.text,${iso('k.created_at')} AS "createdAt"
       FROM jsonb_to_recordset($2::jsonb) AS wanted("boardId" uuid,"cardId" uuid)
       JOIN public.column_cards k ON k.id=wanted."cardId"
       JOIN public.board_columns c ON c.id=k.column_id AND c.board_id=wanted."boardId"
       JOIN public.boards b ON b.id=c.board_id AND b.series_id=$1
       WHERE ${analyticsCardVisibleSql('$3')}`,
      [seriesId, JSON.stringify(selected), ownerId],
    );
    const live = new Map(rows.map((row) => [row.cardId, row]));
    const orders = new Map(manifest.map(({ id, order }) => [id, order]));
    if (
      selected.some((member) => {
        const card = live.get(member.cardId);
        return (
          !card ||
          orders.get(member.boardId) !== member.order ||
          card.createdAt !== member.createdAt ||
          analyticsCardVersion(
            card.columnId,
            card.columnName,
            card.parentId,
            card.text,
          ) !== member.versionDigest
        );
      })
    )
      throw new AnalyticsReviewError(SOURCE_CHANGED);
  }

  private async acceptResolvedMatch(
    db: Query,
    seriesId: string,
    ownerId: string,
    report: ReportRow,
    revision: string,
    proposalId: string,
    choice: MatchChoice,
    decision: 'keep' | 'reopen',
  ) {
    const topicId = choice.topic.topicId;
    const topic = (await this.registry(db, seriesId, [topicId])).get(topicId);
    if (topic?.status !== 'resolved' || !topic.resolutionId) invalid();
    const recurrence = choice.recurrence;
    if (recurrence && recurrence.resolutionId !== topic.resolutionId)
      throw new AnalyticsReviewError(CHANGED);

    const evidence = recurrence?.evidence ?? [];
    const reviewed = new Set(evidence.map(({ cardId }) => cardId));
    const candidates = [...choice.topic.members, ...evidence];
    await this.assertLiveMembers(
      db,
      seriesId,
      ownerId,
      report.manifest,
      candidates,
    );
    const accepted = await this.mergeTopicMembers(
      db,
      seriesId,
      topic,
      report.manifest,
      await this.matchMembers(db, seriesId, topicId, candidates, evidence),
      undefined,
      undefined,
      choice.retainedText,
    );
    await this.assertFree(db, seriesId, accepted, false);
    await this.writeTopics(
      db,
      seriesId,
      report.manifest.map(({ id }) => id),
      [accepted],
    );
    if (recurrence) {
      await this.writeRecurrenceCards(
        db,
        seriesId,
        evidence.map(
          (member): RecurrenceCard => ({
            ...member,
            topicId,
            resolutionId: recurrence.resolutionId,
            decision: decision === 'keep' ? 'include' : 'confirm',
          }),
        ),
      );
      await this.invalidateProposals(db, seriesId, topicId, {
        cardIds: reviewed,
        preserveChoices: true,
        exceptId: proposalId,
      });
    }
    if (decision === 'reopen')
      await this.switchStatus(db, seriesId, topic, 'open', revision);
  }

  private async matchMembers(
    db: Query,
    seriesId: string,
    topicId: string,
    candidates: readonly Member[],
    evidence: readonly Member[],
  ) {
    const reviewed = new Set(evidence.map(({ cardId }) => cardId));
    const recorded = await this.findRecurrenceCards(db, seriesId, candidates);
    const dismissed = await this.findDismissed(
      db,
      seriesId,
      candidates.map(({ cardId }) => cardId),
    );
    const withheld = new Set(
      dismissed
        .filter((row) => row.topicId === topicId)
        .map(({ cardId }) => cardId),
    );
    for (const row of recorded) {
      if (row.topicId !== topicId) continue;
      if (
        row.decision === 'dismiss' ||
        row.decision === 'exclude' ||
        (row.decision === 'pending' && !reviewed.has(row.cardId))
      )
        withheld.add(row.cardId);
    }
    if (evidence.some(({ cardId }) => withheld.has(cardId)))
      throw new AnalyticsReviewError(CHANGED);
    return candidates.filter(({ cardId }) => !withheld.has(cardId));
  }

  private async decideRecurrence(
    db: Query,
    seriesId: string,
    ownerId: string,
    report: ReportRow,
    revision: string,
    proposal: RecurrenceProposal,
    action: Extract<
      ModerationAction,
      { kind: 'decide_recurrence' | 'decide_recurrence_card' }
    >,
  ) {
    const topic = (await this.registry(db, seriesId, [proposal.topicId])).get(
      proposal.topicId,
    );
    if (!topic || topic.resolutionId !== proposal.resolutionId)
      throw new AnalyticsReviewError(CHANGED);
    const selected =
      action.kind === 'decide_recurrence_card'
        ? proposal.evidence.filter(({ cardId }) => cardId === action.cardId)
        : proposal.evidence;
    if (!selected.length) throw new AnalyticsReviewError(NOT_FOUND);
    await this.assertLiveMembers(
      db,
      seriesId,
      ownerId,
      report.manifest,
      selected,
    );
    const previous = await this.findRecurrenceCards(db, seriesId, selected);
    if (
      previous.some(
        (row) => row.topicId === topic.id && row.decision !== 'pending',
      )
    )
      throw new AnalyticsReviewError(CHANGED);

    const chosen = new Set(selected.map(({ cardId }) => cardId));
    await this.writeRecurrenceCards(
      db,
      seriesId,
      proposal.evidence.map((member) => ({
        ...member,
        topicId: topic.id,
        resolutionId: proposal.resolutionId,
        decision: chosen.has(member.cardId) ? action.decision : 'pending',
      })),
    );
    if (action.decision === 'exclude') {
      await this.changeCard(
        db,
        seriesId,
        report,
        topic.id,
        action.cardId,
        'exclude',
      );
      return;
    }
    if (action.decision === 'dismiss') {
      await db.query(
        `INSERT INTO retro_analytics.topic_recurrence_dismissals
           (series_id,topic_id,resolution_id,board_id,card_id,version_digest)
         SELECT $1,$2,$3,d."boardId",d."cardId",d."versionDigest"
         FROM jsonb_to_recordset($4) AS d("boardId" uuid,"cardId" uuid,"versionDigest" text)
         ON CONFLICT DO NOTHING`,
        [seriesId, topic.id, proposal.resolutionId, JSON.stringify(selected)],
      );
      return;
    }

    const accepted = await this.mergeTopicMembers(
      db,
      seriesId,
      topic,
      report.manifest,
      selected,
      proposal.topic,
      action.kind === 'decide_recurrence' ? 'recurrence' : undefined,
    );
    await this.assertFree(db, seriesId, accepted, false);
    await this.writeTopics(
      db,
      seriesId,
      report.manifest.map(({ id }) => id),
      [accepted],
    );
    if (action.decision === 'confirm')
      await this.switchStatus(db, seriesId, topic, 'open', revision);
    if (action.kind === 'decide_recurrence_card')
      await this.invalidateProposals(db, seriesId, topic.id, {
        cardIds: new Set([action.cardId]),
      });
    else await this.invalidateProposals(db, seriesId, topic.id);
  }

  private async mergeTopicMembers(
    db: Query,
    seriesId: string,
    topic: RegistryTopic,
    manifest: AnalyticsStoredReport['manifest'],
    selected: readonly Member[],
    candidate?: CheckedTopic,
    candidateText?: 'match' | 'recurrence',
    retainedText?: TopicText,
  ): Promise<CheckedTopic> {
    const {
      rows: [current],
    } = await db.query<{ title: string; observation: string }>(
      'SELECT title,observation FROM retro_analytics.report_topics WHERE series_id=$1 AND topic_id=$2',
      [seriesId, topic.id],
    );
    const { rows: prior } = await db.query<Member>(
      `SELECT m.board_id AS "boardId",m.card_id AS "cardId",m.version_digest AS "versionDigest",
         ord."order",${iso('c.created_at')} AS "createdAt"
       FROM (
         SELECT member.board_id,member.card_id,member.version_digest
         FROM retro_analytics.report_topic_members member
         WHERE member.series_id=$1 AND member.topic_id=$2
         UNION
         SELECT h.board_id,h.card_id,h.version_digest
         FROM jsonb_to_recordset($4::jsonb) AS known("boardId" uuid,"cardId" uuid,"versionDigest" text)
         JOIN retro_analytics.topic_members h ON h.series_id=$1 AND h.topic_id=$2
           AND h.board_id=known."boardId" AND h.card_id=known."cardId" AND h.version_digest=known."versionDigest"
       ) m
       JOIN public.column_cards c ON c.id=m.card_id
       JOIN jsonb_to_recordset($3) AS ord(id uuid,"order" int) ON ord.id=m.board_id
       WHERE NOT EXISTS (
         SELECT 1 FROM retro_analytics.topic_card_exclusions e
         WHERE e.series_id=$1 AND e.topic_id=$2 AND e.card_id=m.card_id
       )`,
      [
        seriesId,
        topic.id,
        JSON.stringify(manifest),
        JSON.stringify(
          current || candidateText === 'match'
            ? []
            : (candidate?.members ?? []),
        ),
      ],
    );
    return {
      topicId: topic.id,
      members: joinedMembers(prior, selected),
      title:
        current?.title ||
        (candidateText === 'match' ? candidate?.title : undefined) ||
        retainedText?.title ||
        topic.title ||
        (candidateText === 'recurrence' ? candidate?.title : undefined) ||
        '',
      observation:
        current?.observation ||
        (candidateText === 'match' ? candidate?.observation : undefined) ||
        retainedText?.observation ||
        (candidateText === 'recurrence' ? candidate?.observation : undefined) ||
        '',
      observationStale: true,
    };
  }

  async change(
    db: Query,
    seriesId: string,
    ownerId: string,
    expectedRevision: string,
    action: ModerationAction,
  ) {
    const { revision: currentRevision } = await this.baseline(db, seriesId);
    if (currentRevision !== expectedRevision)
      throw new AnalyticsReviewError(CHANGED);
    const revision = randomUUID();
    const report = await this.readReport(db, seriesId);
    let update = true;
    if ('proposalId' in action) {
      const current = await this.requireCurrentReport(db, seriesId, report);
      await this.decide(db, seriesId, ownerId, current, revision, action);
    } else {
      const topic = (await this.registry(db, seriesId, [action.topicId])).get(
        action.topicId,
      );
      if (!topic) throw new AnalyticsReviewError(NOT_FOUND);
      if (action.kind === 'exclude' || action.kind === 'restore') {
        update = await this.changeCard(
          db,
          seriesId,
          report,
          topic.id,
          action.cardId,
          action.kind,
        );
      } else if (action.kind === 'edit') {
        await this.requireCurrentReport(db, seriesId, report);
        const result = await db.query(
          `UPDATE retro_analytics.report_topics SET title=$3,observation=$4,observation_stale=false
           WHERE series_id=$1 AND topic_id=$2`,
          [seriesId, topic.id, action.title, action.observation],
        );
        if (!result.rowCount) throw new AnalyticsReviewError(NOT_FOUND);
        await db.query(
          'UPDATE retro_analytics.topics SET title=$3 WHERE series_id=$1 AND id=$2',
          [seriesId, topic.id, action.title],
        );
      } else {
        if (report) await this.requireCurrentReport(db, seriesId, report);
        const status = action.kind === 'resolve' ? 'resolved' : 'open';
        const resolutionId = await this.switchStatus(
          db,
          seriesId,
          topic,
          status,
          revision,
        );
        if (topic.status !== status) {
          if (
            resolutionId &&
            topic.resolutionId &&
            resolutionId !== topic.resolutionId
          )
            await db.query(
              `INSERT INTO retro_analytics.topic_recurrence_cards
                 (series_id,topic_id,resolution_id,board_id,card_id,version_digest,decision)
               SELECT series_id,topic_id,$4,board_id,card_id,version_digest,decision
               FROM retro_analytics.topic_recurrence_cards
               WHERE series_id=$1 AND topic_id=$2 AND resolution_id=$3 AND decision='pending'
               ON CONFLICT DO NOTHING`,
              [seriesId, topic.id, topic.resolutionId, resolutionId],
            );
          await this.invalidateProposals(db, seriesId, topic.id, {
            resolutionId,
          });
        }
      }
    }
    if (report && update)
      await this.updateDocument(
        db,
        seriesId,
        report.manifest,
        report.document.topics,
      );
    await this.advance(db, seriesId, revision);
    return this.view(db, seriesId, ownerId);
  }
}
