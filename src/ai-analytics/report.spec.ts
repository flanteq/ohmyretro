import { buildAnalyticsReportBatches, decodeAnalyticsReport } from './report';
import type { AnalyticsSourceSnapshot } from './source';

const meeting = (order: number) => ({
  id: 'private-board-' + order,
  order,
  createdAt: '2026-01-01T00:00:00Z',
  lifecycleGeneration: '0',
  contentDigest: 'digest',
  columns: [{ id: 'internal-column', name: 'Что заметили', position: 0 }],
  cards: [
    {
      id: 'private-card-' + order,
      columnId: 'internal-column',
      parentId: null,
      text: 'Наблюдение со встречи ' + order,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ],
});

const localMeeting = meeting(2);
localMeeting.cards.push({
  ...localMeeting.cards[0],
  id: 'private-card-2b',
  text: 'Второе наблюдение с той же встречи',
});

const snapshot: AnalyticsSourceSnapshot = {
  version: 'analytics-source-v1',
  seriesId: 'private-series',
  meetings: [meeting(1), localMeeting, meeting(3), meeting(4)],
  digest: 'digest',
  canStart: true,
};

const topics = [
  {
    cardIds: ['private-card-1', 'private-card-3'],
    meetings: [
      { id: 'private-board-1', order: 1, cardCount: 1 },
      { id: 'private-board-3', order: 3, cardCount: 1 },
    ],
  },
  {
    cardIds: ['private-card-2', 'private-card-2b'],
    meetings: [{ id: 'private-board-2', order: 2, cardCount: 2 }],
  },
  {
    cardIds: ['private-card-4'],
    meetings: [{ id: 'private-board-4', order: 4, cardCount: 1 }],
  },
];

describe('analytics report evidence', () => {
  it('sends only cross-meeting evidence and uses it to choose the language', () => {
    const [batch] = buildAnalyticsReportBatches(snapshot, topics);
    expect(batch.input).not.toMatch(/private-|internal-column/);
    expect(JSON.parse(batch.input)).toEqual({
      languageExamples: ['Наблюдение со встречи 1', 'Наблюдение со встречи 3'],
      topics: [
        {
          index: 0,
          observationCounts: [
            { meeting: 1, cardCount: 1 },
            { meeting: 3, cardCount: 1 },
          ],
          examples: [
            {
              meeting: 1,
              column: 'Что заметили',
              text: 'Наблюдение со встречи 1',
            },
            {
              meeting: 3,
              column: 'Что заметили',
              text: 'Наблюдение со встречи 3',
            },
          ],
        },
      ],
    });
    expect(
      decodeAnalyticsReport(
        JSON.stringify({
          topics: [
            {
              index: 0,
              title: 'Проверка релиза',
              observation: 'Тема повторилась.',
              sources: [{ boardId: 'forged', cardId: 'forged' }],
            },
          ],
        }),
        batch,
      ),
    ).toEqual([
      {
        title: 'Проверка релиза',
        observation: 'Тема повторилась.',
        cardIds: topics[0].cardIds,
        meetings: topics[0].meetings,
        sources: [
          { boardId: 'private-board-1', cardId: 'private-card-1' },
          { boardId: 'private-board-3', cardId: 'private-card-3' },
        ],
      },
    ]);
  });

  it('returns no batches when all groups are limited to one meeting', () => {
    const localTopic = topics[1];
    expect(buildAnalyticsReportBatches(snapshot, topics.slice(1))).toEqual([]);
    expect(
      buildAnalyticsReportBatches(snapshot, [
        { ...localTopic, meetings: topics[0].meetings },
      ]),
    ).toEqual([]);
  });

  it('keeps eight examples within budget and uses the original sample for long escaped texts', () => {
    const meetings = Array.from({ length: 8 }, (_, index) =>
      meeting(index + 1),
    );
    const topic = {
      cardIds: meetings.flatMap(({ cards }) => cards.map(({ id }) => id)),
      meetings: meetings.map(({ id, order }) => ({ id, order, cardCount: 1 })),
    };
    const [expanded] = buildAnalyticsReportBatches(
      { ...snapshot, meetings },
      [topic],
      8,
    );
    const examples = (input: string) =>
      (
        JSON.parse(input) as {
          topics: { examples: unknown[] }[];
        }
      ).topics[0].examples;
    expect(examples(expanded.input)).toHaveLength(8);

    for (const { cards } of meetings)
      cards[0].text = 'a' + '\u0001'.repeat(7999);
    const longSnapshot = { ...snapshot, meetings };
    const original = buildAnalyticsReportBatches(longSnapshot, [topic]);
    expect(examples(original[0].input)).toHaveLength(6);
    expect(buildAnalyticsReportBatches(longSnapshot, [topic], 8)).toEqual(
      original,
    );
  });

  it.each([
    { topics: [] },
    { topics: [{ index: 1, title: 'Unknown', observation: 'Evidence' }] },
    { topics: [{ index: 0, title: 'Title', observation: 'a\0b' }] },
  ])('rejects missing, unknown or invalid topic output', (value) => {
    const [batch] = buildAnalyticsReportBatches(snapshot, topics);
    expect(() => decodeAnalyticsReport(JSON.stringify(value), batch)).toThrow(
      'ANALYTICS_REPORT_RESPONSE',
    );
  });
});
