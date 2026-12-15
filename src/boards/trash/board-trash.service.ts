import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { AuthUserExtended } from '../../auth/auth.context';
import { SessionService } from '../../auth/session.service';
import { AiSummaryService } from '../../ai-summary/service';
import { object, page, uuid } from '../../common/runtime-validation';
import { BoardsRepository } from '../boards.repository';
import { BoardCoordinator } from '../board-coordinator';
import { CommandReceiptsRepository } from '../command-receipts.repository';
import {
  validateCommand,
  validateUnseen,
  type CommandInput,
} from '../board-command.types';
import { RateLimiter } from '../../auth/rate-limiter';
import { revision } from '../../action-items/validation';
import type { CommandReceipt } from '../boards.types';
import { BoardTrashRepository } from './board-trash.repository';
import {
  assertGuestBoardUnexpired,
  assertLifecycleGeneration,
  lifecycleGeneration,
  type LifecycleBoard,
} from './board-lifecycle';

export type BoardLifecycleReply = {
  ok: true;
  status: 'applied' | 'noop';
  commandId: string;
  replayed: boolean;
  result: { refs: { boardId?: string }; resourceGone?: boolean };
  stream: null;
  needsSync: boolean;
  lifecycleGeneration?: string;
  lifecycle:
    | { state: 'purged' }
    | {
        state: 'active' | 'trashed';
        generation: string;
        revision: string;
        trashedAt: string | null;
        purgeAfter: string | null;
      };
};
type LifecycleMutation = CommandInput & {
  expectedRevision?: string;
  confirmedActionItemsTotal?: number;
  confirmed?: boolean;
};
@Injectable()
export class BoardTrashService {
  private sweeping = false;
  private readonly logger = new Logger(BoardTrashService.name);
  constructor(
    private readonly repo: BoardTrashRepository,
    private readonly boards: BoardsRepository,
    private readonly sessions: SessionService,
    private readonly coordinator: BoardCoordinator,
    private readonly receipts: CommandReceiptsRepository,
    @Optional() private readonly ai?: AiSummaryService,
    @Optional() private readonly rates?: RateLimiter,
  ) {}
  list(user: AuthUserExtended, requested?: unknown) {
    if (user.type === 'guest') throw new Error('BOARD_TRASH_FORBIDDEN');
    const p = page(requested, 'page');
    return this.sessions.read(user, (db) => this.repo.list(db, user.sub, p));
  }
  async clear(user: AuthUserExtended, raw: unknown): Promise<number> {
    if (user.type === 'guest') throw new Error('BOARD_TRASH_FORBIDDEN');
    object(raw);
    const { confirmed, snapshot } = raw;
    if (
      Object.keys(raw).some(
        (key) => key !== 'confirmed' && key !== 'snapshot',
      ) ||
      typeof snapshot !== 'string' ||
      snapshot.length !== 64 ||
      /[^0-9a-f]/.test(snapshot)
    )
      throw new Error('VALIDATION_ERROR');
    if (confirmed !== true)
      throw new Error('BOARD_TRASH_CONFIRMATION_REQUIRED');
    this.rates?.take('actor', user.sub);
    const release = this.rates?.admit(user.sub, `trash:${user.sub}`);
    try {
      const current = await this.sessions.read(user, (db) =>
        this.repo.snapshot(db, user.sub),
      );
      if (current.snapshot !== snapshot)
        throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');

      const purge = async () => {
        try {
          const deleted = await this.boards.transaction(async (db) => {
            await db.query("SET LOCAL lock_timeout='2s'");
            await this.sessions.lock(db, user);
            // Serialize additions to this owner's trash through COMMIT.
            await this.repo.lockTrashOwner(db, user.sub);
            const boards = await this.repo.lockOwnedTrash(
              db,
              user.sub,
              current.ids,
            );
            // Recheck the whole set after waiting for the confirmed board rows.
            if ((await this.repo.snapshot(db, user.sub)).snapshot !== snapshot)
              throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
            if (
              boards.some(
                ({ id }) => this.coordinator.presentation.read(id).sessionId,
              )
            )
              throw new Error('PRESENTATION_TARGET_LOCKED');
            await this.repo.lockTrashSeries(db, boards);
            for (const board of boards) {
              await this.ai?.beforeDelete(db, board);
              if (!(await this.repo.purge(db, board)))
                throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
            }
            await this.sessions.final(db, user);
            return boards.length;
          });
          for (const id of current.ids) this.coordinator.dirty(id);
          return deleted;
        } catch (error) {
          if ((error as { commitUnknown?: boolean })?.commitUnknown)
            for (const id of current.ids) this.coordinator.dirty(id);
          throw error;
        }
      };
      // Acquire every per-board queue in the same UUID order as the SQL locks.
      const run = current.ids.reduceRight(
        (next, id) => () => this.coordinator.run(id, next),
        purge,
      );
      return await run();
    } finally {
      release?.();
    }
  }
  trash(user: AuthUserExtended, id: string, input: LifecycleMutation) {
    return this.mutate('trash', user, id, input);
  }
  restore(user: AuthUserExtended, id: string, input: LifecycleMutation) {
    return this.mutate('restore', user, id, input);
  }
  purge(user: AuthUserExtended, id: string, input: LifecycleMutation) {
    return this.mutate('purge', user, id, input);
  }
  private async mutate(
    operation: 'trash' | 'restore' | 'purge',
    user: AuthUserExtended,
    rawId: string,
    raw: LifecycleMutation,
  ): Promise<BoardLifecycleReply> {
    uuid(rawId, 'boardId');
    object(raw);
    validateCommand(raw);
    const allowed =
      operation === 'trash'
        ? [
            'commandId',
            'issuedAt',
            'expectedLifecycleGeneration',
            'expectedRevision',
            'confirmedActionItemsTotal',
          ]
        : [
            'commandId',
            'issuedAt',
            'expectedLifecycleGeneration',
            'expectedRevision',
            'confirmed',
          ];
    if (Object.keys(raw).some((k) => !allowed.includes(k)))
      throw new Error('VALIDATION_ERROR');
    if (operation !== 'trash' && user.type === 'guest')
      throw new Error('BOARD_TRASH_FORBIDDEN');
    const id = rawId.toLowerCase();
    const op =
      operation === 'trash' ? 'http:board:delete' : `http:board:${operation}`;
    const { commandId, issuedAt, ...business } = raw;
    const fingerprint = this.sessions.fingerprint(op, {
      boardId: rawId,
      ...business,
    });
    this.rates?.take('actor', user.sub);
    this.rates?.take('board', id);
    const release = this.rates?.admit(user.sub, id);
    let committed = false;
    return this.coordinator
      .run<BoardLifecycleReply>(id, async () => {
        const outcome = await this.boards.transaction(async (db) => {
          await db.query("SET LOCAL lock_timeout='2s'");
          await this.sessions.lock(db, user);
          if (operation === 'trash' && user.type !== 'guest')
            await this.repo.lockTrashOwner(db, user.sub);
          const board = await this.repo.lock(db, id);
          if (board) await assertGuestBoardUnexpired(db, board);
          const old = (
            await db.query<CommandReceipt>(
              `SELECT * FROM board_command_receipts WHERE actor_id=$1 AND scope=$2 AND operation=$3 AND command_id=$4`,
              [user.sub, id, op, commandId],
            )
          ).rows[0];
          if (!board) {
            if (!old)
              throw new Error(
                operation === 'trash'
                  ? 'BOARD_NOT_FOUND'
                  : 'BOARD_TRASH_NOT_FOUND',
              );
            this.checkReceipt(old, raw, fingerprint);
            await this.sessions.final(db, user);
            return { board: null, replayed: true };
          }
          if (!(await this.repo.owner(db, id, user.sub)))
            throw new Error(
              operation === 'trash'
                ? 'BOARD_DELETE_FORBIDDEN'
                : 'BOARD_TRASH_NOT_FOUND',
            );
          if (!board.is_guest && user.type === 'guest')
            throw new Error('BOARD_TRASH_FORBIDDEN');
          if (old) {
            this.checkReceipt(old, raw, fingerprint);
            if (
              (old.result_lifecycle_generation ?? '0') !==
              lifecycleGeneration(board)
            )
              throw new Error('BOARD_LIFECYCLE_STALE');
            await this.sessions.final(db, user);
            return { board, replayed: true };
          }
          validateUnseen(raw);
          const count = (
            await db.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM board_command_receipts WHERE actor_id=$1 AND scope=$2 AND expires_at>clock_timestamp()',
              [user.sub, id],
            )
          ).rows[0].n;
          if (count >= 10000) throw new Error('COMMAND_CAPACITY');
          assertLifecycleGeneration(board, raw.expectedLifecycleGeneration);
          if (operation === 'trash' && board.trashed_at !== null)
            throw new Error('BOARD_NOT_FOUND');
          if (
            operation !== 'trash' &&
            (board.is_guest || board.trashed_at === null)
          )
            throw new Error('BOARD_NOT_TRASHED');
          if (raw.expectedRevision !== undefined)
            revision(raw.expectedRevision, 'expectedRevision', true);
          if (
            raw.expectedRevision !== undefined &&
            raw.expectedRevision !== String(board.commit_revision)
          )
            throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
          if (operation !== 'trash' && raw.expectedRevision === undefined)
            throw new Error('VALIDATION_ERROR');
          if (operation !== 'trash' && raw.confirmed !== true)
            throw new Error('BOARD_TRASH_CONFIRMATION_REQUIRED');
          if (this.coordinator.presentation.read(id).sessionId)
            throw new Error('PRESENTATION_TARGET_LOCKED');
          await this.repo.lockSeries(db, board);
          if (operation === 'trash') {
            if (
              raw.confirmedActionItemsTotal !== undefined &&
              (!Number.isSafeInteger(raw.confirmedActionItemsTotal) ||
                raw.confirmedActionItemsTotal < 0)
            )
              throw new Error('VALIDATION_ERROR');
            const total = (
              await db.query<{ n: number }>(
                'SELECT count(*)::int AS n FROM action_items WHERE source_board_id=$1',
                [id],
              )
            ).rows[0].n;
            if (
              total > 0 &&
              (raw.expectedRevision === undefined ||
                raw.confirmedActionItemsTotal === undefined)
            )
              throw new Error('BOARD_DELETE_CONFIRMATION_REQUIRED');
            if (
              raw.confirmedActionItemsTotal !== undefined &&
              (!Number.isSafeInteger(raw.confirmedActionItemsTotal) ||
                raw.confirmedActionItemsTotal !== total)
            )
              throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
          }
          let result: LifecycleBoard | null;
          if (operation === 'restore')
            result = await this.repo.restore(db, board);
          else {
            await this.ai?.beforeDelete(db, board);
            if (operation === 'trash' && !board.is_guest)
              result = await this.repo.markTrashed(db, board, user.sub);
            else {
              if (board.is_guest) await this.boards.deleteBoard(id, db);
              else if (!(await this.repo.purge(db, board)))
                throw new Error('BOARD_LIFECYCLE_STALE');
              result = null;
            }
          }
          if (operation === 'trash')
            await db.query('DELETE FROM board_admissions WHERE board_id=$1', [
              id,
            ]);
          await this.receipts.record(
            db,
            user.sub,
            id,
            op,
            {
              commandId,
              issuedAt,
              ...(raw.expectedLifecycleGeneration === undefined
                ? {}
                : {
                    expectedLifecycleGeneration:
                      raw.expectedLifecycleGeneration,
                  }),
            },
            fingerprint,
            id,
            true,
            result ? { boardId: id } : {},
            [],
            result?.commit_revision ?? null,
            result ? lifecycleGeneration(result) : lifecycleGeneration(board),
          );
          await this.sessions.final(db, user);
          return { board: result, replayed: false };
        });
        committed = true;
        const board = outcome.board;
        if (!outcome.replayed) {
          if (operation === 'trash')
            this.coordinator.deleted(
              id,
              board
                ? {
                    reason: 'trashed',
                    lifecycleGeneration: lifecycleGeneration(board),
                  }
                : undefined,
            );
          else if (board) {
            this.coordinator.remember(id, board.commit_revision);
            this.coordinator.dirty(id);
          }
        }
        return {
          ok: true,
          status: 'applied',
          commandId,
          replayed: outcome.replayed,
          result: board
            ? { refs: { boardId: id } }
            : { refs: {}, resourceGone: true },
          stream: null,
          needsSync: false,
          ...(board ? { lifecycleGeneration: lifecycleGeneration(board) } : {}),
          lifecycle: board
            ? {
                state: board.trashed_at === null ? 'active' : 'trashed',
                generation: lifecycleGeneration(board),
                revision: board.commit_revision,
                trashedAt: board.trashed_at
                  ? new Date(board.trashed_at).toISOString()
                  : null,
                purgeAfter: board.trash_purge_at
                  ? new Date(board.trash_purge_at).toISOString()
                  : null,
              }
            : { state: 'purged' },
        };
      })
      .catch((error: unknown) => {
        if (committed && error && typeof error === 'object') {
          Object.assign(error, { commitUnknown: true });
          this.coordinator.dirty(id);
        }
        throw error;
      })
      .finally(() => release?.());
  }
  private checkReceipt(
    receipt: CommandReceipt,
    input: CommandInput,
    fingerprint: string,
  ) {
    if (
      receipt.fingerprint !== fingerprint ||
      Number(receipt.issued_at) !== input.issuedAt
    )
      throw new Error('COMMAND_ID_REUSED');
    if (new Date(receipt.expires_at).getTime() <= Date.now())
      throw new Error('COMMAND_EXPIRED');
  }
  @Cron('*/5 * * * *')
  async purgeExpired() {
    if (this.sweeping) return 0;
    this.sweeping = true;
    let count = 0;
    let failed = 0;
    let unknown = 0;
    try {
      for (const candidate of await this.repo.expiredBatch()) {
        try {
          const removed = await this.coordinator.run(candidate.id, () =>
            this.boards.transaction(async (db) => {
              await db.query("SET LOCAL lock_timeout='2s'");
              const board = await this.repo.lock(db, candidate.id);
              if (
                !board ||
                board.trashed_at === null ||
                lifecycleGeneration(board) !== candidate.generation
              )
                return false;
              await this.repo.lockSeries(db, board);
              return this.repo.purge(db, board, true);
            }),
          );
          if (removed) count++;
        } catch (error) {
          const failure = error as { commitUnknown?: boolean; code?: string };
          if (failure?.commitUnknown) unknown++;
          else failed++;
          this.logger.warn({
            message: 'Expired board trash purge failed',
            unknownCommit: !!failure?.commitUnknown,
            sqlstate: /^[0-9A-Z]{5}$/.test(failure?.code ?? '')
              ? failure.code
              : undefined,
          });
        }
      }
      if (count || failed || unknown)
        this.logger.log({
          message: 'Expired board trash purge completed',
          deleted: count,
          failed,
          unknownCommit: unknown,
        });
      return count;
    } finally {
      this.sweeping = false;
    }
  }
}
