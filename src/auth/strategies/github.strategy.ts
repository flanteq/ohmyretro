import { OAuthStateStore } from '../oauth-state.store';
import type { OAuthProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-github2';

@Injectable()
export class GithubStrategy extends PassportStrategy(Strategy, 'github') {
  constructor(state: OAuthStateStore) {
    if (process.env.GITHUB_OAUTH !== 'true') {
      super({
        clientID: 'disabled',
        clientSecret: 'disabled',
        callbackURL: 'disabled',
      });
      return;
    }
    super({
      clientID: process.env.GITHUB_CLIENT_ID!,
      clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      callbackURL: process.env.GITHUB_CALLBACK_URL!,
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
