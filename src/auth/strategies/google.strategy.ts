import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { OAuthStateStore } from '../oauth-state.store';
import type { OAuthProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-google-oauth20';
import type { Request } from 'express';

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(state: OAuthStateStore, @Inject(APP_CONFIG) config: AppConfig) {
    const provider = config.auth.google;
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
      scope: ['profile', 'email'],
      passReqToCallback: true,
      store: state,
    });
  }

  validate(
    req: Request,
    accessToken: string,
    refreshToken: string,
    profile: OAuthProfile,
  ) {
    return { profile };
  }
}
