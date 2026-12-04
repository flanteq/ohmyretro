import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  DEFAULT_PALETTE,
  DEFAULT_VISUAL_STYLE,
  type Preferences,
} from './preferences.types';

export type StoredPreferences = Omit<Preferences, 'palette' | 'visualStyle'> & {
  palette: string;
  visualStyle: string;
};

const SELECT =
  'revision::text,palette,display_time_zone AS "timeZone",visual_style AS "visualStyle"';
@Injectable()
export class PreferencesRepository {
  async get(db: PoolClient, sub: string): Promise<StoredPreferences> {
    const result = await db.query<StoredPreferences>(
      `SELECT ${SELECT} FROM user_preferences WHERE user_id=$1`,
      [sub],
    );
    return (
      result.rows[0] ?? {
        revision: '0',
        palette: DEFAULT_PALETTE,
        timeZone: 'auto',
        visualStyle: DEFAULT_VISUAL_STYLE,
      }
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
    value: StoredPreferences,
  ): Promise<StoredPreferences> {
    const result = await db.query<StoredPreferences>(
      `INSERT INTO user_preferences(user_id,palette,display_time_zone,visual_style,revision)
       VALUES($1,$2,$3,$4,1) ON CONFLICT(user_id) DO UPDATE
       SET palette=EXCLUDED.palette,display_time_zone=EXCLUDED.display_time_zone,visual_style=EXCLUDED.visual_style,
           revision=user_preferences.revision+1 RETURNING ${SELECT}`,
      [sub, value.palette, value.timeZone, value.visualStyle],
    );
    return result.rows[0];
  }
}
