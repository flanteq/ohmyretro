import { APP_FILTER } from '@nestjs/core';
import { SecurityExceptionFilter } from './security-exception.filter';
import { Global, Module } from '@nestjs/common';
import { SecuritySettings } from './security.settings';
import { SessionService } from './session.service';
import { RateLimiter } from './rate-limiter';
import { AvatarMetadataService } from './avatar-metadata.service';
import { PreferencesController } from './preferences.controller';
import { PreferencesRepository } from './preferences.repository';
import { PreferencesService } from './preferences.service';

@Global()
@Module({
  controllers: [PreferencesController],
  providers: [
    PreferencesRepository,
    PreferencesService,
    { provide: APP_FILTER, useClass: SecurityExceptionFilter },
    SecuritySettings,
    SessionService,
    RateLimiter,
    AvatarMetadataService,
  ],
  exports: [
    PreferencesService,
    SecuritySettings,
    SessionService,
    RateLimiter,
    AvatarMetadataService,
  ],
})
export class SecurityModule {}
