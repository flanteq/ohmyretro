import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

@Injectable()
export class UsersRepository {
  constructor(
    @Inject('PG_POOL') private pool: Pool
  ) {}

  async createGuest(
    name: string
  ) {
    const id = randomUUID();
    await this.pool.query(
      `
      INSERT INTO users (id, name, type)
      VALUES ($1, $2, 'guest')
      `,
      [id, name],
    );
    return { sub: id, name, type: 'guest' };
  }

  async findOrCreateLdapUser(
    ldapUser: any
  ) {
    const externalId = ldapUser.profile.sAMAccountName || ldapUser.profile.uid;
    const { rows } = await this.pool.query(
      `
      SELECT id, name FROM users
      WHERE external_id = $1 AND type = 'ldap'
      `,
      [externalId],
    );

    if (rows.length > 0) {
      return { sub: rows[0].id, name: rows[0].name, type: 'ldap' };
    }

    const id = randomUUID();
    await this.pool.query(
      `
      INSERT INTO users (id, name, type, external_id)
      VALUES ($1, $2, 'ldap', $3)
      `,
      [id, ldapUser.profile.displayName, externalId],
    );

    return { sub: id, name: ldapUser.profile.displayName, type: 'ldap' };
  }

  async getUsersByBoard(
    boardId: string,
  ) {
    const { rows } = await this.pool.query(
      `
      SELECT DISTINCT
        u.id,
        u.name
      FROM users u
      WHERE u.id IN (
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
        SELECT user_id FROM board_members WHERE board_id = $1
      );
      `,
      [boardId]
    );
    if(!rows) return [];
    return rows;
  }

  async findOrCreateOAuthUser(oauthUser: any) {
    const { rows } = await this.pool.query(
      `
      SELECT id, name
      FROM users
      WHERE external_id = $1 AND type = $2
      `,
      [ oauthUser.profile.id, oauthUser.profile.provider ]
    );

    if ( rows.length > 0){
      return { sub: rows[0].id, name: rows[0].name, type: oauthUser.profile.provider };
    }

    const id = randomUUID();
    const name = oauthUser.profile.displayName || oauthUser.profile.username;
    await this.pool.query(
      `
      INSERT INTO users (id, name, type, external_id)
      VALUES ($1, $2, $3, $4)
      `,
      [id, name, oauthUser.profile.provider, oauthUser.profile.id],
    );

    return { sub: id, name: name, type: oauthUser.profile.provider };
  }
}
