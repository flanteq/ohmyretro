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
  ) {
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
          board_data.column_names[board_data.columns[i]],
          board_data.column_colors?.[board_data.columns[i]] ??
            DEFAULT_COLUMN_COLORS[board_data.columns[i]],
          i,
          client,
        );
      }
      await this.boardsRepo.addOwner(created.id, user, client);
      return created;
    });

    console.log(`[board] Board ${board_data.name} (${board.id}) created`);

    return {
      boardId: board.id,
      url: `/board/${board.id}`,
      createdAt: board.created_at,
    };
  }

  async deleteBoard(
    boardId: string
  ) {
    const board = await this.boardsRepo.deleteBoard( boardId );
    if (!board) throw new Error('BOARD_NOT_FOUND');
    console.log(`[board] Board ${board.name} (${board.id}) deleted`);
    return board;
  }

  async getBoardState(
    boardId: string
  ) {
    const board = await this.getBoardById(boardId);
    if (!board) throw new Error('BOARD_NOT_FOUND');

    let columns = await this.columnsRepo.getColumnsByBoard( boardId );
    const cards = await this.cardsService.getCardsByBoard( boardId );
    const comments = await this.commentsService.getCommentsByBoard( boardId );
    return { columns, cards, comments, board: board };
  }

  async getBoardById(
    boardId: string, client?: PoolClient) {
    const board = await this.boardsRepo.getBoardById( boardId, client);
    return this.mapBoard(board);
  }

  private mapBoard(board:any){
    if (!board) return null;
    const { password_hash, ...rest } = board;
    return {
      ...rest,
      board_type: password_hash ? 'protected' : 'public'
    };
  }

  async getBoardsByUser(
    user: AuthUser,
    ownerPage?: string,
    participantPage?: string,
  ) {
    const ownerRequested = Math.max(Number(ownerPage) || 1, 1);
    const participantRequested = Math.max(Number(participantPage) || 1, 1);
    const totals = await this.boardsRepo.countBoardsByUser(user);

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
      ),
      this.boardsRepo.getBoardsByUser(
        user,
        'participant',
        LIMIT,
        participantPg.offset,
      ),
    ]);

    return {
      columns: [
        {
          ...BOARDS_COLUMNS_CONFIG.owner,
          boards: ownerBoards.map(b => this.mapBoard(b)),
          pagination: {
            total: ownerPg.total,
            pages: ownerPg.pages,
            page: ownerPg.page,
          },
        },
        {
          ...BOARDS_COLUMNS_CONFIG.participant,
          boards: participantBoards.map(b => this.mapBoard(b)),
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
    boardId: string
  ) {
    const users = await this.usersRepo.getUsersByBoard( boardId );
    if (!users) return [];
    return users.map(row => ({
      id: row.id,
      name: row.name,
      avatarUrl: getAvatarUrl(row.id)
    }));
  }

  async getUserLikesCount(
    boardId: string,
    user: AuthUser, client?: PoolClient) {
    const likes = await this.boardsRepo.getUserLikesCount( boardId, user, client);
    return likes.count;
  }

  async roleGet(
    boardId: string,
    userId: string, client?: PoolClient) {
    const board = await this.getBoardById( boardId, client );
    if( !board ) throw new Error('BOARD_NOT_FOUND');
    const member = await this.boardsRepo.roleGet( boardId, userId, client);

    const isProtected = board.board_type === 'protected';
    if ( isProtected ) return member?.role ?? null;
    if ( member?.role ) return member.role;
    return 'participant';
  }

  async roleSet(
    boardId: string,
    userId: string,
    role: string,
    type: string, client?: PoolClient) {
    const result = await this.boardsRepo.roleSet( boardId, userId, role, type, client);
    return {
      client: result.user_id,
      role: result.role
    };
  }

  async changePhase(
    boardId: string,
    nextPhase: RetroPhase,
    client?: PoolClient,
  ) {
    const board = await this.getBoardById( boardId, client );
    const current = board.phase;
    if( current == nextPhase ) return null;
    if (nextPhase === 'created') throw new Error('PHASE_INVALID_TARGET');
    if (current === 'closed') throw new Error('PHASE_BOARD_CLOSED');
    const allowed = PHASE_TRANSITIONS[current] || [];
    if (!allowed.includes( nextPhase )) throw new Error('PHASE_INVALID_TRANSITION');
    const result = await this.boardsRepo.changePhase(boardId, nextPhase, current, client);
    return {
      phase: result.phase,
      timers: result.timers,
    }
  }

  @Cron('0 3 * * *')
  async cleanupExpiredBoards() {
    let deleted=0;
    for (const id of await this.boardsRepo.getCleanupBoardIds(true)) {
      await this.coordinator.run(id, async () => {
        if (await this.boardsRepo.cleanupBoard(id,true)) { this.coordinator.deleted(id); deleted++; }
      });
    }
    console.log(`[cleanup] Deleted ${deleted} guest boards`);
  }

  @Cron('0 4 * * *')
  async closeInactiveBoards() {
    let closed=0;
    for (const id of await this.boardsRepo.getCleanupBoardIds(false)) {
      await this.coordinator.run(id, async () => {
        const board=await this.boardsRepo.cleanupBoard(id,false);
        if (board) { this.coordinator.phase(board); closed++; }
      });
    }
    console.log(`[cleanup] Closed ${closed} boards due to inactivity`);
  }
}
