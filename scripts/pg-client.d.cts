import { Client, PoolConfig } from 'pg';

export class BoundedClient extends Client {
  retireOnTimeout(error: unknown): void;
}

export function databaseConfig(
  connectionString: string | undefined,
  bounds: PoolConfig,
): PoolConfig;
