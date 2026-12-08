'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const { runMigrations, loadManifest, LOCK } = require('../migrate.cjs');
const { testConfigForDatabase } = require('./app-config-fixture.cjs');
const source = resolve(__dirname, '../../migrations');
const manifest = () => loadManifest(source);
let count = 0;
async function snapshot(pool) {
  const tables = (
    await pool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  const result = {};
  for (const { tablename } of tables) {
    assert.match(tablename, /^[a-z_]+$/);
    result[tablename] = (
      await pool.query(
        `SELECT to_jsonb(t) AS row FROM public."${tablename}" t ORDER BY to_jsonb(t)::text`,
      )
    ).rows;
  }
  return JSON.stringify(result);
}
function child(url, directory) {
  const processChild = spawn(
    process.execPath,
    [
      '-e',
      `require('./scripts/migrate.cjs').runMigrations({config:require('./scripts/ci/app-config-fixture.cjs').testConfigForDatabase(process.env.CI_APP_DATABASE_URL),directory:process.env.MIGRATION_TEST_DIRECTORY}).catch(e=>{console.error(e.message,e.sqlCode??'');process.exitCode=1})`,
    ],
    {
      cwd: resolve(__dirname, '../..'),
      env: {
        ...process.env,
        CI_APP_DATABASE_URL: url,
        MIGRATION_TEST_DIRECTORY: directory,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  processChild.stdout.on('data', (b) => (output += b));
  processChild.stderr.on('data', (b) => (output += b));
  return {
    process: processChild,
    done: new Promise((resolve) => {
      processChild.once('error', (error) =>
        resolve({ code: null, signal: null, output: error.code }),
      );
      processChild.once('close', (code, signal) =>
        resolve({ code, signal, output }),
      );
    }),
  };
}
async function waitFor(pool, stage, sql, params) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (Number((await pool.query(sql, params)).rows[0].n)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error(`MIGRATION_TEST_WAIT_TIMEOUT_${stage}`);
}
async function main() {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST_ENV_REQUIRED');
  const target = new URL(process.env.R2_TEST_DATABASE_URL || '');
  if (
    target.hostname !== 'db' ||
    target.port !== '5432' ||
    target.pathname !== '/retro_r2_test_migrations_20261113'
  )
    throw Error('ISOLATED_MIGRATION_DATABASE_REQUIRED');
  const files = await manifest();
  const nextVersion = files.length + 1;
  const pendingFile = (name) =>
    `${String(nextVersion).padStart(3, '0')}_${name}.sql`;
  const admin = new Pool({
    connectionString: target.href,
    max: 2,
    connectionTimeoutMillis: 5000,
    // FILE_COPY forces checkpoints on the isolated PostgreSQL instance.
    statement_timeout: 60000,
  });
  async function fixture(title, test) {
    const name = `retro_migration_${randomBytes(8).toString('hex')}`;
    const url = new URL(target);
    url.pathname = `/${name}`;
    const directory = await fs.mkdtemp(join(tmpdir(), 'migration-'));
    let databaseCreated = false;
    let pool;
    try {
      await admin.query(`CREATE DATABASE "${name}" STRATEGY FILE_COPY`);
      databaseCreated = true;
      pool = new Pool({
        connectionString: url.href,
        max: 4,
        connectionTimeoutMillis: 5000,
        statement_timeout: 20000,
      });
      const config = testConfigForDatabase(url.href);
      for (const file of files)
        await fs.copyFile(join(source, file.name), join(directory, file.name));
      const run = () => runMigrations({ config, directory });
      await test({ pool, directory, run, url: url.href });
    } finally {
      try {
        await pool?.end();
        if (databaseCreated) {
          // Pool.end() can finish before PostgreSQL sees its idle clients disconnect.
          await waitFor(
            admin,
            'FIXTURE_CLEANUP',
            'SELECT (NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = $1))::int AS n',
            [name],
          );
          await admin.query(`DROP DATABASE "${name}"`);
        }
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    }
    count++;
    console.log(`PASS ${title}`);
  }
  try {
    assert.equal(
      (await admin.query('SELECT current_database() AS name')).rows[0].name,
      target.pathname.slice(1),
    );
    await fixture(
      'fresh final schema, sparse preferences, defaults, extensible appearance and exact repeat',
      async ({ pool, run }) => {
        await run();
        const rows = (
          await pool.query(
            'SELECT version,name,checksum,kind FROM schema_migrations ORDER BY version',
          )
        ).rows;
        assert.deepEqual(
          rows,
          files.map(({ version, name, checksum }) => ({
            version,
            name,
            checksum,
            kind: 'applied',
          })),
        );
        assert.equal(
          (await pool.query('SELECT count(*)::int n FROM user_preferences'))
            .rows[0].n,
          0,
        );
        const seed = (
          await pool.query(
            "SELECT adopt_until-cutover_at=interval '30 days' AS valid FROM auth_session_transition",
          )
        ).rows;
        assert.deepEqual(seed, [{ valid: true }]);
        const owner = (
          await pool.query(
            "INSERT INTO users(name,type) VALUES('Synthetic migration','guest') RETURNING id,avatar_initialized,created_at=now() AS instant",
          )
        ).rows[0];
        assert.equal(owner.avatar_initialized, true);
        assert.equal(owner.instant, true);
        const board = (
          await pool.query(
            "INSERT INTO boards(name) VALUES('Synthetic current') RETURNING timer_auto_transition,hide_ideas,hide_votes,anonymous,lifecycle_generation::text",
          )
        ).rows[0];
        assert.deepEqual(board, {
          timer_auto_transition: true,
          hide_ideas: false,
          hide_votes: false,
          anonymous: false,
          lifecycle_generation: '0',
        });
        const defaults = await pool.query(
          'INSERT INTO user_preferences(user_id) VALUES($1) RETURNING palette,visual_style',
          [owner.id],
        );
        assert.deepEqual(defaults.rows, [
          { palette: 'default', visual_style: 'classic' },
        ]);
        await pool.query(
          'UPDATE user_preferences SET palette=$2,visual_style=$3 WHERE user_id=$1',
          [owner.id, 'future-palette', 'future-visual-style'],
        );
        const before = await snapshot(pool);
        await run();
        assert.equal(await snapshot(pool), before);
      },
    );
    await fixture(
      'appearance upgrade preserves existing preferences and sparse accounts',
      async ({ pool, directory, run, url }) => {
        const style = files.find(
          ({ name }) => name === '003_visual_style_preferences.sql',
        );
        assert.ok(style);
        const previous = join(directory, 'before-visual-style');
        await fs.mkdir(previous);
        for (const { version, name } of files) {
          if (version < style.version)
            await fs.copyFile(join(directory, name), join(previous, name));
        }
        await runMigrations({
          config: testConfigForDatabase(url),
          directory: previous,
        });
        const {
          rows: [user],
        } = await pool.query(
          "INSERT INTO users(name,type) VALUES('Stored preferences','guest') RETURNING id",
        );
        await pool.query(
          "INSERT INTO users(name,type) VALUES('Sparse preferences','guest')",
        );
        const userId = user.id;
        await pool.query(
          "INSERT INTO user_preferences(user_id,palette,display_time_zone,revision) VALUES($1,'sage',NULL,17)",
          [userId],
        );
        const futurePalette = 'future-palette';
        await assert.rejects(
          pool.query(
            'UPDATE user_preferences SET palette=$2 WHERE user_id=$1',
            [userId, futurePalette],
          ),
          { code: '23514' },
        );

        await run();
        const stored = async () =>
          (
            await pool.query(
              'SELECT user_id,palette,display_time_zone,revision::text,visual_style FROM user_preferences',
            )
          ).rows;
        assert.deepEqual(await stored(), [
          {
            user_id: userId,
            palette: 'sage',
            display_time_zone: null,
            revision: '17',
            visual_style: 'classic',
          },
        ]);
        assert.deepEqual(
          (
            await pool.query(
              'SELECT version FROM schema_migrations ORDER BY version',
            )
          ).rows,
          files.map(({ version }) => ({ version })),
        );
        await assert.rejects(
          pool.query('UPDATE user_preferences SET visual_style=NULL'),
          { code: '23502' },
        );
        await assert.rejects(
          pool.query('UPDATE user_preferences SET palette=NULL'),
          { code: '23502' },
        );
        const futureStyle = 'future-visual-style';
        await pool.query(
          'UPDATE user_preferences SET visual_style=$2 WHERE user_id=$1',
          [userId, futureStyle],
        );
        // An older API's upsert only writes palette and time zone.
        await pool.query(
          `INSERT INTO user_preferences(user_id,palette,display_time_zone,revision)
           VALUES($1,'porcelain','auto',1) ON CONFLICT(user_id) DO UPDATE
           SET palette=EXCLUDED.palette,display_time_zone=EXCLUDED.display_time_zone,
               revision=user_preferences.revision+1`,
          [userId],
        );
        assert.deepEqual(await stored(), [
          {
            user_id: userId,
            palette: 'porcelain',
            display_time_zone: 'auto',
            revision: '18',
            visual_style: futureStyle,
          },
        ]);
        await pool.query(
          'UPDATE user_preferences SET palette=$2 WHERE user_id=$1',
          [userId, futurePalette],
        );
        await run();
        assert.deepEqual(await stored(), [
          {
            user_id: userId,
            palette: futurePalette,
            display_time_zone: 'auto',
            revision: '18',
            visual_style: futureStyle,
          },
        ]);
      },
    );
    await fixture(
      'initial SQL failure rolls back every application object and stamp; retry succeeds',
      async ({ pool, directory, run }) => {
        const first = (await manifest())[0];
        const sql = await fs.readFile(join(directory, first.name), 'utf8');
        await fs.writeFile(join(directory, first.name), sql + '\nSELECT 1/0;');
        await assert.rejects(run(), /MIGRATION_SQL_FAILED/);
        assert.equal(
          (await pool.query('SELECT count(*)::int n FROM schema_migrations'))
            .rows[0].n,
          0,
        );
        assert.equal(
          (await pool.query("SELECT to_regclass('public.boards') AS name"))
            .rows[0].name,
          null,
        );
        await fs.writeFile(join(directory, first.name), sql);
        await run();
      },
    );
    for (const kind of [
      'untracked',
      'empty-ledger',
      'old25',
      'gapped',
      'unknown',
      'baseline',
    ])
      await fixture(
        `reject ${kind} without mutation`,
        async ({ pool, run }) => {
          if (kind === 'untracked')
            await pool.query('CREATE TABLE partial_state(id integer)');
          else {
            await run();
            if (kind === 'empty-ledger')
              await pool.query('DELETE FROM schema_migrations');
            if (kind === 'old25') {
              await pool.query('DELETE FROM schema_migrations WHERE version>1');
              await pool.query(
                "INSERT INTO schema_migrations(version,name,checksum,kind) SELECT i,lpad(i::text,3,'0')||'_legacy.sql',repeat('a',64),'applied' FROM generate_series(2,25) i",
              );
            }
            if (kind === 'gapped')
              await pool.query(
                'UPDATE schema_migrations SET version=$1 WHERE version=1',
                [nextVersion],
              );
            if (kind === 'unknown')
              await pool.query(
                "INSERT INTO schema_migrations(version,name,checksum,kind) VALUES($1,$2,repeat('b',64),'applied')",
                [nextVersion, pendingFile('unknown')],
              );
            if (kind === 'baseline')
              await pool.query("UPDATE schema_migrations SET kind='baseline'");
          }
          const before = await snapshot(pool);
          await assert.rejects(run(), /MIGRATION_(UNTRACKED_SCHEMA|LEDGER_)/);
          assert.equal(await snapshot(pool), before);
        },
      );
    await fixture(
      'checksum drift rejected before pending migration; contiguous next migration applies once',
      async ({ pool, directory, run }) => {
        await run();
        const first = (await manifest())[0],
          path = join(directory, first.name),
          sql = await fs.readFile(path, 'utf8');
        await fs.writeFile(
          join(directory, pendingFile('future')),
          'CREATE TABLE future_state(id integer PRIMARY KEY); INSERT INTO future_state VALUES(1);',
        );
        await fs.writeFile(path, sql + '\n-- drift');
        await assert.rejects(run(), /MIGRATION_CHECKSUM_MISMATCH/);
        assert.equal(
          (await pool.query("SELECT to_regclass('future_state') AS name"))
            .rows[0].name,
          null,
        );
        await fs.writeFile(path, sql);
        await run();
        const before = await snapshot(pool);
        await run();
        assert.equal(await snapshot(pool), before);
      },
    );
    for (const mode of ['sql', 'deferred-commit', 'ledger-insert'])
      await fixture(
        `${mode} failure rolls back pending DDL and ledger`,
        async ({ pool, directory, run }) => {
          await run();
          if (mode === 'ledger-insert')
            await pool.query(
              `CREATE FUNCTION reject_stamp() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.version=${nextVersion} THEN RAISE EXCEPTION 'SYNTHETIC'; END IF; RETURN NEW; END$$; CREATE TRIGGER reject_stamp BEFORE INSERT ON schema_migrations FOR EACH ROW EXECUTE FUNCTION reject_stamp()`,
            );
          const sql =
            mode === 'deferred-commit'
              ? 'CREATE TABLE failed_change(id integer PRIMARY KEY,parent integer REFERENCES failed_change(id) DEFERRABLE INITIALLY DEFERRED); INSERT INTO failed_change VALUES(1,2);'
              : 'CREATE TABLE failed_change(id integer);' +
                (mode === 'sql' ? 'SELECT 1/0;' : '');
          await fs.writeFile(join(directory, pendingFile('failure')), sql);
          const before = await snapshot(pool);
          await assert.rejects(run(), /MIGRATION_SQL_FAILED/);
          assert.equal(await snapshot(pool), before);
          assert.equal(
            (await pool.query("SELECT to_regclass('failed_change') AS name"))
              .rows[0].name,
            null,
          );
        },
      );
    await fixture(
      'SQL scanner rejects transaction escapes before DDL',
      async ({ pool, directory, run }) => {
        await run();
        const before = await snapshot(pool);
        for (const newline of ['\r', '\r\n', '\n']) {
          await fs.writeFile(
            join(directory, pendingFile('escape')),
            `CREATE TABLE escaped(id integer); -- comment${newline}COMMIT; SELECT 1/0;`,
          );
          await assert.rejects(
            run(),
            /MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED/,
          );
          assert.equal(await snapshot(pool), before);
        }
      },
    );
    for (const killed of [false, true])
      await fixture(
        killed
          ? 'killed runner rolls back and releases advisory lock'
          : 'two fresh starts serialize and apply initial once',
        async ({ pool, directory, url }) => {
          const first = (await manifest())[0],
            file = join(directory, first.name),
            sql = await fs.readFile(file, 'utf8');
          // Block after the first DDL so the test observes an open transaction
          // without waiting for the entire initial schema to finish on disk.
          await fs.writeFile(
            file,
            `CREATE TABLE migration_recovery_probe(id integer PRIMARY KEY);
SELECT pg_advisory_lock(1741,999); SELECT pg_advisory_unlock(1741,999);
${sql}`,
          );
          const holder = await pool.connect();
          let one, two;
          try {
            await holder.query('SELECT pg_advisory_lock(1741,999)');
            one = child(url, directory);
            await waitFor(
              pool,
              'FIRST_FIXTURE_LOCK',
              "SELECT count(*) n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=1741 AND objid=999 AND NOT granted",
            );
            two = child(url, directory);
            await waitFor(
              pool,
              'SECOND_RUNNER_LOCK',
              `SELECT count(*) n FROM pg_locks AS runner
               WHERE runner.locktype='advisory' AND runner.classid=${LOCK[0]}
                 AND runner.objid=${LOCK[1]} AND NOT runner.granted
                 AND runner.database=(SELECT oid FROM pg_database WHERE datname=current_database())
                 AND EXISTS (
                   SELECT 1 FROM pg_locks AS fixture
                   WHERE fixture.locktype='advisory' AND fixture.database=runner.database
                     AND fixture.classid=1741 AND fixture.objid=999 AND NOT fixture.granted
                     AND fixture.pid=ANY(pg_blocking_pids(runner.pid))
                 )`,
            );
            if (killed) assert.ok(one.process.kill('SIGKILL'));
          } catch (error) {
            one?.process.kill('SIGKILL');
            two?.process.kill('SIGKILL');
            const results = await Promise.all([one?.done, two?.done]);
            console.error('Migration barrier failed', error.message, results);
            throw error;
          } finally {
            try {
              await holder.query('SELECT pg_advisory_unlock(1741,999)');
            } finally {
              holder.release();
            }
          }
          const a = await one.done,
            b = await two.done;
          assert.equal(killed ? a.signal : a.code, killed ? 'SIGKILL' : 0);
          assert.equal(b.code, 0, b.output);
          assert.equal(
            (await pool.query('SELECT count(*)::int n FROM schema_migrations'))
              .rows[0].n,
            files.length,
          );
          assert.equal(
            (
              await pool.query(
                'SELECT count(*)::int n FROM auth_session_transition',
              )
            ).rows[0].n,
            1,
          );
        },
      );
  } finally {
    await admin.end();
    console.log(`Migration cases completed: ${count}`);
  }
}
main().catch((error) => {
  console.error(
    error.name === 'AssertionError'
      ? error
      : /^[A-Z0-9_]+$/.test(error.message || '')
        ? error.message
        : /^[A-Z0-9]{5}$/.test(error.code || '')
          ? `MIGRATION_TEST_FAILED SQLSTATE ${error.code}`
          : 'MIGRATION_TEST_FAILED',
  );
  process.exitCode = 1;
});
