import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { Module } from '@nestjs/common';
import { UsersRepository } from '../users/users.repository';
import { GoogleStrategy } from './strategies/google.strategy';
import { PassportModule } from '@nestjs/passport';
import { GithubStrategy } from './strategies/github.strategy';
import { LdapStrategy } from './strategies/ldap.strategy';

@Module({
  controllers: [
    AuthController
  ],
  imports: [
    PassportModule.register({ session: false }),
  ],
  providers: [
    AuthService,
    UsersRepository,
    GoogleStrategy,
    GithubStrategy,
    LdapStrategy
  ],
  exports: [
    AuthService
  ]
})
export class AuthModule {}
