import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AiRouteSelection } from '../ai-summary/types';
import { activeBoardSql } from '../boards/trash/board-lifecycle';
import type { PublishedCardsCursor } from './published-cards';
import { ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL } from './report-availability';
import {
  AnalyticsReviewStore,
  type PreparedAnalyticsReport,
} from './review-store';
import type { ModerationAction } from './review';
import {
  ANALYTICS_SOURCE_LIMITS,
  AnalyticsSourceError,
  buildAnalyticsSourceSnapshot,
  canReadAnalyticsSeries,
  type AnalyticsSourceSnapshot,
} from './source';
import type { TopicTasksRequest } from './topic-tasks';

export type AnalyticsStage = 'embedding' | 'generative';
export type AnalyticsJobRoute = Readonly<{
  selection: AiRouteSelection;
  fingerprint: string;
}>;
export type AnalyticsJobRoutes = Readonly<
  Record<AnalyticsStage, AnalyticsJobRoute>
>;
export type AnalyticsReportTopic = Readonly<{
  title: string;
  observation: string;
  meetings: readonly { id: string; order: number; cardCount: number }[];
  sources: readonly { boardId: string; cardId: string }[];
  id?: string;
  status?: 'open' | 'resolved';
  resolvedAt?: string | null;
  reopenedAt?: string | null;
  observationStale?: boolean;
  cardCount?: number;
}>;
export type CalculatedTopic = AnalyticsReportTopic & {
  cardIds?: readonly string[];
  textStale?: boolean;
};

export type CalculatedRecurrence = {
  resolutionId: string;
  evidenceCardIds: readonly string[];
  topic?: CalculatedTopic;
};

export type CalculatedProposal =
  | {
      kind: 'match';
      group?: CalculatedTopic | null;
      choices: readonly {
        kind: 'existing' | 'new';
        topicId?: string;
        topic: CalculatedTopic;
        recurrence?: CalculatedRecurrence;
      }[];
    }
  | ({ kind: 'recurrence'; topicId: string } & CalculatedRecurrence);

export type AnalyticsJobReport = Readonly<{
  topics: readonly CalculatedTopic[];
  proposals?: readonly CalculatedProposal[];
}>;

type Manifest = readonly {
  id: string;
  order: number;
  createdAt: string;
  lifecycleGeneration: string;
  contentDigest: string;
  excludedMeetingIds?: readonly string[];
}[];

type TerminalState = 'succeeded' | 'failed' | 'cancelled' | 'expired';
export type AnalyticsJob = {
  id: string;
  seriesId: string;
  anchorId: string;
  ownerId: string;
  commandId: string;
  commandDigest: string;
  snapshotDigest: string;
  baseGenerationId?: string | null;
  baseModerationRevision?: string | null;
  manifest: Manifest;
  routes: AnalyticsJobRoutes;
  state: 'queued' | 'running' | TerminalState;
  createdAt: Date;
  deadlineAt: Date;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  fence: string;
  cancelRequestedAt: Date | null;
  embeddingSends: number;
  generativeSends: number;
  firstSendAt: Date | null;
  terminalAt: Date | null;
  outcomeCode: string | null;
};

export type AnalyticsJobClaim = Readonly<{
  job: AnalyticsJob;
  workerId: string;
  fence: string;
}>;

export type AnalyticsStoredReport = {
  seriesId: string;
  generationId: string;
  ownerId: string;
  snapshotDigest: string;
  cardCount: number;
  manifest: Manifest;
  document: { topics: readonly AnalyticsReportTopic[] };
  generatedAt: Date;
};

export type AnalyticsJobRead = {
  job: AnalyticsJob | null;
  report: AnalyticsStoredReport | null;
  reportUnavailable: boolean;
  reportDeleted: boolean;
  staleReasons: readonly ('new_meetings' | 'source_content_changed')[];
};

export type AnalyticsJobSubmission = {
  anchorId: string;
  ownerId: string;
  commandId: string;
  expectedSnapshotDigest: string;
  selectedScope?: Readonly<{
    meetingIds: readonly string[];
    excludedMeetingIds: readonly string[];
  }>;
  routes: AnalyticsJobRoutes;
};

export type AnalyticsJobHooks = {
  authorize?(
    db: PoolClient,
    job: AnalyticsJob,
    stage: AnalyticsStage,
  ): Promise<void>;
  reserve?(
    db: PoolClient,
    job: AnalyticsJob,
    stage: AnalyticsStage,
  ): Promise<void>;
  consume?(
    db: PoolClient,
    job: AnalyticsJob,
    stage: AnalyticsStage,
  ): Promise<void>;
  release?(
    db: PoolClient,
    job: AnalyticsJob,
    stage: AnalyticsStage,
  ): Promise<void>;
};

export class AnalyticsJobError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const STAGES: readonly AnalyticsStage[] = ['embedding', 'generative'];
const REPORT_DELETED = 'ANALYTICS_REPORT_DELETED';
const LEGACY_DRAFT_READY = 'ANALYTICS_DRAFT_READY';
const LEASE_SECONDS = 60;
export const ANALYTICS_JOB_SEND_LIMITS = Object.freeze({
  embedding: ANALYTICS_SOURCE_LIMITS.cards,
  generative: 64,
});
const KEY = /^[0-9a-f]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const JOB_FIELDS = `id, series_id AS "seriesId", anchor_id AS "anchorId", owner_id AS "ownerId",
 command_id AS "commandId", command_digest AS "commandDigest", snapshot_digest AS "snapshotDigest",
 base_generation_id AS "baseGenerationId", base_moderation_revision AS "baseModerationRevision",
 manifest, routes, state, created_at AS "createdAt", deadline_at AS "deadlineAt",
 lease_owner AS "leaseOwner", lease_until AS "leaseUntil", fence::text, cancel_requested_at AS "cancelRequestedAt",
 embedding_sends AS "embeddingSends", generative_sends AS "generativeSends", first_send_at AS "firstSendAt",
 terminal_at AS "terminalAt", outcome_code AS "outcomeCode"`;
const CLAIM_FILTER = `id=$1 AND lease_owner=$2 AND fence=$3 AND state='running'
  AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp()`;

function invalid(): never {
  throw new AnalyticsJobError('ANALYTICS_JOB_INVALID');
}

function uuid(value: string) {
  if (typeof value !== 'string' || value.length !== 36 || !UUID.test(value))
    invalid();
  return value.toLowerCase();
}

function key(value: string) {
  if (typeof value !== 'string' || value.length !== 64 || !KEY.test(value))
    invalid();
  return value;
}

function jobRoute(route: AnalyticsJobRoute): AnalyticsJobRoute {
  const fingerprint = key(route?.fingerprint);
  const selection = route.selection;
  switch (selection?.source) {
    case 'system':
      return { fingerprint, selection: { source: 'system' } };
    case 'profile':
      return {
        fingerprint,
        selection: { source: 'profile', profileId: uuid(selection.profileId) },
      };
    case 'shared':
      return {
        fingerprint,
        selection: { source: 'shared', grantId: uuid(selection.grantId) },
      };
    default:
      return invalid();
  }
}

function manifestOf(snapshot: AnalyticsSourceSnapshot): Manifest {
  const excludedMeetingIds = snapshot.scope?.excludedMeetingIds;
  return snapshot.meetings.map(
    ({ id, order, createdAt, lifecycleGeneration, contentDigest }, index) => ({
      id,
      order,
      createdAt,
      lifecycleGeneration,
      contentDigest,
      // Older workers project IDs and order and copy the manifest to the report.
      ...(index === 0 && excludedMeetingIds?.length && { excludedMeetingIds }),
    }),
  );
}

function claimed(claim: AnalyticsJobClaim): [string, string, string] {
  return [claim.job.id, claim.workerId, claim.fence];
}

function sends(job: AnalyticsJob, stage: AnalyticsStage) {
  return stage === 'embedding' ? job.embeddingSends : job.generativeSends;
}

export async function seriesEligibility(
  db: PoolClient,
  seriesId: string,
  userId: string,
) {
  const {
    rows: [eligibility],
  } = await db.query<{
    canRun: boolean;
    eligibleMeetingCount: number;
    boardIds: string[];
  }>(
    `SELECT coalesce(bool_and(owns),false) AS "canRun",
        count(*) FILTER (WHERE phase='closed')::int AS "eligibleMeetingCount",
        coalesce(array_agg(id),'{}'::uuid[]) AS "boardIds"
      FROM (SELECT b.id,b.phase,NOT b.is_guest AND
        (SELECT count(*)=1 AND bool_or(m.user_id=$2) FROM public.board_members m
         WHERE m.board_id=b.id AND m.role='owner') AS owns
        FROM public.boards b WHERE b.series_id=$1 AND ${activeBoardSql('b')}) s`,
    [seriesId, userId],
  );
  return eligibility;
}

export class AnalyticsJobs {
  readonly reviews = new AnalyticsReviewStore();

  constructor(
    private readonly pool: Pool,
    private readonly hooks: AnalyticsJobHooks = {},
  ) {}

  private async transaction<T>(
    operation: (db: PoolClient) => Promise<T>,
    read = false,
  ): Promise<T> {
    const db = await this.pool.connect();
    let retire = false;
    let committing = false;
    try {
      await db.query(
        read
          ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
          : 'BEGIN ISOLATION LEVEL READ COMMITTED',
      );
      await db.query(
        "SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '2s'",
      );
      const result = await operation(db);
      committing = true;
      await db.query('COMMIT');
      return result;
    } catch (error) {
      const commitUnknown =
        committing &&
        !/^(23|40)[0-9A-Z]{3}$/.test((error as { code?: string }).code ?? '');
      if (commitUnknown) retire = true;
      try {
        await db.query('ROLLBACK');
      } catch {
        retire = true;
      }
      if (commitUnknown)
        throw new AnalyticsJobError('ANALYTICS_JOB_COMMIT_UNKNOWN');
      throw error;
    } finally {
      db.release(retire);
    }
  }

  private async ownerAnchor(
    db: PoolClient,
    anchorId: string,
    ownerId: string,
    forbidden = 'ANALYTICS_JOB_FORBIDDEN',
  ): Promise<string> {
    const { rows } = await db.query<{ series_id: string }>(
      `SELECT b.series_id FROM public.boards b
       WHERE b.id=$1 AND b.series_id IS NOT NULL AND b.trashed_at IS NULL AND NOT b.is_guest
         AND EXISTS (SELECT 1 FROM public.board_members m WHERE m.board_id=b.id AND m.user_id=$2 AND m.role='owner')
         AND (SELECT count(*) FROM public.board_members m WHERE m.board_id=b.id AND m.role='owner')=1`,
      [anchorId, ownerId],
    );
    if (!rows[0]) throw new AnalyticsJobError(forbidden);
    return rows[0].series_id;
  }

  private lockBoards(db: PoolClient, ids: readonly string[]) {
    // Board mutations and the series lifecycle acquire board locks first.
    return db.query<{ id: string }>(
      `SELECT id FROM public.boards WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[...new Set(ids)]],
    );
  }

  private async rehydrate(db: PoolClient, job: AnalyticsJob) {
    if (
      (await this.ownerAnchor(db, job.anchorId, job.ownerId)) !== job.seriesId
    )
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    try {
      const snapshot = await buildAnalyticsSourceSnapshot(
        db,
        job.seriesId,
        job.ownerId,
        {
          meetings: job.manifest,
        },
      );
      if (!snapshot.canStart || snapshot.digest !== job.snapshotDigest)
        throw new AnalyticsJobError('ANALYTICS_JOB_SOURCE_CHANGED');
      return snapshot;
    } catch (error) {
      if (error instanceof AnalyticsSourceError)
        throw new AnalyticsJobError('ANALYTICS_JOB_SOURCE_CHANGED');
      throw error;
    }
  }

  async submit(input: AnalyticsJobSubmission): Promise<AnalyticsJob> {
    return this.transaction((db) => this.submitOn(db, input));
  }

  // The caller owns a READ COMMITTED transaction and its commit outcome.
  async submitOn(
    db: PoolClient,
    input: AnalyticsJobSubmission,
  ): Promise<AnalyticsJob> {
    const ownerId = uuid(input.ownerId);
    const anchorId = uuid(input.anchorId);
    const snapshotDigest = key(input.expectedSnapshotDigest);
    if (
      typeof input.commandId !== 'string' ||
      !/^[a-z0-9._:-]{1,64}$/i.test(input.commandId) ||
      input.commandId.trim() !== input.commandId
    )
      invalid();
    const commandId = input.commandId;
    const routes: AnalyticsJobRoutes = {
      embedding: jobRoute(input.routes?.embedding),
      generative: jobRoute(input.routes?.generative),
    };
    const selected = input.selectedScope;
    const commandDigest = createHash('sha256')
      .update(
        JSON.stringify([
          anchorId,
          snapshotDigest,
          routes,
          ...(selected ? [selected] : []),
        ]),
      )
      .digest('hex');
    const seriesId = await this.ownerAnchor(db, anchorId, ownerId);
    const boards = await db.query<{ id: string }>(
      `SELECT id FROM public.boards WHERE series_id=$1 AND trashed_at IS NULL AND NOT is_guest LIMIT $2`,
      [seriesId, ANALYTICS_SOURCE_LIMITS.activeMeetings + 1],
    );
    const locked = await this.lockBoards(db, [
      anchorId,
      ...boards.rows.map(({ id }) => id),
    ]);
    await db.query(
      'SELECT id FROM public.retro_series WHERE id=$1 FOR UPDATE',
      [seriesId],
    );
    if ((await this.ownerAnchor(db, anchorId, ownerId)) !== seriesId)
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    const {
      rows: [previous],
    } = await db.query<AnalyticsJob>(
      `SELECT ${JOB_FIELDS} FROM retro_analytics.jobs WHERE series_id=$1 AND owner_id=$2 AND command_id=$3`,
      [seriesId, ownerId, commandId],
    );
    if (previous) {
      if (previous.commandDigest !== commandDigest)
        throw new AnalyticsJobError('ANALYTICS_JOB_COMMAND_CONFLICT');
      return previous;
    }
    const pending = await db.query(
      `SELECT 1 FROM retro_analytics.jobs WHERE series_id=$1 AND state IN ('queued','running')`,
      [seriesId],
    );
    if (pending.rowCount)
      throw new AnalyticsJobError('ANALYTICS_JOB_ALREADY_PENDING');
    let snapshot: AnalyticsSourceSnapshot;
    try {
      snapshot = await buildAnalyticsSourceSnapshot(
        db,
        seriesId,
        ownerId,
        selected,
      );
    } catch (error) {
      if (!selected || !(error instanceof AnalyticsSourceError)) throw error;
      throw new AnalyticsJobError(
        error.code === 'ANALYTICS_SOURCE_FORBIDDEN'
          ? 'ANALYTICS_JOB_FORBIDDEN'
          : 'ANALYTICS_JOB_SOURCE_CHANGED',
      );
    }
    if (!snapshot.canStart)
      throw new AnalyticsJobError('ANALYTICS_JOB_TOO_FEW_MEETINGS');
    const lockedIds = new Set(locked.rows.map(({ id }) => id));
    if (
      snapshot.digest !== snapshotDigest ||
      snapshot.meetings.some(({ id }) => !lockedIds.has(id)) ||
      (selected &&
        (!snapshot.scope ||
          snapshot.scope.activeBoardIds.some((id) => !lockedIds.has(id)) ||
          JSON.stringify(snapshot.scope.excludedMeetingIds) !==
            JSON.stringify(selected.excludedMeetingIds)))
    )
      throw new AnalyticsJobError('ANALYTICS_JOB_SOURCE_CHANGED');
    const base = await this.reviews.baseline(db, seriesId);
    const {
      rows: [job],
    } = await db.query<AnalyticsJob>(
      `INSERT INTO retro_analytics.jobs(id,series_id,anchor_id,owner_id,command_id,command_digest,
          snapshot_digest,manifest,routes,deadline_at,base_generation_id,base_moderation_revision)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp()+interval '24 hours',$10,$11) RETURNING ${JOB_FIELDS}`,
      [
        randomUUID(),
        seriesId,
        anchorId,
        ownerId,
        commandId,
        commandDigest,
        snapshotDigest,
        JSON.stringify(manifestOf(snapshot)),
        JSON.stringify(routes),
        base.generationId,
        base.revision,
      ],
    );
    for (const stage of STAGES) {
      await this.hooks.authorize?.(db, job, stage);
      await this.hooks.reserve?.(db, job, stage);
    }
    return job;
  }

  private async finish(
    db: PoolClient,
    job: AnalyticsJob,
    state: TerminalState,
    code: string | null,
    claim?: AnalyticsJobClaim,
  ) {
    const params = claim ? claimed(claim) : [job.id];
    for (const stage of STAGES) {
      if (!sends(job, stage)) await this.hooks.release?.(db, job, stage);
    }
    const {
      rows: [terminal],
    } = await db.query<AnalyticsJob>(
      `UPDATE retro_analytics.jobs SET state=$${params.length + 1}, outcome_code=$${params.length + 2},
        terminal_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL,fence=fence+1
       WHERE ${claim ? CLAIM_FILTER : 'id=$1'} RETURNING ${JOB_FIELDS}`,
      [...params, state, code],
    );
    if (!terminal) throw new AnalyticsJobError('ANALYTICS_JOB_LEASE_LOST');
    return terminal;
  }

  async claim(workerId: string): Promise<AnalyticsJobClaim | null> {
    workerId = uuid(workerId);
    return this.transaction(async (db) => {
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('retro-analytics-claim-v1',0))",
      );
      const {
        rows: [running],
      } = await db.query<
        AnalyticsJob & { expired: boolean; leaseExpired: boolean }
      >(
        `SELECT ${JOB_FIELDS}, deadline_at<=clock_timestamp() AS expired,
          lease_until<=clock_timestamp() AS "leaseExpired"
          FROM retro_analytics.jobs WHERE state='running' FOR UPDATE`,
      );
      if (running) {
        if (!running.leaseExpired && !running.expired) return null;
        if (running.cancelRequestedAt) {
          await this.finish(
            db,
            running,
            'cancelled',
            'ANALYTICS_JOB_CANCELLED',
          );
        } else if (running.firstSendAt) {
          await this.finish(
            db,
            running,
            'failed',
            'ANALYTICS_JOB_DELIVERY_UNKNOWN',
          );
        } else if (running.expired) {
          await this.finish(db, running, 'expired', 'ANALYTICS_JOB_EXPIRED');
        } else {
          await db.query(
            `UPDATE retro_analytics.jobs SET state='queued',lease_owner=NULL,lease_until=NULL,fence=fence+1 WHERE id=$1`,
            [running.id],
          );
        }
      }
      const {
        rows: [next],
      } = await db.query<AnalyticsJob & { expired: boolean }>(
        `SELECT ${JOB_FIELDS}, deadline_at<=clock_timestamp() AS expired FROM retro_analytics.jobs
         WHERE state='queued' ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
      );
      if (!next) return null;
      if (next.expired) {
        await this.finish(db, next, 'expired', 'ANALYTICS_JOB_EXPIRED');
        return null;
      }
      const {
        rows: [job],
      } = await db.query<AnalyticsJob>(
        `UPDATE retro_analytics.jobs SET state='running',lease_owner=$2,
          lease_until=clock_timestamp()+$3::int*interval '1 second',fence=fence+1
         WHERE id=$1 AND deadline_at>clock_timestamp() RETURNING ${JOB_FIELDS}`,
        [next.id, workerId, LEASE_SECONDS],
      );
      return job ? { job, workerId, fence: job.fence } : null;
    });
  }

  private async liveClaim(
    db: PoolClient,
    claim: AnalyticsJobClaim,
    lock = false,
    allowCancel = false,
  ) {
    const {
      rows: [job],
    } = await db.query<AnalyticsJob>(
      `SELECT ${JOB_FIELDS} FROM retro_analytics.jobs WHERE ${CLAIM_FILTER}${lock ? ' FOR UPDATE' : ''}`,
      claimed(claim),
    );
    if (!job) throw new AnalyticsJobError('ANALYTICS_JOB_LEASE_LOST');
    if (job.cancelRequestedAt && !allowCancel)
      throw new AnalyticsJobError('ANALYTICS_JOB_CANCELLED');
    return job;
  }

  private async lockClaimSources(db: PoolClient, claim: AnalyticsJobClaim) {
    const before = await this.liveClaim(db, claim);
    await this.lockBoards(db, [
      before.anchorId,
      ...before.manifest.map(({ id }) => id),
    ]);
    return this.liveClaim(db, claim, true);
  }

  private async assertPublicationBase(db: PoolClient, job: AnalyticsJob) {
    const baseline = await this.reviews.baseline(db, job.seriesId);
    if (
      baseline.generationId !== job.baseGenerationId ||
      baseline.revision !== job.baseModerationRevision
    )
      throw new AnalyticsJobError('ANALYTICS_MODERATION_CHANGED');
  }

  async sourceForClaim(
    claim: AnalyticsJobClaim,
  ): Promise<AnalyticsSourceSnapshot> {
    return this.transaction(async (db) => {
      const job = await this.liveClaim(db, claim);
      await this.assertPublicationBase(db, job);
      return this.rehydrate(db, job);
    }, true);
  }

  async prepareReport(claim: AnalyticsJobClaim, report: AnalyticsJobReport) {
    return this.transaction(async (db) => {
      const job = await this.liveClaim(db, claim);
      await this.assertPublicationBase(db, job);
      const snapshot = await this.rehydrate(db, job);
      return this.reviews.prepareCalculation(db, job, snapshot, report);
    }, true);
  }

  async heartbeat(claim: AnalyticsJobClaim): Promise<boolean> {
    return this.transaction(async (db) => {
      const {
        rows: [job],
      } = await db.query<AnalyticsJob>(
        `SELECT ${JOB_FIELDS} FROM retro_analytics.jobs WHERE ${CLAIM_FILTER}
          AND cancel_requested_at IS NULL FOR UPDATE`,
        claimed(claim),
      );
      if (!job) return false;
      await this.assertPublicationBase(db, job);
      for (const stage of STAGES) await this.hooks.authorize?.(db, job, stage);
      const result = await db.query(
        `UPDATE retro_analytics.jobs SET lease_until=clock_timestamp()+$4::int*interval '1 second'
         WHERE ${CLAIM_FILTER}`,
        [...claimed(claim), LEASE_SECONDS],
      );
      return result.rowCount === 1;
    });
  }

  async authorizeSend(
    claim: AnalyticsJobClaim,
    stage: AnalyticsStage,
    ordinal: number,
  ): Promise<void> {
    if (
      !STAGES.includes(stage) ||
      !Number.isInteger(ordinal) ||
      ordinal < 0 ||
      ordinal >= ANALYTICS_JOB_SEND_LIMITS[stage]
    )
      invalid();
    await this.transaction(async (db) => {
      const job = await this.lockClaimSources(db, claim);
      if (
        ordinal !== sends(job, stage) ||
        (stage === 'embedding' && job.generativeSends)
      )
        throw new AnalyticsJobError('ANALYTICS_JOB_SEND_ORDER');
      await this.assertPublicationBase(db, job);
      await this.rehydrate(db, job);
      if (!this.hooks.authorize)
        throw new AnalyticsJobError('ANALYTICS_JOB_ROUTE_UNAVAILABLE');
      await this.hooks.authorize(db, job, stage);
      if (ordinal === 0) await this.hooks.consume?.(db, job, stage);
      const counter =
        stage === 'embedding' ? 'embedding_sends' : 'generative_sends';
      const result = await db.query(
        `UPDATE retro_analytics.jobs SET ${counter}=${counter}+1,
          first_send_at=coalesce(first_send_at,clock_timestamp()) WHERE ${CLAIM_FILTER}`,
        claimed(claim),
      );
      if (!result.rowCount)
        throw new AnalyticsJobError('ANALYTICS_JOB_LEASE_LOST');
    });
  }

  async withCacheWrite<T>(
    claim: AnalyticsJobClaim,
    operation: (db: PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (db) => {
      const job = await this.lockClaimSources(db, claim);
      await this.assertPublicationBase(db, job);
      await this.rehydrate(db, job);
      if (!this.hooks.authorize)
        throw new AnalyticsJobError('ANALYTICS_JOB_ROUTE_UNAVAILABLE');
      if (!job.embeddingSends || job.generativeSends)
        throw new AnalyticsJobError('ANALYTICS_JOB_SEND_ORDER');
      await this.hooks.authorize(db, job, 'embedding');
      const result = await operation(db);
      // The board and job locks belong to this transaction, as must the write.
      await this.liveClaim(db, claim);
      return result;
    });
  }

  async cancel(
    seriesId: string,
    jobId: string,
    ownerId: string,
  ): Promise<AnalyticsJob> {
    return this.transaction((db) =>
      this.cancelOn(db, seriesId, jobId, ownerId),
    );
  }

  // The caller owns a READ COMMITTED transaction and its commit outcome.
  async cancelOn(
    db: PoolClient,
    seriesId: string,
    jobId: string,
    ownerId: string,
  ): Promise<AnalyticsJob> {
    const select = `SELECT ${JOB_FIELDS} FROM retro_analytics.jobs WHERE id=$1 AND series_id=$2 AND owner_id=$3`;
    const params = [uuid(jobId), uuid(seriesId), uuid(ownerId)];
    const {
      rows: [initial],
    } = await db.query<AnalyticsJob>(select, params);
    if (!initial) throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    await this.lockBoards(db, [initial.anchorId]);
    if (
      (await this.ownerAnchor(db, initial.anchorId, initial.ownerId)) !==
      initial.seriesId
    )
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    const {
      rows: [job],
    } = await db.query<AnalyticsJob>(`${select} FOR UPDATE`, params);
    if (!job) throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    if (job.state === 'queued')
      return this.finish(db, job, 'cancelled', 'ANALYTICS_JOB_CANCELLED');
    if (job.state !== 'running' || job.cancelRequestedAt) return job;
    const {
      rows: [requested],
    } = await db.query<AnalyticsJob>(
      `UPDATE retro_analytics.jobs SET cancel_requested_at=clock_timestamp() WHERE id=$1 RETURNING ${JOB_FIELDS}`,
      [job.id],
    );
    return requested;
  }

  async fail(claim: AnalyticsJobClaim, code: string): Promise<void> {
    await this.transaction(async (db) => {
      const job = await this.liveClaim(db, claim, true, true);
      if (job.cancelRequestedAt) {
        await this.finish(
          db,
          job,
          'cancelled',
          'ANALYTICS_JOB_CANCELLED',
          claim,
        );
        return;
      }
      const outcome =
        /^[A-Z0-9_]{1,64}$/.test(code) && code.trim() === code
          ? code
          : 'ANALYTICS_JOB_FAILED';
      await this.finish(db, job, 'failed', outcome, claim);
    });
  }

  async complete(
    claim: AnalyticsJobClaim,
    report: AnalyticsJobReport | PreparedAnalyticsReport,
  ): Promise<void> {
    await this.transaction(async (db) => {
      const before = await this.liveClaim(db, claim);
      await this.lockModerationOwner(
        db,
        before.seriesId,
        before.anchorId,
        before.ownerId,
        before.manifest.map(({ id }) => id),
      );
      const job = await this.liveClaim(db, claim, true);
      await this.assertPublicationBase(db, job);
      const snapshot = await this.rehydrate(db, job);
      for (const stage of STAGES) await this.hooks.authorize?.(db, job, stage);
      if (!report) invalid();
      const prepared = 'jobId' in report;
      if (
        prepared &&
        (report.jobId !== job.id ||
          report.generationTopics.some((topic) => topic.observationStale))
      )
        invalid();
      const generatedCount = prepared
        ? report.generationTopics.length
        : report.topics?.length;
      if (generatedCount && !job.generativeSends)
        throw new AnalyticsJobError('ANALYTICS_JOB_SEND_ORDER');
      const publication = prepared
        ? report
        : await this.reviews.planCalculation(db, job, snapshot, report);
      await this.reviews.publishCalculation(db, job, snapshot, publication);
      await this.finish(db, job, 'succeeded', null, claim);
    });
  }

  private async lockModerationOwner(
    db: PoolClient,
    seriesId: string,
    anchorId: string,
    ownerId: string,
    requiredBoardIds: readonly string[] = [],
    forbidden = 'ANALYTICS_JOB_FORBIDDEN',
  ) {
    if ((await this.ownerAnchor(db, anchorId, ownerId, forbidden)) !== seriesId)
      throw new AnalyticsJobError(forbidden);
    const { rows } = await db.query<{ id: string }>(
      `SELECT b.id FROM public.boards b
       WHERE b.series_id=$1 AND b.trashed_at IS NULL AND NOT b.is_guest
       ORDER BY b.id`,
      [seriesId],
    );
    const locked = await this.lockBoards(db, [
      anchorId,
      ...requiredBoardIds,
      ...rows.map(({ id }) => id),
    ]);
    await db.query(
      'SELECT id FROM public.retro_series WHERE id=$1 FOR UPDATE',
      [seriesId],
    );
    const eligibility = await seriesEligibility(db, seriesId, ownerId);
    if (
      !eligibility.canRun ||
      (await this.ownerAnchor(db, anchorId, ownerId, forbidden)) !== seriesId ||
      !(await canReadAnalyticsSeries(db, seriesId, ownerId))
    )
      throw new AnalyticsJobError(forbidden);
    const lockedIds = new Set(locked.rows.map(({ id }) => id));
    if (eligibility.boardIds.some((id) => !lockedIds.has(id)))
      throw new AnalyticsJobError('ANALYTICS_JOB_SOURCE_CHANGED');
  }

  private async assertNoPending(db: PoolClient, seriesId: string) {
    const pending = await db.query(
      `SELECT 1 FROM retro_analytics.jobs WHERE series_id=$1 AND state IN ('queued','running')`,
      [seriesId],
    );
    if (pending.rowCount)
      throw new AnalyticsJobError('ANALYTICS_JOB_ALREADY_PENDING');
  }

  private async assertModerationOwner(
    db: PoolClient,
    seriesId: string,
    ownerId: string,
  ) {
    if (
      !(await seriesEligibility(db, seriesId, ownerId)).canRun ||
      !(await canReadAnalyticsSeries(db, seriesId, ownerId))
    )
      throw new AnalyticsJobError('ANALYTICS_SOURCE_FORBIDDEN');
  }

  async readModerationOn(db: PoolClient, seriesId: string, ownerId: string) {
    await this.assertModerationOwner(db, seriesId, ownerId);
    return this.reviews.view(db, seriesId, ownerId);
  }

  // The HTTP caller checks the authenticated session and owns the read snapshot.
  async readPublishedCardsOn(
    db: PoolClient,
    seriesId: string,
    userId: string,
    sessionId: string,
    topicKey: string,
    generationId: string,
    cursor?: PublishedCardsCursor,
    combined = false,
  ) {
    if (!(await canReadAnalyticsSeries(db, seriesId, userId)))
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    return this.reviews.publishedCards(
      db,
      seriesId,
      userId,
      sessionId,
      topicKey,
      generationId,
      cursor,
      combined
        ? {
            includeExcluded: (await seriesEligibility(db, seriesId, userId))
              .canRun,
          }
        : undefined,
    );
  }

  async readCombinedModerationCardsOn(
    db: PoolClient,
    seriesId: string,
    ownerId: string,
    sessionId: string,
    topicId: string,
    cursor?: PublishedCardsCursor,
  ) {
    await this.assertModerationOwner(db, seriesId, ownerId);
    return this.reviews.combinedModerationCards(
      db,
      seriesId,
      ownerId,
      sessionId,
      uuid(topicId),
      cursor,
    );
  }

  async readPublishedTasksOn(
    db: PoolClient,
    seriesId: string,
    userId: string,
    sessionId: string,
    request: TopicTasksRequest & { generationId: string },
  ) {
    if (!(await canReadAnalyticsSeries(db, seriesId, userId)))
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    return this.reviews.publishedTasks(
      db,
      seriesId,
      userId,
      sessionId,
      request,
    );
  }

  async readModerationTasksOn(
    db: PoolClient,
    seriesId: string,
    ownerId: string,
    sessionId: string,
    request: TopicTasksRequest,
  ) {
    await this.assertModerationOwner(db, seriesId, ownerId);
    return this.reviews.moderationTasks(
      db,
      seriesId,
      ownerId,
      sessionId,
      request,
    );
  }

  async readModerationCardsOn(
    db: PoolClient,
    seriesId: string,
    ownerId: string,
    topicId: string,
    kind: 'included' | 'excluded',
    after?: string,
  ) {
    await this.assertModerationOwner(db, seriesId, ownerId);
    return this.reviews.cards(
      db,
      seriesId,
      uuid(topicId),
      ownerId,
      kind,
      after && uuid(after),
    );
  }

  async changeModerationOn(
    db: PoolClient,
    seriesId: string,
    anchorId: string,
    ownerId: string,
    revision: string,
    action: ModerationAction,
  ) {
    await this.lockModerationOwner(
      db,
      seriesId,
      anchorId,
      ownerId,
      [],
      'ANALYTICS_SOURCE_FORBIDDEN',
    );
    return this.reviews.change(db, seriesId, ownerId, uuid(revision), action);
  }

  // The caller owns a READ COMMITTED transaction and its commit outcome.
  async deleteReportOn(
    db: PoolClient,
    seriesId: string,
    anchorId: string,
    ownerId: string,
    generationId: string,
  ): Promise<void> {
    generationId = uuid(generationId);
    await this.lockModerationOwner(db, seriesId, anchorId, ownerId);
    await this.assertNoPending(db, seriesId);
    const {
      rows: [report],
    } = await db.query<{ generation_id: string }>(
      'SELECT generation_id FROM retro_analytics.reports WHERE series_id=$1 FOR UPDATE',
      [seriesId],
    );
    if (!report) return;
    if (report.generation_id !== generationId)
      throw new AnalyticsJobError('ANALYTICS_REPORT_CHANGED');
    await db.query(
      'DELETE FROM retro_analytics.reports WHERE series_id=$1 AND generation_id=$2',
      [seriesId, generationId],
    );
    await this.reviews.advance(db, seriesId);
    await db.query(
      `INSERT INTO retro_analytics.report_publications(series_id,generation_id,deleted) VALUES($1,$2,true)
       ON CONFLICT(series_id) DO UPDATE SET deleted=true`,
      [seriesId, generationId],
    );
    await db.query(
      `UPDATE retro_analytics.jobs SET outcome_code=$3
       WHERE series_id=$1 AND id=$2 AND state='succeeded'`,
      [seriesId, generationId, REPORT_DELETED],
    );
  }

  async read(seriesId: string, userId: string): Promise<AnalyticsJobRead> {
    return this.transaction((db) => this.readOn(db, seriesId, userId), true);
  }

  // The caller started a transaction at REPEATABLE READ or SERIALIZABLE
  // before locking the session and reading the current series ACL.
  async readOn(
    db: PoolClient,
    seriesId: string,
    userId: string,
  ): Promise<AnalyticsJobRead> {
    seriesId = uuid(seriesId);
    userId = uuid(userId);
    const {
      rows: [mode],
    } = await db.query<{ isolation: string }>(
      `SELECT current_setting('transaction_isolation') AS isolation`,
    );
    if (
      mode?.isolation !== 'repeatable read' &&
      mode?.isolation !== 'serializable'
    )
      throw new AnalyticsJobError('ANALYTICS_JOB_TRANSACTION');
    if (!(await canReadAnalyticsSeries(db, seriesId, userId)))
      throw new AnalyticsJobError('ANALYTICS_JOB_FORBIDDEN');
    const {
      rows: [job],
    } = await db.query<AnalyticsJob>(
      `SELECT ${JOB_FIELDS} FROM retro_analytics.jobs WHERE series_id=$1 AND owner_id=$2
         ORDER BY created_at DESC,id DESC LIMIT 1`,
      [seriesId, userId],
    );
    const {
      rows: [result],
    } = await db.query<
      AnalyticsStoredReport & { newMeetings: boolean; contentChanged: boolean }
    >(
      `SELECT r.series_id AS "seriesId",r.generation_id AS "generationId",r.owner_id AS "ownerId",
          r.snapshot_digest AS "snapshotDigest",r.card_count AS "cardCount",r.manifest,r.document,
          r.generated_at AS "generatedAt",
          EXISTS (SELECT 1 FROM public.boards b WHERE b.series_id=r.series_id
            AND b.trashed_at IS NULL AND NOT b.is_guest AND b.phase='closed'
            AND NOT (coalesce(r.manifest->0->'excludedMeetingIds', '[]'::jsonb) ? b.id::text)
            AND NOT EXISTS (SELECT 1 FROM retro_analytics.report_sources s
              WHERE s.series_id=r.series_id AND s.board_id=b.id)) AS "newMeetings",
          EXISTS (SELECT 1 FROM retro_analytics.report_sources s WHERE s.series_id=r.series_id
            AND retro_analytics.report_board_digest(s.board_id) IS DISTINCT FROM s.source_digest) AS "contentChanged"
         FROM retro_analytics.reports r WHERE r.series_id=$1
          AND ${ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL}`,
      [seriesId],
    );
    if (!result) {
      const {
        rows: [prior],
      } = await db.query<{
        reportExists: boolean;
        lastSuccessDeleted: boolean | null;
      }>(
        `SELECT EXISTS (SELECT 1 FROM retro_analytics.reports WHERE series_id=$1) AS "reportExists",
          coalesce(
            (SELECT deleted FROM retro_analytics.report_publications WHERE series_id=$1),
            (SELECT outcome_code IS NOT DISTINCT FROM $2 FROM retro_analytics.jobs
             WHERE series_id=$1 AND state='succeeded' AND outcome_code IS DISTINCT FROM $3
             ORDER BY terminal_at DESC,id DESC LIMIT 1)
          ) AS "lastSuccessDeleted"`,
        [seriesId, REPORT_DELETED, LEGACY_DRAFT_READY],
      );
      return {
        job: job ?? null,
        report: null,
        reportUnavailable:
          prior.reportExists || prior.lastSuccessDeleted === false,
        reportDeleted: !prior.reportExists && prior.lastSuccessDeleted === true,
        staleReasons: [],
      };
    }
    const { newMeetings, contentChanged, ...report } = result;
    const staleReasons = [] as ('new_meetings' | 'source_content_changed')[];
    if (newMeetings) staleReasons.push('new_meetings');
    if (contentChanged) staleReasons.push('source_content_changed');
    return {
      job: job ?? null,
      report,
      reportUnavailable: false,
      reportDeleted: false,
      staleReasons,
    };
  }
}
