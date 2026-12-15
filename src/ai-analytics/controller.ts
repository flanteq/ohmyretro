import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { activeBoardSql } from '../boards/trash/board-lifecycle';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { InputError, uuid } from '../common/runtime-validation';
import { AiSummaryError } from '../ai-summary/errors';
import { routeSelection } from '../ai-summary/named-profiles';
import { AiSummaryService, strictInput } from '../ai-summary/service';
import type { AiRouteSelection } from '../ai-summary/types';
import { AnalyticsVectorCapability } from './capability';
import { ANALYTICS_HTTP_STATUS } from './http-errors';
import {
  ANALYTICS_JOB_SEND_LIMITS,
  AnalyticsJobError,
  AnalyticsJobs,
  seriesEligibility,
  type AnalyticsJob,
  type AnalyticsJobRoutes,
  type AnalyticsJobSubmission,
  type AnalyticsStage,
} from './jobs';
import { analyticsBoardVisibleSql } from './published-cards';
import { AnalyticsReviewError, type ModerationAction } from './review';
import { AnalyticsRoutes } from './routes';
import {
  ANALYTICS_SOURCE_LIMITS,
  AnalyticsSourceError,
  buildAnalyticsSourceSnapshot,
  listAnalyticsScope,
} from './source';
import { inspectAnalyticsVectorCache } from './vector-cache';

type PreviewProof = {
  purpose: 'series-analytics-v1';
  ownerId: string;
  anchorId: string;
  snapshotDigest: string;
  selectedScope?: AnalyticsJobSubmission['selectedScope'];
  routes: AnalyticsJobRoutes;
  expiresAt: number;
};

function selectedMeetingIds(value: unknown): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new InputError();
  if (value.length > ANALYTICS_SOURCE_LIMITS.activeMeetings)
    throw new AnalyticsSourceError('ANALYTICS_SOURCE_LIMIT');
  const ids = value.map((id) => {
    uuid(id, 'meetingIds');
    return (id as string).toLowerCase();
  });
  if (new Set(ids).size !== ids.length) throw new InputError();
  return ids;
}

function meetingCoverage(
  meetings: readonly { id: string; order: number; createdAt: string }[],
  partial: boolean,
  includeIds: boolean,
  names?: ReadonlyMap<string, string>,
) {
  return {
    partial,
    meetings: meetings.map(({ id, order, createdAt }) => {
      const name = names?.get(id);
      return {
        ...(includeIds ? { id } : {}),
        order,
        createdAt,
        ...(name === undefined ? {} : { name }),
      };
    }),
  };
}

function meetingRange(
  meetings: readonly { order: number; createdAt: string }[],
) {
  const project = (meeting: (typeof meetings)[number] | undefined) =>
    meeting ? { order: meeting.order, createdAt: meeting.createdAt } : null;
  return {
    firstMeeting: project(meetings[0]),
    lastMeeting: project(meetings.at(-1)),
  };
}

function sharingStage(operation: unknown): AnalyticsStage {
  if (operation === 'analytics_embedding') return 'embedding';
  if (operation === 'analytics_generative') return 'generative';
  throw new InputError();
}

function publicJob(job: AnalyticsJob | null) {
  if (!job) return null;
  const status = job.state === 'expired' ? 'failed' : job.state;
  return {
    id: job.id,
    status,
    stage: status === 'running' && job.generativeSends ? 'generative' : null,
    canCancel:
      (status === 'queued' || status === 'running') && !job.cancelRequestedAt,
    ...(status === 'failed' ? { failureCode: job.outcomeCode } : {}),
  };
}

function topicPageCursor(after: unknown, revision: unknown) {
  if (after === undefined && revision === undefined) return;
  if (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))
    throw new InputError();
  uuid(after, 'after');
  return { after: (after as string).toLowerCase(), revision };
}

function topicTasksPage(after: unknown, revision: unknown, taskId: unknown) {
  if (taskId === undefined) return { cursor: topicPageCursor(after, revision) };
  if (after !== undefined || revision !== undefined) throw new InputError();
  uuid(taskId, 'taskId');
  return { taskId: (taskId as string).toLowerCase() };
}

function reportGenerationId(value: unknown) {
  uuid(value, 'generationId');
  return (value as string).toLowerCase();
}

function publishedTopicKey(value: string) {
  if (!/^legacy-(?:0|[1-9][0-9]{0,3})$/.test(value)) uuid(value, 'topicKey');
  return value.toLowerCase();
}

function moderationId(value: unknown): string {
  uuid(value, 'moderationId');
  return (value as string).toLowerCase();
}

function moderationText(value: unknown, limit: number) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    !value.trim() ||
    value.includes('\0')
  )
    throw new InputError();
  return value.trim();
}

function moderationAction(value: unknown): ModerationAction {
  strictInput(value, [
    'kind',
    'topicId',
    'cardId',
    'title',
    'observation',
    'proposalId',
    'choiceId',
    'decision',
    'resolutionDecision',
  ]);
  const { kind } = value;
  switch (kind) {
    case 'edit':
      strictInput(value, ['kind', 'topicId', 'title', 'observation']);
      return {
        kind,
        topicId: moderationId(value.topicId),
        title: moderationText(value.title, 200),
        observation: moderationText(value.observation, 4000),
      };
    case 'resolve':
    case 'reopen':
      strictInput(value, ['kind', 'topicId']);
      return { kind, topicId: moderationId(value.topicId) };
    case 'exclude':
    case 'restore':
      strictInput(value, ['kind', 'topicId', 'cardId']);
      return {
        kind,
        topicId: moderationId(value.topicId),
        cardId: moderationId(value.cardId),
      };
    case 'decide_match':
      strictInput(value, [
        'kind',
        'proposalId',
        'choiceId',
        'resolutionDecision',
      ]);
      if (
        value.resolutionDecision !== undefined &&
        (value.choiceId === null ||
          (value.resolutionDecision !== 'keep' &&
            value.resolutionDecision !== 'reopen'))
      )
        throw new InputError();
      return {
        kind,
        proposalId: moderationId(value.proposalId),
        choiceId: value.choiceId === null ? null : moderationId(value.choiceId),
        resolutionDecision: value.resolutionDecision,
      };
    case 'decide_recurrence':
      strictInput(value, ['kind', 'proposalId', 'decision']);
      if (value.decision !== 'confirm' && value.decision !== 'dismiss')
        throw new InputError();
      return {
        kind,
        proposalId: moderationId(value.proposalId),
        decision: value.decision,
      };
    case 'decide_recurrence_card':
      strictInput(value, ['kind', 'proposalId', 'cardId', 'decision']);
      if (
        value.decision !== 'exclude' &&
        value.decision !== 'include' &&
        value.decision !== 'confirm'
      )
        throw new InputError();
      return {
        kind,
        proposalId: moderationId(value.proposalId),
        cardId: moderationId(value.cardId),
        decision: value.decision,
      };
    default:
      throw new InputError();
  }
}

function errorResponse(error: unknown) {
  if (error instanceof HttpException) return error;
  if (error instanceof InputError || error instanceof AiSummaryError)
    return error;
  if (
    error &&
    typeof error === 'object' &&
    'commitUnknown' in error &&
    error.commitUnknown
  )
    return new HttpException('COMMIT_UNKNOWN', 503);
  if (
    error instanceof AnalyticsJobError ||
    error instanceof AnalyticsReviewError ||
    error instanceof AnalyticsSourceError
  ) {
    const code = error.message;
    if (Object.hasOwn(ANALYTICS_HTTP_STATUS, code))
      return new HttpException(code, ANALYTICS_HTTP_STATUS[code]);
  }
  return new HttpException('ANALYTICS_UNAVAILABLE', 503);
}

@Controller('api/boards/:id/series/analytics')
export class AnalyticsController {
  private readonly routes: AnalyticsRoutes | undefined;
  private readonly jobs: AnalyticsJobs;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject('PG_POOL') pool: Pool,
    private readonly sessions: SessionService,
    summary: AiSummaryService,
    private readonly capability: AnalyticsVectorCapability,
  ) {
    this.routes = config.ai?.analytics?.enabled
      ? new AnalyticsRoutes(config, summary, sessions)
      : undefined;
    this.jobs = new AnalyticsJobs(pool, this.routes?.hooks);
  }

  private async run<T>(
    request: Request,
    id: string,
    operation: (
      db: PoolClient,
      user: AuthUser,
      seriesId: string,
      routes: AnalyticsRoutes,
    ) => Promise<T>,
    consistentRead = false,
  ) {
    try {
      if (!request.auth?.isAuthenticated || !request.auth.user)
        throw new HttpException('AUTH_UNAUTHORIZED', 401);
      const { user } = request.auth;
      if (user.type === 'guest')
        throw new HttpException('ANALYTICS_SOURCE_FORBIDDEN', 403);
      uuid(id, 'boardId');
      const routes = this.routes;
      if (!routes || !this.capability.storageReady)
        throw new AnalyticsJobError('ANALYTICS_UNAVAILABLE');
      return await this.sessions.transaction(async (db) => {
        if (consistentRead)
          await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await this.sessions.lock(db, user);
        const { rows } = await db.query<{ seriesId: string }>(
          'SELECT b.series_id AS "seriesId" FROM boards b WHERE b.id=$1 ' +
            'AND b.series_id IS NOT NULL AND NOT b.is_guest AND ' +
            activeBoardSql('b'),
          [id],
        );
        if (!rows[0]) throw new AnalyticsJobError('ANALYTICS_SOURCE_NOT_FOUND');
        const value = await operation(db, user, rows[0].seriesId, routes);
        await this.sessions.final(db, user);
        return value;
      });
    } catch (error) {
      throw errorResponse(error);
    }
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  status(@Req() request: Request, @Param('id') id: string) {
    return this.run(
      request,
      id,
      async (db, user, seriesId, routes) => {
        const result = await this.jobs.readOn(db, seriesId, user.sub);
        const eligibility = await seriesEligibility(db, seriesId, user.sub);
        const report = result.report;
        const meetingNames = new Map<string, string>();
        if (report) {
          const { rows } = await db.query<{ id: string; name: string }>(
            `SELECT b.id, b.name FROM public.boards b
             WHERE b.series_id=$1 AND b.id=ANY($2::uuid[]) AND b.name IS NOT NULL
             AND ${analyticsBoardVisibleSql('$3')}`,
            [seriesId, report.manifest.map(({ id }) => id), user.sub],
          );
          for (const { id, name } of rows) meetingNames.set(id, name);
        }
        const job = publicJob(result.job);
        const moderation = eligibility.canRun
          ? await this.jobs.reviews.baseline(db, seriesId)
          : null;
        const working = job?.status === 'queued' || job?.status === 'running';
        let seriesTotals: { meetingCount: number; cardCount: number } | null =
          null;
        if (
          eligibility.canRun &&
          !report &&
          !result.reportUnavailable &&
          !working
        ) {
          const {
            rows: [{ cardCount }],
          } = await db.query<{ cardCount: number }>(
            `SELECT count(*)::int AS "cardCount"
             FROM public.board_columns c JOIN public.column_cards k ON k.column_id=c.id
             WHERE c.board_id=ANY($1::uuid[])`,
            [eligibility.boardIds],
          );
          seriesTotals = {
            meetingCount: eligibility.boardIds.length,
            cardCount,
          };
        }
        return {
          available: true,
          canRun: eligibility.canRun,
          canModerate: eligibility.canRun,
          moderationRevision: moderation?.revision ?? null,
          eligibleMeetingCount: eligibility.canRun
            ? eligibility.eligibleMeetingCount
            : null,
          seriesTotals,
          reportState: report
            ? result.staleReasons.length
              ? 'stale'
              : 'current'
            : result.reportUnavailable
              ? 'unavailable'
              : 'none',
          reportDeleted: result.reportDeleted,
          staleReasons: result.staleReasons,
          report: report
            ? {
                generationId: report.generationId,
                createdAt: report.generatedAt,
                meetingCount: report.manifest.length,
                cardCount: report.cardCount,
                ...meetingRange(report.manifest),
                coverage: meetingCoverage(
                  report.manifest,
                  Boolean(report.manifest[0]?.excludedMeetingIds?.length),
                  eligibility.canRun,
                  meetingNames,
                ),
                topics: report.document.topics.map((topic) => ({
                  ...topic,
                  sources: [],
                })),
              }
            : null,
          job,
          routes: eligibility.canRun
            ? {
                embedding: await routes.options(db, user.sub, 'embedding'),
                generative: await routes.options(db, user.sub, 'generative'),
              }
            : { embedding: [], generative: [] },
        };
      },
      true,
    );
  }

  @Get('report/topics/:topicKey/cards')
  @Header('Cache-Control', 'private, no-store')
  publishedTopicCards(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('topicKey') rawTopicKey: string,
    @Query('generationId') generationId: unknown,
    @Query('view') view: unknown,
    @Query('after') after: unknown,
    @Query('revision') revision: unknown,
  ) {
    return this.run(
      request,
      id,
      (db, user, seriesId) => {
        const generation = reportGenerationId(generationId);
        const topicKey = publishedTopicKey(rawTopicKey);
        if (view !== undefined && view !== 'combined') throw new InputError();
        return this.jobs.readPublishedCardsOn(
          db,
          seriesId,
          user.sub,
          user.session!.id,
          topicKey,
          generation,
          topicPageCursor(after, revision),
          view === 'combined',
        );
      },
      true,
    );
  }

  @Get('report/topics/:topicKey/tasks')
  @Header('Cache-Control', 'private, no-store')
  publishedTopicTasks(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('topicKey') topicKey: string,
    @Query('generationId') generationId: unknown,
    @Query('after') after: unknown,
    @Query('revision') revision: unknown,
    @Query('taskId') taskId: unknown,
  ) {
    return this.run(
      request,
      id,
      (db, user, seriesId) =>
        this.jobs.readPublishedTasksOn(
          db,
          seriesId,
          user.sub,
          user.session!.id,
          {
            topicKey: publishedTopicKey(topicKey),
            generationId: reportGenerationId(generationId),
            ...topicTasksPage(after, revision, taskId),
            timeZone: this.config.app.displayTimeZone ?? 'UTC',
          },
        ),
      true,
    );
  }

  @Get('moderation')
  @Header('Cache-Control', 'private, no-store')
  moderation(@Req() request: Request, @Param('id') id: string) {
    return this.run(
      request,
      id,
      (db, user, seriesId) =>
        this.jobs.readModerationOn(db, seriesId, user.sub),
      true,
    );
  }

  @Get('moderation/topics/:topicId/cards')
  @Header('Cache-Control', 'private, no-store')
  moderationCards(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('topicId') topicId: string,
    @Query('kind') kind: unknown,
    @Query('after') after: unknown,
    @Query('revision') revision: unknown,
  ) {
    return this.run(
      request,
      id,
      async (db, user, seriesId) => {
        if (kind === 'combined')
          return this.jobs.readCombinedModerationCardsOn(
            db,
            seriesId,
            user.sub,
            user.session!.id,
            moderationId(topicId),
            topicPageCursor(after, revision),
          );
        if (kind !== 'included' && kind !== 'excluded') throw new InputError();
        return this.jobs.readModerationCardsOn(
          db,
          seriesId,
          user.sub,
          moderationId(topicId),
          kind,
          after === undefined ? undefined : moderationId(after),
        );
      },
      true,
    );
  }

  @Get('moderation/topics/:topicId/tasks')
  @Header('Cache-Control', 'private, no-store')
  moderationTopicTasks(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('topicId') topicId: string,
    @Query('generationId') generationId: unknown,
    @Query('after') after: unknown,
    @Query('revision') revision: unknown,
    @Query('taskId') taskId: unknown,
  ) {
    return this.run(
      request,
      id,
      (db, user, seriesId) =>
        this.jobs.readModerationTasksOn(
          db,
          seriesId,
          user.sub,
          user.session!.id,
          {
            topicKey: moderationId(topicId),
            generationId:
              generationId === undefined
                ? undefined
                : reportGenerationId(generationId),
            ...topicTasksPage(after, revision, taskId),
            timeZone: this.config.app.displayTimeZone ?? 'UTC',
          },
        ),
      true,
    );
  }

  @Patch('moderation')
  @Header('Cache-Control', 'private, no-store')
  changeModeration(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.run(request, id, (db, user, seriesId) => {
      strictInput(input, ['revision', 'action']);
      return this.jobs.changeModerationOn(
        db,
        seriesId,
        id,
        user.sub,
        moderationId(input.revision),
        moderationAction(input.action),
      );
    });
  }

  @Get('scope')
  @Header('Cache-Control', 'private, no-store')
  scope(@Req() request: Request, @Param('id') id: string) {
    return this.run(request, id, async (db, user, seriesId) => {
      await db.query("SET LOCAL statement_timeout = '5s'");
      return listAnalyticsScope(db, seriesId, user.sub);
    });
  }

  @Get('sharing-recipients')
  @Header('Cache-Control', 'private, no-store')
  sharingRecipients(
    @Req() request: Request,
    @Param('id') id: string,
    @Query('operation') operation: unknown,
  ) {
    return this.run(request, id, async (db, user, seriesId) => {
      sharingStage(operation);
      if (!(await seriesEligibility(db, seriesId, user.sub)).canRun)
        throw new AnalyticsJobError('ANALYTICS_SOURCE_FORBIDDEN');
      const { rows: recipients } = await db.query<{ id: string; name: string }>(
        'SELECT DISTINCT u.id,u.name FROM boards b JOIN board_members m ON m.board_id=b.id ' +
          'JOIN users u ON u.id=m.user_id WHERE b.series_id=$1 AND u.id<>$2 ' +
          "AND u.type<>'guest' AND NOT b.is_guest AND " +
          activeBoardSql('b') +
          " AND (CASE WHEN NULLIF(b.password_hash, '') IS NULL THEN m.qualified_at IS NOT NULL ELSE m.role IS NOT NULL END) " +
          'ORDER BY u.name,u.id LIMIT 100',
        [seriesId, user.sub],
      );
      return { recipients };
    });
  }

  @Post('sharing-requests')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  requestSharing(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.run(request, id, async (db, user, seriesId, routes) => {
      strictInput(input, ['profileOwnerId', 'operation']);
      const stage = sharingStage(input.operation);
      const ownerId = input.profileOwnerId;
      uuid(ownerId, 'profileOwnerId');
      if (!(await seriesEligibility(db, seriesId, user.sub)).canRun)
        throw new AnalyticsJobError('ANALYTICS_SOURCE_FORBIDDEN');
      return routes.requestSharing(
        db,
        user,
        stage,
        (ownerId as string).toLowerCase(),
      );
    });
  }

  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.run(request, id, async (db, user, seriesId, routes) => {
      strictInput(input, [
        'embeddingSelection',
        'generativeSelection',
        'meetingIds',
      ]);
      const embeddingSelection = routeSelection(input.embeddingSelection);
      const generativeSelection = routeSelection(input.generativeSelection);
      if (!embeddingSelection || !generativeSelection) throw new InputError();
      const meetingIds = selectedMeetingIds(input.meetingIds);
      const snapshot = await buildAnalyticsSourceSnapshot(
        db,
        seriesId,
        user.sub,
        meetingIds && { meetingIds },
      );
      if (!snapshot.canStart)
        throw new AnalyticsJobError('ANALYTICS_SOURCE_TOO_FEW_MEETINGS');
      const cardCount = snapshot.meetings.reduce(
        (sum, meeting) => sum + meeting.cards.length,
        0,
      );
      const embedding = await routes.resolve(
        db,
        user.sub,
        'embedding',
        embeddingSelection,
        { mode: 'preview' },
      );
      const generation = await routes.resolve(
        db,
        user.sub,
        'generative',
        generativeSelection,
        { mode: 'preview' },
      );
      const cached = await inspectAnalyticsVectorCache(
        db,
        snapshot,
        embedding.cache,
      );
      const missing = cardCount - cached.cardIds.size;
      const stage = async (
        type: AnalyticsStage,
        target: typeof embedding,
        selected: AiRouteSelection,
        inputCount: number | null,
        maxRequests: number,
      ) => ({
        owner:
          target.ownerLabel ??
          (selected.source === 'system' ? null : user.name),
        provider: target.route.provider,
        model: target.route.model,
        recipient: target.route.baseUrl,
        authMode: target.route.authMode,
        transportMode: target.route.transportMode,
        inputCount,
        maxRequests,
        remaining: await routes.remaining(
          db,
          user.sub,
          type,
          selected,
          target.remaining,
        ),
      });
      const expiresAt = Date.now() + 5 * 60_000;
      const proof: PreviewProof = {
        purpose: 'series-analytics-v1',
        ownerId: user.sub,
        anchorId: id.toLowerCase(),
        snapshotDigest: snapshot.digest,
        ...(snapshot.scope && {
          selectedScope: {
            meetingIds: snapshot.meetings.map(({ id }) => id),
            excludedMeetingIds: snapshot.scope.excludedMeetingIds,
          },
        }),
        routes: {
          embedding: {
            selection: embeddingSelection,
            fingerprint: embedding.route.fingerprint,
          },
          generative: {
            selection: generativeSelection,
            fingerprint: generation.route.fingerprint,
          },
        },
        expiresAt,
      };
      return {
        previewToken: routes.encryptPreview(proof),
        expiresAt: new Date(expiresAt).toISOString(),
        meetingCount: snapshot.meetings.length,
        cardCount,
        ...meetingRange(snapshot.meetings),
        coverage: meetingCoverage(
          snapshot.meetings,
          Boolean(snapshot.scope?.excludedMeetingIds.length),
          true,
        ),
        stages: {
          embedding: await stage(
            'embedding',
            embedding,
            embeddingSelection,
            missing,
            cardCount,
          ),
          generative: await stage(
            'generative',
            generation,
            generativeSelection,
            null,
            Math.min(
              Math.floor(cardCount / 2),
              ANALYTICS_JOB_SEND_LIMITS.generative,
            ),
          ),
        },
      };
    });
  }

  @Post('runs')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  confirm(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.run(request, id, async (db, user, _seriesId, routes) => {
      strictInput(input, ['commandId', 'previewToken', 'consent']);
      const consent = input.consent;
      strictInput(consent, ['embedding', 'generative']);
      if (
        consent.embedding !== true ||
        consent.generative !== true ||
        typeof input.commandId !== 'string'
      )
        throw new InputError();
      let proof: PreviewProof;
      try {
        proof = routes.decryptPreview<PreviewProof>(input.previewToken);
        if (
          proof.purpose !== 'series-analytics-v1' ||
          proof.ownerId !== user.sub ||
          proof.anchorId !== id.toLowerCase() ||
          !Number.isSafeInteger(proof.expiresAt) ||
          proof.expiresAt <= Date.now()
        )
          throw new Error();
      } catch {
        throw new AnalyticsJobError('ANALYTICS_PREVIEW_INVALID');
      }
      return publicJob(
        await this.jobs.submitOn(db, {
          anchorId: id,
          ownerId: user.sub,
          commandId: input.commandId,
          expectedSnapshotDigest: proof.snapshotDigest,
          selectedScope: proof.selectedScope,
          routes: proof.routes,
        }),
      );
    });
  }

  @Post('runs/:jobId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cancel(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('jobId') jobId: string,
  ) {
    return this.run(request, id, async (db, user, seriesId) => {
      uuid(jobId, 'jobId');
      return publicJob(await this.jobs.cancelOn(db, seriesId, jobId, user.sub));
    });
  }

  @Delete('report/:generationId')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  deleteReport(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('generationId') generationId: string,
  ) {
    return this.run(request, id, async (db, user, seriesId) => {
      uuid(generationId, 'generationId');
      await this.jobs.deleteReportOn(db, seriesId, id, user.sub, generationId);
    });
  }

  @Get('export')
  @Header('Cache-Control', 'private, no-store')
  async export(
    @Req() request: Request,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const document = await this.run(
      request,
      id,
      async (db, user, seriesId) => {
        const { report, staleReasons } = await this.jobs.readOn(
          db,
          seriesId,
          user.sub,
        );
        if (!report) throw new AnalyticsJobError('ANALYTICS_REPORT_NOT_FOUND');
        const escape = (text: string) =>
          text.replace(/[\\#*_[\]<>|~\x60!]/g, '\\$&');
        return (
          [
            '# Analytics',
            report.generatedAt.toISOString(),
            'Meetings: ' +
              report.manifest.length +
              ' · Cards: ' +
              report.cardCount,
            ...(staleReasons.includes('new_meetings')
              ? ['New meetings are available.']
              : []),
            ...(staleReasons.includes('source_content_changed')
              ? ['Source cards were changed.']
              : []),
            ...(report.document.topics.length === 0
              ? ['No recurring topics were found.']
              : []),
            ...report.document.topics.flatMap(
              ({
                title,
                observation,
                meetings,
                status,
                resolvedAt,
                observationStale,
              }) => [
                '## ' + escape(title || 'Untitled topic'),
                ...(status === 'resolved' && resolvedAt
                  ? ['Resolved: ' + resolvedAt]
                  : []),
                ...(status === 'open' ? ['Open'] : []),
                ...(observationStale
                  ? ['The observation may be out of date.']
                  : []),
                ...(observation ? [escape(observation)] : []),
                meetings
                  .map(
                    ({ order, cardCount }) => '#' + order + ' · ' + cardCount,
                  )
                  .join(', '),
              ],
            ),
          ].join('\n\n') + '\n'
        );
      },
      true,
    );
    response.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="series-analytics.md"',
    );
    return document;
  }
}
