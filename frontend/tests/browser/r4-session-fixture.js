import 'reflect-metadata';
import pg from 'pg';
import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { testConfig, databaseFromUrl } from '../../../test/config-fixture';

// Test runner only: never imported by the client or exposed through an HTTP API.
async function withRegisteredSessions(origin, operation) {
  if (process.env.NODE_ENV !== 'test')
    throw new Error('Browser session fixtures require NODE_ENV=test');
  const database = new URL(process.env.DATABASE_URL || 'invalid:');
  if (
    !['postgres:', 'postgresql:'].includes(database.protocol) ||
    database.hostname !== 'db' ||
    database.port !== '5432' ||
    database.pathname !== '/retro_test'
  )
    throw new Error('Browser session fixtures require db:5432/retro_test');
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '3000'
  )
    throw new Error(
      'Browser session fixtures require the isolated HTTP origin',
    );

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let sessions;
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const {
        rows: [identity],
      } = await client.query(
        `SELECT current_database() AS database,
          host(inet_server_addr()) AS address, inet_server_port() AS port,
          to_regclass('public.auth_sessions') IS NOT NULL AS sessions`,
      );
      const addresses = await lookup('db', { all: true });
      if (
        identity.database !== 'retro_test' ||
        identity.port !== 5432 ||
        !identity.sessions ||
        !addresses.some(({ address }) => address === identity.address)
      )
        throw new Error(
          'Browser session fixture database identity check failed',
        );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const server = createRequire(join(process.cwd(), 'package.json'));
    const { SecuritySettings } = server('./dist/auth/security.settings.js');
    const { SessionService } = server('./dist/auth/session.service.js');
    const { UsersRepository } = server('./dist/users/users.repository.js');
    const { AuthService } = server('./dist/auth/auth.service.js');
    const settings = new SecuritySettings(
      testConfig({
        app: { publicOrigins: [origin] },
        database: databaseFromUrl(database.href),
      }),
    );
    if (!settings.allowed(origin))
      throw new Error('Browser session fixture origin is not configured');
    sessions = new SessionService(pool, settings);
    return await operation({
      pool,
      sessions,
      auth: new AuthService(new UsersRepository(pool), sessions),
    });
  } finally {
    sessions?.onModuleDestroy();
    await pool.end();
  }
}

async function install(context, origin, result) {
  await context.addCookies([
    {
      name: 'token',
      value: result.token,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  // Credentials stay in memory/cookie jar; callers only receive safe identity refs.
  return { user: result.user, sessionId: result.sessionId };
}

export async function issueExistingUserBrowserSession(context, userId, origin) {
  const result = await withRegisteredSessions(origin, ({ sessions }) =>
    sessions.transaction(async (client) => {
      const {
        rows: [user],
      } = await client.query('SELECT id, name, type FROM users WHERE id=$1', [
        userId,
      ]);
      if (!user) throw new Error('Browser session fixture user is missing');
      return sessions.issue(
        { sub: user.id, name: user.name, type: user.type },
        client,
      );
    }),
  );
  return install(context, origin, result);
}

export async function issuePhotoAccountBrowserSession(context, origin) {
  const result = await withRegisteredSessions(origin, ({ auth }) =>
    auth.loginOAuth({
      profile: {
        provider: 'google',
        id: `r4-browser-photo-${randomUUID()}`,
        displayName: 'Photo tester',
      },
    }),
  );
  return install(context, origin, result);
}
