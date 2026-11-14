import { OAuthStateStore } from './oauth-state.store';
import { OAuthGuard } from './oauth.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { Module } from '@nestjs/common';
import { UsersRepository } from '../users/users.repository';
import { GoogleStrategy } from './strategies/google.strategy';
import { PassportModule } from '@nestjs/passport';
import { GithubStrategy } from './strategies/github.strategy';
import { LdapStrategy } from './strategies/ldap.strategy';
import { BoardsModule } from '../boards/boards.module';

@Module({
  controllers: [AuthController],
  imports: [PassportModule.register({ session: false }), BoardsModule],
  providers: [
    AuthService,
    OAuthStateStore,
    OAuthGuard,
    UsersRepository,
    GoogleStrategy,
    GithubStrategy,
    LdapStrategy,
  ],
  exports: [AuthService],
})
export class AuthModule {}
