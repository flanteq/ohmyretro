'use strict';
const { Pool } = require('pg');

// Fixed, disposable CI databases; never derive identifiers from user input.
const databases = [
  'retro_test',
  'retro_r1_test_20261113',
  'retro_r2_test_runtime_20261113',
  'retro_r3_test_20261113',
  'retro_create_board_test_be01a',
  'retro_r2_test_migrations_20261113',
];
async function main() {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST_ENV_REQUIRED');
  const url = new URL(process.env.CI_DATABASE_ADMIN_URL || '');
  if (
    url.hostname !== 'db' ||
    url.port !== '5432' ||
    url.pathname !== '/postgres'
  )
    throw Error('ISOLATED_CI_DATABASE_REQUIRED');
  const pool = new Pool({
    connectionString: url.href,
    connectionTimeoutMillis: 5000,
  });
  try {
    for (const database of databases) {
      const exists = await pool.query(
        'SELECT 1 FROM pg_database WHERE datname=$1',
        [database],
      );
      if (exists.rowCount) throw Error('CI_DATABASE_ALREADY_EXISTS');
      // PG16 FILE_COPY completes clone checkpoints during setup, not later teardown.
      await pool.query(`CREATE DATABASE "${database}" STRATEGY FILE_COPY`);
    }
    console.log(`Prepared ${databases.length} disposable databases`);
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error('CI_DATABASE_PREPARATION_FAILED');
  process.exitCode = 1;
});
