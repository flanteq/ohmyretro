const { databaseConfig } = require('./pg-client.cjs');

// Keep these in order with the standalone restore coordinator. Its SQL writer
// also owns the second lock until its transaction finishes or rolls back.
const NAMESPACE = 1464689231;
const RESTORE_LOCKS = [210009, 210010];

async function acquireRuntimeLease(config) {
  const options = databaseConfig(config.database, {
    application_name: 'ohmyretro-runtime-lease',
    query_timeout: 5000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  });
  const client = new options.Client(options);
  let closing = false;
  const release = async () => {
    closing = true;
    await client.end().catch(() => {});
  };
  const lost = () => {
    if (closing) return;
    // Continuing after losing the shared lock would allow writes during restore.
    console.error('RUNTIME_RESTORE_LEASE_LOST');
    process.exit(1);
  };
  try {
    await client.connect();
    for (const key of RESTORE_LOCKS) {
      const {
        rows: [{ acquired }],
      } = await client.query(
        'SELECT pg_try_advisory_lock_shared($1,$2) AS acquired',
        [NAMESPACE, key],
      );
      if (!acquired) throw new Error('RUNTIME_RESTORE_IN_PROGRESS');
    }
    client.on('error', lost);
    client.on('end', lost);
    return release;
  } catch (error) {
    await release();
    throw error;
  }
}

module.exports = { acquireRuntimeLease, NAMESPACE, RESTORE_LOCKS };
