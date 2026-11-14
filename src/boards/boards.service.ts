import { SessionService } from '../auth/session.service';
import type { BoardRow, CommandReceipt } from './boards.types';
import type { BoardRole } from './boards.policy';
import {
  CommandInput,
  commandFingerprint,
  validateCommand,
} from './board-command.types';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { PoolClient } from 'pg';
import { BoardCoordinator } from './board-coordinator';
import { DEFAULT_COLUMN_COLORS } from '../columns/column-colors';
import { AuthUser } from '../auth/auth.context';
import { BoardsRepository } from './boards.repository';
import { CardsService } from '../cards/cards.service';
import { ColumnsRepository } from '../columns/columns.repository';
import { getAvatarUrl } from '../auth/avatar.util';
import { Injectable } from '@nestjs/common';
import { UsersRepository } from '../users/users.repository';
import { Cron } from '@nestjs/schedule';
import * as bcrypt from 'bcrypt';
import { CommentsService } from 'src/comments/comments.service';
import { RetroPhase, PHASE_TRANSITIONS } from './boards.policy';

const LIMIT = 10;
const BOARDS_COLUMNS_CONFIG = {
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
  constructor(
    private boardsRepo: BoardsRepository,
    private columnsRepo: ColumnsRepository,
    private cardsService: CardsService,
    private commentsService: CommentsService,
    private usersRepo: UsersRepository,
    private sessions: SessionService,
    private coordinator: BoardCoordinator = new BoardCoordinator(),
  ) {}

  async createBoard(
    user: AuthUser,
    board_data: {
      name: string;
      columns: string[];
      column_names: string[];
      column_colors?: string[];
      password?: string | null;
    },
    command?: CommandInput,
  ) {
    if (command) validateCommand(command);
    const receipts = new CommandReceiptsRepository(this.boardsRepo);
    const fingerprint = command
      ? commandFingerprint('http:board:create', board_data)
      : '';
    const receiptState: { replay: CommandReceipt | null } = { replay: null };
    let passwordHash: string | null = null;
    if (board_data.password && board_data.password.trim() !== '') {
      const saltRounds = 10;
      passwordHash = await bcrypt.hash(board_data.password.trim(), saltRounds);
    }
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
          if (current && !(await this.roleGet(current.id, user.sub, client)))
            throw new Error('ACCESS_DENIED');
          await this.sessions.final(client, user);
          return current;
        }
      }
      const created = await this.boardsRepo.createBoard(
        board_data.name,
        isGuest,
        expires_at,
        passwordHash,
        client,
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

    const boardId = board?.id ?? receiptState.replay?.refs.boardId;
    return {
      boardId,
      url: `/board/${boardId}`,
      createdAt: board?.created_at ?? null,
      ...(command
        ? {
            ok: true,
            status: 'applied',
            commandId: command.commandId,
            replayed: !!receiptState.replay,
            result: {
              refs: { boardId },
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

  async getBoardState(boardId: string, client?: PoolClient) {
    const board = await this.getBoardById(boardId, client);
    if (!board) throw new Error('BOARD_NOT_FOUND');

    const columns = await this.columnsRepo.getColumnsByBoard(boardId, client);
    const cards = await this.cardsService.getCardsByBoard(boardId, client);
    const comments = await this.commentsService.getCommentsByBoard(
      boardId,
      client,
    );
    return { columns, cards, comments, board: board };
  }

  async getBoardById(boardId: string, client?: PoolClient) {
    const board = await this.boardsRepo.getBoardById(boardId, client);
    return this.mapBoard(board);
  }

  private mapBoard<T extends BoardRow>(
    board: T | null,
  ):
    | (Omit<T, 'password_hash' | 'commit_revision' | 'last_activity_at'> & {
        board_type: 'protected' | 'public';
      })
    | null {
    if (!board) return null;
    const { password_hash, ...rest } = board;
    delete (rest as Partial<BoardRow>).commit_revision;
    delete (rest as Partial<BoardRow>).last_activity_at;
    return {
      ...rest,
      board_type: password_hash ? 'protected' : 'public',
    } as Omit<T, 'password_hash' | 'commit_revision' | 'last_activity_at'> & {
      board_type: 'protected' | 'public';
    };
  }

  async getBoardsByUser(
    user: AuthUser,
    ownerPage?: string,
    participantPage?: string,
    client?: PoolClient,
  ) {
    const ownerRequested = Math.max(Number(ownerPage) || 1, 1);
    const participantRequested = Math.max(Number(participantPage) || 1, 1);
    const totals = await this.boardsRepo.countBoardsByUser(user, client);

    const normalize = (total: number, requested: number) => {
      const pages = Math.max(1, Math.ceil(total / LIMIT));
      const page = Math.min(Math.max(requested, 1), pages);
      const offset = (page - 1) * LIMIT;
      return { total, pages, page, offset };
    };

    const ownerPg = normalize(totals.owner, ownerRequested);
    const participantPg = normalize(totals.participant, participantRequested);

    const [ownerBoards, participantBoards] = await Promise.all([
      this.boardsRepo.getBoardsByUser(
        user,
        'owner',
        LIMIT,
        ownerPg.offset,
        client,
      ),
      this.boardsRepo.getBoardsByUser(
        user,
        'participant',
        LIMIT,
        participantPg.offset,
        client,
      ),
    ]);

    return {
      columns: [
        {
          ...BOARDS_COLUMNS_CONFIG.owner,
          boards: ownerBoards.map((b) => this.mapBoard(b)),
          pagination: {
            total: ownerPg.total,
            pages: ownerPg.pages,
            page: ownerPg.page,
          },
        },
        {
          ...BOARDS_COLUMNS_CONFIG.participant,
          boards: participantBoards.map((b) => this.mapBoard(b)),
          pagination: {
            total: participantPg.total,
            pages: participantPg.pages,
            page: participantPg.page,
          },
        },
      ],
    };
  }

  async getUsersByBoard(boardId: string, client?: PoolClient) {
    const users = await this.usersRepo.getUsersByBoard(boardId, client);
    if (!users) return [];
    return Promise.all(
      users.map(async (row) => ({
        id: row.id,
        name: row.name,
        avatarUrl: await getAvatarUrl(row.id),
      })),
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

  async roleGet(boardId: string, userId: string, client?: PoolClient) {
    const board = await this.getBoardById(boardId, client);
    if (!board) throw new Error('BOARD_NOT_FOUND');
    const member = await this.boardsRepo.roleGet(boardId, userId, client);

    const isProtected = board.board_type === 'protected';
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
      phase: result!.phase,
      timers: result!.timers,
    };
  }

  @Cron('0 * * * *')
  async pruneCommandReceipts() {
    await new CommandReceiptsRepository(this.boardsRepo).prune();
  }

  @Cron('0 3 * * *')
  async cleanupExpiredBoards() {
    let deleted = 0;
    for (const id of await this.boardsRepo.getCleanupBoardIds(true)) {
      await this.coordinator.run(id, async () => {
        try {
          await this.boardsRepo.withBoardTransaction(id, (context) =>
            this.coordinator.beforeChange(context),
          );
        } catch (error: unknown) {
          if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
            return;
          throw error;
        }
        if (await this.boardsRepo.cleanupBoard(id, true)) {
          this.coordinator.deleted(id);
          deleted++;
        }
      });
    }
    console.log(`[cleanup] Deleted ${deleted} guest boards`);
  }

  @Cron('0 4 * * *')
  async closeInactiveBoards() {
    let closed = 0;
    for (const id of await this.boardsRepo.getCleanupBoardIds(false)) {
      await this.coordinator.run(id, async () => {
        try {
          await this.boardsRepo.withBoardTransaction(id, (context) =>
            this.coordinator.beforeChange(context),
          );
        } catch (error: unknown) {
          if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
            return;
          throw error;
        }
        const board = await this.boardsRepo.cleanupBoard(id, false);
        if (board) {
          this.coordinator.phase(board);
          closed++;
        }
      });
    }
    console.log(`[cleanup] Closed ${closed} boards due to inactivity`);
  }
}
