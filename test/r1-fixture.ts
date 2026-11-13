import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { BoardsRepository } from '../src/boards/boards.repository';
import { BoardsService } from '../src/boards/boards.service';
import { BoardsGateway } from '../src/boards/boards.gateway';
import { BoardCoordinator } from '../src/boards/board-coordinator';
import { CardsRepository } from '../src/cards/cards.repository';
import { CardsService } from '../src/cards/cards.service';
import { CommentsRepository } from '../src/comments/comments.repository';
import { CommentsService } from '../src/comments/comments.service';
import { ColumnsRepository } from '../src/columns/columns.repository';
import { UsersRepository } from '../src/users/users.repository';
import { PermissionService } from '../src/permissions/permissions.service';
import { TimerRepository } from '../src/timer/timer.repository';

export const r1Enabled = process.env.RUN_R1_PG_TESTS === '1';
export const r1Describe = r1Enabled ? describe : describe.skip;
export const migration004 = () =>
  readFileSync(
    join(__dirname, '../migrations/004_board_integrity.sql'),
    'utf8',
  );

export async function r1Fixture(upgrade = true) {
  let target: URL;
  try {
    target = new URL(process.env.CREATE_R1_TEST_DATABASE_URL || '');
  } catch {
    throw new Error('Explicit CREATE_R1_TEST_DATABASE_URL required');
  }
  if (
    target.hostname !== 'db' ||
    target.port !== '5432' ||
    target.pathname !== '/retro_r1_test_20261113' ||
    !['postgres:', 'postgresql:'].includes(target.protocol)
  )
    throw new Error('R1 tests require the isolated QA database');
  const admin = new Pool({
    connectionString: target.href,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const schema = `r1_${randomBytes(8).toString('hex')}`;
  const identity = await admin.query(
    'SELECT current_database() AS name, inet_server_addr() AS address',
  );
  expect(identity.rows[0].name).toBe('retro_r1_test_20261113');
  expect(identity.rows[0].address).not.toBeNull();
  await admin.query(
    'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public',
  );
  await admin.query(`DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='board_role') THEN
      CREATE TYPE public.board_role AS ENUM('owner','moderator','participant','readonly');
    END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='board_phase') THEN
      CREATE TYPE public.board_phase AS ENUM('created','brainstorm','voting','discussion','closed');
    END IF;
  END $$`);
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const config = {
    connectionString: target.href,
    options: `-c search_path=${schema},public`,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    lock_timeout: 10000,
  };
  const pool = new Pool({ ...config, max: 10 });
  const observer = new Pool({ ...config, max: 4 });
  try {
    for (const name of [
      '001_init.sql',
      '002_board_phase.sql',
      '003_reset_inactive_timers.sql',
    ])
      await pool.query(
        readFileSync(join(__dirname, '../migrations', name), 'utf8'),
      );
    if (upgrade) {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query(migration004());
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally {
        db.release();
      }
    }
  } catch (error) {
    await pool.end();
    await observer.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
    throw error;
  }
  const boards = new BoardsRepository(pool);
  const cardsRepo = new CardsRepository(pool);
  const cards = new CardsService(cardsRepo);
  const comments = new CommentsService(new CommentsRepository(pool));
  const coordinator = new BoardCoordinator();
  const service = new BoardsService(
    boards,
    new ColumnsRepository(pool),
    cards,
    comments,
    new UsersRepository(pool),
    coordinator,
  );
  const permission = new PermissionService(service);
  const timers = new TimerRepository(pool);
  const gateway = new BoardsGateway(
    service,
    cards,
    comments,
    timers,
    boards,
    permission,
    { regenerate: async () => [] } as any,
    coordinator,
  );
  const events: { event: string; payload: any; boardId: string }[] = [];
  gateway.server = {
    to: (boardId: string) => ({
      emit: (event: string, payload: any) =>
        events.push({ event, payload, boardId }),
    }),
  } as any;
  const user = async (type = 'guest') => {
    const actor = { sub: randomUUID(), name: 'R1 fixture', type };
    await pool.query('INSERT INTO users(id,name,type) VALUES($1,$2,$3)', [
      actor.sub,
      actor.name,
      type,
    ]);
    return actor as any;
  };
  const board = async (
    owner: any,
    phase = 'brainstorm',
    password: string | null = null,
  ) => {
    const made = await service.createBoard(owner, {
      name: 'R1 fixture',
      columns: ['0', '1'],
      column_names: ['Good', 'Improve'],
      password,
    });
    await boards.changePhase(made.boardId, phase as any);
    const columns = await pool.query(
      'SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position',
      [made.boardId],
    );
    return {
      id: made.boardId,
      columns: columns.rows.map((row) => row.id) as string[],
    };
  };
  const socket = (actor: any, boardId: string) => {
    const client: any = {
      id: randomUUID(),
      connected: true,
      data: { user: actor },
      emit: (event, payload) => events.push({ boardId, event, payload }),
    };
    (gateway as any).socketToUser.set(client.id, `${boardId}:${actor.sub}`);
    return client;
  };
  return {
    pool,
    observer,
    config,
    schema,
    boards,
    cards,
    cardsRepo,
    comments,
    coordinator,
    service,
    permission,
    timers,
    gateway,
    events,
    user,
    board,
    socket,
    async close() {
      gateway.onModuleDestroy();
      await pool.end();
      await observer.end();
      try {
        await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    },
  };
}

export function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
