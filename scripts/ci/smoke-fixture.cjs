'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { isIPv4 } = require('node:net');

const database = {
  host: 'db',
  name: 'retro_image_test',
  user: 'postgres',
  password: 'isolated-image-smoke',
};
const jwtSecret = 'isolated-image-smoke-not-a-production-secret';

function config(basePath, publicOrigin, proxySubnet, upstreamIp) {
  assert.match(publicOrigin, /^https:\/\/127\.0\.0\.1:\d+$/);
  if (upstreamIp) assert.ok(isIPv4(upstreamIp));
  const endpointOrigin = 'https://upstream:8443';
  return {
    version: 1,
    app: {
      basePath,
      publicOrigins: [publicOrigin],
      trustedProxyCidrs: [proxySubnet],
    },
    database,
    auth: { jwtSecret },
    ...(upstreamIp && {
      ai: {
        summary: {
          enabled: true,
          encryption: {
            activeKeyId: 'smoke',
            keys: { smoke: Buffer.alloc(32, 7).toString('base64') },
            identityKey: Buffer.alloc(32, 9).toString('base64'),
          },
          default: {
            provider: 'openai-compatible',
            model: 'release-smoke-model',
            baseUrl: endpointOrigin + '/v1',
            auth: { mode: 'bearer', apiKey: 'isolated-image-smoke-ai' },
            transport: { mode: 'direct', apiTrustProfile: 'fixture' },
          },
          trustProfiles: { fixture: { caFile: 'upstream.crt' } },
          egress: {
            rules: [
              {
                id: 'release-smoke',
                endpointOrigin,
                basePath: '/v1',
                allowedCidrs: [upstreamIp + '/32'],
              },
            ],
          },
          worker: { attemptTimeoutSeconds: 10 },
        },
      },
    }),
  };
}

async function seed(mode, boardId) {
  require('reflect-metadata');
  const { loadConfig } = require('/app/scripts/app-config.cjs');
  const { databaseConfig } = require('/app/scripts/pg-client.cjs');
  const { SessionService } = require('/app/dist/auth/session.service.js');
  const { SecuritySettings } = require('/app/dist/auth/security.settings.js');
  const { Pool } = require('pg');
  const settings = loadConfig();
  for (const [field, value] of Object.entries(database))
    assert.ok(
      settings.database[field] === value,
      'Expected synthetic database',
    );
  assert.ok(settings.auth.jwtSecret === jwtSecret, 'Expected synthetic config');

  const db = new Pool(databaseConfig(settings.database));
  const sessions = new SessionService(db, new SecuritySettings(settings));
  try {
    if (mode === 'actor') {
      const owner = { sub: randomUUID(), type: 'local', name: 'Release smoke' };
      const session = await sessions.transaction(async (client) => {
        await client.query(
          'INSERT INTO users (id,name,type) VALUES ($1,$2,$3)',
          [owner.sub, owner.name, owner.type],
        );
        return sessions.issue(owner, client);
      });
      console.log(JSON.stringify(session));
      return;
    }

    assert.equal(mode, 'close');
    await sessions.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO column_cards (column_id, author_id, text)
         SELECT col.id, u.id, 'Synthetic release smoke card'
           FROM board_columns col CROSS JOIN users u
          WHERE col.board_id = $1 AND u.name = 'Release smoke' AND u.type = 'local'
          ORDER BY col.position LIMIT 1`,
        [boardId],
      );
      assert.equal(inserted.rowCount, 1);
      const closed = await client.query(
        `UPDATE boards SET phase = 'closed'
          WHERE id = $1 AND name = 'Release smoke board'`,
        [boardId],
      );
      assert.equal(closed.rowCount, 1);
    });
  } finally {
    sessions.onModuleDestroy();
    await db.end();
  }
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'config') console.log(JSON.stringify(config(...args)));
else
  seed(mode, ...args).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
