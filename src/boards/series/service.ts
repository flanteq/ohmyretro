import {
  assertLifecycleGeneration,
  lifecycleGeneration,
} from '../trash/board-lifecycle';
import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import type { AuthUser } from '../../auth/auth.context';
import { SessionService } from '../../auth/session.service';
import { RateLimiter } from '../../auth/rate-limiter';
import { BoardsRepository } from '../boards.repository';
import { BoardCoordinator } from '../board-coordinator';
import { CommandReceiptsRepository } from '../command-receipts.repository';
import { ColumnsRepository } from '../../columns/columns.repository';
import { columnColor } from '../../columns/column-colors';
import { text } from '../../common/runtime-validation';
import { actionItemCapabilities } from '../../action-items/policy';
import type { ActionItemCore } from '../../action-items/types';
import { AnalyticsVectorCapability } from '../../ai-analytics/capability';
import {
  SeriesRepository,
  type InheritedRow,
  type SeriesReadRow,
} from './repository';
import { continuationCapability } from './types';
import { continueInput } from './validation';
export class SeriesConflict extends Error {
  constructor() {
    super('SERIES_CONTINUATION_CONFLICT');
  }
}
@Injectable()
export class SeriesService {
  constructor(
    private readonly boards: BoardsRepository,
    private readonly repo: SeriesRepository,
    private readonly sessions: SessionService,
    private readonly coordinator: BoardCoordinator,
    private readonly receipts: CommandReceiptsRepository,
    private readonly columns: ColumnsRepository,
    private readonly rates: RateLimiter,
    @Optional() private readonly analytics?: AnalyticsVectorCapability,
  ) {}
  mine(user: AuthUser) {
    return this.sessions.read(user, async (db) => ({
      series:
        user.type === 'guest'
          ? []
          : await this.repo.mine(db, user.sub, this.analytics?.storageReady),
    }));
  }
  async rename(user: AuthUser, id: string, name: string) {
    this.rates.take('actor', user.sub);
    this.rates.take('board', id);
    const release = this.rates.admit(user.sub, id);
    let refreshBoards: string[] = [];
    try {
      return await this.boards.transaction(async (db) => {
        await this.sessions.lock(db, user);
        if (user.type === 'guest') throw new Error('ACCESS_DENIED');
        const current = await this.repo.lock(db, id);
        if (!current) throw new Error('SERIES_NOT_FOUND');
        const boardIds = await this.repo.lockOwnedMeetings(db, id, user.sub);
        const changed = current.name !== name;
        const series = changed ? await this.repo.rename(db, id, name) : current;
        await this.sessions.final(db, user);
        if (changed) refreshBoards = boardIds;
        return series;
      });
    } catch (error) {
      if (!(error as { commitUnknown?: boolean })?.commitUnknown)
        refreshBoards = [];
      throw error;
    } finally {
      // Queue after any in-flight snapshot, including when COMMIT may have
      // succeeded but its reply was lost.
      await Promise.all(
        refreshBoards.map((boardId) =>
          this.coordinator.run(boardId, () => {
            this.coordinator.dirty(boardId);
            return Promise.resolve();
          }),
        ),
      ).finally(release);
    }
  }
  async context(user: AuthUser, id: string) {
    return this.sessions.read(user, async (db) => {
      const r = await this.repo.context(db, user.sub, id);
      this.assertRead(r);
      const capability = continuationCapability(r.board!, r.role);
      const leader = r.role === 'owner' || r.role === 'moderator';
      return {
        boardId: id,
        lifecycleGeneration: lifecycleGeneration(r.board!),
        phase: r.board!.phase,
        isGuest: r.board!.is_guest,
        series: r.series,
        continuation: {
          ...capability,
          ...(leader
            ? {
                version: r.version,
                mode: r.childId && !r.live ? 'replacement' : 'next',
                ...(capability.canContinue && r.live
                  ? { canContinue: false, unavailableReason: 'occupied' }
                  : {}),
                ...(r.existingBoard ? { existingBoard: r.existingBoard } : {}),
              }
            : {}),
        },
        seed: {
          columns: r.columns.map((c, i) => ({
            ...c,
            color: columnColor(c.color, i),
          })),
          accessMode: r.board!.password_hash ? 'protected' : 'public',
          hide_ideas: r.board!.hide_ideas ?? false,
          hide_votes: r.board!.hide_votes ?? false,
          anonymous: r.board!.anonymous ?? false,
        },
      };
    });
  }
  private assertRead(row: { found: boolean; accessible: boolean }) {
    if (!row.found) throw new Error('BOARD_NOT_FOUND');
    if (!row.accessible) throw new Error('ACCESS_DENIED');
  }
  private page(row: SeriesReadRow) {
    this.assertRead(row);
    return {
      series: row.series,
      lifecycleGeneration: row.lifecycleGeneration ?? '0',
      items: row.items,
      pagination: { total: row.total, pages: row.pages, page: row.page },
    };
  }
  history(user: AuthUser, id: string, page: number) {
    return this.sessions.read(user, async (db) =>
      this.page(await this.repo.history(db, user.sub, id, page)),
    );
  }
  inherited(user: AuthUser, id: string, page: number) {
    return this.sessions.read(user, async (db) => {
      const row = await this.repo.inherited(db, user.sub, id, page),
        base = this.page(row);
      const items = (row.items as unknown as InheritedRow[]).map((r) => {
        const item: ActionItemCore = {
          id: r.id,
          boardId: r.source_board_id,
          sourceCardId: r.source_card_id,
          title: r.title,
          description: r.description,
          assigneeId: r.assignee_id,
          dueDate: r.due_date_wire,
          status: r.status,
          version: r.wire_version,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
        return {
          ...item,
          assignee: r.assignee_id
            ? {
                id: r.assignee_id,
                name: r.assignee_name,
                discriminator: r.assignee_id,
              }
            : null,
          capabilities: actionItemCapabilities(
            { phase: r.board_phase, is_guest: r.is_guest },
            r.viewer_role,
            user.sub,
            item,
          ),
          board: {
            id: r.source_board_id,
            lifecycleGeneration: r.board_lifecycle_generation ?? '0',
            name: r.board_name,
            phase: r.board_phase,
            createdAt: r.board_created_at,
            anonymous: r.board_anonymous,
          },
        };
      });
      return {
        ...base,
        todayUtc: row.todayUtc,
        today: row.today,
        timeZone: row.timeZone,
        items,
      };
    });
  }
  async continue(user: AuthUser, parentId: string, raw: unknown) {
    const input = continueInput(raw);
    const fingerprint = this.sessions.fingerprint('http:board:continue', {
      parentId,
      ...input,
      commandId: undefined,
      issuedAt: undefined,
    });
    this.rates.take('actor', user.sub);
    this.rates.take('board', parentId);
    const release = this.rates.admit(user.sub, parentId);
    let committed = false;
    try {
      const outcome = await this.coordinator.run(parentId, async () => {
        const result = await this.boards.transaction(async (db) => {
          await this.sessions.lock(db, user);
          const parent = await this.repo.board(db, parentId, user.sub, true);
          if (parent)
            this.coordinator.rememberBoard({
              id: parentId,
              anonymous: parent.board.anonymous ?? false,
            });
          const replay = await this.receipts.lookup(
            db,
            user.sub,
            parentId,
            'http:board:continue',
            input,
            fingerprint,
          );
          if (!parent && replay) {
            await this.sessions.final(db, user);
            return { replayed: true, childId: undefined, revision: undefined };
          }
          if (parent)
            assertLifecycleGeneration(
              parent.board,
              input.expectedLifecycleGeneration,
            );
          if (replay) {
            await this.sessions.final(db, user);
            return {
              replayed: true,
              childId: replay.refs.boardId!,
              revision: undefined,
            };
          }
          if (!parent) throw new Error('BOARD_NOT_FOUND');
          if (!parent.role) throw new Error('ACCESS_DENIED');
          const { board, role } = parent;
          if (board.is_guest) throw new Error('SERIES_GUEST_FORBIDDEN');
          if (role !== 'owner' && role !== 'moderator')
            throw new Error('SERIES_CONTINUE_FORBIDDEN');
          if (board.phase !== 'closed')
            throw new Error('SERIES_PARENT_NOT_CLOSED');
          if (board.series_id) await this.repo.lock(db, board.series_id);
          const slot = await this.repo.slot(db, parentId);
          if (slot.version !== input.expectedContinuationVersion)
            throw new Error('SERIES_CONTINUATION_STALE');
          if (slot.live) throw new SeriesConflict();
          if (board.series_id) {
            if (input.seriesName !== undefined)
              throw new Error('VALIDATION_ERROR');
          } else
            text(
              input.seriesName,
              'seriesName',
              150,
              'VALIDATION_ERROR',
              'VALIDATION_ERROR',
              true,
            );
          let seriesId = board.series_id;
          if (!seriesId) {
            seriesId = randomUUID();
            await db.query('INSERT INTO retro_series(id,name) VALUES($1,$2)', [
              seriesId,
              input.seriesName!.trim(),
            ]);
            await db.query(
              'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
              [parentId, seriesId],
            );
            await db.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
              parentId,
              seriesId,
            ]);
          }
          const childId = randomUUID();
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [childId, seriesId, slot.tailId],
          );
          const hash =
            input.board.access.mode === 'protected'
              ? await bcrypt.hash(input.board.access.password, 10)
              : null;
          // Actor authorizes the command; owner/membership and retention are independently server-resolved.
          await db.query(
            'INSERT INTO boards(id,name,is_guest,expires_at,password_hash,series_id,hide_ideas,hide_votes,anonymous) VALUES($1,$2,false,NULL,$3,$4,$5,$6,$7)',
            [
              childId,
              input.board.name.trim(),
              hash,
              seriesId,
              input.board.hide_ideas ?? board.hide_ideas ?? false,
              input.board.hide_votes ?? board.hide_votes ?? false,
              input.board.anonymous ?? board.anonymous ?? false,
            ],
          );
          const leaders = await this.boards.getBoardRoles(parentId, db);
          if (leaders.filter((m) => m.role === 'owner').length !== 1)
            throw new Error('SERVER_ERROR');
          for (const member of leaders.filter(
            (m) => m.role === 'owner' || m.role === 'moderator',
          )) {
            await db.query(
              `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,$3,clock_timestamp(),$4)`,
              [childId, member.user_id, member.role, member.role],
            );
          }
          for (const [i, col] of input.board.columns.entries())
            await this.columns.createColumn(
              childId,
              col.name.trim(),
              col.color,
              i,
              db,
            );
          const revision = (
            await db.query<{ commit_revision: string }>(
              'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1 RETURNING commit_revision',
              [parentId],
            )
          ).rows[0].commit_revision;
          await this.receipts.record(
            db,
            user.sub,
            parentId,
            'http:board:continue',
            input,
            fingerprint,
            parentId,
            true,
            { boardId: childId, previousBoardId: parentId, seriesId },
            [],
            revision,
          );
          await this.sessions.final(db, user);
          return { replayed: false, childId, revision };
        });
        committed = true;
        if (!result.replayed) {
          this.coordinator.remember(parentId, result.revision!);
          this.coordinator.dirty(parentId);
          this.coordinator.emit(parentId, 'event:series:invalidate', {
            boardId: parentId,
          });
        }
        return result;
      });
      const child = outcome.childId
        ? await this.sessions.read(user, (db) =>
            this.repo.disclosure(db, user.sub, parentId, outcome.childId),
          )
        : null;
      return {
        ok: true as const,
        status: 'applied' as const,
        commandId: input.commandId,
        ...(child
          ? { lifecycleGeneration: input.expectedLifecycleGeneration ?? '0' }
          : {}),
        replayed: outcome.replayed,
        result: child
          ? {
              refs: {
                boardId: child.id,
                previousBoardId: parentId,
                seriesId: child.series_id,
              },
            }
          : { refs: {}, resourceGone: true },
        stream: null,
        needsSync: this.coordinator.hasDirty(parentId),
        ...(child ? { url: `/board/${child.id}` } : {}),
      };
    } catch (error: unknown) {
      if (committed && error && typeof error === 'object')
        Object.assign(error, { commitUnknown: true });
      if (
        error &&
        typeof error === 'object' &&
        'commitUnknown' in error &&
        error.commitUnknown
      )
        this.coordinator.dirty(parentId);
      throw error;
    } finally {
      release();
    }
  }
}
