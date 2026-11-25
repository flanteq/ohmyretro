const { Client } = require('pg');
const { checkServerIdentity } = require('node:tls');

// A driver read timeout does not cancel PostgreSQL work. Retire that connection
// before the caller can return it to a pool or attempt another statement.
class BoundedClient extends Client {
  constructor(config) {
    super(config);
    // pg uses truthy defaults for these fields; false must not inherit PG*.
    if (config?.binary === false)
      this.binary = this.connectionParameters.binary = false;
    if (config?.replication === false)
      this.connectionParameters.replication = false;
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

function databaseConfig(database, bounds = {}) {
  if (
    !database ||
    typeof database !== 'object' ||
    !database.host ||
    !database.name ||
    !database.user ||
    typeof database.password !== 'string' ||
    !Number.isInteger(database.port) ||
    !database.ssl
  )
    throw new Error('CONFIG_INVALID database');
  const targetHost = database.host;
  return {
    ...bounds,
    host: database.host,
    port: database.port,
    database: database.name,
    user: database.user,
    // A callable is truthy even for an explicit empty password and bypasses pgpass.
    password: () => database.password,
    connectionString: undefined,
    ssl: database.ssl.enabled
      ? {
          rejectUnauthorized: database.ssl.rejectUnauthorized,
          ca: [...database.ssl.ca],
          // pg wraps an existing socket and omits servername for numeric IPs.
          // Always verify the configured target, never TLS's localhost fallback.
          checkServerIdentity: (_hostname, certificate) =>
            checkServerIdentity(targetHost, certificate),
        }
      : false,
    binary: false,
    replication: false,
    client_encoding: 'UTF8',
    application_name: bounds.application_name || 'ohmyretro',
    connectionTimeoutMillis: bounds.connectionTimeoutMillis ?? 2000,
    options:
      '-c search_path=public -c standard_conforming_strings=on -c TimeZone=UTC',
    Client: BoundedClient,
  };
}

module.exports = { BoundedClient, databaseConfig };
