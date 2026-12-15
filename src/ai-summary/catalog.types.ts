import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';
import type { PersonalConnection } from './types';

export const CATALOG_EXECUTOR = Symbol('CATALOG_EXECUTOR');
export const CATALOG_CLOCK = Symbol('CATALOG_CLOCK');
export const CATALOG_LIMITS = Object.freeze({
  timeoutMs: 10000,
  pages: 5,
  pageSize: 100,
  models: 500,
  pageBytes: 1048576,
  totalBytes: 2097152,
  cursorBytes: 512,
  targetBytes: 2048,
  positiveMs: 60000,
  negativeMs: 10000,
  entries: 32,
  cacheBytes: 8388608,
  globalConcurrent: 4,
  actorPerMinute: 3,
  actors: 1024,
});
export type CatalogModel = {
  id: string;
  label?: string;
  requiresPaid?: boolean;
};
export type CatalogResult = { models: CatalogModel[]; complete: boolean };
export type CatalogReply = CatalogResult & {
  profileRevision: string;
  cached: boolean;
};
export interface CatalogExecutor {
  list(
    connection: PersonalConnection,
    credentials: { apiKey?: string; proxy?: unknown },
    signal: AbortSignal,
    embeddingPolicy?: AiSummaryConfig,
  ): Promise<CatalogResult>;
}
