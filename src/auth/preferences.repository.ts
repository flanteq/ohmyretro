import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Preferences } from './preferences.types';

const SELECT = 'revision::text,palette,display_time_zone AS "timeZone"';
@Injectable()
export class PreferencesRepository {
  async get(db: PoolClient, sub: string): Promise<Preferences> {
    const result = await db.query<Preferences>(
      `SELECT ${SELECT} FROM user_preferences WHERE user_id=$1`,
      [sub],
    );
    return (
      result.rows[0] ?? { revision: '0', palette: 'default', timeZone: 'auto' }
    );
  }

  async lock(db: PoolClient, sub: string) {
    // Serialize absent rows too, without materializing a row for a no-op PATCH.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `preferences:${sub}`,
    ]);
  }

  async save(
    db: PoolClient,
    sub: string,
    value: Preferences,
  ): Promise<Preferences> {
    const result = await db.query<Preferences>(
      `INSERT INTO user_preferences(user_id,palette,display_time_zone,revision)
       VALUES($1,$2,$3,1) ON CONFLICT(user_id) DO UPDATE
       SET palette=EXCLUDED.palette,display_time_zone=EXCLUDED.display_time_zone,
           revision=user_preferences.revision+1 RETURNING ${SELECT}`,
      [sub, value.palette, value.timeZone],
    );
    return result.rows[0];
  }
}
