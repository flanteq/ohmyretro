import { unitHandle } from './auth-fixture';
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
import { Pool, PoolClient } from 'pg';
import type { BoardRow } from '../src/boards/boards.types';
import type { BoardTransaction } from '../src/boards/board-transaction';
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
import { ActionItemsRepository } from '../src/action-items/repository';
import { ActionItemsService } from '../src/action-items/service';

export const r3Enabled = process.env.RUN_R3_PG_TESTS === '1';
export const r3Describe = r3Enabled ? describe : describe.skip;
export const migration004 = () =>
  readFileSync(
    join(__dirname, '../migrations/004_board_integrity.sql'),
    'utf8',
  );

export async function r3Fixture(
  upgrade = true,
  unifiedParticipation = true,
  cancellationClock = true,
  series = true,
  visibility = true,
  utc = true,
  settingsOptions: Parameters<typeof testSettings>[0] = {},
  trash = true,
) {
  let target: URL;
  try {
    target = new URL(process.env.R3_TEST_DATABASE_URL || '');
  } catch {
    throw new Error('Explicit R3_TEST_DATABASE_URL required');
  }
  if (
    target.hostname !== 'db' ||
    target.port !== '5432' ||
    target.pathname !== '/retro_r3_test_20261113' ||
    !['postgres:', 'postgresql:'].includes(target.protocol)
  )
    throw new Error('R3 tests require the isolated QA database');
  const admin = new Pool({
    connectionString: target.href,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const schema = `r3_${randomBytes(8).toString('hex')}`;
  const identity = await admin.query<{
    name: string;
    address: string | null;
    port: number;
  }>(
    'SELECT current_database() AS name, inet_server_addr() AS address, inet_server_port() AS port',
  );
  expect(identity.rows[0].name).toBe('retro_r3_test_20261113');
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
    options: `-c search_path=${schema},public -c TimeZone=UTC`,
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
      ...(unifiedParticipation
        ? [
            '012_board_member_qualification.sql',
            ...(cancellationClock ? ['013_action_item_cancellation.sql'] : []),
            ...(series ? ['014_retro_series.sql'] : []),
          ]
        : []),
      ...(visibility ? ['015_board_visibility.sql'] : []),
      ...(visibility ? ['016_board_anonymity.sql'] : []),
      ...(upgrade &&
      unifiedParticipation &&
      cancellationClock &&
      series &&
      visibility &&
      utc
        ? ['017_absolute_time_utc.sql']
        : []),
      '018_user_preferences.sql',
      '019_add_palette_presets.sql',
      '020_ai_summary_queue.sql',
      ...(trash &&
      upgrade &&
      unifiedParticipation &&
      cancellationClock &&
      series &&
      visibility
        ? ['021_board_trash.sql']
        : []),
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
  const settings = testSettings(settingsOptions);
  const sessions = new SessionService(pool, settings);
  const boards = new BoardsRepository(pool, settings.config);
  const cardsRepo = new CardsRepository(pool);
  const cards = new CardsService(cardsRepo);
  const comments = new CommentsService(new CommentsRepository(pool));
  const coordinator = new BoardCoordinator(settings);
  const actionItems = new ActionItemsService(
    new ActionItemsRepository(pool, settings.config),
    boards,
    sessions,
  );
  const service = new BoardsService(
    boards,
    new ColumnsRepository(pool),
    cards,
    comments,
    new UsersRepository(pool),
    sessions,
    coordinator,
    actionItems,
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
    stub({
      regenerate: () => Promise.resolve([]),
      getOrCreate: () => Promise.resolve([]),
      clear: () => {},
    }),
    sessions,
    settings,
    testRates(),
    coordinator,
    undefined,
    actionItems,
  );
  const events: { event: string; payload: unknown; boardId: string }[] = [];
  gateway.server = stub({
    to: (boardId: string) => ({
      emit: (event: string, payload: unknown) =>
        events.push({ event, payload, boardId }),
    }),
  });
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
    anonymous = false,
  ) => {
    const made = await service.createBoard(owner, {
      name: 'R1 fixture',
      columns: ['0', '1'],
      column_names: ['Good', 'Improve'],
      password,
      anonymous,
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
        events.push({ boardId, event, payload });
        if (event === 'board:event')
          for (const change of (
            payload as { changes: { event: string; payload: unknown }[] }
          ).changes)
            events.push({ boardId, ...change });
      },
    });
    const joinRequestId = randomUUID();
    client.data.boardBinding = {
      boardId,
      joinRequestId,
      boardProtocol: 'anonymous-v3',
    };
    const capacityToken = gatewayInternals(gateway).capacity.reserve({
      boardId,
      userId: actor.sub,
      socketId: client.id,
      sessionId: actor.session!.id,
      sessionExpiresAt: actor.session!.expiresAt,
      admissionId: randomUUID(),
      generation: 1,
    });
    gatewayInternals(gateway).capacity.promote(capacityToken);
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
    actionItems,
    service,
    permission,
    timers,
    sessions,
    settings,
    gateway,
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
export function installFixtureCommands(gateway: BoardsGateway) {
  for (const name of [
    'handleEditStart',
    'handleEditSave',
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
        !['handleEditStart', 'handleEditSave'].includes(name)
      )
        throw new Error(result.message);
      return result;
    };
  }
}

// Unit-only DB seam: real SQL atomicity is covered by the opt-in PG suites above.
export function unitBoardRepository(getBoard: () => Partial<BoardRow>) {
  let marker = 0;
  const receipts = new Map<string, Record<string, unknown>>();
  const admissions = new Map<string, string>();
  const participation = new Set<string>();
  const db = stub<PoolClient>({
    query: jest.fn((sql: string, args: unknown[] = []) => {
      const result = (() => {
        if (
          sql.startsWith('SELECT 1 FROM board_members') &&
          sql.includes('qualified_at IS NOT NULL')
        )
          return {
            rows: [],
            rowCount: participation.has(args.slice(0, 2).join(':')) ? 1 : 0,
          };
        if (sql.startsWith('SELECT admission_id FROM board_admissions'))
          return {
            rows: admissions.has(args.slice(0, 2).join(':'))
              ? [{ admission_id: admissions.get(args.slice(0, 2).join(':')) }]
              : [],
            rowCount: 1,
          };
        if (sql.includes('INSERT INTO board_admissions')) {
          admissions.set(args.slice(0, 2).join(':'), String(args[2]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('SELECT * FROM boards'))
          return {
            rows: [
              { id: args[0], commit_revision: String(marker), ...getBoard() },
            ],
            rowCount: 1,
          };
        if (sql.includes('SELECT * FROM board_command_receipts'))
          return {
            rows: [receipts.get(args.slice(0, 4).join(':'))].filter(Boolean),
          };
        if (sql.includes('count(*)::int AS count FROM board_command_receipts'))
          return { rows: [{ count: receipts.size }] };
        if (sql.includes('UPDATE boards SET commit_revision'))
          return { rows: [{ commit_revision: String(++marker) }] };
        if (sql.startsWith('INSERT INTO board_command_receipts')) {
          receipts.set(args.slice(0, 4).join(':'), {
            issued_at: args[4],
            fingerprint: args[5],
            changed: args[7],
            refs: JSON.parse(String(args[8])) as unknown,
            cleanup: JSON.parse(String(args[9])) as unknown,
            expires_at: new Date(Date.now() + 86400000),
          });
          return { rows: [] };
        }
        return { rows: [], rowCount: 0 };
      })();
      return Promise.resolve(result);
    }),
  });
  return {
    recordParticipation: (boardId: string, userId: string) => {
      participation.add(`${boardId}:${userId}`);
      return Promise.resolve();
    },
    transaction: <T>(work: (client: PoolClient) => Promise<T>) => work(db),
    withBoardTransaction: <T>(
      id: string,
      work: (context: BoardTransaction) => Promise<T>,
    ) =>
      work({
        client: db,
        board: stub<BoardRow>({
          id,
          commit_revision: String(marker),
          ...getBoard(),
        }),
      }),
    getBoardRoles: () => Promise.resolve([]),
  };
}

export function bindUnitSocket(
  gateway: BoardsGateway | import('./r1-fixture').FixtureGateway,
  client: FixtureSocket,
  boardId: string,
) {
  if (client.data.user && !client.data.user.session)
    client.data.user.session = unitHandle(client.data.user.sub);
  client.connected = true;
  client.id ??= randomUUID();
  if (typeof client.emit !== 'function') client.emit = jest.fn();
  if (typeof client.leave !== 'function') client.leave = jest.fn();
  client.data.boardBinding ??= { boardId, joinRequestId: randomUUID() };
  client.data.boardBinding.boardProtocol = 'anonymous-v3';
  gatewayInternals(gateway).socketToUser.set(
    client.id,
    `${boardId}:${client.data.user.sub}`,
  );
  gatewayInternals(gateway).sockets.set(client.id, client);
  gatewayInternals(gateway).coordinator.subscribe(
    client.id,
    boardId,
    client.data.boardBinding.joinRequestId,
  );
}
