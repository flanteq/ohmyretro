import { lifecycleGeneration } from './trash/board-lifecycle';
import {
  type SummaryListRead,
  projectSummaryList,
} from '../ai-summary/read-model';
import { continuationCapability } from './series/types';
import type { MyBoardsQuery } from './my-boards-query';
import { boardCreate, page } from '../common/runtime-validation';
import { projectBoard, pick } from './board-projections';
import { VISIBILITY_FIELDS } from './board-visibility';
import { SessionService } from '../auth/session.service';
import { PreferencesService } from '../auth/preferences.service';
import type { BoardRow, BoardListRow, CommandReceipt } from './boards.types';
import type { BoardRole } from './boards.policy';
import { CommandInput, validateCommand } from './board-command.types';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { PoolClient } from 'pg';
import { BoardCoordinator } from './board-coordinator';
import { DEFAULT_COLUMN_COLORS } from '../columns/column-colors';
import { AuthUser } from '../auth/auth.context';
import { BoardsRepository, MY_BOARDS_PAGE_SIZE } from './boards.repository';
import { CardsService } from '../cards/cards.service';
import { ColumnsRepository } from '../columns/columns.repository';
import { Injectable, Optional, Logger } from '@nestjs/common';
import { ActionItemsService } from '../action-items/service';
import { UsersRepository } from '../users/users.repository';
import { Cron } from '@nestjs/schedule';
import * as bcrypt from 'bcrypt';
import { CommentsService } from 'src/comments/comments.service';
import { RetroPhase, PHASE_TRANSITIONS } from './boards.policy';

const BOARDS_COLUMNS_CONFIG = {
  all: {
    id: 'all' as const,
    style: 'border-secondary-subtle bg-body-tertiary',
  },
  owner: {
    id: 'owner' as const,
    style: 'border-success-subtle bg-success-subtle',
  },
  participant: {
    id: 'participant' as const,
    style: 'border-secondary-subtle bg-body-tertiary',
  },
};

@Injectable()
export class BoardsService {
  private purgingActionItems = false;
  private readonly logger = new Logger(BoardsService.name);
  constructor(
    private boardsRepo: BoardsRepository,
    private columnsRepo: ColumnsRepository,
    private cardsService: CardsService,
    private commentsService: CommentsService,
    private usersRepo: UsersRepository,
    private sessions: SessionService,
    private coordinator: BoardCoordinator = new BoardCoordinator(),
    @Optional() private readonly actionItems?: ActionItemsService,
    @Optional() private readonly preferences?: PreferencesService,
  ) {}

  async createBoard(
    user: AuthUser,
    board_data: {
      name: string;
      columns: string[];
      column_names: string[];
      column_colors?: string[];
      password?: string | null;
      hide_ideas?: boolean;
      hide_votes?: boolean;
      anonymous?: boolean;
    },
    command?: CommandInput,
  ) {
    if (command) validateCommand(command);
    const receipts = new CommandReceiptsRepository(this.boardsRepo);
    const fingerprint = command
      ? this.sessions.fingerprint('http:board:create', board_data)
      : '';
    const receiptState: { replay: CommandReceipt | null } = { replay: null };
    let passwordHash: string | null = null;
    const isGuest = user.type === 'guest';
    const expires_at = isGuest
      ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      : null;
    const board = await this.boardsRepo.transaction(async (client) => {
      await this.sessions.lock(client, user);
      if (command) {
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [`command:${user.sub}:global`],
        );
        receiptState.replay = await receipts.lookup(
          client,
          user.sub,
          'global',
          'http:board:create',
          command,
          fingerprint,
        );
        if (receiptState.replay) {
          const current = await this.boardsRepo.getBoardById(
            receiptState.replay.refs.boardId!,
            client,
          );
          if (
            current &&
            lifecycleGeneration(current) !==
              (receiptState.replay.result_lifecycle_generation ?? '0')
          ) {
            await this.sessions.final(client, user);
            return null;
          }
          if (current && !(await this.roleGet(current.id, user.sub, client)))
            throw new Error('ACCESS_DENIED');
          await this.sessions.final(client, user);
          return current;
        }
      }
      boardCreate(board_data);
      if (board_data.password)
        passwordHash = await bcrypt.hash(board_data.password, 10);
      const created = await this.boardsRepo.createBoard(
        board_data.name,
        isGuest,
        expires_at,
        passwordHash,
        client,
        {
          hide_ideas: board_data.hide_ideas,
          hide_votes: board_data.hide_votes,
          anonymous: board_data.anonymous,
        },
      );
      for (let i = 0; i < board_data.columns.length; i++) {
        await this.columnsRepo.createColumn(
          created.id,
          board_data.column_names[Number(board_data.columns[i])],
          board_data.column_colors?.[Number(board_data.columns[i])] ??
            DEFAULT_COLUMN_COLORS[Number(board_data.columns[i])],
          i,
          client,
        );
      }
      await this.boardsRepo.addOwner(created.id, user, client);
      if (command) {
        await client.query(
          'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
          [created.id],
        );
        await receipts.record(
          client,
          user.sub,
          'global',
          'http:board:create',
          command,
          fingerprint,
          created.id,
          true,
          { boardId: created.id },
          [],
          '1',
        );
      }
      await this.sessions.final(client, user);
      return created;
    });

    if (!receiptState.replay)
      console.log(`[board] Board ${board_data.name} (${board!.id}) created`);

    const boardId = board?.id;
    return {
      boardId,
      ...(board ? { lifecycleGeneration: lifecycleGeneration(board) } : {}),
      ...(board ? { anonymous: board.anonymous ?? false } : {}),
      ...(boardId ? { url: `/board/${boardId}` } : {}),
      createdAt: board?.created_at ?? null,
      ...(command
        ? {
            ok: true,
            status: 'applied',
            commandId: command.commandId,
            replayed: !!receiptState.replay,
            result: {
              refs: boardId ? { boardId } : {},
              ...(!board ? { resourceGone: true } : {}),
            },
            stream: null,
          }
        : {}),
    };
  }

  async deleteBoard(boardId: string) {
    const board = await this.boardsRepo.deleteBoard(boardId);
    if (!board) throw new Error('BOARD_NOT_FOUND');
    console.log(`[board] Board ${board.name} (${board.id}) deleted`);
    return board;
  }

  renameBoard(user: AuthUser, boardId: string, name: string) {
    return this.coordinator.run(boardId, async () => {
      let refresh = false;
      try {
        return await this.boardsRepo.transaction(async (client) => {
          await this.sessions.lock(client, user);
          const current = await this.boardsRepo.lockActiveBoard(
            client,
            boardId,
          );
          await this.boardsRepo.lockBoardOwner(client, boardId, user.sub);
          const changed = current.name !== name;
          const board = changed
            ? await this.boardsRepo.renameBoard(client, boardId, name)
            : { id: current.id, name: current.name };
          await this.sessions.final(client, user);
          refresh = changed;
          return board;
        });
      } catch (error) {
        refresh &&= !!(error as { commitUnknown?: boolean })?.commitUnknown;
        throw error;
      } finally {
        // A lost COMMIT reply also requires a fresh read of the saved name.
        if (refresh) this.coordinator.dirty(boardId);
      }
    });
  }

  async getBoardState(boardId: string, client?: PoolClient) {
    const board = await this.getBoardById(boardId, client);
    if (!board) throw new Error('BOARD_NOT_FOUND');

    const columns = await this.columnsRepo.getColumnsByBoard(boardId, client);
    const cards = await this.cardsService.getCardsByBoard(boardId, client);
    const comments = await this.commentsService.getCommentsByBoard(
      boardId,
      client,
    );
    const actionItems = this.actionItems
      ? await this.actionItems.repo.list(boardId, client)
      : [];
    return { columns, cards, comments, actionItems, board: board };
  }

  async getBoardById(boardId: string, client?: PoolClient) {
    const board = await this.boardsRepo.getBoardById(boardId, client);
    return this.mapBoard(board);
  }

  private mapBoard<T extends BoardRow>(board: T | null) {
    if (!board) return null;
    return {
      ...projectBoard(board),
      lifecycleGeneration: lifecycleGeneration(board),
      isGuest: board.is_guest,
      series: board.series ?? null,
      ...('role' in board
        ? {
            continuation: continuationCapability(
              board,
              board.role as BoardRole,
            ),
          }
        : {}),
      board_type: board.password_hash
        ? ('protected' as const)
        : ('public' as const),
      anonymous: board.anonymous ?? false,
    };
  }

  // List-only projection: never widen projectBoard or WS snapshots/events.
  private mapListedBoard(
    board: BoardListRow & { ai_summary?: SummaryListRead },
  ) {
    const mapped = this.mapBoard(board);
    if (!mapped) return null;
    return {
      ...mapped,
      ...(board.ai_summary
        ? {
            aiSummary: projectSummaryList(
              board.commit_revision,
              board.role,
              board.ai_summary,
            ),
          }
        : {}),
    };
  }

  async getBoardsByUser(
    user: AuthUser,
    ownerPage?: string,
    participantPage?: string,
    client?: PoolClient,
    actionItemsFilter = 'all',
    query: MyBoardsQuery = {},
    deviceTimeZone?: string,
  ) {
    const ownerRequested = page(ownerPage, 'ownerPage');
    const participantRequested = page(participantPage, 'participantPage');
    const preferences = this.preferences
      ? await this.preferences.resolve(client!, user, deviceTimeZone)
      : { effectiveTimeZone: this.boardsRepo.timeZone, revision: '0' };
    if (this.actionItems || Object.keys(query).length) {
      if (!['all', 'any', 'open'].includes(actionItemsFilter))
        throw new Error('VALIDATION_ERROR');
      // One SQL statement owns the authorization snapshot, totals and page rows.
      const rows = await this.boardsRepo.myBoards(
        user,
        ownerRequested,
        participantRequested,
        actionItemsFilter,
        client!,
        query,
        preferences.effectiveTimeZone,
      );
      return {
        effectiveTimeZone: preferences.effectiveTimeZone,
        preferencesRevision: preferences.revision,
        seriesOptions: rows[0]?.series_options ?? [],
        columns: rows.map((row) => ({
          ...BOARDS_COLUMNS_CONFIG[row.group_role],
          boards: row.boards.map((b) => this.mapListedBoard(b)),
          pagination: { total: row.total, pages: row.pages, page: row.page },
        })),
      };
    }
    const totals = await this.boardsRepo.countBoardsByUser(user, client);

    const normalize = (total: number, requested: number) => {
      const pages = Math.max(1, Math.ceil(total / MY_BOARDS_PAGE_SIZE));
      const page = Math.min(Math.max(requested, 1), pages);
      const offset = (page - 1) * MY_BOARDS_PAGE_SIZE;
      return { total, pages, page, offset };
    };

    const ownerPg = normalize(totals.owner, ownerRequested);
    const participantPg = normalize(totals.participant, participantRequested);

    const [ownerBoards, participantBoards] = await Promise.all([
      this.boardsRepo.getBoardsByUser(
        user,
        'owner',
        MY_BOARDS_PAGE_SIZE,
        ownerPg.offset,
        client,
      ),
      this.boardsRepo.getBoardsByUser(
        user,
        'participant',
        MY_BOARDS_PAGE_SIZE,
        participantPg.offset,
        client,
      ),
    ]);

    return {
      effectiveTimeZone: preferences.effectiveTimeZone,
      preferencesRevision: preferences.revision,
      seriesOptions: [] as import('./series/types').SeriesSummary[],
      columns: [
        {
          ...BOARDS_COLUMNS_CONFIG.owner,
          boards: ownerBoards.map((b) => this.mapListedBoard(b)),
          pagination: {
            total: ownerPg.total,
            pages: ownerPg.pages,
            page: ownerPg.page,
          },
        },
        {
          ...BOARDS_COLUMNS_CONFIG.participant,
          boards: participantBoards.map((b) => this.mapListedBoard(b)),
          pagination: {
            total: participantPg.total,
            pages: participantPg.pages,
            page: participantPg.page,
          },
        },
      ],
    };
  }

  async getUsersByBoard(
    boardId: string,
    client?: PoolClient,
    onlineIds: string[] = [],
    anonymous = false,
  ) {
    return this.usersRepo.getUsersByBoard(
      boardId,
      client,
      onlineIds,
      anonymous,
    );
  }

  async getUserLikesCount(
    boardId: string,
    user: AuthUser,
    client?: PoolClient,
  ) {
    const likes = await this.boardsRepo.getUserLikesCount(
      boardId,
      user,
      client,
    );
    return likes.count;
  }

  async roleGet(
    boardId: string,
    userId: string,
    client?: PoolClient,
    knownBoard?: Pick<BoardRow, 'password_hash'>,
  ) {
    const board = knownBoard ?? (await this.getBoardById(boardId, client));
    if (!board) throw new Error('BOARD_NOT_FOUND');
    const member = await this.boardsRepo.roleGet(boardId, userId, client);

    const isProtected =
      'password_hash' in board
        ? !!board.password_hash
        : board.board_type === 'protected';
    if (isProtected) return member?.role ?? null;
    if (member?.role) return member.role;
    return 'participant';
  }

  async roleSet(
    boardId: string,
    userId: string,
    role: BoardRole,
    type: string,
    client?: PoolClient,
  ) {
    const result = await this.boardsRepo.roleSet(
      boardId,
      userId,
      role,
      type,
      client,
    );
    return {
      client: result.user_id,
      role: result.role,
    };
  }

  async changePhase(
    boardId: string,
    nextPhase: RetroPhase,
    client?: PoolClient,
  ) {
    const board = await this.getBoardById(boardId, client);
    const current = board!.phase;
    if (current == nextPhase) return null;
    if (nextPhase === 'created') throw new Error('PHASE_INVALID_TARGET');
    if (current === 'closed') throw new Error('PHASE_BOARD_CLOSED');
    const allowed = PHASE_TRANSITIONS[current] || [];
    if (!allowed.includes(nextPhase))
      throw new Error('PHASE_INVALID_TRANSITION');
    const result = await this.boardsRepo.changePhase(
      boardId,
      nextPhase,
      current,
      client,
    );
    return {
      ...pick(result!, VISIBILITY_FIELDS),
      phase: result!.phase,
      timers: result!.timers,
    };
  }

  @Cron('0 * * * *')
  async pruneCommandReceipts() {
    await new CommandReceiptsRepository(this.boardsRepo).prune();
  }

  @Cron('* * * * *')
  async purgeCancelledActionItems() {
    if (!this.actionItems || this.purgingActionItems) return 0;
    this.purgingActionItems = true;
    let deleted = 0;
    try {
      const groups = new Map<string, string[]>();
      for (const item of await this.actionItems.repo.expiredCancelled())
        groups.set(item.boardId, [
          ...(groups.get(item.boardId) ?? []),
          item.id,
        ]);
      for (const [boardId, ids] of groups) {
        try {
          deleted += await this.coordinator.run(boardId, async () => {
            const result = await this.boardsRepo.withBoardTransaction(
              boardId,
              async (context) => {
                await this.coordinator.beforeChange(context);
                const removed = await this.actionItems!.repo.purgeCancelled(
                  boardId,
                  ids,
                  context.client,
                );
                if (!removed.length) return { removed, revision: undefined };
                const marker = await context.client.query<{
                  commit_revision: string;
                }>(
                  'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1 RETURNING commit_revision',
                  [boardId],
                );
                return { removed, revision: marker.rows[0].commit_revision };
              },
            );
            if (result.revision)
              this.coordinator.remember(boardId, result.revision);
            for (const item of result.removed)
              this.coordinator.emit(boardId, 'event:action-item:delete', item);
            return result.removed.length;
          });
        } catch (error) {
          const failure = error as {
            commitUnknown?: boolean;
            code?: string;
            message?: string;
          };
          if (failure.message === 'BOARD_NOT_FOUND') continue;
          if (failure.commitUnknown) this.coordinator.dirty(boardId);
          this.logger.warn({
            message: 'Cancelled action-item cleanup failed for board',
            boardId,
            unknownCommit: !!failure.commitUnknown,
            sqlstate: /^[0-9A-Z]{5}$/.test(failure.code ?? '')
              ? failure.code
              : undefined,
          });
        }
      }
      return deleted;
    } finally {
      this.purgingActionItems = false;
    }
  }

  @Cron('0 3 * * *')
  async cleanupExpiredBoards() {
    await this.runBoardCleanup(true, async (id) => {
      if (!(await this.boardsRepo.cleanupBoard(id, true))) return false;
      this.coordinator.expired(id);
      return true;
    });
  }

  @Cron('0 4 * * *')
  async closeInactiveBoards() {
    await this.runBoardCleanup(false, async (id) => {
      const board = await this.boardsRepo.cleanupBoard(id, false, (context) =>
        this.coordinator.beforeChange(context),
      );
      if (!board) return false;
      this.coordinator.phase(board);
      return true;
    });
  }

  private async runBoardCleanup(
    expired: boolean,
    operation: (boardId: string) => Promise<boolean>,
  ) {
    const task = expired ? 'deleteExpiredGuestBoards' : 'closeInactiveBoards';
    let changed = 0;
    let failed = 0;
    let unknown = 0;
    for (const id of await this.boardsRepo.getCleanupBoardIds(expired)) {
      try {
        if (await this.coordinator.run(id, () => operation(id))) changed++;
      } catch (error) {
        const failure = error as {
          commitUnknown?: boolean;
          code?: string;
          message?: string;
        };
        if (failure?.message === 'BOARD_NOT_FOUND') continue;
        if (failure?.commitUnknown) {
          this.coordinator.dirty(id);
          unknown++;
        } else failed++;
        this.logger.warn({
          message: 'Board cleanup failed',
          task,
          unknownCommit: !!failure?.commitUnknown,
          sqlstate: /^[0-9A-Z]{5}$/.test(failure?.code ?? '')
            ? failure.code
            : undefined,
        });
      }
    }
    this.logger.log({
      message: 'Board cleanup completed',
      task,
      changed,
      failed,
      unknownCommit: unknown,
    });
  }
}
