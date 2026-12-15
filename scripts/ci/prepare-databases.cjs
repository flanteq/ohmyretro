'use strict';
const { appendFile, copyFile, mkdtemp, rm } = require('node:fs/promises');
const { isIP } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Pool } = require('pg');
const { loadManifest, runMigrations } = require('../migrate.cjs');
const { testConfigForDatabase } = require('./app-config-fixture.cjs');

// Fixed, disposable CI databases; never derive identifiers from user input.
const databases = [
  'retro_test',
  'retro_r1_test_20261113',
  'retro_r2_test_runtime_20261113',
  'retro_r3_test_20261113',
  'retro_create_board_test_be01a',
  'retro_r2_test_migrations_20261113',
];
const analyticsDatabases = [
  ['retro_analytics_controller_qa', 'full'],
  ['retro_analytics_jobs_qa', 'full'],
  ['retro_analytics_jobs_base_qa', 'base'],
  ['retro_analytics_cache_qa', 'full'],
  ['retro_analytics_distances_qa', 'full'],
  ['retro_analytics_lifecycle_qa', 'full'],
  ['retro_analytics_lifecycle_upgrade_qa', 'legacy'],
];

async function createDatabase(pool, database) {
  const exists = await pool.query(
    'SELECT 1 FROM pg_database WHERE datname=$1',
    [database],
  );
  if (exists.rowCount) throw Error('CI_DATABASE_ALREADY_EXISTS');
  // PG16 FILE_COPY completes clone checkpoints during setup, not later teardown.
  await pool.query(`CREATE DATABASE "${database}" STRATEGY FILE_COPY`);
}

async function prepareAnalyticsDatabases(admin, adminUrl) {
  const directory = resolve(__dirname, '../../migrations/analytics');
  const manifest = await loadManifest(directory);
  const legacyDirectory = await mkdtemp(join(tmpdir(), 'retro-analytics-'));
  try {
    // The upgrade suite starts from the two migrations before topic review.
    for (const { name } of manifest.slice(0, 2)) {
      await copyFile(join(directory, name), join(legacyDirectory, name));
    }

    for (const [database, schema] of analyticsDatabases) {
      await createDatabase(admin, database);
      const url = new URL(adminUrl);
      url.pathname = `/${database}`;
      const config = testConfigForDatabase(url.href);
      await runMigrations({ config });
      if (schema === 'base') continue;

      const pool = new Pool({
        connectionString: url.href,
        connectionTimeoutMillis: 5000,
      });
      try {
        await pool.query('CREATE EXTENSION vector WITH SCHEMA public');
      } finally {
        await pool.end();
      }
      await runMigrations({
        config,
        analytics: true,
        directory: schema === 'legacy' ? legacyDirectory : directory,
      });
    }
  } finally {
    await rm(legacyDirectory, { recursive: true, force: true });
  }
}

async function main() {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST_ENV_REQUIRED');
  const url = new URL(process.env.CI_DATABASE_ADMIN_URL || '');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== 'db' ||
    url.port !== '5432' ||
    url.pathname !== '/postgres' ||
    url.search ||
    url.hash
  )
    throw Error('ISOLATED_CI_DATABASE_REQUIRED');
  const pool = new Pool({
    connectionString: url.href,
    connectionTimeoutMillis: 5000,
  });
  try {
    const {
      rows: [{ ip, system }],
    } = await pool.query(`
      SELECT host(inet_server_addr()) AS ip,
             system_identifier::text AS system
      FROM pg_control_system()
      WHERE current_database() = 'postgres'
        AND current_setting('server_version_num')::integer / 10000 = 16
    `);
    if (!isIP(ip) || !/^\d+$/.test(system))
      throw Error('ISOLATED_CI_DATABASE_REQUIRED');
    for (const database of databases) {
      await createDatabase(pool, database);
    }
    await prepareAnalyticsDatabases(pool, url);
    if (process.env.GITHUB_ENV) {
      await appendFile(
        process.env.GITHUB_ENV,
        `ANALYTICS_LIFECYCLE_QA_IP=${ip}\nANALYTICS_LIFECYCLE_QA_SYSTEM=${system}\n`,
      );
    }
    console.log(
      `Prepared ${databases.length + analyticsDatabases.length} disposable databases`,
    );
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error('CI_DATABASE_PREPARATION_FAILED');
  process.exitCode = 1;
});
