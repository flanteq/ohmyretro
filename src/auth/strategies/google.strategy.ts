import { OAuthStateStore } from '../oauth-state.store';
import type { OAuthProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-google-oauth20';
import type { Request } from 'express';

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(state: OAuthStateStore) {
    if (process.env.GOOGLE_OAUTH !== 'true') {
      super({
        clientID: 'disabled',
        clientSecret: 'disabled',
        callbackURL: 'disabled',
      });
      return;
    }
    super({
      clientID: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      callbackURL: process.env.GOOGLE_CALLBACK_URL!,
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
