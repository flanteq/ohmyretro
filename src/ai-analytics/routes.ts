import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth/auth.context';
import type { SessionService } from '../auth/session.service';
import type { AppConfig } from '../config/app-config';
import { localDay } from '../ai-summary/clock';
import { AiSummaryError } from '../ai-summary/errors';
import { savedNamedProfile } from '../ai-summary/named-profiles';
import {
  analyticsSharing,
  ProfileSharing,
} from '../ai-summary/profile-sharing';
import type { RouteResolver } from '../ai-summary/route';
import type { AiSummaryService } from '../ai-summary/service';
import {
  supportsEmbeddingProvider,
  type AiRouteSelection,
} from '../ai-summary/types';
import {
  AnalyticsJobError,
  type AnalyticsJob,
  type AnalyticsJobHooks,
  type AnalyticsStage,
} from './jobs';
import { createAnalyticsRouteResolvers } from './route-policy';
import { buildAnalyticsSourceSnapshot } from './source';
import { inspectAnalyticsVectorCache } from './vector-cache';

export class AnalyticsRoutes {
  private readonly routeResolvers: Record<AnalyticsStage, RouteResolver>;
  private readonly sharing: Record<AnalyticsStage, ProfileSharing>;
  private readonly personalEnabled: boolean;

  constructor(
    readonly config: AppConfig,
    private readonly summary: AiSummaryService,
    sessions: SessionService,
    private readonly routePool: Pool = summary.repo.pool,
  ) {
    const resolvers = createAnalyticsRouteResolvers(config);
    if (!resolvers) throw new AnalyticsJobError('ANALYTICS_UNAVAILABLE');
    this.personalEnabled = !!config.ai?.summary.encryption;
    this.routeResolvers = resolvers;
    this.sharing = {
      embedding: new ProfileSharing(
        summary.repo,
        sessions,
        this.routeResolvers.embedding,
      ),
      generative: new ProfileSharing(
        summary.repo,
        sessions,
        this.routeResolvers.generative,
      ),
    };
  }

  async resolve(
    db: PoolClient,
    ownerId: string,
    stage: AnalyticsStage,
    selection: AiRouteSelection,
    options: {
      secrets?: boolean;
      mode?: 'preview' | 'reserve' | 'intent' | 'recheck';
    } = {},
  ) {
    if (selection.source !== 'system' && !this.personalEnabled)
      throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
    const resolver = this.routeResolvers[stage];
    const shared =
      selection.source === 'shared'
        ? await this.sharing[stage].resolve(
            db,
            ownerId,
            analyticsSharing(stage),
            selection.grantId,
            options.mode ?? 'recheck',
          )
        : null;
    const profile =
      selection.source === 'profile'
        ? await savedNamedProfile(db, ownerId, selection.profileId)
        : (shared?.profile ?? null);
    if (profile && (profile.type !== stage || !profile.provider_override))
      throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
    const resolved = resolver.resolve(
      profile?.user_id ?? ownerId,
      profile,
      options.secrets,
    );
    if (
      stage === 'embedding' &&
      (profile
        ? !supportsEmbeddingProvider(resolved.route.provider)
        : resolved.route.provider !== 'openai-compatible')
    )
      throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
    const fingerprint = resolver.crypto.privateHmac(
      { selection, stage, route: resolved.route.fingerprint },
      'analytics-route',
    );
    return {
      ...resolved,
      route: { ...resolved.route, fingerprint },
      policy: resolver.settings,
      cache: {
        spaceKey: fingerprint,
        reuseScopeKey: resolver.crypto.privateHmac(
          { selection, ownerId },
          'analytics-reuse',
        ),
      },
      ownerLabel: shared?.profileOwnerName ?? null,
      label: profile?.name ?? null,
      remaining: shared?.remaining ?? null,
    };
  }

  private async frozen(
    db: PoolClient,
    job: AnalyticsJob,
    stage: AnalyticsStage,
    options: Parameters<AnalyticsRoutes['resolve']>[4] = {},
  ) {
    const { selection, fingerprint } = job.routes[stage];
    const route = await this.resolve(
      db,
      job.ownerId,
      stage,
      selection,
      options,
    );
    if (route.route.fingerprint !== fingerprint)
      throw new AnalyticsJobError('ANALYTICS_ROUTE_CHANGED');
    return route;
  }

  async executionRoutes(job: AnalyticsJob) {
    const db = await this.routePool.connect();
    try {
      return {
        embedding: await this.frozen(db, job, 'embedding', { secrets: true }),
        generative: await this.frozen(db, job, 'generative', { secrets: true }),
      };
    } finally {
      db.release();
    }
  }

  encryptPreview(value: unknown): string {
    return this.routeResolvers.generative.crypto.encryptPreview(value);
  }

  decryptPreview<T>(token: unknown): T {
    return this.routeResolvers.generative.crypto.decryptPreview<T>(token);
  }

  requestSharing(
    db: PoolClient,
    user: AuthUser,
    stage: AnalyticsStage,
    ownerId: string,
  ) {
    if (!this.personalEnabled)
      throw new AiSummaryError('AI_CRYPTO_UNAVAILABLE');
    return this.sharing[stage].request(
      db,
      user,
      analyticsSharing(stage),
      ownerId,
    );
  }

  async options(db: PoolClient, ownerId: string, stage: AnalyticsStage) {
    const selections: AiRouteSelection[] = [{ source: 'system' }];
    if (this.personalEnabled) {
      const { rows } = await db.query<{ id: string }>(
        'SELECT id FROM user_ai_named_profiles WHERE user_id=$1 AND type=$2 ORDER BY is_default DESC, name, id',
        [ownerId, stage],
      );
      selections.push(
        ...rows.map(({ id }) => ({
          source: 'profile' as const,
          profileId: id,
        })),
      );
      const shared = await this.sharing[stage].options(
        db,
        ownerId,
        analyticsSharing(stage),
      );
      selections.push(
        ...shared
          .filter(({ available }) => available)
          .map(({ grantId }) => ({ source: 'shared' as const, grantId })),
      );
    }
    const options: {
      selection: AiRouteSelection;
      label: string;
      ownerLabel: string | null;
      available: boolean;
    }[] = [];
    for (const selection of selections) {
      try {
        const resolved = await this.resolve(db, ownerId, stage, selection);
        options.push({
          selection,
          label: resolved.label ?? resolved.route.model,
          ownerLabel: resolved.ownerLabel,
          available: true,
        });
      } catch (error) {
        if (!(error instanceof AiSummaryError)) throw error;
      }
    }
    return options;
  }

  async remaining(
    db: PoolClient,
    ownerId: string,
    stage: AnalyticsStage,
    selection: AiRouteSelection,
    sharedRemaining: number | null,
  ) {
    if (selection.source !== 'system') return sharedRemaining;
    if (stage === 'embedding')
      return (await this.dailyEmbedding(db, ownerId)).remaining;
    const quota = await this.summary.quota.inspect(db, ownerId, 'system_daily');
    return quota.remaining ?? null;
  }

  private async needsEmbedding(
    db: PoolClient,
    job: AnalyticsJob,
    cache: {
      spaceKey: string;
      reuseScopeKey: string;
    },
  ) {
    const snapshot = await buildAnalyticsSourceSnapshot(
      db,
      job.seriesId,
      job.ownerId,
      { meetings: job.manifest },
    );
    const count = snapshot.meetings.reduce(
      (sum, meeting) => sum + meeting.cards.length,
      0,
    );
    if (count === 0) return false;
    const coverage = await inspectAnalyticsVectorCache(db, snapshot, cache);
    return coverage.cardIds.size !== count;
  }

  async dailyEmbedding(db: PoolClient, ownerId: string) {
    await this.summary.repo.quotaLock(db, ownerId);
    const now = await this.summary.repo.clock.now(db);
    const day = await localDay(db, now, this.config.app.displayTimeZone);
    const { rows } = await db.query<{ used: number }>(
      'SELECT count(*)::int AS used FROM retro_analytics.embedding_quota ' +
        "WHERE owner_id=$1 AND state<>'released' AND (local_date=$2 OR day_end>$3)",
      [ownerId, day.localDate, now],
    );
    const limit = this.config.ai!.analytics!.embedding.quotas.systemDailyLimit;
    return { day, remaining: Math.max(0, limit - rows[0].used) };
  }

  private async lockProfileOwners(db: PoolClient, job: AnalyticsJob) {
    const selected = Object.values(job.routes).map(
      ({ selection }) => selection,
    );
    const owners = new Set<string>();
    if (selected.some(({ source }) => source === 'profile'))
      owners.add(job.ownerId);
    const shared = selected.flatMap((selection) =>
      selection.source === 'shared' ? [selection.grantId] : [],
    );
    if (shared.length) {
      const { rows } = await db.query<{ ownerId: string }>(
        'SELECT profile_owner_id AS "ownerId" FROM ai_profile_sharing ' +
          'WHERE id=ANY($1::uuid[]) AND requester_id=$2 ' +
          "AND operation IN ('analytics_embedding','analytics_generative')",
        [shared, job.ownerId],
      );
      for (const { ownerId } of rows) owners.add(ownerId);
    }
    // Profile writes and grant revocation take this mutex before locking
    // grants. Take both owners in a stable order for cross-profile jobs.
    for (const ownerId of [...owners].sort())
      await this.summary.repo.profile(db, ownerId);
  }

  readonly hooks: AnalyticsJobHooks = {
    authorize: async (db, job, stage) => {
      await this.lockProfileOwners(db, job);
      await this.frozen(db, job, stage, { mode: 'intent' });
    },
    reserve: async (db, job, stage) => {
      const route = await this.frozen(db, job, stage);
      if (
        stage === 'embedding' &&
        !(await this.needsEmbedding(db, job, route.cache))
      )
        return;
      const selection = job.routes[stage].selection;
      if (selection.source === 'shared') {
        await this.frozen(db, job, stage, { mode: 'reserve' });
        await this.sharing[stage].reserve(
          db,
          analyticsSharing(stage),
          selection.grantId,
          job.id,
        );
      } else if (selection.source === 'system') {
        if (stage === 'generative') {
          await this.summary.quota.reserveAnalytics(db, job.ownerId, job.id);
        } else {
          const { day, remaining } = await this.dailyEmbedding(db, job.ownerId);
          if (!remaining) throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED');
          await db.query(
            "INSERT INTO retro_analytics.embedding_quota(job_id,proof_job_id,owner_id,local_date,day_end,state) VALUES($1,$1,$2,$3,$4,'reserved')",
            [job.id, job.ownerId, day.localDate, day.end],
          );
        }
      }
    },
    consume: async (db, job, stage) => {
      const selection = job.routes[stage].selection;
      if (selection.source === 'shared') {
        await this.sharing[stage].consume(
          db,
          analyticsSharing(stage),
          selection.grantId,
          job.id,
        );
      } else if (selection.source === 'system') {
        if (stage === 'generative') {
          await this.summary.quota.consumeAnalytics(db, job.ownerId, job.id);
        } else {
          await this.summary.repo.quotaLock(db, job.ownerId);
          const consumed = await db.query(
            "UPDATE retro_analytics.embedding_quota SET state='consumed' WHERE job_id=$1 AND state='reserved'",
            [job.id],
          );
          if (consumed.rowCount !== 1)
            throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED');
        }
      }
    },
    release: async (db, job, stage) => {
      const selection = job.routes[stage].selection;
      if (selection.source === 'shared') {
        await db.query(
          "UPDATE ai_profile_usage SET state='released' WHERE operation=$1 AND launch_id=$2 AND state='reserved'",
          [analyticsSharing(stage).operation, job.id],
        );
      } else if (selection.source === 'system') {
        if (stage === 'generative') {
          await this.summary.quota.releaseAnalytics(db, job.ownerId, job.id);
        } else {
          await this.summary.repo.quotaLock(db, job.ownerId);
          await db.query(
            "UPDATE retro_analytics.embedding_quota SET state='released' WHERE job_id=$1 AND state='reserved'",
            [job.id],
          );
        }
      }
    },
  };
}
