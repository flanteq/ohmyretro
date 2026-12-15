import { Global, Module } from '@nestjs/common';
import { SecurityModule } from '../auth/security.module';
import { AiSummaryService } from './service';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import {
  AiProfileSharingController,
  AiSummaryController,
  AiSummaryProfileController,
  NamedAiProfileController,
} from './controller';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { DISABLED_AI_SUMMARY } from '../../scripts/ai-summary-config.cjs';
import { CatalogService } from './catalog.service';
import { NativeCatalogExecutor } from './catalog.executor';
import { CATALOG_EXECUTOR } from './catalog.types';
import { AnalyticsVectorCapability } from '../ai-analytics/capability';

@Global()
@Module({
  imports: [SecurityModule],
  providers: [
    SqlClock,
    AiSummaryRepository,
    AiSummaryService,
    AnalyticsVectorCapability,
    CatalogService,
    {
      provide: CATALOG_EXECUTOR,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new NativeCatalogExecutor(config.ai?.summary ?? DISABLED_AI_SUMMARY),
    },
  ],
  controllers: [
    AiProfileSharingController,
    AiSummaryController,
    AiSummaryProfileController,
    NamedAiProfileController,
  ],
  exports: [
    SqlClock,
    AiSummaryRepository,
    AiSummaryService,
    AnalyticsVectorCapability,
  ],
})
export class AiSummaryModule {}
