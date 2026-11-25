import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { OAuthStateStore } from '../oauth-state.store';
import type { OAuthProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-github2';

@Injectable()
export class GithubStrategy extends PassportStrategy(Strategy, 'github') {
  constructor(state: OAuthStateStore, @Inject(APP_CONFIG) config: AppConfig) {
    const provider = config.auth.github;
    if (!provider.enabled) {
      super({
        clientID: 'disabled',
        clientSecret: 'disabled',
        callbackURL: 'disabled',
      });
      return;
    }
    super({
      clientID: provider.clientId!,
      clientSecret: provider.clientSecret!,
      callbackURL: provider.callbackUrl!,
      scope: ['user:email'],
      passReqToCallback: true,
      store: state,
    });
  }

  validate(
    req: unknown,
    accessToken: string,
    refreshToken: string,
    profile: OAuthProfile,
  ) {
    return { profile };
  }
}
