import type { AnalyticsSourceSnapshot } from './source';
import type { AnalyticsTopic } from './topics';

type TopicEvidence = {
  index: number;
  cardIds: AnalyticsTopic['cardIds'];
  meetings: AnalyticsTopic['meetings'];
  sources: { boardId: string; cardId: string }[];
  input: string;
};

const maxTopicsPerRequest = 16;
const maxTopicBytesPerRequest = 320 * 1024;
const maxSourcesPerTopic = 6;

export class AnalyticsReportError extends Error {
  constructor(
    readonly code: 'ANALYTICS_REPORT_INPUT' | 'ANALYTICS_REPORT_RESPONSE',
  ) {
    super(code);
  }
}

function representatives<T>(values: readonly T[], max: number): T[] {
  if (max < 1) return [];
  if (values.length <= max) return [...values];
  if (max === 1) return [values[Math.floor(values.length / 2)]];
  return Array.from(
    { length: max },
    (_, index) => values[Math.round((index * (values.length - 1)) / (max - 1))],
  );
}

export function buildAnalyticsReportBatches(
  snapshot: AnalyticsSourceSnapshot,
  topics: readonly AnalyticsTopic[],
  maxExamplesPerTopic = maxSourcesPerTopic,
) {
  const cards = new Map(
    snapshot.meetings.flatMap((meeting) => {
      const columns = new Map(
        meeting.columns.map(({ id, name }) => [id, name]),
      );
      return meeting.cards.map(
        ({ id, columnId, text }) =>
          [
            id.toLowerCase(),
            {
              boardId: meeting.id,
              cardId: id,
              order: meeting.order,
              column: columns.get(columnId),
              text,
            },
          ] as const,
      );
    }),
  );
  const eligibleCardIds = new Set<string>();
  const batches: TopicEvidence[][] = [];
  let batch: TopicEvidence[] = [];
  let bytes = 0;
  const flush = () => {
    if (!batch.length) return;
    batches.push(batch);
    batch = [];
    bytes = 0;
  };
  for (const [index, topic] of topics.entries()) {
    if (topic.cardIds.length < 2) continue;
    const members = topic.cardIds.map((id) => {
      const member = cards.get(id);
      if (!member || member.column === undefined)
        throw new AnalyticsReportError('ANALYTICS_REPORT_INPUT');
      return member;
    });
    const byMeeting = new Map<string, (typeof members)[number]>();
    for (const member of members) {
      if (!byMeeting.has(member.boardId)) byMeeting.set(member.boardId, member);
    }
    if (byMeeting.size < 2) continue;
    for (const { cardId } of members) eligibleCardIds.add(cardId);
    const observationCounts = topic.meetings.map(({ order, cardCount }) => ({
      meeting: order,
      cardCount,
    }));
    const encode = (maxExamples: number) => {
      const acrossMeetings = representatives(
        [...byMeeting.values()],
        maxExamples,
      );
      const sampledIds = new Set(acrossMeetings.map(({ cardId }) => cardId));
      const selected = acrossMeetings.concat(
        representatives(
          members.filter(({ cardId }) => !sampledIds.has(cardId)),
          maxExamples - acrossMeetings.length,
        ),
      );
      const input = JSON.stringify({
        index,
        observationCounts,
        examples: selected.map(({ order, column, text }) => ({
          meeting: order,
          column,
          text,
        })),
      });
      return { input, inputBytes: Buffer.byteLength(input) + 1, selected };
    };
    const preferred = encode(maxExamplesPerTopic);
    const { input, inputBytes, selected } =
      preferred.inputBytes > maxTopicBytesPerRequest &&
      maxExamplesPerTopic > maxSourcesPerTopic
        ? encode(maxSourcesPerTopic)
        : preferred;
    if (inputBytes > maxTopicBytesPerRequest)
      throw new AnalyticsReportError('ANALYTICS_REPORT_INPUT');
    if (
      batch.length === maxTopicsPerRequest ||
      bytes + inputBytes > maxTopicBytesPerRequest
    )
      flush();
    batch.push({
      index,
      cardIds: topic.cardIds,
      meetings: topic.meetings,
      sources: selected
        .slice(0, maxSourcesPerTopic)
        .map(({ boardId, cardId }) => ({ boardId, cardId })),
      input,
    });
    bytes += inputBytes;
  }
  flush();
  const languageExamples = JSON.stringify(
    representatives(
      [...cards.values()].filter(({ cardId }) => eligibleCardIds.has(cardId)),
      12,
    ).map(({ text }) => text.slice(0, 320)),
  );
  return batches.map((topics) => ({
    input:
      '{"languageExamples":' +
      languageExamples +
      ',"topics":[' +
      topics.map((topic) => topic.input).join(',') +
      ']}',
    topics,
  }));
}

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim().length > 0 &&
    !Array.from(value, (character) => character.charCodeAt(0)).some(
      (code) => code < 32 || code === 127,
    )
  );
}

export function decodeAnalyticsReport(
  text: string,
  batch: ReturnType<typeof buildAnalyticsReportBatches>[number],
) {
  const invalid = () => new AnalyticsReportError('ANALYTICS_REPORT_RESPONSE');
  let rows: unknown;
  try {
    rows = (JSON.parse(text) as { topics?: unknown } | null)?.topics;
  } catch {
    throw invalid();
  }
  if (!Array.isArray(rows) || rows.length !== batch.topics.length)
    throw invalid();
  const selected = new Map(
    batch.topics.map((evidence) => [evidence.index, evidence]),
  );
  const declarations = new Map<
    number,
    { title: string; observation: string }
  >();
  for (const row of rows as (Record<string, unknown> | null)[]) {
    if (
      typeof row?.index !== 'number' ||
      !selected.has(row.index) ||
      declarations.has(row.index) ||
      !validText(row.title, 160) ||
      !validText(row.observation, 1200)
    )
      throw invalid();
    declarations.set(row.index, {
      title: row.title.trim(),
      observation: row.observation.trim(),
    });
  }
  return batch.topics.map(({ index, cardIds, meetings, sources }) => {
    const declaration = declarations.get(index);
    if (!declaration) throw invalid();
    return { ...declaration, cardIds, meetings, sources };
  });
}
