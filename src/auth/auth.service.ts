import type { LdapIdentity, OAuthIdentity } from './identity.types';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { UsersRepository } from '../users/users.repository';
import { SessionService } from './session.service';
@Injectable()
export class AuthService {
  constructor(
    private readonly usersRepo: UsersRepository,
    private readonly sessions: SessionService,
  ) {}
  async loginGuest(username: string) {
    if (
      typeof username !== 'string' ||
      !username.trim() ||
      username.trim().length > 80
    )
      throw new UnauthorizedException('USERNAME_EMPTY');
    return this.sessions.transaction(async (client) =>
      this.sessions.issue(
        await this.usersRepo.createGuest(username.trim(), client),
        client,
      ),
    );
  }
  async loginLdap(identity: LdapIdentity) {
    return this.sessions.transaction(async (client) =>
      this.sessions.issue(
        await this.usersRepo.findOrCreateLdapUser(identity, client),
        client,
      ),
    );
  }
  async loginOAuth(identity: OAuthIdentity) {
    return this.sessions.transaction(async (client) =>
      this.sessions.issue(
        await this.usersRepo.findOrCreateOAuthUser(identity, client),
        client,
      ),
    );
  }
}
