import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { PoolConfig, QueryConfig } from 'pg';
import { OwnedPool } from './owned-pool';
import type { AppConfig } from '../config/app-config';

import { databaseConfig } from '../../scripts/pg-client.cjs';

export const DB_OPTIONS = Symbol('DB_OPTIONS');

export function runtimeDatabaseConfig(config: AppConfig): PoolConfig {
  return databaseConfig(config.database, {
    max: 10,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 2000,
    lock_timeout: 2000,
    statement_timeout: 5000,
    query_timeout: 7000,
    idle_in_transaction_session_timeout: 10000,
  });
}

@Injectable()
export class DbService
  implements BeforeApplicationShutdown, OnApplicationShutdown
{
  readonly pool: OwnedPool;
  private readonly logger = new Logger(DbService.name);
  private stopping = false;
  private probe?: Promise<boolean>;
  private shutdown?: Promise<void>;

  constructor(@Inject(DB_OPTIONS) options: PoolConfig) {
    this.pool = new OwnedPool(options);
    this.pool.on('error', (error: Error & { code?: string }) => {
      const code = /^[A-Z0-9_]{1,32}$/.test(error?.code ?? '')
        ? error.code
        : 'CONNECTION_ERROR';
      this.logger.error(`DB_POOL_IDLE_ERROR ${code}`);
    });
  }

  async ready(): Promise<boolean> {
    if (this.stopping) return false;
    if (!this.probe) {
      this.probe = this.pool
        .query({ text: 'SELECT 1', query_timeout: 1000 } as QueryConfig & {
          query_timeout: number;
        })
        .then(
          () => true,
          () => false,
        )
        .finally(() => {
          this.probe = undefined;
        });
    }
    // Keep the actual probe coalesced until acquisition/SQL really settles.
    // A response timeout must not create a new pool waiter on every poll.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        this.probe,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 1500);
        }),
      ]);
      return result === true && !this.stopping;
    } finally {
      clearTimeout(timer);
    }
  }

  beforeApplicationShutdown() {
    if (this.stopping) return;
    this.stopping = true;
    // Start the single drain budget before Nest closes HTTP/WS. Do not await
    // here: handlers waiting for DB must be allowed to settle while it closes.
    this.shutdown = this.pool.drain(7000);
    void this.shutdown.catch(() => this.logger.error('DB_POOL_SHUTDOWN_ERROR'));
  }

  async onApplicationShutdown() {
    this.beforeApplicationShutdown();
    await this.shutdown;
  }
}
