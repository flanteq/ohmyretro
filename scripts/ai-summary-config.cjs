const { isIP } = require('node:net');
const { rootCertificates } = require('node:tls');

function fail(key) {
  throw new Error(`CONFIG_INVALID ${key}`);
}
function object(value, keys, key) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(key);
  for (const name of Object.keys(value))
    if (!keys.includes(name)) throw new Error(`CONFIG_UNKNOWN_KEY ${key}`);
  return value;
}
function text(value, key, limit = 2048, empty = false) {
  if (
    typeof value !== 'string' ||
    (!empty && !value.trim()) ||
    /[\x00-\x1f\x7f]/.test(value) ||
    Buffer.byteLength(value, 'utf8') > limit
  )
    fail(key);
  return value;
}
function boolean(value, fallback, key) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(key);
  return value;
}
function identifier(value, key) {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value) ||
    ['__proto__', 'prototype', 'constructor'].includes(value)
  )
    fail(key);
  return value;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function choice(value, choices, key) {
  if (!choices.includes(value)) fail(key);
  return value;
}
function keyBytes(value, key) {
  text(value, key, 44);
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32 || bytes.toString('base64') !== value) fail(key);
  return value;
}
function cidrList(value, key) {
  const entries = value === undefined ? [] : value;
  if (!Array.isArray(entries) || entries.length > 64) fail(key);
  return entries.map((cidr) => {
    text(cidr, key, 64);
    const [ip, bits, extra] = cidr.split('/'),
      version = isIP(ip);
    if (
      !version ||
      extra !== undefined ||
      (bits !== undefined &&
        (!/^\d{1,3}$/.test(bits) || +bits > (version === 4 ? 32 : 128)))
    )
      fail(key);
    return cidr;
  });
}
function endpoint(value, key) {
  text(value, key);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(key);
  }
  // Reject alternate spelling before WHATWG URL can discard dot segments or
  // backslashes. Endpoint paths, unlike SPA paths, may contain model punctuation.
  if (
    !/^https?:\/\/[^/?#]+(?:\/|$)/.test(value) ||
    value.split('/')[2].includes('@') ||
    /[?#]/.test(value) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    /[\\%\s]/.test(value) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(value) ||
    parsed.pathname.includes('//')
  )
    fail(key);
  return parsed;
}
function cloudflareAiUrl(accountId) {
  return typeof accountId === 'string' &&
    accountId.length > 0 &&
    accountId.length <= 128 &&
    !/[^A-Za-z0-9_-]/.test(accountId)
    ? `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai`
    : undefined;
}
function providerFields(input, key, requireModel = true, profileType) {
  const provider = choice(
    input.provider,
    ['openai-compatible', 'anthropic', 'cloudflare-workers-ai'],
    `${key}.provider`,
  );
  const model =
    requireModel || input.model !== undefined
      ? text(input.model, `${key}.model`, 256)
      : undefined;
  const { accountId } = input;
  let cloudflare;
  if (provider === 'cloudflare-workers-ai') {
    const aiUrl = cloudflareAiUrl(accountId);
    if (!aiUrl) fail(`${key}.accountId`);
    cloudflare = `${aiUrl}/${profileType === 'embedding' ? 'v1' : 'run'}`;
  } else if (accountId !== undefined) fail(`${key}.accountId`);
  const baseUrl = endpoint(
    input.baseUrl === undefined ? cloudflare : input.baseUrl,
    `${key}.baseUrl`,
  );
  const normalized = baseUrl.href.replace(/\/$/, '');
  if (provider === 'cloudflare-workers-ai' && normalized !== cloudflare)
    fail(`${key}.baseUrl`);
  return {
    provider,
    ...(model !== undefined ? { model } : {}),
    baseUrl: normalized,
    ...(accountId ? { accountId } : {}),
  };
}
function authMode(value, provider, key) {
  return choice(
    value,
    provider === 'openai-compatible'
      ? ['bearer', 'none']
      : provider === 'anthropic'
        ? ['api_key']
        : ['bearer'],
    key,
  );
}
function validateProviderOverride(input) {
  const key = 'ai.summary.profile';
  const raw = object(
    input,
    ['provider', 'model', 'baseUrl', 'accountId', 'authMode'],
    key,
  );
  const fields = providerFields(raw, key);
  return freeze({
    ...fields,
    authMode: authMode(raw.authMode, fields.provider, `${key}.authMode`),
  });
}
function validateSavedProviderOverride(input, profileType) {
  const key = 'ai.summary.profile';
  const raw = object(
    input,
    ['provider', 'model', 'baseUrl', 'accountId', 'authMode'],
    key,
  );
  const fields = providerFields(raw, key, false, profileType);
  return freeze({
    ...fields,
    authMode: authMode(raw.authMode, fields.provider, `${key}.authMode`),
  });
}
function normalizeTrustProfiles(input, key, enabled, options) {
  const profiles =
    input === undefined ? { public: { systemRoots: true } } : input;
  if (
    !profiles ||
    typeof profiles !== 'object' ||
    Array.isArray(profiles) ||
    Object.keys(profiles).length > 16
  )
    fail(`${key}`);
  const trustProfiles = {};
  for (const [name, value] of Object.entries(profiles)) {
    identifier(name, `${key}`);
    const profileKey = `${key}.${name}`;
    const source = object(value, ['systemRoots', 'caFile'], profileKey);
    const systemRoots = boolean(
      source.systemRoots,
      source.caFile === undefined,
      `${profileKey}.systemRoots`,
    );
    let caFile;
    if (source.caFile !== undefined) {
      caFile = text(source.caFile, `${profileKey}.caFile`, 128);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(caFile))
        fail(`${profileKey}.caFile`);
    }
    if (!systemRoots && !caFile) fail(profileKey);
    let ca;
    if (enabled) {
      ca = systemRoots ? [...(options.systemRoots ?? rootCertificates)] : [];
      if (caFile) {
        if (!options.resolveCa) fail(`${profileKey}.caFile`);
        ca.push(...options.resolveCa(caFile, profileKey));
      }
    }
    trustProfiles[name] = {
      systemRoots,
      ...(caFile ? { caFile } : {}),
      ...(ca ? { ca } : {}),
    };
  }
  return trustProfiles;
}
function normalizeProxy(input, key, enabled, trustProfiles) {
  if (input === undefined || input === null) return null;
  const source = object(
    input,
    [
      'type',
      'host',
      'port',
      'auth',
      'trustProfile',
      'allowPublicAddresses',
      'allowedCidrs',
      'allowInsecureAuth',
    ],
    `${key}`,
  );
  const type = choice(source.type, ['http', 'https', 'socks5'], `${key}.type`);
  const host = text(source.host, `${key}.host`, 253);
  if (
    !isIP(host) &&
    !/^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?$/.test(host)
  )
    fail(`${key}.host`);
  const port = source.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`${key}.port`);
  const trustProfile = identifier(
    source.trustProfile ?? 'public',
    `${key}.trustProfile`,
  );
  if (!Object.hasOwn(trustProfiles, trustProfile)) fail(`${key}.trustProfile`);
  const allowPublicAddresses = boolean(
    source.allowPublicAddresses,
    false,
    `${key}.allowPublicAddresses`,
  );
  const allowedCidrs = cidrList(source.allowedCidrs, `${key}.allowedCidrs`);
  const allowInsecureAuth = boolean(
    source.allowInsecureAuth,
    false,
    `${key}.allowInsecureAuth`,
  );
  if (enabled && !allowPublicAddresses && !allowedCidrs.length)
    fail(`${key}.allowedCidrs`);
  let auth;
  if (source.auth !== undefined) {
    const credentials = object(
      source.auth,
      ['username', 'password'],
      `${key}.auth`,
    );
    auth = {
      username: text(
        credentials.username,
        `${key}.auth.username`,
        type === 'socks5' ? 255 : 1024,
      ),
      password: text(
        credentials.password,
        `${key}.auth.password`,
        type === 'socks5' ? 255 : 4096,
        true,
      ),
    };
    if (type !== 'socks5' && auth.username.includes(':'))
      fail(`${key}.auth.username`);
    if (type === 'socks5' && !auth.password.length)
      fail(`${key}.auth.password`);
    if (
      enabled &&
      type !== 'https' &&
      (!allowInsecureAuth || !allowedCidrs.length)
    )
      fail(`${key}.allowInsecureAuth`);
  }
  return {
    type,
    host,
    port,
    ...(auth ? { auth } : {}),
    trustProfile,
    allowPublicAddresses,
    allowedCidrs,
    allowInsecureAuth,
  };
}
function normalizeEgress(input, key) {
  const egressRaw = object(
    input === undefined ? {} : input,
    ['requireProxy', 'rules'],
    `${key}`,
  );
  const requireProxy = boolean(
    egressRaw.requireProxy,
    false,
    `${key}.requireProxy`,
  );
  const rulesRaw = egressRaw.rules === undefined ? [] : egressRaw.rules;
  if (!Array.isArray(rulesRaw) || rulesRaw.length > 64) fail(`${key}.rules`);
  const ids = new Set();
  const rules = rulesRaw.map((value) => {
    const rule = object(
      value,
      [
        'id',
        'endpointOrigin',
        'basePath',
        'allowPublicAddresses',
        'allowedCidrs',
        'chatTokenParameter',
      ],
      `${key}.rules`,
    );
    const id = identifier(rule.id, `${key}.rules.id`);
    if (ids.has(id)) fail(`${key}.rules.id`);
    ids.add(id);
    const origin = endpoint(rule.endpointOrigin, `${key}.rules.endpointOrigin`);
    if (origin.origin !== rule.endpointOrigin)
      fail(`${key}.rules.endpointOrigin`);
    const basePath = text(
      rule.basePath === undefined ? '/' : rule.basePath,
      `${key}.rules.basePath`,
      1024,
    );
    if (
      !basePath.startsWith('/') ||
      /[\\%?#\s]/.test(basePath) ||
      basePath.includes('//') ||
      /(?:^|\/)\.{1,2}(?:\/|$)/.test(basePath)
    )
      fail(`${key}.rules.basePath`);
    const allowPublicAddresses = boolean(
      rule.allowPublicAddresses,
      false,
      `${key}.rules.allowPublicAddresses`,
    );
    const allowedCidrs = cidrList(
      rule.allowedCidrs,
      `${key}.rules.allowedCidrs`,
    );
    const chatTokenParameter = choice(
      rule.chatTokenParameter === undefined
        ? 'max_tokens'
        : rule.chatTokenParameter,
      ['max_tokens', 'max_completion_tokens'],
      `${key}.rules.chatTokenParameter`,
    );
    if (!allowPublicAddresses && !allowedCidrs.length) fail(`${key}.rules`);
    return {
      id,
      endpointOrigin: origin.origin,
      basePath: basePath === '/' ? '/' : basePath.replace(/\/$/, ''),
      allowPublicAddresses,
      allowedCidrs,
      chatTokenParameter,
    };
  });
  return { requireProxy, rules };
}
function normalizeDefaultRoute(
  input,
  key,
  { enabled, egress, proxy, trustProfiles, embedding },
) {
  const { requireProxy } = egress;
  if (input === undefined || input === null) return null;
  const source = object(
    input,
    [
      'provider',
      'model',
      'baseUrl',
      'accountId',
      'auth',
      'transport',
      ...(embedding ? [] : ['allowForAnalytics']),
    ],
    `${key}`,
  );
  const fields = providerFields(source, key);
  if (embedding && fields.provider !== 'openai-compatible')
    fail(`${key}.provider`);
  const authRaw = object(source.auth, ['mode', 'apiKey'], `${key}.auth`);
  const mode = authMode(authRaw.mode, fields.provider, `${key}.auth.mode`);
  let apiKey;
  if (mode === 'none') {
    if (authRaw.apiKey !== undefined) fail(`${key}.auth.apiKey`);
  } else apiKey = text(authRaw.apiKey, `${key}.auth.apiKey`, 8192);
  const transportRaw = object(
    source.transport === undefined ? {} : source.transport,
    ['mode', 'apiTrustProfile'],
    `${key}.transport`,
  );
  const transportMode = choice(
    transportRaw.mode ?? (requireProxy ? 'global_proxy' : 'direct'),
    ['direct', 'global_proxy'],
    `${key}.transport.mode`,
  );
  const apiTrustProfile = identifier(
    transportRaw.apiTrustProfile ?? 'public',
    `${key}.transport.apiTrustProfile`,
  );
  if (!Object.hasOwn(trustProfiles, apiTrustProfile))
    fail(`${key}.transport.apiTrustProfile`);
  if (
    enabled &&
    ((transportMode === 'global_proxy' && !proxy) ||
      (transportMode === 'direct' && requireProxy))
  )
    fail(`${key}.transport.mode`);
  return {
    ...fields,
    auth: { mode, ...(apiKey !== undefined ? { apiKey } : {}) },
    transport: { mode: transportMode, apiTrustProfile },
    ...(embedding || source.allowForAnalytics === undefined
      ? {}
      : {
          allowForAnalytics: boolean(
            source.allowForAnalytics,
            false,
            `${key}.allowForAnalytics`,
          ),
        }),
  };
}
function normalizeQuota(input, key) {
  const quotasRaw = object(
    input === undefined ? {} : input,
    ['systemDailyLimit'],
    `${key}`,
  );
  const systemDailyLimit =
    quotasRaw.systemDailyLimit === undefined ? 1 : quotasRaw.systemDailyLimit;
  if (
    !Number.isInteger(systemDailyLimit) ||
    systemDailyLimit < 1 ||
    systemDailyLimit > 1000
  )
    fail(`${key}.systemDailyLimit`);
  return { systemDailyLimit };
}
function normalizeAiSummaryConfig(input, options = {}) {
  const key = 'ai.summary';
  const raw = object(
    input === undefined ? {} : input,
    [
      'enabled',
      'encryption',
      'default',
      'proxy',
      'trustProfiles',
      'egress',
      'worker',
      'quotas',
    ],
    key,
  );
  const enabled = boolean(raw.enabled, false, `${key}.enabled`);
  let encryption = null;
  if (raw.encryption !== undefined && raw.encryption !== null) {
    const source = object(
      raw.encryption,
      ['activeKeyId', 'keys', 'identityKey'],
      `${key}.encryption`,
    );
    const activeKeyId = identifier(
      source.activeKeyId,
      `${key}.encryption.activeKeyId`,
    );
    if (
      !source.keys ||
      typeof source.keys !== 'object' ||
      Array.isArray(source.keys)
    )
      fail(`${key}.encryption.keys`);
    const entries = Object.entries(source.keys);
    if (!entries.length || entries.length > 8) fail(`${key}.encryption.keys`);
    const keys = {};
    for (const [name, value] of entries) {
      identifier(name, `${key}.encryption.keys`);
      keys[name] = keyBytes(value, `${key}.encryption.keys`);
    }
    if (!Object.hasOwn(keys, activeKeyId))
      fail(`${key}.encryption.activeKeyId`);
    encryption = {
      activeKeyId,
      keys,
      identityKey: keyBytes(
        source.identityKey,
        `${key}.encryption.identityKey`,
      ),
    };
  }
  if (enabled && !encryption) fail(`${key}.encryption`);
  const trustProfiles = normalizeTrustProfiles(
    raw.trustProfiles,
    `${key}.trustProfiles`,
    enabled,
    options,
  );
  const hasSharedProxy = options.sharedProxy !== undefined;
  const proxyKey = hasSharedProxy ? 'integrations.proxy' : `${key}.proxy`;
  const proxy = normalizeProxy(
    hasSharedProxy ? options.sharedProxy : raw.proxy,
    proxyKey,
    enabled || hasSharedProxy,
    trustProfiles,
  );
  const egress = normalizeEgress(raw.egress, `${key}.egress`);
  if (enabled && egress.requireProxy && !proxy) fail(proxyKey);
  const defaultRoute = normalizeDefaultRoute(raw.default, `${key}.default`, {
    enabled,
    egress,
    proxy,
    trustProfiles,
  });
  const workerRaw = object(
    raw.worker === undefined ? {} : raw.worker,
    ['attemptTimeoutSeconds'],
    `${key}.worker`,
  );
  const attemptTimeoutSeconds = workerRaw.attemptTimeoutSeconds ?? 120;
  if (
    !Number.isInteger(attemptTimeoutSeconds) ||
    attemptTimeoutSeconds < 1 ||
    attemptTimeoutSeconds > 600
  )
    fail(`${key}.worker.attemptTimeoutSeconds`);
  const quotas = normalizeQuota(raw.quotas, `${key}.quotas`);
  return freeze({
    enabled,
    encryption,
    default: defaultRoute,
    proxy,
    trustProfiles,
    egress,
    worker: { attemptTimeoutSeconds },
    quotas,
  });
}

function normalizeAiAnalyticsConfig(input, options = {}) {
  const key = 'ai.analytics';
  const raw = object(
    input === undefined ? {} : input,
    ['enabled', 'embedding', 'egress'],
    key,
  );
  const enabled = boolean(raw.enabled, false, `${key}.enabled`);
  const embedding = object(
    raw.embedding === undefined ? {} : raw.embedding,
    ['default', 'quotas'],
    `${key}.embedding`,
  );
  const trustProfiles = normalizeTrustProfiles(
    options.trustProfiles,
    'ai.summary.trustProfiles',
    enabled,
    options,
  );
  const proxyKey =
    options.sharedProxy === undefined
      ? 'ai.summary.proxy'
      : 'integrations.proxy';
  const proxy = normalizeProxy(
    options.sharedProxy === undefined
      ? options.legacyProxy
      : options.sharedProxy,
    proxyKey,
    enabled,
    trustProfiles,
  );
  const egress = normalizeEgress(raw.egress, `${key}.egress`);
  if (enabled && egress.requireProxy && !proxy) fail(proxyKey);
  return freeze({
    enabled,
    embedding: {
      default: normalizeDefaultRoute(
        embedding.default,
        `${key}.embedding.default`,
        {
          enabled,
          egress,
          proxy,
          trustProfiles,
          embedding: true,
        },
      ),
      quotas: normalizeQuota(embedding.quotas, `${key}.embedding.quotas`),
    },
    egress,
    proxy,
    trustProfiles,
  });
}

const DISABLED_AI_SUMMARY = normalizeAiSummaryConfig();
module.exports = {
  cloudflareAiUrl,
  normalizeAiSummaryConfig,
  normalizeAiAnalyticsConfig,
  validateProviderOverride,
  validateSavedProviderOverride,
  DISABLED_AI_SUMMARY,
};
