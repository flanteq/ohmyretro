import { databaseFromUrl } from './config-fixture';
import { SessionService } from '../src/auth/session.service';
import { registerPrincipal, testSettings, testRates } from './auth-fixture';
import { stub, gatewayInternals, FixtureSocket } from './test-types';
import type { AuthUser } from '../src/auth/auth.context';
import { databaseConfig } from '../scripts/pg-client.cjs';
import { installFixtureCommands } from './r1-fixture';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { DbService } from '../src/db/db.service';
import { BoardsRepository } from '../src/boards/boards.repository';
import { BoardsService } from '../src/boards/boards.service';
import { BoardsGateway } from '../src/boards/boards.gateway';
import { BoardCoordinator } from '../src/boards/board-coordinator';
import { BOARD_PROTOCOL } from '../src/boards/board-protocol';
import { ColumnsRepository } from '../src/columns/columns.repository';
import { CardsRepository } from '../src/cards/cards.repository';
import { CardsService } from '../src/cards/cards.service';
import { CommentsRepository } from '../src/comments/comments.repository';
import { CommentsService } from '../src/comments/comments.service';
import { UsersRepository } from '../src/users/users.repository';
import { PermissionService } from '../src/permissions/permissions.service';
import { TimerRepository } from '../src/timer/timer.repository';

export const r2Describe =
  process.env.RUN_R2_PG_TESTS === '1' ? describe : describe.skip;

export async function r2Target() {
  let target: URL;
  try {
    target = new URL(process.env.R2_TEST_DATABASE_URL || '');
  } catch {
    throw new Error('Explicit R2_TEST_DATABASE_URL required');
  }
  if (
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    target.hostname !== 'db' ||
    target.port !== '5432' ||
    target.pathname !== '/retro_r2_test_runtime_20261113'
  )
    throw new Error('R2 tests require the isolated QA runtime database');
  const config = databaseConfig(databaseFromUrl(target.href), {
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    lock_timeout: 2000,
    query_timeout: 7000,
    idle_in_transaction_session_timeout: 10000,
    application_name: 'ohmyretro-r2-tests',
    max: 3,
  });
  const admin = new Pool({ ...config, max: 2 });
  admin.on('error', () => {});
  const identity = await admin.query<{ name: string; address: string | null }>(
    'SELECT current_database() AS name,inet_server_addr() AS address',
  );
  if (
    identity.rows[0].name !== 'retro_r2_test_runtime_20261113' ||
    !identity.rows[0].address
  ) {
    await admin.end();
    throw new Error('R2 database identity mismatch');
  }
  return { target, config, admin };
}

export async function r2Board(db: DbService) {
  const pool = db.pool;
  const actor: AuthUser = {
    sub: randomUUID(),
    name: 'R2 timeout fixture',
    type: 'guest',
  };
  await pool.query<Record<string, unknown>>(
    'INSERT INTO users(id,name,type) VALUES($1,$2,$3)',
    [actor.sub, actor.name, actor.type],
  );
  const settings = testSettings();
  const sessions = new SessionService(pool, settings);
  await registerPrincipal(actor, pool, sessions);
  const boards = new BoardsRepository(pool);
  const cards = new CardsService(new CardsRepository(pool));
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
  const made = await service.createBoard(actor, {
    name: 'R2 timeout fixture',
    columns: ['0', '1'],
    column_names: ['R2', 'R2 secondary'],
  });
  if (!made.boardId) throw new Error('Fixture board was not created');
  await boards.changePhase(made.boardId, 'brainstorm');
  const column = (
    await pool.query<{ id: string }>(
      'SELECT id FROM board_columns WHERE board_id=$1',
      [made.boardId],
    )
  ).rows[0].id;
  const card = await cards.createCard(actor, column, 'R2 existing text');
  const gateway = new BoardsGateway(
    service,
    cards,
    comments,
    new TimerRepository(pool),
    boards,
    new PermissionService(service),
    stub({ clear: () => {} }),
    sessions,
    settings,
    testRates(),
    coordinator,
  );
  const events: { event: string; payload: unknown }[] = [];
  gateway.server = stub({
    to: () => ({
      emit: (event: string, payload: unknown) =>
        events.push({ event, payload }),
    }),
  });
  const socket = stub<FixtureSocket>({
    id: randomUUID(),
    connected: true,
    data: { user: actor },
    emit: (event: string, payload: unknown) => {
      if (event === 'board:event')
        for (const change of (
          payload as { changes: { event: string; payload: unknown }[] }
        ).changes)
          events.push(change);
    },
  });
  const joinRequestId = randomUUID();
  socket.data.boardBinding = {
    boardId: made.boardId,
    joinRequestId,
    boardProtocol: BOARD_PROTOCOL,
  };
  gatewayInternals(gateway).socketToUser.set(
    socket.id,
    `${made.boardId}:${actor.sub}`,
  );
  gatewayInternals(gateway).sockets.set(socket.id, socket);
  coordinator.subscribe(socket.id, made.boardId, joinRequestId);
  const fixtureGateway = installFixtureCommands(gateway);
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'r2-pg-test-only';
  return {
    boards,
    cards,
    gateway: fixtureGateway,
    socket,
    events,
    card,
    boardId: made.boardId,
    actor,
    async close() {
      gateway.onModuleDestroy();
      await pool.query<Record<string, unknown>>(
        'DELETE FROM board_command_receipts WHERE actor_id=$1',
        [actor.sub],
      );
      await pool.query<Record<string, unknown>>(
        'DELETE FROM boards WHERE id=$1',
        [made.boardId],
      );
      sessions.onModuleDestroy();
      await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [
        actor.sub,
      ]);
      await pool.query<Record<string, unknown>>(
        'DELETE FROM users WHERE id=$1',
        [actor.sub],
      );
    },
  };
}

export async function eventually(
  check: () => Promise<boolean>,
  timeout = 3000,
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('R2 PostgreSQL condition did not settle');
}
