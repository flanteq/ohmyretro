'use strict';
const { validateConfig } = require('../app-config.cjs');
// Harness-only conversion. Production accepts structured YAML, never this URL.
function rawTestConfigForDatabase(value, options = {}) {
  const url = new URL(value);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== 'db' ||
    url.port !== '5432' ||
    !/^\/retro_[a-z0-9_]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw Error('ISOLATED_APP_CONFIG_TARGET_REQUIRED');
  return {
    version: 1,
    app: {
      basePath: options.basePath ?? '',
      publicOrigins: options.publicOrigins || [
        'http://127.0.0.1:3000',
        'http://localhost:3000',
      ],
      allowInsecureLocalhost: options.allowInsecureLocalhost ?? true,
      displayTimeZone: options.timeZone || 'UTC',
    },
    database: {
      host: url.hostname,
      port: 5432,
      name: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    },
    auth: { jwtSecret: 'isolated-test-only' },
  };
}
function testConfigForDatabase(value, options) {
  return validateConfig(rawTestConfigForDatabase(value, options));
}
module.exports = { testConfigForDatabase };
if (require.main === module) {
  const fs = require('node:fs'),
    path = require('node:path');
  const file = process.argv[2];
  if (!file || process.argv.length !== 3)
    throw Error('TEST_CONFIG_PATH_REQUIRED');
  // This is explicitly invoked CI setup, not application ENV fallback.
  const config = rawTestConfigForDatabase(process.env.CI_APP_DATABASE_URL);
  validateConfig(config);
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(directory, 'certs'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
}
