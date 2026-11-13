const { Client } = require('pg');

// A driver read timeout does not cancel PostgreSQL work. Retire that connection
// before the caller can return it to a pool or attempt another statement.
class BoundedClient extends Client {
  constructor(config) {
    super(config);
    // Checked-out clients have no pg-pool idle listener. Their query promises
    // still report failures; this listener also handles an idle checkout dying.
    this.on('error', () => {});
  }

  retireOnTimeout(error) {
    if (error?.message === 'Query read timeout') {
      void this.end().catch(() => {});
    }
  }

  query(...args) {
    const last = args.length - 1;
    if (typeof args[last] === 'function') {
      const callback = args[last];
      args[last] = (error, result) => {
        this.retireOnTimeout(error);
        callback(error, result);
      };
      return super.query(...args);
    }
    const result = super.query(...args);
    if (result && typeof result.catch === 'function') {
      return result.catch((error) => {
        this.retireOnTimeout(error);
        throw error;
      });
    }
    return result;
  }
}

function databaseConfig(connectionString, bounds) {
  let target;
  try {
    target = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL_REQUIRED');
  }
  if (!['postgres:', 'postgresql:'].includes(target.protocol))
    throw new Error('DATABASE_URL_INVALID');
  const controlled = new Set([
    'connectiontimeoutmillis',
    'statement_timeout',
    'lock_timeout',
    'idle_in_transaction_session_timeout',
    'query_timeout',
    'options',
  ]);
  if (
    [...target.searchParams.keys()].some((key) =>
      controlled.has(key.toLowerCase()),
    )
  )
    throw new Error('DATABASE_URL_TIMEOUT_OPTIONS_UNSUPPORTED');
  return {
    connectionString,
    options: '-c search_path=public -c standard_conforming_strings=on',
    ...bounds,
    Client: BoundedClient,
  };
}

module.exports = { BoundedClient, databaseConfig };
