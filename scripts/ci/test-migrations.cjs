const assert = require('node:assert/strict');
const {
  mkdtemp,
  readFile,
  copyFile,
  writeFile,
  rm,
} = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const {
  runMigrations: applyMigrations,
  loadManifest,
  LOCK,
} = require('../migrate.cjs');
const { testConfigForDatabase } = require('./app-config-fixture.cjs');
const runKnownMigrations = ({ connectionString, ...options }) =>
  applyMigrations({
    config: testConfigForDatabase(connectionString),
    ...options,
  });
let historicalDirectory;
const runMigrations = (options) =>
  runKnownMigrations({ directory: historicalDirectory, ...options });
const { BoundedClient } = require('../pg-client.cjs');

const source = resolve(__dirname, '../../migrations');
const names = [
  '001_init.sql',
  '002_board_phase.sql',
  '003_reset_inactive_timers.sql',
  '004_board_integrity.sql',
];
const tables = [
  'users',
  'boards',
  'board_members',
  'board_columns',
  'column_cards',
  'card_likes',
  'card_comments',
  'board_timer',
];

// Preserve bounded failure context without printing SQL values or connection URLs.
function diagnosticPool(config) {
  const pool = new Pool(config);
  const query = pool.query.bind(pool);
  pool.query = (...args) => {
    const text = typeof args[0] === 'string' ? args[0] : args[0]?.text || '';
    const operation =
      /^\s*(CREATE\s+DATABASE|DROP\s+DATABASE|[A-Z]+)/i
        .exec(text)?.[1]
        ?.toUpperCase() || 'SQL';
    const relation = /\b(?:INTO|FROM|TABLE)\s+([a-z_]+)/i.exec(text)?.[1] || '';
    const result = query(...args);
    if (!result || typeof result.catch !== 'function') return result;
    return result.catch((error) => {
      if (error && typeof error === 'object')
        error.testOperation ??= [operation, relation].filter(Boolean).join(' ');
      throw error;
    });
  };
  return pool;
}

function child(url, directory, args = []) {
  const program = [
    '-e',
    `require('./scripts/migrate.cjs').runMigrations({config:require('./scripts/ci/app-config-fixture.cjs').testConfigForDatabase(process.env.CI_APP_DATABASE_URL),directory:process.env.R2_MIGRATION_DIRECTORY,baseline:${args.includes('baseline-current-through004')},preflight:${args.includes('preflight-current-through004')}}).catch(error=>{console.error(error?.message==='BASELINE_REQUIRED'?'BASELINE_REQUIRED':'MIGRATION_FAILED');process.exitCode=1})`,
  ];
  const processChild = spawn(process.execPath, program, {
    cwd: resolve(__dirname, '../..'),
    env: {
      PATH: process.env.PATH,
      CI_APP_DATABASE_URL: url,
      R2_MIGRATION_DIRECTORY: directory || historicalDirectory,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  processChild.stdout.on('data', (chunk) => {
    output += chunk;
  });
  processChild.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const done = new Promise((resolve, reject) => {
    processChild.on('error', reject);
    processChild.on('exit', (code, signal) =>
      resolve({ code, signal, output }),
    );
  });
  return { process: processChild, done };
}

async function snapshot(pool) {
  const result = {};
  for (const table of tables)
    result[table] = (
      await pool.query(
        `SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY to_jsonb(t)::text`,
      )
    ).rows;
  return JSON.stringify(result);
}

async function populatedCurrent(pool, phaseAddedBy002 = false) {
  await pool.query('BEGIN');
  try {
    for (const name of names) {
      let sql = await readFile(join(source, name), 'utf8');
      if (name === names[0] && phaseAddedBy002) {
        const original = sql;
        sql = sql.replace(
          /  phase board_phase NOT NULL DEFAULT 'created',\n/,
          '',
        );
        assert.notEqual(sql, original);
      }
      await pool.query(sql);
    }
    await pool.query('COMMIT');
  } catch (error) {
    await pool.query('ROLLBACK');
    throw error;
  }
  const ids = Array.from({ length: 5 }, () => randomUUID());
  await pool.query(
    "INSERT INTO users(id,name,type) VALUES($1,'R2 sentinel','guest')",
    [ids[0]],
  );
  await pool.query(
    "INSERT INTO boards(id,name,phase) VALUES($1,'R2 existing','closed')",
    [ids[1]],
  );
  await pool.query(
    "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'owner')",
    [ids[1], ids[0]],
  );
  await pool.query(
    "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'R2 existing column')",
    [ids[2], ids[1]],
  );
  await pool.query(
    "INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,'R2 parent')",
    [ids[3], ids[2], ids[0]],
  );
  await pool.query(
    "INSERT INTO column_cards(id,column_id,author_id,parent_id,text) VALUES($1,$2,$3,$4,'R2 child')",
    [ids[4], ids[2], ids[0], ids[3]],
  );
  await pool.query('INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)', [
    ids[4],
    ids[0],
  ]);
  await pool.query(
    "INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,'R2 existing comment')",
    [ids[4], ids[0]],
  );
  await pool.query(
    'INSERT INTO board_timer(board_id,duration_minutes) VALUES($1,3)',
    [ids[1]],
  );
  return ids;
}

async function main() {
  let target;
  try {
    target = new URL(process.env.R2_MIGRATION_TEST_DATABASE_URL || '');
  } catch {
    throw new Error('R2_MIGRATION_TEST_DATABASE_URL_REQUIRED');
  }
  assert.ok(['postgres:', 'postgresql:'].includes(target.protocol));
  assert.equal(target.hostname, 'db');
  assert.equal(target.port, '5432');
  assert.equal(target.pathname, '/retro_r2_test_migrations_20261113');
  const admin = diagnosticPool({
    connectionString: target.href,
    max: 2,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
  });
  admin.on('error', () => {});
  const identity = (
    await admin.query(
      'SELECT current_database() AS name,inet_server_addr() AS address',
    )
  ).rows[0];
  assert.equal(identity.name, 'retro_r2_test_migrations_20261113');
  assert.ok(identity.address);
  historicalDirectory = await mkdtemp(
    join(tmpdir(), 'retro-r2-known-manifest-'),
  );
  for (const name of names)
    await copyFile(join(source, name), join(historicalDirectory, name));
  let cases = 0;
  const smoke = process.argv.includes('--smoke');
  async function fixture(test) {
    const name = `retro_r2_test_case_${randomBytes(6).toString('hex')}`;
    const url = new URL(target);
    url.pathname = `/${name}`;
    const directory = await mkdtemp(join(tmpdir(), 'retro-r2-migrations-'));
    let pool;
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      pool = diagnosticPool({
        connectionString: url.href,
        max: 4,
        connectionTimeoutMillis: 2000,
        statement_timeout: 10000,
      });
      pool.on('error', () => {});
      for (const file of names)
        await copyFile(join(source, file), join(directory, file));
      await test({ url: url.href, pool, directory });
      cases++;
    } finally {
      if (pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await rm(directory, { recursive: true, force: true });
    }
  }
  async function noLedger(pool) {
    assert.equal(
      (
        await pool.query(
          "SELECT to_regclass('public.schema_migrations') AS ledger",
        )
      ).rows[0].ledger,
      null,
    );
  }
  async function absent(pool, name) {
    assert.equal(
      (
        await pool.query('SELECT to_regclass($1) AS relation', [
          `public.${name}`,
        ])
      ).rows[0].relation,
      null,
    );
  }
  async function waitFor(pool, query) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (Number((await pool.query(query)).rows[0].n) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('POSTGRESQL_BARRIER_NOT_REACHED');
  }
  try {
    await fixture(async ({ url, pool }) => {
      assert.equal((await child(url).done).code, 0);
      const ledger = (
        await pool.query(
          'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
        )
      ).rows;
      assert.equal(ledger.length, 4);
      assert.deepEqual(
        ledger.map((r) => r.kind),
        Array(4).fill('applied'),
      );
      await pool.query(
        "INSERT INTO users(name,type) VALUES('R2 fresh sentinel','guest')",
      );
      await pool.query(
        "INSERT INTO boards(name,phase) VALUES('R2 fresh board','voting')",
      );
      const before = await snapshot(pool);
      assert.equal((await child(url).done).code, 0);
      assert.equal(await snapshot(pool), before);
      assert.deepEqual(
        (
          await pool.query(
            'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
          )
        ).rows,
        ledger,
      );
      console.log(
        'PASS M1 fresh CLI/repeat: exact ledger and existing data unchanged',
      );
    });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool);
      const before = await snapshot(pool);
      assert.equal(
        (await child(url, undefined, ['preflight-current-through004']).done)
          .code,
        0,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      const rejected = await child(url).done;
      assert.notEqual(rejected.code, 0);
      assert.match(rejected.output, /BASELINE_REQUIRED/);
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      assert.equal(
        (await child(url, undefined, ['baseline-current-through004']).done)
          .code,
        0,
      );
      assert.equal(await snapshot(pool), before);
      assert.deepEqual(
        (
          await pool.query(
            'SELECT kind FROM schema_migrations ORDER BY version',
          )
        ).rows.map((r) => r.kind),
        Array(4).fill('baseline'),
      );
      assert.equal((await child(url).done).code, 0);
      assert.equal(await snapshot(pool), before);
      console.log(
        'PASS M2 explicit known baseline: no historical SQL replay/data rewrite',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await writeFile(
        join(directory, '005_rollback.sql'),
        'CREATE TABLE r2_partial(id integer); SELECT 1/0;',
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_SQL_FAILED/,
      );
      await absent(pool, 'r2_partial');
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      await writeFile(
        join(directory, '005_rollback.sql'),
        'CREATE TABLE r2_partial(id integer);',
      );
      await runMigrations({ connectionString: url, directory });
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        5,
      );
      console.log('PASS M6 SQL/ledger rollback and corrected unapplied retry');
    });
    await fixture(async ({ url, pool }) => {
      const manifest = await loadManifest(source);
      await runKnownMigrations({ connectionString: url, directory: source });
      const ledger = (
        await pool.query(
          'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
        )
      ).rows;
      assert.deepEqual(
        ledger.map((row) => row.version),
        manifest.map((file) => file.version),
      );
      assert.ok(
        ledger.some((row) => row.name === '012_board_member_qualification.sql'),
      );
      assert.equal(
        (
          await pool.query(
            "SELECT to_regclass('public.board_participation') AS name",
          )
        ).rows[0].name,
        null,
      );
      const id = randomUUID(),
        board = randomUUID();
      await pool.query(
        "INSERT INTO users(id,name,type) VALUES($1,'C4 fresh readonly','guest')",
        [id],
      );
      await pool.query(
        "INSERT INTO boards(id,name) VALUES($1,'C4 fresh board')",
        [board],
      );
      await pool.query(
        "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'readonly')",
        [board, id],
      );
      assert.deepEqual(
        (
          await pool.query(
            'SELECT role,qualified_at,basis FROM board_members WHERE board_id=$1 AND user_id=$2',
            [board, id],
          )
        ).rows,
        [{ role: 'readonly', qualified_at: null, basis: null }],
      );
      await assert.rejects(
        pool.query(
          "UPDATE board_members SET basis='active_phase' WHERE board_id=$1 AND user_id=$2",
          [board, id],
        ),
        (error) => error.code === '23514',
      );
      const before = await snapshot(pool);
      await runKnownMigrations({ connectionString: url, directory: source });
      assert.equal(await snapshot(pool), before);
      assert.deepEqual(
        (
          await pool.query(
            'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
          )
        ).rows,
        ledger,
      );
      console.log(
        'PASS C4 fresh current manifest/repeat: canonical nullable qualification and exact ledger',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      const manifest = await loadManifest(source);
      for (const file of manifest.filter(
        (file) => file.version > 4 && file.version < 12,
      ))
        await copyFile(join(source, file.name), join(directory, file.name));
      await runKnownMigrations({ connectionString: url, directory });
      const owner = randomUUID(),
        readonly = randomUUID(),
        legacy = randomUUID(),
        author = randomUUID(),
        dirty = randomUUID(),
        board = randomUUID(),
        column = randomUUID();
      for (const id of [owner, readonly, legacy, author, dirty])
        await pool.query(
          "INSERT INTO users(id,name,type) VALUES($1,'C4 synthetic legacy','guest')",
          [id],
        );
      await pool.query(
        "INSERT INTO boards(id,name,phase) VALUES($1,'C4 existing retro','closed')",
        [board],
      );
      await pool.query(
        "INSERT INTO board_members(board_id,user_id,role,created_at) VALUES($1,$2,'owner','2024-01-01'),($1,$3,'readonly','2024-02-02'),($1,$4,'moderator','2024-03-03')",
        [board, owner, readonly, dirty],
      );
      await pool.query(
        "INSERT INTO board_participation(board_id,user_id,qualified_at,basis) VALUES($1,$2,'2024-04-04T00:00:00Z','owner'),($1,$3,'2024-05-05T00:00:00Z','join')",
        [board, owner, legacy],
      );
      await pool.query(
        "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'C4 source')",
        [column, board],
      );
      await pool.query(
        "INSERT INTO column_cards(column_id,author_id,text) VALUES($1,$2,'Existing authored content must not grant qualification')",
        [column, author],
      );
      const ledger = (
        await pool.query(
          'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
        )
      ).rows;
      await assert.rejects(
        runKnownMigrations({ connectionString: url, directory: source }),
        /MIGRATION_SQL_FAILED/,
      );
      assert.deepEqual(
        (
          await pool.query(
            'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
          )
        ).rows,
        ledger,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='board_members' AND column_name='qualified_at'",
          )
        ).rows[0].n,
        0,
      );
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM board_participation'))
          .rows[0].n,
        2,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM board_members WHERE board_id=$1 AND user_id=$2',
            [board, dirty],
          )
        ).rows[0].n,
        1,
      );
      // Correct only the deliberately dirty, unapplied synthetic fixture.
      await pool.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [board, dirty],
      );
      const members = (
        await pool.query(
          `SELECT board_id,user_id,role,
            to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM board_members ORDER BY user_id`,
        )
      ).rows;
      const facts = (
        await pool.query(
          'SELECT board_id,user_id,qualified_at,basis FROM board_participation ORDER BY user_id',
        )
      ).rows;
      // Only 017's eight legacy absolute columns change representation here.
      // Keep every other value exact, including microseconds. The 011 values
      // are UTC-naive components; after 017, explicitly project instants to UTC.
      // Do not alter snapshot(): rollback/baseline fixtures require raw equality.
      const utcUpgradeSnapshot = async (legacy) => {
        const result = {};
        for (const table of tables) {
          const fields = table === 'board_timer' ? [] : ['created_at'];
          if (table === 'boards') fields.push('expires_at');
          const dates = fields.map((field) => {
            const utc = legacy
              ? `t.${field}`
              : `(t.${field} AT TIME ZONE 'UTC')`;
            return `'${field}',to_char(${utc},'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
          });
          const row = dates.length
            ? `to_jsonb(t) || jsonb_build_object(${dates.join(',')})`
            : 'to_jsonb(t)';
          result[table] = (
            await pool.query(
              `SELECT ${row} AS row FROM public.${table} t ORDER BY (${row})::text`,
            )
          ).rows;
        }
        return result;
      };
      const before = await utcUpgradeSnapshot(true);
      delete before.board_members;
      const addedBoardDefaults = {
        series_id: null,
        hide_ideas: false,
        hide_votes: false,
        anonymous: false,
      };
      for (const { row } of before.boards)
        for (const field of Object.keys(addedBoardDefaults))
          assert.equal(Object.hasOwn(row, field), false);
      await runKnownMigrations({ connectionString: url, directory: source });
      const after = await utcUpgradeSnapshot(false);
      delete after.board_members;
      // Only these known additive columns may differ from the 011 data model.
      // Verify their exact defaults before comparing every original field.
      for (const { row } of after.boards)
        for (const [field, value] of Object.entries(addedBoardDefaults)) {
          assert.equal(row[field], value);
          delete row[field];
        }
      assert.deepEqual(after, before);
      assert.deepEqual(
        (
          await pool.query(
            `SELECT board_id,user_id,role,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM board_members WHERE role IS NOT NULL ORDER BY user_id`,
          )
        ).rows,
        members,
      );
      assert.deepEqual(
        (
          await pool.query(
            'SELECT board_id,user_id,qualified_at,basis FROM board_members WHERE qualified_at IS NOT NULL ORDER BY user_id',
          )
        ).rows,
        facts,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM board_members WHERE user_id=$1',
            [author],
          )
        ).rows[0].n,
        0,
      );
      assert.equal(
        (
          await pool.query('SELECT role FROM board_members WHERE user_id=$1', [
            legacy,
          ])
        ).rows[0].role,
        null,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT qualified_at FROM board_members WHERE user_id=$1',
            [readonly],
          )
        ).rows[0].qualified_at,
        null,
      );
      const complete = (
        await pool.query(
          'SELECT version,name,checksum,kind,applied_at FROM schema_migrations ORDER BY version',
        )
      ).rows;
      assert.deepEqual(
        complete.filter((row) => row.version < 12),
        ledger,
      );
      assert.equal(complete.length, manifest.length);
      const stable = await snapshot(pool);
      await runKnownMigrations({ connectionString: url, directory: source });
      assert.equal(await snapshot(pool), stable);
      console.log(
        'PASS C4 tracked 011 to current: dirty012/ledger rollback, corrected retry, exact roles/legacy facts/data',
      );
    });
    if (smoke) return;
    await fixture(async ({ url, pool, directory }) => {
      await writeFile(join(directory, names[2]), 'SELECT 1/0;');
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_SQL_FAILED/,
      );
      assert.deepEqual(
        (
          await pool.query(
            'SELECT version,kind FROM schema_migrations ORDER BY version',
          )
        ).rows,
        [
          { version: 1, kind: 'applied' },
          { version: 2, kind: 'applied' },
        ],
      );
      await pool.query(
        "INSERT INTO boards(name,phase) VALUES('R2 applied-prefix sentinel','voting')",
      );
      const before = await snapshot(pool);
      await copyFile(join(source, names[2]), join(directory, names[2]));
      await runMigrations({ connectionString: url, directory });
      assert.equal(await snapshot(pool), before);
      assert.deepEqual(
        (
          await pool.query(
            'SELECT kind FROM schema_migrations ORDER BY version',
          )
        ).rows.map((row) => row.kind),
        Array(4).fill('applied'),
      );
      console.log(
        'PASS M3 fresh partial applied history remains retryable without baseline',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await pool.query(
        "INSERT INTO boards(name,phase) VALUES('R2 kind sentinel','voting')",
      );
      const before = await snapshot(pool);
      await writeFile(
        join(directory, '005_kind.sql'),
        'CREATE TABLE r2_kind_five(id integer);',
      );
      await writeFile(
        join(directory, '006_kind.sql'),
        'CREATE TABLE r2_kind_six(id integer);',
      );
      await pool.query(
        "UPDATE schema_migrations SET kind='baseline' WHERE version<=2",
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_LEDGER_INVALID/,
      );
      await absent(pool, 'r2_kind_five');
      await absent(pool, 'r2_kind_six');
      assert.equal(await snapshot(pool), before);
      await pool.query(
        "UPDATE schema_migrations SET kind='baseline' WHERE version<=4",
      );
      await runMigrations({ connectionString: url, directory });
      assert.deepEqual(
        (
          await pool.query(
            'SELECT kind FROM schema_migrations ORDER BY version',
          )
        ).rows.map((row) => row.kind),
        ['baseline', 'baseline', 'baseline', 'baseline', 'applied', 'applied'],
      );
      await writeFile(
        join(directory, '007_kind.sql'),
        'CREATE TABLE r2_kind_seven(id integer);',
      );
      await pool.query(
        "UPDATE schema_migrations SET kind='baseline' WHERE version=5",
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_LEDGER_INVALID/,
      );
      await absent(pool, 'r2_kind_seven');
      assert.equal(await snapshot(pool), before);
      console.log(
        'PASS M3 partial baseline and baseline005 rejected before pending SQL; complete baseline accepts future applied migrations',
      );
    });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool, true);
      const last = await pool.query(
        "SELECT attname FROM pg_attribute WHERE attrelid='public.boards'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum DESC LIMIT 1",
      );
      assert.equal(last.rows[0].attname, 'phase');
      const before = await snapshot(pool);
      assert.equal(
        (await child(url, undefined, ['preflight-current-through004']).done)
          .code,
        0,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      assert.equal(
        (await child(url, undefined, ['baseline-current-through004']).done)
          .code,
        0,
      );
      assert.equal((await child(url).done).code, 0);
      assert.equal(await snapshot(pool), before);
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      console.log(
        'PASS M2 actual current physical layout with phase added by 002: semantic baseline preserves data',
      );
    });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool);
      await pool.query('ALTER TABLE users ALTER COLUMN name DROP NOT NULL');
      const before = await snapshot(pool);
      await assert.rejects(
        runMigrations({ connectionString: url, preflight: true }),
        /BASELINE_SCHEMA_MISMATCH/,
      );
      await assert.rejects(
        runMigrations({ connectionString: url, baseline: true }),
        /BASELINE_SCHEMA_MISMATCH/,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log(
        'PASS M3 changed column metadata remains rejected despite physical-order normalization',
      );
    });
    await fixture(async ({ url, pool }) => {
      const sql = (await readFile(join(source, names[0]), 'utf8')).replace(
        /  phase board_phase NOT NULL DEFAULT 'created',\n/,
        '',
      );
      await pool.query(sql);
      await pool.query(
        "INSERT INTO boards(name) VALUES('R2 partial sentinel')",
      );
      const before = await snapshot(pool);
      await assert.rejects(
        runMigrations({ connectionString: url, baseline: true }),
        /BASELINE_SCHEMA_MISMATCH/,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log('PASS M3 partial historical schema rejected without repair');
    });
    await fixture(async ({ url, pool }) => {
      const ids = await populatedCurrent(pool);
      await pool.query(
        'UPDATE board_timer SET is_running=true,started_at=now() WHERE board_id=$1',
        [ids[1]],
      );
      const before = await snapshot(pool);
      await assert.rejects(
        runMigrations({ connectionString: url, baseline: true }),
        /BASELINE_DATA_INVALID/,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log('PASS M3 dirty historical 003 state rejected, not repaired');
    });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool);
      await pool.query('ALTER TABLE boards ENABLE ROW LEVEL SECURITY');
      const before = await snapshot(pool);
      await assert.rejects(
        runMigrations({ connectionString: url, baseline: true }),
        /BASELINE_SCHEMA_MISMATCH/,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log(
        'PASS M3 unexpected RLS schema rejected before ledger creation',
      );
    });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool);
      const before = await snapshot(pool);
      const original = BoundedClient.prototype.query;
      BoundedClient.prototype.query = async function (...args) {
        const result = await original.apply(this, args);
        if (
          typeof args[0] === 'string' &&
          args[0].startsWith('INSERT INTO public.schema_migrations') &&
          args[0].includes("'baseline'") &&
          args[1][0] === 2
        )
          await original.call(this, 'SELECT 1/0');
        return result;
      };
      try {
        await assert.rejects(
          runMigrations({ connectionString: url, baseline: true }),
        );
      } finally {
        BoundedClient.prototype.query = original;
      }
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log(
        'PASS M2 baseline real SQL fault after second stamp rolls back all four stamps/DDL',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      await populatedCurrent(pool);
      const before = await snapshot(pool);
      await writeFile(
        join(directory, names[0]),
        (await readFile(join(directory, names[0]), 'utf8')) +
          '\n-- changed historical bytes\n',
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory, baseline: true }),
        /BASELINE_SOURCE_MISMATCH/,
      );
      await noLedger(pool);
      assert.equal(await snapshot(pool), before);
      console.log('PASS M3 pinned baseline source mismatch rejected');
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await writeFile(
        join(directory, '005_pending.sql'),
        'CREATE TABLE r2_not_applied(id integer);',
      );
      await writeFile(
        join(directory, names[0]),
        (await readFile(join(directory, names[0]), 'utf8')) +
          '\n-- checksum drift\n',
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_CHECKSUM_MISMATCH/,
      );
      await absent(pool, 'r2_not_applied');
      await copyFile(join(source, names[0]), join(directory, names[0]));
      await rm(join(directory, names[1]));
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_VERSIONS_NOT_CONTIGUOUS/,
      );
      await absent(pool, 'r2_not_applied');
      await copyFile(join(source, names[1]), join(directory, names[1]));
      await pool.query(
        "INSERT INTO schema_migrations(version,name,checksum,kind) VALUES(6,'006_unknown.sql',repeat('a',64),'applied')",
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_LEDGER_HISTORY_MISMATCH/,
      );
      await absent(pool, 'r2_not_applied');
      console.log('PASS M4 all applied history checked before new SQL');
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await writeFile(
        join(directory, '005_scanner.sql'),
        "CREATE TABLE scanner_partial(id integer); SELECT '\\'; COMMIT; -- '\nSELECT 1/0;",
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED/,
      );
      await absent(pool, 'scanner_partial');
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      console.log('PASS M4 actual PG scanner escape rejected before DDL');
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      for (const newline of ['\r', '\r\n', '\n']) {
        await writeFile(
          join(directory, '005_comment.sql'),
          `CREATE TABLE scanner_cr(id integer); -- note${newline}COMMIT;${newline}SELECT 1/0;`,
        );
        await assert.rejects(
          runMigrations({ connectionString: url, directory }),
          /MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED/,
        );
        await absent(pool, 'scanner_cr');
        assert.equal(
          (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
            .rows[0].n,
          4,
        );
      }
      console.log(
        'PASS M4 CR/CRLF/LF line-comment escape rejected before all DDL',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await writeFile(
        join(directory, '005_commit.sql'),
        'CREATE TABLE r2_commit(id integer PRIMARY KEY,parent integer REFERENCES r2_commit(id) DEFERRABLE INITIALLY DEFERRED); INSERT INTO r2_commit VALUES(1,2);',
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_SQL_FAILED/,
      );
      await absent(pool, 'r2_commit');
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      console.log(
        'PASS M6 real deferred COMMIT failure rolls back SQL and ledger',
      );
    });
    await fixture(async ({ url, pool, directory }) => {
      await runMigrations({ connectionString: url, directory });
      await pool.query(
        "CREATE FUNCTION r2_fail_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.version=5 THEN RAISE EXCEPTION 'R2_FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER r2_fail_ledger BEFORE INSERT ON schema_migrations FOR EACH ROW EXECUTE FUNCTION r2_fail_ledger()",
      );
      await writeFile(
        join(directory, '005_ledger.sql'),
        'CREATE TABLE r2_ledger_partial(id integer);',
      );
      await assert.rejects(
        runMigrations({ connectionString: url, directory }),
        /MIGRATION_SQL_FAILED/,
      );
      await absent(pool, 'r2_ledger_partial');
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      console.log('PASS M6 real ledger INSERT failure rolls back SQL');
    });
    for (const killFirst of [false, true])
      await fixture(async ({ url, pool, directory }) => {
        await runMigrations({ connectionString: url, directory });
        const holder = await pool.connect();
        await holder.query('SELECT pg_advisory_lock(1741,999)');
        await writeFile(
          join(directory, '005_concurrent.sql'),
          'CREATE TABLE r2_once(id integer PRIMARY KEY); INSERT INTO r2_once VALUES(1); SELECT pg_advisory_lock(1741,999); SELECT pg_advisory_unlock(1741,999);',
        );
        const first = child(url, directory);
        let second;
        try {
          await waitFor(
            pool,
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%SELECT pg_advisory_lock(1741,999)%'",
          );
          second = child(url, directory);
          await waitFor(
            pool,
            `SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=${LOCK[0]} AND objid=${LOCK[1]} AND NOT granted`,
          );
          if (killFirst) first.process.kill('SIGKILL');
        } finally {
          await holder.query('SELECT pg_advisory_unlock(1741,999)');
          holder.release();
        }
        const firstResult = await first.done;
        assert.equal(
          killFirst ? firstResult.signal : firstResult.code,
          killFirst ? 'SIGKILL' : 0,
        );
        assert.ok(second);
        assert.equal((await second.done).code, 0);
        assert.equal(
          (await pool.query('SELECT count(*)::int AS n FROM r2_once')).rows[0]
            .n,
          1,
        );
        assert.equal(
          (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
            .rows[0].n,
          5,
        );
        console.log(
          `PASS ${killFirst ? 'M7 killed runner rollback/released lock' : 'M5 two runners full-run advisory serialization'}`,
        );
      });
    await fixture(async ({ url, pool }) => {
      await populatedCurrent(pool);
      const before = await snapshot(pool);
      const holder = await pool.connect();
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE boards IN ACCESS EXCLUSIVE MODE');
      const baseline = child(url, undefined, ['baseline-current-through004']);
      let normal;
      try {
        await waitFor(
          pool,
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'LOCK TABLE public.users,%'",
        );
        normal = child(url);
        await waitFor(
          pool,
          `SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=${LOCK[0]} AND objid=${LOCK[1]} AND NOT granted`,
        );
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
      assert.equal((await baseline.done).code, 0);
      assert.ok(normal);
      assert.equal((await normal.done).code, 0);
      assert.equal(await snapshot(pool), before);
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM schema_migrations'))
          .rows[0].n,
        4,
      );
      console.log(
        'PASS M5 baseline preflight/stamping share the full-run lock with normal startup',
      );
    });
  } finally {
    await admin.end();
    await rm(historicalDirectory, { recursive: true, force: true });
    console.log(`R2 migration cases completed: ${cases}`);
  }
}

main().catch((error) => {
  if (error.name === 'AssertionError')
    console.error(
      'R2_ASSERTION_LOCATION',
      String(error.stack)
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
        .slice(0, 4)
        .join('\n'),
    );
  if (/^[0-9A-Z]{5}$/.test(error.code || ''))
    console.error('R2_MIGRATION_SQL_FAILURE', {
      sqlstate: error.code,
      operation: error.testOperation || 'SQL',
    });
  console.error(
    error.name === 'AssertionError'
      ? 'R2_MIGRATION_ASSERTION_FAILED'
      : /^[A-Z0-9_]+$/.test(error.message || '')
        ? error.message
        : 'R2_MIGRATION_TEST_FAILED',
  );
  process.exitCode = 1;
});
