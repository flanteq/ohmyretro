import {
  assertLifecycleGeneration,
  lifecycleGeneration,
} from '../trash/board-lifecycle';
import { readSavedSummary } from '../../ai-summary/read-model';
import { presentSummary, sourceFormat } from '../../ai-summary/document';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../../auth/auth.context';
import { SessionService } from '../../auth/session.service';
import { PreferencesService } from '../../auth/preferences.service';
import { BoardsService } from '../boards.service';
import type { BoardRow } from '../boards.types';
import {
  assertExportActive,
  BoardReport,
  EXPORT_LIMITS,
  ExportOptions,
  FrozenReport,
  ReportCard,
  ReportActionItem,
} from './export.types';

type ExportBoard = Pick<
  BoardRow,
  | 'id'
  | 'lifecycle_generation'
  | 'phase'
  | 'is_guest'
  | 'expires_at'
  | 'commit_revision'
  | 'created_at'
  | 'anonymous'
> & { protected: boolean };

@Injectable()
export class ExportRepository {
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    private readonly sessions: SessionService,
    private readonly boards: BoardsService,
    @Optional() private readonly preferences?: PreferencesService,
  ) {}

  // Abort retires this checkout, including its active query; never return a busy
  // connection to the pool or leave a timed-out Promise running in the background.
  async transaction<T>(
    user: AuthUser,
    signal: AbortSignal,
    operation: (db: PoolClient) => Promise<T>,
  ): Promise<T> {
    assertExportActive(signal);
    const db = await this.pool.connect();
    let retired = false;
    const abort = () => {
      if (retired) return;
      retired = true;
      db.release(true);
    };
    const connectionError = () => {};
    db.on('error', connectionError);
    signal.addEventListener('abort', abort, { once: true });
    try {
      assertExportActive(signal);
      await db.query('BEGIN');
      // PG16 on the supported Linux target observes a disconnected client while
      // SQL runs. Statement/transaction bounds remain in force on other hosts.
      await db.query(
        "SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='5s'; SET LOCAL idle_in_transaction_session_timeout='10s'; SET LOCAL client_connection_check_interval='100ms'",
      );
      await this.sessions.lock(db, user);
      assertExportActive(signal);
      const value = await operation(db);
      await db.query('COMMIT');
      return value;
    } catch (error) {
      if (!retired) {
        try {
          await db.query('ROLLBACK');
        } catch {
          abort();
        }
      }
      if (signal.aborted) assertExportActive(signal);
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      if (!retired) {
        db.removeListener('error', connectionError);
        db.release();
      }
    }
  }

  private async authorize(db: PoolClient, boardId: string, user: AuthUser) {
    const board = (
      await db.query<ExportBoard>(
        `SELECT id,phase,is_guest,expires_at,commit_revision,created_at,anonymous,lifecycle_generation,
         NULLIF(password_hash,'') IS NOT NULL AS protected
         FROM boards WHERE id=$1 AND trashed_at IS NULL FOR SHARE`,
        [boardId],
      )
    ).rows[0];
    if (!board) throw new Error('BOARD_NOT_FOUND');
    if (
      board.is_guest &&
      board.expires_at &&
      board.expires_at.getTime() <= Date.now()
    )
      throw new Error('BOARD_NOT_FOUND');
    if (
      !(await this.boards.roleGet(boardId, user.sub, db, {
        password_hash: board.protected ? 'protected' : null,
      }))
    )
      throw new Error('ACCESS_DENIED');
    const eligible = !!(
      await db.query(
        'SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2 AND qualified_at IS NOT NULL',
        [boardId, user.sub],
      )
    ).rowCount;
    return { board, eligible };
  }

  status(boardId: string, user: AuthUser, signal: AbortSignal) {
    return this.transaction(user, signal, async (db) => {
      const { board, eligible } = await this.authorize(db, boardId, user);
      const summary = await readSavedSummary(db, boardId);
      await this.sessions.final(db, user);
      assertExportActive(signal);
      return {
        lifecycleGeneration: lifecycleGeneration(board),
        canExport: board.phase === 'closed' && eligible,
        closed: board.phase === 'closed',
        authorsAllowed: !board.anonymous,
        formats: ['pdf', 'markdown'],
        aiSummary: {
          savedResultState: summary.state,
          included:
            board.phase === 'closed' &&
            eligible &&
            summary.state === 'complete',
        },
      };
    });
  }

  capture(
    boardId: string,
    user: AuthUser,
    options: ExportOptions,
    signal: AbortSignal,
    accepted?: () => void,
    deviceTimeZone?: string,
  ): Promise<FrozenReport> {
    return this.transaction(user, signal, async (db) => {
      const preferences = this.preferences
        ? await this.preferences.resolve(db, user, deviceTimeZone)
        : undefined;
      const { board, eligible } = await this.authorize(db, boardId, user);
      assertLifecycleGeneration(board, options.expectedLifecycleGeneration);
      if (!eligible) throw new Error('EXPORT_FORBIDDEN');
      if (board.phase !== 'closed') throw new Error('EXPORT_NOT_CLOSED');
      const includeAuthors = options.includeAuthors && !board.anonymous;
      accepted?.();
      const summary = await readSavedSummary(db, boardId);
      const includeAiSummary =
        options.includeAiSummary !== false && summary.state === 'complete';
      // First count IDs only, without touching potentially unbounded legacy text.
      const counts = (
        await db.query<Record<string, string>>(
          `
        WITH cols AS (SELECT id FROM board_columns WHERE board_id=$1),
        cards AS (SELECT c.id FROM column_cards c JOIN cols ON cols.id=c.column_id)
        SELECT (SELECT count(*) FROM cols) AS columns,
          (SELECT count(*) FROM cards) AS cards,
          (SELECT count(*) FROM card_comments c JOIN cards ON cards.id=c.card_id) AS comments,
          (SELECT count(*) FROM card_likes l JOIN cards ON cards.id=l.card_id) AS votes,
          (SELECT count(*) FROM action_items WHERE source_board_id=$1) AS "actionItems",
          (SELECT count(*) FROM board_members WHERE board_id=$1 AND qualified_at IS NOT NULL) AS participants`,
          [boardId],
        )
      ).rows[0];
      for (const key of [
        'columns',
        'cards',
        'comments',
        'votes',
        'actionItems',
        'participants',
      ] as const)
        if (BigInt(counts[key]) > BigInt(EXPORT_LIMITS[key]))
          throw new Error('EXPORT_TOO_LARGE');
      // Then bound all consumed text in SQL, including the title and repeated
      // author names. No raw text CTE/array is materialized before this check.
      const budget = (
        await db.query<{ bytes: string }>(
          `WITH cols AS NOT MATERIALIZED (SELECT id FROM board_columns WHERE board_id=$1),
           cards AS NOT MATERIALIZED (SELECT c.id FROM column_cards c JOIN cols ON cols.id=c.column_id)
           SELECT octet_length((SELECT COALESCE(name,'Retro Board') FROM boards WHERE id=$1))::bigint
           + octet_length($3::text) + 24
           + CASE WHEN $4::boolean THEN COALESCE((SELECT octet_length(COALESCE(edited_text,text))::bigint+96 FROM board_ai_summaries WHERE board_id=$1),0) ELSE 0 END
           + COALESCE((SELECT sum(octet_length(name)::bigint) FROM board_columns WHERE board_id=$1),0)
           + COALESCE((SELECT sum(octet_length(c.text)::bigint + octet_length(to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) + CASE WHEN $2 THEN COALESCE(octet_length(u.name),0) ELSE 0 END) FROM column_cards c JOIN cols ON cols.id=c.column_id LEFT JOIN users u ON u.id=c.author_id),0)
           + COALESCE((SELECT sum(octet_length(c.text)::bigint + octet_length(to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) + CASE WHEN $2 THEN COALESCE(octet_length(u.name),0) ELSE 0 END) FROM card_comments c JOIN cards ON cards.id=c.card_id LEFT JOIN users u ON u.id=c.author_id),0)
           + COALESCE((SELECT sum(octet_length(a.title)::bigint+octet_length(a.description)+octet_length(a.status)+COALESCE(octet_length(a.due_date::text),0)+COALESCE(octet_length(u.name),0)) FROM action_items a LEFT JOIN users u ON u.id=a.assignee_id WHERE a.source_board_id=$1),0)
           + COALESCE((SELECT sum(octet_length(u.name)::bigint + 3) FROM board_members m JOIN users u ON u.id=m.user_id WHERE m.board_id=$1 AND m.qualified_at IS NOT NULL),0) AS bytes`,
          [
            boardId,
            includeAuthors,
            board.created_at.toISOString(),
            includeAiSummary,
          ],
        )
      ).rows[0];
      if (BigInt(budget.bytes) > BigInt(EXPORT_LIMITS.sourceBytes))
        throw new Error('EXPORT_TOO_LARGE');
      const saved = includeAiSummary
        ? (
            await db.query<{
              text: string;
              generatedAt: string;
              result_schema_version: string;
              edited: boolean;
              editedAt: string | null;
            }>(
              `SELECT COALESCE(edited_text,text) AS text,COALESCE(edited_result_schema_version,result_schema_version) AS result_schema_version,edited_text IS NOT NULL AS edited,to_char(edited_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "editedAt",to_char(generated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "generatedAt" FROM board_ai_summaries WHERE board_id=$1`,
              [boardId],
            )
          ).rows[0]
        : undefined;
      const participants = (
        await db.query<{ name: string; legacy: boolean }>(
          `SELECT u.name,m.basis IN ('join','legacy_assignment') AS legacy
           FROM board_members m JOIN users u ON u.id=m.user_id
           WHERE m.board_id=$1 AND m.qualified_at IS NOT NULL
           ORDER BY m.qualified_at,m.user_id LIMIT $2`,
          [boardId, EXPORT_LIMITS.participants + 1],
        )
      ).rows;
      if (participants.length > EXPORT_LIMITS.participants)
        throw new Error('EXPORT_TOO_LARGE');
      const title = (
        await db.query<{ name: string }>(
          "SELECT COALESCE(name,'Retro Board') AS name FROM boards WHERE id=$1",
          [boardId],
        )
      ).rows[0].name;
      const columns = (
        await db.query<{ id: string; name: string }>(
          'SELECT id,name FROM board_columns WHERE board_id=$1 ORDER BY position,created_at,id LIMIT $2',
          [boardId, EXPORT_LIMITS.columns + 1],
        )
      ).rows;
      const cards = (
        await db.query<{
          id: string;
          column_id: string;
          parent_id: string | null;
          text: string;
          created: string;
          author: string | null;
          votes: number;
        }>(
          `
        SELECT c.id,c.column_id,c.parent_id,c.text,to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created,
          CASE WHEN $2 THEN u.name ELSE NULL END AS author,
          (SELECT count(*)::int FROM card_likes l WHERE l.card_id=c.id) AS votes
        FROM column_cards c JOIN board_columns col ON col.id=c.column_id LEFT JOIN users u ON u.id=c.author_id
        WHERE col.board_id=$1 ORDER BY c.created_at,c.id LIMIT $3`,
          [boardId, includeAuthors, EXPORT_LIMITS.cards + 1],
        )
      ).rows;
      const comments = (
        await db.query<{
          card_id: string;
          text: string;
          created: string;
          author: string | null;
        }>(
          `
        SELECT com.card_id,com.text,to_char(com.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created,CASE WHEN $2 THEN u.name ELSE NULL END AS author
        FROM card_comments com JOIN column_cards c ON c.id=com.card_id JOIN board_columns col ON col.id=c.column_id
        LEFT JOIN users u ON u.id=com.author_id WHERE col.board_id=$1 ORDER BY com.created_at,com.id LIMIT $3`,
          [boardId, includeAuthors, EXPORT_LIMITS.comments + 1],
        )
      ).rows;
      if (
        columns.length > EXPORT_LIMITS.columns ||
        cards.length > EXPORT_LIMITS.cards ||
        comments.length > EXPORT_LIMITS.comments
      )
        throw new Error('EXPORT_TOO_LARGE');
      const mapped = new Map<string, ReportCard>();
      for (const card of cards)
        mapped.set(card.id, {
          text: card.text,
          created: card.created,
          votes: card.votes,
          ...(card.author === null ? {} : { author: card.author }),
          comments: [],
          children: [],
        });
      for (const comment of comments)
        mapped.get(comment.card_id)!.comments.push({
          text: comment.text,
          created: comment.created,
          ...(comment.author === null ? {} : { author: comment.author }),
        });
      const actionItems = (
        await db.query<ReportActionItem>(
          `SELECT a.title,a.description,a.status,u.name AS assignee,a.due_date::text AS "dueDate" FROM action_items a LEFT JOIN users u ON u.id=a.assignee_id WHERE a.source_board_id=$1 ORDER BY a.created_at,a.id LIMIT $2`,
          [boardId, EXPORT_LIMITS.actionItems + 1],
        )
      ).rows;
      if (actionItems.length > EXPORT_LIMITS.actionItems)
        throw new Error('EXPORT_TOO_LARGE');
      const report: BoardReport = {
        ...(saved
          ? {
              aiSummary: {
                ...presentSummary(saved.text, saved.result_schema_version),
                generatedAt: saved.generatedAt,
                edited: saved.edited,
                editedAt: saved.editedAt,
                sourceFormat: sourceFormat(saved.result_schema_version),
              },
            }
          : {}),
        participants: participants.map((participant) => participant.name),
        participantsMayBeIncomplete: participants.some(
          (participant) => participant.legacy,
        ),
        actionItems,
        title,
        created: board.created_at.toISOString(),
        captured: new Date().toISOString(),
        phase: 'closed',
        columns: columns.map((column) => ({
          name: column.name,
          cards: cards
            .filter(
              (card) => card.column_id === column.id && card.parent_id === null,
            )
            .map((card) => mapped.get(card.id)!),
        })),
      };
      for (const card of cards)
        if (card.parent_id) {
          const parent = mapped.get(card.parent_id);
          if (!parent) throw new Error('EXPORT_UNAVAILABLE');
          parent.children.push(mapped.get(card.id)!);
        }
      if (
        Buffer.byteLength(JSON.stringify(report), 'utf8') >
        EXPORT_LIMITS.sourceBytes
      )
        throw new Error('EXPORT_TOO_LARGE');
      await this.sessions.final(db, user);
      assertExportActive(signal);
      return {
        report,
        lifecycleGeneration: lifecycleGeneration(board),
        revision: String(board.commit_revision),
        ...(preferences ? { timeZone: preferences.effectiveTimeZone } : {}),
      };
    });
  }

  handoff(
    boardId: string,
    user: AuthUser,
    frozen: FrozenReport,
    signal: AbortSignal,
    send: () => void,
  ) {
    const generation = user.session?.generation;
    return this.transaction(user, signal, async (db) => {
      const { board, eligible } = await this.authorize(db, boardId, user);
      assertLifecycleGeneration(board, frozen.lifecycleGeneration);
      if (!eligible) throw new Error('EXPORT_FORBIDDEN');
      if (
        board.phase !== 'closed' ||
        String(board.commit_revision) !== frozen.revision
      )
        throw new Error('EXPORT_STATE_CHANGED');
      await this.sessions.final(db, user);
      assertExportActive(signal);
      this.sessions.current(user.session);
      if (user.session?.generation !== generation)
        throw new Error('AUTH_UNAUTHORIZED');
      if (
        board.is_guest &&
        board.expires_at &&
        board.expires_at.getTime() <= Date.now()
      )
        throw new Error('BOARD_NOT_FOUND');
      // No awaits between the final synchronous guards and HTTP enqueue.
      send();
    });
  }
}
