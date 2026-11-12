import { AuthUser } from './auth.context';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { UsersRepository } from '../users/users.repository';

@Injectable()
export class AuthService {
  private readonly jwtSecret = process.env.JWT_SECRET!;

  constructor(
    private readonly usersRepo: UsersRepository,
  ) {}

  async loginGuest(
    username: string
  ) {
    if( username == "" ){
      throw new UnauthorizedException('USERNAME_EMPTY');
    }
    const user = await this.usersRepo.createGuest(username);
    const authUser: AuthUser = {
      sub: user.sub,
      name: user.name,
      type: 'guest'
    };

    return this.issueToken(authUser);
  }

  async loginLdap(
    ldapUser: any
  ) {
    const user = await this.usersRepo.findOrCreateLdapUser(
      ldapUser,
    );
    const authUser: AuthUser = {
      sub: user.sub,
      name: user.name,
      type: 'ldap'
    };
    return this.issueToken(authUser);
  }

  async loginOAuth(oauthUser: {
    provider: 'google' | 'github';
    providerId: string;
    name: string;
  }) {
    const user = await this.usersRepo.findOrCreateOAuthUser(
      oauthUser,
    );
    const authUser: AuthUser = {
      sub: user.sub,
      name: user.name,
      type: user.type
    };
    return this.issueToken(authUser);
  }

  issueToken(
    user: AuthUser
  ) {
    const token = jwt.sign(user, this.jwtSecret, {
      expiresIn: '30d',
      jwtid: randomUUID(),
    });

    return { token, user };
  }

  verifyToken(token: string): AuthUser {
    return jwt.verify(token, this.jwtSecret) as AuthUser;
  }
}
