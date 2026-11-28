import { SessionService } from '../src/auth/session.service';
import { registerPrincipal, testSettings, testRates } from './auth-fixture';
import { stub, gatewayInternals, FixtureSocket } from './test-types';
import type {
  AuthUser,
  AuthUserType,
  AuthUserExtended,
} from '../src/auth/auth.context';
import type { RetroPhase } from '../src/boards/boards.policy';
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
  const identity = await admin.query<{
    name: string;
    address: string | null;
    port: number;
  }>(
    'SELECT current_database() AS name, inet_server_addr() AS address, inet_server_port() AS port',
  );
  expect(identity.rows[0].name).toBe('retro_r1_test_20261113');
  expect(identity.rows[0].address).not.toBeNull();
  expect(identity.rows[0].port).toBe(5432);
  await admin.query<Record<string, unknown>>(
    'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public',
  );
  await admin.query<Record<string, unknown>>(`DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='board_role') THEN
      CREATE TYPE public.board_role AS ENUM('owner','moderator','participant','readonly');
    END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='board_phase') THEN
      CREATE TYPE public.board_phase AS ENUM('created','brainstorm','voting','discussion','closed');
    END IF;
  END $$`);
  await admin.query<Record<string, unknown>>(`CREATE SCHEMA "${schema}"`);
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
        await db.query<Record<string, unknown>>('BEGIN');
        await db.query(migration004());
        await db.query<Record<string, unknown>>('COMMIT');
      } catch (error) {
        await db.query<Record<string, unknown>>('ROLLBACK');
        throw error;
      } finally {
        db.release();
      }
    }
    if (upgrade)
      await pool.query(
        readFileSync(
          join(__dirname, '../migrations/005_board_sync.sql'),
          'utf8',
        ),
      );
    for (const name of [
      '006_auth_identity.sql',
      '007_auth_sessions.sql',
      '008_avatar_metadata.sql',
      '009_board_admissions.sql',
      '010_board_participation.sql',
      '011_action_items.sql',
      '012_board_member_qualification.sql',
      '013_action_item_cancellation.sql',
      '014_retro_series.sql',
      '015_board_visibility.sql',
      '016_board_anonymity.sql',
      '018_user_preferences.sql',
      '019_add_palette_presets.sql',
      '020_ai_summary_queue.sql',
      ...(upgrade ? ['021_board_trash.sql'] : []),
      '022_ai_summary_configurable_quota.sql',
      '023_ai_summary_manual_edits.sql',
    ])
      await pool.query(
        readFileSync(join(__dirname, '../migrations', name), 'utf8'),
      );
  } catch (error) {
    await pool.end();
    await observer.end();
    await admin.query<Record<string, unknown>>(
      `DROP SCHEMA "${schema}" CASCADE`,
    );
    await admin.end();
    throw error;
  }
  const settings = testSettings();
  const sessions = new SessionService(pool, settings);
  const boards = new BoardsRepository(pool);
  const cardsRepo = new CardsRepository(pool);
  const cards = new CardsService(cardsRepo);
  const comments = new CommentsService(new CommentsRepository(pool));
  const coordinator = new BoardCoordinator(settings);
  const service = new BoardsService(
    boards,
    new ColumnsRepository(pool),
    cards,
    comments,
    new UsersRepository(pool),
    sessions,
    coordinator,
  );
  const permission = new PermissionService(service);
  const timers = new TimerRepository(pool);
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'r1-pg-test-only';
  const gateway = new BoardsGateway(
    service,
    cards,
    comments,
    timers,
    boards,
    permission,
    stub({
      regenerate: () => Promise.resolve([]),
      getOrCreate: () => Promise.resolve([]),
      clear: () => {},
    }),
    sessions,
    settings,
    testRates(),
    coordinator,
  );
  const events: {
    event: string;
    payload: unknown;
    boardId: string;
    socketId?: string;
  }[] = [];
  gateway.server = stub({
    to: (boardId: string) => ({
      emit: (event: string, payload: unknown) =>
        events.push({ event, payload, boardId }),
    }),
  });
  const fixtureGateway = installFixtureCommands(gateway);
  const user = async (type: AuthUserType = 'guest') => {
    const actor: AuthUserExtended = {
      sub: randomUUID(),
      name: 'R1 fixture',
      avatarUrl: null,
      type,
    };
    await pool.query<Record<string, unknown>>(
      "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,$2,$3,CASE WHEN $3 IN ('google','github','ldap') THEN $1::text ELSE NULL END)",
      [actor.sub, actor.name, type],
    );
    await registerPrincipal(actor, pool, sessions);
    return actor;
  };
  const board = async (
    owner: AuthUser,
    phase: RetroPhase = 'brainstorm',
    password: string | null = null,
  ) => {
    const made = await service.createBoard(owner, {
      name: 'R1 fixture',
      columns: ['0', '1'],
      column_names: ['Good', 'Improve'],
      password,
    });
    if (!made.boardId) throw new Error('Fixture board was not created');
    await boards.changePhase(made.boardId, phase);
    const columns = await pool.query<{ id: string }>(
      'SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position',
      [made.boardId],
    );
    return {
      id: made.boardId,
      columns: columns.rows.map((row) => row.id),
    };
  };
  const socket = (actor: AuthUser, boardId: string) => {
    const client = stub<FixtureSocket>({
      id: randomUUID(),
      connected: true,
      leave: () => {},
      data: { user: actor, authSession: actor.session!.id },
      emit: (event: string, payload: unknown) => {
        if (event === 'board:event')
          for (const change of (
            payload as { changes: { event: string; payload: unknown }[] }
          ).changes)
            events.push({ boardId, socketId: client.id, ...change });
        else if (event === 'board:signal')
          events.push({
            boardId,
            socketId: client.id,
            event: (payload as { event: string }).event,
            payload: (payload as { payload: unknown }).payload,
          });
      },
    });
    const joinRequestId = randomUUID();
    client.data.boardBinding = {
      boardId,
      joinRequestId,
      boardProtocol: 'anonymous-v3',
    };
    gatewayInternals(gateway).socketToUser.set(
      client.id,
      `${boardId}:${actor.sub}`,
    );
    gatewayInternals(gateway).sockets.set(client.id, client);
    coordinator.subscribe(client.id, boardId, joinRequestId);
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
    sessions,
    settings,
    gateway: fixtureGateway,
    events,
    user,
    board,
    socket,
    async close() {
      gateway.onModuleDestroy();
      sessions.onModuleDestroy();
      await pool.end();
      await observer.end();
      try {
        await admin.query<Record<string, unknown>>(
          `DROP SCHEMA "${schema}" CASCADE`,
        );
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

export function commandIntent(issuedAt = Date.now()) {
  return { issuedAt, commandId: `${issuedAt}:${randomUUID()}` };
}
export type FixtureCommandName =
  | 'handleEditStart'
  | 'handleEditSave'
  | 'handleEditHeartbeat'
  | 'handleEditCancel'
  | 'handleNewCard'
  | 'handleDeleteCard'
  | 'handleToggleLike'
  | 'handleMoveCard'
  | 'handleGroupCard'
  | 'addComment'
  | 'handleDeleteCardComment'
  | 'startTimer'
  | 'stopTimer'
  | 'handleLikesLimit'
  | 'handleUserToggleModerator'
  | 'handlePhaseSet';
type WithFixtureEnvelope<T> = Omit<
  T,
  'commandId' | 'issuedAt' | 'joinRequestId'
> &
  Partial<
    Pick<
      import('../src/boards/board-command.types').CommandInput,
      'commandId' | 'issuedAt' | 'joinRequestId'
    >
  >;
export type FixtureGateway = Omit<BoardsGateway, FixtureCommandName> & {
  [K in FixtureCommandName]: (
    data: WithFixtureEnvelope<Parameters<BoardsGateway[K]>[0]>,
    socket: FixtureSocket,
  ) => ReturnType<BoardsGateway[K]>;
};

export function installFixtureCommands(
  gateway: BoardsGateway | FixtureGateway,
): FixtureGateway {
  for (const name of [
    'handleEditStart',
    'handleEditSave',
    'handleEditHeartbeat',
    'handleEditCancel',
    'handleNewCard',
    'handleDeleteCard',
    'handleToggleLike',
    'handleMoveCard',
    'handleGroupCard',
    'addComment',
    'handleDeleteCardComment',
    'startTimer',
    'stopTimer',
    'handleLikesLimit',
    'handleUserToggleModerator',
    'handlePhaseSet',
  ] as const) {
    type Handler = (
      data: Record<string, unknown>,
      socket: FixtureSocket,
    ) => Promise<{ ok?: boolean; message?: string }>;
    const handlers = stub<Record<typeof name, Handler>>(gateway);
    const original = handlers[name].bind(gateway) as Handler;
    handlers[name] = async (data, socket) => {
      const result = await original(
        {
          ...commandIntent(),
          joinRequestId: socket.data.boardBinding?.joinRequestId,
          ...data,
        },
        socket,
      );
      if (
        result?.ok === false &&
        ![
          'handleEditStart',
          'handleEditSave',
          'handleEditHeartbeat',
          'handleEditCancel',
        ].includes(name)
      )
        throw new Error(result.message);
      return result;
    };
  }
  return stub<FixtureGateway>(gateway);
}
