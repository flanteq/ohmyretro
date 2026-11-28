import { commandFingerprint } from '../boards/board-command.types';
import { RateLimitError } from './rate-limiter';
import { Cron } from '@nestjs/schedule';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import * as jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthUser, AuthUserExtended, AuthUserType } from './auth.context';
import { SecuritySettings } from './security.settings';
import { avatarVersionUrl } from './avatar.util';

export type SessionHandle = {
  id: string;
  sub: string;
  expiresAt: number;
  revoked: boolean;
  generation: number;
  uncertain?: boolean;
  pending: number;
  sockets: number;
  timer?: ReturnType<typeof setTimeout>;
};
type SessionRow = {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
};
export type SessionIdentity = {
  user: AuthUserExtended;
  session: SessionHandle;
};
@Injectable()
export class SessionService implements OnModuleDestroy {
  fingerprint(operation: string, business: unknown) {
    return commandFingerprint(operation, business, this.settings.jwtSecret);
  }
  private readonly handles = new Map<string, SessionHandle>();
  private terminal: (
    session: SessionHandle,
    reason: 'logout' | 'expired' | 'revoked',
  ) => void = () => {};
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    private readonly settings: SecuritySettings,
  ) {}
  setTerminal(callback: typeof this.terminal) {
    this.terminal = callback;
  }
  onModuleDestroy() {
    for (const h of this.handles.values()) clearTimeout(h.timer);
    this.handles.clear();
  }
  private handle(id: string, sub: string, expiresAt: number) {
    let h = this.handles.get(id);
    if (!h) {
      for (const entry of this.handles.values()) this.discard(entry);
      if (this.handles.size >= 50000)
        throw new ServiceUnavailableException('AUTH_UNAVAILABLE');
      h = {
        id,
        sub,
        expiresAt,
        revoked: false,
        generation: 0,
        pending: 0,
        sockets: 0,
      };
      this.handles.set(id, h);
    }
    return h;
  }
  private discard(h: SessionHandle) {
    if ((h.revoked || h.expiresAt <= Date.now()) && !h.pending && !h.sockets) {
      clearTimeout(h.timer);
      if (this.handles.get(h.id) === h) this.handles.delete(h.id);
    }
  }
  current(h: SessionHandle | undefined) {
    if (h?.uncertain) throw new ServiceUnavailableException('AUTH_UNAVAILABLE');
    if (!h || h.revoked || h.expiresAt <= Date.now())
      throw new UnauthorizedException('AUTH_UNAUTHORIZED');
  }
  attach(h: SessionHandle, pendingReplacement = false) {
    this.current(h);
    if (
      h.sockets >=
      this.settings.limits.socketsPerSession + (pendingReplacement ? 1 : 0)
    )
      throw new RateLimitError(1000);
    h.sockets++;
    this.schedule(h);
  }
  detach(h: SessionHandle) {
    h.sockets = Math.max(0, h.sockets - 1);
    this.discard(h);
  }
  private schedule(h: SessionHandle) {
    clearTimeout(h.timer);
    if (!h.sockets || h.revoked) return;
    h.timer = setTimeout(
      () => {
        if (h.expiresAt <= Date.now()) this.end(h, 'expired');
        else this.schedule(h);
      },
      Math.max(1, Math.min(2147483647, h.expiresAt - Date.now())),
    );
    h.timer.unref?.();
  }
  private end(h: SessionHandle, reason: 'logout' | 'expired' | 'revoked') {
    if (h.revoked) return;
    h.revoked = true;
    h.generation++;
    clearTimeout(h.timer);
    this.terminal(h, reason);
  }
  async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let committing = false;
    try {
      await client.query('BEGIN');
      const value = await operation(client);
      committing = true;
      await client.query('COMMIT');
      return value;
    } catch (error) {
      if (committing && error && typeof error === 'object')
        Object.assign(error, { commitUnknown: true });
      try {
        await client.query('ROLLBACK');
      } catch {
        /* Preserve original failure. */
      }
      throw error;
    } finally {
      client.release();
    }
  }
  async issue(user: AuthUser, client: PoolClient) {
    const issued = Math.floor(Date.now() / 1000),
      expires = issued + 30 * 86400;
    const jti = randomUUID();
    const id = this.sid(jti);
    await client.query(
      'INSERT INTO auth_sessions(id,user_id,issued_at,expires_at) VALUES($1,$2,to_timestamp($3),to_timestamp($4))',
      [id, user.sub, issued, expires],
    );
    const token = jwt.sign(
      { sub: user.sub, name: user.name, type: user.type, iat: issued },
      this.settings.jwtSecret,
      { algorithm: 'HS256', expiresIn: 30 * 86400, jwtid: jti },
    );
    return { token, user, sessionId: id, expiresAt: expires * 1000 };
  }
  private sid(jti: string) {
    return createHash('sha256')
      .update('ohmyretro-session-jti-v1\0')
      .update(jti)
      .digest('hex');
  }
  async authenticate(
    token: string | undefined,
  ): Promise<SessionIdentity | null> {
    if (!token) return null;
    let claims: jwt.JwtPayload;
    try {
      const decoded = jwt.verify(token, this.settings.jwtSecret, {
        algorithms: ['HS256'],
      });
      if (typeof decoded === 'string') return null;
      claims = decoded;
      if (
        typeof claims.sub !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(claims.sub) ||
        !Number.isSafeInteger(claims.iat) ||
        !Number.isSafeInteger(claims.exp) ||
        claims.exp! <= claims.iat! ||
        (claims.jti !== undefined &&
          (typeof claims.jti !== 'string' ||
            !claims.jti ||
            claims.jti.length > 128))
      )
        return null;
    } catch {
      return null;
    }
    const id = claims.jti
      ? this.sid(claims.jti)
      : createHash('sha256')
          .update('ohmyretro-session-legacy-v1\0')
          .update(token)
          .digest('hex');
    const h = this.handle(id, claims.sub, claims.exp! * 1000);
    h.pending++;
    const generation = h.generation;
    try {
      const identity = await this.transaction(async (client) => {
        const users = await client.query<{
          id: string;
          name: string;
          type: AuthUserType;
          avatar_version: string | null;
        }>('SELECT id,name,type,avatar_version FROM users WHERE id=$1', [
          claims.sub,
        ]);
        const user = users.rows[0];
        if (!user) return null;
        await client.query(
          `INSERT INTO auth_sessions(id,user_id,issued_at,expires_at)
          SELECT $1,$2,to_timestamp($3),to_timestamp($4) FROM auth_session_transition
          WHERE singleton AND to_timestamp($3)<=cutover_at AND clock_timestamp()<adopt_until AND clock_timestamp()<to_timestamp($4)
          ON CONFLICT(id) DO NOTHING`,
          [id, user.id, claims.iat, claims.exp],
        );
        const result = await client.query<SessionRow>(
          'SELECT id,user_id,expires_at,revoked_at FROM auth_sessions WHERE id=$1 AND user_id=$2 AND expires_at>clock_timestamp()',
          [id, user.id],
        );
        const row = result.rows[0];
        if (!row || row.revoked_at) return null;
        return {
          user: {
            sub: user.id,
            name: user.name,
            type: user.type,
            avatarUrl: avatarVersionUrl(
              user.id,
              user.avatar_version,
              this.settings.config.app.basePath,
            ),
            session: h,
          },
          session: h,
        };
      });
      if (!identity) {
        this.end(h, 'revoked');
        return null;
      }
      if (generation !== h.generation || h.revoked) return null;
      h.uncertain = false;
      return identity;
    } catch {
      throw new ServiceUnavailableException('AUTH_UNAVAILABLE');
    } finally {
      h.pending--;
      this.discard(h);
    }
  }
  async lock(client: PoolClient, user: AuthUser) {
    const h = user.session;
    if (h && h.sub !== user.sub)
      throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    if (!h || h.revoked || h.expiresAt <= Date.now())
      throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    const result = await client.query<SessionRow>(
      'SELECT id,user_id,expires_at,revoked_at FROM auth_sessions WHERE id=$1 FOR SHARE',
      [h.id],
    );
    const row = result.rows[0];
    if (
      !row ||
      row.user_id !== user.sub ||
      row.revoked_at ||
      row.expires_at.getTime() <= Date.now()
    ) {
      if (h) this.end(h, 'revoked');
      throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    }
    h.uncertain = false;
    this.current(h);
  }
  async final(client: PoolClient, user: AuthUser) {
    this.current(user.session);
    const result = await client.query<{ active: boolean }>(
      'SELECT expires_at>clock_timestamp() AS active FROM auth_sessions WHERE id=$1',
      [user.session!.id],
    );
    if (!result.rows[0]?.active)
      throw new UnauthorizedException('AUTH_UNAUTHORIZED');
  }
  async read<T>(user: AuthUser, operation: (client: PoolClient) => Promise<T>) {
    return this.transaction(async (client) => {
      await this.lock(client, user);
      const value = await operation(client);
      await this.final(client, user);
      return value;
    });
  }
  @Cron('*/1 * * * *')
  async prune() {
    for (const h of this.handles.values()) this.discard(h);
    try {
      await this.pool.query(
        'DELETE FROM auth_sessions WHERE id IN (SELECT id FROM auth_sessions WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT 1000)',
      );
      await this.pool.query(
        'DELETE FROM oauth_login_attempts WHERE state_hash IN (SELECT state_hash FROM oauth_login_attempts WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT 1000)',
      );
    } catch {
      /* A later bounded pass retries; rows remain safe while the database is unavailable. */
    }
  }
  async external<T>(user: AuthUser, operation: () => Promise<T>): Promise<T> {
    let applied = false;
    let value: T;
    try {
      return await this.transaction(async (client) => {
        await this.lock(client, user);
        await this.final(client, user);
        value = await operation();
        applied = true;
        return value;
      });
    } catch (error) {
      if (applied) return value!;
      throw error;
    }
  }
  async revoke(h: SessionHandle) {
    let changed = false;
    try {
      changed = await this.transaction(async (client) => {
        const result = await client.query(
          'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id',
          [h.id, h.sub],
        );
        return !!result.rowCount;
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'commitUnknown' in error) {
        h.uncertain = true;
        const active = this.handles.get(h.id);
        if (active) active.uncertain = true;
      }
      throw new ServiceUnavailableException('AUTH_UNAVAILABLE');
    }
    const active = this.handles.get(h.id);
    if (active) this.end(active, 'logout');
    if (active !== h) this.end(h, 'logout');
    return changed;
  }
}
