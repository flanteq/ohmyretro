import { APP_FILTER } from '@nestjs/core';
import { SecurityExceptionFilter } from './security-exception.filter';
import { Global, Module } from '@nestjs/common';
import { SecuritySettings } from './security.settings';
import { SessionService } from './session.service';
import { RateLimiter } from './rate-limiter';

@Global()
@Module({
  providers: [
    { provide: APP_FILTER, useClass: SecurityExceptionFilter },
    SecuritySettings,
    SessionService,
    RateLimiter,
  ],
  exports: [SecuritySettings, SessionService, RateLimiter],
})
export class SecurityModule {}
