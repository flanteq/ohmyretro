const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { resolve, join, relative, basename } = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const {
  loadConfig,
  parseConfigArgs,
  safeConfigError,
  DEFAULT_CONFIG_PATH,
} = require('../app-config.cjs');
const {
  AVATAR,
  NAME,
  Failure,
  backupMount,
  enoughSpace,
  digestFile,
  writePrivate,
  avatarInventory,
  copyAvatars,
  assertAvatarReady,
  assertEmptyAvatars,
  installAvatars,
  removeInstalledAvatars,
} = require('./files.cjs');
const {
  AUTHENTICATION,
  DUMP,
  FORMAT_VERSION,
  MANIFEST,
  MAX_JSON,
  publishArchive,
  readArchive,
} = require('./archive.cjs');
const {
  captureCompatibility,
  verifyCompatibility,
} = require('./compatibility.cjs');
const {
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
} = require('./postgres.cjs');

const APP = resolve(__dirname, '../..');
const VERSION = require('../../package.json').version;
const PENDING = 'STOP_PENDING_AI';
const WARNINGS = new Set([
  PENDING,
  'LDAP_IDENTITY',
  'OAUTH_GOOGLE_UNAVAILABLE',
  'OAUTH_GITHUB_UNAVAILABLE',
  'OAUTH_GOOGLE_CLIENT_CHANGED',
  'OAUTH_GITHUB_CLIENT_CHANGED',
]);

const help = `OhMyRetro administrative backup and restore

Usage:
  backup [name.tar.gz] [--config PATH] [--non-interactive]
  inspect name.tar.gz [--config PATH] [--non-interactive]
  restore name.tar.gz [--config PATH] [--non-interactive] [--accept CODE ...]

Restore starts from the image entrypoint with the target app and AI worker
stopped. Commands use /backup and the application's configured database.
Restore accepts individual warnings by their reported codes. With a terminal,
restore asks about any remaining warning requiring confirmation.
All commands accept --log-format text|json. The default is text at a terminal
and JSON Lines when redirected or run with --non-interactive.

Exit status: 0 success, 2 usage, 3 preflight, 4 confirmation, 5 operation,
130 interrupted, 143 terminated.
`;

function usage() {
  throw new Failure(
    'ARGUMENT_INVALID',
    'See --help for the supported commands and options.',
    2,
  );
}

function argumentsFor(argv) {
  const [command, ...args] = argv;
  if (
    ['--help', '-h', 'help'].includes(command) ||
    (args.length === 1 && ['--help', '-h'].includes(args[0]))
  )
    return null;
  if (!['backup', 'inspect', 'restore'].includes(command)) usage();
  const result = { command, accepted: new Set(), nonInteractive: false };
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (value === '--config' && !result.configPath) {
      result.configPath = args[++index];
      if (!result.configPath || result.configPath.startsWith('-')) usage();
    } else if (value === '--non-interactive' && !result.nonInteractive) {
      result.nonInteractive = true;
    } else if (
      !result.logFormat &&
      (value === '--log-format' || value.startsWith('--log-format='))
    ) {
      const format =
        value === '--log-format'
          ? args[++index]
          : value.slice('--log-format='.length);
      if (format !== 'text' && format !== 'json') usage();
      result.logFormat = format;
    } else if (
      command === 'restore' &&
      (value === '--accept' || value.startsWith('--accept='))
    ) {
      const code =
        value === '--accept' ? args[++index] : value.slice('--accept='.length);
      if (!WARNINGS.has(code) || result.accepted.has(code)) usage();
      result.accepted.add(code);
    } else if (!result.name && NAME.test(value)) {
      result.name = value;
    } else usage();
  }
  if (command !== 'backup' && !result.name) usage();
  return result;
}

async function activeConfigPath() {
  const command = await fs.readFile('/proc/1/cmdline', 'utf8').catch(() => '');
  const args = command.split('\0').filter(Boolean);
  if (
    basename(args[0] || '') !== 'node' ||
    !['dist/main.js', '/app/dist/main.js'].includes(args[1])
  )
    return DEFAULT_CONFIG_PATH;
  const { configPath } = parseConfigArgs(args.slice(2));
  if (resolve(configPath) !== configPath) {
    const cwd = await fs.readlink('/proc/1/cwd');
    return resolve(cwd, configPath);
  }
  return configPath;
}

function automaticName() {
  const date = new Date()
    .toISOString()
    .slice(0, 19)
    .replace('T', '-')
    .replaceAll(':', '')
    .replace(/^(\d{4})-(\d\d)-(\d\d)-/, '$1$2$3-');
  return `ohmyretro-${VERSION}-${date}-${randomBytes(4).toString('hex')}.tar.gz`;
}

async function buildFingerprint() {
  const hash = createHash('sha256');
  async function add(file) {
    const stat = await fs.lstat(file);
    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(file)).sort())
        await add(join(file, name));
    } else if (stat.isFile()) {
      const { sha256 } = await digestFile(file);
      hash.update(`${relative(APP, file)}\0${sha256}\n`);
    } else
      throw new Failure(
        'BUILD_CONTENT_INVALID',
        'Use the built OhMyRetro application image to run this command.',
      );
  }
  const files = ['package.json', 'dist', 'client-dist', 'migrations'];
  for (const name of (await fs.readdir(join(APP, 'scripts')))
    .filter((file) => file.endsWith('.cjs'))
    .sort())
    files.push(`scripts/${name}`);
  for (const file of files) await add(join(APP, file));
  return hash.digest('hex');
}

async function buildRevision() {
  const value = (
    await fs.readFile(join(APP, 'build-revision'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    })
  ).trim();
  if (value && !/^[a-zA-Z0-9._-]{1,128}$/.test(value))
    throw new Failure(
      'BUILD_REVISION_INVALID',
      'The application image has an invalid build revision identifier.',
    );
  return value || null;
}

function displayLogValue(value) {
  if (value === null) return '—';
  if (typeof value === 'string' && !/[\p{C}\u2028\u2029]/u.test(value))
    return value || '""';
  return JSON.stringify(value)?.replace(
    /[\p{C}\u2028\u2029]/gu,
    (character) => `\\u{${character.codePointAt(0).toString(16)}}`,
  );
}

function readableLog(entry) {
  const timestamp = entry.timestamp.replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
  const operation =
    entry.code === 'OPERATION_STARTED'
      ? ` ${entry.command} ${entry.backup}`
      : '';
  const lines = [
    `${timestamp}  [${entry.level}]${operation}  ${entry.message} (${entry.code})`,
  ];
  for (const [label, value] of Object.entries(entry.details ?? {})) {
    if (value === undefined) continue;
    if (label === 'changes') {
      for (const { field, source, target } of value)
        lines.push(
          `  ${field}: ${displayLogValue(source)} → ${displayLogValue(target)}`,
        );
    } else {
      lines.push(`  ${label}: ${displayLogValue(value)}`);
    }
  }
  return lines.join('\n') + '\n';
}

function logger(command, name, format) {
  let handle;
  const operationId = randomBytes(8).toString('hex');
  return {
    async open(root) {
      try {
        handle = await fs.open(
          join(root, 'operations.jsonl'),
          constants.O_WRONLY |
            constants.O_APPEND |
            constants.O_CREAT |
            constants.O_NOFOLLOW |
            constants.O_NONBLOCK,
          0o600,
        );
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077)
          throw new Error();
      } catch {
        await handle?.close().catch(() => {});
        handle = undefined;
        throw new Failure(
          'BACKUP_LOG_ACCESS',
          'Provide a private, writable /backup/operations.jsonl file or allow the CLI to create it.',
        );
      }
    },
    async write(level, code, message, details) {
      const entry = {
        timestamp: new Date().toISOString(),
        operationId,
        command,
        applicationVersion: VERSION,
        backup: name,
        level,
        code,
        message,
        ...(details ? { details } : {}),
      };
      const line = JSON.stringify(entry) + '\n';
      process.stderr.write(format === 'text' ? readableLog(entry) : line);
      if (handle) await handle.writeFile(line);
    },
    async close() {
      if (!handle) return;
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
  };
}

async function metadataFile(work, path, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  if (bytes.length > MAX_JSON)
    throw new Failure(
      'BACKUP_METADATA_TOO_LARGE',
      'Backup metadata exceeds the supported size.',
    );
  await writePrivate(join(work, path), bytes);
  return {
    path,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function backup(context) {
  const { client, config, env, root, work, name, log, signal, identity } =
    context;
  await acquireArchiveGuard(client, false);
  // Reserve space before restricting avatar writes. Recheck using the stable
  // inventory under the users table lock before copying it.
  const {
    rows: [{ bytes }],
  } = await client.query(
    'SELECT pg_database_size(current_database())::text AS bytes',
  );
  await enoughSpace(root, BigInt(bytes) * 2n);
  const snapshot = await connect(config, 'ohmyretro-backup-snapshot');
  const watchSnapshot = () =>
    context.abort.abort(
      new Failure(
        'DATABASE_SNAPSHOT_LOST',
        'The exported PostgreSQL snapshot was lost.',
        5,
      ),
    );
  snapshot.once('error', watchSnapshot);
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL idle_in_transaction_session_timeout='60s'");
    let avatars;
    let snapshotId;
    let createdAt;
    try {
      await client.query('LOCK TABLE public.users IN EXCLUSIVE MODE');
      const lockStarted = Date.now();
      await snapshot.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {
        rows: [exported],
      } = await snapshot.query(
        'SELECT pg_export_snapshot() AS id, clock_timestamp() AS time',
      );
      snapshotId = exported.id;
      createdAt = exported.time.toISOString();
      const inventory = await avatarInventory();
      await enoughSpace(
        root,
        BigInt(bytes) * 2n +
          BigInt(inventory.bytes) * 2n +
          BigInt(inventory.names.length) * 2048n,
      );
      avatars = await copyAvatars(work, inventory.names, signal);
      await client.query('COMMIT');
      await log.write(
        'OK',
        'AVATARS_CAPTURED',
        'Captured the avatars belonging to the PostgreSQL snapshot.',
        { files: avatars.length, lockMilliseconds: Date.now() - lockStarted },
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '55P03')
        throw new Failure(
          'AVATAR_LOCK_BUSY',
          'Avatar data is busy. Retry when the current changes have completed.',
        );
      throw error;
    }
    const references = await assertAvatarReady(snapshot, work);
    const { authentication, ...compatibility } = await captureCompatibility(
      snapshot,
      config,
    );
    await log.write(
      'OK',
      'SOURCE_VERIFIED',
      'Verified the source database schema and configuration.',
    );
    const dump = join(work, DUMP);
    await dumpDatabase(config, env, snapshotId, dump, signal);
    await snapshot.query('COMMIT');
    await verifyDump(dump, env, signal);
    await log.write(
      'OK',
      'PG_DUMP_COMPLETE',
      'Created and opened the PostgreSQL custom-format dump.',
    );
    const files = [
      await metadataFile(work, AUTHENTICATION, authentication),
      { path: DUMP, ...(await digestFile(dump)) },
      ...avatars,
    ];
    const manifest = {
      formatVersion: FORMAT_VERSION,
      applicationVersion: VERSION,
      ...identity,
      createdAt,
      ...compatibility,
      avatarReferenceDigest: avatarReferenceDigest(references),
      files,
    };
    const manifestRecord = await metadataFile(work, MANIFEST, manifest);
    const records = [manifestRecord, ...files];
    const tarSize = records.reduce(
      (sum, record) => sum + BigInt(record.size) + 1024n,
      4096n,
    );
    await enoughSpace(root, tarSize + tarSize / 100n);
    await publishArchive(root, work, name, records, signal);
  } finally {
    snapshot.removeListener('error', watchSnapshot);
    await snapshot.end().catch(() => {});
  }
}

function assertBuild(manifest, identity) {
  if (manifest.applicationVersion !== VERSION)
    throw new Failure(
      'APP_VERSION_MISMATCH',
      'Use an OhMyRetro image at exactly the same application version as the backup.',
    );
  if (
    manifest.buildFingerprint !== identity.buildFingerprint ||
    (manifest.buildId &&
      identity.buildId &&
      manifest.buildId !== identity.buildId)
  )
    throw new Failure(
      'APP_BUILD_MISMATCH',
      'Use the same OhMyRetro build as the source backup.',
    );
}

async function confirmFindings(findings, options, log, signal) {
  for (const finding of findings)
    await log.write(
      finding.level,
      finding.code,
      finding.message,
      finding.details,
    );
  if (findings.some(({ level }) => level === 'ERROR'))
    throw new Failure(
      'COMPATIBILITY_FAILED',
      'Resolve the blocking compatibility findings before continuing.',
    );
  if (options.command !== 'restore') return;
  const warnings = findings.filter(
    ({ requiresAcceptance }) => requiresAcceptance,
  );
  if (warnings.length === 0) return;
  const interactive =
    !options.nonInteractive && process.stdin.isTTY && process.stderr.isTTY;
  const prompt = interactive
    ? createInterface({ input: process.stdin, output: process.stderr })
    : null;
  try {
    for (const { code, message } of warnings) {
      let accepted = options.accepted.has(code);
      if (!accepted && prompt) {
        const reply = await prompt.question(
          `${message}\nAccept ${code}? [y/N] `,
          { signal },
        );
        accepted = /^y(?:es)?$/i.test(reply.trim());
      }
      if (!accepted) {
        await log.write(
          'WARNING',
          'WARNING_UNACCEPTED',
          'The restore warning was not accepted.',
          { warning: code },
        );
        throw new Failure(
          'CONFIRMATION_REQUIRED',
          `Review ${code} and explicitly accept it if the stated consequences are appropriate.`,
          4,
        );
      }
      await log.write(
        'OK',
        'WARNING_ACCEPTED',
        'The administrator accepted the restore warning.',
        { warning: code },
      );
    }
  } finally {
    prompt?.close();
  }
}

async function inspectOrRestore(context) {
  const {
    client,
    config,
    env,
    root,
    work,
    name,
    log,
    options,
    signal,
    identity,
  } = context;
  const restoring = options.command === 'restore';
  if (restoring) await acquireArchiveGuard(client, true);
  const { manifest, authentication } = await readArchive(
    root,
    work,
    name,
    signal,
    (value) => assertBuild(value, identity),
  );
  const dump = join(work, DUMP);
  await verifyDump(dump, env, signal);
  await log.write(
    'OK',
    'ARCHIVE_VERIFIED',
    'Verified the archive members, checksums and PostgreSQL dump catalog.',
  );
  const findings = await verifyCompatibility(
    client,
    config,
    manifest,
    authentication,
  );
  if (manifest.pendingJobs.summary || manifest.pendingJobs.analytics)
    findings.push({
      level: 'WARNING',
      code: PENDING,
      requiresAcceptance: true,
      message:
        'Restore will stop unfinished AI jobs to prevent repeating potentially paid requests. Completed results and consumed quota will be preserved.',
      details: manifest.pendingJobs,
    });
  await confirmFindings(findings, options, log, signal);
  if (!restoring) return;
  const extensions = manifest.postgres.extensions;
  const bytes = manifest.files.reduce(
    (sum, file) => sum + (AVATAR.test(file.path) ? file.size + 4096 : 0),
    0,
  );
  await assertCleanDatabase(client, extensions);
  await assertEmptyAvatars(bytes);
  const list = await restoreList(client, dump, work, env, signal);
  if (list)
    await log.write(
      'OK',
      'PREINSTALLED_EXTENSION_COMMENTS_KEPT',
      'Kept the target comments on compatible extensions owned by the database administrator.',
      { extensions: list.omitted },
    );
  await log.write(
    'OK',
    'RESTORE_TARGET_CLEAN',
    'Verified that the stopped target database and avatar directory are clean.',
  );
  const installed = [];
  try {
    await installAvatars(work, manifest, signal, installed);
    await log.write(
      'OK',
      'AVATARS_INSTALLED',
      'Installed and synchronized the verified avatar files.',
    );
    const {
      rows: [{ pid }],
    } = await client.query('SELECT pg_backend_pid() AS pid');
    await restoreDatabase(config, env, dump, manifest, signal, pid, list?.file);
  } catch (error) {
    let canRemove = !error.commitSent;
    if (!canRemove) {
      try {
        await assertCleanDatabase(client, extensions);
        canRemove = true;
      } catch {
        await log.write(
          'ERROR',
          'RESTORE_OUTCOME_UNCERTAIN',
          'Keep the target stopped. Retain the database and avatars and check whether the database transaction committed before taking further action.',
        );
      }
    }
    if (canRemove && installed.length) {
      try {
        await removeInstalledAvatars(installed);
        await log.write(
          'OK',
          'RESTORE_AVATARS_ROLLED_BACK',
          'Removed avatar files created by the failed operation after confirming no database import committed.',
        );
      } catch {
        await log.write(
          'ERROR',
          'RESTORE_AVATAR_CLEANUP_FAILED',
          'Keep the target stopped and use a fresh, empty avatar directory before retrying.',
        );
      }
    }
    throw error;
  }
  await log.write(
    'OK',
    'RESTORE_DATABASE_COMMITTED',
    'Committed the data, schema, integrity checks and any approved AI job changes.',
  );
}

function publicFailure(error) {
  if (error instanceof Failure) return error;
  if (error.code === 'ENOSPC' || error.code === 'EDQUOT')
    return new Failure(
      'INSUFFICIENT_SPACE',
      'The operation ran out of filesystem space or quota. Free space and check the target before retrying.',
      5,
    );
  if (
    error.code === 'EACCES' ||
    error.code === 'EPERM' ||
    error.code === 'EROFS'
  )
    return new Failure(
      'FILESYSTEM_ACCESS',
      'Verify the CLI can access the backup and avatar directories with the required permissions.',
      5,
    );
  const config = safeConfigError(error);
  if (config) return new Failure('CONFIGURATION_INVALID', config);
  if (/^(?:BACKUP_|MIGRATION_|BASELINE_)[A-Z_]+$/.test(error.message || ''))
    return new Failure(
      error.message,
      'Source or target compatibility verification failed. Check the configured database schema, PostgreSQL extensions and required installation secrets.',
    );
  if (error.code === '42P01')
    return new Failure(
      'SOURCE_SCHEMA_MISSING',
      'Prepare or select an OhMyRetro source database with completed migrations.',
    );
  return new Failure(
    'OPERATION_FAILED',
    'Check the configured PostgreSQL database, data directory and permissions, then retry with a clean target if restoring.',
    5,
  );
}

async function main(argv = process.argv.slice(2)) {
  process.umask(0o077);
  let options;
  try {
    options = argumentsFor(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return error.exit;
  }
  if (!options) {
    process.stdout.write(help);
    return 0;
  }
  const name = options.name ?? automaticName();
  const format =
    options.logFormat ??
    (!options.nonInteractive && process.stderr.isTTY ? 'text' : 'json');
  const log = logger(options.command, name, format);
  const abort = new AbortController();
  const { signal } = abort;
  let interrupted;
  const stop = (code) => () => {
    interrupted = code;
    abort.abort(
      new Failure(
        'OPERATION_INTERRUPTED',
        'The operation received an interruption signal.',
        code,
      ),
    );
  };
  const int = stop(130);
  const term = stop(143);
  process.once('SIGINT', int);
  process.once('SIGTERM', term);
  let client;
  let work;
  let result = 0;
  try {
    const root = await backupMount();
    await log.open(root);
    await log.write(
      'OK',
      'OPERATION_STARTED',
      'The administrative operation started.',
    );
    if (
      options.command === 'restore' &&
      process.env.OHMYRETRO_BACKUP_STANDALONE !== '1'
    )
      throw new Failure(
        'RESTORE_STANDALONE_REQUIRED',
        'Start restore through the application image entrypoint with the target web application and AI worker stopped.',
      );
    if (options.command === 'backup') {
      const exists = await fs.lstat(join(root, name)).then(
        () => true,
        (error) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        },
      );
      if (exists)
        throw new Failure(
          'BACKUP_NAME_EXISTS',
          'A backup with this name exists. Choose a new name.',
        );
    }
    const config = loadConfig(options.configPath ?? (await activeConfigPath()));
    const identity = {
      buildId: await buildRevision(),
      buildFingerprint: await buildFingerprint(),
    };
    work = await fs.mkdtemp(join(root, '.ohmyretro-work-'));
    const env = await pgEnvironment(config.database, work);
    await verifyTools(env, signal);
    client = await connect(config);
    client.on('error', () =>
      abort.abort(
        new Failure(
          'DATABASE_CONNECTION_LOST',
          'The administrative PostgreSQL connection was lost.',
          5,
        ),
      ),
    );
    signal.throwIfAborted();
    const context = {
      client,
      config,
      env,
      root,
      work,
      name,
      log,
      options,
      signal,
      abort,
      identity,
    };
    if (options.command === 'backup') await backup(context);
    else await inspectOrRestore(context);
    await log.write(
      'OK',
      'OPERATION_SUCCEEDED',
      'The administrative operation completed successfully.',
    );
    if (options.command === 'backup') process.stdout.write(`${name}\n`);
  } catch (error) {
    const failure = publicFailure(signal.aborted ? signal.reason : error);
    result = interrupted ?? failure.exit;
    await log
      .write('ERROR', failure.code, failure.message, failure.details)
      .catch(() => {});
    await log
      .write(
        'ERROR',
        'OPERATION_FAILED',
        'The administrative operation did not complete successfully.',
        { exitCode: result },
      )
      .catch(() => {});
  } finally {
    await client?.end().catch(() => {});
    try {
      if (work) await fs.rm(work, { recursive: true, force: true });
      await log.close();
    } catch {
      process.stderr.write(
        'Administrative operation cleanup failed. Check the private working files and log in /backup.\n',
      );
      result ||= 5;
    }
    process.removeListener('SIGINT', int);
    process.removeListener('SIGTERM', term);
  }
  return result;
}

if (require.main === module)
  void main().then((code) => {
    process.exitCode = code;
  });
module.exports = { main };
