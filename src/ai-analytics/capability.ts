import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import {
  ANALYTICS_VECTOR_SUPPORTED_SQL,
  loadManifest,
  verifyLedger,
  type MigrationLedgerRow,
} from '../../scripts/migrate.cjs';
import { APP_CONFIG, type AppConfig } from '../config/app-config';

export type AnalyticsVectorStatus =
  | 'disabled'
  | 'unchecked'
  | 'installed'
  | 'missing'
  | 'unavailable';

@Injectable()
export class AnalyticsVectorCapability implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalyticsVectorCapability.name);
  private vectorStatus: AnalyticsVectorStatus;
  private cacheReady = false;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject('PG_POOL') private readonly pool: Pool,
  ) {
    this.vectorStatus = config.ai?.analytics?.enabled
      ? 'unchecked'
      : 'disabled';
  }

  get status(): AnalyticsVectorStatus {
    return this.vectorStatus;
  }

  get storageReady(): boolean {
    return this.cacheReady;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.vectorStatus !== 'unchecked') return;
    try {
      const { rows } = await this.pool.query<{
        installed: boolean;
        cacheCandidate: boolean;
      }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'vector'
         ) AS installed,
         ${ANALYTICS_VECTOR_SUPPORTED_SQL}
           AND pg_catalog.to_regclass('retro_analytics.schema_migrations') IS NOT NULL
           AND pg_catalog.to_regclass('retro_analytics.card_embeddings') IS NOT NULL
           AS "cacheCandidate"`,
      );
      if (rows[0]?.installed === true) {
        this.vectorStatus = 'installed';
        if (rows[0].cacheCandidate === true) {
          this.cacheReady = await this.checkStorageLedger();
        }
        return;
      }
      this.vectorStatus = 'missing';
      this.logger.warn(
        'AI_ANALYTICS_VECTOR_MISSING: analytics is unavailable. Install the vector extension in the application database and restart.',
      );
    } catch {
      this.vectorStatus = 'unavailable';
      this.logger.warn(
        'AI_ANALYTICS_VECTOR_CHECK_FAILED: analytics is unavailable. Check access to the application database and restart.',
      );
    }
  }

  private async checkStorageLedger(): Promise<boolean> {
    try {
      const files = await loadManifest(
        resolve(__dirname, '../../migrations/analytics'),
      );
      const { rows } = await this.pool.query<MigrationLedgerRow>(
        `SELECT version,name,checksum,kind,applied_at
         FROM retro_analytics.schema_migrations ORDER BY version`,
      );
      verifyLedger(rows, files);
      if (rows.length === files.length) return true;
    } catch {
      // The base application and Summary remain available with a broken
      // optional ledger. Do not copy DB errors into the startup log.
    }
    this.logger.warn(
      'AI_ANALYTICS_STORAGE_UNAVAILABLE: check the analytics migration history before using analytics.',
    );
    return false;
  }
}
