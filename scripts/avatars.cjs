const { Pool } = require('pg');
const { createHash } = require('node:crypto');
const { lstat, realpath, readdir, access } = require('node:fs/promises');
const { constants } = require('node:fs');
const { resolve } = require('node:path');
const {
  loadConfig,
  parseConfigArgs,
  safeConfigError,
} = require('./app-config.cjs');
const { databaseConfig } = require('./pg-client.cjs');
const { acquireRuntimeLease } = require('./backup-runtime.cjs');

const hash = (value) => createHash('sha256').update(value).digest('hex');
const modes = new Set(['inspect', 'import', 'verify', 'cleanup']);
const safeErrors = new Set([
  'AVATAR_ARGUMENT_INVALID',
  'AVATAR_TARGET_MISMATCH',
  'AVATAR_DIRECTORY_MISMATCH',
  'AVATAR_DIRECTORY_INVALID',
  'AVATAR_OFFLINE_REQUIRED',
  'AVATAR_SCHEMA_REQUIRED',
  'AVATAR_MAINTENANCE_LIMIT',
  'AVATAR_VERIFICATION_FAILED',
  'RUNTIME_RESTORE_IN_PROGRESS',
  'DATABASE_URL_REQUIRED',
  'DATABASE_URL_INVALID',
  'DATABASE_URL_TIMEOUT_OPTIONS_UNSUPPORTED',
]);

function args(values) {
  const { configPath, rest } = parseConfigArgs(values, true);
  values = rest;
  const mode = values.shift() || 'inspect';
  if (!modes.has(mode)) throw new Error('AVATAR_ARGUMENT_INVALID');
  const options = {
    mode,
    configPath,
    directory: resolve('static/avatars'),
    batch: 100,
  };
  const keys = new Map([
    ['--expect-target', 'target'],
    ['--expect-directory', 'expectedDirectory'],
    ['--directory', 'directory'],
    ['--batch', 'batch'],
  ]);
  const seen = new Set();
  while (values.length) {
    const key = values.shift();
    if (seen.has(key)) throw new Error('AVATAR_ARGUMENT_INVALID');
    seen.add(key);
    if (key === '--offline') options.offline = true;
    else {
      const field = keys.get(key);
      if (!field || !values.length || values[0].startsWith('--'))
        throw new Error('AVATAR_ARGUMENT_INVALID');
      options[field] = values.shift();
    }
  }
  if (!/^\d+$/.test(String(options.batch)))
    throw new Error('AVATAR_ARGUMENT_INVALID');
  options.batch = Number(options.batch);
  if (options.batch < 1 || options.batch > 1000)
    throw new Error('AVATAR_ARGUMENT_INVALID');
  if (mode !== 'inspect') {
    if (
      !/^[0-9a-f]{64}$/.test(options.target || '') ||
      !/^[0-9a-f]{64}$/.test(options.expectedDirectory || '')
    )
      throw new Error('AVATAR_ARGUMENT_INVALID');
    if (['import', 'cleanup'].includes(mode) && !options.offline)
      throw new Error('AVATAR_OFFLINE_REQUIRED');
  }
  return options;
}

async function run(options) {
  const snapshot = options.config || loadConfig(options.configPath);
  const directory = resolve(options.directory);
  const stat = await lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error('AVATAR_DIRECTORY_INVALID');
  await access(directory, constants.R_OK);
  const directoryFingerprint = hash(
    JSON.stringify({
      directory: await realpath(directory),
      device: stat.dev.toString(),
      inode: stat.ino.toString(),
    }),
  );
  const config = databaseConfig(snapshot.database, {
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    lock_timeout: 5000,
    query_timeout: 15000,
    idle_in_transaction_session_timeout: 15000,
    application_name: 'ohmyretro-avatars',
  });
  if (['inspect', 'verify'].includes(options.mode))
    config.options += ' -c default_transaction_read_only=on';
  const pool = new Pool({ ...config, max: 1 });
  pool.on('error', () => {});
  let release;
  try {
    if (['import', 'cleanup'].includes(options.mode))
      release = await acquireRuntimeLease(snapshot);
    const identity = (
      await pool.query(`SELECT current_database() AS database,
        inet_server_addr()::text AS address, inet_server_port() AS port,
        (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`)
    ).rows[0];
    const targetFingerprint = hash(JSON.stringify(identity));
    if (options.target && options.target !== targetFingerprint)
      throw new Error('AVATAR_TARGET_MISMATCH');
    if (
      options.expectedDirectory &&
      options.expectedDirectory !== directoryFingerprint
    )
      throw new Error('AVATAR_DIRECTORY_MISMATCH');
    const schemaReady = (
      await pool.query(`SELECT count(*)::int=2 AS ready FROM information_schema.columns
        WHERE table_schema='public' AND table_name='users'
        AND column_name IN ('avatar_version','avatar_initialized')`)
    ).rows[0].ready;
    const result = {
      ok: true,
      mode: options.mode,
      targetFingerprint,
      directoryFingerprint,
      schemaReady,
      legacyFiles: (await readdir(directory)).filter((name) =>
        /^[0-9a-f-]{36}\.png$/i.test(name),
      ).length,
    };
    if (options.mode === 'inspect') {
      if (schemaReady)
        result.counts = (
          await pool.query(`SELECT count(*)::int AS users,
            count(*) FILTER(WHERE NOT avatar_initialized)::int AS pending,
            count(*) FILTER(WHERE avatar_version IS NOT NULL)::int AS with_avatar
            FROM users`)
        ).rows[0];
      return result;
    }
    if (!schemaReady) throw new Error('AVATAR_SCHEMA_REQUIRED');
    if (options.offline) await access(directory, constants.W_OK);
    const {
      AvatarMetadataService,
    } = require('../dist/auth/avatar-metadata.service');
    const { AvatarStore } = require('../dist/auth/avatar.util');
    const service = new AvatarMetadataService(
      pool,
      undefined,
      new AvatarStore(directory),
    );
    const deadline = Date.now() + 15 * 60 * 1000;
    let batches = 0;
    const checkDeadline = () => {
      if (Date.now() > deadline) throw new Error('AVATAR_MAINTENANCE_LIMIT');
    };
    const bound = () => {
      if (++batches > 1000 || Date.now() > deadline)
        throw new Error('AVATAR_MAINTENANCE_LIMIT');
    };
    if (options.mode === 'import') {
      result.processed = 0;
      while (true) {
        bound();
        const processed = await service.importLegacy(options.batch);
        result.processed += processed;
        if (!processed) break;
      }
      await service.assertInitialized();
    } else {
      result.checked = 0;
      result.failed = 0;
      let after = null;
      while (true) {
        bound();
        const { rows } = await pool.query(
          'SELECT id FROM users WHERE ($1::uuid IS NULL OR id>$1::uuid) ORDER BY id LIMIT $2',
          [after, options.batch],
        );
        if (!rows.length) break;
        for (const { id } of rows) {
          checkDeadline();
          try {
            if (options.mode === 'verify') await service.verify(id);
            else await service.cleanup(id);
          } catch {
            result.failed++;
          }
          result.checked++;
        }
        after = rows.at(-1).id;
      }
      if (result.failed) result.ok = false;
    }
    return result;
  } finally {
    try {
      await pool.end();
    } finally {
      await release?.();
    }
  }
}

if (require.main === module) {
  Promise.resolve()
    .then(() => args(process.argv.slice(2)))
    .then(run)
    .then((result) => {
      process.stdout.write(JSON.stringify(result) + '\n');
      if (!result.ok) process.exitCode = 1;
    })
    .catch((error) => {
      const code =
        safeConfigError(error) ||
        (safeErrors.has(error?.message)
          ? error.message
          : 'AVATAR_MAINTENANCE_FAILED');
      // Never print a connection string, an individual user ID or a driver error.
      process.stderr.write(JSON.stringify({ ok: false, code }) + '\n');
      process.exitCode = 1;
    });
}

module.exports = { args, run };
