const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const { BoundedClient, databaseConfig } = require('../pg-client.cjs');
const { LOCK: MIGRATIONS_LOCK } = require('../migrate.cjs');
const { NAMESPACE, RESTORE_LOCKS } = require('../backup-runtime.cjs');
const { Failure, writePrivate } = require('./files.cjs');
const { POSTGRES_MAJOR } = require('./compatibility.cjs');

async function connect(config, name = 'ohmyretro-backup-cli') {
  const client = new BoundedClient(
    databaseConfig(config.database, {
      application_name: name,
      connectionTimeoutMillis: 5000,
      statement_timeout: 120000,
      query_timeout: 125000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5000,
    }),
  );
  try {
    await client.connect();
    await client.query("SET lock_timeout='5s'");
    return client;
  } catch {
    await client.end().catch(() => {});
    throw new Failure(
      'DATABASE_CONNECTION',
      'Could not connect to the configured PostgreSQL database. Check the target configuration, credentials and TLS settings.',
    );
  }
}

async function tryLock(client, key, shared, code, message) {
  const fn = shared ? 'pg_try_advisory_lock_shared' : 'pg_try_advisory_lock';
  const {
    rows: [{ acquired }],
  } = await client.query(`SELECT ${fn}($1,$2) AS acquired`, key);
  if (!acquired) throw new Failure(code, message);
}

async function acquireArchiveGuard(client, restore) {
  await tryLock(
    client,
    [NAMESPACE, RESTORE_LOCKS[0]],
    !restore,
    'RESTORE_LOCK_BUSY',
    restore
      ? 'Stop the target application and AI worker and wait for other backup or restore operations to finish.'
      : 'Wait for the target restore operation to finish.',
  );
  if (restore) {
    // Test the SQL writer lock without retaining it. The writer will acquire
    // it under our first lock, including if this process then loses its lease.
    const key = [NAMESPACE, RESTORE_LOCKS[1]];
    await tryLock(
      client,
      key,
      false,
      'RESTORE_SQL_BUSY',
      'Wait for the previous restore SQL transaction to finish.',
    );
    await client.query('SELECT pg_advisory_unlock($1,$2)', key);
  } else {
    await tryLock(
      client,
      [NAMESPACE, RESTORE_LOCKS[1]],
      true,
      'RESTORE_SQL_BUSY',
      'Wait for the previous restore SQL transaction to finish.',
    );
  }
  await tryLock(
    client,
    MIGRATIONS_LOCK,
    false,
    'MIGRATION_LOCK_BUSY',
    'Wait for migrations or the current backup or restore to finish.',
  );
}

async function pgEnvironment(database, work) {
  const env = {
    PATH: process.env.PATH,
    LANG: 'C',
    LC_ALL: 'C',
    PGHOST: database.host,
    PGPORT: String(database.port),
    PGUSER: database.user,
    PGPASSWORD: database.password,
    PGAPPNAME: 'ohmyretro-backup-tool',
    PGCONNECT_TIMEOUT: '5',
    PGSSLMODE: 'disable',
  };
  if (database.ssl.enabled) {
    env.PGSSLMODE = database.ssl.rejectUnauthorized ? 'verify-full' : 'require';
    if (database.ssl.rejectUnauthorized) {
      env.PGSSLROOTCERT = join(work, 'database-ca.pem');
      await writePrivate(env.PGSSLROOTCERT, database.ssl.ca.join('\n') + '\n');
    }
  }
  return env;
}

function childProcess(command, args, env, signal, stdio) {
  const child = spawn(command, args, { env, signal, stdio });
  const result = new Promise((resolve) => {
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  return { child, result };
}

async function verifyTools(env, signal) {
  for (const command of ['pg_dump', 'pg_restore', 'psql']) {
    const { child, result } = childProcess(
      command,
      ['--version'],
      env,
      signal,
      ['ignore', 'pipe', 'ignore'],
    );
    let version = '';
    child.stdout.on('data', (data) => {
      if (version.length < 1024) version += data.toString('utf8');
    });
    if (
      !(await result) ||
      Number(version.match(/\(PostgreSQL\)\s+(\d+)(?:\.|\s|$)/)?.[1]) !==
        POSTGRES_MAJOR
    )
      throw new Failure(
        'POSTGRES_TOOLS_UNSUPPORTED',
        `Install PostgreSQL ${POSTGRES_MAJOR} ${command} in the application image.`,
      );
  }
}

function databaseArgument(name) {
  return `dbname='${name.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

async function dumpDatabase(config, env, snapshot, target, signal) {
  const { result } = childProcess(
    'pg_dump',
    [
      '--format=custom',
      '--no-password',
      '--lock-wait-timeout=5s',
      '--dbname',
      databaseArgument(config.database.name),
      `--snapshot=${snapshot}`,
      '--file',
      target,
    ],
    env,
    signal,
    'ignore',
  );
  if (!(await result))
    throw new Failure(
      'PG_DUMP_FAILED',
      'PostgreSQL could not create the snapshot dump. Check database permissions, connection, locks and free space.',
      5,
    );
}

async function verifyDump(dump, env, signal) {
  const { result } = childProcess(
    'pg_restore',
    ['--list', dump],
    env,
    signal,
    'ignore',
  );
  if (!(await result))
    throw new Failure(
      'PG_DUMP_INVALID',
      'PostgreSQL could not read the backup dump catalog.',
    );
}

async function restoreList(client, dump, work, env, signal) {
  const { rows } =
    await client.query(`SELECT quote_ident(extname) AS identifier FROM pg_extension
    WHERE NOT pg_has_role(extowner, 'USAGE')`);
  if (!rows.length) return null;
  const { child, result } = childProcess(
    'pg_restore',
    ['--list', dump],
    env,
    signal,
    ['ignore', 'pipe', 'ignore'],
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const entries = [];
  let omitted = 0;
  for await (const line of lines) {
    const tag = line.match(
      /^\d+;\s+\d+\s+\d+\s+COMMENT - EXTENSION (.*)$/,
    )?.[1];
    if (
      tag &&
      rows.some(
        ({ identifier }) =>
          tag === identifier || tag.startsWith(`${identifier} `),
      )
    ) {
      // The target role cannot set comments on extensions owned by the DBA.
      // Those extensions have already passed the exact version/schema checks.
      omitted++;
      continue;
    }
    entries.push(line);
  }
  if (!(await result))
    throw new Failure(
      'PG_DUMP_INVALID',
      'PostgreSQL could not read the backup dump catalog.',
    );
  if (!omitted) return null;
  const file = join(work, 'restore-toc.list');
  await writePrivate(file, entries.join('\n') + '\n');
  return { file, omitted };
}

async function assertCleanDatabase(client, extensions) {
  const {
    rows: [state],
  } = await client.query(
    `WITH RECURSIVE extension_objects(catalog, oid) AS (
    SELECT classid,objid FROM pg_depend WHERE refclassid='pg_extension'::regclass AND deptype='e'
    UNION
    SELECT d.classid,d.objid FROM pg_depend d JOIN extension_objects e
      ON d.refclassid=e.catalog AND d.refobjid=e.oid WHERE d.deptype IN ('a','i')
  ) SELECT
    EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid() AND COALESCE(backend_type,'client backend') IN ('client backend','logical replication worker','walsender')) AS connected,
    pg_is_in_recovery() OR current_setting('transaction_read_only')::boolean AS readonly,
    NOT COALESCE(pg_catalog.has_schema_privilege(to_regnamespace('public'),'CREATE'),false) AS denied,
    EXISTS (SELECT FROM pg_namespace WHERE nspname <> 'public' AND nspname <> 'information_schema'
      AND nspname !~ '^pg_(catalog$|toast($|_)|temp_)') AS namespaces,
    EXISTS (
      SELECT FROM (
        SELECT 'pg_class'::regclass AS catalog, c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_type'::regclass, t.oid FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_proc'::regclass, p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_operator'::regclass, o.oid FROM pg_operator o JOIN pg_namespace n ON n.oid=o.oprnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_opclass'::regclass, o.oid FROM pg_opclass o JOIN pg_namespace n ON n.oid=o.opcnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_opfamily'::regclass, o.oid FROM pg_opfamily o JOIN pg_namespace n ON n.oid=o.opfnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_collation'::regclass, c.oid FROM pg_collation c JOIN pg_namespace n ON n.oid=c.collnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_conversion'::regclass, c.oid FROM pg_conversion c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_ts_config'::regclass, c.oid FROM pg_ts_config c JOIN pg_namespace n ON n.oid=c.cfgnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_ts_dict'::regclass, d.oid FROM pg_ts_dict d JOIN pg_namespace n ON n.oid=d.dictnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_ts_parser'::regclass, p.oid FROM pg_ts_parser p JOIN pg_namespace n ON n.oid=p.prsnamespace WHERE n.nspname='public'
        UNION ALL SELECT 'pg_ts_template'::regclass, t.oid FROM pg_ts_template t JOIN pg_namespace n ON n.oid=t.tmplnamespace WHERE n.nspname='public'
      ) object WHERE NOT EXISTS (SELECT FROM extension_objects e WHERE e.catalog=object.catalog AND e.oid=object.oid)
    ) AS objects,
    EXISTS (SELECT FROM pg_extension WHERE extname <> ALL($1::text[])) AS extensions,
    EXISTS (SELECT FROM pg_largeobject_metadata) OR EXISTS (SELECT FROM pg_event_trigger)
       OR EXISTS (SELECT FROM pg_publication) OR EXISTS (SELECT FROM pg_stat_subscription)
       OR EXISTS (SELECT FROM pg_foreign_server) OR EXISTS (SELECT FROM pg_foreign_data_wrapper) AS globals`,
    [extensions.map(({ name }) => name)],
  );
  if (state.connected)
    throw new Failure(
      'TARGET_DATABASE_ACTIVE',
      'Stop all other sessions against the target database, including the web application and AI worker.',
    );
  if (state.readonly || state.denied)
    throw new Failure(
      'TARGET_DATABASE_NOT_WRITABLE',
      'Use a writable PostgreSQL target and a database role allowed to create application objects.',
    );
  if (state.namespaces || state.objects || state.extensions || state.globals)
    throw new Failure(
      'TARGET_DATABASE_NOT_EMPTY',
      'Restore requires a freshly created database with only compatible preinstalled extensions. Preserve the current database and configure a fresh target.',
    );
}

function avatarReferenceDigest(rows) {
  return createHash('sha256')
    .update(
      rows
        .map(({ id, version }) => `${id}/${version}`)
        .sort()
        .join('\n'),
    )
    .digest('hex');
}

function literal(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function checkLedger(schema, rows) {
  const expected = rows.map(({ version, name, checksum, kind, applied_at }) =>
    [
      Number(version),
      literal(name),
      literal(checksum),
      literal(kind),
      `${literal(new Date(applied_at).toISOString())}::timestamptz`,
    ].join(','),
  );
  return `IF EXISTS ((SELECT version,name,checksum,kind,date_trunc('milliseconds',applied_at) FROM ${schema}.schema_migrations
    EXCEPT SELECT * FROM (VALUES (${expected.join('),(')})) expected)
    UNION ALL (SELECT * FROM (VALUES (${expected.join('),(')})) expected
    EXCEPT SELECT version,name,checksum,kind,date_trunc('milliseconds',applied_at) FROM ${schema}.schema_migrations))
    THEN RAISE EXCEPTION 'restored migration history differs'; END IF;`;
}

function afterImport(manifest) {
  const analytics = manifest.migrations.analytics;
  // Use the same terminal states, fences and reservation rules as the live
  // workers. Job results, already-consumed quota and every source row survive.
  return `
SET LOCAL standard_conforming_strings=on;
DO $ohmyretro_restore$
BEGIN
  ${checkLedger('public', manifest.migrations.base)}
  ${analytics ? checkLedger('retro_analytics', analytics) : "IF to_regnamespace('retro_analytics') IS NOT NULL THEN RAISE EXCEPTION 'unexpected analytics schema'; END IF;"}
  IF EXISTS (SELECT FROM public.users WHERE NOT avatar_initialized) OR
      (SELECT encode(sha256(convert_to(coalesce(string_agg(id::text || '/' || avatar_version, E'\\n' ORDER BY id), ''), 'UTF8')), 'hex')
       FROM public.users WHERE avatar_version IS NOT NULL) <> ${literal(manifest.avatarReferenceDigest)}
    THEN RAISE EXCEPTION 'restored avatar references differ'; END IF;
  IF (SELECT count(*) FROM public.ai_summary_jobs WHERE terminal_at IS NULL) <> ${manifest.pendingJobs.summary}
    THEN RAISE EXCEPTION 'restored pending summary job counts differ'; END IF;
  ${
    analytics
      ? `IF (SELECT count(*) FROM retro_analytics.jobs WHERE terminal_at IS NULL) <> ${manifest.pendingJobs.analytics}
    THEN RAISE EXCEPTION 'restored pending analytics job counts differ'; END IF;`
      : ''
  }
END;
$ohmyretro_restore$;
UPDATE public.ai_summary_daily_quota q SET state='released' FROM public.ai_summary_jobs j
  WHERE q.operation='summary' AND q.job_id=j.id AND q.state='reserved' AND j.terminal_at IS NULL AND j.first_attempt_intent_at IS NULL;
UPDATE public.ai_summary_jobs SET state='stopped',terminal_at=clock_timestamp(),outcome_code='AI_RESTORE_STOPPED',fence=fence+1,
  input_snapshot=NULL,input_digest=NULL,credential_envelope=NULL,lease_owner=NULL,lease_until=NULL WHERE terminal_at IS NULL;
${
  analytics
    ? `
UPDATE retro_analytics.embedding_quota q SET state='released' FROM retro_analytics.jobs j
  WHERE q.proof_job_id=j.id AND q.state='reserved' AND j.terminal_at IS NULL AND j.embedding_sends=0;
UPDATE public.ai_summary_daily_quota q SET state='released' FROM retro_analytics.jobs j
  WHERE q.operation='analytics' AND q.proof_job_id=j.id AND q.state='reserved' AND j.terminal_at IS NULL AND j.generative_sends=0;
UPDATE public.ai_profile_usage q SET state='released' FROM retro_analytics.jobs j
  WHERE q.launch_id=j.id AND q.state='reserved' AND j.terminal_at IS NULL AND
    ((q.operation='analytics_embedding' AND j.embedding_sends=0) OR (q.operation='analytics_generative' AND j.generative_sends=0));
UPDATE retro_analytics.jobs SET state='cancelled',terminal_at=clock_timestamp(),outcome_code='ANALYTICS_RESTORE_STOPPED',
  fence=fence+1,lease_owner=NULL,lease_until=NULL WHERE terminal_at IS NULL;`
    : ''
}
`;
}

async function append(stream, sql) {
  if (!stream.write(sql)) await once(stream, 'drain');
}

async function* boundedRestoreSQL(source) {
  const original = Buffer.from('\nSET lock_timeout = 0;\n');
  const replacement = Buffer.from("\nSET lock_timeout = '5s';\n");
  let preamble = Buffer.alloc(0);
  for await (const chunk of source) {
    if (preamble === null) {
      yield chunk;
      continue;
    }
    preamble = Buffer.concat([preamble, chunk]);
    const offset = preamble.indexOf(original);
    if (offset >= 0 && offset < 8192) {
      yield preamble.subarray(0, offset);
      yield replacement;
      yield preamble.subarray(offset + original.length);
      preamble = null;
    } else if (preamble.length >= 8192) {
      throw new Error('restore SQL preamble is unsupported');
    }
  }
  if (preamble !== null) throw new Error('restore SQL preamble is incomplete');
}

async function restoreDatabase(
  config,
  env,
  dump,
  manifest,
  signal,
  leasePid,
  list,
) {
  const sql = afterImport(manifest);
  if (!Number.isSafeInteger(leasePid) || leasePid < 1)
    throw new Error('invalid restore lease PID');
  const writer = childProcess(
    'psql',
    [
      '--no-psqlrc',
      '--no-password',
      '--quiet',
      '--set=ON_ERROR_STOP=1',
      '--set=VERBOSITY=verbose',
      '--dbname',
      databaseArgument(config.database.name),
      '--file=-',
    ],
    env,
    signal,
    ['pipe', 'pipe', 'pipe'],
  );
  writer.child.stdin.on('error', () => {});
  const output = createInterface({ input: writer.child.stdout });
  const errors = createInterface({ input: writer.child.stderr });
  let sqlState;
  errors.on('line', (line) => {
    // Report only a PostgreSQL error identifier, never raw native diagnostics.
    sqlState ??= line.match(/: (?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5}):/)?.[1];
  });
  let reader;
  let commitSent = false;
  let phase = 'writer-guard';
  try {
    const locked = new Promise((resolve) => {
      output.on('line', (line) => {
        if (line === 'OHMYRETRO_RESTORE_LOCKED') resolve(true);
      });
      void writer.result.then(() => resolve(false));
    });
    await append(
      writer.child.stdin,
      `BEGIN;\nSET LOCAL lock_timeout='5s';
SELECT pg_catalog.pg_advisory_xact_lock(${NAMESPACE},${RESTORE_LOCKS[1]});
DO $ohmyretro_lock$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock' AND granted
    AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
    AND pid=${leasePid} AND classid=${NAMESPACE} AND objid=${RESTORE_LOCKS[0]} AND objsubid=2)
  THEN RAISE EXCEPTION 'restore coordinator lease is absent'; END IF;
END $ohmyretro_lock$;
\\echo OHMYRETRO_RESTORE_LOCKED
`,
    );
    if (!(await locked))
      throw new Error('could not acquire restore writer lock');
    phase = 'dump-stream';
    // Start producing SQL only once the writer can read it. Node drains
    // untouched child stdio when the process exits, which can discard the
    // beginning of a small dump while the writer handshake is still running.
    reader = childProcess(
      'pg_restore',
      [
        '--file=-',
        '--no-owner',
        '--no-acl',
        '--no-tablespaces',
        '--no-security-labels',
        ...(list ? ['--use-list', list] : []),
        dump,
      ],
      env,
      signal,
      ['ignore', 'pipe', 'ignore'],
    );
    await pipeline(boundedRestoreSQL(reader.child.stdout), writer.child.stdin, {
      end: false,
      signal,
    });
    if (!(await reader.result)) throw new Error('incomplete dump');
    phase = 'import-validation';
    await append(writer.child.stdin, `\n${sql}\n`);
    signal.throwIfAborted();
    commitSent = true;
    writer.child.stdin.end('\nCOMMIT;\n');
    if (!(await writer.result)) throw new Error('postgres restore failed');
  } catch {
    reader?.child.kill();
    writer.child.stdin.destroy();
    await Promise.all([reader?.result, writer.result]);
    const failure = new Failure(
      'PG_RESTORE_FAILED',
      'PostgreSQL could not complete the transactional restore. Check the database permissions, extensions, disk space and target state.',
      5,
    );
    failure.commitSent = commitSent;
    failure.details = { phase, ...(sqlState ? { sqlState } : {}) };
    throw failure;
  } finally {
    output.close();
    errors.close();
  }
}

module.exports = {
  connect,
  acquireArchiveGuard,
  pgEnvironment,
  verifyTools,
  dumpDatabase,
  verifyDump,
  restoreList,
  assertCleanDatabase,
  avatarReferenceDigest,
  restoreDatabase,
};
