import {
  Injectable,
  Inject,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { Pool, PoolClient } from 'pg';
import type { LdapIdentity, OAuthIdentity } from '../auth/identity.types';
import type { AuthUser } from '../auth/auth.context';
import { randomUUID } from 'node:crypto';
import { avatarVersionUrl } from '../auth/avatar.util';

@Injectable()
export class UsersRepository {
  constructor(
    @Inject('PG_POOL') private pool: Pool,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}

  async createGuest(name: string, client?: PoolClient): Promise<AuthUser> {
    const id = randomUUID();
    await (client ?? this.pool).query(
      `
      INSERT INTO users (id, name, type)
      VALUES ($1, $2, 'guest')
      `,
      [id, name],
    );
    return { sub: id, name, type: 'guest' };
  }

  async findOrCreateLdapUser(
    identity: LdapIdentity,
    client?: PoolClient,
  ): Promise<AuthUser> {
    const id = identity.profile.sAMAccountName || identity.profile.uid;
    return this.external(
      'ldap',
      id,
      identity.profile.displayName || identity.profile.cn,
      client,
    );
  }

  private async external(
    type: 'ldap' | 'google' | 'github',
    externalId: unknown,
    name: unknown,
    client?: PoolClient,
  ): Promise<AuthUser> {
    if (
      typeof externalId !== 'string' ||
      !externalId.trim() ||
      externalId.length > 512 ||
      typeof name !== 'string' ||
      !name.trim()
    )
      throw new UnauthorizedException('AUTH_IDENTITY_INVALID');
    const db = client ?? this.pool;
    const { rows } = await db.query<{
      id: string;
      name: string;
      avatar_version: string | null;
    }>(
      `INSERT INTO users(id,name,type,external_id) VALUES($1,$2,$3,$4)
      ON CONFLICT(type,external_id) WHERE type IN ('google','github','ldap') DO UPDATE SET external_id=EXCLUDED.external_id RETURNING id,name,avatar_version`,
      [randomUUID(), name.trim().slice(0, 200), type, externalId],
    );
    return {
      sub: rows[0].id,
      name: rows[0].name,
      type,
      avatarVersion: rows[0].avatar_version,
    };
  }

  async getUsersByBoard(
    boardId: string,
    client?: PoolClient,
    onlineIds: string[] = [],
    anonymous = false,
  ) {
    const { rows } = await (client ?? this.pool).query<{
      id: string;
      name: string;
      avatar_version: string | null;
    }>(
      `
      SELECT DISTINCT
        u.id,
        u.name,
        u.avatar_version
      FROM users u
      WHERE (NOT $3::boolean AND u.id IN (
        SELECT author_id FROM column_cards WHERE column_id IN (
          SELECT id FROM board_columns WHERE board_id = $1
        )
        UNION
        SELECT author_id FROM card_comments WHERE card_id IN (
          SELECT c.id
          FROM column_cards c
          JOIN board_columns bc ON bc.id = c.column_id
          WHERE bc.board_id = $1
        )
        UNION
        SELECT author_id FROM card_likes WHERE card_id IN (
          SELECT c.id
          FROM column_cards c
          JOIN board_columns bc ON bc.id = c.column_id
          WHERE bc.board_id = $1
        )
        UNION
        SELECT user_id FROM board_members WHERE board_id = $1 AND role IS NOT NULL
      )) OR ($3::boolean AND u.id IN (
        SELECT user_id FROM board_admissions WHERE board_id=$1
        UNION SELECT user_id FROM board_members WHERE board_id=$1
      )) OR u.id = ANY($2::uuid[]);
      `,
      [boardId, onlineIds, anonymous],
    );
    if (!rows) return [];
    return rows.map(({ id, name, avatar_version }) => ({
      id,
      name,
      avatarUrl: avatarVersionUrl(
        id,
        avatar_version,
        this.config?.app.basePath ?? '',
      ),
    }));
  }

  async findOrCreateOAuthUser(
    identity: OAuthIdentity,
    client?: PoolClient,
  ): Promise<AuthUser> {
    const profile = identity.profile;
    if (!['google', 'github'].includes(profile.provider))
      throw new UnauthorizedException('AUTH_IDENTITY_INVALID');
    return this.external(
      profile.provider,
      profile.id,
      profile.displayName || profile.username,
      client,
    );
  }
}
