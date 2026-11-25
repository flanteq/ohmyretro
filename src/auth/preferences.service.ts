import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import type { AuthUser } from './auth.context';
import { PreferencesRepository } from './preferences.repository';
import { SessionService } from './session.service';
import type {
  Preferences,
  PreferencesPatch,
  PreferencesState,
} from './preferences.types';

@Injectable()
export class PreferencesService {
  constructor(
    private readonly repository: PreferencesRepository,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private state(value: Preferences, deviceZone?: string): PreferencesState {
    const applicationTimeZone = this.config.app.displayTimeZone || 'UTC';
    return {
      ...value,
      effectiveTimeZone:
        value.timeZone === 'auto'
          ? deviceZone || applicationTimeZone
          : value.timeZone || applicationTimeZone,
      applicationTimeZone,
    };
  }

  async resolve(db: PoolClient, user: AuthUser, deviceZone?: string) {
    return this.state(await this.repository.get(db, user.sub), deviceZone);
  }

  get(user: AuthUser, deviceZone?: string) {
    return this.sessions.read(user, (db) => this.resolve(db, user, deviceZone));
  }

  patch(user: AuthUser, input: PreferencesPatch, deviceZone?: string) {
    return this.sessions.read(user, async (db) => {
      await this.repository.lock(db, user.sub);
      const current = await this.repository.get(db, user.sub);
      if (current.revision !== input.expectedRevision)
        throw new Error('PREFERENCES_VERSION_CONFLICT');
      const next = { ...current, ...input.patch };
      if (
        next.palette === current.palette &&
        next.timeZone === current.timeZone
      )
        return this.state(current, deviceZone);
      return this.state(
        await this.repository.save(db, user.sub, next),
        deviceZone,
      );
    });
  }
}
