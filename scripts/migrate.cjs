const { readdir, readFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const { createHash } = require('node:crypto');
const { BoundedClient, databaseConfig } = require('./pg-client.cjs');
const {
  loadConfig,
  parseConfigArgs,
  safeConfigError,
} = require('./app-config.cjs');
const { verifyBaseline } = require('./migration-baseline.cjs');

const LOCK = [1464689231, 210001];
const ERROR_CODES = new Set([
  'DATABASE_URL_REQUIRED',
  'DATABASE_URL_INVALID',
  'DATABASE_URL_TIMEOUT_OPTIONS_UNSUPPORTED',
  'MIGRATION_SQL_UNTERMINATED',
  'MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED',
  'MIGRATION_FILENAME_INVALID',
  'MIGRATION_VERSION_INVALID',
  'MIGRATION_VERSIONS_NOT_CONTIGUOUS',
  'MIGRATION_ARGUMENT_INVALID',
  'MIGRATION_LEDGER_UNKNOWN_VERSION',
  'MIGRATION_LEDGER_HISTORY_MISMATCH',
  'MIGRATION_CHECKSUM_MISMATCH',
  'MIGRATION_LEDGER_INVALID',
  'MIGRATION_LEDGER_EMPTY_NONEMPTY_SCHEMA',
  'MIGRATION_SQL_FAILED',
  'MIGRATION_COMMIT_OUTCOME_UNKNOWN',
  'BASELINE_MANIFEST_INVALID',
  'BASELINE_SOURCE_MISMATCH',
  'BASELINE_SERVER_VERSION_UNSUPPORTED',
  'BASELINE_SCHEMA_MISMATCH',
  'BASELINE_DATA_INVALID',
  'BASELINE_ALREADY_TRACKED',
  'BASELINE_REQUIRED',
]);
const CREATE_LEDGER = `CREATE TABLE public.schema_migrations (
  version integer PRIMARY KEY CHECK(version>0),
  name text UNIQUE NOT NULL,
  checksum text NOT NULL CHECK(checksum ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK(kind IN ('applied','baseline')),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
)`;

// Only a small migration-file policy, not a SQL parser: ignore quoted strings,
// identifiers, nested comments and dollar bodies; inspect statement-start words.
function validateSql(sql) {
  let i = 0,
    start = true;
  while (i < sql.length) {
    if (/\s/.test(sql[i])) {
      i++;
      continue;
    }
    if (sql.startsWith('--', i)) {
      const end = sql.slice(i + 2).search(/[\r\n]/);
      i = end < 0 ? sql.length : i + end + 3;
      continue;
    }
    if (sql.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth) {
        if (sql.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth) throw new Error('MIGRATION_SQL_UNTERMINATED');
      continue;
    }
    if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i++];
      let closed = false;
      const escaped =
        quote === "'" &&
        i >= 2 &&
        /[eE]/.test(sql[i - 2]) &&
        (i < 3 || !/[A-Za-z_0-9$\u0080-\uFFFF]/.test(sql[i - 3]));
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        if (sql[i] === '\\' && escaped) {
          i += 2;
        } else i++;
      }
      if (!closed) throw new Error('MIGRATION_SQL_UNTERMINATED');
      start = false;
      continue;
    }
    const dollar = sql
      .slice(i)
      .match(/^\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z_0-9\u0080-\uFFFF]*)?\$/);
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      if (end < 0) throw new Error('MIGRATION_SQL_UNTERMINATED');
      i = end + dollar[0].length;
      start = false;
      continue;
    }
    if (sql[i] === ';') {
      start = true;
      i++;
      continue;
    }
    const word = sql
      .slice(i)
      .match(/^[A-Za-z_\u0080-\uFFFF][A-Za-z_0-9$\u0080-\uFFFF]*/);
    if (word) {
      if (
        start &&
        /^(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|PREPARE|SAVEPOINT|RELEASE|SET|RESET|DISCARD)$/.test(
          word[0].toUpperCase(),
        )
      )
        throw new Error('MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED');
      start = false;
      i += word[0].length;
      continue;
    }
    start = false;
    i++;
  }
}

async function loadManifest(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.name.endsWith('.sql')) continue;
    const match = entry.name.match(/^(\d{3,})_[a-z0-9_]+\.sql$/);
    if (!entry.isFile() || !match)
      throw new Error('MIGRATION_FILENAME_INVALID');
    const version = Number(match[1]);
    if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647)
      throw new Error('MIGRATION_VERSION_INVALID');
    const bytes = await readFile(join(directory, entry.name));
    const sql = bytes.toString('utf8');
    validateSql(sql);
    files.push({
      version,
      name: entry.name,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      sql,
    });
  }
  files.sort((a, b) => a.version - b.version);
  if (!files.length || files.some((f, i) => f.version !== i + 1))
    throw new Error('MIGRATION_VERSIONS_NOT_CONTIGUOUS');
  return files;
}

async function hasUntrackedObjects(client) {
  const { rows } = await client.query(`SELECT EXISTS(
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') AND c.relname<>'schema_migrations'
    AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
    UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='public' AND t.typtype IN ('e','d')
    UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
    ) AS present`);
  return rows[0].present;
}

function verifyLedger(rows, files) {
  if (rows.length > files.length)
    throw new Error('MIGRATION_LEDGER_UNKNOWN_VERSION');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      file = files[i];
    if (row.version !== file.version || row.name !== file.name)
      throw new Error('MIGRATION_LEDGER_HISTORY_MISMATCH');
    if (row.checksum !== file.checksum)
      throw new Error('MIGRATION_CHECKSUM_MISMATCH');
    if (!['applied', 'baseline'].includes(row.kind) || !row.applied_at)
      throw new Error('MIGRATION_LEDGER_INVALID');
  }
  if (
    rows.some((row) => row.kind === 'baseline') &&
    (rows.length < 4 ||
      rows.slice(0, 4).some((row) => row.kind !== 'baseline') ||
      rows.slice(4).some((row) => row.kind !== 'applied'))
  )
    throw new Error('MIGRATION_LEDGER_INVALID');
}

async function transaction(client, operation) {
  let committing = false;
  try {
    await client.query('BEGIN');
    const value = await operation();
    committing = true;
    await client.query('COMMIT');
    return value;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {}
    // Loss of the COMMIT response cannot prove rollback. SQL and its ledger
    // row are atomic; a later explicit run resolves the outcome from history.
    if (committing && !/^(23|40)[A-Z0-9]{3}$/.test(error.code || ''))
      throw new Error('MIGRATION_COMMIT_OUTCOME_UNKNOWN');
    throw error;
  }
}

async function runMigrations({
  config,
  directory = resolve(__dirname, '../migrations'),
  baseline = false,
  preflight = false,
  log = () => {},
} = {}) {
  if (baseline && preflight) throw new Error('MIGRATION_ARGUMENT_INVALID');
  if (!config) throw new Error('CONFIG_INVALID config');
  const options = databaseConfig(config.database, {
    connectionTimeoutMillis: 5000,
    lock_timeout: 10000,
    statement_timeout: 60000,
    query_timeout: 65000,
    idle_in_transaction_session_timeout: 15000,
    application_name: 'ohmyretro-migrate',
  });
  const client = new BoundedClient(options);
  let locked = false;
  try {
    await client.connect();
    await client.query("SET lock_timeout='30s'");
    await client.query('SELECT pg_advisory_lock($1,$2)', LOCK);
    locked = true;
    await client.query("SET lock_timeout='10s'");
    const files = await loadManifest(directory);
    const exists = (
      await client.query(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
      )
    ).rows[0].present;
    if (preflight) {
      if (exists) throw new Error('BASELINE_ALREADY_TRACKED');
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await verifyBaseline(client, files, true);
      } finally {
        await client.query('ROLLBACK');
      }
      log('BASELINE_PREFLIGHT_OK through=004');
      return;
    }
    if (baseline) {
      if (exists) throw new Error('BASELINE_ALREADY_TRACKED');
      await transaction(client, async () => {
        await verifyBaseline(client, files);
        await client.query(CREATE_LEDGER);
        for (const file of files.slice(0, 4))
          await client.query(
            "INSERT INTO public.schema_migrations(version,name,checksum,kind) VALUES($1,$2,$3,'baseline')",
            [file.version, file.name, file.checksum],
          );
      });
      log('BASELINE_APPLIED through=004');
      return;
    }
    if (!exists) {
      if (await hasUntrackedObjects(client))
        throw new Error('BASELINE_REQUIRED');
      await transaction(client, () => client.query(CREATE_LEDGER));
    }
    const rows = (
      await client.query(
        'SELECT version,name,checksum,kind,applied_at FROM public.schema_migrations ORDER BY version',
      )
    ).rows;
    verifyLedger(rows, files);
    if (!rows.length && (await hasUntrackedObjects(client)))
      throw new Error('MIGRATION_LEDGER_EMPTY_NONEMPTY_SCHEMA');
    for (const file of files.slice(rows.length)) {
      try {
        await transaction(client, async () => {
          await client.query('SET LOCAL standard_conforming_strings=on');
          await client.query(file.sql);
          await client.query(
            "INSERT INTO public.schema_migrations(version,name,checksum,kind) VALUES($1,$2,$3,'applied')",
            [file.version, file.name, file.checksum],
          );
        });
      } catch (error) {
        const failure = new Error(
          error.message === 'MIGRATION_COMMIT_OUTCOME_UNKNOWN'
            ? error.message
            : 'MIGRATION_SQL_FAILED',
        );
        failure.migration = file.name;
        failure.sqlCode = error.code;
        throw failure;
      }
      log(`MIGRATION_APPLIED ${file.name}`);
    }
    log('MIGRATIONS_CURRENT');
  } finally {
    if (locked)
      try {
        await client.query('SELECT pg_advisory_unlock($1,$2)', LOCK);
      } catch {}
    await client.end();
  }
}

async function main() {
  const { configPath, rest: args } = parseConfigArgs(
    process.argv.slice(2),
    true,
  );
  if (
    args.length > 1 ||
    (args.length === 1 &&
      !['baseline-current-through004', 'preflight-current-through004'].includes(
        args[0],
      ))
  )
    throw new Error('MIGRATION_ARGUMENT_INVALID');
  await runMigrations({
    config: loadConfig(configPath),
    baseline: args[0] === 'baseline-current-through004',
    preflight: args[0] === 'preflight-current-through004',
    log: console.log,
  });
}

if (require.main === module)
  main().catch((error) => {
    const code =
      safeConfigError(error) ||
      (ERROR_CODES.has(error.message) ? error.message : 'MIGRATION_FAILED');
    const name = /^\d{3,}_[a-z0-9_]+\.sql$/.test(error.migration || '')
      ? ` ${error.migration}`
      : '';
    const sqlCode = /^[A-Z0-9]{5}$/.test(error.sqlCode || error.code || '')
      ? ` SQLSTATE=${error.sqlCode || error.code}`
      : '';
    console.error(`${code}${name}${sqlCode}`);
    process.exitCode = 1;
  });

module.exports = {
  runMigrations,
  loadManifest,
  validateSql,
  verifyLedger,
  LOCK,
};
