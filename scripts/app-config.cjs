const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const { X509Certificate } = require('node:crypto');
const { rootCertificates } = require('node:tls');
const YAML = require('yaml');
const { normalizeBasePath, appPath } = require('./app-path.cjs');
const {
  normalizeAiAnalyticsConfig,
  normalizeAiSummaryConfig,
} = require('./ai-summary-config.cjs');

const DEFAULT_CONFIG_PATH = '/config/config.yml';
let legacyProxyWarningLogged = false;
function fail(key, code = 'INVALID') {
  throw new Error(`CONFIG_${code} ${key}`);
}
function object(value, keys, key) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(key);
  for (const field of Object.keys(value))
    if (!keys.includes(field)) fail(key, 'UNKNOWN_KEY');
  return value;
}
function text(value, key, empty = false) {
  if (
    typeof value !== 'string' ||
    (!empty && !value.trim()) ||
    value.includes('\0')
  )
    fail(key);
  return value;
}
function boolean(value, fallback, key) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(key);
  return value;
}
function integer(value, fallback, key, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(key);
  return value;
}
function list(value, fallback, key) {
  if (value === undefined) return fallback;
  if (!Array.isArray(value)) fail(key);
  return value.map((item, index) => text(item, `${key}.${index}`));
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function readBounded(file, limit, key) {
  let fd;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) fail(key, 'FILE_INVALID');
    const bytes = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count > limit) fail(key, 'FILE_INVALID');
    return new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, count),
    );
  } catch {
    fail(key, 'FILE_INVALID');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
function tlsSettings(input, key, active, configDirectory) {
  const source = object(
    input === undefined ? {} : input,
    [
      'rejectUnauthorized',
      'caFile',
      ...(key === 'database.ssl' ? ['enabled'] : []),
    ],
    key,
  );
  const rejectUnauthorized = boolean(
    source.rejectUnauthorized,
    true,
    `${key}.rejectUnauthorized`,
  );
  let caFile;
  if (source.caFile !== undefined) {
    caFile = text(source.caFile, `${key}.caFile`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(caFile))
      fail(`${key}.caFile`);
  }
  if (!active) return { rejectUnauthorized, ...(caFile ? { caFile } : {}) };
  if (caFile && !rejectUnauthorized) fail(`${key}.caFile`, 'CONFLICT');
  let ca = [...rootCertificates];
  if (caFile) {
    try {
      const directory = path.join(configDirectory, 'certs');
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) fail(`${key}.caFile`);
      const realDirectory = fs.realpathSync(directory);
      const file = path.join(directory, caFile);
      if (path.dirname(fs.realpathSync(file)) !== realDirectory)
        fail(`${key}.caFile`);
      const pem = readBounded(file, 256 * 1024, `${key}.caFile`);
      const blocks =
        pem.match(
          /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
        ) ?? [];
      if (
        !blocks.length ||
        blocks.length > 64 ||
        pem
          .replace(
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
            '',
          )
          .trim()
      )
        fail(`${key}.caFile`);
      for (const block of blocks) new X509Certificate(block);
      ca = blocks;
    } catch {
      fail(`${key}.caFile`, 'FILE_INVALID');
    }
  }
  return { rejectUnauthorized, ca, ...(caFile ? { caFile } : {}) };
}
function validateConfig(raw, configDirectory = '.') {
  object(
    raw,
    ['version', 'app', 'database', 'auth', 'boards', 'ai', 'integrations'],
    'config',
  );
  if (raw.version !== 1) fail('version');
  const app = object(
    raw.app,
    [
      'publicOrigins',
      'basePath',
      'trustedProxyCidrs',
      'allowInsecureLocalhost',
      'displayTimeZone',
    ],
    'app',
  );
  let basePath;
  try {
    basePath = normalizeBasePath(app.basePath);
  } catch {
    fail('app.basePath');
  }
  const allowInsecureLocalhost = boolean(
    app.allowInsecureLocalhost,
    false,
    'app.allowInsecureLocalhost',
  );
  const publicOrigins = list(app.publicOrigins, [], 'app.publicOrigins');
  if (
    !publicOrigins.length ||
    new Set(publicOrigins).size !== publicOrigins.length
  )
    fail('app.publicOrigins');
  const url = (value, key) => {
    try {
      return new URL(text(value, key));
    } catch {
      fail(key);
    }
  };
  for (const value of publicOrigins) {
    const parsed = url(value, 'app.publicOrigins');
    if (
      parsed.origin !== value ||
      parsed.username ||
      parsed.password ||
      (parsed.protocol !== 'https:' &&
        !(
          allowInsecureLocalhost &&
          parsed.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
        ))
    )
      fail('app.publicOrigins');
  }
  const trustedProxyCidrs = list(
    app.trustedProxyCidrs,
    [],
    'app.trustedProxyCidrs',
  );
  for (const cidr of trustedProxyCidrs) {
    const parts = cidr.split('/'),
      version = isIP(parts[0]);
    if (
      !version ||
      parts.length > 2 ||
      (parts[1] !== undefined &&
        (!/^\d+$/.test(parts[1]) ||
          +parts[1] < 1 ||
          +parts[1] > (version === 4 ? 32 : 128)))
    )
      fail('app.trustedProxyCidrs');
  }
  const displayTimeZone = text(
    app.displayTimeZone === undefined ? 'UTC' : app.displayTimeZone,
    'app.displayTimeZone',
  );
  if (
    displayTimeZone !== 'UTC' &&
    !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(displayTimeZone)
  )
    fail('app.displayTimeZone');
  try {
    new Intl.DateTimeFormat('en', { timeZone: displayTimeZone });
  } catch {
    fail('app.displayTimeZone');
  }
  const database = object(
    raw.database,
    ['host', 'port', 'name', 'user', 'password', 'ssl'],
    'database',
  );
  const host = text(database.host, 'database.host');
  if (
    !isIP(host) &&
    (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host) ||
      host.length > 253)
  )
    fail('database.host');
  const ssl = object(
    database.ssl === undefined ? {} : database.ssl,
    ['enabled', 'rejectUnauthorized', 'caFile'],
    'database.ssl',
  );
  const sslEnabled = boolean(ssl.enabled, false, 'database.ssl.enabled');
  const auth = object(
    raw.auth,
    ['jwtSecret', 'google', 'github', 'ldap'],
    'auth',
  );
  const jwtSecret = text(auth.jwtSecret, 'auth.jwtSecret');
  const oauth = (name) => {
    const key = `auth.${name}`,
      source = object(
        auth[name] === undefined ? {} : auth[name],
        ['enabled', 'clientId', 'clientSecret', 'callbackUrl'],
        key,
      );
    const enabled = boolean(source.enabled, false, `${key}.enabled`),
      result = { enabled };
    for (const field of ['clientId', 'clientSecret', 'callbackUrl'])
      if (enabled || source[field] !== undefined)
        result[field] = text(source[field], `${key}.${field}`);
    if (result.callbackUrl !== undefined) {
      const target = url(result.callbackUrl, `${key}.callbackUrl`);
      if (
        target.username ||
        target.password ||
        target.hash ||
        !publicOrigins.includes(target.origin) ||
        (enabled &&
          basePath &&
          (target.pathname !==
            appPath(basePath, `/api/auth/${name}/callback`) ||
            target.search))
      )
        fail(`${key}.callbackUrl`);
    }
    return result;
  };
  const google = oauth('google'),
    github = oauth('github');
  const ldapSource = object(
    auth.ldap === undefined ? {} : auth.ldap,
    [
      'enabled',
      'url',
      'bindDn',
      'bindPassword',
      'searchBase',
      'searchFilter',
      'tls',
    ],
    'auth.ldap',
  );
  const ldapEnabled = boolean(ldapSource.enabled, false, 'auth.ldap.enabled');
  const ldap = { enabled: ldapEnabled };
  for (const field of [
    'url',
    'bindDn',
    'bindPassword',
    'searchBase',
    'searchFilter',
  ])
    if (ldapEnabled || ldapSource[field] !== undefined)
      ldap[field] = text(ldapSource[field], `auth.ldap.${field}`);
  let ldaps = false;
  if (ldap.url !== undefined) {
    const target = url(ldap.url, 'auth.ldap.url');
    if (
      !['ldap:', 'ldaps:'].includes(target.protocol) ||
      !target.hostname ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      (target.pathname && target.pathname !== '/')
    )
      fail('auth.ldap.url');
    ldaps = target.protocol === 'ldaps:';
  }
  const boards = object(
    raw.boards === undefined ? {} : raw.boards,
    ['maxConcurrent', 'maxConnectionsPerBoard', 'trashRetentionDays'],
    'boards',
  );
  // Validate the entire structural schema before opening any referenced certificate.
  const resolved = {
    version: 1,
    app: {
      publicOrigins,
      basePath,
      trustedProxyCidrs,
      allowInsecureLocalhost,
      displayTimeZone,
    },
    database: {
      host,
      port: integer(database.port, 5432, 'database.port', 65535),
      name: text(database.name, 'database.name'),
      user: text(database.user, 'database.user'),
      password: text(database.password, 'database.password', true),
    },
    auth: { jwtSecret, google, github, ldap },
    boards: {
      trashRetentionDays: integer(
        boards.trashRetentionDays,
        14,
        'boards.trashRetentionDays',
        3650,
      ),
      maxConcurrent: integer(boards.maxConcurrent, 20, 'boards.maxConcurrent'),
      maxConnectionsPerBoard: integer(
        boards.maxConnectionsPerBoard,
        50,
        'boards.maxConnectionsPerBoard',
      ),
    },
  };
  ldap.tls = tlsSettings(
    ldapSource.tls,
    'auth.ldap.tls',
    ldapEnabled && ldaps,
    configDirectory,
  );
  if (ldapEnabled && !ldaps && ldap.tls.caFile)
    fail('auth.ldap.tls.caFile', 'CONFLICT');
  resolved.database.ssl = {
    enabled: sslEnabled,
    ...tlsSettings(ssl, 'database.ssl', sslEnabled, configDirectory),
  };
  const ai = object(
    raw.ai === undefined ? {} : raw.ai,
    ['summary', 'analytics'],
    'ai',
  );
  const integrations = object(
    raw.integrations === undefined ? {} : raw.integrations,
    ['proxy'],
    'integrations',
  );
  const transportOptions = {
    sharedProxy: integrations.proxy,
    resolveCa: (caFile, key) =>
      tlsSettings({ caFile }, key, true, configDirectory).ca,
  };
  const summary = normalizeAiSummaryConfig(ai.summary, transportOptions);
  resolved.ai = {
    summary,
    analytics: normalizeAiAnalyticsConfig(ai.analytics, {
      ...transportOptions,
      legacyProxy: ai.summary?.proxy,
      trustProfiles: ai.summary?.trustProfiles,
    }),
  };
  resolved.integrations = {
    proxy: integrations.proxy === undefined ? null : summary.proxy,
  };
  return freeze(resolved);
}
function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const source = readBounded(configPath, 64 * 1024, 'file');
  let raw;
  try {
    const document = YAML.parseDocument(source, {
      version: '1.2',
      uniqueKeys: true,
      maxAliasCount: 0,
    });
    if (document.errors.length || document.warnings.length) fail('file');
    function inspect(node, depth = 0) {
      if (!node) return;
      if (depth > 8 || node.anchor || node.tag || YAML.isAlias(node))
        fail('file');
      if (YAML.isMap(node))
        for (const pair of node.items) {
          if (
            !YAML.isScalar(pair.key) ||
            typeof pair.key.value !== 'string' ||
            ['<<', '__proto__', 'prototype', 'constructor'].includes(
              pair.key.value,
            )
          )
            fail('file');
          inspect(pair.value, depth + 1);
        }
      else if (YAML.isSeq(node))
        for (const item of node.items) inspect(item, depth + 1);
    }
    inspect(document.contents);
    raw = document.toJS({ maxAliasCount: 0 });
  } catch {
    fail('file', 'YAML_INVALID');
  }
  const config = validateConfig(raw, path.dirname(path.resolve(configPath)));
  if (
    !legacyProxyWarningLogged &&
    Object.hasOwn(raw.ai?.summary ?? {}, 'proxy')
  ) {
    legacyProxyWarningLogged = true;
    console.warn(
      '[WARN] ai.summary.proxy is deprecated. Move the proxy configuration to integrations.proxy.',
    );
  }
  return config;
}
function parseConfigArgs(values, allowOther = false) {
  let configPath = DEFAULT_CONFIG_PATH,
    seen = false;
  const rest = [];
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== '--config') {
      rest.push(values[i]);
      continue;
    }
    if (seen || !values[i + 1] || values[i + 1].startsWith('--'))
      fail('arguments');
    seen = true;
    configPath = values[++i];
  }
  if (!allowOther && rest.length) fail('arguments');
  return { configPath, rest };
}
function safeConfigError(error) {
  return /^CONFIG_[A-Z_]+ [A-Za-z0-9_.-]+$/.test(error?.message ?? '')
    ? error.message
    : null;
}
module.exports = {
  loadConfig,
  validateConfig,
  parseConfigArgs,
  safeConfigError,
  DEFAULT_CONFIG_PATH,
};
