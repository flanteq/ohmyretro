import type { AppConfig } from './app-config.cjs';
export interface MigrationFile {
  version: number;
  name: string;
  checksum: string;
  sql: string;
}

export interface MigrationLedgerRow {
  version: number;
  name: string;
  checksum: string;
  kind: string;
  applied_at: Date | string | null;
}

export const LOCK: number[];
export function validateSql(sql: string): void;
export function loadManifest(directory: string): Promise<MigrationFile[]>;
export function verifyLedger(
  rows: MigrationLedgerRow[],
  files: Pick<MigrationFile, 'version' | 'name' | 'checksum'>[],
): void;
export function runMigrations(options: {
  config: AppConfig;
  directory?: string;
  baseline?: boolean;
  preflight?: boolean;
  log?: (message: string) => void;
}): Promise<void>;
