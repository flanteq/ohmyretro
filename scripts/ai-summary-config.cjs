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
function providerFields(input, key, requireModel = true) {
  const provider = choice(
    input.provider,
    ['openai-compatible', 'anthropic', 'cloudflare-workers-ai'],
    `${key}.provider`,
  );
  const model =
    requireModel || input.model !== undefined
      ? text(input.model, `${key}.model`, 256)
      : undefined;
  let accountId;
  if (input.accountId !== undefined) {
    accountId = text(input.accountId, `${key}.accountId`, 128);
    if (!/^[A-Za-z0-9_-]+$/.test(accountId)) fail(`${key}.accountId`);
  }
  if (provider !== 'cloudflare-workers-ai' && accountId !== undefined)
    fail(`${key}.accountId`);
  if (provider === 'cloudflare-workers-ai' && !accountId)
    fail(`${key}.accountId`);
  const cloudflare = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`;
  const baseUrl = endpoint(
    input.baseUrl === undefined && provider === 'cloudflare-workers-ai'
      ? cloudflare
      : input.baseUrl,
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
function validateSavedProviderOverride(input) {
  const key = 'ai.summary.profile';
  const raw = object(
    input,
    ['provider', 'model', 'baseUrl', 'accountId', 'authMode'],
    key,
  );
  const fields = providerFields(raw, key, false);
  return freeze({
    ...fields,
    authMode: authMode(raw.authMode, fields.provider, `${key}.authMode`),
  });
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
  const profiles =
    raw.trustProfiles === undefined
      ? { public: { systemRoots: true } }
      : raw.trustProfiles;
  if (
    !profiles ||
    typeof profiles !== 'object' ||
    Array.isArray(profiles) ||
    Object.keys(profiles).length > 16
  )
    fail(`${key}.trustProfiles`);
  const trustProfiles = {};
  for (const [name, value] of Object.entries(profiles)) {
    identifier(name, `${key}.trustProfiles`);
    const profileKey = `${key}.trustProfiles.${name}`;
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
  let proxy = null;
  if (raw.proxy !== undefined && raw.proxy !== null) {
    const source = object(
      raw.proxy,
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
      `${key}.proxy`,
    );
    const type = choice(
      source.type,
      ['http', 'https', 'socks5'],
      `${key}.proxy.type`,
    );
    const host = text(source.host, `${key}.proxy.host`, 253);
    if (
      !isIP(host) &&
      !/^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?$/.test(host)
    )
      fail(`${key}.proxy.host`);
    const port = source.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      fail(`${key}.proxy.port`);
    const trustProfile = identifier(
      source.trustProfile ?? 'public',
      `${key}.proxy.trustProfile`,
    );
    if (!Object.hasOwn(trustProfiles, trustProfile))
      fail(`${key}.proxy.trustProfile`);
    const allowPublicAddresses = boolean(
      source.allowPublicAddresses,
      false,
      `${key}.proxy.allowPublicAddresses`,
    );
    const allowedCidrs = cidrList(
      source.allowedCidrs,
      `${key}.proxy.allowedCidrs`,
    );
    const allowInsecureAuth = boolean(
      source.allowInsecureAuth,
      false,
      `${key}.proxy.allowInsecureAuth`,
    );
    if (enabled && !allowPublicAddresses && !allowedCidrs.length)
      fail(`${key}.proxy.allowedCidrs`);
    let auth;
    if (source.auth !== undefined) {
      const credentials = object(
        source.auth,
        ['username', 'password'],
        `${key}.proxy.auth`,
      );
      auth = {
        username: text(
          credentials.username,
          `${key}.proxy.auth.username`,
          type === 'socks5' ? 255 : 1024,
        ),
        password: text(
          credentials.password,
          `${key}.proxy.auth.password`,
          type === 'socks5' ? 255 : 4096,
          true,
        ),
      };
      if (type !== 'socks5' && auth.username.includes(':'))
        fail(`${key}.proxy.auth.username`);
      if (type === 'socks5' && !auth.password.length)
        fail(`${key}.proxy.auth.password`);
      if (
        enabled &&
        type !== 'https' &&
        (!allowInsecureAuth || !allowedCidrs.length)
      )
        fail(`${key}.proxy.allowInsecureAuth`);
    }
    proxy = {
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
  const egressRaw = object(
    raw.egress === undefined ? {} : raw.egress,
    ['requireProxy', 'rules'],
    `${key}.egress`,
  );
  const requireProxy = boolean(
    egressRaw.requireProxy,
    false,
    `${key}.egress.requireProxy`,
  );
  if (enabled && requireProxy && !proxy) fail(`${key}.proxy`);
  const rulesRaw = egressRaw.rules === undefined ? [] : egressRaw.rules;
  if (!Array.isArray(rulesRaw) || rulesRaw.length > 64)
    fail(`${key}.egress.rules`);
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
      `${key}.egress.rules`,
    );
    const id = identifier(rule.id, `${key}.egress.rules.id`);
    if (ids.has(id)) fail(`${key}.egress.rules.id`);
    ids.add(id);
    const origin = endpoint(
      rule.endpointOrigin,
      `${key}.egress.rules.endpointOrigin`,
    );
    if (origin.origin !== rule.endpointOrigin)
      fail(`${key}.egress.rules.endpointOrigin`);
    const basePath = text(
      rule.basePath === undefined ? '/' : rule.basePath,
      `${key}.egress.rules.basePath`,
      1024,
    );
    if (
      !basePath.startsWith('/') ||
      /[\\%?#\s]/.test(basePath) ||
      basePath.includes('//') ||
      /(?:^|\/)\.{1,2}(?:\/|$)/.test(basePath)
    )
      fail(`${key}.egress.rules.basePath`);
    const allowPublicAddresses = boolean(
      rule.allowPublicAddresses,
      false,
      `${key}.egress.rules.allowPublicAddresses`,
    );
    const allowedCidrs = cidrList(
      rule.allowedCidrs,
      `${key}.egress.rules.allowedCidrs`,
    );
    const chatTokenParameter = choice(
      rule.chatTokenParameter === undefined
        ? 'max_tokens'
        : rule.chatTokenParameter,
      ['max_tokens', 'max_completion_tokens'],
      `${key}.egress.rules.chatTokenParameter`,
    );
    if (!allowPublicAddresses && !allowedCidrs.length)
      fail(`${key}.egress.rules`);
    return {
      id,
      endpointOrigin: origin.origin,
      basePath: basePath === '/' ? '/' : basePath.replace(/\/$/, ''),
      allowPublicAddresses,
      allowedCidrs,
      chatTokenParameter,
    };
  });
  let defaultRoute = null;
  if (raw.default !== undefined && raw.default !== null) {
    const source = object(
      raw.default,
      ['provider', 'model', 'baseUrl', 'accountId', 'auth', 'transport'],
      `${key}.default`,
    );
    const fields = providerFields(source, `${key}.default`);
    const authRaw = object(
      source.auth,
      ['mode', 'apiKey'],
      `${key}.default.auth`,
    );
    const mode = authMode(
      authRaw.mode,
      fields.provider,
      `${key}.default.auth.mode`,
    );
    let apiKey;
    if (mode === 'none') {
      if (authRaw.apiKey !== undefined) fail(`${key}.default.auth.apiKey`);
    } else apiKey = text(authRaw.apiKey, `${key}.default.auth.apiKey`, 8192);
    const transportRaw = object(
      source.transport === undefined ? {} : source.transport,
      ['mode', 'apiTrustProfile'],
      `${key}.default.transport`,
    );
    const transportMode = choice(
      transportRaw.mode ?? (requireProxy ? 'global_proxy' : 'direct'),
      ['direct', 'global_proxy'],
      `${key}.default.transport.mode`,
    );
    const apiTrustProfile = identifier(
      transportRaw.apiTrustProfile ?? 'public',
      `${key}.default.transport.apiTrustProfile`,
    );
    if (!Object.hasOwn(trustProfiles, apiTrustProfile))
      fail(`${key}.default.transport.apiTrustProfile`);
    if (
      enabled &&
      ((transportMode === 'global_proxy' && !proxy) ||
        (transportMode === 'direct' && requireProxy))
    )
      fail(`${key}.default.transport.mode`);
    defaultRoute = {
      ...fields,
      auth: { mode, ...(apiKey !== undefined ? { apiKey } : {}) },
      transport: { mode: transportMode, apiTrustProfile },
    };
  }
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
  const quotasRaw = object(
    raw.quotas === undefined ? {} : raw.quotas,
    ['systemDailyLimit'],
    `${key}.quotas`,
  );
  const systemDailyLimit =
    quotasRaw.systemDailyLimit === undefined ? 1 : quotasRaw.systemDailyLimit;
  if (
    !Number.isInteger(systemDailyLimit) ||
    systemDailyLimit < 1 ||
    systemDailyLimit > 1000
  )
    fail(`${key}.quotas.systemDailyLimit`);
  return freeze({
    enabled,
    encryption,
    default: defaultRoute,
    proxy,
    trustProfiles,
    egress: { requireProxy, rules },
    worker: { attemptTimeoutSeconds },
    quotas: { systemDailyLimit },
  });
}

const DISABLED_AI_SUMMARY = normalizeAiSummaryConfig();
module.exports = {
  normalizeAiSummaryConfig,
  validateProviderOverride,
  validateSavedProviderOverride,
  DISABLED_AI_SUMMARY,
};
