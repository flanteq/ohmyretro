import {
  assertActiveBoard,
  assertGuestBoardUnexpired,
  BoardExpiredError,
  lifecycleGeneration,
} from '../boards/trash/board-lifecycle';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { BoardsRepository } from '../boards/boards.repository';
import type { BoardTransaction } from '../boards/board-transaction';
import type { BoardRole } from '../boards/boards.policy';
import type { BoardRow } from '../boards/boards.types';
import { personalActionItemQuery } from './validation';
import { InputError } from '../common/runtime-validation';
import { DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES } from '../development/flags';
import { ActionItemsRepository } from './repository';
import { actionItemCapabilities, actionItemBoardCapabilities } from './policy';
import {
  ACTION_ITEM_LIMITS,
  ActionItemCore,
  ActionItemOperation,
  ActionItemCommand,
  Metadata,
  PersonalActionItemDashboardQuery,
  PersonalActionItemQuery,
  PersonalActionItemRow,
  PersonalActionItemSectionsQuery,
} from './types';

@Injectable()
export class ActionItemsService {
  constructor(
    readonly repo: ActionItemsRepository,
    private readonly boards: BoardsRepository,
    private readonly sessions: SessionService,
  ) {}
  async role(
    context: BoardTransaction,
    sub: string,
  ): Promise<BoardRole | null> {
    const member = await this.boards.roleGet(
      context.board.id,
      sub,
      context.client,
    );
    return member?.role ?? (context.board.password_hash ? null : 'participant');
  }
  async common(items: readonly ActionItemCore[], db: PoolClient) {
    if (!items.length) return [];
    const ids = [
      ...new Set(items.flatMap((i) => (i.assigneeId ? [i.assigneeId] : []))),
    ];
    const labels = new Map(
      (ids.length ? await this.repo.labels(ids, db) : []).map((label) => [
        label.id,
        label,
      ]),
    );
    return items.map((item) => ({
      ...item,
      assignee: item.assigneeId ? (labels.get(item.assigneeId) ?? null) : null,
    }));
  }
  async viewers(
    items: readonly ActionItemCore[],
    context: BoardTransaction,
    user: AuthUser,
    role: BoardRole | null,
  ) {
    return (await this.common(items, context.client)).map((item) => ({
      ...item,
      capabilities: actionItemCapabilities(context.board, role, user.sub, item),
    }));
  }
  async execute(
    context: BoardTransaction,
    user: AuthUser,
    op: ActionItemOperation,
    input: ActionItemCommand,
    role: BoardRole,
  ) {
    const board = context.board;
    if (board.is_guest) throw new Error('ACTION_ITEMS_GUEST_FORBIDDEN');
    const leader = role === 'owner' || role === 'moderator';
    const item =
      op === 'action-item:create'
        ? null
        : await this.repo.get(board.id, input.actionItemId!, context.client);
    if (op !== 'action-item:create' && !item)
      throw new Error('ACTION_ITEM_NOT_FOUND');
    if (op !== 'action-item:status:set') {
      if (!leader)
        throw new Error(
          op === 'action-item:create'
            ? 'ACTION_ITEM_CREATE_FORBIDDEN'
            : op === 'action-item:delete'
              ? 'ACTION_ITEM_DELETE_FORBIDDEN'
              : 'ACTION_ITEM_UPDATE_FORBIDDEN',
        );
      if (!['discussion', 'closed'].includes(board.phase))
        throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
    } else if (
      !actionItemCapabilities(
        board,
        role,
        user.sub,
        item!,
      ).allowedStatuses.includes(input.status!)
    )
      throw new Error('ACTION_ITEM_STATUS_FORBIDDEN');
    if (item && input.expectedVersion !== item.version)
      throw new Error('ACTION_ITEM_VERSION_CONFLICT');
    if (op === 'action-item:delete') {
      await this.repo.delete(board.id, item!.id, context.client);
      return { item: item!, changed: true, deleted: true as const };
    }
    const fields: Metadata =
      op === 'action-item:create'
        ? {
            title: input.title!.trim(),
            description: input.description!,
            assigneeId: input.assigneeId ?? null,
            dueDate: input.dueDate ?? null,
          }
        : {
            ...item!,
            ...input.patch,
            title: input.patch?.title?.trim() ?? item!.title,
          };
    if (op === 'action-item:create' && input.sourceCardId) {
      const source = await context.client.query(
        'SELECT c.id FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE c.id=$1 AND col.board_id=$2',
        [input.sourceCardId, board.id],
      );
      if (!source.rowCount) throw new Error('CARD_NOT_FOUND');
    }
    if (
      fields.assigneeId &&
      (op === 'action-item:create' || input.patch?.assigneeId !== undefined)
    ) {
      if (
        !(await this.repo.candidates(board.id, context.client)).some(
          (c) => c.id === fields.assigneeId,
        )
      )
        throw new Error('ACTION_ITEM_ASSIGNEE_INVALID');
    }
    const status =
      op === 'action-item:status:set'
        ? input.status!
        : (item?.status ?? 'open');
    const changed =
      !item ||
      item.title !== fields.title ||
      item.description !== fields.description ||
      item.assigneeId !== fields.assigneeId ||
      item.dueDate !== fields.dueDate ||
      item.status !== status;
    if (!changed) return { item, changed: false, deleted: false as const };
    if (
      !DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES &&
      fields.dueDate !== null &&
      fields.dueDate !== item?.dueDate &&
      fields.dueDate < (await this.repo.today(context.client))
    )
      throw new InputError('VALIDATION_ERROR', 'dueDate', 'DATE_IN_PAST');
    const budget = await this.repo.counts(board.id, context.client);
    const bytes =
      BigInt(budget.bytes) -
      BigInt(
        item ? Buffer.byteLength(item.title + item.description, 'utf8') : 0,
      ) +
      BigInt(Buffer.byteLength(fields.title + fields.description, 'utf8'));
    if (
      (!item && budget.total >= ACTION_ITEM_LIMITS.count) ||
      bytes > BigInt(ACTION_ITEM_LIMITS.textBytes)
    )
      throw new Error('ACTION_ITEM_LIMIT');
    return {
      changed: true,
      deleted: false as const,
      item: item
        ? await this.repo.update(item, { ...fields, status }, context.client)
        : await this.repo.create(
            board.id,
            input.sourceCardId ?? null,
            fields,
            context.client,
          ),
    };
  }
  async readBoard<T>(
    boardId: string,
    user: AuthUser,
    operation: (context: BoardTransaction, role: BoardRole) => Promise<T>,
  ) {
    return this.boards.transaction(async (db) => {
      await this.sessions.lock(db, user);
      const board = (
        await db.query<BoardRow>('SELECT * FROM boards WHERE id=$1 FOR SHARE', [
          boardId,
        ])
      ).rows[0];
      assertActiveBoard(board);
      await assertGuestBoardUnexpired(db, board);
      const context = { board, client: db };
      const role = await this.role(context, user.sub);
      if (!role) throw new Error('ACCESS_DENIED');
      const result = await operation(context, role);
      const value = {
        ...result,
        lifecycleGeneration: lifecycleGeneration(board),
      };
      await this.sessions.final(db, user);
      await assertGuestBoardUnexpired(db, board);
      return value;
    });
  }
  detail(boardId: string, id: string, user: AuthUser) {
    return this.readBoard(boardId, user, async (context, role) => {
      const item = await this.repo.get(boardId, id, context.client);
      if (!item) throw new Error('ACTION_ITEM_NOT_FOUND');
      return {
        ...(await this.repo.calendar(context.client)),
        actionItem: {
          ...(await this.viewers([item], context, user, role))[0],
          sourceCard: await this.repo.sourceCard(item, context.client),
        },
      };
    });
  }
  list(boardId: string, user: AuthUser) {
    return this.readBoard(boardId, user, async (context, role) => {
      const items = await this.repo.list(boardId, context.client);
      return {
        ...(await this.repo.calendar(context.client)),
        board: {
          id: context.board.id,
          lifecycleGeneration: lifecycleGeneration(context.board),
          name: context.board.name,
          phase: context.board.phase,
          anonymous: context.board.anonymous,
        },
        items: await this.viewers(items, context, user, role),
      };
    });
  }
  candidates(boardId: string, user: AuthUser) {
    return this.readBoard(boardId, user, async (context, role) => {
      const cap = actionItemBoardCapabilities(context.board, role);
      if (!cap.canCreate)
        throw new Error(
          cap.createUnavailableReason === 'guest'
            ? 'ACTION_ITEMS_GUEST_FORBIDDEN'
            : cap.createUnavailableReason === 'phase'
              ? 'ACTION_NOT_ALLOWED_IN_PHASE'
              : 'ACTION_ITEM_UPDATE_FORBIDDEN',
        );
      return {
        candidates: await this.repo.candidates(boardId, context.client),
      };
    });
  }
  deleteConfirmation(boardId: string, user: AuthUser) {
    return this.readBoard(boardId, user, async (context, role) => {
      if (role !== 'owner') throw new Error('BOARD_DELETE_FORBIDDEN');
      const counts = await this.repo.counts(boardId, context.client);
      return {
        boardId,
        lifecycleGeneration: lifecycleGeneration(context.board),
        commitRevision: context.board.commit_revision,
        actionItemsTotal: counts.total,
        actionItemsOpen: counts.open,
      };
    });
  }
  async personal(
    user: AuthUser,
    requested?: unknown,
    id?: string,
    filter?: unknown,
    sort?: unknown,
  ) {
    const query = personalActionItemQuery(requested, filter, sort);
    if (!id) return this.personalList(user, query);
    return this.boards.transaction(async (db) => {
      await this.sessions.lock(db, user);
      const found = (
        await db.query<{ source_board_id: string }>(
          'SELECT source_board_id FROM action_items WHERE id=$1 AND assignee_id=$2',
          [id, user.sub],
        )
      ).rows[0];
      if (!found) throw new Error('ACTION_ITEM_NOT_FOUND');
      const board = (
        await db.query<BoardRow>('SELECT * FROM boards WHERE id=$1 FOR SHARE', [
          found.source_board_id,
        ])
      ).rows[0];
      if (!board || board.trashed_at != null)
        throw new Error('ACTION_ITEM_NOT_FOUND');
      const assertAvailable = async () => {
        try {
          await assertGuestBoardUnexpired(db, board);
        } catch (error) {
          if (error instanceof BoardExpiredError)
            throw new Error('ACTION_ITEM_NOT_FOUND');
          throw error;
        }
      };
      await assertAvailable();
      const context = { board, client: db };
      const role = await this.role(context, user.sub);
      if (!role) throw new Error('ACTION_ITEM_NOT_FOUND');
      const item = await this.repo.get(board.id, id, db);
      if (!item || item.assigneeId !== user.sub)
        throw new Error('ACTION_ITEM_NOT_FOUND');
      const result = {
        ...(await this.repo.calendar(db)),
        actionItem: {
          ...(await this.viewers([item], context, user, role))[0],
          sourceCard: await this.repo.sourceCard(item, db),
          board: {
            id: board.id,
            lifecycleGeneration: lifecycleGeneration(board),
            name: board.name,
            phase: board.phase,
            createdAt: board.created_at.toISOString(),
            anonymous: board.anonymous,
          },
        },
      };
      await this.sessions.final(db, user);
      await assertAvailable();
      return result;
    });
  }

  async personalList(
    user: AuthUser,
    query: PersonalActionItemQuery | PersonalActionItemDashboardQuery,
  ) {
    return this.boards.transaction(async (db) => {
      await this.sessions.lock(db, user);
      // Authorization, totals, rows and capabilities linearize at this one SQL
      // statement snapshot. No locks on all historical assigned boards.
      const result = await this.repo.personal(user.sub, query, db);
      const items = result.items.map((row) => this.personalItem(row, user));
      await this.sessions.final(db, user);
      return {
        items,
        todayUtc: result.today_utc,
        today: result.today,
        timeZone: this.repo.timeZone,
        ...(result.counts ? { counts: result.counts } : {}),
        pagination: {
          total: result.total,
          page: result.page,
          pages: result.pages,
        },
      };
    });
  }

  async personalSections(
    user: AuthUser,
    query: PersonalActionItemSectionsQuery,
  ) {
    return this.boards.transaction(async (db) => {
      await this.sessions.lock(db, user);
      // Both sections, counts, UTC date and capability inputs share one SQL snapshot.
      const rows = await this.repo.personalSections(user.sub, query, db);
      const section = (id: 'overdue' | 'tasks') => {
        const row = rows.find((entry) => entry.section === id)!;
        return {
          items: row.items.map((item) => this.personalItem(item, user)),
          pagination: { total: row.total, page: row.page, pages: row.pages },
        };
      };
      const result = {
        todayUtc: rows[0].today_utc,
        today: rows[0].today,
        timeZone: this.repo.timeZone,
        activeTotal: rows[0].active_total,
        sections: { overdue: section('overdue'), tasks: section('tasks') },
      };
      await this.sessions.final(db, user);
      return result;
    });
  }

  private personalItem(row: PersonalActionItemRow, user: AuthUser) {
    const item: ActionItemCore = {
      id: row.id,
      boardId: row.source_board_id,
      sourceCardId: row.source_card_id,
      title: row.title,
      description: row.description,
      assigneeId: row.assignee_id,
      dueDate: row.due_date,
      status: row.status,
      version: row.wire_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    return {
      ...item,
      assignee: {
        id: user.sub,
        name: row.assignee_name,
        discriminator: user.sub,
      },
      capabilities: actionItemCapabilities(
        { phase: row.board_phase, is_guest: row.is_guest },
        row.viewer_role,
        user.sub,
        item,
      ),
      board: {
        id: item.boardId,
        lifecycleGeneration: row.board_lifecycle_generation ?? '0',
        name: row.board_name,
        phase: row.board_phase,
        createdAt: row.board_created_at,
        anonymous: row.board_anonymous,
      },
    };
  }
}
