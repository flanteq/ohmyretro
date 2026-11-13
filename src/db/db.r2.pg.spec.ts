import { DbService } from './db.service';
import { randomUUID } from 'node:crypto';
import {
  r2Describe,
  r2Target,
  r2Board,
  eventually,
} from '../../test/r2-fixture';

const { runMigrations } = require('../../scripts/migrate.cjs');

r2Describe('R2 owned PostgreSQL pool', () => {
  beforeAll(async () => {
    const f = await r2Target();
    try {
      await runMigrations({ connectionString: f.target.href });
    } finally {
      await f.admin.end();
    }
  }, 20000);

  it('uses the owned pool for a real probe, query and one shutdown drain', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    try {
      expect(await db.ready()).toBe(true);
      expect((await db.pool.query('SELECT 42 AS n')).rows[0].n).toBe(42);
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
      const pid = (await db.pool.query('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid;
      const error = new Promise<void>((resolve) =>
        db.pool.once('error', () => resolve()),
      );
      await f.admin.query('SELECT pg_terminate_backend($1)', [pid]);
      await error;
      expect(await db.ready()).toBe(true);
      expect(
        (await db.pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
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
      expect((await db.pool.query('SELECT 1 AS n')).rows[0].n).toBe(1);
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('owns callback checkouts and safely handles only forced late releases', async () => {
    const f = await r2Target();
    const db = new DbService(f.config);
    let release!: () => void;
    let held: any;
    try {
      held = await new Promise((resolve, reject) =>
        db.pool.connect((error, client, done) => {
          if (error) return reject(error);
          release = done;
          resolve(client);
        }),
      );
      const pid = (await held.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid;
      const end = db.pool.drain(40);
      expect(db.pool.drain(1)).toBe(end);
      await end;
      expect(() => release()).not.toThrow();
      expect(() => held.release()).not.toThrow();
      await eventually(
        async () =>
          !(
            await f.admin.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1', [
              pid,
            ])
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
      await held.query('BEGIN');
      await held.query(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 shutdown rollback','guest')",
        [id],
      );
      const pid = (await held.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid;
      await db.pool.drain(40);
      held.release();
      await eventually(
        async () =>
          !(
            await f.admin.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1', [
              pid,
            ])
          ).rowCount,
      );
      expect(
        (await f.admin.query('SELECT 1 FROM users WHERE id=$1', [id])).rowCount,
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
    const sleeping = held.query('SELECT pg_sleep(0.3)');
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
    const db = new DbService({
      ...f.config,
      statement_timeout: 80,
      query_timeout: 1000,
    });
    const id = randomUUID();
    const held = await db.pool.connect();
    try {
      await held.query('BEGIN');
      await held.query(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 SQL rollback','guest')",
        [id],
      );
      await expect(held.query('SELECT pg_sleep(0.4)')).rejects.toMatchObject({
        code: '57014',
      });
      await held.query('ROLLBACK');
      held.release();
      expect(
        (await f.admin.query('SELECT 1 FROM users WHERE id=$1', [id])).rowCount,
      ).toBe(0);
      expect((await db.pool.query('SELECT 42 AS n')).rows[0].n).toBe(42);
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
      const pid = (await held.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid;
      await held.query('BEGIN');
      await held.query(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 read rollback','guest')",
        [id],
      );
      await expect(held.query('SELECT pg_sleep(0.4)')).rejects.toThrow(
        'Query read timeout',
      );
      held.release();
      const next = (await db.pool.query('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid;
      expect(next).not.toBe(pid);
      await eventually(
        async () =>
          !(
            await f.admin.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1', [
              pid,
            ])
          ).rowCount,
      );
      expect(
        (await f.admin.query('SELECT 1 FROM users WHERE id=$1', [id])).rowCount,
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
      const error: any = await new Promise((resolve) =>
        db.pool.query('SELECT pg_sleep(0.3)', (error) => {
          callbacks++;
          resolve(error);
        }),
      );
      expect(error.message).toBe('Query read timeout');
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(callbacks).toBe(1);
      expect((await db.pool.query('SELECT 42 AS n')).rows[0].n).toBe(42);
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
      await f.admin.query(
        "INSERT INTO users(id,name,type) VALUES($1,'R2 lock sentinel','guest')",
        [id],
      );
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [id]);
      await expect(
        db.pool.query("UPDATE users SET name='must not commit' WHERE id=$1", [
          id,
        ]),
      ).rejects.toMatchObject({ code: '55P03' });
      await locker.query('ROLLBACK');
      locker.release();
      expect(
        (await f.admin.query('SELECT name FROM users WHERE id=$1', [id]))
          .rows[0].name,
      ).toBe('R2 lock sentinel');
      await f.admin.query('DELETE FROM users WHERE id=$1', [id]);
    } finally {
      await db.pool.drain(50);
      await f.admin.end();
    }
  });

  it('rolls back a real R1 save timeout without a mutation event, then saves successfully', async () => {
    const f = await r2Target();
    const db = new DbService({
      ...f.config,
      statement_timeout: 80,
      query_timeout: 1000,
    });
    const board = await r2Board(db);
    try {
      const edit: any = await board.gateway.handleEditStart(
        { boardId: board.boardId, cardId: board.card.id },
        board.socket,
      );
      expect(edit.ok).toBe(true);
      board.events.length = 0;
      const original = board.cards.editCard.bind(board.cards);
      const fail = jest
        .spyOn(board.cards, 'editCard')
        .mockImplementationOnce(async (...args) => {
          const card = await original(...args);
          await args[3]!.query('SELECT pg_sleep(0.4)');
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
      fail.mockRestore();
      expect(
        await board.gateway.handleEditSave(
          { ...data, text: 'R2 healthy saved' },
          board.socket,
        ),
      ).toEqual({ ok: true });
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
