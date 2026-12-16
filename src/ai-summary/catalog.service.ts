import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AnalyticsVectorCapability } from '../ai-analytics/capability';
import { createAnalyticsRouteResolvers } from '../ai-analytics/route-policy';
import type { AuthUser } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { InputError } from '../common/runtime-validation';
import { DISABLED_AI_SUMMARY } from '../../scripts/ai-summary-config.cjs';
import { AiCrypto } from './crypto';
import { AiSummaryError } from './errors';
import { AiSummaryRepository } from './repository';
import { RouteResolver } from './route';
import { savedNamedProfile } from './named-profiles';
import { supportsEmbeddingProvider } from './types';
import {
  CATALOG_CLOCK,
  CATALOG_EXECUTOR,
  CATALOG_LIMITS,
  type CatalogExecutor,
  type CatalogReply,
  type CatalogResult,
} from './catalog.types';

type Cached = {
  until: number;
  bytes: number;
  result?: CatalogResult;
  error?: 'AI_CATALOG_UNAVAILABLE';
};
export function catalogRevision(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new InputError();
}
@Injectable()
export class CatalogService {
  private readonly routes: RouteResolver;
  private readonly embeddingRoutes: RouteResolver | undefined;
  private readonly cache = new Map<string, Cached>();
  private readonly active = new Set<string>();
  private readonly rates = new Map<string, { until: number; count: number }>();
  private cacheBytes = 0;
  private readonly now: () => number;
  constructor(
    private readonly repo: AiSummaryRepository,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(CATALOG_EXECUTOR) private readonly executor: CatalogExecutor,
    @Optional() @Inject(CATALOG_CLOCK) clock?: () => number,
    @Optional()
    private readonly analyticsCapability?: AnalyticsVectorCapability,
  ) {
    this.routes = new RouteResolver(
      config,
      new AiCrypto(config.ai?.summary ?? DISABLED_AI_SUMMARY),
    );
    if (this.routes.crypto.available)
      this.embeddingRoutes = createAnalyticsRouteResolvers(config)?.embedding;
    this.now = clock ?? Date.now;
  }
  private async read<T>(
    user: AuthUser,
    operation: (db: PoolClient) => Promise<T>,
  ) {
    return this.sessions.transaction(async (db) => {
      // Set bounds before even the session SHARE lock. Network never runs here.
      await db.query("SET LOCAL lock_timeout='2s'");
      await db.query("SET LOCAL statement_timeout='5s'");
      await this.sessions.lock(db, user);
      const result = await operation(db);
      await this.sessions.final(db, user);
      return result;
    });
  }
  private snapshot(
    user: AuthUser,
    expectedRevision: string,
    profileId?: string,
  ) {
    return this.read(user, async (db) => {
      const legacy = await this.repo.profile(db, user.sub);
      const named = profileId
        ? await savedNamedProfile(db, user.sub, profileId)
        : null;
      const profile = named ?? legacy;
      if (
        (named?.profile_revision ?? profile?.revision ?? '0') !==
        expectedRevision
      )
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      const embedding = named?.type === 'embedding';
      const embeddingRoutes = this.analyticsCapability?.storageReady
        ? this.embeddingRoutes
        : undefined;
      const routes = embedding ? embeddingRoutes : this.routes;
      if (!routes?.settings.enabled) throw new AiSummaryError('AI_DISABLED');
      if (!profile?.provider_override)
        throw new AiSummaryError('AI_CATALOG_NOT_READY');
      if (
        embedding &&
        !supportsEmbeddingProvider(profile.provider_override.provider)
      )
        throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
      let saved: ReturnType<RouteResolver['personalConnection']>;
      try {
        saved = routes.personalConnection(user.sub, profile);
      } catch (error) {
        if (
          error instanceof AiSummaryError &&
          error.message === 'AI_CREDENTIAL_INVALID'
        )
          throw new AiSummaryError('AI_CATALOG_NOT_READY');
        throw error;
      }
      return {
        ...saved,
        key: routes.catalogFingerprint(user.sub, saved.connection),
        embeddingPolicy: embedding ? routes.settings : undefined,
      };
    });
  }
  private prune() {
    const now = this.now();
    for (const [key, entry] of this.cache)
      if (entry.until <= now) {
        this.cache.delete(key);
        this.cacheBytes -= entry.bytes;
      }
    for (const [key, entry] of this.rates)
      if (entry.until <= now) this.rates.delete(key);
  }
  private put(key: string, entry: Omit<Cached, 'bytes'>) {
    this.prune();
    const value = { ...entry, bytes: Buffer.byteLength(JSON.stringify(entry)) };
    const previous = this.cache.get(key);
    if (previous) {
      this.cache.delete(key);
      this.cacheBytes -= previous.bytes;
    }
    while (
      this.cache.size >= CATALOG_LIMITS.entries ||
      this.cacheBytes + value.bytes > CATALOG_LIMITS.cacheBytes
    ) {
      const oldest = [...this.cache.keys()][0];
      if (oldest === undefined) return;
      this.cacheBytes -= this.cache.get(oldest)!.bytes;
      this.cache.delete(oldest);
    }
    this.cache.set(key, value);
    this.cacheBytes += value.bytes;
  }
  private acquire(actor: string) {
    this.prune();
    const rate = this.rates.get(actor);
    if (
      this.active.has(actor) ||
      this.active.size >= CATALOG_LIMITS.globalConcurrent ||
      (rate && rate.count >= CATALOG_LIMITS.actorPerMinute) ||
      (!rate && this.rates.size >= CATALOG_LIMITS.actors)
    )
      throw new AiSummaryError('AI_CATALOG_RATE_LIMITED');
    this.rates.set(
      actor,
      rate
        ? { ...rate, count: rate.count + 1 }
        : { until: this.now() + 60000, count: 1 },
    );
    this.active.add(actor);
  }
  async list(
    user: AuthUser,
    expectedRevision: unknown,
    signal: AbortSignal,
    options: { profileId?: string; fresh?: boolean } = {},
  ): Promise<CatalogReply> {
    if (user.type === 'guest') throw new Error('GUESTS_FORBIDDEN');
    catalogRevision(expectedRevision);
    const initial = await this.snapshot(
      user,
      expectedRevision,
      options.profileId,
    );
    this.prune();
    const cached = options.fresh ? undefined : this.cache.get(initial.key);
    const final = async () => {
      const current = await this.snapshot(
        user,
        expectedRevision,
        options.profileId,
      );
      if (current.key !== initial.key)
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      if (signal.aborted) throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
    };
    if (cached) {
      await final();
      if (cached.error) throw new AiSummaryError(cached.error);
      // Return an owned copy so a consumer cannot mutate a later cache hit.
      return {
        ...structuredClone(cached.result!),
        profileRevision: expectedRevision,
        cached: true,
      };
    }
    if (signal.aborted) throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
    this.acquire(user.sub);
    try {
      let result: CatalogResult | undefined, error: unknown;
      try {
        result = await this.executor.list(
          initial.connection,
          initial.credentials,
          signal,
          initial.embeddingPolicy,
        );
      } catch (failure) {
        error = failure;
      }
      await final();
      if (error) {
        if (
          error instanceof AiSummaryError &&
          error.message === 'AI_CATALOG_UNAVAILABLE'
        )
          this.put(initial.key, {
            error: 'AI_CATALOG_UNAVAILABLE',
            until: this.now() + CATALOG_LIMITS.negativeMs,
          });
        throw error instanceof Error
          ? error
          : new AiSummaryError('AI_CATALOG_UNAVAILABLE');
      }
      if (!result) throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
      this.put(initial.key, {
        result: structuredClone(result),
        until: this.now() + CATALOG_LIMITS.positiveMs,
      });
      return { ...result, profileRevision: expectedRevision, cached: false };
    } finally {
      this.active.delete(user.sub);
    }
  }
}
