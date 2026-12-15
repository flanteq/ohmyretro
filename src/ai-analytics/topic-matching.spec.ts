import { clusterAnalyticsTopicScopes } from './clustering';
import { buildAnalyticsReportBatches } from './report';
import { snapshotMembers, type KnownMember } from './review';
import type { AnalyticsSourceSnapshot } from './source';
import { analyticsTopicScopes, planAnalyticsTopics } from './topic-matching';

const resolvedAt = '2026-12-10T12:00:00.123400Z';
const justAfterResolution = '2026-12-10T12:00:00.123401Z';
const yesterday = '2026-12-09T12:00:00.000000Z';

function snapshot(
  first: [string, string][],
  second: [string, string][],
): AnalyticsSourceSnapshot {
  return {
    version: 'analytics-source-v1',
    seriesId: 'series',
    canStart: true,
    digest: 'digest',
    meetings: [first, second].map((entries, index) => ({
      id: `board-${index}`,
      order: index + 1,
      createdAt: yesterday,
      lifecycleGeneration: '2',
      contentDigest: 'digest',
      columns: [{ id: 'column', name: 'Чему научились', position: 0 }],
      cards: entries.map(([id, createdAt]) => ({
        id,
        text: `Evidence ${id}`,
        createdAt,
        columnId: 'column',
        parentId: null,
      })),
    })),
  };
}

function known(
  input: AnalyticsSourceSnapshot,
  topicId: string,
  cardIds: string[],
  state: 'open' | 'resolved' = 'open',
): KnownMember[] {
  const members = snapshotMembers(input);
  return cardIds.map((id) => ({
    ...members.get(id)!,
    topicId,
    status: state,
    resolvedAt: state === 'resolved' ? resolvedAt : null,
    resolutionId: state === 'resolved' ? 'resolution' : null,
    reopenedAt: null,
  }));
}

it('rebuilds the affected component so an excluded observation cannot split two valid meetings', async () => {
  const input = snapshot(
    [['a', yesterday]],
    [
      ['b', yesterday],
      ['c', yesterday],
    ],
  );
  const scopes = analyticsTopicScopes(
    input,
    known(input, 'x', ['a', 'b', 'c']),
    [{ topicId: 'x', cardId: 'c' }],
    [],
  );
  const matrix = {
    cardIds: ['a', 'b', 'c'],
    distances: Float64Array.from([
      0, 0.293, 0.134, 0.293, 0, 0.741, 0.134, 0.741, 0,
    ]),
  };
  const originalDistances = matrix.distances.slice();
  const groups = await clusterAnalyticsTopicScopes(matrix, 0.45, scopes);
  expect(groups.groups).toEqual([['a', 'c'], ['b']]);
  expect(groups.byTopic.get('x')).toEqual([['a', 'b']]);
  expect(matrix.distances).toEqual(originalDistances);
  const plan = planAnalyticsTopics(input, groups, scopes, [
    { topicId: 'x', cardId: 'c' },
  ]);
  expect(
    plan.ordinary.map(({ topicId, cardIds }) => ({ topicId, cardIds })),
  ).toEqual([{ topicId: 'x', cardIds: ['a', 'b'] }]);
  expect(plan.proposals).toEqual([]);
});

it('keeps a group private if an excluded card is its only historical link', () => {
  const input = snapshot([['a', yesterday]], [['b', yesterday]]);
  const exclusions = [{ topicId: 'x', cardId: 'a' }];
  const scopes = analyticsTopicScopes(input, [], exclusions, []);
  const plan = planAnalyticsTopics(
    input,
    { groups: [['a', 'b']], byTopic: new Map() },
    scopes,
    exclusions,
  );
  expect(plan.ordinary).toEqual([]);
  expect(plan.proposals).toMatchObject([
    {
      kind: 'match',
      group: { cardIds: ['a', 'b'] },
      choices: [{ kind: 'new', topic: { cardIds: ['a', 'b'] } }],
    },
  ]);
});

it('keeps an excluded card available to another topic in the same model request', async () => {
  const input = snapshot(
    [
      ['a', yesterday],
      ['c', yesterday],
    ],
    [
      ['b', yesterday],
      ['d', yesterday],
    ],
  );
  const scopes = analyticsTopicScopes(
    input,
    [...known(input, 'x', ['a', 'b', 'c']), ...known(input, 'y', ['c', 'd'])],
    [{ topicId: 'x', cardId: 'c' }],
    [],
  );
  const matrix = {
    cardIds: ['a', 'b', 'c', 'd'],
    distances: Float64Array.from([
      0, 0.35, 0.22, 0.8, 0.35, 0, 0.72, 0.81, 0.22, 0.72, 0, 0.1, 0.8, 0.81,
      0.1, 0,
    ]),
  };
  const groups = await clusterAnalyticsTopicScopes(matrix, 0.45, scopes);
  const { ordinary, proposals } = planAnalyticsTopics(input, groups, scopes, [
    { topicId: 'x', cardId: 'c' },
  ]);
  expect(
    new Map(ordinary.map((topic) => [topic.topicId, topic.cardIds])),
  ).toEqual(
    new Map([
      ['x', ['a', 'b']],
      ['y', ['c', 'd']],
    ]),
  );
  expect(proposals).toEqual([]);
  const batches = buildAnalyticsReportBatches(input, ordinary);
  expect(batches).toHaveLength(1);
  const { topics } = JSON.parse(batches[0].input) as {
    topics: { examples: { text: string }[] }[];
  };
  const examplesFor = (id: string) =>
    topics[ordinary.findIndex(({ topicId }) => topicId === id)].examples.map(
      ({ text }: { text: string }) => text,
    );
  expect(examplesFor('x')).toEqual(['Evidence a', 'Evidence b']);
  expect(examplesFor('y')).toEqual(['Evidence c', 'Evidence d']);
});

it('uses the creation time of one card on a restored old board, keeping it private until recurrence is decided', () => {
  const input = snapshot(
    [
      ['a', resolvedAt],
      ['c', justAfterResolution],
      ['d', justAfterResolution],
    ],
    [['b', yesterday]],
  );
  const historicalDismissal = {
    ...snapshotMembers(input).get('d')!,
    versionDigest: 'previous version',
    topicId: 'x',
    resolutionId: 'resolution',
  };
  const scopes = analyticsTopicScopes(
    input,
    known(input, 'x', ['a', 'b'], 'resolved'),
    [],
    [historicalDismissal],
  );
  expect([...scopes[0].excluded]).toEqual(['d']);
  const ordinaryGroups = [['a', 'b', 'c', 'd']];
  const { ordinary, proposals } = planAnalyticsTopics(
    input,
    { groups: ordinaryGroups, byTopic: new Map([['x', [['a', 'b', 'c']]]]) },
    scopes,
    [],
  );
  expect(ordinary[0]).toMatchObject({ topicId: 'x', cardIds: ['a', 'b'] });
  expect(proposals).toMatchObject([
    {
      kind: 'recurrence',
      topicId: 'x',
      resolutionId: 'resolution',
      evidenceCardIds: ['c'],
      topic: { cardIds: ['a', 'b', 'c'], textStale: true },
    },
  ]);
});

it('leaves both branches of a split for a decision, preserving safe membership in each choice', () => {
  const input = snapshot(
    [
      ['a', yesterday],
      ['c', yesterday],
    ],
    [
      ['b', yesterday],
      ['d', yesterday],
    ],
  );
  const scopes = analyticsTopicScopes(
    input,
    known(input, 'x', ['a', 'b', 'c', 'd']),
    [],
    [],
  );
  const split = [
    ['a', 'b'],
    ['c', 'd'],
  ];
  const plan = planAnalyticsTopics(
    input,
    { groups: split, byTopic: new Map([['x', split]]) },
    scopes,
    [],
  );
  expect(plan.ordinary).toEqual([]);
  expect(plan.proposals).toMatchObject(
    split.map((cardIds) => ({
      kind: 'match',
      group: { cardIds },
      choices: [
        { kind: 'new', topic: { cardIds } },
        { kind: 'existing', topicId: 'x', topic: { cardIds } },
      ],
    })),
  );
});

it('omits a single found group when alternatives span multiple ordinary groups', () => {
  const input = snapshot(
    [
      ['a', yesterday],
      ['c', yesterday],
    ],
    [
      ['b', yesterday],
      ['d', yesterday],
    ],
  );
  const scopes = analyticsTopicScopes(
    input,
    [...known(input, 'x', ['a', 'b']), ...known(input, 'y', ['c', 'd'])],
    [],
    [],
  );
  const plan = planAnalyticsTopics(
    input,
    {
      groups: [
        ['a', 'b'],
        ['c', 'd'],
      ],
      byTopic: new Map([
        ['x', [['a', 'b', 'c']]],
        ['y', [['b', 'c', 'd']]],
      ]),
    },
    scopes,
    [],
  );
  expect(plan.ordinary).toEqual([]);
  expect(plan.proposals).toMatchObject([
    {
      kind: 'match',
      group: null,
      choices: [
        { topic: { cardIds: ['a', 'b', 'c'] } },
        { topicId: 'x' },
        { topic: { cardIds: ['b', 'c', 'd'] } },
        { topicId: 'y' },
      ],
    },
  ]);
});
