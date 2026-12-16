import type { Pool } from 'pg';
import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';
import type { FrozenRoute, SendPermit } from '../ai-summary/types';
import type { AnalyticsJobControl } from './job-worker';
import {
  ANALYTICS_JOB_SEND_LIMITS,
  type AnalyticsJob,
  type AnalyticsStage,
} from './jobs';
import {
  AnalyticsProviderError,
  embeddingBatchSize,
  NativeAnalyticsProvider,
} from './provider';
import { buildAnalyticsReportBatches, decodeAnalyticsReport } from './report';
import {
  AnalyticsReviewStore,
  type PreparedAnalyticsReport,
} from './review-store';
import { snapshotMembers } from './review';
import type { AnalyticsSourceSnapshot } from './source';
import { analyticsTopicScopes, planAnalyticsTopics } from './topic-matching';
import {
  analyticsTopicMembership,
  rebuildAnalyticsTopicGroups,
} from './topics';
import {
  AnalyticsVectorCacheError,
  inspectAnalyticsVectorCache,
  storeAnalyticsVectorCache,
  type AnalyticsVectorScope,
} from './vector-cache';

type AnalyticsExecutionRoute = {
  route: FrozenRoute;
  credentials: SendPermit['credentials'];
  policy: Pick<AiSummaryConfig, 'proxy' | 'egress' | 'trustProfiles'>;
};
type CacheSpace = Omit<AnalyticsVectorScope, 'dimension'>;
type ResolveRoutes = (job: AnalyticsJob) => Promise<{
  embedding: AnalyticsExecutionRoute & { cache: CacheSpace };
  generative: AnalyticsExecutionRoute;
}>;
type CardInput = { id: string; text: string };
type ExecutionTrace =
  | {
      kind: 'stage';
      stage:
        | 'embedding'
        | 'clustering'
        | 'exact_sql'
        | 'grouping'
        | 'generative';
      edge: 'start' | 'end';
      at: number;
      monotonicMs: number;
    }
  | { kind: 'cache'; reused: number; missing: number }
  | {
      kind: 'request';
      stage: AnalyticsStage;
      ordinal: number;
      inputTokens?: number;
      outputTokens?: number;
      count: number;
      requestBytes: number;
      responseBytes: number;
      durationMs: number;
    };

// Bound each request independently. Input bytes are counted as UTF-8 bytes in
// the actual JSON string, leaving room for the route fields and the array.
function embeddingBatch(
  cards: readonly CardInput[],
  start: number,
  size: number,
): CardInput[] {
  const maxBytes = 240 * 1024;
  const batch: CardInput[] = [];
  let bytes = 0;
  for (const card of cards.slice(start, start + size)) {
    const cost = Buffer.byteLength(JSON.stringify(card.text)) + 1;
    if (bytes + cost > maxBytes) break;
    batch.push(card);
    bytes += cost;
  }
  if (!batch.length)
    throw new AnalyticsProviderError('ANALYTICS_PROVIDER_INPUT');
  return batch;
}

export class AnalyticsExecution {
  private readonly reviews = new AnalyticsReviewStore();

  constructor(
    private readonly pool: Pool,
    private readonly resolveRoutes: ResolveRoutes,
    private readonly trace: (
      jobId: string,
      event: ExecutionTrace,
    ) => void = () => {},
  ) {}

  private async measure<T>(
    jobId: string,
    stage: Extract<ExecutionTrace, { kind: 'stage' }>['stage'],
    operation: () => Promise<T>,
  ): Promise<T> {
    const event = (edge: 'start' | 'end') =>
      this.trace(jobId, {
        kind: 'stage',
        stage,
        edge,
        at: Date.now(),
        monotonicMs: performance.now(),
      });
    event('start');
    try {
      return await operation();
    } finally {
      event('end');
    }
  }

  async execute(
    job: AnalyticsJob,
    snapshot: AnalyticsSourceSnapshot,
    control: AnalyticsJobControl,
  ): Promise<PreparedAnalyticsReport> {
    control.signal.throwIfAborted();
    const cards = snapshot.meetings.flatMap((meeting) => meeting.cards);
    if (cards.length === 0) return control.prepareReport({ topics: [] });
    const routes = await this.resolveRoutes(job);
    const scope = await this.measure(job.id, 'embedding', () =>
      this.embed(job.id, snapshot, cards, routes.embedding, control),
    );
    const cardIds = cards.map(({ id }) => id);
    const [known, exclusions, dismissed, recurrenceCards] = await Promise.all([
      this.reviews.findKnownMembers(this.pool, job.seriesId, cardIds),
      this.reviews.findExclusions(this.pool, job.seriesId, cardIds),
      this.reviews.findDismissed(this.pool, job.seriesId, cardIds),
      this.reviews.findRecurrenceCards(
        this.pool,
        job.seriesId,
        snapshotMembers(snapshot).values(),
      ),
    ]);
    const topicScopes = analyticsTopicScopes(
      snapshot,
      known,
      exclusions,
      dismissed,
      recurrenceCards,
    );
    const groups = await this.measure(job.id, 'clustering', () =>
      rebuildAnalyticsTopicGroups(
        this.pool,
        snapshot,
        scope,
        routes.embedding.route.model,
        topicScopes,
        control.signal,
        (stage, edge) =>
          this.trace(job.id, {
            kind: 'stage',
            stage,
            edge,
            at: Date.now(),
            monotonicMs: performance.now(),
          }),
      ),
    );
    const { topics, proposals } = planAnalyticsTopics(
      snapshot,
      groups,
      topicScopes,
      exclusions,
      recurrenceCards,
    );
    const publication = await control.prepareReport({ topics, proposals });
    control.signal.throwIfAborted();
    const { generationTopics } = publication;
    if (!generationTopics.length) return publication;
    const memberships = analyticsTopicMembership(
      snapshot,
      generationTopics.map(({ members }) =>
        members.map(({ cardId }) => cardId),
      ),
    );
    const maxBatches = ANALYTICS_JOB_SEND_LIMITS.generative;
    const preferred = buildAnalyticsReportBatches(snapshot, memberships, 8);
    const batches =
      preferred.length > maxBatches
        ? buildAnalyticsReportBatches(snapshot, memberships)
        : preferred;
    if (batches.length > maxBatches)
      throw new AnalyticsProviderError('ANALYTICS_PROVIDER_INPUT');
    const provider = new NativeAnalyticsProvider(routes.generative.policy);
    return this.measure(job.id, 'generative', async () => {
      for (const [index, batch] of batches.entries()) {
        control.signal.throwIfAborted();
        const ordinal = index;
        const start = performance.now();
        const generation = await provider.generate(
          routes.generative.route,
          routes.generative.credentials,
          batch.input,
          {
            signal: control.signal,
            beforeSend: () => control.sendIntent('generative', ordinal),
          },
        );
        this.trace(job.id, {
          kind: 'request',
          stage: 'generative',
          ordinal,
          count: batch.topics.length,
          inputTokens: generation.inputTokens,
          outputTokens: generation.outputTokens,
          requestBytes: generation.requestBytes,
          responseBytes: generation.responseBytes,
          durationMs: performance.now() - start,
        });
        for (const [position, topic] of decodeAnalyticsReport(
          generation.text,
          batch,
        ).entries()) {
          const target = generationTopics[batch.topics[position].index];
          target.title = topic.title;
          target.observation = topic.observation;
          target.observationStale = false;
        }
      }
      return publication;
    });
  }

  private async embed(
    jobId: string,
    snapshot: AnalyticsSourceSnapshot,
    cards: readonly CardInput[],
    connection: AnalyticsExecutionRoute & { cache: CacheSpace },
    control: AnalyticsJobControl,
  ): Promise<AnalyticsVectorScope> {
    const db = await this.pool.connect();
    let coverage: Awaited<ReturnType<typeof inspectAnalyticsVectorCache>>;
    try {
      coverage = await inspectAnalyticsVectorCache(
        db,
        snapshot,
        connection.cache,
      );
    } finally {
      db.release();
    }
    let dimension = coverage.dimension;
    const missing = cards.filter(
      ({ id }) => !coverage.cardIds.has(id.toLowerCase()),
    );
    this.trace(jobId, {
      kind: 'cache',
      reused: cards.length - missing.length,
      missing: missing.length,
    });
    const provider = new NativeAnalyticsProvider(connection.policy);
    for (let index = 0, ordinal = 0; index < missing.length; ordinal++) {
      control.signal.throwIfAborted();
      const batch = embeddingBatch(
        missing,
        index,
        embeddingBatchSize(dimension, connection.route.provider),
      );
      const start = performance.now();
      const result = await provider.embed(
        connection.route,
        connection.credentials,
        batch.map(({ text }) => text),
        dimension,
        {
          signal: control.signal,
          beforeSend: () => control.sendIntent('embedding', ordinal),
        },
      );
      this.trace(jobId, {
        kind: 'request',
        stage: 'embedding',
        ordinal,
        count: batch.length,
        inputTokens: result.inputTokens,
        requestBytes: result.requestBytes,
        responseBytes: result.responseBytes,
        durationMs: performance.now() - start,
      });
      dimension ??= result.vectors[0].length;
      const scope = { ...connection.cache, dimension };
      control.signal.throwIfAborted();
      await control.withCacheWrite(async (client) => {
        const written = await storeAnalyticsVectorCache(
          client,
          snapshot,
          scope,
          batch.map(({ id }, offset) => ({
            cardId: id,
            embedding: result.vectors[offset],
          })),
        );
        if (written.length !== batch.length)
          throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_MISSING');
      });
      index += batch.length;
    }
    if (dimension === undefined)
      throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_MISSING');
    return { ...connection.cache, dimension };
  }
}
