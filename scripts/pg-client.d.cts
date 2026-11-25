import { Client, PoolConfig } from 'pg';
import type { DatabaseConfig } from './app-config.cjs';

export class BoundedClient extends Client {
  retireOnTimeout(error: unknown): void;
}

export function databaseConfig(
  database: DatabaseConfig,
  bounds: PoolConfig,
): PoolConfig;
