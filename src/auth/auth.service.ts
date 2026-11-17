import { text } from '../common/runtime-validation';
import type { LdapIdentity, OAuthIdentity } from './identity.types';
import { Injectable } from '@nestjs/common';
import { UsersRepository } from '../users/users.repository';
import { SessionService } from './session.service';
@Injectable()
export class AuthService {
  constructor(
    private readonly usersRepo: UsersRepository,
    private readonly sessions: SessionService,
  ) {}
  async loginGuest(username: string) {
    text(username, 'username', 80, 'USERNAME_EMPTY', 'USERNAME_EMPTY', true);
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
