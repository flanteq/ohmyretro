import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { aiFixture, aiBoard, aiActor } from './r16-ai-summary-fixture';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
  PHASE_TRANSITIONS,
} from '../../../src/boards/boards.policy';
const topicCard = '66666666-6666-4666-8666-666666666666',
  childCard = '55555555-5555-4555-8555-555555555555';
const jobId = '88888888-8888-4888-8888-888888888888';
const generationId = '99999999-9999-4999-8999-999999999999';
const replacementId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const earlierMeeting = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const reviewTopicId = '11111111-1111-4111-8111-111111111111';
const ordinaryTopicId = '22222222-2222-4222-8222-222222222222';
const recurrenceId = '33333333-3333-4333-8333-333333333333';
const ordinaryRecurrenceId = '33333333-3333-4333-8333-333333333334';
const relatedCard = '44444444-4444-4444-8444-444444444444';
const partialRecurrenceProposalIds = [
  recurrenceId,
  '33333333-3333-4333-8333-333333333346',
  '33333333-3333-4333-8333-333333333347',
];
const recurrenceCardIds = [
  '33333333-3333-4333-8333-333333333341',
  '33333333-3333-4333-8333-333333333342',
  '33333333-3333-4333-8333-333333333343',
];
const recurrenceOnlyMeeting = '33333333-3333-4333-8333-333333333344';
const otherRecurrenceCard = '33333333-3333-4333-8333-333333333345';
const linkedMatchId = '33333333-3333-4333-8333-333333333351';
const plainMatchId = '33333333-3333-4333-8333-333333333352';
const ambiguousMatchId = '33333333-3333-4333-8333-333333333353';
const linkedChoiceId = '33333333-3333-4333-8333-333333333354';
const plainChoiceId = '33333333-3333-4333-8333-333333333355';
const alternateChoiceId = '33333333-3333-4333-8333-333333333356';
const independentChoiceId = '33333333-3333-4333-8333-333333333358';
const createdMatchTopicId = '33333333-3333-4333-8333-333333333359';
const plainProposedMatchCard = '33333333-3333-4333-8333-333333333360';
const alternateNewChoiceId = '33333333-3333-4333-8333-333333333361';
const inaccessibleVariantCard = '33333333-3333-4333-8333-333333333362';
const linkedMatchTitle = 'Новое наблюдение о задержке ревью';
const plainMatchTitle = 'Ещё одно сопоставление о ревью';
const ambiguousMatchTitle = 'Неоднозначное наблюдение о задержке';
const independentMatchTitle = 'Отдельное наблюдение';
const linkedSample = 'Предлагаемая карточка о причинах ревью';
const plainSample = 'Другая предлагаемая группа карточек';
const legacyMixedSample = 'Устаревший общий список примеров';
const matchDescription =
  'Внутреннее описание предложения из совместимого ответа';
const proposedMatchCard = '33333333-3333-4333-8333-333333333357';
const longMeetingName =
  'Ретроспектива по срокам проверки и передаче задач между командами';
const longColumnName =
  'Что нужно улучшить в передаче результатов следующей команде';
const longTopicName =
  'Затянувшаяся проверка изменений при передаче задач между несколькими командами';
const relatedText = 'Дополнительная карточка второй встречи';
const meetingDate = '2026-11-24T11:00:00Z';
const cardDate = '2026-12-01T10:00:00Z';
const longCardEnd = 'Проверили результат на следующей встрече.';
const longCard =
  'Команда записала причины ожидания ревью и договорилась о сроках ответа. '.repeat(
    9,
  ) + longCardEnd;
const linkedTask = {
  id: jobId,
  title: 'Уточнить сроки ревью',
  description: 'Сверить ожидания с командой',
  status: 'open',
  assignee: { id: aiActor, name: 'Исполнитель', discriminator: '002' },
  dueDate: '2000-01-01',
  overdue: true,
};
const series = {
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Synthetic research',
};
const otherSeries = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Another team',
  boardId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  accessibleMeetingCount: 1,
  isOwner: false,
};
const longSeriesName =
  'Серия ретроспектив нескольких команд по качеству поставки и передаче задач между сменами';
const route = {
  selection: { source: 'system' },
  label: 'Local system',
  ownerLabel: 'Installation',
  available: true,
};
const named = {
  selection: { source: 'profile', profileId: topicCard },
  label: 'Personal model',
  ownerLabel: 'Synthetic owner',
  available: true,
};
const shared = {
  selection: { source: 'shared', grantId: childCard },
  label: 'Shared test model',
  ownerLabel: 'Synthetic peer',
  available: true,
};
const coverage = {
  firstMeeting: { order: 1, createdAt: '2026-11-24T11:00:00Z' },
  lastMeeting: { order: 2, createdAt: '2026-12-01T10:00:00Z' },
};
const scopeMeetings = [
  {
    id: earlierMeeting,
    name: 'Earlier retro',
    cardCount: 1,
    ...coverage.firstMeeting,
  },
  { id: aiBoard, name: 'Recent retro', cardCount: 1, ...coverage.lastMeeting },
];
const stages = {
  embedding: {
    owner: 'Synthetic peer',
    provider: 'openai-compatible',
    authMode: 'none',
    transportMode: 'global_proxy',
    model: 'test-embedding',
    maxRequests: 4,
    recipient: 'https://synthetic.invalid/embedding',
    remaining: 3,
    inputCount: 2,
  },
  generative: {
    owner: 'Installation',
    provider: 'openai-compatible',
    authMode: 'bearer',
    transportMode: 'direct',
    model: 'test-generation',
    maxRequests: 2,
    recipient: 'https://api.openai.com/v1',
    remaining: 2,
    inputCount: null,
  },
};
const report = {
  ...coverage,
  generationId,
  createdAt: '2026-12-01T10:00:00Z',
  cardCount: 2,
  meetingCount: 2,
  topics: [
    {
      title: 'Handoffs',
      observation: 'Both meetings raised questions about handoffs.',
      meetings: [
        { id: earlierMeeting, order: 1, cardCount: 1 },
        { id: aiBoard, order: 2, cardCount: 1 },
      ],
      sources: [{ boardId: aiBoard, cardId: childCard }],
    },
  ],
};
async function mount(
  page,
  {
    enabled = true,
    role = 'owner',
    locale = 'en',
    theme = 'light',
    visualStyle,
    otherFirst = false,
    seriesName = series.name,
    count = 2,
    topics = report.topics,
    membership = true,
    phase = 'closed',
    initialReportState = 'stale',
    initialJob = null,
    reportMetadata = {},
    previewReply = (view) => view,
    seriesTotals = { meetingCount: 3, cardCount: 62 },
    meetings = scopeMeetings.slice(0, count),
  } = {},
) {
  const cards = [
    { id: topicCard, text: 'Original group', parent: null, children: 1 },
    { id: childCard, text: 'Visible nested source', parent: topicCard },
  ].map((card) => ({
    ...card,
    column: 'ideas',
    author: aiActor,
    likes: [],
    created_at: '2026-12-01T00:00:00Z',
  }));
  const board = await aiFixture(page, {
    series,
    role,
    phase,
    language: locale,
    theme,
    enabled: false,
    cards,
  });
  if (visualStyle)
    await page.route('**/api/preferences', (r) =>
      r.fulfill({
        json: {
          revision: '0',
          palette: 'default',
          timeZone: null,
          effectiveTimeZone: 'Europe/Moscow',
          applicationTimeZone: 'Europe/Moscow',
          visualStyle,
        },
      }),
    );
  await page.route('**/api/preferences/ai-profile-sharing', (r) =>
    r.fulfill({
      json: { pendingIncomingCount: 0, incoming: [], outgoing: [] },
    }),
  );
  await page.route('**/api/ui', (r) =>
    r.fulfill({
      json: {
        providers: {},
        features: { aiSummary: { enabled: false } },
        aiAnalyticsAvailable: enabled,
        policies: {
          global: GLOBAL_POLICY,
          board: BOARD_POLICY,
          phase: PHASE_POLICY,
          transitions: PHASE_TRANSITIONS,
        },
      },
    }),
  );
  let renamedSeries;
  await page.route('**/api/boards/*/series/history?*', (r) =>
    r.fulfill({
      json: {
        series: renamedSeries ?? series,
        items: [
          {
            id: aiBoard,
            name: 'Synthetic meeting',
            phase: 'closed',
            createdAt: '2026-12-01T00:00:00Z',
          },
        ],
        pagination: { page: 1, pages: 1, total: 1 },
      },
    }),
  );
  const calls = [];
  const memberSeries = [
    {
      ...series,
      name: seriesName,
      boardId: aiBoard,
      accessibleMeetingCount: seriesTotals?.meetingCount ?? 2,
      isOwner: role === 'owner',
    },
    otherSeries,
  ];
  if (otherFirst) memberSeries.reverse();
  let visibleSeries = membership ? memberSeries : [];
  let deletionBarrier, submissionBarrier, previewBarrier, statusBarrier;
  let job = initialJob,
    reportState = initialReportState,
    reportDeleted = false,
    generation = generationId,
    observation = report.topics[0].observation;
  const reportAvailable = () => ['current', 'stale'].includes(reportState);
  function queueJob() {
    job = { id: jobId, status: 'queued', stage: 'embedding', canCancel: true };
  }
  await page.route('**/api/boards/series/mine', (r) =>
    r.fulfill({
      json: {
        series: visibleSeries.map((row) =>
          enabled
            ? {
                ...row,
                analyticsReportAvailable:
                  row.id === series.id && reportAvailable(),
                analyticsJobStatus:
                  row.id === series.id &&
                  role === 'owner' &&
                  job?.status !== 'cancelled'
                    ? (job?.status ?? null)
                    : null,
              }
            : row,
        ),
      },
    }),
  );
  await page.route(`**/api/boards/series/${series.id}/name`, (r) => {
    if (r.request().method() !== 'PATCH' || role !== 'owner')
      return r.fulfill({ status: 403, json: { code: 'ACCESS_DENIED' } });
    const { name } = r.request().postDataJSON();
    memberSeries.find((row) => row.id === series.id).name = name;
    renamedSeries = { id: series.id, name };
    return r.fulfill({ json: renamedSeries });
  });
  await page.route('**/api/boards/*/series/analytics**', async (r) => {
    const p = new URL(r.request().url()).pathname;
    const method = r.request().method();
    calls.push([p, method, r.request().postDataJSON()]);
    const json = (body) => r.fulfill({ json: body });
    if (method === 'DELETE') {
      if (!p.endsWith('/report/' + generation))
        return r.fulfill({
          status: 409,
          json: { code: 'ANALYTICS_REPORT_CHANGED' },
        });
      if (deletionBarrier) await deletionBarrier;
      reportState = 'none';
      reportDeleted = true;
      return r.fulfill({ status: 204 });
    }
    if (p.endsWith('/export'))
      return r.fulfill({
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': 'attachment; filename="series.md"',
        },
        body: '# Synthetic report',
      });
    if (p.endsWith('/tasks'))
      return json({
        generationId: generation,
        revision: 'a'.repeat(64),
        rows: [],
        total: 0,
        nextAfter: null,
      });
    if (p.includes('/report/topics/') && p.endsWith('/cards'))
      return json({
        generationId: generation,
        revision: 'a'.repeat(64),
        mode: 'examples',
        rows: [
          {
            cardId: childCard,
            order: 2,
            text: 'Текст доступной карточки из старого отчёта',
            columnName: 'Нужно улучшить',
            columnColor: 'mint',
            createdAt: cardDate,
            meetingName: 'Недавняя встреча',
            meetingDate,
            excluded: false,
          },
        ],
        nextAfter: null,
      });
    if (p.endsWith('/scope'))
      return json({ cardLimit: 2000, minimumMeetings: 2, meetings });
    if (p.endsWith('/preview')) {
      const wait = previewBarrier;
      previewBarrier = null;
      if (wait) await wait;
      const { meetingIds } = r.request().postDataJSON();
      const routeChoice = r.request().postDataJSON().embeddingSelection.source;
      const selected = meetingIds
        ? meetings.filter(({ id }) => meetingIds.includes(id))
        : meetings;
      return json(
        previewReply({
          firstMeeting: selected[0],
          lastMeeting: selected.at(-1),
          coverage: {
            partial: selected.length < meetings.length,
            meetings: selected,
          },
          previewToken: 'preview-' + routeChoice,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          meetingCount: selected.length,
          cardCount: selected.reduce(
            (sum, meeting) => sum + meeting.cardCount,
            0,
          ),
          stages: Object.fromEntries(
            Object.entries(stages).map(([stage, info]) => {
              const selection = r.request().postDataJSON()[stage + 'Selection'];
              const owner = {
                system: null,
                profile: 'Synthetic owner',
                shared: 'Synthetic peer',
              }[selection.source];
              return [stage, { ...info, owner }];
            }),
          ),
        }),
      );
    }
    if (p.endsWith('/runs')) {
      if (submissionBarrier) await submissionBarrier;
      queueJob();
      return r.fulfill({ status: 202, json: job });
    }
    if (p.endsWith('/cancel')) {
      job = { id: jobId, status: 'cancelled', stage: null, canCancel: false };
      return json(job);
    }
    if (p.includes(otherSeries.boardId))
      return json({ available: true, canRun: false, reportState: 'none' });
    const snapshot = {
      available: true,
      canRun: role === 'owner',
      eligibleMeetingCount: count,
      seriesTotals:
        role === 'owner' && reportState === 'none' ? seriesTotals : null,
      reportState,
      reportDeleted,
      report: reportAvailable()
        ? {
            ...report,
            ...reportMetadata,
            generationId: generation,
            topics: topics.map((topic, index) =>
              index === 0 ? { ...topic, observation } : topic,
            ),
          }
        : null,
      staleReasons: reportState === 'stale' ? ['new_meetings'] : [],
      job,
      routes: {
        embedding: [route, named, shared],
        generative: [route, named, shared],
      },
    };
    if (statusBarrier && p.endsWith('/analytics')) {
      const wait = statusBarrier;
      statusBarrier = null;
      wait.started();
      await wait.block;
      try {
        return await json(snapshot);
      } finally {
        wait.finished();
      }
    }
    return json(snapshot);
  });
  return {
    calls,
    boardCommands: board.commands,
    deleted: () => reportDeleted,
    queueJob,
    holdPreview() {
      let release;
      previewBarrier = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    holdSubmission() {
      let release;
      submissionBarrier = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    failGeneration() {
      job = { ...job, status: 'failed', stage: null, canCancel: false };
    },
    holdDeletion() {
      let release;
      deletionBarrier = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    holdStatus() {
      let release, started, finished;
      const block = new Promise((resolve) => {
        release = resolve;
      });
      const startedRequest = new Promise((resolve) => {
        started = resolve;
      });
      const completedRequest = new Promise((resolve) => {
        finished = resolve;
      });
      statusBarrier = { block, started, finished };
      return { release, started: startedRequest, completed: completedRequest };
    },
    reverseSeriesOrder() {
      visibleSeries = [...visibleSeries].reverse();
    },
    startMeeting() {
      visibleSeries = memberSeries;
      board.setPhase('brainstorm');
    },
    hide() {
      reportState = 'unavailable';
    },
    removeMembership() {
      visibleSeries = [];
      reportState = 'unavailable';
    },
    replaceReport(text) {
      generation = replacementId;
      observation = text;
      reportState = 'current';
      reportDeleted = false;
    },
  };
}
async function open(page) {
  await page.goto('/myboards');
  await page.locator('.board-tile .series-link').click();
  const history = page.getByRole('dialog');
  await expect(history.getByText('Synthetic meeting')).toBeVisible();
  await history.getByRole('link', { name: /^(Analytics|Аналитика)$/ }).click();
  await expect(page).toHaveURL(new RegExp('/my-series/' + series.id + '$'));
  await expect(history).toHaveCount(0);
  return page.getByRole('main');
}
function seriesPicker(root, locale = 'en') {
  return root.getByRole('button', {
    name:
      locale === 'ru' ? /^Выберите серию(?::|$)/ : /^Choose a series(?::|$)/,
  });
}
function seriesToolbar(root) {
  return root.locator('.series-toolbar');
}
function seriesMenu(root, locale = 'en') {
  return seriesToolbar(root).getByRole('button', {
    name: locale === 'ru' ? 'Действия с серией' : 'Series actions',
    exact: true,
  });
}
async function openSeriesAction(page, root, name, locale = 'en') {
  const trigger = seriesMenu(root, locale);
  await trigger.click();
  return page.getByRole('menuitem', { name, exact: true });
}
async function selectSeries(page, name, locale = 'en') {
  await seriesPicker(page.getByRole('main'), locale).click();
  await page
    .getByRole('menuitemradio', {
      name: new RegExp('^' + RegExp.escape(name) + ' · '),
    })
    .click();
}

async function mountTopicModeration(
  page,
  {
    role = 'owner',
    conflict = false,
    conflictMatch = false,
    outside = false,
    withMatch = false,
    multipleNew = false,
    recurrenceMatches,
    deniedVariant = false,
    duplicateRecurrence = false,
    anotherRecurrence = false,
    multipleEvidence = false,
    denyLastEvidence = false,
    dashboard = false,
    many = false,
    long = false,
    pageable = false,
    redundant = false,
    preExcluded = false,
    longTitles = false,
    locale = 'ru',
    theme = 'light',
    visualStyle,
  } = {},
) {
  const { calls: analysisCalls, boardCommands } = await mount(page, {
    role,
    locale,
    theme,
    visualStyle,
  });
  const resolvedAt = '2026-12-03T11:00:00Z';
  const title = longTitles ? longTopicName : 'Ожидание ревью';
  const publicObservation = 'Опубликованное описание ожидания ревью.';
  const evidenceText = 'Приватная карточка возможного повтора';
  const otherEvidence = 'Приватный фрагмент о новом расчёте';
  const remainingEvidenceText = [
    'Проверили задержку на новой встрече',
    'Причина задержки оказалась другой',
  ];
  const ordinaryTitle = 'Однозначная тема нового расчёта';
  let canModerate = role === 'owner';
  let canRead = true;
  let canReadSource = true;
  let reportVisible = true;
  let createdMatch = false;
  let contested = false;
  let publishedBarrier;
  let decisionBarrier;
  let unavailableExcludedCard;
  const calls = [];
  const publishedCalls = [];
  const topic = {
    ...report.topics[0],
    id: reviewTopicId,
    title,
    observation: publicObservation,
    status: 'resolved',
    resolvedAt,
    reopenedAt: null,
  };
  const extra = {
    ...report.topics[0],
    id: ordinaryTopicId,
    title: ordinaryTitle,
    observation: 'Тема уже доступна всем участникам серии.',
    status: anotherRecurrence ? 'resolved' : 'open',
    resolvedAt: anotherRecurrence ? resolvedAt : null,
  };
  const cards = [
    {
      boardId: earlierMeeting,
      cardId: topicCard,
      order: 1,
      text: 'Первая карточка',
    },
    {
      boardId: aiBoard,
      cardId: childCard,
      order: 2,
      text: long ? longCard : 'Вторая карточка',
    },
  ];
  const recurrenceEvidence = (
    multipleEvidence ? recurrenceCardIds : recurrenceCardIds.slice(0, 1)
  ).map((cardId, index) => ({
    boardId: index ? recurrenceOnlyMeeting : aiBoard,
    cardId,
    order: index ? 3 : 2,
    text: [evidenceText, ...remainingEvidenceText][index],
    meetingName: 'Ретроспектива с возможным повтором',
    meetingDate,
    columnName: 'Что помешало',
    columnColor: 'coral',
  }));
  const pendingCards = new Set(recurrenceEvidence.map(({ cardId }) => cardId));
  const excludedProposed = [];
  let primaryProposalId = recurrenceId;
  if (redundant) {
    cards.push({
      boardId: aiBoard,
      cardId: relatedCard,
      order: 2,
      text: relatedText,
    });
  }
  const longList = many
    ? Array.from({ length: 60 }, (_, index) => ({
        ...extra,
        id: 'ade00000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
        title: 'Повторяющаяся тема ' + (index + 1),
      }))
    : [];
  if (many) {
    cards.push(
      ...Array.from({ length: 58 }, (_, index) => ({
        boardId: aiBoard,
        cardId:
          'ade10000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
        order: 2,
        text: 'Дополнительная карточка ' + (index + 1),
      })),
    );
  }
  const reportCoverage = [
    coverage.firstMeeting,
    dashboard
      ? { ...coverage.lastMeeting, name: 'Ретроспектива передачи задач' }
      : coverage.lastMeeting,
    ...(multipleEvidence
      ? [{ order: 3, createdAt: '2026-12-10T10:00:00Z' }]
      : []),
    ...(dashboard
      ? [
          { order: 4, createdAt: '2026-12-03T10:00:00Z' },
          { order: 6, createdAt: '2026-12-05T10:00:00Z' },
          { order: 8, createdAt: '2026-12-08T10:00:00Z' },
        ]
      : []),
  ];
  if (dashboard) {
    topic.meetings = [
      { ...topic.meetings[0], cardCount: 2 },
      { ...topic.meetings[1], cardCount: 3 },
    ];
  }
  if (multipleEvidence)
    topic.meetings = [
      ...topic.meetings,
      { id: recurrenceOnlyMeeting, order: 3, cardCount: 0 },
    ];
  let revision = generationId;
  let pending = !recurrenceMatches;
  let havePrimaryTopic = !recurrenceMatches;
  let otherPending = anotherRecurrence;
  const excludedIds = new Set(
    outside
      ? [topicCard]
      : preExcluded
        ? [redundant ? relatedCard : cards.at(-1).cardId]
        : [],
  );
  const active = () => cards.filter(({ cardId }) => !excludedIds.has(cardId));
  const published = () => new Set(active().map(({ order }) => order)).size >= 2;
  const topicWithCounts = () => ({
    ...topic,
    meetings:
      dashboard && !many
        ? topic.meetings
        : topic.meetings.flatMap((meeting) => {
            const cardCount = active().filter(
              ({ order }) => order === meeting.order,
            ).length;
            return cardCount ? [{ ...meeting, cardCount }] : [];
          }),
  });
  const viewRow = ({ cardId, order, text }) => {
    const excluded = excludedIds.has(cardId);
    if (excluded && cardId === unavailableExcludedCard)
      return {
        cardId,
        excluded,
        order: null,
        text: null,
        createdAt: null,
        columnName: null,
        columnColor: null,
        meetingName: null,
        meetingDate: null,
      };
    return {
      cardId,
      order,
      text,
      columnName: longTitles ? longColumnName : 'Нужно улучшить',
      columnColor: 'mint',
      createdAt: cardDate,
      meetingName: longTitles ? longMeetingName : 'Встреча по планированию',
      meetingDate,
      excluded,
    };
  };
  const cardsRevision = () =>
    revision === generationId ? 'a'.repeat(64) : 'b'.repeat(64);
  const tasks = [];
  function linkedCards(topicId, cards) {
    const rows = cards.map(viewRow);
    if (
      !canReadSource ||
      topicId !== (outside ? reviewTopicId : ordinaryTopicId)
    )
      return { rows, revision: cardsRevision() };
    for (const card of rows) {
      const task = tasks.find(
        (item) => (item.sourceCard?.cardId ?? childCard) === card.cardId,
      );
      if (task && !card.excluded) card.linkedTaskId = task.id;
    }
    return {
      rows,
      revision: rows.some((row) => row.linkedTaskId)
        ? createHash('sha256')
            .update(JSON.stringify([cardsRevision(), rows]))
            .digest('hex')
        : cardsRevision(),
    };
  }
  let matchPending = withMatch;
  const existingChoice = (id, target, recurrence = false) => {
    const proposed = [
      cards[0],
      {
        ...cards[1],
        cardId: recurrence ? proposedMatchCard : plainProposedMatchCard,
        text: recurrence ? linkedSample : plainSample,
      },
    ];
    if (deniedVariant && id === alternateChoiceId)
      proposed.push({
        cardId: inaccessibleVariantCard,
        boardId: null,
        order: null,
        text: null,
      });
    return {
      id,
      kind: 'existing',
      topicId: target.id,
      title: target.title,
      observation: target.observation,
      meetingCount: 2,
      cardCount: id === plainChoiceId ? 3 : proposed.length,
      topicStatus: target.status,
      topicResolvedAt: target.resolvedAt,
      ...(recurrence && { hasRecurrence: true }),
      proposedEvidence: proposed,
      recurrenceEvidence: recurrence ? [recurrenceEvidence[0]] : [],
      evidence: recurrence ? [{ ...cards[1], text: legacyMixedSample }] : [],
    };
  };
  const match = (id, title, choices) => ({
    id,
    kind: 'match',
    title,
    observation: matchDescription,
    ...(id === ambiguousMatchId
      ? { cardCount: null, meetingCount: null, evidence: [] }
      : {
          cardCount: 4,
          meetingCount: 2,
          evidence: [
            {
              ...viewRow({
                ...cards[1],
                cardId: proposedMatchCard,
                text: linkedSample,
              }),
            },
            viewRow(cards[0]),
          ],
        }),
    choices: [
      {
        id: id === generationId ? independentChoiceId : crypto.randomUUID(),
        kind: 'new',
        topicId: null,
        title,
        meetingCount: 2,
        cardCount: 2,
        evidence: [],
        proposedEvidence: [{ ...cards[0], text: 'Пример новой темы' }],
      },
      ...choices,
    ],
  });
  const linkedMatches = new Map(
    (recurrenceMatches === 'single'
      ? [
          match(linkedMatchId, linkedMatchTitle, [
            existingChoice(linkedChoiceId, topic, true),
          ]),
          match(plainMatchId, plainMatchTitle, [
            existingChoice(plainChoiceId, topic),
          ]),
        ]
      : recurrenceMatches === 'ambiguous'
        ? [
            match(ambiguousMatchId, ambiguousMatchTitle, [
              existingChoice(linkedChoiceId, topic, true),
              existingChoice(alternateChoiceId, extra),
            ]),
          ]
        : []
    ).map((proposal) => [proposal.id, proposal]),
  );
  const independentMatch = match(generationId, independentMatchTitle, []);
  if (multipleNew) {
    Object.assign(independentMatch, {
      title: '',
      cardCount: null,
      meetingCount: null,
      evidence: [],
    });
    independentMatch.choices.push({
      ...independentMatch.choices[0],
      id: alternateNewChoiceId,
      cardCount: 3,
      proposedEvidence: [{ ...cards[1], text: plainSample }],
    });
  }
  function moderation() {
    return {
      revision,
      topics: [
        ...(havePrimaryTopic
          ? [
              {
                ...topicWithCounts(),
                published: published(),
                cardCount: active().length,
                meetingCount: new Set(active().map(({ order }) => order)).size,
                excludedCount: excludedIds.size,
                compositionAvailable: true,
              },
            ]
          : []),
        ...(anotherRecurrence
          ? [
              {
                ...extra,
                published: true,
                cardCount: 1,
                meetingCount: 2,
                excludedCount: 0,
                compositionAvailable: true,
              },
            ]
          : []),
      ],
      proposals: [
        ...(pending
          ? (duplicateRecurrence
              ? [primaryProposalId, replacementId]
              : [primaryProposalId]
            ).map((id) => ({
              id,
              kind: 'recurrence',
              topicId: topic.id,
              title: topic.title,
              resolvedAt,
              evidence: recurrenceEvidence.flatMap((card, index) => {
                if (!pendingCards.has(card.cardId)) return [];
                if (denyLastEvidence && index === recurrenceEvidence.length - 1)
                  return [
                    {
                      cardId: card.cardId,
                      text: null,
                      boardId: null,
                      order: null,
                    },
                  ];
                return [card];
              }),
            }))
          : []),
        ...(otherPending
          ? [
              {
                id: ordinaryRecurrenceId,
                kind: 'recurrence',
                topicId: extra.id,
                title: extra.title,
                resolvedAt,
                evidence: [
                  {
                    ...cards[0],
                    cardId: otherRecurrenceCard,
                    text: otherEvidence,
                  },
                ],
              },
            ]
          : []),
        ...(matchPending ? [independentMatch] : []),
        ...linkedMatches.values(),
      ],
    };
  }
  await page.route('**/api/boards/*/series/analytics', (r) => {
    if (!canRead) return r.fulfill({ status: 403, json: {} });
    return r.fulfill({
      json: {
        available: true,
        canRun: canModerate,
        canModerate,
        moderationRevision: canModerate ? revision : null,
        eligibleMeetingCount: canModerate ? 2 : null,
        reportState: reportVisible ? 'current' : 'none',
        report: reportVisible
          ? {
              ...report,
              meetingCount: reportCoverage.length,
              cardCount: many ? 60 : dashboard ? 65 : report.cardCount,
              coverage: {
                partial: dashboard,
                meetings: reportCoverage,
              },
              ...(dashboard && { lastMeeting: reportCoverage.at(-1) }),
              generationId,
              topics: [
                ...(havePrimaryTopic && published() ? [topicWithCounts()] : []),
                extra,
                ...(createdMatch
                  ? [
                      {
                        ...extra,
                        id: createdMatchTopicId,
                        title: independentMatchTitle,
                        status: 'open',
                      },
                    ]
                  : []),
                ...longList,
              ],
            }
          : null,
        staleReasons: [],
        job: null,
        routes: { embedding: [], generative: [] },
      },
    });
  });
  await page.route(
    '**/api/boards/*/series/analytics/report/topics/*/cards**',
    async (r) => {
      const url = new URL(r.request().url());
      const topicId = url.pathname.split('/').at(-2);
      publishedCalls.push({
        topicId,
        generationId: url.searchParams.get('generationId'),
        after: url.searchParams.get('after'),
        revision: url.searchParams.get('revision'),
        view: url.searchParams.get('view'),
      });
      const waiting = publishedBarrier;
      publishedBarrier = null;
      if (waiting) await waiting;
      if (pageable && url.searchParams.has('after') && !canReadSource) {
        return r.fulfill({
          status: 409,
          json: { code: 'ANALYTICS_REPORT_CHANGED' },
        });
      }
      const allowed =
        topicId === ordinaryTopicId
          ? [
              {
                ...cards[1],
                text: long ? longCard : 'Карточка другой опубликованной темы',
              },
            ]
          : canModerate
            ? [...cards, ...excludedProposed]
            : canReadSource
              ? active().filter(({ order }) => order === 2)
              : [];
      const after = url.searchParams.get('after');
      const start = after
        ? allowed.findIndex(({ cardId }) => cardId === after) + 1
        : 0;
      const rows = allowed.slice(start, start + 50);
      return r.fulfill({
        json: {
          generationId,
          mode: 'composition',
          ...linkedCards(topicId, rows),
          nextAfter:
            pageable && canReadSource
              ? childCard
              : start + 50 < allowed.length
                ? rows.at(-1).cardId
                : null,
        },
      });
    },
  );
  await page.route(
    '**/api/boards/*/series/analytics/moderation**',
    async (r) => {
      const request = r.request();
      const method = request.method();
      const body = request.postDataJSON();
      const url = new URL(request.url());
      calls.push({
        method,
        body,
        path: url.pathname,
        kind: url.searchParams.get('kind'),
      });
      if (
        method === 'PATCH' &&
        ['decide_recurrence_card', 'decide_match'].includes(body.action.kind) &&
        decisionBarrier
      ) {
        const waiting = decisionBarrier;
        decisionBarrier = null;
        await waiting;
      }
      if (!canModerate)
        return r.fulfill({
          status: 403,
          json: { code: 'ANALYTICS_JOB_FORBIDDEN' },
        });
      if (method === 'GET' && url.pathname.endsWith('/cards')) {
        return r.fulfill({
          json: {
            generationId,
            mode: 'composition',
            ...linkedCards(url.pathname.split('/').at(-2), [
              ...cards,
              ...excludedProposed,
            ]),
            nextAfter: null,
          },
        });
      }
      if (method === 'PATCH') {
        expect(body.revision).toBe(revision);
        revision =
          body.action.kind === 'decide_recurrence_card'
            ? crypto.randomUUID()
            : revision === generationId
              ? replacementId
              : generationId;
        if (
          conflictMatch &&
          body.action.kind === 'decide_match' &&
          !contested
        ) {
          contested = true;
          return r.fulfill({
            status: 409,
            json: { code: 'ANALYTICS_MODERATION_CHANGED' },
          });
        }
        if (conflict) {
          pending = false;
          topic.observation = 'Изменено в другой вкладке.';
          return r.fulfill({
            status: 409,
            json: { code: 'ANALYTICS_MODERATION_CHANGED' },
          });
        }
        switch (body.action.kind) {
          case 'decide_recurrence_card': {
            const { cardId, proposalId, decision } = body.action;
            const other = proposalId === ordinaryRecurrenceId;
            const deciding = other ? extra : topic;
            if (other) {
              expect(otherPending).toBe(true);
              expect(cardId).toBe(otherRecurrenceCard);
              otherPending = false;
            } else {
              expect(pending).toBe(true);
              expect(proposalId).toBe(
                duplicateRecurrence
                  ? [primaryProposalId, replacementId].sort()[0]
                  : primaryProposalId,
              );
              expect(pendingCards.delete(cardId)).toBe(true);
              if (denyLastEvidence)
                expect(cardId).not.toBe(recurrenceEvidence.at(-1).cardId);
              pending = pendingCards.size > 0;
              if (pending)
                primaryProposalId =
                  partialRecurrenceProposalIds[
                    recurrenceEvidence.length - pendingCards.size
                  ];
              const reviewed = recurrenceEvidence.find(
                (row) => row.cardId === cardId,
              );
              if (decision === 'exclude') {
                excludedIds.add(cardId);
                excludedProposed.push(reviewed);
              } else {
                expect(['include', 'confirm']).toContain(decision);
                cards.push(reviewed);
                topic.observationStale = true;
              }
            }
            if (decision === 'confirm') {
              deciding.status = 'open';
              deciding.reopenedAt ??= '2026-12-11T10:00:00Z';
            }
            break;
          }
          case 'decide_recurrence': {
            const other = body.action.proposalId === ordinaryRecurrenceId;
            const deciding = other ? extra : topic;
            expect(body.action.proposalId).toBe(
              other ? ordinaryRecurrenceId : recurrenceId,
            );
            expect(other ? otherPending : pending).toBe(true);
            if (other) otherPending = false;
            else pending = false;
            if (body.action.decision === 'confirm') {
              deciding.status = 'open';
              deciding.reopenedAt = '2026-12-11T10:00:00Z';
            } else expect(body.action.decision).toBe('dismiss');
            break;
          }
          case 'decide_match': {
            const { proposalId, choiceId, resolutionDecision } = body.action;
            if (proposalId === generationId) {
              expect([
                null,
                ...independentMatch.choices.map(({ id }) => id),
              ]).toContain(choiceId);
              expect(resolutionDecision).toBeUndefined();
              expect(matchPending).toBe(true);
              createdMatch = choiceId !== null;
              matchPending = false;
            } else {
              const proposal = linkedMatches.get(proposalId);
              expect(proposal).toBeDefined();
              if (choiceId) {
                const choice = proposal.choices.find(
                  ({ id }) => id === choiceId,
                );
                expect(choice?.kind).toBe('existing');
                if (choice.topicStatus === 'resolved')
                  expect(['keep', 'reopen']).toContain(resolutionDecision);
                else expect(resolutionDecision).toBeUndefined();
                if (choice.topicId === reviewTopicId) {
                  expect(havePrimaryTopic).toBe(false);
                  havePrimaryTopic = true;
                  cards.splice(
                    0,
                    cards.length,
                    ...choice.proposedEvidence,
                    ...choice.recurrenceEvidence,
                  );
                  if (resolutionDecision === 'reopen') topic.status = 'open';
                } else expect(choice.topicId).toBe(ordinaryTopicId);
              } else expect(resolutionDecision).toBeUndefined();
              linkedMatches.delete(proposalId);
            }
            break;
          }
          case 'edit':
            expect(body.action.topicId).toBe(reviewTopicId);
            topic.title = body.action.title;
            topic.observation = body.action.observation;
            topic.observationStale = false;
            break;
          case 'resolve':
          case 'reopen':
            expect(body.action.topicId).toBe(reviewTopicId);
            pending = false;
            topic.status = body.action.kind === 'resolve' ? 'resolved' : 'open';
            topic.resolvedAt = topic.status === 'resolved' ? resolvedAt : null;
            topic.reopenedAt =
              topic.status === 'open' ? '2026-12-11T10:00:00Z' : null;
            break;
          case 'restore':
          case 'exclude':
            if (
              body.action.kind === 'exclude' &&
              !outside &&
              body.action.cardId === childCard
            ) {
              expect(body.action.topicId).toBe(reviewTopicId);
              pending = false;
              break;
            }
            expect(body.action.topicId).toBe(reviewTopicId);
            expect(
              cards.some(({ cardId }) => cardId === body.action.cardId),
            ).toBe(true);
            if (body.action.kind === 'exclude')
              excludedIds.add(body.action.cardId);
            else excludedIds.delete(body.action.cardId);
            topic.observationStale = true;
            break;
          default:
            throw new Error('Unexpected moderation action');
        }
      }
      return r.fulfill({ json: moderation() });
    },
  );
  const taskReads = [];
  await page.route(
    '**/api/boards/*/series/analytics/*/topics/*/tasks**',
    async (route) => {
      const url = new URL(route.request().url());
      const topicId = url.pathname.split('/').at(-2);
      const taskId = url.searchParams.get('taskId');
      if (taskId) {
        expect(url.searchParams.has('after')).toBe(false);
        expect(url.searchParams.has('revision')).toBe(false);
      }
      taskReads.push({
        taskId,
        topicId,
        path: url.pathname,
        after: url.searchParams.get('after'),
      });
      expect(route.request().method()).toBe('GET');
      expect(url.searchParams.get('generationId')).toBe(generationId);
      if (!canReadSource) return route.fulfill({ status: 403, json: {} });
      const rows =
        topicId === (outside ? reviewTopicId : ordinaryTopicId) &&
        !excludedIds.has(childCard)
          ? tasks.map((item) => ({ sourceCard: viewRow(cards[1]), ...item }))
          : [];
      const after = url.searchParams.get('after');
      const digest = createHash('sha256')
        .update(JSON.stringify(rows))
        .digest('hex');
      if (after && url.searchParams.get('revision') !== digest)
        return route.fulfill({ status: 409, json: {} });
      const start = after ? rows.findIndex((item) => item.id === after) + 1 : 0;
      const items = rows.slice(start, start + 50);
      return route.fulfill({
        json: {
          generationId,
          revision: digest,
          total: rows.length,
          rows: items,
          ...(taskId && {
            linkedTask: rows.find((item) => item.id === taskId) ?? null,
          }),
          nextAfter: start + 50 < rows.length ? items.at(-1).id : null,
        },
      });
    },
  );
  return {
    calls,
    tasks,
    taskReads,
    analysisCalls,
    boardCommands,
    publishedCalls,
    title,
    publicObservation,
    ordinaryTitle,
    evidenceText,
    otherEvidence,
    remainingEvidenceText,
    holdDecision() {
      let release;
      decisionBarrier = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    revoke: () => {
      canModerate = false;
    },
    revokeRead: () => {
      canRead = false;
    },
    revokeSource: () => {
      canReadSource = false;
    },
    hideExcludedSource: (cardId) => {
      unavailableExcludedCard = cardId;
    },
    removeReport: () => {
      reportVisible = false;
      pending = false;
      otherPending = false;
      matchPending = false;
      revision = replacementId;
    },
    holdPublished: () => {
      let release;
      publishedBarrier = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

function reportTopics(root, locale = 'ru') {
  return root.getByRole('navigation', {
    name: locale === 'ru' ? 'Темы отчёта' : 'Report topics',
  });
}

function topicChoice(root, title, locale = 'ru') {
  return reportTopics(root, locale).getByRole('button', {
    name: new RegExp('^' + RegExp.escape(title) + '(?: |$)'),
  });
}

function topicInspector(root) {
  return root.getByRole('region').and(root.locator('.topic-inspector'));
}

function cardsTab(root) {
  return topicInspector(root).getByRole('tab', {
    name: /^(Карточки|Cards)(?:\s|$)/,
  });
}
function tasksTab(root) {
  return topicInspector(root).getByRole('tab', {
    name: /^(Задачи|Action items) \(\d+\)$/,
  });
}

function backToTopics(root) {
  return root.getByRole('button', { name: 'К списку тем' });
}

function saveMatch(root, locale = 'ru') {
  return root.getByRole('button', {
    name: locale === 'ru' ? 'Сохранить решение' : 'Save decision',
    exact: true,
  });
}

function matchRadio(root, name) {
  return root.getByRole('radio', { name, exact: true });
}

async function expectInlineMatchRadio(radio) {
  const { circleRight, textLeft, centerDifference } = await radio.evaluate(
    (input) => {
      const circle = input.getBoundingClientRect();
      const text = input.labels[0]
        .querySelector(':scope > span')
        .getBoundingClientRect();
      return {
        circleRight: circle.right,
        textLeft: text.left,
        centerDifference: Math.abs(
          circle.y + circle.height / 2 - text.y - text.height / 2,
        ),
      };
    },
  );
  expect(circleRight).toBeLessThan(textLeft);
  expect(centerDifference).toBeLessThanOrEqual(2);
}

function recurrenceCard(evidence, text) {
  return evidence.getByRole('listitem').filter({ hasText: text });
}

test('owner decides each recurrence card independently and mobile focus follows the remaining cards', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mountTopicModeration(page, { multipleEvidence: true });
  const main = await open(page);
  const published = main.locator('.analytics-report');
  await expect(topicChoice(main, fixture.ordinaryTitle)).toBeVisible();
  await topicChoice(main, fixture.title).click();
  const inspector = topicInspector(main);
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  await expect(inspector.locator('[data-tone="resolved"]')).toHaveText(
    /^Решено\s*·\s*3.+2026/,
  );
  await expect(
    inspector.getByText('Возможный повтор', { exact: true }),
  ).toBeVisible();
  await backToTopics(main).click();
  const filters = main.getByRole('radiogroup', { name: 'Фильтр тем' });
  await expect(filters.getByRole('radio')).toHaveCount(5);
  const all = filters.getByRole('radio', { name: /2 Все$/ });
  await expect(all).toBeChecked();
  await all.focus();
  await page.keyboard.press('ArrowRight');
  await expect(reportTopics(main).getByRole('button')).toHaveCount(1);
  await expect(topicChoice(main, fixture.ordinaryTitle)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(topicChoice(main, fixture.title)).toBeVisible();
  await expect(
    published.getByText('Возможный повтор', { exact: true }),
  ).toHaveCount(0);
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  const recurrence = topicChoice(main, fixture.title);
  await expect(recurrence).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await recurrence.click();
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  await expect(inspector.locator('[data-tone="resolved"]')).toHaveText(
    /^Решено\s*·\s*3.+2026/,
  );
  const evidence = inspector.locator('.recurrence-evidence');
  await expect(
    evidence.getByText(
      'Следующие карточки, возможно, относятся к этой теме. Решённая проблема могла повториться.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(evidence.getByText('Фрагменты карточек')).toHaveCount(0);
  const card = recurrenceCard(evidence, fixture.evidenceText);
  const confirmedCard = recurrenceCard(
    evidence,
    fixture.remainingEvidenceText[0],
  );
  const excludedCard = recurrenceCard(
    evidence,
    fixture.remainingEvidenceText[1],
  );
  await expect(evidence.getByRole('listitem')).toHaveCount(3);
  await expect(card.locator('.card-face')).toBeVisible();
  await expect(card.getByText(fixture.evidenceText)).toBeVisible();
  await expect(
    card.getByText('Ретроспектива с возможным повтором'),
  ).toBeVisible();
  await expect(card.getByText('Что помешало')).toBeVisible();
  await expect(card.locator('time')).toHaveAttribute('datetime', meetingDate);
  await expect(card.locator('.column-dot')).toBeVisible();
  const firstControls = card.locator('.analytics-card-header');
  const actions = [
    ['Исключить', /Исключить из состава темы/],
    ['Включить', /Включить карточку в тему, сохранив статус/],
    ['Подтвердить повтор', /Включить карточку\. Тема будет открыта\./],
  ];
  await expect(firstControls.getByRole('button')).toHaveCount(3);
  for (const [name, description] of actions) {
    const action = firstControls.getByRole('button', { name, exact: true });
    await action.hover();
    await expect(page.getByRole('tooltip')).toHaveText(description);
    await page.mouse.move(5, 5);
    await expect(page.getByRole('tooltip')).toBeHidden();
    await action.focus();
    await expect(page.getByRole('tooltip')).toHaveText(description);
    await action.blur();
    await expect(page.getByRole('tooltip')).toBeHidden();
  }
  await expect(inspector.getByRole('tab')).toHaveCount(0);
  await backToTopics(main).click();
  await expect(recurrence).toBeFocused();
  await expect(inspector).toHaveCount(0);
  await recurrence.click();
  await card.getByRole('button', { name: 'Включить', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(evidence.getByRole('listitem')).toHaveCount(2);
  await expect(
    confirmedCard.getByRole('button', { name: 'Включить', exact: true }),
  ).toBeFocused();
  await expect(inspector.locator('[data-tone="resolved"]')).toHaveText(
    /^Решено\s*·/,
  );
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  await expect(inspector.getByText(/Описание требует проверки/)).toBeVisible();
  await expect(excludedCard).toBeVisible();
  await confirmedCard
    .getByRole('button', { name: 'Подтвердить повтор', exact: true })
    .click();
  await expect(confirmedCard).toHaveCount(0);
  await expect(evidence.getByRole('listitem')).toHaveCount(1);
  await expect(
    excludedCard.getByRole('button', {
      name: 'Подтвердить повтор',
      exact: true,
    }),
  ).toBeFocused();
  await expect(inspector.locator('[data-tone="active"]')).toHaveText('Открыта');
  await backToTopics(main).click();
  await expect(recurrence).toBeFocused();
  await expect(recurrence.getByText('Открыта', { exact: true })).toBeVisible();
  await expect(
    recurrence.getByText('Возможный повтор', { exact: true }),
  ).toBeVisible();
  await expect(
    filters.getByRole('radio', { name: /1 Требуют внимания$/ }),
  ).toBeChecked();
  await recurrence.click();
  await excludedCard
    .getByRole('button', { name: 'Исключить', exact: true })
    .click();
  await expect(
    filters.getByRole('radio', { name: /0 Требуют внимания$/ }),
  ).toBeFocused();
  await page.keyboard.press('Home');
  const reopened = topicChoice(main, fixture.title);
  await expect(
    reopened.locator('.status-badge[data-tone="active"]'),
  ).toHaveText('Открыта');
  await reopened.click();
  await expect(inspector.locator('[data-tone="active"]')).toHaveText('Открыта');
  await expect(main.getByText('Возможный повтор', { exact: true })).toHaveCount(
    0,
  );
  await expect(main.getByRole('button', { name: /Опубликовать/ })).toHaveCount(
    0,
  );
  await cardsTab(main).click();
  const composition = inspector.getByRole('tabpanel');
  for (const text of [fixture.evidenceText, fixture.remainingEvidenceText[0]]) {
    await expect(recurrenceCard(composition, text)).not.toHaveClass(
      /is-excluded/,
    );
  }
  await expect(
    recurrenceCard(composition, fixture.remainingEvidenceText[1]),
  ).toHaveClass(/is-excluded/);
  await expect(cardsTab(main)).toHaveAccessibleName('Карточки (4)');
  const patches = fixture.calls
    .filter(({ method }) => method === 'PATCH')
    .map(({ body }) => body);
  expect(patches.map(({ revision }) => revision)).toHaveLength(3);
  expect(new Set(patches.map(({ revision }) => revision)).size).toBe(3);
  expect(patches.map(({ action }) => action)).toEqual(
    ['include', 'confirm', 'exclude'].map((decision, index) => ({
      kind: 'decide_recurrence_card',
      proposalId: partialRecurrenceProposalIds[index],
      cardId: recurrenceCardIds[index],
      decision,
    })),
  );
  expect(
    fixture.analysisCalls.filter(([path]) => /\/(preview|runs)$/.test(path)),
  ).toEqual([]);
});

test('series reader sees the automatically published report without private evidence', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    role: 'participant',
    withMatch: true,
    redundant: true,
    preExcluded: true,
    longTitles: true,
  });
  const main = await open(page);
  await topicChoice(main, fixture.title).click();
  await expect(main.getByText(fixture.publicObservation)).toBeVisible();
  await expect(topicChoice(main, fixture.ordinaryTitle)).toBeVisible();
  await cardsTab(main).click();
  const cards = topicInspector(main).getByRole('tabpanel');
  await expect(cards.getByText('Вторая карточка')).toBeVisible();
  await expect(cards.getByText(longMeetingName)).toBeVisible();
  await expect(cards.getByText(longColumnName)).toBeVisible();
  await expect(cards.locator('.analytics-card-meeting time')).toHaveAttribute(
    'datetime',
    meetingDate,
  );
  await expect(cards.locator(`time[datetime="${cardDate}"]`)).toHaveCount(0);
  await expect(cards.locator('.analytics-column-marker')).toHaveCount(1);
  await expect(cards.getByText(relatedText)).toHaveCount(0);
  await expect(cards.getByText('Исключена', { exact: true })).toHaveCount(0);
  await expect(cards.getByText('UI fixture owner')).toHaveCount(0);
  await expect(cards.getByRole('link')).toHaveCount(0);
  await expect(main.getByText('Первая карточка')).toHaveCount(0);
  await expect(
    main.getByRole('button', { name: 'Действия с темой' }),
  ).toHaveCount(0);
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  await expect(
    topicInspector(main).getByText('Возможный повтор', { exact: true }),
  ).toHaveCount(0);
  await expect(main.getByRole('radio')).toHaveCount(3);
  await expect(main.getByRole('radio', { name: /Вне отчёта/ })).toHaveCount(0);
  await expect(main.getByText('Предложения по темам')).toHaveCount(0);
  await expect(main.getByText('Отдельное наблюдение')).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Скачать отчёт' })).toHaveCount(
    0,
  );
  expect(fixture.calls).toHaveLength(0);
  expect(fixture.publishedCalls).toContainEqual({
    topicId: reviewTopicId,
    generationId,
    revision: null,
    after: null,
    view: 'combined',
  });
});

test('revoking access during a published-card request keeps a late response out of the report', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { role: 'participant' });
  const main = await open(page);
  await topicChoice(main, fixture.title).click();
  const release = fixture.holdPublished();
  try {
    await cardsTab(main).click();
    await expect.poll(() => fixture.publishedCalls.length).toBe(1);
    fixture.revokeRead();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(topicInspector(main)).toHaveCount(0);
  } finally {
    release();
  }
  await expect(main.getByText('Вторая карточка')).toHaveCount(0);
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  expect(fixture.calls).toEqual([]);
});

test('a stale card cursor reloads from the first page without retaining revoked source text', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    role: 'participant',
    pageable: true,
  });
  const main = await open(page);
  await topicChoice(main, fixture.title).click();
  await cardsTab(main).click();
  const cards = topicInspector(main).getByRole('tabpanel');
  await expect(cards.getByText('Вторая карточка')).toBeVisible();
  const more = cards.getByRole('button', { name: 'Показать ещё' });
  fixture.revokeSource();
  await more.click();
  await expect(more).toHaveCount(0);
  await expect(cards.getByText('Вторая карточка')).toHaveCount(0);
  expect(
    fixture.publishedCalls.map(({ after, revision }) => [after, revision]),
  ).toEqual([
    [null, null],
    [childCard, 'a'.repeat(64)],
    [null, null],
  ]);
  expect(fixture.calls).toEqual([]);
});

test('owner switches recurrence hypotheses separately from current report cards and match proposals', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await mountTopicModeration(page, {
    outside: true,
    withMatch: true,
    duplicateRecurrence: true,
    anotherRecurrence: true,
  });
  const main = await open(page);
  const all = main.getByRole('radio', { name: /1 Все$/ });
  await expect(all).toBeChecked();
  const hidden = topicChoice(main, fixture.title);
  const published = topicChoice(main, fixture.ordinaryTitle);
  await expect(hidden).toHaveCount(0);
  const possible = () => main.getByRole('radio', { name: /Требуют внимания$/ });
  await expect(possible()).toHaveAccessibleName('3 Требуют внимания');
  await possible().check();
  const inspector = topicInspector(main);
  const evidence = inspector.locator('.recurrence-evidence');
  await expect(reportTopics(main).getByRole('button')).toHaveCount(3);
  await hidden.click();
  await expect(inspector).toHaveAccessibleName(fixture.title);
  const headingBox = await inspector
    .getByRole('heading', { name: fixture.title })
    .boundingBox();
  const badgeBox = await inspector
    .locator('.topic-labels [data-tone="resolved"]')
    .boundingBox();
  expect(badgeBox.x).toBeGreaterThan(headingBox.x + headingBox.width);
  expect(
    Math.abs(
      badgeBox.y + badgeBox.height / 2 - headingBox.y - headingBox.height / 2,
    ),
  ).toBeLessThanOrEqual(2);
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  await expect(evidence.locator('[data-proposal-id]')).toHaveCount(1);
  await expect(evidence.locator('[data-proposal-id]')).toHaveAttribute(
    'data-proposal-id',
    recurrenceId,
  );
  await expect(evidence.getByText(fixture.evidenceText)).toHaveCount(1);
  await expect(evidence.getByText(fixture.otherEvidence)).toHaveCount(0);
  await published.click();
  await expect(inspector).toHaveAccessibleName(fixture.ordinaryTitle);
  await expect(evidence.getByText(fixture.otherEvidence)).toBeVisible();
  await expect(evidence.getByText(fixture.evidenceText)).toHaveCount(0);
  await expect(inspector.getByRole('tab')).toHaveCount(0);
  expect(fixture.publishedCalls).toEqual([]);
  expect(fixture.calls.filter(({ path }) => path.endsWith('/cards'))).toEqual(
    [],
  );

  await all.check();
  await published.click();
  await cardsTab(main).click();
  await expect(
    inspector.getByText('Карточка другой опубликованной темы'),
  ).toBeVisible();
  await expect(evidence).toHaveCount(0);
  expect(fixture.publishedCalls.at(-1)).toMatchObject({
    topicId: ordinaryTopicId,
    view: 'combined',
  });
  const readCount = fixture.publishedCalls.length;
  await possible().check();
  await hidden.click();
  await expect(evidence.getByText(fixture.evidenceText)).toHaveCount(1);
  await expect(
    inspector.getByText('Карточка другой опубликованной темы'),
  ).toHaveCount(0);
  expect(fixture.publishedCalls).toHaveLength(readCount);

  await evidence
    .getByRole('button', { name: 'Исключить', exact: true })
    .first()
    .click();
  await expect(hidden).toHaveCount(0);
  await expect(published).toBeFocused();
  await expect(evidence.getByText(fixture.otherEvidence)).toBeVisible();
  await evidence.getByRole('button', { name: 'Включить', exact: true }).click();
  const independent = topicChoice(main, independentMatchTitle);
  await expect(independent).toBeFocused();
  await expect(inspector).toHaveAccessibleName(independentMatchTitle);
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  expect(
    fixture.calls
      .filter(({ method }) => method === 'PATCH')
      .map(({ body }) => body.action),
  ).toEqual([
    {
      kind: 'decide_recurrence_card',
      proposalId: recurrenceId,
      cardId: recurrenceCardIds[0],
      decision: 'exclude',
    },
    {
      kind: 'decide_recurrence_card',
      proposalId: ordinaryRecurrenceId,
      cardId: otherRecurrenceCard,
      decision: 'include',
    },
  ]);
  await matchRadio(inspector, 'Исключить из отчёта').check();
  await saveMatch(inspector).click();
  await expect(independent).toHaveCount(0);
  await expect(
    main.getByRole('radio', { name: /0 Требуют внимания$/ }),
  ).toBeFocused();
  await expect(
    main.getByRole('radio', { name: /1 Вне отчёта$/ }),
  ).toBeVisible();
  fixture.removeReport();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    main.getByText('Аналитика серии пока не подготовлена', { exact: true }),
  ).toBeVisible();
  await expect(main.getByRole('radio', { name: /Вне отчёта/ })).toHaveCount(0);
  await main.getByText(/^Темы вне отчёта/).click();
  await main
    .getByRole('region', { name: fixture.title, exact: true })
    .getByRole('button', { name: 'Карточки темы' })
    .click();
  const composition = page.getByRole('dialog', { name: 'Карточки темы' });
  await expect(
    recurrenceCard(composition, 'Первая карточка').getByRole('button', {
      name: 'Вернуть',
      exact: true,
    }),
  ).toBeVisible();
});

test('each match has its own decision and fixed card evidence while keep preserves the resolved status', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await mountTopicModeration(page, {
    recurrenceMatches: 'single',
    withMatch: true,
    anotherRecurrence: true,
  });
  const main = await open(page);
  const attention = main.getByRole('radio', { name: /Требуют внимания$/ });
  await expect(attention).toHaveAccessibleName('4 Требуют внимания');
  await attention.check();
  const nav = reportTopics(main);
  await expect(nav.getByRole('button')).toHaveCount(4);
  const linked = topicChoice(main, linkedMatchTitle);
  const plain = topicChoice(main, plainMatchTitle);
  const independent = topicChoice(main, independentMatchTitle);
  const otherHypothesis = topicChoice(main, fixture.ordinaryTitle);
  await expect(linked).toContainText('4 карточки');
  await expect(
    linked.getByText('Возможное совпадение', { exact: true }),
  ).toBeVisible();
  await expect(plain).toBeVisible();
  await expect(independent).toBeVisible();
  await expect(
    otherHypothesis.getByText('Возможный повтор', { exact: true }),
  ).toBeVisible();
  await expect(topicChoice(main, fixture.title)).toHaveCount(0);
  await linked.click();
  const inspector = topicInspector(main);
  await expect(
    inspector.getByRole('heading', { name: linkedMatchTitle, exact: true }),
  ).toBeVisible();
  await expect(main.locator('.series-review')).toHaveCount(0);
  await expect(
    inspector.getByText(matchDescription, { exact: true }),
  ).toHaveCount(0);
  await expect(
    inspector.getByText(fixture.publicObservation, { exact: true }),
  ).toHaveCount(0);
  await expect(
    inspector.getByText(legacyMixedSample, { exact: true }),
  ).toHaveCount(0);
  await expect(
    inspector.getByRole('button', { name: 'Действия с темой' }),
  ).toHaveCount(0);
  await expect(inspector.getByRole('tab')).toHaveCount(0);

  const found = inspector.locator('.match-cards');
  await expect(
    found.getByRole('heading', { name: 'Найденные карточки' }),
  ).toBeVisible();
  await expect(
    found.getByText(/Примеры:\s*2 из 4 карточек\s*·\s*2 встречи/),
  ).toBeVisible();
  const facts = found.getByRole('listitem');
  await expect(facts).toHaveCount(2);
  await expect(found.getByText(linkedSample, { exact: true })).toBeVisible();
  await expect(
    found.getByText('Первая карточка', { exact: true }),
  ).toBeVisible();
  await expect(found.getByRole('link')).toHaveCount(0);
  await expect(found.locator('[data-decision]')).toHaveCount(0);
  const initialFacts = await facts.allTextContents();
  const save = saveMatch(inspector);
  const add = matchRadio(inspector, 'Добавить к существующей теме');
  const create = matchRadio(inspector, 'Создать новую тему');
  const omit = matchRadio(inspector, 'Исключить из отчёта');
  await expect(inspector.getByRole('radio')).toHaveCount(3);
  await expectInlineMatchRadio(add);
  await expect(save).toBeDisabled();
  await create.check();
  await expect(save).toBeEnabled();
  await omit.check();
  await expect(save).toBeEnabled();
  await add.check();
  await expect(
    inspector.getByText(fixture.title, { exact: true }),
  ).toBeVisible();
  await expect(inspector.getByText('Решено', { exact: true })).toBeVisible();
  await expect(
    inspector.getByRole('button', { name: /^Выберите тему/ }),
  ).toHaveCount(0);
  await expect(save).toBeDisabled();
  const keep = matchRadio(inspector, 'Добавить в тему без переоткрытия');
  await expectInlineMatchRadio(keep);
  await keep.check();
  await expect(save).toBeEnabled();
  expect(await facts.allTextContents()).toEqual(initialFacts);
  await expect(
    inspector.getByText(
      /Группа карточек станет|Тема останется|Карточки пополнят/,
    ),
  ).toHaveCount(0);
  const patches = () =>
    fixture.calls.filter(({ method }) => method === 'PATCH');
  expect(patches()).toEqual([]);

  await save.focus();
  await page.keyboard.press('Enter');
  await expect(linked).toHaveCount(0);
  await expect(plain).toBeFocused();
  await expect(
    inspector.getByRole('heading', { name: plainMatchTitle, exact: true }),
  ).toBeVisible();
  await expect(attention).toHaveAccessibleName('3 Требуют внимания');
  await expect(otherHypothesis).toBeVisible();
  await expect(topicChoice(main, fixture.title)).toHaveCount(0);
  await expect(save).toBeDisabled();
  await omit.check();
  await save.click();
  await expect(plain).toHaveCount(0);
  await independent.click();
  await expect(save).toBeDisabled();
  await expect(add).toBeDisabled();
  await create.check();
  await save.click();
  await expect(independent).toHaveCount(0);
  await expect(attention).toHaveAccessibleName('1 Требуют внимания');
  await expect(otherHypothesis).toBeVisible();
  expect(patches().map(({ body }) => body.action)).toEqual([
    {
      kind: 'decide_match',
      proposalId: linkedMatchId,
      choiceId: linkedChoiceId,
      resolutionDecision: 'keep',
    },
    { kind: 'decide_match', proposalId: plainMatchId, choiceId: null },
    {
      kind: 'decide_match',
      proposalId: generationId,
      choiceId: independentChoiceId,
    },
  ]);

  await main.getByRole('radio', { name: /Все$/ }).check();
  const accepted = topicChoice(main, fixture.title);
  await expect(accepted.getByText('Решено', { exact: true })).toBeVisible();
  await accepted.click();
  await expect(cardsTab(main)).toHaveAccessibleName('Карточки (3)');
  await cardsTab(main).click();
  const current = inspector.getByRole('tabpanel');
  await expect(current.getByText(linkedSample, { exact: true })).toBeVisible();
  await expect(
    current.getByText(fixture.evidenceText, { exact: true }),
  ).toBeVisible();
  await expect(current.getByText(plainSample, { exact: true })).toHaveCount(0);
});

test('a denied mobile match decision clears the proposal and its private evidence', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mountTopicModeration(page, {
    recurrenceMatches: 'ambiguous',
    withMatch: true,
  });
  const main = await open(page);
  const attention = main.getByRole('radio', {
    name: '2 Требуют внимания',
    exact: true,
  });
  await attention.check();
  await expect(reportTopics(main).getByRole('button')).toHaveCount(2);
  const proposal = topicChoice(main, ambiguousMatchTitle);
  const inspector = topicInspector(main);
  await expect(inspector).toHaveCount(0);
  await proposal.click();
  await expect(
    inspector.getByRole('heading', { name: ambiguousMatchTitle, exact: true }),
  ).toBeVisible();
  await backToTopics(main).click();
  await expect(proposal).toBeFocused();
  await expect(inspector).toHaveCount(0);
  await proposal.click();
  await matchRadio(inspector, 'Добавить к существующей теме').check();
  const chooser = inspector.getByRole('button', { name: /^Выберите тему/ });
  await chooser.click();
  await page
    .getByRole('menuitemradio', {
      name: `${fixture.title} (Решено)`,
      exact: true,
    })
    .click();
  await matchRadio(inspector, 'Добавить в тему без переоткрытия').check();
  await expect(
    inspector.getByText(fixture.evidenceText, { exact: true }),
  ).toBeVisible();
  const patches = () =>
    fixture.calls.filter(({ method }) => method === 'PATCH');
  const finish = fixture.holdDecision();
  try {
    await saveMatch(inspector).click();
    await expect.poll(() => patches().length).toBe(1);
    fixture.revoke();
  } finally {
    finish();
  }
  await expect(attention).toHaveCount(0);
  await expect(main.getByRole('radio', { name: /Все$/ })).toBeChecked();
  await expect(
    main.getByText(ambiguousMatchTitle, { exact: true }),
  ).toHaveCount(0);
  await expect(
    main.getByText(independentMatchTitle, { exact: true }),
  ).toHaveCount(0);
  await expect(
    main.getByText(fixture.evidenceText, { exact: true }),
  ).toHaveCount(0);
  await expect(topicChoice(main, fixture.title)).toHaveCount(0);
  expect(patches().map(({ body }) => body.action)).toEqual([
    {
      kind: 'decide_match',
      proposalId: ambiguousMatchId,
      choiceId: linkedChoiceId,
      resolutionDecision: 'keep',
    },
  ]);
});

test('mobile legacy match selects long targets by keyboard and submits an explicit reopen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const fixture = await mountTopicModeration(page, {
    recurrenceMatches: 'ambiguous',
    withMatch: true,
    locale: 'en',
    deniedVariant: true,
    longTitles: true,
    visualStyle: 'folio',
  });
  const main = await open(page);
  const attention = main.getByRole('radio', { name: /Needs attention$/ });
  await attention.check();
  await topicChoice(main, ambiguousMatchTitle, 'en').click();
  const inspector = topicInspector(main);
  const save = saveMatch(inspector, 'en');
  await expectInlineMatchRadio(matchRadio(inspector, 'Create a new topic'));
  await expect(
    inspector.getByRole('heading', { name: 'Cards in selected option' }),
  ).toHaveCount(0);
  await expect(save).toBeDisabled();
  await matchRadio(inspector, 'Add to an existing topic').check();
  const chooser = inspector.getByRole('button', { name: /^Choose a topic/ });
  await chooser.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  const resolvedName = `${fixture.title} (Resolved)`;
  const openName = `${fixture.ordinaryTitle} (Open)`;
  const resolved = menu.getByRole('menuitemradio', {
    name: resolvedName,
    exact: true,
  });
  const openTopic = menu.getByRole('menuitemradio', {
    name: openName,
    exact: true,
  });
  await expect(resolved).toBeVisible();
  await expect(openTopic).toBeVisible();
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(321);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(chooser).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Home');
  await expect(resolved).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chooser).toBeFocused();
  await expect(chooser).toHaveAccessibleName(
    new RegExp(RegExp.escape(resolvedName)),
  );
  await expect(inspector.getByText('Resolved', { exact: true })).toHaveCount(0);
  await expect(
    inspector.getByText(fixture.publicObservation, { exact: true }),
  ).toHaveCount(0);
  await expect(
    inspector.getByText(matchDescription, { exact: true }),
  ).toHaveCount(0);
  await expect(inspector.getByText(/^0 (meetings|cards)$/)).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(
    inspector.getByRole('heading', { name: 'Cards in selected option' }),
  ).toBeVisible();
  await expect(
    inspector.getByText(linkedSample, { exact: true }),
  ).toBeVisible();
  await expect(
    inspector.getByText(fixture.evidenceText, { exact: true }),
  ).toHaveCount(0);
  const reopen = matchRadio(inspector, 'Confirm recurrence and reopen');
  await reopen.check();
  await expect(
    inspector.getByText(fixture.evidenceText, { exact: true }),
  ).toBeVisible();
  await expect(save).toBeEnabled();
  await chooser.click();
  await page.keyboard.press('End');
  await expect(openTopic).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chooser).toHaveAccessibleName(
    new RegExp(RegExp.escape(openName)),
  );
  await expect(reopen).toHaveCount(0);
  await expect(inspector.getByText(plainSample, { exact: true })).toBeVisible();
  const hidden = inspector
    .getByRole('listitem')
    .filter({ hasText: 'Card unavailable.' });
  await expect(hidden).toBeVisible();
  await expect(
    hidden.locator('.analytics-card-meeting, .analytics-card-column'),
  ).toHaveCount(0);
  await expect(inspector.getByText(linkedSample, { exact: true })).toHaveCount(
    0,
  );
  await expect(
    inspector.getByText(fixture.evidenceText, { exact: true }),
  ).toHaveCount(0);
  await expect(
    inspector.getByText(legacyMixedSample, { exact: true }),
  ).toHaveCount(0);
  await chooser.click();
  await resolved.click();
  await expect(reopen).not.toBeChecked();
  await expect(save).toBeDisabled();
  await reopen.check();
  await save.click();
  const next = inspector.getByRole('heading', {
    name: independentMatchTitle,
    exact: true,
  });
  await expect(next).toBeFocused();
  await expect(attention).toHaveAccessibleName('1 Needs attention');
  await main.getByRole('button', { name: 'Back to topics' }).click();
  await expect(topicChoice(main, independentMatchTitle, 'en')).toBeFocused();
  await main.getByRole('radio', { name: /All$/ }).check();
  const accepted = topicChoice(main, fixture.title, 'en');
  await expect(accepted.getByText('Open', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  expect(
    fixture.calls
      .filter(({ method }) => method === 'PATCH')
      .map(({ body }) => body.action),
  ).toEqual([
    {
      kind: 'decide_match',
      proposalId: ambiguousMatchId,
      choiceId: linkedChoiceId,
      resolutionDecision: 'reopen',
    },
  ]);
});

test('a stale match requires a fresh decision and an open target sends no resolution change', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    recurrenceMatches: 'ambiguous',
    conflictMatch: true,
  });
  const main = await open(page);
  await main.getByRole('radio', { name: /1 Требуют внимания$/ }).check();
  await topicChoice(main, ambiguousMatchTitle).click();
  const inspector = topicInspector(main);
  const add = matchRadio(inspector, 'Добавить к существующей теме');
  const save = saveMatch(inspector);
  const chooseOpen = async () => {
    await add.check();
    await inspector.getByRole('button', { name: /^Выберите тему/ }).click();
    await page
      .getByRole('menuitemradio', {
        name: `${fixture.ordinaryTitle} (Открыта)`,
        exact: true,
      })
      .click();
  };
  await chooseOpen();
  await expect(inspector.getByRole('radio')).toHaveCount(3);
  await save.click();
  await expect(main.getByText(/^Темы изменились/)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(add).toBeFocused();
  const patches = () =>
    fixture.calls.filter(({ method }) => method === 'PATCH');
  expect(patches()).toHaveLength(1);
  await chooseOpen();
  await save.click();
  await expect(
    main.getByRole('radio', { name: /0 Требуют внимания$/ }),
  ).toBeFocused();
  expect(patches().map(({ body }) => body.revision)).toEqual([
    generationId,
    replacementId,
  ]);
  for (const { body } of patches()) {
    expect(body.action).toEqual({
      kind: 'decide_match',
      proposalId: ambiguousMatchId,
      choiceId: alternateChoiceId,
    });
  }
});

test('a new topic with multiple possible compositions requires an explicit option', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    withMatch: true,
    multipleNew: true,
  });
  const main = await open(page);
  await main.getByRole('radio', { name: /2 Требуют внимания$/ }).check();
  const proposal = reportTopics(main).getByRole('button', {
    name: /^Предложение \d+/,
  });
  await proposal.click();
  const inspector = topicInspector(main);
  const save = saveMatch(inspector);
  await matchRadio(inspector, 'Создать новую тему').check();
  await expect(save).toBeDisabled();
  await expect(
    inspector.getByRole('heading', { name: 'Карточки выбранного варианта' }),
  ).toHaveCount(0);
  await inspector.getByRole('button', { name: /^Выберите вариант/ }).click();
  await expect(
    page.getByRole('menuitemradio', { name: /Вариант 1/ }),
  ).toBeVisible();
  await page.getByRole('menuitemradio', { name: /Вариант 2/ }).click();
  await expect(
    inspector.getByRole('heading', { name: 'Карточки выбранного варианта' }),
  ).toBeVisible();
  await expect(inspector.getByText(plainSample, { exact: true })).toBeVisible();
  await expect(
    inspector.getByText('Пример новой темы', { exact: true }),
  ).toHaveCount(0);
  await save.click();
  await expect(proposal).toHaveCount(0);
  expect(
    fixture.calls
      .filter(({ method }) => method === 'PATCH')
      .map(({ body }) => body.action),
  ).toEqual([
    {
      kind: 'decide_match',
      proposalId: generationId,
      choiceId: alternateNewChoiceId,
    },
  ]);
});

test('revoking owner rights removes the selected recurrence and restores filter focus', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page);
  const main = await open(page);
  await main.getByRole('radio', { name: /Требуют внимания/ }).check();
  const inspector = topicInspector(main);
  await expect(inspector.getByText(fixture.evidenceText)).toBeVisible();
  const decision = inspector.getByRole('button', {
    name: 'Подтвердить повтор',
  });
  await decision.focus();
  await expect(decision).toBeFocused();
  fixture.revoke();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(main.getByRole('radio')).toHaveCount(3);
  await expect(main.getByRole('radio', { name: /Все$/ })).toBeFocused();
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Удалить отчёт' })).toHaveCount(
    0,
  );
  await expect(
    seriesToolbar(main).getByRole('button', {
      name: /^(Пересчитать отчёт|Отменить анализ|Удалить отчёт|Скачать отчёт)$/,
    }),
  ).toHaveCount(0);
});

test('a late recurrence decision preserves a newer topic selection and revoked writes clear private evidence', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { anotherRecurrence: true });
  const main = await open(page);
  const filter = main.getByRole('radio', { name: /Требуют внимания$/ });
  await filter.check();
  const first = topicChoice(main, fixture.title);
  const second = topicChoice(main, fixture.ordinaryTitle);
  const inspector = topicInspector(main);
  await first.click();
  const include = inspector.getByRole('button', {
    name: 'Включить',
    exact: true,
  });
  const patches = () =>
    fixture.calls.filter(({ method }) => method === 'PATCH');
  const finishFirst = fixture.holdDecision();
  try {
    await include.click();
    await expect.poll(() => patches().length).toBe(1);
    await second.click();
    await expect(second).toBeFocused();
    await expect(inspector.getByText(fixture.otherEvidence)).toBeVisible();
  } finally {
    finishFirst();
  }
  await expect(filter).toHaveAccessibleName('1 Требуют внимания');
  await expect(second).toBeFocused();
  await expect(inspector.getByText(fixture.otherEvidence)).toBeVisible();
  await expect(inspector.getByText(fixture.evidenceText)).toHaveCount(0);

  const finishDenied = fixture.holdDecision();
  try {
    await include.click();
    await expect.poll(() => patches().length).toBe(2);
    fixture.revoke();
  } finally {
    finishDenied();
  }
  await expect(filter).toHaveCount(0);
  await expect(main.getByText(fixture.otherEvidence)).toHaveCount(0);
  await expect(main.getByText(fixture.evidenceText)).toHaveCount(0);
  await expect(main.getByRole('radio', { name: /Все$/ })).toBeChecked();
  expect(patches().map(({ body }) => body.action.cardId)).toEqual([
    recurrenceCardIds[0],
    otherRecurrenceCard,
  ]);
  await expect(topicChoice(main, fixture.ordinaryTitle)).toContainText(
    'Решено',
  );
});

test('including the only pending card keeps the topic resolved without a possible recurrence badge', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page);
  const main = await open(page);
  await main.getByRole('radio', { name: /Требуют внимания/ }).check();
  await topicInspector(main)
    .getByRole('button', { name: 'Включить', exact: true })
    .click();
  await expect(
    main.getByRole('radio', { name: /0 Требуют внимания$/ }),
  ).toBeChecked();
  await main.getByRole('radio', { name: /1 Решённые$/ }).check();
  await expect(reportTopics(main).getByRole('button')).toHaveCount(1);
  await expect(topicChoice(main, fixture.title)).toBeVisible();
  await expect(
    topicInspector(main).locator('[data-tone="resolved"]'),
  ).toBeVisible();
  await expect(main.getByText('Возможный повтор', { exact: true })).toHaveCount(
    0,
  );
});

test('a recurrence card without source access hides metadata and disables all three decisions', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    multipleEvidence: true,
    denyLastEvidence: true,
  });
  const main = await open(page);
  await main.getByRole('radio', { name: /Требуют внимания/ }).check();
  const evidence = topicInspector(main).locator('.recurrence-evidence');
  const hidden = recurrenceCard(evidence, 'Карточка недоступна');
  await expect(hidden).toBeVisible();
  await expect(
    hidden.locator('.analytics-card-meeting, .analytics-card-column'),
  ).toHaveCount(0);
  await expect(
    main.getByText(fixture.remainingEvidenceText.at(-1)),
  ).toHaveCount(0);
  await expect(hidden.getByRole('button')).toHaveCount(3);
  for (const action of await hidden.getByRole('button').all())
    await expect(action).toBeDisabled();
  await expect(
    recurrenceCard(evidence, fixture.evidenceText).getByRole('button', {
      name: 'Включить',
      exact: true,
    }),
  ).toBeEnabled();
  expect(fixture.calls.filter(({ method }) => method === 'PATCH')).toEqual([]);
});

test('a stale direct decision refreshes the report without repeating the mutation', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { conflict: true });
  const main = await open(page);
  await main.getByRole('radio', { name: /Требуют внимания/ }).check();
  await topicInspector(main)
    .getByRole('button', { name: 'Подтвердить повтор', exact: true })
    .click();
  await main.getByRole('radio', { name: /Все$/ }).check();
  await topicChoice(main, fixture.title).click();
  await expect(main.getByText('Изменено в другой вкладке.')).toBeVisible();
  await expect(main.getByText(/^Темы изменились/)).toBeVisible();
  await expect(
    topicInspector(main).getByText('Решено', { exact: true }),
  ).toBeVisible();
  expect(fixture.calls.filter(({ method }) => method === 'PATCH')).toHaveLength(
    1,
  );
  expect(fixture.calls.filter(({ method }) => method === 'GET')).toHaveLength(
    2,
  );
});

test('owner edits text and can restore an excluded card after the topic falls below two meetings', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { redundant: true });
  const main = await open(page);
  const published = main.locator('.analytics-report');
  await topicChoice(main, fixture.title).click();
  const inspector = topicInspector(main);
  const actions = inspector.getByRole('button', { name: 'Действия с темой' });
  await actions.click();
  await page.getByRole('menuitem', { name: /Редактировать/ }).click();
  const editor = page.getByRole('dialog', { name: 'Редактировать тему' });
  await editor.getByLabel('Название темы').fill('Сроки ревью');
  await editor.getByLabel('Описание темы').fill('Согласованное описание темы.');
  await editor.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(
    published.getByText('Согласованное описание темы.'),
  ).toBeVisible();
  await expect(topicChoice(main, 'Сроки ревью')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await actions.click();
  await page.getByRole('menuitem', { name: 'Открыть снова' }).click();
  await expect(inspector.locator('[data-tone="active"]')).toHaveText('Открыта');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Отметить решённой' }).click();
  await expect(inspector.locator('[data-tone="resolved"]')).toHaveText(
    /^Решено\s*·\s*3.+2026/,
  );
  await cardsTab(main).click();
  const included = inspector.getByRole('tabpanel');
  await expect(included.getByText('Первая карточка')).toBeVisible();
  await expect(included.getByText('Вторая карточка')).toBeVisible();
  const related = included
    .getByRole('listitem')
    .filter({ hasText: relatedText });
  const action = related
    .locator('.analytics-card-header')
    .getByRole('button', { name: 'Исключить', exact: true });
  await expect(action).toHaveClass(/icon-button/);
  await expect(action.locator('svg')).toHaveCount(1);
  await expect(action).toHaveText('');
  expect((await action.boundingBox()).width).toBeLessThanOrEqual(36);
  expect((await action.boundingBox()).height).toBeLessThanOrEqual(36);
  const excludeHint = page.getByRole('tooltip', {
    name: 'Исключить из состава темы',
  });
  await action.hover();
  await expect(excludeHint).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(excludeHint).toBeHidden();
  const background = () =>
    related
      .locator('.analytics-card-sheet')
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  const normalBackground = await background();
  await action.focus();
  await expect(excludeHint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(excludeHint).toBeHidden();
  await page.keyboard.press('Enter');
  const restore = related.getByRole('button', { name: 'Вернуть', exact: true });
  await expect(related).toHaveClass(/is-excluded/);
  const excludedLabel = related.getByText('Исключена', { exact: true });
  await expect(excludedLabel).toHaveClass(/visually-hidden/);
  await expect(excludedLabel).toHaveCSS('clip', 'rect(0px, 0px, 0px, 0px)');
  await expect.poll(background).not.toBe(normalBackground);
  await expect(restore).toBeFocused();
  await expect(
    page.getByRole('tooltip', { name: 'Вернуть в состав темы' }),
  ).toBeVisible();
  await expect(included.getByText('Первая карточка')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(cardsTab(main)).toHaveAttribute('aria-selected', 'true');
  await expect(related).toHaveClass(/is-excluded/);
  await restore.click();
  const exclude = related.getByRole('button', {
    name: 'Исключить',
    exact: true,
  });
  await expect(exclude).toBeFocused();
  await expect(related.getByText('Исключена', { exact: true })).toHaveCount(0);
  await expect.poll(background).toBe(normalBackground);
  const lastForMeeting = included
    .getByRole('listitem')
    .filter({ hasText: 'Первая карточка' });
  await lastForMeeting
    .getByRole('button', { name: 'Исключить', exact: true })
    .click();
  await expect(published.getByText('Сроки ревью')).toHaveCount(0);
  await expect(topicChoice(main, fixture.ordinaryTitle)).toBeFocused();
  const filters = main.getByRole('radiogroup', { name: 'Фильтр тем' });
  await expect(filters.getByRole('radio', { name: /1 Все$/ })).toBeChecked();
  await expect(
    filters.getByRole('radio', { name: /0 Решённые$/ }),
  ).toBeVisible();
  fixture.hideExcludedSource(topicCard);
  await filters.getByRole('radio', { name: /1 Вне отчёта$/ }).check();
  const outsideTopic = topicChoice(main, 'Сроки ревью');
  await expect(outsideTopic.locator('.topic-frequency')).toHaveText(
    '1 встреча',
  );
  await outsideTopic.click();
  const composition = topicInspector(main).getByRole('tabpanel');
  const excluded = composition
    .getByRole('listitem')
    .and(composition.locator('.is-excluded'));
  await expect(excluded.getByText('Исключена', { exact: true })).toHaveClass(
    /visually-hidden/,
  );
  await expect(excluded.getByText(/недоступна/)).toBeVisible();
  await expect(
    excluded.locator('.analytics-card-meeting, .analytics-card-column'),
  ).toHaveCount(0);
  await expect(excluded.getByText('Первая карточка')).toHaveCount(0);
  await expect(composition.getByText('Вторая карточка')).toBeVisible();
  await excluded.getByRole('button', { name: 'Вернуть', exact: true }).click();
  const emptyOutside = filters.getByRole('radio', { name: /0 Вне отчёта$/ });
  await expect(emptyOutside).toBeChecked();
  await expect(emptyOutside).toBeFocused();
  await expect(filters.getByRole('radio', { name: /2 Все$/ })).toBeVisible();
  await expect(
    filters.getByRole('radio', { name: /1 Решённые$/ }),
  ).toBeVisible();
  await filters.getByRole('radio', { name: /2 Все$/ }).check();
  await topicChoice(main, 'Сроки ревью').click();
  await expect(published.getByText(/Описание требует проверки/)).toBeVisible();
  expect(
    fixture.calls
      .filter(({ method }) => method === 'PATCH')
      .map(({ body }) => body.action.kind),
  ).toEqual([
    'edit',
    'reopen',
    'resolve',
    'exclude',
    'restore',
    'exclude',
    'restore',
  ]);
  expect(fixture.calls).toContainEqual(
    expect.objectContaining({ method: 'GET', kind: 'combined' }),
  );
  expect(
    fixture.analysisCalls.filter(([path]) => /\/(preview|runs)$/.test(path)),
  ).toEqual([]);
});

test('linked tasks outside the report follow card exclusions, restoration and access loss', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { outside: true });
  fixture.tasks.push(linkedTask);
  const main = await open(page);
  await main.getByRole('radio', { name: /1 Вне отчёта$/ }).check();
  await topicChoice(main, fixture.title).click();
  const inspector = topicInspector(main);
  const tasks = tasksTab(main);
  await expect(tasks).toHaveText('Задачи (1)');
  expect(fixture.taskReads.at(-1).path).toContain(
    '/moderation/topics/' + reviewTopicId + '/tasks',
  );
  const card = inspector
    .getByRole('listitem')
    .filter({ hasText: 'Вторая карточка' });
  const openTask = card.getByRole('button', {
    name: 'Открыть связанную задачу',
  });
  await expect(openTask).toBeVisible();
  await card.getByRole('button', { name: 'Исключить', exact: true }).click();
  await expect(tasks).toHaveCount(0);
  await expect(openTask).toHaveCount(0);
  await card.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect(
    card.getByRole('button', { name: 'Исключить', exact: true }),
  ).toBeFocused();
  await openTask.press('Enter');
  await expect(inspector.getByText(linkedTask.description)).toBeVisible();
  await expect(inspector.getByText(linkedTask.title)).toBeVisible();
  await expect(inspector.getByRole('tab')).toHaveCount(2);
  fixture.revokeSource();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tasks).toHaveCount(0);
  await expect(inspector.getByText(linkedTask.title)).toHaveCount(0);
  await expect(cardsTab(main)).toHaveAttribute('aria-selected', 'true');
  await expect(cardsTab(main)).toBeFocused();
});

const otherTaskSource = {
  cardId: topicCard,
  text: 'Другой источник',
  meetingName: 'Ретроспектива',
  meetingDate,
};
for (const change of ['deleted', 'moved', 'forbidden']) {
  test(
    'linked tasks stay on cards when the original task is ' + change,
    async ({ page }) => {
      const fixture = await mountTopicModeration(page, { role: 'participant' });
      fixture.tasks.push(
        { ...linkedTask },
        { ...linkedTask, id: replacementId, title: 'Следующая задача' },
      );
      const main = await open(page);
      await topicChoice(main, fixture.ordinaryTitle).click();
      await cardsTab(main).click();
      const inspector = topicInspector(main);
      const button = inspector.getByRole('button', {
        name: 'Открыть связанную задачу',
      });
      await expect(button).toBeVisible();
      if (change === 'deleted') fixture.tasks.shift();
      else if (change === 'moved')
        fixture.tasks[0].sourceCard = otherTaskSource;
      else fixture.revokeSource();
      const reads = fixture.publishedCalls.length;
      await button.press('Enter');
      await expect
        .poll(() => fixture.publishedCalls.length)
        .toBeGreaterThan(reads);
      expect(fixture.taskReads.at(-1).taskId).toBe(linkedTask.id);
      await expect(cardsTab(main)).toHaveAttribute('aria-selected', 'true');
      await expect(inspector.locator('.action-item-row')).toHaveCount(0);
      if (change === 'forbidden') {
        await expect(button).toHaveCount(0);
        await expect(tasksTab(main)).toHaveCount(0);
      } else {
        await button.click();
        await expect(
          inspector.locator('.action-item-row[aria-expanded=true]'),
        ).toContainText('Следующая задача');
        expect(fixture.taskReads.at(-1).taskId).toBe(replacementId);
      }
    },
  );
}

for (const continuation of ['load more', 'remove']) {
  test(
    'linked tasks beyond the cursor stay reachable on refresh and ' +
      continuation,
    async ({ page }) => {
      const fixture = await mountTopicModeration(page, { role: 'participant' });
      for (let i = 0; i < 51; i++)
        fixture.tasks.push({
          ...linkedTask,
          id: crypto.randomUUID(),
          title: 'Задача ' + (i + 1),
          sourceCard: otherTaskSource,
        });
      fixture.tasks.push({ ...linkedTask });
      const main = await open(page);
      await topicChoice(main, fixture.ordinaryTitle).click();
      const inspector = topicInspector(main);
      const rows = inspector.locator('.action-item-row');
      await tasksTab(main).click();
      await rows.first().press('Enter');
      await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
      await cardsTab(main).click();
      await inspector
        .getByRole('button', { name: 'Открыть связанную задачу' })
        .click();
      const last = rows.last();
      await expect(tasksTab(main)).toHaveText('Задачи (52)');
      await expect(rows).toHaveCount(51);
      await expect(last).toBeFocused();
      await expect(last).toBeInViewport();
      await expect(last).toContainText(linkedTask.title);
      await expect(last).toHaveAttribute('aria-expanded', 'true');
      await expect(rows.first()).toHaveAttribute('aria-expanded', 'false');
      await expect(inspector.locator('.action-item-detail')).toHaveCount(1);
      fixture.tasks.at(-1).title = 'Уточнить срок повторно';
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(last).toContainText('Уточнить срок повторно');
      expect(fixture.taskReads.at(-1).taskId).toBe(linkedTask.id);
      await expect(last).toBeFocused();
      if (continuation === 'load more') {
        const more = inspector.getByRole('button', { name: 'Показать ещё' });
        await more.click();
        await expect(more).toHaveCount(0);
        await expect(rows).toHaveCount(52);
        await expect(rows.nth(50)).toContainText('Задача 51');
        await expect(last).toContainText('Уточнить срок повторно');
        await expect(last).toHaveAttribute('aria-expanded', 'true');
        expect(fixture.taskReads.at(-1)).toMatchObject({
          after: fixture.tasks[49].id,
          taskId: null,
        });
      } else {
        fixture.tasks.pop();
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(rows).toHaveCount(50);
        await expect(last).toBeFocused();
        await expect(last).toContainText('Задача 50');
        await expect(last).toHaveAttribute('aria-expanded', 'false');
      }
    },
  );
}

test('linked tasks preserve already opened pages during revalidation and restart a stale cursor', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { role: 'participant' });
  for (let i = 0; i < 51; i++)
    fixture.tasks.push({
      ...linkedTask,
      id: crypto.randomUUID(),
      title: 'Задача ' + (i + 1),
    });
  const main = await open(page);
  await topicChoice(main, fixture.ordinaryTitle).click();
  const inspector = topicInspector(main);
  const tasks = tasksTab(main);
  await expect(tasks).toHaveText('Задачи (51)');
  await tasks.click();
  const more = inspector.getByRole('button', { name: 'Показать ещё' });
  await more.click();
  const last = inspector.locator('.topic-tasks .action-item-list > li').last();
  await expect(last).toContainText('Задача 51');
  await last.locator('.action-item-row').click();
  fixture.tasks.at(-1).title = 'Изменённая задача';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(last).toContainText('Изменённая задача');
  await expect(last.locator('.action-item-row')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(fixture.taskReads.at(-1).after).toBe(fixture.tasks[49].id);
  await topicChoice(main, fixture.title).click();
  await expect(tasks).toHaveCount(0);
  await topicChoice(main, fixture.ordinaryTitle).click();
  await tasks.click();
  fixture.tasks.splice(0, 50);
  await more.click();
  await expect(tasks).toHaveText('Задачи (1)');
  await tasks.click();
  await expect(inspector.getByRole('listitem')).toHaveCount(1);
  await expect(last).toContainText('Изменённая задача');
});

test('linked tasks refresh in the selected topic, preserve expansion and restore tab focus after removal', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, { long: true });
  const main = await open(page);
  const inspector = topicInspector(main);
  const selected = topicChoice(main, fixture.ordinaryTitle);
  const tasks = tasksTab(main);
  await expect(inspector.getByRole('tab')).toHaveCount(2);
  await selected.click();
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await expect(tasks).toHaveCount(0);
  fixture.tasks.push(
    { ...linkedTask, status: 'in_progress' },
    {
      ...linkedTask,
      id: replacementId,
      title: 'Проверить договорённость',
      status: 'done',
      assignee: null,
      description: '',
    },
  );
  await main.getByRole('button', { name: 'Обновить список серий' }).click();
  await expect(tasks).toHaveText('Задачи (2)');
  const trend = inspector.getByRole('tab', { name: 'Динамика' });
  await expect(trend).toHaveAttribute('aria-selected', 'true');
  await trend.press('ArrowLeft');
  await expect(tasks).toBeFocused();
  await tasks.press('ArrowRight');
  await expect(trend).toBeFocused();
  await trend.press('End');
  await expect(tasks).toBeFocused();
  const panel = inspector.getByRole('tabpanel');
  await expect(panel.locator('.action-item-row strong')).toHaveText(
    fixture.tasks.map((item) => item.title),
  );
  await expect(panel.getByText('В работе')).toBeVisible();
  await expect(panel.getByText('Выполнена')).toBeVisible();
  await expect(panel.getByText(/Просрочена/)).toHaveCount(1);
  await expect(panel.getByText(linkedTask.assignee.name)).toBeVisible();
  await expect(panel.getByText(linkedTask.description)).toHaveCount(0);
  await expect(panel.locator(`time[datetime="${meetingDate}"]`)).toHaveCount(2);
  await expect(panel.locator('.action-item-controls')).toHaveCount(0);
  const source = panel.locator('.action-item-row').first();
  await source.press('Enter');
  await expect(panel.getByText(linkedTask.description)).toBeVisible();
  await source.press('Space');
  await expect(source).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByText(linkedTask.description)).toHaveCount(0);
  await source.press('Space');
  await expect(panel.locator('.analytics-card-text')).toHaveCount(0);
  expect(fixture.publishedCalls).toEqual([]);
  Object.assign(fixture.tasks[0], {
    title: 'Проверить ещё раз',
    description: 'Новый срок',
    status: 'cancelled',
    dueDate: null,
    assignee: null,
  });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(panel.getByText('Проверить ещё раз')).toBeVisible();
  await expect(panel.getByText('Новый срок')).toBeVisible();
  await expect(panel.getByText('Отменена')).toBeVisible();
  await expect(panel.getByText(/Просрочена/)).toHaveCount(0);
  await expect(panel.getByText(linkedTask.assignee.name)).toHaveCount(0);
  await expect(tasks).toHaveAttribute('aria-selected', 'true');
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toHaveAttribute('aria-expanded', 'true');
  fixture.tasks[0].sourceCard = otherTaskSource;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(source).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByText('Новый срок')).toHaveCount(0);
  await source.press('Enter');
  await expect(source).toHaveAttribute('aria-expanded', 'true');
  fixture.tasks.shift();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tasks).toHaveText('Задачи (1)');
  await expect(source).toBeFocused();
  await expect(source).toContainText('Проверить договорённость');
  fixture.tasks.length = 0;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tasks).toHaveCount(0);
  await expect(trend).toBeFocused();
  await expect(trend).toHaveAttribute('aria-selected', 'true');
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  expect(fixture.analysisCalls.every(([, method]) => method === 'GET')).toBe(
    true,
  );
});

for (const [width, visualStyle, theme, locale] of [
  [320, 'folio', 'dark', 'ru'],
  [390, 'classic', 'light', 'en'],
  [430, 'alloy', 'dark', 'en'],
  [820, 'classic', 'light', 'ru'],
  [950, 'folio', 'dark', 'en'],
  [1440, 'folio', 'light', 'en'],
  [1440, 'classic', 'dark', 'ru'],
  [1440, 'alloy', 'light', 'ru'],
]) {
  test.describe(`linked tasks in ${visualStyle} ${theme} ${locale} at ${width}px`, () => {
    const narrow = width < 761;
    test.use({ hasTouch: narrow, viewport: { width, height: 900 } });
    test('a card link opens its task description without leaving the topic', async ({
      page,
    }, testInfo) => {
      const fixture = await mountTopicModeration(page, {
        visualStyle,
        theme,
        locale,
        role: width === 320 ? 'owner' : 'participant',
        anotherRecurrence: width === 320,
        long: true,
        longTitles: true,
      });
      fixture.tasks.push(
        {
          ...linkedTask,
          title: 'Согласовать порядок передачи задач между сменами',
          description: 'Проверить сроки с коллегами.\n' + 'X'.repeat(160),
          ...(width === 950 && {
            assignee: { ...linkedTask.assignee, name: 'X'.repeat(90) },
          }),
        },
        {
          ...linkedTask,
          id: replacementId,
          title: 'Подвести итоги',
          status: 'done',
          dueDate: null,
          assignee: null,
          description: '',
        },
      );
      const main = await open(page);
      const activate = (locator) => (narrow ? locator.tap() : locator.click());
      await activate(topicChoice(main, fixture.ordinaryTitle, locale));
      const tasks = tasksTab(main);
      const inspector = topicInspector(main);
      const panel = inspector.getByRole('tabpanel');
      await activate(cardsTab(main));
      const link = panel.getByRole('button', {
        name:
          locale === 'ru'
            ? 'Открыть связанную задачу'
            : 'Open linked action item',
      });
      await expect(link).toBeVisible();
      await expect(panel.getByText(longColumnName)).toBeVisible();
      if (narrow) {
        expect((await link.boundingBox()).width).toBeGreaterThanOrEqual(44);
        if (width === 320) {
          const exclude = panel.getByRole('button', {
            name: 'Исключить',
            exact: true,
          });
          const box = await link.boundingBox();
          expect((await exclude.boundingBox()).x).toBeGreaterThanOrEqual(
            box.x + box.width,
          );
        }
      } else {
        const hint = page.getByRole('tooltip', {
          name:
            locale === 'ru'
              ? 'Есть связанная задача'
              : 'Has a linked action item',
        });
        await link.hover();
        await expect(hint).toBeVisible();
        await page.mouse.move(0, 0);
        await link.focus();
        await expect(hint).toBeVisible();
        await link.press('Escape');
        await expect(hint).toBeHidden();
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: testInfo.outputPath(
          `link-${visualStyle}-${theme}-${locale}-${width}.png`,
        ),
        fullPage: true,
      });
      await activate(link);
      await expect(tasks).toHaveAttribute('aria-selected', 'true');
      const source = panel.locator('.action-item-row').first();
      await expect(source).toBeFocused();
      await expect(source).toBeInViewport();
      await expect(source).toHaveAttribute('aria-expanded', 'true');
      await expect(panel.locator('.action-items-columns')).toHaveCount(0);
      await expect(panel.locator('.analytics-card-text')).toHaveCount(0);
      await expect(panel.locator('.action-item-detail')).toContainText(
        'Проверить сроки с коллегами.',
      );
      await expect(
        panel.locator('.action-item-expansion-enter-active'),
      ).toHaveCount(0);
      await expect(source.locator('.task-meeting')).toContainText(
        longMeetingName,
      );
      await expect(inspector.locator('.action-item-controls')).toHaveCount(0);
      expect(
        await inspector.evaluate((element) =>
          [
            element,
            ...element.querySelectorAll(
              '.topic-tabs, [role=tabpanel], .action-item-row, .action-item-detail, .analytics-card-sheet',
            ),
          ].every((node) => node.scrollWidth <= node.clientWidth + 1),
        ),
      ).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: testInfo.outputPath(
          `tasks-${visualStyle}-${theme}-${locale}-${width}.png`,
        ),
        fullPage: true,
      });
      const second = panel.locator('.action-item-row').last();
      await activate(second);
      await expect(source).toHaveAttribute('aria-expanded', 'false');
      await expect(second).toHaveAttribute('aria-expanded', 'true');
      await expect(panel.locator('.action-item-detail')).toHaveCount(1);
      await expect(
        panel.getByText(locale === 'ru' ? 'Нет описания' : 'No description'),
      ).toBeVisible();
      await activate(second);
      await expect(panel.locator('.action-item-detail')).toHaveCount(0);
      await activate(cardsTab(main));
      await expect(panel.locator('.analytics-card-text')).toContainText(
        longCard.slice(0, 50),
      );
      await activate(
        inspector.getByRole('tab', {
          name: locale === 'ru' ? 'Динамика' : 'Trend',
        }),
      );
      await expect(panel.locator('.topic-trend')).toBeVisible();
    });
  });
}

test('desktop charts every meeting and keeps the topic area aligned to the viewport across nonempty filters and tabs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await mountTopicModeration(page, { dashboard: true });
  const main = await open(page);
  const first = topicChoice(main, fixture.title);
  const second = topicChoice(main, fixture.ordinaryTitle);
  for (const [filter, icon] of [
    ['all', 'checklist'],
    ['resolved', 'check'],
    ['attention', 'warning'],
  ])
    await expect(
      main.locator(
        `[data-tone="${filter}"] .filter-value [data-icon="${icon}"]`,
      ),
    ).toBeVisible();
  await expect(main.locator('.filter-label').first()).toHaveCSS(
    'font-weight',
    '600',
  );
  await expect(seriesToolbar(main).locator('.series-picker-label')).toHaveText(
    'Серия',
  );
  await expect(
    main.getByRole('heading', { name: 'Отчёт по серии', exact: true }),
  ).toHaveCount(0);
  await expect(reportTopics(main)).toHaveAccessibleName('Темы отчёта');
  await expect(
    main.getByText('Повторяющиеся темы', { exact: true }),
  ).toHaveCount(0);
  const resolvedHeading = first.locator('.topic-list-heading');
  await expect(
    resolvedHeading.getByText(fixture.title, { exact: true }),
  ).toBeVisible();
  await expect(
    first.locator('.topic-frequency.status-badge.status-badge-muted'),
  ).toHaveText('2 встречи');
  await expect(
    first.locator('.topic-list-meta .status-badge[data-tone="resolved"]'),
  ).toHaveText('Решено');
  await expect(
    second.locator('.topic-list-meta .status-badge[data-tone="active"]'),
  ).toHaveText('Открыта');
  await expect(first.locator('.topic-list-meta .status-badge')).toHaveText([
    'Решено',
    '2 встречи',
  ]);
  await expect(resolvedHeading.locator('.status-badge')).toHaveCount(0);
  await expect(first).toHaveAccessibleName(`${fixture.title} Решено 2 встречи`);
  await expect(first.getByText(/2026/)).toHaveCount(0);
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toHaveCSS('padding-inline-start', '12px');
  await expect(second).toHaveAttribute('aria-pressed', 'false');
  await expect(second).toHaveCSS('padding-inline-start', '12px');
  const inspector = topicInspector(main);
  await expect(
    inspector.getByRole('heading', { name: fixture.title }),
  ).toBeVisible();
  await expect(inspector.locator('.topic-back')).toHaveCount(0);
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  await expect(inspector.locator('[data-tone="resolved"]')).toHaveText(
    /^Решено\s*·\s*3.+2026/,
  );
  await expect(
    inspector.getByText('Возможный повтор', { exact: true }),
  ).toBeVisible();
  await expect(
    inspector.getByRole('tabpanel').getByText(/^2\s*\/\s*5$/),
  ).toBeVisible();
  const graph = inspector.getByRole('list', { name: 'Карточки по встречам' });
  await expect(graph.getByRole('listitem')).toHaveCount(5);
  for (const [index, order, count] of [
    [0, 1, 2],
    [1, 2, 3],
    [2, 4, 0],
    [3, 6, 0],
    [4, 8, 0],
  ]) {
    const row = graph.getByRole('listitem').nth(index);
    await expect(row).toContainText(
      new RegExp('(?:^|\\s|№|#)' + order + '(?:\\D|$)'),
    );
    await expect(row).toContainText(
      new RegExp('(?:^|\\D)' + count + '\\s*карточ'),
    );
  }
  const meeting = graph.getByRole('listitem').nth(1);
  await expect(meeting.locator('time.plot-label')).toHaveAttribute(
    'datetime',
    coverage.lastMeeting.createdAt,
  );
  await expect(meeting.locator('.plot-label')).not.toContainText(/№|#/);
  const meetingTrigger = meeting.locator('.plot-meeting');
  const tooltip = page.getByRole('tooltip');
  await meetingTrigger.hover();
  await expect(tooltip).toHaveText('Ретроспектива передачи задач');
  await page.mouse.move(10, 10);
  await expect(tooltip).toBeHidden();
  await meetingTrigger.focus();
  await expect(tooltip).toHaveText('Ретроспектива передачи задач');
  await first.focus();
  await expect(tooltip).toBeHidden();
  await expect(
    graph.getByRole('listitem').first().getByRole('button'),
  ).toHaveCount(0);
  expect(
    fixture.analysisCalls.filter(([path]) => path.endsWith('/scope')),
  ).toEqual([]);

  const topicArea = main.locator('.report-topics');
  const topicList = reportTopics(main);
  await expect(topicList).toHaveClass(/\bpanel\b/);
  await expect(inspector).toHaveClass(/\bpanel\b/);
  const leftPanel = await topicList.boundingBox();
  const rightPanel = await inspector.boundingBox();
  expect(rightPanel.x - leftPanel.x - leftPanel.width).toBeCloseTo(16, 0);
  expect(leftPanel.y).toBeCloseTo(rightPanel.y, 0);
  expect(leftPanel.height).toBeCloseTo(rightPanel.height, 0);
  const layout = async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    return topicArea.evaluate((element) => {
      const { height, bottom } = element.getBoundingClientRect();
      const { scrollHeight, clientHeight } = document.documentElement;
      const workspace = element.closest('.workspace-page');
      const padding = parseFloat(getComputedStyle(workspace).paddingBlockEnd);
      return {
        height,
        gap: clientHeight - bottom,
        padding,
        pageOverflow: scrollHeight - clientHeight,
      };
    });
  };
  await expect.poll(layout).toMatchObject({ pageOverflow: 0 });
  const original = await layout();
  expect(Math.abs(original.gap - original.padding)).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: test.info().outputPath('series-1440-detail.png'),
  });
  await cardsTab(main).click();
  await expect(inspector.getByText('Первая карточка')).toBeVisible();
  expect(await layout()).toEqual(original);
  await inspector.getByRole('tab', { name: 'Динамика' }).click();
  await expect(graph).toBeVisible();
  expect(await layout()).toEqual(original);
  await second.click();
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(
    inspector.getByRole('heading', { name: fixture.ordinaryTitle }),
  ).toBeVisible();
  await expect(inspector.getByText(fixture.publicObservation)).toHaveCount(0);
  await expect(
    inspector.getByText('Возможный повтор', { exact: true }),
  ).toHaveCount(0);
  await expect(inspector.locator('[data-tone="active"]')).toHaveText('Открыта');
  await main.getByRole('radio', { name: /Открытые$/ }).check();
  await expect(first).toHaveCount(0);
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByText('Открытые темы', { exact: true })).toHaveCount(0);
  expect(await layout()).toEqual(original);
  await main.getByRole('radio', { name: /Решённые$/ }).check();
  await expect(second).toHaveCount(0);
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByText('Решённые темы', { exact: true })).toHaveCount(0);
  await expect(inspector.getByText(fixture.publicObservation)).toBeVisible();
  expect(await layout()).toEqual(original);
  await page.setViewportSize({ width: 1440, height: 1040 });
  await expect
    .poll(async () => (await layout()).height)
    .toBeGreaterThan(original.height + 100);
  const resized = await layout();
  expect(Math.abs(resized.gap - original.gap)).toBeLessThanOrEqual(2);
  expect(resized.pageOverflow).toBe(0);
  await page.setViewportSize({ width: 1440, height: 620 });
  await expect.poll(async () => Math.round((await layout()).height)).toBe(256);
  await cardsTab(main).click();
  const firstCard = inspector.getByText('Первая карточка');
  await firstCard.scrollIntoViewIfNeeded();
  await expect(firstCard).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect((await topicArea.boundingBox()).height).toBeCloseTo(256, 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await main.getByRole('radio', { name: /0 Вне отчёта$/ }).check();
  await expect(topicArea).toHaveCount(0);
  const emptyFilter = main.locator('.empty-state.compact.topic-frame');
  await expect(emptyFilter).toHaveCSS('border-top-style', 'dashed');
  await expect(
    emptyFilter.getByText('Нет тем по выбранному фильтру', { exact: true }),
  ).toBeVisible();
});

for (const [width, visualStyle, theme] of [
  [320, 'folio', 'dark'],
  [390, 'classic', 'light'],
]) {
  test(`narrow topic navigation and card headers remain usable at ${width}px in ${visualStyle}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 780 });
    const fixture = await mountTopicModeration(page, {
      many: true,
      theme,
      visualStyle,
      longTitles: true,
    });
    const main = await open(page);
    await expect(main.locator('.filter-label').first()).toHaveCSS(
      'font-weight',
      '600',
    );
    await expect(page.locator('html')).toHaveAttribute(
      'data-visual-style',
      visualStyle,
    );
    const first = topicChoice(main, fixture.title);
    await expect(first).toBeVisible();
    await expect(reportTopics(main)).toHaveClass(/\bpanel\b/);
    const topicHeading = first.locator('.topic-list-heading');
    const meta = first.locator('.topic-list-meta');
    const badge = meta.getByText('Решено', { exact: true });
    await expect(badge).toBeVisible();
    await expect(
      topicHeading.getByText(fixture.title, { exact: true }),
    ).toBeVisible();
    const rowBox = await first.boundingBox();
    const badgeBox = await badge.boundingBox();
    const headingBox = await topicHeading.boundingBox();
    const metaBox = await meta.boundingBox();
    expect(metaBox.y).toBeGreaterThanOrEqual(
      headingBox.y + headingBox.height - 1,
    );
    expect(badgeBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width,
    );
    expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(
      rowBox.y + rowBox.height,
    );
    expect(
      await meta.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await expect(topicInspector(main)).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath(`series-${width}-list.png`),
    });
    await first.focus();
    await page.keyboard.press('Enter');
    const inspector = topicInspector(main);
    await expect(inspector).toHaveClass(/\bpanel\b/);
    await expect(reportTopics(main)).toBeHidden();
    const cards = cardsTab(main);
    const back = backToTopics(main);
    const title = inspector.getByRole('heading', { name: fixture.title });
    await expect(title).toBeFocused();
    await expect(back).toHaveText('');
    await expect(back.locator('[data-icon="back"]')).toBeVisible();
    const arrow = await back.boundingBox();
    const heading = await title.boundingBox();
    expect(arrow.width).toBeGreaterThanOrEqual(44);
    expect(arrow.height).toBeGreaterThanOrEqual(44);
    expect(arrow.x + arrow.width).toBeLessThanOrEqual(heading.x + 1);
    expect(arrow.y).toBeLessThan(heading.y + heading.height);
    expect(arrow.y + arrow.height).toBeGreaterThan(heading.y);
    await expect(
      inspector.getByRole('tab', { name: 'Динамика' }),
    ).toHaveAttribute('aria-selected', 'true');
    await cards.click();
    await expect(cards).toHaveAttribute('aria-selected', 'true');
    const firstCard = inspector
      .getByRole('listitem')
      .filter({ hasText: 'Первая карточка' });
    await expect(firstCard.getByText(longMeetingName)).toBeVisible();
    await expect(firstCard.getByText(longColumnName)).toBeVisible();
    const marker = firstCard.locator('.analytics-column-marker');
    await expect(marker).toBeVisible();
    await expect(firstCard).toHaveAttribute('data-color', 'mint');
    const column = firstCard.locator('.analytics-card-column');
    const fits = await column.evaluate((element) => {
      const header = element
        .closest('.analytics-source-card')
        .getBoundingClientRect();
      const content = element.getBoundingClientRect();
      return content.left >= header.left && content.right <= header.right;
    });
    expect(fits).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`series-${width}-detail.png`),
    });
    const lastCard = inspector.getByText('Дополнительная карточка 40', {
      exact: true,
    });
    const body = inspector.getByRole('tabpanel');
    const pageStart = await page.evaluate(() => window.scrollY);
    expect(
      await body.evaluate((element) => getComputedStyle(element).overflowY),
    ).toBe('visible');
    await lastCard.scrollIntoViewIfNeeded();
    await expect(lastCard).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(
      pageStart,
    );
    expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
    const requests = fixture.publishedCalls.length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect
      .poll(() => fixture.publishedCalls.length)
      .toBeGreaterThan(requests);
    await expect(cards).toHaveAttribute('aria-selected', 'true');
    await expect(
      inspector.getByRole('heading', { name: fixture.title }),
    ).toBeVisible();
    await back.press('Enter');
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await first.click();
    await expect(cards).toHaveAttribute('aria-selected', 'true');
    await backToTopics(main).click();
    await topicChoice(main, fixture.ordinaryTitle).click();
    await expect(
      inspector.getByRole('tab', { name: 'Динамика' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}

test('long topic and card lists scroll independently on desktop and leave controls reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await mountTopicModeration(page, {
    many: true,
    preExcluded: true,
  });
  const main = await open(page);
  await topicChoice(main, fixture.title).click();
  const inspector = topicInspector(main);
  const heading = inspector.getByRole('heading', { name: fixture.title });
  const cards = cardsTab(main);
  await cards.click();
  const nav = reportTopics(main);
  const body = inspector.getByRole('tabpanel');
  await expect(
    body.getByText('Дополнительная карточка 40', { exact: true }),
  ).toBeAttached();
  const range = (locator) =>
    locator.evaluate((element) => element.scrollHeight - element.clientHeight);
  const offset = (locator) => locator.evaluate((element) => element.scrollTop);
  expect(await range(nav)).toBeGreaterThan(0);
  expect(await range(body)).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollHeight - root.clientHeight;
    }),
  ).toBe(0);
  const navStart = await offset(nav);
  const bodyStart = await offset(body);
  await nav.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => offset(nav)).toBeGreaterThan(navStart);
  expect(await offset(body)).toBe(bodyStart);
  const navEnd = await offset(nav);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => offset(body)).toBeGreaterThan(bodyStart);
  expect(await offset(nav)).toBe(navEnd);
  await expect(heading).toBeInViewport();
  await expect(cards).toBeInViewport();
  await body.getByRole('button', { name: 'Показать ещё' }).click();
  const finalRow = body
    .getByRole('listitem')
    .filter({ hasText: 'Дополнительная карточка 58' });
  await expect(finalRow).toHaveClass(/is-excluded/);
  await expect(
    finalRow.getByRole('button', { name: 'Вернуть', exact: true }),
  ).toBeVisible();
  await expect(body.getByRole('listitem')).toHaveCount(60);
  expect(fixture.publishedCalls).toContainEqual(
    expect.objectContaining({
      view: 'combined',
      revision: 'a'.repeat(64),
      after: expect.any(String),
    }),
  );
  await finalRow.getByRole('button', { name: 'Вернуть', exact: true }).click();
  const reverse = finalRow.getByRole('button', {
    name: 'Исключить',
    exact: true,
  });
  await expect(reverse).toBeFocused();
  await expect(reverse).toBeInViewport();
  await expect(finalRow.getByText('Исключена', { exact: true })).toHaveCount(0);
  await expect(body.getByRole('listitem')).toHaveCount(60);
  await inspector.getByRole('button', { name: 'Действия с темой' }).click();
  const edit = page.getByRole('menuitem', { name: /Редактировать/ });
  await expect(edit).toBeInViewport();
  await edit.click();
  await expect(
    page.getByRole('dialog', { name: 'Редактировать тему' }),
  ).toBeVisible();
});

test('owner chooses stage-specific routes and approves one run; keyboard and toolbar cancel', async ({
  page,
}) => {
  const f = await mount(page, {
    meetings: scopeMeetings.map((meeting) => ({ ...meeting, cardCount: 1000 })),
  });
  const d = await open(page);
  await expect(seriesPicker(d)).toBeFocused();
  await expect(d.getByText(report.topics[0].observation)).toBeVisible();
  await expect(
    topicChoice(d, report.topics[0].title, 'en').locator('.topic-frequency'),
  ).toHaveText('2 meetings');
  await expect(d.locator('.report-meta')).toHaveText(/^2\smeetings · /);
  expect(f.calls.some(([path]) => path.endsWith('/scope'))).toBe(false);
  await d.getByRole('button', { name: 'Recalculate report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
  const grid = dialog.getByRole('table');
  await expect(
    grid.getByRole('columnheader', { name: 'Embedding' }),
  ).toBeVisible();
  await expect(
    grid.getByRole('columnheader', { name: 'Report generation' }),
  ).toBeVisible();
  await expect(dialog.locator('.ai-board-name')).toHaveCount(0);
  await expect(dialog.getByText(/^2 meetings ·/)).toHaveCount(0);
  const profiles = grid
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Profile' }) });
  const select = profiles.getByRole('button', {
    name: /^Profile · Card embeddings:/,
  });
  const generation = profiles.getByRole('button', {
    name: /^Profile · Report generation:/,
  });
  for (const profile of [select, generation]) {
    await expect(profile).toBeVisible();
    expect((await profile.boundingBox()).height).toBe(36);
  }
  const owners = grid
    .getByRole('rowheader', { name: 'Profile owner' })
    .locator('..')
    .getByRole('cell');
  await expect(owners).toHaveText(['System', 'System']);
  await generation.click();
  await page.getByRole('menuitemradio', { name: /Personal model/ }).click();
  await expect(owners).toHaveText(['System', 'You']);
  await select.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitemradio', { name: /Shared test model/ }).click();
  await expect(select).toBeFocused();
  await expect(dialog.getByText(stages.embedding.recipient)).toBeVisible();
  await expect(dialog.getByText('Available after grouping')).toBeVisible();
  await expect(owners).toHaveText(['Synthetic peer', 'You']);
  await expect(grid.getByRole('rowheader')).toHaveText([
    'Profile',
    'Profile owner',
    'Provider',
    'Service address',
    'Model',
    'Connection',
    'Data',
    'Quota',
    'AI profiles',
  ]);
  await expect(
    grid
      .getByRole('rowheader', { name: 'Provider' })
      .locator('..')
      .getByRole('cell'),
  ).toHaveText(['OpenAI-compatible', 'OpenAI']);
  await expect(
    grid
      .getByRole('rowheader', { name: 'Connection', exact: true })
      .locator('..')
      .getByRole('cell'),
  ).toHaveText(['Global proxy', 'Direct']);
  await expect(grid.getByText('Maximum service requests')).toHaveCount(0);
  await expect(dialog.locator('.ai-notice.ai-disclosure')).toContainText(
    'The embedding service receives card text',
  );
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await expect(
    dialog.getByRole('button', { name: /^Meetings for analysis:/ }),
  ).toHaveAccessibleName(/Selected: 2 meetings, 2[\s,]?000 cards/);
  expect(f.calls.filter(([p]) => p.endsWith('/scope'))).toHaveLength(1);
  const submit = dialog.getByRole('button', { name: 'Send data and create' });
  const release = f.holdSubmission();
  try {
    await submit.click();
    await expect
      .poll(() => f.calls.filter(([p]) => p.endsWith('/runs')).length)
      .toBe(1);
    await expect(submit).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
  } finally {
    release();
  }
  await expect(dialog).toHaveCount(0);
  const published = d.locator('.analytics-report');
  const toolbar = seriesToolbar(d);
  const progress = d
    .getByRole('status')
    .filter({ hasText: /^Analysis in progress$/ });
  await expect(seriesPicker(toolbar)).toBeVisible();
  await expect(toolbar.locator('.series-picker-label')).toHaveText('Series');
  await expect(progress).toHaveCount(1);
  await expect(d.locator('.analytics-pending')).toHaveCount(0);
  await expect(published.getByText(report.topics[0].observation)).toBeVisible();
  expect(f.calls.filter(([p]) => p.endsWith('/runs'))).toHaveLength(1);
  expect(
    f.calls.filter(([p]) => p.endsWith('/preview')).at(-1)[2]
      .embeddingSelection,
  ).toEqual(shared.selection);
  expect(f.calls.find(([p]) => p.endsWith('/runs'))[2].consent).toEqual({
    embedding: true,
    generative: true,
  });
  const actions = toolbar.locator('.analytics-actions');
  const cancel = actions.getByRole('button', { name: 'Cancel analysis' });
  await expect(cancel).toBeEnabled();
  await expect(cancel).toHaveClass(/\bdanger-outline\b/);
  expect((await cancel.boundingBox()).height).toBeCloseTo(36, 1);
  await expect(
    actions.getByRole('button', { name: 'Download report' }),
  ).toHaveCount(0);
  await expect(
    actions.getByRole('button', { name: 'Delete report' }),
  ).toBeDisabled();
  await cancel.press('Escape');
  await expect(progress).toHaveCount(1);
  expect(f.calls.filter(([p]) => p.endsWith('/cancel'))).toHaveLength(0);
  const desktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(actions).toHaveCount(0);
  const menuButton = seriesMenu(d);
  const pickerBox = await seriesPicker(toolbar).boundingBox();
  const menuBox = await menuButton.boundingBox();
  expect(menuBox.x).toBeGreaterThan(pickerBox.x + pickerBox.width);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(320);
  expect(
    Math.abs(
      menuBox.y + menuBox.height / 2 - pickerBox.y - pickerBox.height / 2,
    ),
  ).toBeLessThanOrEqual(2);
  await menuButton.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'Series actions', exact: true });
  const rename = menu.getByRole('menuitem', { name: 'Rename series' });
  const mobileCancel = menu.getByRole('menuitem', { name: 'Cancel analysis' });
  await expect(rename).toBeFocused();
  await expect(
    menu.getByRole('menuitem', { name: 'Delete report' }),
  ).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: /Download/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menuButton).toBeFocused();
  await menuButton.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(mobileCancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(d.getByText('Analysis was cancelled.')).toBeVisible();
  await expect(progress).toHaveCount(0);
  expect(f.calls.filter(([p]) => p.endsWith('/cancel'))).toHaveLength(1);
  const mobileDelete = await openSeriesAction(page, d, 'Delete report');
  await expect(mobileDelete).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.setViewportSize(desktopViewport);
  await expect(published.getByText(report.topics[0].observation)).toBeVisible();
  expect(f.calls.some(([path]) => path.endsWith('/export'))).toBe(false);
});

test('a participant can read the prior report during analysis without a cancel action', async ({
  page,
}) => {
  const fixture = await mount(page, {
    locale: 'ru',
    role: 'participant',
    initialJob: {
      id: jobId,
      status: 'running',
      stage: 'generative',
      canCancel: true,
    },
  });
  const main = await open(page);
  const published = main.locator('.analytics-report');
  await expect(seriesPicker(main, 'ru')).toBeVisible();
  const progress = published
    .getByRole('status')
    .filter({ hasText: /^Идёт анализ$/ });
  await expect(progress).toHaveCount(1);
  const badge = progress.locator('.status-badge');
  const metadata = published.locator('.report-meta');
  const [badgeBox, metadataBox] = await Promise.all([
    badge.boundingBox(),
    metadata.boundingBox(),
  ]);
  expect(
    Math.abs(
      badgeBox.y + badgeBox.height / 2 - metadataBox.y - metadataBox.height / 2,
    ),
  ).toBeLessThanOrEqual(0.1);
  const [meetingTop, cardTop, dateTop] = await metadata.evaluate((element) => {
    const [meeting, cards, prepared] = element.children;
    return [meeting, cards, prepared.firstElementChild].map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().top;
    });
  });
  expect(cardTop).toBeCloseTo(meetingTop, 1);
  expect(dateTop).toBeCloseTo(meetingTop, 1);
  await expect(published.getByText(report.topics[0].observation)).toBeVisible();
  await expect(main.getByRole('button', { name: 'Скачать отчёт' })).toHaveCount(
    0,
  );
  await expect(
    main.getByRole('button', { name: 'Отменить анализ' }),
  ).toHaveCount(0);
  await expect(main.locator('.analytics-pending')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(badge).toBeVisible();
  await expect(metadata.getByRole('button')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(fixture.calls.every(([, method]) => method === 'GET')).toBe(true);
});

for (const [width, initialLifetime] of [
  [320, -1000],
  [390, 60_000],
]) {
  test(`series consent renews an expired preview without starting a run at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    if (initialLifetime > 0) await page.clock.install();
    let previews = 0;
    const fixture = await mount(page, {
      locale: 'ru',
      previewReply: (view) => ({
        ...view,
        previewToken: 'proof-' + ++previews,
        expiresAt: new Date(
          Date.now() + (previews === 1 ? initialLifetime : 3_600_000),
        ).toISOString(),
      }),
    });
    const main = await open(page);
    const trigger = seriesMenu(main, 'ru');
    await (
      await openSeriesAction(page, main, 'Пересчитать отчёт', 'ru')
    ).click();
    const dialog = page.getByRole('dialog', { name: 'Анализировать серию?' });
    const footer = dialog.locator('.modal-actions');
    const confirm = footer.getByRole('button', {
      name: 'Передать данные и создать',
    });
    const retry = footer.getByRole('button', { name: 'Повторить' });
    if (initialLifetime > 0) {
      await expect(confirm).toBeEnabled();
      await page.clock.fastForward(initialLifetime + 1000);
    }
    await expect(retry).toBeEnabled();
    await expect(confirm).toHaveCount(0);
    await expect(footer.getByRole('button')).toHaveCount(2);
    await expect(retry).toHaveClass(/button primary/);
    await expect(dialog.getByRole('status')).toContainText(
      'Срок подтверждения истёк. Нажмите «Повторить», затем подтвердите передачу данных.',
    );
    await dialog.evaluate(
      (el, { width }) => {
        document.documentElement.dataset.visualStyle =
          width === 320 ? 'folio' : 'classic';
        document.documentElement.dataset.theme =
          width === 320 ? 'dark' : 'light';
        el.querySelector('.modal-actions').scrollIntoView({ block: 'end' });
      },
      { width },
    );
    await dialog.screenshot({
      path: info.outputPath(`expired-series-${width}.png`),
    });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(confirm).toBeEnabled();
    await expect(confirm).toBeFocused();
    expect(previews).toBe(2);
    expect(fixture.calls.filter(([path]) => path.endsWith('/runs'))).toEqual(
      [],
    );
    if (width === 320) {
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(fixture.calls.filter(([path]) => path.endsWith('/runs'))).toEqual(
        [],
      );
    } else {
      await confirm.click();
      await expect(dialog).toHaveCount(0);
      expect(
        fixture.calls
          .filter(([path]) => path.endsWith('/runs'))
          .map((call) => call[2].previewToken),
      ).toEqual(['proof-2']);
    }
  });
}
test('a connection with zero remaining runs keeps generation disabled and can be changed', async ({
  page,
}) => {
  const fixture = await mount(page, {
    previewReply: (view) => ({
      ...view,
      stages: {
        ...view.stages,
        embedding: { ...view.stages.embedding, remaining: 0 },
      },
    }),
  });
  const main = await open(page);
  await main.getByRole('button', { name: 'Recalculate report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
  const send = dialog.getByRole('button', { name: 'Send data and create' });
  await expect(
    dialog.getByText('The connection limit has been reached.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(
    0,
  );
  await dialog
    .getByRole('button', { name: /^Profile · Card embeddings:/ })
    .click();
  await dialog.getByRole('menuitemradio', { name: /Personal model/ }).click();
  await expect(send).toBeEnabled();
  expect(fixture.calls.filter(([path]) => path.endsWith('/runs'))).toEqual([]);
});

test('a late preview for a previous profile cannot replace the selected profile proof', async ({
  page,
}) => {
  const f = await mount(page, { initialReportState: 'none' });
  const main = await open(page);
  const release = f.holdPreview();
  try {
    await main
      .getByRole('button', { name: 'Start analysis', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
    const previews = () => f.calls.filter(([p]) => p.endsWith('/preview'));
    await expect.poll(() => previews().length).toBe(1);
    await dialog
      .getByRole('button', { name: /^Profile · Card embeddings:/ })
      .click();
    await dialog
      .getByRole('menuitemradio', { name: /Shared test model/ })
      .click();
    const submit = dialog.getByRole('button', { name: 'Send data and create' });
    await expect(submit).toBeEnabled();
    await expect.poll(() => previews().length).toBe(2);
    release();
    await submit.click();
    await expect(dialog).toHaveCount(0);
    expect(f.calls.find(([p]) => p.endsWith('/runs'))[2].previewToken).toBe(
      'preview-shared',
    );
  } finally {
    release();
  }
});

test('owner can narrow the meeting horizon even when the whole series fits', async ({
  page,
}) => {
  const f = await mount(page, {
    count: 3,
    meetings: [
      ...scopeMeetings,
      {
        id: otherSeries.boardId,
        name: 'Latest retro',
        cardCount: 1,
        order: 3,
        createdAt: '2026-12-10T10:00:00Z',
      },
    ],
  });
  const main = await open(page);
  await main.getByRole('button', { name: 'Recalculate report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
  const selector = dialog.getByRole('button', {
    name: /^Meetings for analysis:/,
  });
  await expect(selector).toHaveAccessibleName(/Selected: 3 meetings, 3 cards/);
  await selector.click();
  await page.getByRole('menuitemcheckbox', { name: /Recent retro/ }).click();
  await page.keyboard.press('Escape');
  await expect(selector).toHaveAccessibleName(/Selected: 2 meetings, 2 cards/);
  await expect
    .poll(
      () =>
        f.calls.filter(([path]) => path.endsWith('/preview')).at(-1)?.[2]
          .meetingIds,
    )
    .toEqual([earlierMeeting, otherSeries.boardId]);
});

test('a series over the limit uses an exact selection and shows an error on failed preparation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const meetings = [
    { ...scopeMeetings[0], cardCount: 1299 },
    { ...scopeMeetings[1], cardCount: 1, order: 4 },
    {
      id: otherSeries.boardId,
      name: 'Latest retro',
      cardCount: 701,
      order: 9,
      createdAt: '2026-12-10T10:00:00Z',
    },
  ];
  const f = await mount(page, {
    initialReportState: 'none',
    count: 3,
    meetings,
  });
  const main = await open(page);
  await main
    .getByRole('button', { name: 'Start analysis', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
  const scope = dialog.getByRole('button', { name: /^Meetings for analysis:/ });
  const submit = dialog.getByRole('button', { name: 'Send data and create' });
  await expect(
    dialog
      .getByRole('table')
      .getByRole('rowheader', { name: 'Profile', exact: true }),
  ).toBeVisible();
  await expect(scope).toHaveAccessibleName(/Selected: 0 meetings, 0 cards/);
  await expect(submit).toBeDisabled();
  await scope.click();
  await expect(page.getByRole('menuitemcheckbox')).toHaveText([
    /^Latest retro/,
    /^Recent retro/,
    /^Earlier retro/,
  ]);
  const check = (name) => page.getByRole('menuitemcheckbox', { name });
  await check(/Earlier retro/).click();
  await check(/Recent retro/).click();
  await check(/Latest retro/).click();
  await expect(scope).toHaveAccessibleName(
    /Selected: 3 meetings, 2[\s,]?001 cards/,
  );
  await page.keyboard.press('Escape');
  await expect(submit).toBeDisabled();
  await submit.hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    /no more than 2[\s,]?000 cards/,
  );
  expect(f.calls.every(([p]) => !p.endsWith('/runs'))).toBe(true);
  await scope.click();
  await check(/Recent retro/).click();
  await page.keyboard.press('Escape');
  await expect(scope).toHaveAccessibleName(
    /Selected: 2 meetings, 2[\s,]?000 cards/,
  );
  await expect(dialog.locator('.ai-board-name')).toHaveCount(0);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  const status = main.locator('.analytics-panel').getByRole('status');
  const central = main.locator('.analytics-pending');
  await expect(status.filter({ hasText: /^Preparing report$/ })).toHaveCount(1);
  await expect(central.getByRole('status')).toHaveText('Preparing report');
  await expect(
    central.getByRole('button', { name: 'Cancel analysis' }),
  ).toHaveCount(0);
  const cancel = await openSeriesAction(page, main, 'Cancel analysis');
  await expect(cancel).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(
    main.getByText('The report has not been published yet.', { exact: true }),
  ).toHaveCount(0);
  await expect(main.locator('.analytics-report')).toHaveCount(0);
  expect(
    f.calls.filter(([p]) => p.endsWith('/preview')).at(-1)[2].meetingIds,
  ).toEqual([earlierMeeting, otherSeries.boardId]);
  f.failGeneration();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const failure = status.filter({ hasText: /^Analysis failed\.$/ });
  await expect(failure).toBeVisible();
  await expect(
    main.getByText('Series analytics is not ready yet'),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Start analysis' }),
  ).toBeEnabled();
  await page.reload();
  await expect(seriesPicker(main)).toHaveAccessibleName(
    'Choose a series: Synthetic research · 3 meetings',
  );
  await expect(failure).toBeVisible();
});

test('series rename preserves the selected series and published report', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const f = await mount(page, { initialReportState: 'current' });
  const main = await open(page);
  const topic = main.getByRole('heading', { name: 'Handoffs', exact: true });
  await expect(topic).toBeVisible();
  await main
    .getByRole('button', { name: 'Rename series', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Rename series' });
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toHaveValue(series.name);
  const newName = 'Platform retrospectives';
  await name.fill(newName);
  const patch = page.waitForRequest(
    (request) =>
      request.method() === 'PATCH' &&
      request.url().endsWith(`/api/boards/series/${series.id}/name`),
  );
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await patch).postDataJSON()).toEqual({ name: newName });
  await expect(dialog).toHaveCount(0);
  await expect(seriesPicker(main)).toHaveAccessibleName(
    `Choose a series: ${newName} · 3 meetings`,
  );
  await expect(page).toHaveURL(new RegExp(`/my-series/${series.id}$`));
  await expect(topic).toBeVisible();
  expect(f.calls.every(([, method]) => method === 'GET')).toBe(true);
  await page.reload();
  await expect(seriesPicker(main)).toHaveAccessibleName(new RegExp(newName));
});

for (const enabled of [true, false]) {
  test(`owner can open series rename without a report (analytics ${enabled ? 'enabled' : 'disabled'})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mount(page, { enabled, initialReportState: 'none', theme: 'dark' });
    await page.goto(`/my-series/${series.id}`);
    const main = page.getByRole('main');
    const rename = await openSeriesAction(page, main, 'Rename series');
    await rename.click();
    const dialog = page.getByRole('dialog', { name: 'Rename series' });
    await expect(
      dialog.getByRole('textbox', { name: 'Name', exact: true }),
    ).toHaveValue(series.name);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(seriesMenu(main)).toBeFocused();
  });
}

test('qualifying member reads the same report on mobile; revalidation hides an unavailable report', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await mount(page, {
    role: 'participant',
    locale: 'ru',
    reportMetadata: { meetingCount: 3, cardCount: 61 },
  });
  const d = await open(page);
  await expect(
    d.getByRole('button', { name: 'Переименовать серию', exact: true }),
  ).toHaveCount(0);
  await expect(seriesMenu(d, 'ru')).toHaveCount(0);
  const legacy = topicChoice(d, report.topics[0].title);
  await expect(legacy.locator('.status-badge')).toHaveText(['2 встречи']);
  await expect(legacy.getByText(/^(Открыта|Решено)$/)).toHaveCount(0);
  await legacy.click();
  await expect(topicInspector(d).getByText(/^(Открыта|Решено)$/)).toHaveCount(
    0,
  );
  await expect(d.getByText(report.topics[0].observation)).toBeVisible();
  await expect(d.locator('.report-meta')).toHaveText(
    /^3\sвстречи\s·\s.+\s·\s61\sкарточка\s·\sПодготовлен\s.+$/,
  );
  await expect(
    d.getByRole('button', { name: 'Как читать отчёт по двум встречам' }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await expect(
    d.getByRole('button', { name: /Запустить анализ|Пересчитать/ }),
  ).toHaveCount(0);
  await expect(d.getByRole('button', { name: 'Удалить отчёт' })).toHaveCount(0);
  await cardsTab(d).click();
  await expect(
    d.getByText('Текст доступной карточки из старого отчёта'),
  ).toBeVisible();
  await expect(topicInspector(d).getByRole('link')).toHaveCount(0);
  f.hide();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    d.getByRole('status').filter({ hasText: /была удалена/ }),
  ).toBeVisible();
  await expect(
    d
      .locator('.empty-benefits')
      .getByRole('heading', { name: 'Карточки в составе темы' }),
  ).toBeVisible();
  await expect(
    d.getByRole('button', { name: 'Запустить анализ', exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await expect(d.getByText(report.topics[0].observation)).toHaveCount(0);
  await expect(d.getByRole('button', { name: 'Скачать отчёт' })).toHaveCount(0);
});

test('a report with a missing meeting reuses the empty state and allows a new analysis', async ({
  page,
}) => {
  await mount(page, { initialReportState: 'unavailable' });
  const main = await open(page);
  const warning = main
    .getByRole('status')
    .filter({ hasText: /one of the meetings.*was deleted/ });
  await expect(warning).toBeVisible();
  await expect(
    main.getByRole('heading', { name: 'Series analytics is not ready yet' }),
  ).toBeVisible();
  await expect(main.locator('.empty-benefits')).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Download report' }),
  ).toHaveCount(0);
  await main
    .getByRole('button', { name: 'Start analysis', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Analyze series?' });
  await dialog.getByRole('button', { name: 'Send data and create' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    main.getByRole('status').filter({ hasText: 'Preparing report' }),
  ).toHaveCount(1);
  await expect(warning).toHaveCount(0);
  await expect(main.locator('.analytics-report')).toHaveCount(0);
  await main
    .locator('.series-toolbar')
    .getByRole('button', { name: 'Cancel analysis' })
    .click();
  await expect(warning).toBeVisible();
});

test('report metadata keeps the same count format without a date range', async ({
  page,
}) => {
  await mount(page, {
    reportMetadata: {
      firstMeeting: null,
      lastMeeting: null,
      cardCount: 1,
      createdAt: null,
    },
  });
  const main = await open(page);
  const metadata = main.locator('.report-meta');
  await expect(metadata).toHaveText('2 meetings · 1 card');
  const hint = metadata.getByRole('button', {
    name: 'How to read a two-meeting report',
  });
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeHidden();
  await hint.focus();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(
    'Two meetings can show that a topic recurred. It may take more meetings to tell how it is changing.',
  );
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(hint).toBeFocused();
});

test.describe('report interpretation on touch', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 844 } });

  test('the two-meeting hint stays next to the report date and opens on tap', async ({
    page,
  }) => {
    await mount(page, { locale: 'ru' });
    const main = await open(page);
    const prepared = main.locator('.report-meta .report-prepared');
    await expect(prepared).toContainText('Подготовлен');
    const hint = prepared.getByRole('button', {
      name: 'Как читать отчёт по двум встречам',
    });
    const box = await hint.boundingBox();
    expect(box.width).toBeCloseTo(44, 1);
    expect(box.height).toBeCloseTo(44, 1);
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeHidden();
    await hint.tap();
    await expect(tooltip).toHaveText(
      'Две встречи могут показать, что тема повторилась. Чтобы понять, как она меняется, может понадобиться больше встреч.',
    );
    await expect(tooltip).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    await hint.tap();
    await expect(tooltip).toBeHidden();
  });
});

test('switching and leaving discard an in-flight report read for the former series', async ({
  page,
}) => {
  const f = await mount(page);
  const main = await open(page);
  await expect(main.getByText(report.topics[0].observation)).toBeVisible();
  const stale = 'Late data for the first series';
  f.replaceReport(stale);
  const previous = f.holdStatus();
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await previous.started;
    await selectSeries(page, otherSeries.name);
    await expect(
      main.getByText('Series analytics is not ready yet'),
    ).toBeVisible();
  } finally {
    previous.release();
  }
  await previous.completed;
  await expect(page).toHaveURL(
    new RegExp('/my-series/' + otherSeries.id + '$'),
  );
  await expect(main.getByText(stale)).toHaveCount(0);
  await expect(main.locator('.series-details')).toHaveCount(1);

  f.replaceReport('Latest findings');
  await selectSeries(page, series.name);
  await expect(
    main.getByText('Latest findings', { exact: true }),
  ).toBeVisible();
  f.replaceReport(stale);
  const leaving = f.holdStatus();
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await leaving.started;
    await page.getByRole('link', { name: 'My boards', exact: true }).click();
  } finally {
    leaving.release();
  }
  await leaving.completed;
  await expect(page).toHaveURL(/\/myboards$/);
  await expect(main.locator('.series-details')).toHaveCount(0);
  await expect(main.getByText(stale)).toHaveCount(0);
});

for (const width of [1440, 390])
  test(`owner can cancel deletion or confirm it and open the same series again at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await mount(page, { locale: 'ru' });
    const main = await open(page);
    await expect(
      main.getByRole('heading', { name: 'Мои серии' }),
    ).toBeVisible();
    await expect(main.locator('.eyebrow')).toHaveText('ИСТОРИЯ КОМАНДЫ');
    await expect(main.locator('.workspace-title-row > .count')).toHaveText('2');
    await expect(main.getByText('Есть отчёт', { exact: true })).toHaveCount(0);
    const remove = main.getByRole('button', { name: 'Удалить отчёт' });
    const openDelete = async () => {
      const action =
        width < 860
          ? await openSeriesAction(page, main, 'Удалить отчёт', 'ru')
          : remove;
      await action.click();
    };
    await openDelete();
    const confirm = page.getByRole('dialog', { name: 'Удалить отчёт?' });
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(width < 860 ? seriesMenu(main, 'ru') : remove).toBeFocused();
    expect(f.calls.filter(([, method]) => method === 'DELETE')).toHaveLength(0);
    await openDelete();
    await confirm.getByRole('button', { name: 'Удалить отчёт' }).click();
    await expect(
      main.getByText('Аналитика серии пока не подготовлена', { exact: true }),
    ).toBeVisible();
    await expect(main.getByText(/Отчёт недоступен/)).toHaveCount(0);
    await expect(main.getByText('Нет отчёта', { exact: true })).toHaveCount(0);
    expect(f.calls.filter(([, method]) => method === 'DELETE')).toEqual([
      [
        '/api/boards/' + aiBoard + '/series/analytics/report/' + generationId,
        'DELETE',
        null,
      ],
    ]);
    await expect(remove).toHaveCount(0);
    if (width < 860) {
      const rename = await openSeriesAction(
        page,
        main,
        'Переименовать серию',
        'ru',
      );
      await expect(rename).toBeVisible();
      await expect(
        page.getByRole('menuitem', { name: 'Удалить отчёт', exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('menuitem', {
          name: 'Запустить анализ',
          exact: true,
        }),
      ).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(
        main.getByRole('button', { name: 'Запустить анализ', exact: true }),
      ).toBeVisible();
    }
    await expect(
      main.getByRole('button', { name: 'Скачать отчёт' }),
    ).toHaveCount(0);
    await page.reload();
    await expect(
      main.getByText('Аналитика серии пока не подготовлена'),
    ).toBeVisible();
  });

test('a series without prior analysis shows a clear empty state', async ({
  page,
}) => {
  await mount(page, { locale: 'ru', initialReportState: 'none' });
  const main = await open(page);
  const empty = main.locator('.analytics-empty');
  await expect(
    empty.getByRole('heading', {
      name: 'Аналитика серии пока не подготовлена',
      exact: true,
    }),
  ).toBeVisible();
  await expect(main.getByRole('button', { name: 'Удалить отчёт' })).toHaveCount(
    0,
  );
  const run = { name: 'Запустить анализ', exact: true };
  await expect(main.getByRole('button', run)).toHaveCount(1);
  await expect(empty.getByRole('button', run)).toBeEnabled();
  await expect(seriesToolbar(main).getByRole('button', run)).toHaveCount(0);
  await expect(
    empty.locator('.empty-intro svg.empty-illustration[aria-hidden=true]'),
  ).toBeVisible();
  const benefits = empty.locator('.empty-benefits');
  await expect(benefits.getByRole('listitem')).toHaveCount(3);
  await expect(benefits.getByRole('heading')).toHaveText([
    'Повторяющиеся темы',
    'Динамика по встречам',
    'Карточки в составе темы',
  ]);
  await expect(benefits.getByRole('link')).toHaveCount(0);
  await expect(benefits.getByRole('button')).toHaveCount(0);
  const scope = empty.locator('.empty-intro .empty-eligible');
  await expect(scope.getByText('3 встречи', { exact: true })).toBeVisible();
  await expect(scope.getByText('62 карточки', { exact: true })).toBeVisible();
  await expect(
    scope.getByRole('button', { name: 'Условия анализа серии' }),
  ).toBeVisible();
  const blockBox = await empty.boundingBox();
  const runBox = await empty.getByRole('button', run).boundingBox();
  const benefitsBox = await benefits.boundingBox();
  expect(
    Math.abs(runBox.x + runBox.width / 2 - blockBox.x - blockBox.width / 2),
  ).toBeLessThanOrEqual(2);
  expect(benefitsBox.y).toBeGreaterThan(runBox.y + runBox.height);
  await expect(
    main.getByRole('button', { name: 'Как это работает' }),
  ).toHaveCount(0);
  await expect(main.getByRole('link', { name: /карточка/i })).toHaveCount(0);
});

test('empty analytics uses completed meetings for the disabled action and the keyboard hint', async ({
  page,
}) => {
  const f = await mount(page, { count: 1, initialReportState: 'none' });
  const main = await open(page);
  const totals = main.locator('.empty-eligible');
  await expect(totals.getByText('3 meetings', { exact: true })).toBeVisible();
  await expect(totals.getByText('62 cards', { exact: true })).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Start analysis', exact: true }),
  ).toBeDisabled();
  const hint = main.locator('.empty-eligible').getByRole('button', {
    name: 'Series analysis requirements',
  });
  const tooltip = page.getByRole('tooltip');
  await hint.hover();
  await expect(tooltip).toBeVisible();
  await hint.focus();
  await expect(tooltip).toHaveText(
    'Analysis requires at least two completed meetings. More meetings can make the analysis more accurate.',
  );
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(hint).toBeFocused();
  expect(f.calls.every(([, method]) => method === 'GET')).toBe(true);
});

test('a participant sees the same empty state and learns who can run analysis', async ({
  page,
}) => {
  const f = await mount(page, {
    role: 'participant',
    locale: 'ru',
    initialReportState: 'none',
  });
  const main = await open(page);
  await expect(
    main.getByText('Аналитика серии пока не подготовлена'),
  ).toBeVisible();
  await expect(main.locator('.empty-benefits')).toBeVisible();
  await expect(main.locator('.empty-eligible strong')).toHaveCount(0);
  const run = main.getByRole('button', { name: 'Запустить анализ' });
  await expect(run).toBeVisible();
  await expect(run).toBeDisabled();
  await expect(run.locator('button')).toBeDisabled();
  const tooltip = page.getByRole('tooltip');
  await run.hover();
  await expect(tooltip).toHaveText('Анализ может запустить владелец серии');
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await run.focus();
  await expect(tooltip).toBeVisible();
  await expect(run).toHaveAccessibleDescription(
    'Анализ может запустить владелец серии',
  );
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(main.locator('.empty-benefits')).toBeVisible();
  await expect(run).toBeFocused();
  const unpublished = main.getByText('Отчёт ещё не опубликован.', {
    exact: true,
  });
  await expect(unpublished).toBeVisible();
  f.queueJob();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const pending = main.locator('.analytics-pending');
  await expect(pending.getByRole('status')).toHaveText('Отчёт готовится');
  await expect(unpublished).toHaveCount(0);
  await expect(
    pending.getByRole('button', { name: 'Отменить анализ' }),
  ).toHaveCount(0);
  expect(f.calls.every(([, method]) => method === 'GET')).toBe(true);
});

test.describe('empty analytics touch help', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the info icon opens and dismisses the tooltip on tap', async ({
    page,
  }) => {
    await mount(page, { locale: 'ru', initialReportState: 'none', count: 1 });
    const main = await open(page);
    const hint = main
      .locator('.empty-eligible')
      .getByRole('button', { name: 'Условия анализа серии' });
    await hint.tap();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toHaveText(
      'Для анализа нужны хотя бы две завершённые встречи. Чем больше встреч, тем точнее может быть анализ.',
    );
    await hint.tap();
    await expect(tooltip).toBeHidden();
  });

  test('a tap on the locked action shows the ownership hint', async ({
    page,
  }) => {
    await mount(page, { role: 'participant', initialReportState: 'none' });
    const main = await open(page);
    const run = main.getByRole('button', { name: 'Start analysis' });
    await run.tap({ force: true });
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toHaveText('The series owner can start the analysis');
    await main
      .getByRole('heading', { name: 'Series analytics is not ready yet' })
      .tap();
    await expect(tooltip).toBeHidden();
  });
});

test('an older response keeps the completed meeting count without inventing a card count', async ({
  page,
}) => {
  await mount(page, {
    count: 1,
    initialReportState: 'none',
    seriesTotals: null,
  });
  const main = await open(page);
  const scope = main.locator('.empty-intro .empty-eligible');
  await expect(scope).toHaveText('1 meeting');
  await expect(scope.getByRole('button')).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Start analysis', exact: true }),
  ).toBeDisabled();
});

test('the series status refreshes after a confirmed deletion finishes during a switch', async ({
  page,
}) => {
  const f = await mount(page);
  const main = await open(page);
  const release = f.holdDeletion();
  try {
    await main.getByRole('button', { name: 'Delete report' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete report?' });
    await confirm.getByRole('button', { name: 'Delete report' }).click();
    await expect
      .poll(() => f.calls.filter(([, method]) => method === 'DELETE').length)
      .toBe(1);
    await selectSeries(page, otherSeries.name);
    await expect(seriesPicker(main)).toHaveAccessibleName(
      'Choose a series: Another team · 1 meeting',
    );
  } finally {
    release();
  }
  await expect.poll(f.deleted).toBe(true);
  await selectSeries(page, series.name);
  await expect(
    main
      .locator('.analytics-panel')
      .getByText('Series analytics is not ready yet', { exact: true }),
  ).toBeVisible();
});

test('confirmation of an obsolete generation never deletes the newer report', async ({
  page,
}) => {
  const f = await mount(page);
  const main = await open(page);
  await main.getByRole('button', { name: 'Delete report' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete report?' });
  await expect(confirm).toBeVisible();
  f.replaceReport('New generation published in another tab');
  await confirm.getByRole('button', { name: 'Delete report' }).click();
  await expect(
    main.getByText('New generation published in another tab'),
  ).toBeVisible();
  expect(f.calls.filter(([, method]) => method === 'DELETE')).toEqual([
    [
      '/api/boards/' + aiBoard + '/series/analytics/report/' + generationId,
      'DELETE',
      null,
    ],
  ]);
});
test('participant reads and collapses the full card text in analytics without joining a board', async ({
  page,
}) => {
  const fixture = await mountTopicModeration(page, {
    role: 'participant',
    long: true,
  });
  const main = await open(page);
  await topicChoice(main, fixture.title).click();
  await cardsTab(main).click();
  const cards = topicInspector(main).getByRole('tabpanel');
  const expand = cards.getByRole('button', { name: 'Читать полностью' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  const documentUrl = page.url();
  await expand.click();
  const collapse = cards.getByRole('button', { name: 'Свернуть' });
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(cards.getByText(longCard, { exact: true })).toBeVisible();
  await collapse.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(documentUrl);
  await expect(cards.getByRole('link')).toHaveCount(0);
  await expect(cards.getByText('Первая карточка')).toHaveCount(0);
  expect(
    fixture.boardCommands.filter(({ event }) => event === 'board:join'),
  ).toEqual([]);
  expect(fixture.calls).toEqual([]);
});
test('a report without recurring topics is shown as a completed result', async ({
  page,
}) => {
  await mount(page, { topics: [], locale: 'ru' });
  const dialog = await open(page);
  await expect(
    dialog.getByText('Повторяющихся тем не обнаружено.', { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Скачать отчёт' }),
  ).toHaveCount(0);
});
test('a direct board deep link reveals a child, then a missing card discloses no content', async ({
  page,
}) => {
  await mount(page);
  await page.goto('/board/' + aiBoard + '?card=' + childCard);
  await expect(
    page.locator('[data-card-id="' + childCard + '"]'),
  ).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/board/' + aiBoard + '?card=' + jobId);
  await expect(
    page.getByText('Card unavailable.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.is-search-target')).toHaveCount(0);
});
test('capability gates the history entry and threshold is derived from server eligibility', async ({
  page,
}) => {
  const off = await mount(page, { enabled: false });
  await page.goto('/myboards');
  await page.locator('.board-tile .series-link').click();
  await expect(
    page.getByRole('link', { name: 'Open board: Synthetic meeting' }),
  ).toBeVisible();
  await expect(
    page.getByRole('dialog').getByRole('link', { name: 'Analytics' }),
  ).toHaveCount(0);
  expect(off.calls).toHaveLength(0);
  const seriesNav = page.getByRole('link', { name: 'My series', exact: true });
  await expect(seriesNav).toBeVisible();
  await page.keyboard.press('Escape');
  await seriesNav.click();
  await expect(page.getByRole('heading', { name: 'My series' })).toBeVisible();
  const main = page.getByRole('main');
  await expect(seriesPicker(main)).toHaveAccessibleName(
    'Choose a series: Synthetic research · 3 meetings',
  );
  await expect(main.locator('.analytics-panel')).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: 'Open meeting' }),
  ).toHaveAttribute('href', '/board/' + aiBoard);
  expect(off.calls).toHaveLength(0);
});

test('header chooses the newest accessible series, honors the address and keeps keyboard selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const f = await mount(page, { otherFirst: true });
  await page.goto('/myboards');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'My series', exact: true })
    .click();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'My series' })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(1440);
  const picker = seriesPicker(main);
  await expect(page).toHaveURL(
    new RegExp('/my-series/' + otherSeries.id + '$'),
  );
  const otherLabel = 'Another team · 1 meeting';
  const firstLabel = 'Synthetic research · 3 meetings';
  await expect(picker).toHaveAccessibleName('Choose a series: ' + otherLabel);
  const labelBox = await main.locator('.series-picker-label').boundingBox();
  const triggerBox = await picker.boundingBox();
  expect(labelBox.x + labelBox.width).toBeLessThan(triggerBox.x);
  expect(
    Math.abs(
      labelBox.y + labelBox.height / 2 - triggerBox.y - triggerBox.height / 2,
    ),
  ).toBeLessThanOrEqual(2);
  await expect(
    main.getByText('Series analytics is not ready yet'),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Start analysis' }),
  ).toBeDisabled();
  expect(f.calls.length).toBeGreaterThan(0);
  expect(f.calls.every(([path]) => path.includes(otherSeries.boardId))).toBe(
    true,
  );
  await expect(main.locator('.series-details')).toHaveCount(1);

  f.reverseSeriesOrder();
  const refreshed = page.waitForResponse('**/api/boards/series/mine');
  await main.getByRole('button', { name: 'Refresh series' }).click();
  await refreshed;
  await expect(picker).toHaveAccessibleName('Choose a series: ' + otherLabel);
  await picker.focus();
  await page.keyboard.press('ArrowDown');
  const selected = page.getByRole('menuitemradio', {
    name: otherLabel,
    exact: true,
  });
  const alternative = page.getByRole('menuitemradio', {
    name: firstLabel,
    exact: true,
  });
  await expect(selected).toHaveAttribute('aria-checked', 'true');
  await expect(selected).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(selected).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(selected).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(alternative).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp('/my-series/' + series.id + '$'));
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAccessibleName('Choose a series: ' + firstLabel);
  await expect(main.getByText(report.topics[0].observation)).toBeVisible();
  await expect(main.getByText('Report available', { exact: true })).toHaveCount(
    0,
  );
  await expect(main.locator('.series-details')).toHaveCount(1);

  await page.goBack();
  await expect(picker).toHaveAccessibleName('Choose a series: ' + otherLabel);
  await page.goBack();
  await expect(page).toHaveURL(/\/myboards$/);
  const calls = f.calls.length;
  await page.goto('/my-series/' + replacementId);
  await expect(main.getByText('This series is unavailable.')).toBeVisible();
  await expect(picker).toHaveAccessibleName('Choose a series');
  await expect(main.locator('.series-details')).toHaveCount(0);
  expect(f.calls).toHaveLength(calls);
});

for (const [width, visualStyle] of [
  [320, 'folio'],
  [390, 'classic'],
]) {
  test(`long series selections and status fit at ${width}px in ${visualStyle}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(page, {
      locale: 'ru',
      visualStyle,
      seriesName: longSeriesName,
    });
    await page.goto('/my-series');
    const main = page.getByRole('main');
    const picker = seriesPicker(main, 'ru');
    await expect(page.locator('html')).toHaveAttribute(
      'data-visual-style',
      visualStyle,
    );
    const optionName = longSeriesName + ' · 3 встречи';
    await expect(picker).toHaveAccessibleName('Выберите серию: ' + optionName);
    await expect(picker.locator('.series-count')).toBeHidden();
    await expect(seriesMenu(main, 'ru')).toBeVisible();
    await expect(main.getByText('Есть отчёт', { exact: true })).toHaveCount(0);
    await picker.click();
    const menu = page.getByRole('menu');
    const current = menu.getByRole('menuitemradio', {
      name: optionName,
      exact: true,
    });
    await expect(current).toHaveAttribute('aria-checked', 'true');
    await expect(current).toBeFocused();
    await expect(current.locator('.series-count')).toHaveText('· 3 встречи');
    for (const choice of [picker, current]) {
      const { nameFits, countFits } = await choice.evaluate((element) => {
        const label = element.querySelector('.series-name');
        const count = element.querySelector('.series-count');
        return {
          nameFits:
            label.scrollWidth > label.clientWidth &&
            getComputedStyle(label).textOverflow === 'ellipsis',
          countFits: count.scrollWidth <= count.clientWidth,
        };
      });
      expect(nameFits).toBe(true);
      expect(countFits).toBe(true);
    }
    const { x, width: menuWidth } = await menu.boundingBox();
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + menuWidth).toBeLessThanOrEqual(width + 1);
    await page.keyboard.press('Escape');
    await expect(picker).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await expect(main.locator('.series-details')).toHaveCount(1);
  });
}

test('a direct series URL still checks membership and hides the header entry after revocation', async ({
  page,
}) => {
  const f = await mount(page);
  await open(page);
  const main = page.getByRole('main');
  const nav = page.getByRole('link', { name: 'My series', exact: true });
  await expect(nav).toBeVisible();
  await expect(main.getByText(report.topics[0].observation)).toBeVisible();
  f.removeMembership();
  const refreshed = page.waitForResponse('**/api/boards/series/mine');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await expect(main.getByText(report.topics[0].observation)).toHaveCount(0);
  await expect(nav).toHaveCount(0);
  await page.reload();
  await expect(main.getByText(report.topics[0].observation)).toHaveCount(0);
  await expect(nav).toHaveCount(0);
  await expect(main.locator('.series-details')).toHaveCount(0);
  const requests = f.calls.length;
  await page.goto('/my-series/' + otherSeries.id);
  await expect(main.getByText('This series is unavailable.')).toBeVisible();
  expect(f.calls).toHaveLength(requests);
});

test('a public meeting visitor can open history without a series analytics link', async ({
  page,
}) => {
  const f = await mount(page, { role: 'participant', membership: false });
  await page.goto('/myboards');
  await page.locator('.board-tile .series-link').click();
  const history = page.getByRole('dialog');
  await expect(
    history.getByRole('link', { name: 'Open board: Synthetic meeting' }),
  ).toBeVisible();
  await expect(history.getByRole('link', { name: 'Analytics' })).toHaveCount(0);
  expect(f.calls).toHaveLength(0);
});

test('starting the first meeting reveals the series to a newly qualified participant', async ({
  page,
}) => {
  const f = await mount(page, {
    role: 'participant',
    phase: 'created',
    membership: false,
  });
  await page.goto('/board/' + aiBoard);
  const historyButton = page
    .getByRole('button', { name: /Series meetings: Synthetic research/ })
    .first();
  await expect(historyButton).toBeVisible();
  const nav = page.getByRole('link', { name: 'My series', exact: true });
  await expect(nav).toHaveCount(0);
  await historyButton.click();
  const history = page.getByRole('dialog');
  const current = history.locator('li[aria-current="true"]');
  await expect(current).toContainText('Synthetic meeting');
  await expect(current).toContainText('Current meeting');
  await expect(current.getByRole('link')).toHaveCount(0);
  f.startMeeting();
  await expect(nav).toBeVisible();
  await expect(history.getByRole('link', { name: 'Analytics' })).toBeVisible();
});
test('only one eligible completed meeting blocks a new run', async ({
  page,
}) => {
  await mount(page, { count: 1 });
  const d = await open(page);
  await expect(
    d.getByText('Analysis requires at least two completed meetings.'),
  ).toBeVisible();
  await expect(
    d.getByRole('button', { name: 'Recalculate report' }),
  ).toBeDisabled();
});

test('access requests distinguish each analytics stage even when a summary request to that owner is pending', async ({
  page,
}) => {
  const peer = {
    id: '11112222-1111-4111-8111-111111111111',
    name: 'Synthetic peer',
  };
  await mount(page);
  const outgoing = [{ id: jobId, status: 'pending', profileOwner: peer }];
  await page.route('**/api/preferences/ai-profile-sharing', (r) =>
    r.fulfill({ json: { outgoing, incoming: [], pendingIncomingCount: 0 } }),
  );
  const sent = [];
  await page.route('**/series/analytics/sharing-recipients?*', (r) => {
    expect(['analytics_embedding', 'analytics_generative']).toContain(
      new URL(r.request().url()).searchParams.get('operation'),
    );
    return r.fulfill({ json: { recipients: [peer] } });
  });
  await page.route('**/series/analytics/sharing-requests', (r) => {
    expect(r.request().headers()['x-session-id']).toBe('ai-fixture-session');
    const body = r.request().postDataJSON();
    sent.push(body);
    outgoing.push({
      id: topicCard,
      status: 'pending',
      operation: body.operation,
      profileOwner: peer,
    });
    return r.fulfill({ json: { sharing: outgoing.at(-1) } });
  });
  await open(page);
  await page.getByRole('button', { name: 'Recalculate report' }).click();
  const table = page
    .getByRole('dialog', { name: 'Analyze series?' })
    .getByRole('table');
  const connection = table.getByRole('rowheader', {
    name: 'AI profiles',
    exact: true,
  });
  await expect(table.getByRole('rowheader').last()).toHaveText('AI profiles');
  const actions = connection.locator('..');
  await expect(actions.getByRole('cell')).toHaveCount(1);
  await expect(
    actions.getByRole('link', { name: 'Create an AI profile' }),
  ).toHaveAttribute('href', '/profile?tab=ai#new-ai-profile');
  const trigger = actions.getByRole('button', { name: 'Request a connection' });
  for (const [stage, label] of [
    ['embedding', 'Card embeddings'],
    ['generative', 'Report generation'],
  ]) {
    await trigger.click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    const modal = page.getByRole('dialog', {
      name: 'Request a connection',
      exact: true,
    });
    await expect(
      modal.getByText('Series analytics · ' + label.toLowerCase(), {
        exact: true,
      }),
    ).toBeVisible();
    await modal.getByRole('button', { name: /^Connection owner:/ }).click();
    await modal.getByRole('menuitemradio', { name: /Synthetic peer/ }).click();
    await modal
      .getByRole('button', { name: 'Send request', exact: true })
      .click();
    await expect(modal).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(sent.at(-1)).toEqual({
      operation: 'analytics_' + stage,
      profileOwnerId: peer.id,
    });
  }
});
