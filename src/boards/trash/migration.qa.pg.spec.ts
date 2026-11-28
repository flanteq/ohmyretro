import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { r3Describe, r3Fixture } from '../../../test/r3-fixture';

r3Describe('Independent migration021 PostgreSQL upgrade', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeAll(async () => {
    f = await r3Fixture();
  });
  afterAll(async () => {
    await f?.close();
  });

  it('is atomic and preserves legacy content, receipts, jobs and superseded lineage with generation-zero defaults', async () => {
    const schema = `trashqa_legacy_${randomUUID().replaceAll('-', '')}`;
    await f.pool.query(`CREATE SCHEMA "${schema}"`);
    const pool = new Pool({
      ...f.config,
      options: `-c search_path=${schema},public -c TimeZone=UTC`,
      max: 2,
    });
    let db: PoolClient | undefined;
    try {
      expect(
        (
          await pool.query(
            'SELECT current_schema() AS schema,current_database() AS db',
          )
        ).rows[0],
      ).toEqual({ schema, db: 'retro_r3_test_20261113' });
      const migrations = join(__dirname, '../../../migrations');
      const old = readdirSync(migrations)
        .filter(
          (name) =>
            /^\d{3}_.*\.sql$/.test(name) && Number(name.slice(0, 3)) <= 20,
        )
        .sort();
      expect(old).toHaveLength(20);
      db = await pool.connect();
      for (const name of old) {
        await db.query('BEGIN');
        await db.query(readFileSync(join(migrations, name), 'utf8'));
        await db.query('COMMIT');
      }
      const owner = randomUUID(),
        board = randomUUID(),
        column = randomUUID(),
        root = randomUUID(),
        child = randomUUID();
      const series = randomUUID(),
        deleted = randomUUID(),
        replacement = randomUUID(),
        job = randomUUID();
      await db.query('BEGIN');
      await db.query(
        "INSERT INTO users(id,type,name,external_id) VALUES($1::uuid,'google','Synthetic QA legacy owner',$1::text)",
        [owner],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,commit_revision,password_hash,anonymous) VALUES($1,'Synthetic QA legacy board','closed',37,'synthetic-legacy-password',true)",
        [board],
      );
      await db.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',clock_timestamp(),'owner')",
        [board, owner],
      );
      await db.query(
        "INSERT INTO board_columns(id,board_id,name,style,position) VALUES($1,$2,'Synthetic QA legacy column','mint',0)",
        [column, board],
      );
      await db.query(
        "INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,'Synthetic QA legacy parent')",
        [root, column, owner],
      );
      await db.query(
        "INSERT INTO column_cards(id,column_id,author_id,parent_id,text) VALUES($1,$2,$3,$4,'Synthetic QA legacy child')",
        [child, column, owner, root],
      );
      await db.query(
        'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
        [root, owner],
      );
      await db.query(
        "INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,'Synthetic QA legacy comment')",
        [root, owner],
      );
      await db.query(
        "INSERT INTO action_items(source_board_id,source_card_id,title,status,cancelled_at,version) VALUES($1,$2,'Synthetic QA cancelled task','cancelled',clock_timestamp()-interval '8 days',9007199254740993)",
        [board, root],
      );
      await db.query(
        'INSERT INTO board_timer(board_id,duration_minutes,started_at,is_running) VALUES($1,10,clock_timestamp(),true)',
        [board],
      );
      await db.query(
        "INSERT INTO board_command_receipts(actor_id,scope,operation,command_id,issued_at,fingerprint,board_id,commit_revision,changed,refs) VALUES($1,$2::text,'qa:legacy','qa-legacy-receipt',12345,repeat('a',64),$2::uuid,37,true,jsonb_build_object('boardId',$2::text))",
        [owner, board],
      );
      await db.query(
        "INSERT INTO user_ai_profiles(user_id,transport_mode) VALUES($1,'direct')",
        [owner],
      );
      await db.query(
        `INSERT INTO ai_summary_jobs(id,board_id,owner_id,command_id,enqueue_revision,route_source,quota_policy,route_fingerprint,profile_revision,route_snapshot,
        prompt_version,state,created_at,deadline_at,attempt_count,first_attempt_intent_at,terminal_at)
        VALUES($1,$2,$3,'qa-legacy-job',1,'server_default','dev_bypass',repeat('b',64),0,'{}','summary-markdown-v4','failed',
        statement_timestamp()-interval '2 hours',statement_timestamp()+interval '22 hours',1,statement_timestamp()-interval '1 hour',statement_timestamp())`,
        [job, board, owner],
      );
      await db.query(
        "INSERT INTO retro_series(id,name) VALUES($1,'Synthetic QA legacy series')",
        [series],
      );
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
        [board, series],
      );
      await db.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
        board,
        series,
      ]);
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [deleted, series, board],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Synthetic QA deleted legacy branch','closed',false,$2)",
        [deleted, series],
      );
      await db.query('DELETE FROM boards WHERE id=$1', [deleted]);
      await db.query(
        'UPDATE retro_series_nodes SET superseded=true WHERE id=$1',
        [deleted],
      );
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [replacement, series, board],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Synthetic QA legacy replacement','closed',false,$2)",
        [replacement, series],
      );
      await db.query('COMMIT');

      const tables = (
        await db.query<{ tablename: string }>(
          'SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename',
          [schema],
        )
      ).rows.map((row) => row.tablename);
      async function digest() {
        if (!db) throw new Error('Missing test client');
        const result: Record<string, unknown> = {};
        for (const table of tables) {
          if (!/^[a-z_][a-z0-9_]*$/.test(table))
            throw new Error('Unexpected fixture table');
          const removed =
            table === 'boards'
              ? [
                  'trashed_at',
                  'trash_purge_at',
                  'trashed_by',
                  'lifecycle_generation',
                ]
              : table === 'board_command_receipts'
                ? ['lifecycle_generation', 'result_lifecycle_generation']
                : table === 'ai_summary_jobs'
                  ? ['board_lifecycle_generation']
                  : [];
          result[table] = (
            await db.query(
              `SELECT count(*)::text AS count,md5(coalesce(string_agg((to_jsonb(t)-$1::text[])::text,'' ORDER BY (to_jsonb(t)-$1::text[])::text),'')) AS digest FROM "${table}" t`,
              [removed],
            )
          ).rows[0];
        }
        return result;
      }
      const before = await digest();
      const originalGuard = (
        await db.query<{ digest: string }>(
          "SELECT md5(p.prosrc) AS digest FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname='retro_series_node_guard'",
          [schema],
        )
      ).rows[0].digest;
      const migration = readFileSync(
        join(migrations, '021_board_trash.sql'),
        'utf8',
      );
      await db.query('BEGIN');
      await db.query(migration);
      await db.query('ROLLBACK');
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema=$1 AND column_name IN ('lifecycle_generation','board_lifecycle_generation')",
            [schema],
          )
        ).rows[0].count,
      ).toBe(0);
      expect(
        (
          await db.query<{ digest: string }>(
            "SELECT md5(p.prosrc) AS digest FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname='retro_series_node_guard'",
            [schema],
          )
        ).rows[0].digest,
      ).toBe(originalGuard);
      expect(await digest()).toEqual(before);

      await db.query('BEGIN');
      await db.query(migration);
      await db.query('COMMIT');
      expect(await digest()).toEqual(before);
      expect(
        (
          await db.query(
            'SELECT lifecycle_generation::text,trashed_at,trash_purge_at,trashed_by FROM boards WHERE id=$1',
            [board],
          )
        ).rows[0],
      ).toEqual({
        lifecycle_generation: '0',
        trashed_at: null,
        trash_purge_at: null,
        trashed_by: null,
      });
      expect(
        (
          await db.query(
            'SELECT lifecycle_generation,result_lifecycle_generation FROM board_command_receipts WHERE board_id=$1',
            [board],
          )
        ).rows[0],
      ).toEqual({
        lifecycle_generation: null,
        result_lifecycle_generation: null,
      });
      expect(
        (
          await db.query<{ board_lifecycle_generation: string }>(
            'SELECT board_lifecycle_generation::text FROM ai_summary_jobs WHERE id=$1',
            [job],
          )
        ).rows[0].board_lifecycle_generation,
      ).toBe('0');
      expect(
        (
          await db.query(
            'SELECT superseded,deleted_at IS NOT NULL AS deleted FROM retro_series_nodes WHERE id=$1',
            [deleted],
          )
        ).rows[0],
      ).toEqual({ superseded: true, deleted: true });
      await db.query('BEGIN');
      await expect(
        db.query('UPDATE retro_series_nodes SET superseded=false WHERE id=$1', [
          deleted,
        ]),
      ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
      await db.query('ROLLBACK');
    } finally {
      if (db) {
        await db.query('ROLLBACK');
        db.release();
      }
      await pool.end();
      await f.pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  });
});
