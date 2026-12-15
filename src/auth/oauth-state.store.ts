import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { Pool } from 'pg';
import { createHash, randomBytes } from 'node:crypto';
import { SecuritySettings } from './security.settings';
import { SessionService } from './session.service';
import { RateLimitError } from './rate-limiter';
import * as cookie from 'cookie';
import { logicalPath } from '../config/app-path';

type OAuthRequest = Request & { oauthRedirect?: string };
export function safeAuthRedirect(value: unknown) {
  return typeof value === 'string' &&
    (/^\/(?:board|my-series)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    ) ||
      ['/myboards', '/profile', '/my-series'].includes(value))
    ? value
    : '/myboards';
}
@Injectable()
export class OAuthStateStore {
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    private readonly settings: SecuritySettings,
    private readonly sessions: SessionService,
  ) {}
  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
  private provider(req: Request) {
    const path =
      logicalPath(
        this.settings.config.app.basePath,
        req.originalUrl,
      )?.toLowerCase() ?? '';
    return path.startsWith('/api/auth/google') ? 'google' : 'github';
  }
  private name(state: string) {
    return `oauth_${this.hash(state).slice(0, 24)}`;
  }
  store(
    req: OAuthRequest,
    done: (error: Error | null, state?: string) => void,
  ) {
    void (async () => {
      const cookies = cookie.parse(req.headers.cookie || '');
      if (
        Object.keys(cookies).filter((key) => key.startsWith('oauth_')).length >=
        8
      )
        throw new RateLimitError(600000);
      const state = randomBytes(32).toString('hex'),
        browser = randomBytes(32).toString('hex');
      await this.sessions.transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(725401,4)');
        await client.query(
          'DELETE FROM oauth_login_attempts WHERE expires_at<=clock_timestamp()',
        );
        const count = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM oauth_login_attempts WHERE consumed_at IS NULL',
        );
        if (count.rows[0].count >= 10000) throw new RateLimitError(1000);
        await client.query(
          "INSERT INTO oauth_login_attempts(state_hash,browser_hash,provider,redirect_path,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+interval '10 minutes')",
          [
            this.hash(state),
            this.hash(browser),
            this.provider(req),
            safeAuthRedirect(req.query.redirect),
          ],
        );
      });
      req.res!.cookie(
        this.name(state),
        browser,
        this.settings.cookie(new Date(Date.now() + 600000)),
      );
      return state;
    })().then(
      (state) => done(null, state),
      () => done(new Error('AUTH_OAUTH_FAILED')),
    );
  }
  verify(
    req: OAuthRequest,
    state: unknown,
    done: (error: Error | null, valid?: boolean) => void,
  ) {
    void this.consume(req, state).then(
      (valid) => done(null, valid),
      () => done(new Error('AUTH_OAUTH_FAILED')),
    );
  }
  async consume(req: OAuthRequest, state: unknown) {
    if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state))
      return false;
    const name = this.name(state);
    const browser = cookie.parse(req.headers.cookie || '')[name];
    if (typeof browser !== 'string') return false;
    const result = await this.pool.query<{ redirect_path: string }>(
      `UPDATE oauth_login_attempts SET consumed_at=clock_timestamp()
      WHERE state_hash=$1 AND browser_hash=$2 AND provider=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING redirect_path`,
      [this.hash(state), this.hash(browser), this.provider(req)],
    );
    req.res!.clearCookie(name, this.settings.cookie());
    if (!result.rows[0]) return false;
    req.oauthRedirect = result.rows[0].redirect_path;
    return true;
  }
}
