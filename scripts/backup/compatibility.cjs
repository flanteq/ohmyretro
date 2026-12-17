const { createHmac, randomBytes } = require('node:crypto');
const { resolve } = require('node:path');
const { loadManifest, verifyLedger } = require('../migrate.cjs');

const POSTGRES_MAJOR = 16;
const migrationsDirectory = resolve(__dirname, '../../migrations');
const accountTypes = ['google', 'github', 'ldap', 'guest', 'local'];
const oauthTypes = ['google', 'github'];
const ldapFields = [
  'url',
  'searchBase',
  'searchFilter',
  'identity',
  'verifyTls',
];
const keyIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const digestPattern = /^[a-f0-9]{64}$/;

async function postgresSettings(client) {
  const {
    rows: [database],
  } = await client.query(`SELECT
    current_setting('server_version') AS version,
    current_setting('server_version_num')::int AS "versionNumber",
    pg_encoding_to_char(encoding) AS encoding, datcollate AS collation,
    datctype AS ctype, datlocprovider AS "localeProvider", daticulocale AS "icuLocale"
    FROM pg_database WHERE datname=current_database()`);
  return database;
}

function postgresMajor(versionNumber) {
  return Math.floor(versionNumber / 10000);
}

async function migrationHistory(client, schema, directory, required) {
  const {
    rows: [state],
  } = await client.query(
    `SELECT to_regnamespace($1) IS NOT NULL AS schema, to_regclass($2) IS NOT NULL AS ledger`,
    [schema, `${schema}.schema_migrations`],
  );
  if (!state.ledger) {
    if (!required && !state.schema) return null;
    throw new Error('BACKUP_MIGRATION_HISTORY_MISSING');
  }
  const { rows } = await client.query(
    `SELECT version,name,checksum,kind,applied_at FROM ${schema}.schema_migrations ORDER BY version`,
  );
  await verifyHistory(rows, directory);
  return rows;
}

async function verifyHistory(rows, directory) {
  const expected = await loadManifest(directory);
  if (!Array.isArray(rows) || rows.length !== expected.length)
    throw new Error('BACKUP_MIGRATION_HISTORY_INCOMPLETE');
  verifyLedger(rows, expected);
  if (rows.some(({ applied_at }) => !Number.isFinite(Date.parse(applied_at))))
    throw new Error('BACKUP_MIGRATION_TIMESTAMP_INVALID');
}

function ldapSettings(ldap) {
  return {
    enabled: ldap.enabled,
    configured: Boolean(ldap.url && ldap.searchBase && ldap.searchFilter),
    url: ldap.url ? new URL(ldap.url).href : null,
    searchBase: ldap.searchBase ?? null,
    searchFilter: ldap.searchFilter ?? null,
    identity: 'sAMAccountName-or-uid',
    verifyTls: ldap.tls.rejectUnauthorized,
  };
}

function providerSettings(auth, accounts) {
  const providers = {};
  for (const name of oauthTypes) {
    const provider = auth[name];
    const callback = provider.callbackUrl
      ? new URL(provider.callbackUrl)
      : null;
    providers[name] = {
      enabled: provider.enabled,
      configured: Boolean(provider.clientId && callback),
      clientId: provider.clientId ?? null,
      // Query parameters are user-supplied and may contain private values.
      callbackUrl: callback ? `${callback.origin}${callback.pathname}` : null,
    };
  }
  providers.ldap = ldapSettings(auth.ldap);
  return { providers, accounts };
}

function keyProof(key, challenge, kind) {
  return createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`ohmyretro-backup-v1:${kind}:${challenge}`)
    .digest('hex');
}

async function captureKeys(client, config) {
  const { rows } =
    await client.query(`SELECT DISTINCT envelope->>'keyId' AS id FROM (
    SELECT secret_envelope AS envelope FROM public.user_ai_profiles
    UNION ALL SELECT secret_envelope FROM public.user_ai_named_profiles
    UNION ALL SELECT credential_envelope FROM public.ai_summary_jobs
  ) AS stored WHERE envelope IS NOT NULL ORDER BY id`);
  const encryption = config.ai.summary.encryption;
  const challenge = randomBytes(32).toString('hex');
  const keys = rows.map(({ id }) => {
    if (
      !keyIdPattern.test(id ?? '') ||
      !encryption ||
      !Object.hasOwn(encryption.keys, id)
    )
      throw new Error('BACKUP_SOURCE_AI_KEY_MISSING');
    return { id, proof: keyProof(encryption.keys[id], challenge, `key:${id}`) };
  });
  return {
    challenge,
    keys,
    identity: encryption
      ? keyProof(encryption.identityKey, challenge, 'identity')
      : null,
  };
}

async function captureCompatibility(client, config) {
  const postgres = await postgresSettings(client);
  if (postgresMajor(postgres.versionNumber) !== POSTGRES_MAJOR)
    throw new Error('BACKUP_POSTGRES_MAJOR_UNSUPPORTED');
  postgres.extensions = (
    await client.query(`SELECT extname AS name, extversion AS version,
    nspname AS schema FROM pg_extension JOIN pg_namespace n ON n.oid=extnamespace ORDER BY extname`)
  ).rows;
  const migrations = {
    base: await migrationHistory(client, 'public', migrationsDirectory, true),
    analytics: await migrationHistory(
      client,
      'retro_analytics',
      resolve(migrationsDirectory, 'analytics'),
      false,
    ),
  };
  requireExtensions(postgres.extensions, migrations.analytics);
  const keyRequirements = await captureKeys(client, config);
  const { rows } = await client.query(
    'SELECT type, count(*)::int AS count FROM public.users GROUP BY type',
  );
  const accounts = Object.fromEntries(
    accountTypes.map((type) => [
      type,
      rows.find((row) => row.type === type)?.count ?? 0,
    ]),
  );
  const {
    rows: [{ count: summary }],
  } = await client.query(
    "SELECT count(*)::int FROM public.ai_summary_jobs WHERE state IN ('waiting','running','retry_wait')",
  );
  let analytics = 0;
  if (migrations.analytics) {
    const {
      rows: [{ count }],
    } = await client.query(
      "SELECT count(*)::int FROM retro_analytics.jobs WHERE state IN ('queued','running')",
    );
    analytics = count;
  }
  return {
    migrations,
    postgres,
    keyRequirements,
    pendingJobs: { summary, analytics },
    authentication: providerSettings(config.auth, accounts),
  };
}

function isText(value) {
  return (
    typeof value === 'string' &&
    value.length <= 8192 &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}

function requireExtensions(extensions, analytics) {
  if (
    !Array.isArray(extensions) ||
    extensions.length > 128 ||
    !extensions.every(
      (extension) =>
        extension &&
        ['name', 'version', 'schema'].every(
          (field) => isText(extension[field]) && extension[field],
        ),
    ) ||
    new Set(extensions.map(({ name }) => name)).size !== extensions.length ||
    !extensions.some(
      ({ name, schema }) => name === 'uuid-ossp' && schema === 'public',
    ) ||
    (analytics && !extensions.some(({ name }) => name === 'vector'))
  )
    throw new Error('BACKUP_EXTENSION_MANIFEST_INVALID');
}

function finding(level, code, message, details, requiresAcceptance = false) {
  return {
    level,
    code,
    message,
    ...(details ? { details } : {}),
    requiresAcceptance,
  };
}

function authFindings(source, config) {
  if (
    !source?.accounts ||
    !source.providers ||
    !accountTypes.every(
      (type) =>
        Number.isSafeInteger(source.accounts[type]) &&
        source.accounts[type] >= 0,
    )
  )
    throw new Error('BACKUP_AUTHENTICATION_MANIFEST_INVALID');
  const target = providerSettings(config.auth, source.accounts);
  const findings = [];
  for (const name of oauthTypes) {
    const before = source.providers[name];
    const after = target.providers[name];
    if (
      typeof before?.enabled !== 'boolean' ||
      typeof before.configured !== 'boolean' ||
      ![before.clientId, before.callbackUrl].every(
        (value) => value === null || isText(value),
      )
    )
      throw new Error('BACKUP_AUTHENTICATION_MANIFEST_INVALID');
    const accounts = source.accounts[name];
    const code = `OAUTH_${name.toUpperCase()}`;
    if (!after.enabled && (accounts || before.enabled)) {
      findings.push(
        finding(
          'WARNING',
          `${code}_UNAVAILABLE`,
          `${name} sign-in is unavailable until this provider is enabled on the target. Account IDs and ownership are preserved.`,
          { accounts, source: before.enabled, target: after.enabled },
          accounts > 0,
        ),
      );
    } else if (
      after.enabled &&
      before.clientId !== after.clientId &&
      (accounts || before.configured)
    ) {
      findings.push(
        finding(
          'WARNING',
          `${code}_CLIENT_CHANGED`,
          `Verify that ${name} returns the same external user IDs with the target OAuth client.`,
          { accounts, source: before.clientId, target: after.clientId },
          accounts > 0,
        ),
      );
    }
    if (
      before.callbackUrl !== after.callbackUrl &&
      before.enabled &&
      after.enabled
    )
      findings.push(
        finding(
          'OK',
          `${code}_CALLBACK_CHANGED`,
          'Register the target callback with the OAuth provider before opening access.',
          { source: before.callbackUrl, target: after.callbackUrl },
        ),
      );
  }
  const before = source.providers.ldap;
  const after = target.providers.ldap;
  if (
    typeof before?.enabled !== 'boolean' ||
    typeof before.configured !== 'boolean' ||
    typeof before.verifyTls !== 'boolean' ||
    !ldapFields
      .filter((field) => field !== 'verifyTls')
      .every((field) => before[field] === null || isText(before[field]))
  )
    throw new Error('BACKUP_AUTHENTICATION_MANIFEST_INVALID');
  const accounts = source.accounts.ldap;
  const changes = ['enabled', ...ldapFields]
    .filter((field) => before[field] !== after[field])
    .map((field) => ({ field, source: before[field], target: after[field] }));
  if (accounts) {
    const incompatible =
      !before.configured ||
      !after.enabled ||
      ['identity', 'searchBase', 'searchFilter'].some(
        (field) => before[field] !== after[field],
      ) ||
      (before.url?.startsWith('ldaps:') &&
        (!after.url?.startsWith('ldaps:') ||
          (before.verifyTls && !after.verifyTls)));
    findings.push(
      incompatible
        ? finding(
            'ERROR',
            'LDAP_INCOMPATIBLE',
            'Configure the original LDAP identity mapping and an active LDAP provider with equivalent TLS protection.',
            { accounts, changes },
          )
        : finding(
            'WARNING',
            'LDAP_IDENTITY',
            'Confirm independently that the target LDAP catalog maps these identifiers to the same people. A matching configuration does not prove this.',
            { accounts, changes },
            true,
          ),
    );
  } else if (changes.length && (before.configured || after.configured)) {
    findings.push(
      finding(
        'OK',
        'LDAP_CONFIGURATION_CHANGED',
        'The backup contains no LDAP accounts.',
        { accounts, changes },
      ),
    );
  }
  return findings;
}

async function verifyCompatibility(client, config, manifest, authentication) {
  const findings = [];
  try {
    await verifyHistory(manifest.migrations?.base, migrationsDirectory);
    if (manifest.migrations?.analytics !== null)
      await verifyHistory(
        manifest.migrations?.analytics,
        resolve(migrationsDirectory, 'analytics'),
      );
    if (config.ai.analytics.enabled && manifest.migrations.analytics === null)
      findings.push(
        finding(
          'ERROR',
          'ANALYTICS_SCHEMA_REQUIRED',
          'Disable target analytics or use a backup with a complete analytics migration history.',
        ),
      );
  } catch {
    findings.push(
      finding(
        'ERROR',
        'MIGRATION_HISTORY_MISMATCH',
        'The backup migration checksums or ledger do not match this image.',
      ),
    );
  }

  const source = manifest.postgres;
  const target = await postgresSettings(client);
  if (
    !Number.isInteger(source?.versionNumber) ||
    postgresMajor(source.versionNumber) !== POSTGRES_MAJOR ||
    postgresMajor(target.versionNumber) !== POSTGRES_MAJOR ||
    target.versionNumber < source.versionNumber
  )
    findings.push(
      finding(
        'ERROR',
        'POSTGRES_VERSION_MISMATCH',
        `Use PostgreSQL ${POSTGRES_MAJOR} at the source minor version or newer.`,
        { source: source?.versionNumber, target: target.versionNumber },
      ),
    );
  for (const field of [
    'encoding',
    'collation',
    'ctype',
    'localeProvider',
    'icuLocale',
  ]) {
    if (source?.[field] !== target[field])
      findings.push(
        finding(
          'ERROR',
          'POSTGRES_LOCALE_MISMATCH',
          'Create the target database with the original encoding and locale settings.',
          {
            field,
            source: isText(source?.[field]) ? source[field] : null,
            target: target[field],
          },
        ),
      );
  }
  try {
    requireExtensions(source.extensions, manifest.migrations?.analytics);
    const { rows } =
      await client.query(`SELECT a.name, a.default_version AS "defaultVersion",
      a.installed_version AS "installedVersion", n.nspname AS schema
      FROM pg_available_extensions a LEFT JOIN pg_extension e ON e.extname=a.name
      LEFT JOIN pg_namespace n ON n.oid=e.extnamespace`);
    for (const extension of source.extensions) {
      const available = rows.find(({ name }) => name === extension.name);
      if (
        !available ||
        (available.installedVersion ?? available.defaultVersion) !==
          extension.version ||
        (available.installedVersion && available.schema !== extension.schema)
      )
        findings.push(
          finding(
            'ERROR',
            'POSTGRES_EXTENSION_MISMATCH',
            'Install the matching extension and schema before restoring.',
            {
              extension: extension.name,
              source: extension.version,
              target:
                available?.installedVersion ??
                available?.defaultVersion ??
                null,
            },
          ),
        );
    }
  } catch {
    findings.push(
      finding(
        'ERROR',
        'POSTGRES_EXTENSION_MANIFEST_INVALID',
        'The backup extension inventory could not be verified.',
      ),
    );
  }

  const keyRequirements = manifest.keyRequirements;
  const encryption = config.ai.summary.encryption;
  if (
    !digestPattern.test(keyRequirements?.challenge ?? '') ||
    !Array.isArray(keyRequirements.keys) ||
    !keyRequirements.keys.every(
      (key) =>
        key && keyIdPattern.test(key.id) && digestPattern.test(key.proof),
    ) ||
    !(
      keyRequirements.identity === null ||
      digestPattern.test(keyRequirements.identity)
    )
  )
    findings.push(
      finding(
        'ERROR',
        'KEY_REQUIREMENTS_INVALID',
        'The backup key inventory is invalid.',
      ),
    );
  else {
    for (const { id, proof } of keyRequirements.keys) {
      if (
        !encryption ||
        !Object.hasOwn(encryption.keys, id) ||
        keyProof(
          encryption.keys[id],
          keyRequirements.challenge,
          `key:${id}`,
        ) !== proof
      )
        findings.push(
          finding(
            'ERROR',
            'AI_ENCRYPTION_KEY_MISMATCH',
            'Load the original key material for the required key ID from protected configuration.',
            { id },
          ),
        );
    }
    if (
      keyRequirements.identity &&
      (!encryption ||
        keyProof(
          encryption.identityKey,
          keyRequirements.challenge,
          'identity',
        ) !== keyRequirements.identity)
    )
      findings.push(
        finding(
          'ERROR',
          'AI_IDENTITY_KEY_MISMATCH',
          'Load the original AI identityKey from protected configuration.',
        ),
      );
  }
  const { summary, analytics } = manifest.pendingJobs ?? {};
  if (
    ![summary, analytics].every(
      (count) => Number.isSafeInteger(count) && count >= 0,
    )
  )
    findings.push(
      finding(
        'ERROR',
        'PENDING_AI_MANIFEST_INVALID',
        'The backup pending AI job counts are invalid.',
      ),
    );
  try {
    findings.push(...authFindings(authentication, config));
  } catch {
    findings.push(
      finding(
        'ERROR',
        'AUTHENTICATION_MANIFEST_INVALID',
        'The backup authentication inventory is invalid.',
      ),
    );
  }
  if (!findings.some(({ level }) => level === 'ERROR'))
    findings.push(
      finding(
        'OK',
        'BACKUP_COMPATIBILITY_CHECKED',
        'PostgreSQL, migration histories and required AI keys were verified.',
      ),
    );
  return findings;
}

module.exports = { POSTGRES_MAJOR, captureCompatibility, verifyCompatibility };
