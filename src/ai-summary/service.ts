import {
  assertActiveBoard,
  assertGuestBoardUnexpired,
  expiredGuestBoardSql,
  assertLifecycleGeneration,
  lifecycleGeneration,
} from '../boards/trash/board-lifecycle';
import { SUMMARY_PROMPT_VERSION } from './adapters';
import {
  presentSummary,
  withinTextLimit,
  parseSummaryEditV2,
  sourceFormat,
  sourceSchema,
  type SourceFormat,
} from './document';
import {
  Inject,
  Injectable,
  Optional,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { PoolClient } from 'pg';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { AuthUser } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import type { BoardRow } from '../boards/boards.types';
import {
  validateCommand,
  validateUnseen,
  type CommandInput,
} from '../boards/board-command.types';
import { InputError, object, uuid } from '../common/runtime-validation';
import {
  validateSavedProviderOverride,
  DISABLED_AI_SUMMARY,
} from '../../scripts/ai-summary-config.cjs';
import { DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA } from '../development/flags';
import { AnalyticsVectorCapability } from '../ai-analytics/capability';
import { createAnalyticsRouteResolvers } from '../ai-analytics/route-policy';
import { AiCrypto } from './crypto';
import { AiSummaryRepository } from './repository';
import { RouteResolver, profileAad, jobAad } from './route';
import {
  assertProfileKeyCanBeKept,
  NamedProfiles,
  routeSelection,
  savedNamedProfile,
} from './named-profiles';
import {
  ProfileSharing,
  sharingId,
  sharingOperation,
  SUMMARY_SHARING,
} from './profile-sharing';
import { Quota } from './quota';
import { captureContext } from './context';
import { localDay } from './clock';
import { AiSummaryError, safeOutcomeCode, AI_ERROR_STATUS } from './errors';
import {
  AI_PROTOCOL,
  type AiRouteSelection,
  type AiProfileType,
  type ProfileRow,
  type QuotaPolicy,
  type JobRow,
  type ResultRow,
  type DeleteResultInput,
  type DeleteResultReply,
} from './types';

type PreviewClaims = {
  actor: string;
  board: string;
  commandId: string;
  issuedAt: number;
  digest: string;
  route: string;
  policy: QuotaPolicy;
  expires: number;
  v: 1;
  lifecycleGeneration?: string;
  selection?: AiRouteSelection;
  savedResultIdentity?: {
    generationId: string;
    contentRevision: string;
  } | null;
};
type ReceiptBase = {
  issued_at: string;
  fingerprint: string;
  expires_at: Date;
  commit_revision: string;
  changed: boolean;
  lifecycle_generation?: string | null;
  result_lifecycle_generation?: string | null;
};
type JobReceipt = ReceiptBase & {
  operation: 'ai:enqueue' | 'ai:cancel';
  refs: { jobId: string; boardId: string };
};
type DeleteReceipt = ReceiptBase & {
  operation: 'ai:delete_result';
  refs: { generationId: string; boardId: string };
};
type EditOperation =
  | 'ai:edit_result'
  | 'ai:revert_result'
  | 'ai:confirm_result_freshness';
type EditReceipt = ReceiptBase & {
  operation: EditOperation;
  refs: { generationId: string; contentRevision: string; boardId: string };
};
type Receipt = JobReceipt | DeleteReceipt | EditReceipt;
type ReceiptFor<Operation extends Receipt['operation']> =
  Operation extends 'ai:delete_result'
    ? DeleteReceipt
    : Operation extends EditOperation
      ? EditReceipt
      : JobReceipt;
export function strictInput(
  value: unknown,
  keys: string[],
): asserts value is Record<string, unknown> {
  object(value);
  if (Object.keys(value).some((k) => !keys.includes(k))) throw new InputError();
}
export function commandInput(
  value: unknown,
  extras: string[] = [],
): CommandInput & Record<string, unknown> {
  strictInput(value, [
    'commandId',
    'issuedAt',
    'expectedLifecycleGeneration',
    ...extras,
  ]);
  const input = value as CommandInput & Record<string, unknown>;
  validateCommand(input);
  return input;
}
function revision(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value))
    throw new InputError();
}

@Injectable()
export class AiSummaryService implements OnApplicationBootstrap {
  readonly crypto: AiCrypto;
  readonly routes: RouteResolver;
  readonly profiles: NamedProfiles;
  readonly sharing: ProfileSharing;
  readonly quota: Quota;
  private sweepCursor = '00000000-0000-0000-0000-000000000000';
  private sweeping = false;
  constructor(
    readonly repo: AiSummaryRepository,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) readonly config: AppConfig,
    @Optional() analyticsCapability?: AnalyticsVectorCapability,
  ) {
    this.crypto = new AiCrypto(config.ai?.summary ?? DISABLED_AI_SUMMARY);
    this.routes = new RouteResolver(config, this.crypto);
    const analyticsRoutes = createAnalyticsRouteResolvers(config);
    const personalAnalyticsRoute = (type: AiProfileType) =>
      analyticsCapability?.storageReady && this.crypto.available
        ? (analyticsRoutes?.[type] ?? null)
        : null;
    this.profiles = new NamedProfiles(
      repo,
      sessions,
      this.routes,
      personalAnalyticsRoute,
    );
    this.sharing = new ProfileSharing(
      repo,
      sessions,
      this.routes,
      personalAnalyticsRoute,
    );
    this.quota = new Quota(
      repo,
      config.app.displayTimeZone,
      (config.ai?.summary ?? DISABLED_AI_SUMMARY).quotas.systemDailyLimit,
    );
  }
  async onApplicationBootstrap() {
    // Each pass is bounded; startup completes one full sweep before listen.
    while ((await this.sweep()) === 100) {
      /* next board page */
    }
  }
  @Cron('*/30 * * * * *')
  async periodic() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      await this.sweep();
    } catch {
      console.warn('[ai-summary] Reconciliation deferred');
    } finally {
      this.sweeping = false;
    }
  }
  async sweep() {
    const rows = (
      await this.repo.pool.query<{ board_id: string }>(
        `SELECT board_id FROM ai_summary_jobs
      WHERE terminal_at IS NULL AND board_id>$1
        AND EXISTS(SELECT 1 FROM boards b WHERE b.id=board_id AND NOT ${expiredGuestBoardSql()})
      ORDER BY board_id LIMIT 100`,
        [this.sweepCursor],
      )
    ).rows;
    for (const row of rows) {
      try {
        await this.repo.transaction(async (db) => {
          const board = await this.repo.board(db, row.board_id, true);
          if (board) {
            await assertGuestBoardUnexpired(db, board);
            await this.reconcile(db, board);
          }
        });
      } catch {
        console.warn('[ai-summary] Board reconciliation deferred');
      }
    }
    this.sweepCursor =
      rows.length === 100
        ? rows[rows.length - 1].board_id
        : '00000000-0000-0000-0000-000000000000';
    await this.repo.pool.query(`DELETE FROM ai_summary_jobs j WHERE j.id IN
      (SELECT old.id FROM ai_summary_jobs old WHERE old.terminal_at<clock_timestamp()-interval '30 days'
       AND EXISTS(SELECT 1 FROM boards b WHERE b.id=old.board_id AND NOT ${expiredGuestBoardSql()})
       AND EXISTS(SELECT 1 FROM ai_summary_jobs newer WHERE newer.board_id=old.board_id AND newer.enqueue_revision>old.enqueue_revision)
       ORDER BY old.terminal_at LIMIT 100)`);
    return rows.length;
  }
  async reconcile(db: PoolClient, board: BoardRow): Promise<JobRow | null> {
    const peek = (
      await db.query<{ owner_id: string; selected_source: string | null }>(
        `SELECT owner_id,route_snapshot->'selection'->>'source' AS selected_source
         FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL`,
        [board.id],
      )
    ).rows[0];
    if (!peek) return null;
    const profile =
      peek.selected_source === 'shared'
        ? null
        : await this.repo.profile(db, peek.owner_id);
    const job = await this.repo.job(db, board.id);
    if (!job) return null;
    const now = await this.repo.clock.now(db);
    const times = (
      await db.query<{ expired: boolean; lease_expired: boolean }>(
        `SELECT deadline_at<=$2::timestamptz AS expired,
      lease_until IS NOT NULL AND lease_until<=$2::timestamptz AS lease_expired FROM ai_summary_jobs WHERE id=$1`,
        [job.id, now],
      )
    ).rows[0];
    let reason: string | null = null;
    if (
      board.trashed_at != null ||
      (job.board_lifecycle_generation ?? '0') !== lifecycleGeneration(board)
    )
      reason = 'AI_DELETED';
    else if (times.expired) reason = 'AI_JOB_EXPIRED';
    else if ((await this.repo.owner(db, board.id)) !== job.owner_id)
      reason = 'AI_OWNER_CHANGED';
    else if (board.phase !== 'closed') reason = 'AI_NOT_CLOSED';
    else if (!this.routes.settings.enabled) reason = 'AI_DISABLED';
    else {
      try {
        const selection = job.route_snapshot?.selection;
        // A running explicit profile attempt already committed intent. Profile
        // changes and revocations close subsequent sends.
        if (
          !(
            job.state === 'running' &&
            (selection?.source === 'profile' || selection?.source === 'shared')
          )
        ) {
          const current = (
            await this.chosenRoute(db, job.owner_id, profile, selection)
          ).route;
          if (current.fingerprint !== job.route_fingerprint)
            reason = 'AI_ROUTE_CHANGED';
        }
        if (
          job.credential_envelope &&
          !this.routes.settings.encryption?.keys[job.credential_envelope.keyId]
        )
          reason = 'AI_CREDENTIAL_UNAVAILABLE';
      } catch (error) {
        reason =
          error instanceof Error && error.message === 'AI_SHARING_UNAVAILABLE'
            ? error.message
            : error instanceof Error &&
                [
                  'AI_MODEL_REQUIRED',
                  'AI_PROFILE_NOT_FOUND',
                  'AI_PROFILE_TYPE_MISMATCH',
                ].includes(error.message)
              ? 'AI_ROUTE_CHANGED'
              : 'AI_CREDENTIAL_UNAVAILABLE';
      }
    }
    if (!reason && times.lease_expired && job.state === 'running')
      reason = 'AI_DELIVERY_UNKNOWN';
    if (reason) {
      await this.repo.terminal(
        db,
        board,
        job,
        reason === 'AI_DELETED'
          ? 'stopped'
          : reason === 'AI_JOB_EXPIRED'
            ? 'expired'
            : 'failed',
        reason,
      );
      return null;
    }
    if (times.lease_expired && job.state === 'waiting') {
      await db.query(
        'UPDATE ai_summary_jobs SET lease_owner=NULL,lease_until=NULL,fence=fence+1 WHERE id=$1',
        [job.id],
      );
      job.lease_owner = null;
      job.lease_until = null;
      job.fence = (BigInt(job.fence) + 1n).toString();
    }
    return job;
  }
  private async chosenRoute(
    db: PoolClient,
    actor: string,
    legacy: ProfileRow | null,
    selection?: AiRouteSelection,
    withSecrets = false,
    sharingMode: 'preview' | 'reserve' | 'intent' | 'recheck' = 'recheck',
  ) {
    const shared =
      selection?.source === 'shared'
        ? await this.sharing.resolve(
            db,
            actor,
            SUMMARY_SHARING,
            selection.grantId,
            sharingMode,
          )
        : null;
    const named =
      selection?.source === 'profile'
        ? await savedNamedProfile(db, actor, selection.profileId)
        : (shared?.profile ?? null);
    if (named && named.type !== 'generative')
      throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
    const resolved = this.routes.resolve(
      shared?.profile.user_id ?? actor,
      selection ? named : legacy,
      withSecrets,
    );
    if (selection) {
      resolved.route.selection = selection;
      resolved.route.fingerprint = this.crypto.privateHmac({
        selection,
        fingerprint: resolved.route.fingerprint,
      });
    }
    return {
      ...resolved,
      ...(named
        ? { profileName: named.name, profileRevision: named.profile_revision }
        : {}),
      ...(shared
        ? {
            profileOwnerName: shared.profileOwnerName,
            remaining: shared.remaining,
          }
        : {}),
    };
  }
  async sharedSendFailure(db: PoolClient, job: JobRow) {
    const selection = job.route_snapshot.selection;
    if (selection?.source !== 'shared') return null;
    try {
      const { route } = await this.chosenRoute(
        db,
        job.owner_id,
        null,
        selection,
        false,
        'intent',
      );
      return route.fingerprint === job.route_fingerprint
        ? null
        : 'AI_ROUTE_CHANGED';
    } catch (error) {
      if (!(error instanceof AiSummaryError)) throw error;
      return error.message === 'AI_SHARING_UNAVAILABLE'
        ? error.message
        : 'AI_ROUTE_CHANGED';
    }
  }
  private async board(
    db: PoolClient,
    id: string,
    user: AuthUser,
    owner = false,
  ) {
    const board = await this.repo.board(db, id);
    assertActiveBoard(board);
    await assertGuestBoardUnexpired(db, board);
    const role = await this.repo.role(db, board, user.sub);
    if (!role) throw new Error('ACCESS_DENIED');
    if (owner && role !== 'owner')
      throw new AiSummaryError('AI_OWNER_REQUIRED');
    return { board, role };
  }
  sharingRecipients(user: AuthUser, id: string) {
    id = sharingId(id, 'boardId');
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      this.enabled(board, user);
      const { rows } = await db.query<{ id: string; name: string }>(
        `SELECT u.id,u.name FROM board_members m JOIN users u ON u.id=m.user_id
         WHERE m.board_id=$1 AND u.id<>$2 AND u.type<>'guest'
           AND CASE WHEN $3::boolean THEN m.role IS NOT NULL ELSE m.qualified_at IS NOT NULL END
         ORDER BY u.name,u.id`,
        [id, user.sub, !!board.password_hash],
      );
      return { recipients: rows };
    });
  }
  requestSharing(user: AuthUser, id: string, raw: unknown) {
    id = sharingId(id, 'boardId');
    strictInput(raw, ['profileOwnerId', 'operation']);
    const profileOwnerId = sharingId(raw.profileOwnerId, 'profileOwnerId');
    const operation = sharingOperation(raw.operation);
    if (operation.operation !== 'summary')
      throw new InputError('VALIDATION_ERROR', 'operation');
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      this.enabled(board, user);
      return this.sharing.request(db, user, operation, profileOwnerId);
    });
  }
  private enabled(board: BoardRow, user: AuthUser) {
    if (board.phase !== 'closed') throw new AiSummaryError('AI_NOT_CLOSED');
    if (board.is_guest || user.type === 'guest')
      throw new AiSummaryError('AI_GUEST_FORBIDDEN');
    if (!this.routes.settings.enabled) throw new AiSummaryError('AI_DISABLED');
    if (!this.crypto.available)
      throw new AiSummaryError('AI_CRYPTO_UNAVAILABLE');
  }
  private async assertHasCards(db: PoolClient, boardId: string) {
    if (
      !(
        await db.query(
          `SELECT 1 FROM column_cards c JOIN board_columns col ON col.id=c.column_id
         WHERE col.board_id=$1 LIMIT 1`,
          [boardId],
        )
      ).rowCount
    )
      throw new AiSummaryError('AI_EMPTY_BOARD');
  }
  policy(source: 'server_default' | 'user_override'): QuotaPolicy {
    return source === 'user_override'
      ? 'personal_exempt'
      : DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA
        ? 'dev_bypass'
        : 'system_daily';
  }
  private async receipt<Operation extends Receipt['operation']>(
    db: PoolClient,
    user: AuthUser,
    board: string,
    operation: Operation,
    input: CommandInput,
    fingerprint: string,
  ): Promise<ReceiptFor<Operation> | null> {
    const row = (
      await db.query<Receipt>(
        `SELECT * FROM board_command_receipts WHERE actor_id=$1 AND scope=$2 AND operation IN ('ai:enqueue','ai:cancel','ai:delete_result','ai:edit_result','ai:revert_result','ai:confirm_result_freshness') AND command_id=$3`,
        [user.sub, board, input.commandId],
      )
    ).rows[0];
    if (row) {
      if (
        row.operation !== operation ||
        row.fingerprint !== fingerprint ||
        Number(row.issued_at) !== input.issuedAt
      )
        throw new Error('COMMAND_ID_REUSED');
      if (
        row.expires_at.getTime() <=
        new Date(await this.repo.clock.now(db)).getTime()
      )
        throw new Error('COMMAND_EXPIRED');
      // Operation equality above binds the reference shape to this command.
      return row as ReceiptFor<Operation>;
    }
    validateUnseen(input, new Date(await this.repo.clock.now(db)).getTime());
    const count = (
      await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM board_command_receipts WHERE actor_id=$1 AND scope=$2 AND expires_at>clock_timestamp()`,
        [user.sub, board],
      )
    ).rows[0].count;
    if (count >= 10000) throw new Error('COMMAND_CAPACITY');
    return null;
  }
  private async record(
    db: PoolClient,
    user: AuthUser,
    board: BoardRow,
    op: string,
    input: CommandInput,
    fingerprint: string,
    refs:
      | { jobId: string }
      | { generationId: string; contentRevision?: string },
    changed = true,
  ) {
    const acceptedAt = await this.repo.clock.now(db);
    await db.query(
      `INSERT INTO board_command_receipts(actor_id,scope,operation,command_id,issued_at,fingerprint,board_id,commit_revision,changed,refs,accepted_at,expires_at,lifecycle_generation,result_lifecycle_generation)
      VALUES($1,$2::text,$3,$4,$5,$6,$2::uuid,$7,$8,$9,$10::timestamptz,$10::timestamptz+interval '24 hours',$11,$11)`,
      [
        user.sub,
        board.id,
        op,
        input.commandId,
        input.issuedAt,
        fingerprint,
        board.commit_revision,
        changed,
        JSON.stringify({ boardId: board.id, ...refs }),
        acceptedAt,
        lifecycleGeneration(board),
      ],
    );
  }
  private async snapshot(
    db: PoolClient,
    board: BoardRow,
    user: AuthUser,
    role: string,
    includeRouteOptions = false,
  ) {
    const active = (
      await db.query<
        Pick<
          JobRow,
          | 'id'
          | 'state'
          | 'created_at'
          | 'deadline_at'
          | 'next_attempt_at'
          | 'first_attempt_intent_at'
        >
      >(
        'SELECT id,state,created_at,deadline_at,next_attempt_at,first_attempt_intent_at FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL',
        [board.id],
      )
    ).rows[0];
    const saved = (
      await db.query<ResultRow>(
        'SELECT * FROM board_ai_summaries WHERE board_id=$1',
        [board.id],
      )
    ).rows[0];
    const currentSourceDigest = saved
      ? await this.currentSourceDigest(db, board.id)
      : null;
    let state: 'complete' | 'stale' = 'stale';
    if (
      saved &&
      (saved.confirmed_source_digest != null ||
        saved.digest_version === 'cards-counts-v2') &&
      currentSourceDigest !== null &&
      currentSourceDigest ===
        (saved.confirmed_source_digest ?? saved.source_digest)
    )
      state = 'complete';
    const isOwner = role === 'owner';
    let ownerQuota: ReturnType<AiSummaryService['quotaState']> | undefined;
    let canGenerate = false;
    let unavailableReason: string | null = null;
    let boardUnavailableReason: string | null = null;
    let boardReady = false;
    if (isOwner) {
      try {
        this.enabled(board, user);
        if (active) throw new AiSummaryError('AI_GENERATION_ACTIVE');
        await this.assertHasCards(db, board.id);
        boardReady = true;
        const p = await this.repo.profile(db, user.sub, false);
        const r = this.routes.resolve(user.sub, p).route;
        const q = await this.quota.inspect(db, user.sub, this.policy(r.source));
        ownerQuota = this.quotaState(q);
        if (!q.available) throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED');
        canGenerate = true;
      } catch (error) {
        unavailableReason =
          error instanceof Error &&
          Object.hasOwn(AI_ERROR_STATUS, error.message)
            ? error.message
            : 'AI_UNAVAILABLE';
        if (!boardReady) boardUnavailableReason = unavailableReason;
      }
    } else unavailableReason = 'AI_OWNER_REQUIRED';
    const routeOptions =
      isOwner && includeRouteOptions && user.type !== 'guest' && !board.is_guest
        ? await this.routeOptions(db, user, boardUnavailableReason, ownerQuota)
        : undefined;
    const latest = isOwner
      ? (
          await db.query<
            Pick<JobRow, 'id' | 'state' | 'terminal_at' | 'outcome_code'>
          >(
            'SELECT id,state,terminal_at,outcome_code FROM ai_summary_jobs WHERE board_id=$1 ORDER BY enqueue_revision DESC LIMIT 1',
            [board.id],
          )
        ).rows[0]
      : undefined;
    return {
      protocol: AI_PROTOCOL,
      boardId: board.id,
      revision: board.commit_revision,
      lifecycleGeneration: lifecycleGeneration(board),
      ...(isOwner
        ? { freshnessConfirmationVersion: 1, currentSourceDigest }
        : {}),
      ...(routeOptions ? { routeOptions } : {}),
      status: active
        ? active.state === 'waiting'
          ? 'queued'
          : 'pending'
        : saved
          ? state
          : null,
      activeJob: active
        ? {
            id: active.id,
            status: active.state === 'waiting' ? 'queued' : 'pending',
            createdAt: active.created_at,
            deadlineAt: active.deadline_at,
            ...(active.state === 'retry_wait'
              ? {
                  nextAttemptAt: active.next_attempt_at,
                  waitReason: 'provider_backoff',
                }
              : {}),
          }
        : null,
      savedResult: saved
        ? {
            generationId: saved.generation_id,
            state,
            generatedAt: saved.generated_at,
            ...presentSummary(
              saved.edited_text ?? saved.text,
              saved.edited_result_schema_version ?? saved.result_schema_version,
            ),
            contentRevision: saved.content_revision,
            edited: saved.edited_text !== null,
            editedAt: saved.edited_at,
            ...(isOwner
              ? { provider: saved.provider, model: saved.model }
              : {}),
          }
        : null,
      capabilities: {
        canRequestSharedProfile:
          isOwner &&
          board.phase === 'closed' &&
          !board.is_guest &&
          user.type !== 'guest' &&
          this.routes.settings.enabled &&
          this.crypto.available,
        canConfirmFreshness: !!(
          isOwner &&
          saved &&
          state === 'stale' &&
          currentSourceDigest &&
          !active &&
          !board.is_guest &&
          user.type !== 'guest'
        ),
        canEditResult: !!(
          isOwner &&
          saved &&
          !active &&
          !board.is_guest &&
          user.type !== 'guest'
        ),
        canRevertResult: !!(
          isOwner &&
          saved &&
          (saved.edited_text !== null ||
            saved.confirmed_source_digest !== null) &&
          !active &&
          !board.is_guest &&
          user.type !== 'guest'
        ),
        canGenerate,
        canDeleteResult: !!(
          isOwner &&
          saved &&
          !active &&
          !board.is_guest &&
          user.type !== 'guest'
        ),
        canCancel: !!(
          isOwner &&
          active &&
          active.first_attempt_intent_at === null
        ),
        reopenBlocked: !!active,
        unavailableReason,
      },
      ...(isOwner && ownerQuota ? { quota: ownerQuota } : {}),
      ...(latest?.terminal_at && latest.state !== 'succeeded'
        ? {
            lastJobOutcome: {
              jobId: latest.id,
              outcome: latest.state,
              errorCode: safeOutcomeCode(
                latest.outcome_code ?? 'AI_GENERATION_FAILED',
              ),
              finishedAt: latest.terminal_at,
              retryAllowed: canGenerate,
              ...(!canGenerate
                ? { retryUnavailableReason: unavailableReason }
                : {}),
            },
          }
        : {}),
    };
  }
  private async routeOptions(
    db: PoolClient,
    user: AuthUser,
    unavailableReason: string | null,
    previousQuota: ReturnType<AiSummaryService['quotaState']> | undefined,
  ) {
    if (unavailableReason)
      return {
        system: { route: null, errorCode: null },
        profiles: [],
        sharedProfiles: [],
        defaultProfileId: null,
        unavailableReason,
      };
    const profiles = await this.profiles.list(db, user.sub, 'generative');
    let route: ReturnType<RouteResolver['publicRoute']> | null = null;
    let errorCode: string | null = null;
    let quota: ReturnType<AiSummaryService['quotaState']> | undefined;
    try {
      route = this.routes.publicRoute(
        this.routes.resolve(user.sub, null).route,
      );
      const policy = this.policy('server_default');
      quota =
        previousQuota?.kind === policy
          ? previousQuota
          : this.quotaState(await this.quota.inspect(db, user.sub, policy));
      if (!quota.available) errorCode = 'AI_DAILY_QUOTA_EXCEEDED';
    } catch (error) {
      errorCode =
        error instanceof AiSummaryError ? error.message : 'AI_UNAVAILABLE';
    }
    return {
      system: { route, errorCode, ...(quota ? { quota } : {}) },
      profiles,
      sharedProfiles: await this.sharing.options(db, user.sub, SUMMARY_SHARING),
      defaultProfileId:
        profiles.find((profile) => profile.isDefault)?.id ?? null,
      unavailableReason,
    };
  }
  read(user: AuthUser, id: string) {
    uuid(id, 'boardId');
    id = id.toLowerCase();
    return this.sessions.read(user, async (db) => {
      const { board, role } = await this.board(db, id, user);
      await this.reconcile(db, board);
      return this.snapshot(db, board, user, role, true);
    });
  }
  preview(user: AuthUser, id: string, raw: unknown) {
    const input = commandInput(raw, ['selection']);
    const selection = routeSelection(input.selection);
    uuid(id, 'boardId');
    id = id.toLowerCase();
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
      await this.reconcile(db, board);
      this.enabled(board, user);
      validateUnseen(input, new Date(await this.repo.clock.now(db)).getTime());
      if (await this.repo.job(db, id))
        throw new AiSummaryError('AI_GENERATION_ACTIVE');
      await this.assertHasCards(db, id);
      const profile =
        selection?.source === 'shared'
          ? null
          : await this.repo.profile(db, user.sub);
      const {
        route,
        profileName,
        profileRevision,
        profileOwnerName,
        remaining,
      } = await this.chosenRoute(
        db,
        user.sub,
        profile,
        selection,
        false,
        'preview',
      );
      const context = await captureContext(db, id);
      const policy = this.policy(route.source);
      const q = await this.quota.inspect(db, user.sub, policy);
      if (!q.available)
        throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED', {
          nextAvailableAt: q.nextAvailableAt,
          timeZone: this.config.app.displayTimeZone,
        });
      const now = await this.repo.clock.now(db);
      validateUnseen(input, new Date(now).getTime());
      const expires = Math.min(
        new Date(now).getTime() + 300000,
        input.issuedAt + 600000,
      );
      const claims: PreviewClaims = {
        v: 1,
        actor: user.sub,
        board: id,
        lifecycleGeneration: lifecycleGeneration(board),
        savedResultIdentity: await this.savedIdentity(db, board.id),
        commandId: input.commandId,
        issuedAt: input.issuedAt,
        digest: context.digest,
        route: route.fingerprint,
        ...(selection ? { selection } : {}),
        policy,
        expires,
      };
      const quota = this.quotaState(q);
      return {
        protocol: AI_PROTOCOL,
        boardId: id,
        revision: board.commit_revision,
        lifecycleGeneration: lifecycleGeneration(board),
        ...input,
        ...(selection ? { selection } : {}),
        ...(profileName !== undefined ? { profileName, profileRevision } : {}),
        ...(profileOwnerName !== undefined
          ? { profileOwnerName, remaining }
          : {}),
        previewToken: this.crypto.encryptPreview(claims),
        expiresAt: new Date(expires).toISOString(),
        route: this.routes.publicRoute(route),
        contextScope: 'cards-counts-v2',
        contextBytes: context.bytes,
        quota,
        limits: route.limits,
        warnings: [
          'external_recipient',
          'card_text_may_contain_personal_data',
          'quota_or_provider_cost',
        ],
        consentVersion: 1,
      };
    });
  }
  private quotaState(q: Awaited<ReturnType<Quota['inspect']>>) {
    return {
      kind: q.kind,
      available: q.available,
      ...(q.timeZone
        ? {
            timeZone: q.timeZone,
            localDate: q.localDate,
            nextAvailableAt: q.nextAvailableAt,
            limit: q.limit,
            used: q.used,
            remaining: q.remaining,
          }
        : {}),
    };
  }
  private previewClaims(
    user: AuthUser,
    board: BoardRow,
    input: CommandInput & Record<string, unknown>,
  ) {
    let claims: PreviewClaims;
    try {
      claims = this.crypto.decryptPreview<PreviewClaims>(input.previewToken);
    } catch {
      return null;
    }
    if (
      !claims ||
      typeof claims !== 'object' ||
      claims.v !== 1 ||
      claims.actor !== user.sub ||
      claims.board !== board.id ||
      (claims.lifecycleGeneration ?? '0') !== lifecycleGeneration(board) ||
      claims.commandId !== input.commandId ||
      claims.issuedAt !== input.issuedAt ||
      input.confirmed !== true
    )
      return null;
    return claims;
  }
  private async confirm(
    db: PoolClient,
    board: BoardRow,
    input: CommandInput,
    c: PreviewClaims,
    digest: string,
    route: string,
    policy: QuotaPolicy,
  ) {
    const now = await this.repo.clock.now(db);
    const identity = await this.savedIdentity(db, board.id);
    const legacyOverlay =
      c.savedResultIdentity === undefined &&
      (
        await db.query(
          'SELECT 1 FROM board_ai_summaries WHERE board_id=$1 AND edited_text IS NOT NULL',
          [board.id],
        )
      ).rowCount;
    if (
      legacyOverlay ||
      (c.savedResultIdentity !== undefined &&
        (c.savedResultIdentity?.generationId !== identity?.generationId ||
          c.savedResultIdentity?.contentRevision !==
            identity?.contentRevision ||
          (c.savedResultIdentity === null) !== (identity === null))) ||
      !Number.isSafeInteger(c.expires) ||
      c.expires > input.issuedAt + 600000 ||
      c.digest !== digest ||
      c.route !== route ||
      c.policy !== policy ||
      new Date(now).getTime() >= c.expires
    )
      throw new AiSummaryError('AI_CONFIRMATION_CHANGED');
    validateUnseen(input, new Date(now).getTime());
  }
  enqueue(user: AuthUser, id: string, raw: unknown) {
    const input = commandInput(raw, ['previewToken', 'confirmed']);
    uuid(id, 'boardId');
    id = id.toLowerCase();
    if (
      typeof input.previewToken !== 'string' ||
      input.previewToken.length > 8192
    )
      throw new InputError();
    const op = 'ai:enqueue',
      fingerprint = this.sessions.fingerprint(op, { boardId: id, ...input });
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
      const existing = await this.receipt(db, user, id, op, input, fingerprint);
      await this.reconcile(db, board);
      if (existing)
        return this.reply(
          db,
          board,
          user,
          input,
          existing.refs.jobId,
          true,
          existing.commit_revision,
          existing.changed,
        );
      this.enabled(board, user);
      if (await this.repo.job(db, id))
        throw new AiSummaryError('AI_GENERATION_ACTIVE');
      await this.assertHasCards(db, id);
      const claims = this.previewClaims(user, board, input);
      const profile =
        claims?.selection?.source === 'shared'
          ? null
          : await this.repo.profile(db, user.sub);
      const { route, credentials } = await this.chosenRoute(
        db,
        user.sub,
        profile,
        claims?.selection,
        true,
        'reserve',
      );
      const policy = this.policy(route.source);
      const context = await captureContext(db, id);
      // Requests without trusted route metadata retain the legacy order:
      // an unusable route or context is reported before invalid consent.
      if (!claims) throw new AiSummaryError('AI_CONFIRMATION_CHANGED');
      await this.confirm(
        db,
        board,
        input,
        claims,
        context.digest,
        route.fingerprint,
        policy,
      );
      const job = randomUUID(),
        now = await this.repo.clock.now(db);
      const preliminary =
        policy === 'system_daily'
          ? await localDay(db, now, this.config.app.displayTimeZone)
          : null;
      const nextRevision = (BigInt(board.commit_revision) + 1n).toString();
      await db.query(
        `INSERT INTO ai_summary_jobs(id,board_id,owner_id,command_id,enqueue_revision,route_source,quota_policy,
        quota_date,quota_zone,quota_day_start,quota_day_end,route_fingerprint,profile_revision,route_snapshot,input_snapshot,input_digest,credential_envelope,
        prompt_version,created_at,deadline_at,next_attempt_at,board_lifecycle_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$19,$18,$18::timestamptz+interval '24 hours',$18,$20)`,
        [
          job,
          id,
          user.sub,
          input.commandId,
          nextRevision,
          route.source,
          policy,
          preliminary?.localDate ?? null,
          preliminary?.timeZone ?? null,
          preliminary?.start ?? null,
          preliminary?.end ?? null,
          route.fingerprint,
          route.profileRevision,
          JSON.stringify(route),
          context.input,
          context.digest,
          JSON.stringify(
            this.crypto.seal(credentials, jobAad(job, user.sub, route.source)),
          ),
          now,
          SUMMARY_PROMPT_VERSION,
          lifecycleGeneration(board),
        ],
      );
      if (claims.selection?.source === 'shared')
        await this.sharing.reserve(
          db,
          SUMMARY_SHARING,
          claims.selection.grantId,
          job,
        );
      const bounds = await this.quota.reserve(db, user.sub, job, policy);
      await this.confirm(
        db,
        board,
        input,
        claims,
        context.digest,
        route.fingerprint,
        policy,
      );
      const accepted = await this.repo.clock.now(db);
      await db.query(
        `UPDATE ai_summary_jobs SET quota_date=$2,quota_zone=$3,quota_day_start=$4,quota_day_end=$5,
        created_at=$6,deadline_at=$6::timestamptz+interval '24 hours',next_attempt_at=$6 WHERE id=$1`,
        [
          job,
          bounds?.localDate ?? null,
          bounds?.timeZone ?? null,
          bounds?.start ?? null,
          bounds?.end ?? null,
          accepted,
        ],
      );
      await this.repo.bump(db, board, true);
      await this.record(db, user, board, op, input, fingerprint, {
        jobId: job,
      });
      return this.reply(
        db,
        board,
        user,
        input,
        job,
        false,
        board.commit_revision,
        true,
      );
    });
  }
  private async reply(
    db: PoolClient,
    board: BoardRow,
    user: AuthUser,
    input: CommandInput,
    job: string,
    replayed: boolean,
    accepted: string,
    changed: boolean,
  ) {
    return {
      protocol: AI_PROTOCOL,
      ok: true,
      status: changed ? 'applied' : 'noop',
      boardId: board.id,
      revision: board.commit_revision,
      lifecycleGeneration: lifecycleGeneration(board),
      commandId: input.commandId,
      replayed,
      receipt: {
        jobId: job,
        acceptedRevision: accepted,
        status: changed ? 'applied' : 'noop',
      },
      aiSummary: await this.snapshot(db, board, user, 'owner'),
    };
  }
  cancel(user: AuthUser, id: string, jobId: string, raw: unknown) {
    const input = commandInput(raw);
    uuid(id, 'boardId');
    uuid(jobId, 'jobId');
    id = id.toLowerCase();
    jobId = jobId.toLowerCase();
    const op = 'ai:cancel',
      fingerprint = this.sessions.fingerprint(op, {
        boardId: id,
        jobId,
        ...input,
      });
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
      const receipt = await this.receipt(db, user, id, op, input, fingerprint);
      await this.reconcile(db, board);
      if (receipt)
        return this.reply(
          db,
          board,
          user,
          input,
          receipt.refs.jobId,
          true,
          receipt.commit_revision,
          receipt.changed,
        );
      await this.repo.profile(db, user.sub);
      const job = (
        await db.query<JobRow>(
          'SELECT * FROM ai_summary_jobs WHERE id=$1 AND board_id=$2 FOR UPDATE',
          [jobId, id],
        )
      ).rows[0];
      if (!job) throw new AiSummaryError('AI_JOB_NOT_FOUND');
      if (job.first_attempt_intent_at !== null && job.terminal_at === null)
        throw new AiSummaryError('AI_ALREADY_STARTED');
      let changed = false;
      if (job.terminal_at === null)
        changed = await this.repo.terminal(
          db,
          board,
          job,
          'cancelled',
          'AI_CANCELLED',
        );
      await this.record(
        db,
        user,
        board,
        op,
        input,
        fingerprint,
        { jobId },
        changed,
      );
      return this.reply(
        db,
        board,
        user,
        input,
        jobId,
        false,
        board.commit_revision,
        changed,
      );
    });
  }
  lookup(user: AuthUser, id: string, commandId: string) {
    uuid(id, 'boardId');
    id = id.toLowerCase();
    const issuedAt = Number(commandId.split(':')[0]);
    validateCommand({ commandId, issuedAt });
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      const receipt = (
        await db.query<Receipt>(
          `SELECT * FROM board_command_receipts WHERE actor_id=$1 AND scope=$2 AND operation IN ('ai:enqueue','ai:cancel','ai:delete_result','ai:edit_result','ai:revert_result','ai:confirm_result_freshness') AND command_id=$3`,
          [user.sub, id, commandId],
        )
      ).rows[0];
      const sqlNow = new Date(await this.repo.clock.now(db)).getTime();
      if (!receipt) {
        if (sqlNow - issuedAt >= 86400000) throw new Error('COMMAND_EXPIRED');
        throw new AiSummaryError('AI_COMMAND_NOT_FOUND');
      }
      if (
        (receipt.result_lifecycle_generation ?? '0') !==
        lifecycleGeneration(board)
      )
        throw new Error('BOARD_LIFECYCLE_STALE');
      if (receipt.expires_at.getTime() <= sqlNow)
        throw new Error('COMMAND_EXPIRED');
      if (
        receipt.operation === 'ai:edit_result' ||
        receipt.operation === 'ai:revert_result' ||
        receipt.operation === 'ai:confirm_result_freshness'
      ) {
        if (board.is_guest || user.type === 'guest')
          throw new AiSummaryError('AI_GUEST_FORBIDDEN');
        return this.editReply(
          board,
          { commandId, issuedAt },
          receipt.operation,
          receipt.refs,
          true,
          receipt.commit_revision,
          receipt.changed,
        );
      }
      if (receipt.operation === 'ai:delete_result') {
        if (board.is_guest || user.type === 'guest')
          throw new AiSummaryError('AI_GUEST_FORBIDDEN');
        return this.deleteReply(
          board,
          { commandId, issuedAt },
          receipt.refs.generationId,
          true,
          receipt.commit_revision,
          receipt.changed,
        );
      }
      await this.reconcile(db, board);
      if (!('jobId' in receipt.refs)) throw new Error('PROTOCOL_MISMATCH');
      return this.reply(
        db,
        board,
        user,
        { commandId, issuedAt },
        receipt.refs.jobId,
        true,
        receipt.commit_revision,
        receipt.changed,
      );
    });
  }
  private contentRevision(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(value) ||
      BigInt(value) > 9223372036854775807n
    )
      throw new InputError();
  }
  private async savedIdentity(db: PoolClient, id: string) {
    const s = (
      await db.query<{ generation_id: string; content_revision: string }>(
        'SELECT generation_id,content_revision FROM board_ai_summaries WHERE board_id=$1',
        [id],
      )
    ).rows[0];
    return s
      ? { generationId: s.generation_id, contentRevision: s.content_revision }
      : null;
  }
  private async currentSourceDigest(
    db: PoolClient,
    id: string,
  ): Promise<string | null> {
    try {
      return (await captureContext(db, id)).digest;
    } catch {
      return null;
    }
  }
  source(user: AuthUser, id: string) {
    uuid(id, 'boardId');
    id = id.toLowerCase();
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      if (board.is_guest || user.type === 'guest')
        throw new AiSummaryError('AI_GUEST_FORBIDDEN');
      const s = (
        await db.query<ResultRow>(
          'SELECT * FROM board_ai_summaries WHERE board_id=$1',
          [id],
        )
      ).rows[0];
      if (!s) throw new AiSummaryError('AI_RESULT_NOT_FOUND');
      return {
        protocol: AI_PROTOCOL,
        boardId: id,
        revision: board.commit_revision,
        lifecycleGeneration: lifecycleGeneration(board),
        freshnessConfirmationVersion: 1,
        currentSourceDigest: await this.currentSourceDigest(db, id),
        generationId: s.generation_id,
        contentRevision: s.content_revision,
        sourceText: s.edited_text ?? s.text,
        sourceFormat: sourceFormat(
          s.edited_result_schema_version ?? s.result_schema_version,
        ),
        edited: s.edited_text !== null,
        editedAt: s.edited_at,
      };
    });
  }
  editResult(user: AuthUser, id: string, raw: unknown) {
    return this.mutateResult(user, id, raw, 'ai:edit_result');
  }
  revertResult(user: AuthUser, id: string, raw: unknown) {
    return this.mutateResult(user, id, raw, 'ai:revert_result');
  }
  confirmFreshness(user: AuthUser, id: string, raw: unknown) {
    return this.mutateResult(user, id, raw, 'ai:confirm_result_freshness');
  }
  private mutateResult(
    user: AuthUser,
    id: string,
    raw: unknown,
    op: EditOperation,
  ) {
    const input = commandInput(raw, [
      'generationId',
      'expectedContentRevision',
      ...(op !== 'ai:revert_result' ? ['expectedSourceDigest'] : []),
      ...(op === 'ai:edit_result'
        ? ['sourceText', 'sourceFormat']
        : ['confirmed']),
    ]);
    uuid(id, 'boardId');
    uuid(input.generationId, 'generationId');
    id = id.toLowerCase();
    input.generationId = (input.generationId as string).toLowerCase();
    this.contentRevision(input.expectedContentRevision);
    if (typeof input.expectedLifecycleGeneration !== 'string')
      throw new InputError();
    if (op !== 'ai:revert_result') {
      if (input.expectedSourceDigest === undefined)
        throw new AiSummaryError('AI_SOURCE_CHANGED');
      if (
        typeof input.expectedSourceDigest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(input.expectedSourceDigest)
      )
        throw new InputError();
    }
    if (op !== 'ai:edit_result' && input.confirmed !== true)
      throw new InputError();
    if (op === 'ai:edit_result') {
      if (
        typeof input.sourceText !== 'string' ||
        !withinTextLimit(input.sourceText) ||
        !input.sourceText.trim()
      )
        throw new InputError();
      sourceSchema(input.sourceFormat as SourceFormat);
      if (
        input.sourceFormat === 'limited_markdown_edit_v2' &&
        !parseSummaryEditV2(input.sourceText)
      )
        throw new AiSummaryError('AI_DOCUMENT_INVALID');
    }
    const fingerprint = this.sessions.fingerprint(op, {
      boardId: id,
      ...input,
    });
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
      if (board.is_guest || user.type === 'guest')
        throw new AiSummaryError('AI_GUEST_FORBIDDEN');
      const receipt = await this.receipt(db, user, id, op, input, fingerprint);
      if (receipt)
        return this.editReply(
          board,
          input,
          op,
          receipt.refs,
          true,
          receipt.commit_revision,
          receipt.changed,
        );
      if (
        (
          await db.query(
            'SELECT 1 FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL',
            [id],
          )
        ).rowCount
      )
        throw new AiSummaryError('AI_GENERATION_ACTIVE');
      const saved = (
        await db.query<ResultRow>(
          'SELECT * FROM board_ai_summaries WHERE board_id=$1',
          [id],
        )
      ).rows[0];
      if (!saved) throw new AiSummaryError('AI_RESULT_NOT_FOUND');
      if (
        saved.generation_id !== input.generationId ||
        saved.content_revision !== input.expectedContentRevision
      )
        throw new AiSummaryError('AI_RESULT_CHANGED');
      const reverting = op === 'ai:revert_result';
      let digest: string | null = null;
      if (!reverting) {
        digest = (await captureContext(db, id)).digest;
        if (digest !== input.expectedSourceDigest)
          throw new AiSummaryError('AI_SOURCE_CHANGED');
      }
      const overlayChanged =
        op === 'ai:edit_result' &&
        ((saved.edited_text ?? saved.text) !== input.sourceText ||
          sourceFormat(
            saved.edited_result_schema_version ?? saved.result_schema_version,
          ) !== input.sourceFormat);
      const effectiveDigest =
        saved.confirmed_source_digest ??
        (saved.digest_version === 'cards-counts-v2'
          ? saved.source_digest
          : null);
      const confirmationChanged = !reverting && effectiveDigest !== digest;
      const changed = reverting
        ? saved.edited_text !== null || saved.confirmed_source_digest !== null
        : overlayChanged || confirmationChanged;
      let contentRevision = saved.content_revision;
      if (changed) {
        const row = (
          await db.query<{ content_revision: string }>(
            `UPDATE board_ai_summaries SET
              edited_text=CASE WHEN $2 THEN NULL WHEN $3 THEN $4 ELSE edited_text END,
              edited_result_schema_version=CASE WHEN $2 THEN NULL WHEN $3 THEN $5 ELSE edited_result_schema_version END,
              edited_at=CASE WHEN $2 THEN NULL WHEN $3 THEN clock_timestamp() ELSE edited_at END,
              edited_by=CASE WHEN $2 THEN NULL WHEN $3 THEN $6 ELSE edited_by END,
              confirmed_source_digest=$7,content_revision=content_revision+1
              WHERE board_id=$1 RETURNING content_revision`,
            [
              id,
              reverting,
              overlayChanged,
              overlayChanged ? input.sourceText : null,
              overlayChanged
                ? sourceSchema(input.sourceFormat as SourceFormat)
                : null,
              overlayChanged ? user.sub : null,
              digest,
            ],
          )
        ).rows[0];
        contentRevision = row.content_revision;
        await this.repo.bump(db, board);
      }
      const refs = { generationId: saved.generation_id, contentRevision };
      await this.record(db, user, board, op, input, fingerprint, refs, changed);
      return this.editReply(
        board,
        input,
        op,
        refs,
        false,
        board.commit_revision,
        changed,
      );
    });
  }
  private editReply(
    board: BoardRow,
    input: CommandInput,
    op: EditOperation,
    refs: { generationId: string; contentRevision: string },
    replayed: boolean,
    accepted: string,
    changed: boolean,
  ) {
    const status = changed ? ('applied' as const) : ('noop' as const);
    return {
      protocol: AI_PROTOCOL,
      ok: true as const,
      operation: op,
      status,
      boardId: board.id,
      revision: board.commit_revision,
      lifecycleGeneration: lifecycleGeneration(board),
      commandId: input.commandId,
      replayed,
      receipt: {
        generationId: refs.generationId,
        contentRevision: refs.contentRevision,
        acceptedRevision: accepted,
        status,
      },
    };
  }
  deleteResult(user: AuthUser, id: string, raw: unknown) {
    const parsed = commandInput(raw, [
      'generationId',
      'confirmed',
      'expectedContentRevision',
    ]);
    if (parsed.expectedContentRevision !== undefined)
      this.contentRevision(parsed.expectedContentRevision);
    uuid(id, 'boardId');
    uuid(parsed.generationId, 'generationId');
    if (parsed.confirmed !== true)
      throw new InputError('VALIDATION_ERROR', 'confirmed', 'INVALID_VALUE');
    id = id.toLowerCase();
    const input: DeleteResultInput = {
      ...(parsed.expectedLifecycleGeneration === undefined
        ? {}
        : { expectedLifecycleGeneration: parsed.expectedLifecycleGeneration }),
      commandId: parsed.commandId,
      issuedAt: parsed.issuedAt,
      generationId: (parsed.generationId as string).toLowerCase(),
      ...(parsed.expectedContentRevision === undefined
        ? {}
        : {
            expectedContentRevision: parsed.expectedContentRevision,
          }),
      confirmed: true,
    };
    const op = 'ai:delete_result';
    const fingerprint = this.sessions.fingerprint(op, {
      boardId: id,
      ...input,
    });
    return this.sessions.read(user, async (db) => {
      const { board } = await this.board(db, id, user, true);
      assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
      if (board.is_guest || user.type === 'guest')
        throw new AiSummaryError('AI_GUEST_FORBIDDEN');
      const receipt = await this.receipt(db, user, id, op, input, fingerprint);
      if (receipt)
        return this.deleteReply(
          board,
          input,
          receipt.refs.generationId,
          true,
          receipt.commit_revision,
          receipt.changed,
        );
      // Deliberately do not reconcile: deleting an artifact cannot expire a job
      // or refund/consume quota, including when an active job is already overdue.
      if (
        (
          await db.query(
            'SELECT 1 FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL',
            [id],
          )
        ).rowCount
      )
        throw new AiSummaryError('AI_GENERATION_ACTIVE');
      const saved = (
        await db.query<
          Pick<ResultRow, 'generation_id' | 'content_revision' | 'edited_text'>
        >(
          'SELECT generation_id,content_revision,edited_text FROM board_ai_summaries WHERE board_id=$1',
          [id],
        )
      ).rows[0];
      if (
        saved &&
        (saved.generation_id !== input.generationId ||
          (input.expectedContentRevision !== undefined &&
            saved.content_revision !== input.expectedContentRevision) ||
          (input.expectedContentRevision === undefined &&
            saved.edited_text !== null))
      )
        throw new AiSummaryError('AI_RESULT_CHANGED');
      const changed = !!saved;
      if (changed) {
        const removed = await db.query(
          'DELETE FROM board_ai_summaries WHERE board_id=$1 AND generation_id=$2 RETURNING generation_id',
          [id, input.generationId],
        );
        if (removed.rowCount !== 1)
          throw new AiSummaryError('AI_RESULT_CHANGED');
        // Summary maintenance does not extend the board inactivity window.
        await this.repo.bump(db, board);
      }
      await this.record(
        db,
        user,
        board,
        op,
        input,
        fingerprint,
        { generationId: input.generationId },
        changed,
      );
      return this.deleteReply(
        board,
        input,
        input.generationId,
        false,
        board.commit_revision,
        changed,
      );
    });
  }
  private deleteReply(
    board: BoardRow,
    input: CommandInput,
    generationId: string,
    replayed: boolean,
    accepted: string,
    changed: boolean,
  ): DeleteResultReply {
    const status = changed ? 'applied' : 'noop';
    return {
      protocol: AI_PROTOCOL,
      ok: true,
      operation: 'ai:delete_result',
      status,
      boardId: board.id,
      revision: board.commit_revision,
      lifecycleGeneration: lifecycleGeneration(board),
      commandId: input.commandId,
      replayed,
      receipt: { generationId, acceptedRevision: accepted, status },
    };
  }
  profileGet(user: AuthUser) {
    if (user.type === 'guest') throw new Error('GUESTS_FORBIDDEN');
    return this.sessions.read(user, async (db) =>
      this.profileState(user, await this.repo.profile(db, user.sub)),
    );
  }
  private profileState(user: AuthUser, p: ProfileRow | null) {
    let effectiveRoute: ReturnType<RouteResolver['publicRoute']> | null = null;
    try {
      effectiveRoute = this.routes.publicRoute(
        this.routes.resolve(user.sub, p).route,
      );
    } catch {
      /* Safe unavailable metadata. */
    }
    return {
      revision: p?.revision ?? '0',
      override: p?.provider_override ?? null,
      transportMode:
        p?.transport_mode ??
        this.routes.settings.default?.transport.mode ??
        (this.routes.settings.egress.requireProxy ? 'global_proxy' : 'direct'),
      allowedTransportModes: this.routes.modes(),
      keyConfigured: !!p?.secret_envelope,
      credentialGeneration: p?.credential_generation ?? '0',
      cryptoAvailable: this.crypto.available,
      globalEnabled: this.routes.settings.enabled,
      effectiveRoute,
      personalReadiness: this.routes.personalReadiness(user.sub, p),
    };
  }
  profilePut(user: AuthUser, raw: unknown, remove = false) {
    if (user.type === 'guest') throw new Error('GUESTS_FORBIDDEN');
    strictInput(
      raw,
      remove
        ? ['expectedRevision']
        : ['expectedRevision', 'route', 'transportMode', 'apiKey'],
    );
    revision(raw.expectedRevision);
    return this.sessions.read(user, async (db) => {
      const old = await this.repo.profile(db, user.sub);
      if ((old?.revision ?? '0') !== raw.expectedRevision)
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      let route: ProfileRow['provider_override'] = null;
      const mode = remove
        ? (old?.transport_mode ??
          this.routes.settings.default?.transport.mode ??
          'direct')
        : raw.transportMode;
      if (mode !== 'direct' && mode !== 'global_proxy') throw new InputError();
      if (!remove && !this.routes.modes().includes(mode))
        throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
      if (!remove && raw.route !== null) {
        try {
          route = validateSavedProviderOverride(raw.route);
        } catch {
          throw new InputError();
        }
      }
      if (route) this.routes.assertEndpoint(route.baseUrl);
      const key = remove ? { operation: 'remove' } : raw.apiKey;
      strictInput(key, ['operation', 'value']);
      if (!['keep', 'replace', 'remove'].includes(String(key.operation)))
        throw new InputError();
      if (
        key.operation === 'replace' &&
        (typeof key.value !== 'string' ||
          !key.value ||
          [...key.value].some(
            (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
          ) ||
          Buffer.byteLength(key.value) > 8192)
      )
        throw new InputError();
      if (key.operation !== 'replace' && key.value !== undefined)
        throw new InputError();
      if (!route && key.operation === 'replace') throw new InputError();
      if (key.operation === 'keep') assertProfileKeyCanBeKept(old, route);
      let envelope = route ? (old?.secret_envelope ?? null) : null,
        generation = old?.credential_generation ?? '0',
        keyChanged = false;
      if (key.operation === 'remove' || !route) {
        keyChanged = !!old?.secret_envelope;
        envelope = null;
      }
      if (key.operation === 'replace') {
        if (typeof key.value !== 'string') throw new InputError();
        let same = false;
        if (old?.secret_envelope) {
          try {
            const previous = Buffer.from(
              this.crypto.open<{ apiKey: string }>(
                old.secret_envelope,
                profileAad(user.sub, generation),
              ).apiKey,
            );
            const next = Buffer.from(key.value);
            same =
              previous.length === next.length &&
              timingSafeEqual(previous, next);
          } catch (error) {
            if (
              !(error instanceof Error) ||
              error.message !== 'AI_CREDENTIAL_INVALID'
            )
              throw error;
            // Replacement is also the recovery path for an unreadable old key.
          }
        }
        if (!same) {
          keyChanged = true;
          generation = (BigInt(generation) + 1n).toString();
          envelope = this.crypto.seal(
            { apiKey: key.value },
            profileAad(user.sub, generation),
          );
        }
      } else if (keyChanged) generation = (BigInt(generation) + 1n).toString();
      const current = this.profileState(user, old);
      if (
        (route === null
          ? !old?.provider_override
          : !!old?.provider_override &&
            (
              ['provider', 'model', 'baseUrl', 'accountId', 'authMode'] as const
            ).every(
              (field) => route[field] === old.provider_override![field],
            )) &&
        current.transportMode === mode &&
        !keyChanged
      )
        return current;
      const saved = (
        await db.query<ProfileRow>(
          `INSERT INTO user_ai_profiles(user_id,provider_override,transport_mode,credential_generation,secret_envelope)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) DO UPDATE SET revision=user_ai_profiles.revision+1,provider_override=EXCLUDED.provider_override,
        transport_mode=EXCLUDED.transport_mode,credential_generation=EXCLUDED.credential_generation,secret_envelope=EXCLUDED.secret_envelope,updated_at=clock_timestamp() RETURNING *`,
          [
            user.sub,
            route ? JSON.stringify(route) : null,
            mode,
            generation,
            envelope ? JSON.stringify(envelope) : null,
          ],
        )
      ).rows[0];
      await this.profiles.syncLegacy(db, saved);
      return this.profileState(user, saved);
    });
  }
  async beforePhase(db: PoolClient, board: BoardRow, target: string) {
    if (target === 'closed') return;
    if (await this.reconcile(db, board))
      throw new AiSummaryError('AI_GENERATION_ACTIVE');
  }
  async beforeDelete(db: PoolClient, board: BoardRow) {
    await this.reconcile(db, board);
    const peek = (
      await db.query<Pick<JobRow, 'id' | 'owner_id'>>(
        'SELECT id,owner_id FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL',
        [board.id],
      )
    ).rows[0];
    if (!peek) return;
    await this.repo.profile(db, peek.owner_id);
    const job = await this.repo.job(db, board.id);
    if (job) await this.repo.terminal(db, board, job, 'stopped', 'AI_DELETED');
  }
}
