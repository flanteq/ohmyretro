import { testConfig, databaseFromUrl } from '../../test/config-fixture';
import { DbService } from './db.service';
import { randomUUID } from 'node:crypto';
import {
  r2Describe,
  r2Target,
  r2Board,
  eventually,
} from '../../test/r2-fixture';

import { runMigrations } from '../../scripts/migrate.cjs';
import type { PoolClient } from 'pg';

r2Describe('R2 owned PostgreSQL pool', () => {
  beforeAll(async () => {
    const f = await r2Target();
    try {
      await runMigrations({
        config: testConfig({ database: databaseFromUrl(f.target.href) }),
      });
    } finally {
      await f.admin.end();
    }
  }, 20000);

  it('uses the owned pool for a real probe, query and one shutdown drain', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    try {
      expect(await db.ready()).toBe(true);
      expect(
        (await db.pool.query<{ n: number }>('SELECT 42 AS n')).rows[0].n,
      ).toBe(42);
      const held = await db.pool.connect();
      db.beforeApplicationShutdown();
      expect(await db.ready()).toBe(false);
      held.release();
      await db.onApplicationShutdown();
      expect(db.pool.ended).toBe(true);
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('handles termination of an idle backend and recovers with a new connection', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    try {
      const pid = (
        await db.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const error = new Promise<void>((resolve) =>
        db.pool.once('error', () => resolve()),
      );
      await f.admin.query<Record<string, unknown>>(
        'SELECT pg_terminate_backend($1)',
        [pid],
      );
      await error;
      expect(await db.ready()).toBe(true);
      expect(
        (await db.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
          .rows[0].pid,
      ).not.toBe(pid);
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('bounds saturated pool checkout and preserves ordinary double-release errors', async () => {
    const f = await r2Target();
    const db = new DbService({
      ...f.config,
      max: 1,
      connectionTimeoutMillis: 80,
    });
    const held = await db.pool.connect();
    try {
      const start = Date.now();
      await expect(db.pool.connect()).rejects.toThrow(/timeout/i);
      expect(Date.now() - start).toBeLessThan(1000);
      expect(db.pool.waitingCount).toBe(0);
      held.release();
      expect(() => held.release()).toThrow(/already been released/);
      expect(
        (await db.pool.query<{ n: number }>('SELECT 1 AS n')).rows[0].n,
      ).toBe(1);
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('owns callback checkouts and safely handles only forced late releases', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    let release!: () => void;
    let held: PoolClient;
    try {
      held = await new Promise<PoolClient>((resolve, reject) =>
        db.pool.connect((error, client, done) => {
          if (error) return reject(error);
          release = done;
          if (!client) return reject(new Error('Missing checkout'));
          resolve(client);
        }),
      );
      const pid = (
        await held.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const end = db.pool.drain(40);
      expect(db.pool.drain(1)).toBe(end);
      await end;
      expect(() => release()).not.toThrow();
      expect(() => held.release()).not.toThrow();
      await eventually(
        async () =>
          !(
            await f.admin.query<Record<string, unknown>>(
              'SELECT 1 FROM pg_stat_activity WHERE pid=$1',
              [pid],
            )
          ).rowCount,
      );
      expect(db.pool.ended).toBe(true);
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('forces held idle transactions to roll back without persisting their write', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    const id = randomUUID();
    const held = await db.pool.connect();
    try {
      await held.query<Record<string, unknown>>('BEGIN');
      await held.query<Record<string, unknown>>(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 shutdown rollback','guest')",
        [id],
      );
      const pid = (
        await held.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await db.pool.drain(40);
      held.release();
      await eventually(
        async () =>
          !(
            await f.admin.query<Record<string, unknown>>(
              'SELECT 1 FROM pg_stat_activity WHERE pid=$1',
              [pid],
            )
          ).rowCount,
      );
      expect(
        (
          await f.admin.query<Record<string, unknown>>(
            'SELECT 1 FROM users WHERE id=$1',
            [id],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('forces a busy checkout, rejecting its query once and allowing its finally release', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    const held = await db.pool.connect();
    const sleeping = held.query<Record<string, unknown>>(
      'SELECT pg_sleep(0.3)',
    );
    void sleeping.catch(() => {});
    try {
      await db.pool.drain(40);
      await expect(sleeping).rejects.toThrow();
      expect(() => held.release()).not.toThrow();
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('rolls back a statement timeout and reuses a healthy connection', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    const id = randomUUID();
    const held = await db.pool.connect();
    try {
      await held.query<Record<string, unknown>>('BEGIN');
      await held.query<Record<string, unknown>>(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 SQL rollback','guest')",
        [id],
      );
      await held.query("SET LOCAL statement_timeout = '80ms'");
      await expect(
        held.query<Record<string, unknown>>('SELECT pg_sleep(0.4)'),
      ).rejects.toMatchObject({
        code: '57014',
      });
      await held.query<Record<string, unknown>>('ROLLBACK');
      held.release();
      expect(
        (
          await f.admin.query<Record<string, unknown>>(
            'SELECT 1 FROM users WHERE id=$1',
            [id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (await db.pool.query<{ n: number }>('SELECT 42 AS n')).rows[0].n,
      ).toBe(42);
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('discards a read-timeout connection before reuse and its uncommitted data rolls back', async () => {
    const f = await r2Target();
    const db = new DbService({
      ...f.config,
      statement_timeout: 1000,
      query_timeout: 80,
    });
    const id = randomUUID();
    const held = await db.pool.connect();
    try {
      const pid = (
        await held.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await held.query<Record<string, unknown>>('BEGIN');
      await held.query<Record<string, unknown>>(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 read rollback','guest')",
        [id],
      );
      await expect(
        held.query<Record<string, unknown>>('SELECT pg_sleep(0.4)'),
      ).rejects.toThrow('Query read timeout');
      held.release();
      const next = (
        await db.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      expect(next).not.toBe(pid);
      await eventually(
        async () =>
          !(
            await f.admin.query<Record<string, unknown>>(
              'SELECT 1 FROM pg_stat_activity WHERE pid=$1',
              [pid],
            )
          ).rowCount,
      );
      expect(
        (
          await f.admin.query<Record<string, unknown>>(
            'SELECT 1 FROM users WHERE id=$1',
            [id],
          )
        ).rowCount,
      ).toBe(0);
      expect(await db.ready()).toBe(true);
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('reports a real callback read timeout once and discards that connection', async () => {
    const f = await r2Target();
    const db = new DbService({
      ...f.config,
      statement_timeout: 1000,
      query_timeout: 80,
    });
    let callbacks = 0;
    try {
      const error = await new Promise<Error>((resolve) =>
        db.pool.query<Record<string, unknown>>(
          'SELECT pg_sleep(0.3)',
          (error) => {
            callbacks++;
            resolve(error);
          },
        ),
      );
      expect(error.message).toBe('Query read timeout');
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(callbacks).toBe(1);
      expect(
        (await db.pool.query<{ n: number }>('SELECT 42 AS n')).rows[0].n,
      ).toBe(42);
    } finally {
      await db.pool.drain();
      await f.admin.end();
    }
  });

  it('bounds row lock waits separately and rolls back the attempted change', async () => {
    const f = await r2Target();
    const db = new DbService({ ...f.config, lock_timeout: 80 });
    const id = randomUUID();
    const locker = await f.admin.connect();
    try {
      await f.admin.query<Record<string, unknown>>(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 lock sentinel','guest')",
        [id],
      );
      await locker.query<Record<string, unknown>>('BEGIN');
      await locker.query<{ id: string }>(
        'SELECT id FROM users WHERE id=$1 FOR UPDATE',
        [id],
      );
      await expect(
        db.pool.query<Record<string, unknown>>(
          "UPDATE users SET name='must not commit' WHERE id=$1",
          [id],
        ),
      ).rejects.toMatchObject({ code: '55P03' });
      await locker.query<Record<string, unknown>>('ROLLBACK');
      locker.release();
      expect(
        (
          await f.admin.query<{ name: string }>(
            'SELECT name FROM users WHERE id=$1',
            [id],
          )
        ).rows[0].name,
      ).toBe('R2 lock sentinel');
      await f.admin.query<Record<string, unknown>>(
        'DELETE FROM users WHERE id=$1',
        [id],
      );
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('rolls back a real R1 save timeout without a mutation event, then saves successfully', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    const board = await r2Board(db);
    try {
      const edit = await board.gateway.handleEditStart(
        { boardId: board.boardId, cardId: board.card.id },
        board.socket,
      );
      expect(edit.ok).toBe(true);
      if (!edit.ok || !edit.edit) throw new Error('Fixture edit did not start');
      board.events.length = 0;
      const original = board.cards.editCard.bind(
        board.cards,
      ) as typeof board.cards.editCard;
      let writtenText: string | undefined;
      let saveClient: PoolClient | undefined;
      let originalTimeout: string | undefined;
      let timeoutError: unknown;
      const fail = jest
        .spyOn(board.cards, 'editCard')
        .mockImplementationOnce(async (...args) => {
          const card = await original(...args);
          writtenText = card.text;
          const client = args[3];
          if (!client) throw new Error('Missing SAVE transaction client');
          saveClient = client;
          originalTimeout = (
            await client.query<{ statement_timeout: string }>(
              'SHOW statement_timeout',
            )
          ).rows[0].statement_timeout;
          await client.query("SET LOCAL statement_timeout = '80ms'");
          try {
            await client.query('SELECT pg_sleep(0.4)');
          } catch (error) {
            timeoutError = error;
            throw error;
          }
          return card;
        });
      const data = {
        boardId: board.boardId,
        cardId: board.card.id,
        editId: edit.edit.editId,
        text: 'R2 must roll back',
      };
      expect((await board.gateway.handleEditSave(data, board.socket)).ok).toBe(
        false,
      );
      expect(
        board.events.filter((e) => e.event === 'event:card:update'),
      ).toHaveLength(0);
      expect(
        (await board.cards.getCardById(board.boardId, board.card.id)).text,
      ).toBe('R2 existing text');
      expect(fail).toHaveBeenCalledTimes(1);
      expect(writtenText).toBe(data.text);
      expect(timeoutError).toMatchObject({ code: '57014' });
      const reused = await db.pool.connect();
      try {
        expect(reused).toBe(saveClient);
        expect(
          (
            await reused.query<{ statement_timeout: string }>(
              'SHOW statement_timeout',
            )
          ).rows[0].statement_timeout,
        ).toBe(originalTimeout);
      } finally {
        reused.release();
      }
      fail.mockRestore();
      expect(
        await board.gateway.handleEditSave(
          { ...data, text: 'R2 healthy saved' },
          board.socket,
        ),
      ).toMatchObject({ ok: true, status: 'applied' });
      expect(board.events.map((e) => e.event)).toEqual([
        'event:card:update',
        'event:card:editing',
      ]);
      expect(
        (await board.cards.getCardById(board.boardId, board.card.id)).text,
      ).toBe('R2 healthy saved');
    } finally {
      await board.close();
      await db.pool.drain();
      await f.admin.end();
    }
  }, 20000);
});
