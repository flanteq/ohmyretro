import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth/auth.context';
import type { SessionService } from '../auth/session.service';
import { InputError, object, text, uuid } from '../common/runtime-validation';
import { validateSavedProviderOverride } from '../../scripts/ai-summary-config.cjs';
import { AiSummaryError } from './errors';
import type { AiSummaryRepository } from './repository';
import { profileAad, type RouteResolver } from './route';
import { transportPolicy } from './transport-policy';
import {
  OPENAI_ENDPOINT,
  supportsEmbeddingProvider,
  type AiProfileType,
  type AiRouteSelection,
  type ProfileRow,
} from './types';

const MAX_PROFILES = 30;
const DEFAULT_NAME = 'Personal AI';
const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1';

function uiProvider(route: NonNullable<ProfileRow['provider_override']>) {
  return route.provider === 'openai-compatible' &&
    route.baseUrl === OPENAI_ENDPOINT &&
    route.authMode === 'bearer'
    ? 'openai'
    : route.provider;
}

export function assertProfileKeyCanBeKept(
  old: ProfileRow | null,
  route: ProfileRow['provider_override'],
) {
  if (
    old?.secret_envelope &&
    old.provider_override &&
    route &&
    uiProvider(old.provider_override) !== uiProvider(route)
  )
    throw new AiSummaryError('AI_PROFILE_KEY_CHANGE_REQUIRED');
}

type NamedProfile = ProfileRow & {
  id: string;
  name: string;
  type: AiProfileType;
  profile_revision: string;
  is_default: boolean;
  legacy: boolean;
  provider_override: NonNullable<ProfileRow['provider_override']>;
};

const SELECT = `SELECT n.id,n.name,n.type,n.user_id,n.is_default,n.legacy,n.revision AS profile_revision,
  CASE WHEN n.legacy THEN p.revision ELSE n.route_revision END AS revision,
  CASE WHEN n.legacy THEN p.provider_override ELSE n.provider_override END AS provider_override,
  CASE WHEN n.legacy THEN p.transport_mode ELSE n.transport_mode END AS transport_mode,
  CASE WHEN n.legacy THEN p.credential_generation ELSE n.credential_generation END AS credential_generation,
  CASE WHEN n.legacy THEN p.secret_envelope ELSE n.secret_envelope END AS secret_envelope,
  CASE WHEN NOT n.legacy THEN n.id END AS profile_id FROM user_ai_named_profiles n
  LEFT JOIN user_ai_profiles p ON p.user_id=n.user_id
  WHERE n.user_id=$1 AND (NOT n.legacy OR p.provider_override IS NOT NULL)`;

function fields(
  value: unknown,
  allowed: string[],
): asserts value is Record<string, unknown> {
  object(value);
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new InputError();
}

export function profileVersion(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new InputError();
}

export function routeSelection(value: unknown): AiRouteSelection | undefined {
  if (value === undefined) return undefined;
  fields(value, ['source', 'profileId', 'grantId']);
  if (value.source === 'system' && Object.keys(value).length === 1)
    return { source: 'system' };
  if (value.source === 'profile' && !Object.hasOwn(value, 'grantId')) {
    const profileId = value.profileId;
    if (typeof profileId !== 'string') throw new InputError();
    return { source: 'profile', profileId: namedProfileId(profileId) };
  }
  if (value.source === 'shared' && !Object.hasOwn(value, 'profileId')) {
    const grantId = value.grantId;
    if (typeof grantId !== 'string') throw new InputError();
    uuid(grantId, 'grantId');
    return { source: 'shared', grantId: grantId.toLowerCase() };
  }
  throw new InputError();
}
export function namedProfileId(value: string) {
  uuid(value, 'profileId');
  return value.toLowerCase();
}

export async function savedNamedProfile(
  db: PoolClient,
  userId: string,
  id: string,
) {
  const row = (
    await db.query<NamedProfile>(`${SELECT} AND n.id=$2`, [userId, id])
  ).rows[0];
  if (!row) throw new AiSummaryError('AI_PROFILE_NOT_FOUND');
  return row;
}

function requirePersonalProfileUser(user: AuthUser) {
  if (user.type === 'guest') throw new Error('GUESTS_FORBIDDEN');
}

export class NamedProfiles {
  constructor(
    private readonly repo: AiSummaryRepository,
    private readonly sessions: SessionService,
    private readonly routes: RouteResolver,
    private readonly analyticsRoutes: (
      type: AiProfileType,
    ) => RouteResolver | null = () => null,
  ) {}

  private dto(profile: NamedProfile) {
    const route = profile.provider_override;
    const { model, baseUrl, accountId, authMode } = route;
    const analytics = this.analyticsRoutes(profile.type)?.personalReadiness(
      profile.user_id,
      profile,
    );
    const analyticsReadiness =
      analytics && profile.type === 'generative'
        ? { ...analytics, canDiscoverModels: false }
        : (analytics ?? null);
    return {
      id: profile.id,
      name: profile.name,
      type: profile.type,
      revision: profile.profile_revision,
      routeRevision: profile.revision,
      isDefault: profile.is_default,
      route: {
        provider: uiProvider(route),
        ...(model === undefined ? {} : { model }),
        baseUrl,
        ...(accountId === undefined ? {} : { accountId }),
        authMode,
      },
      transportMode: profile.transport_mode,
      keyConfigured: !!profile.secret_envelope,
      personalReadiness:
        profile.type === 'embedding'
          ? analyticsReadiness
          : this.routes.personalReadiness(profile.user_id, profile),
      analyticsReadiness,
    };
  }

  async list(db: PoolClient, userId: string, type?: AiProfileType) {
    const { rows } = await db.query<NamedProfile>(
      `${SELECT} AND ($2::text IS NULL OR n.type=$2) ORDER BY n.type,n.is_default DESC,n.name,n.id`,
      [userId, type ?? null],
    );
    return rows.map((row) => this.dto(row));
  }

  read(user: AuthUser) {
    requirePersonalProfileUser(user);
    return this.sessions.read(user, async (db) => {
      const embedding = this.analyticsRoutes('embedding');
      const generative = this.analyticsRoutes('generative');
      const summaryModes = this.routes.modes();
      return {
        profiles: await this.list(
          db,
          user.sub,
          embedding ? undefined : 'generative',
        ),
        allowedTransportModes: summaryModes,
        cryptoAvailable: this.routes.crypto.available,
        globalEnabled: this.routes.settings.enabled,
        embeddingEnabled: !!embedding,
        embeddingAllowedTransportModes: embedding?.modes() ?? [],
        generativeEnabled: this.routes.settings.enabled || !!generative,
        generativeAllowedTransportModes: [
          ...new Set([
            ...(this.routes.settings.enabled ? summaryModes : []),
            ...(generative?.modes() ?? []),
          ]),
        ],
      };
    });
  }

  private assertProfileEgress(
    type: AiProfileType,
    route: NonNullable<ProfileRow['provider_override']>,
    transportMode: ProfileRow['transport_mode'],
    analytics: RouteResolver | null,
  ) {
    const assertEgress = (resolver: RouteResolver) => {
      if (!resolver.modes().includes(transportMode))
        throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
      resolver.assertEndpoint(route.baseUrl);
      if (resolver === analytics)
        transportPolicy(
          resolver.settings,
          { ...route, transportMode, apiTrustProfile: 'public' },
          new URL(route.baseUrl),
        );
    };
    if (type === 'embedding' || (analytics && !this.routes.settings.enabled)) {
      if (!analytics) throw new AiSummaryError('AI_DISABLED');
      return assertEgress(analytics);
    }
    try {
      assertEgress(this.routes);
    } catch (summaryError) {
      if (!analytics || !(summaryError instanceof AiSummaryError))
        throw summaryError;
      try {
        assertEgress(analytics);
      } catch (analyticsError) {
        if (!(analyticsError instanceof AiSummaryError)) throw analyticsError;
        throw summaryError;
      }
    }
  }

  private decodeRoute(
    value: unknown,
    mode: unknown,
    previous: ProfileRow['provider_override'],
    type: AiProfileType,
  ): {
    route: NonNullable<ProfileRow['provider_override']>;
    mode: ProfileRow['transport_mode'];
  } {
    fields(value, ['provider', 'model', 'baseUrl', 'accountId', 'authMode']);
    let input = value;
    if (value.provider === 'openai' || value.provider === 'anthropic') {
      const baseUrl =
        value.provider === 'openai'
          ? OPENAI_ENDPOINT
          : previous?.provider === 'anthropic'
            ? previous.baseUrl
            : ANTHROPIC_ENDPOINT;
      if (value.baseUrl !== undefined && value.baseUrl !== baseUrl)
        throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
      if (value.provider === 'openai' && value.authMode !== 'bearer')
        throw new InputError();
      input = {
        ...value,
        provider:
          value.provider === 'openai' ? 'openai-compatible' : value.provider,
        baseUrl,
      };
    }
    let route: NonNullable<ProfileRow['provider_override']>;
    try {
      route = validateSavedProviderOverride(input, type);
    } catch {
      throw new InputError();
    }
    if (mode !== 'direct' && mode !== 'global_proxy') throw new InputError();
    return { route, mode };
  }

  private credentials(
    old: ProfileRow | null,
    route: NonNullable<ProfileRow['provider_override']>,
    id: string | undefined,
    userId: string,
    key: unknown,
  ) {
    fields(key, ['operation', 'value']);
    let generation = old?.credential_generation ?? '0';
    const existing = old?.secret_envelope ?? null;
    if (key.operation === 'replace') {
      if (typeof key.value !== 'string') throw new InputError();
      if (!key.value.trim()) {
        if (route.authMode !== 'none')
          throw new AiSummaryError('AI_PROFILE_KEY_REQUIRED');
        throw new InputError();
      }
      if (
        [...key.value].some(
          (character) =>
            character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ) ||
        Buffer.byteLength(key.value) > 8192
      )
        throw new InputError();
      if (existing) {
        try {
          const previous = Buffer.from(
            this.routes.crypto.open<{ apiKey: string }>(
              existing,
              profileAad(userId, generation, id),
            ).apiKey,
          );
          const next = Buffer.from(key.value);
          if (
            previous.length === next.length &&
            timingSafeEqual(previous, next)
          )
            return { generation, envelope: existing, changed: false };
        } catch (error) {
          if (
            !(error instanceof Error) ||
            error.message !== 'AI_CREDENTIAL_INVALID'
          )
            throw error;
        }
      }
      generation = (BigInt(generation) + 1n).toString();
      return {
        generation,
        envelope: this.routes.crypto.seal(
          { apiKey: key.value },
          profileAad(userId, generation, id),
        ),
        changed: true,
      };
    }
    if (key.value !== undefined) throw new InputError();
    if (key.operation === 'keep' && old) {
      assertProfileKeyCanBeKept(old, route);
      return { generation, envelope: existing, changed: false };
    }
    if (key.operation !== 'remove') throw new InputError();
    return {
      generation: existing ? (BigInt(generation) + 1n).toString() : generation,
      envelope: null,
      changed: !!existing,
    };
  }

  async syncLegacy(db: PoolClient, profile: ProfileRow) {
    if (!profile.provider_override) {
      await db.query(
        'DELETE FROM user_ai_named_profiles WHERE user_id=$1 AND legacy',
        [profile.user_id],
      );
      return;
    }
    await db.query(
      `INSERT INTO user_ai_named_profiles(user_id,name,type,is_default,legacy)
      SELECT $1::uuid,$2,'generative',NOT EXISTS(SELECT 1 FROM user_ai_named_profiles WHERE user_id=$1 AND type='generative'),true
      ON CONFLICT (user_id) WHERE legacy DO UPDATE SET revision=user_ai_named_profiles.revision+1`,
      [profile.user_id, DEFAULT_NAME],
    );
  }

  private async clearOtherDefault(db: PoolClient, profile: NamedProfile) {
    await db.query(
      'UPDATE user_ai_named_profiles SET is_default=false,revision=revision+1 WHERE user_id=$1 AND type=$2 AND is_default AND id<>$3',
      [profile.user_id, profile.type, profile.id],
    );
  }

  write(user: AuthUser, raw: unknown, id?: string) {
    requirePersonalProfileUser(user);
    fields(raw, [
      ...(id ? ['expectedRevision', 'isDefault'] : ['type']),
      'name',
      'route',
      'transportMode',
      'apiKey',
    ]);
    if (id) profileVersion(raw.expectedRevision);
    let requestedDefault: boolean | undefined;
    if (Object.hasOwn(raw, 'isDefault')) {
      if (typeof raw.isDefault !== 'boolean')
        throw new InputError('VALIDATION_ERROR', 'isDefault');
      requestedDefault = raw.isDefault;
    }
    text(raw.name, 'name', 80, undefined, undefined, true);
    const name = (raw.name as string).trim();
    return this.sessions.read(user, async (db) => {
      await this.repo.profile(db, user.sub); // One owner mutex shared with legacy writes and send intent.
      const old = id ? await savedNamedProfile(db, user.sub, id) : null;
      if (old && old.profile_revision !== raw.expectedRevision)
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      const type = old?.type ?? raw.type;
      if (type !== 'generative' && type !== 'embedding') throw new InputError();
      const analytics = this.analyticsRoutes(type);
      if (type === 'embedding' && !analytics)
        throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
      const { route, mode } = this.decodeRoute(
        raw.route,
        raw.transportMode,
        old?.provider_override ?? null,
        type,
      );
      if (type === 'embedding' && !supportsEmbeddingProvider(route.provider))
        throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
      this.assertProfileEgress(type, route, mode, analytics);
      const profileId = id ?? randomUUID();
      const { generation, envelope, changed } = this.credentials(
        old,
        route,
        old?.legacy ? undefined : profileId,
        user.sub,
        raw.apiKey,
      );
      if (route.authMode !== 'none' && !envelope)
        throw new AiSummaryError('AI_PROFILE_KEY_REQUIRED');
      if (type === 'embedding' && analytics) {
        const readiness = analytics.personalReadiness(user.sub, {
          user_id: user.sub,
          profile_id: profileId,
          revision: old?.revision ?? '1',
          provider_override: route,
          transport_mode: mode,
          secret_envelope: envelope,
          credential_generation: generation,
        });
        if (!readiness?.canDiscoverModels)
          throw new AiSummaryError(readiness?.reason ?? 'AI_ROUTE_UNAVAILABLE');
      }
      const routeChanged =
        !old ||
        mode !== old.transport_mode ||
        changed ||
        (
          ['provider', 'model', 'baseUrl', 'accountId', 'authMode'] as const
        ).some((key) => route[key] !== old.provider_override?.[key]);
      const values = [
        JSON.stringify(route),
        mode,
        generation,
        envelope ? JSON.stringify(envelope) : null,
      ];
      if (!old) {
        const {
          rows: [existing],
        } = await db.query<{ named: number; same_type: number }>(
          `
          SELECT count(*) FILTER (WHERE NOT legacy)::int AS named,
                 count(*) FILTER (WHERE type=$2)::int AS same_type
          FROM user_ai_named_profiles WHERE user_id=$1`,
          [user.sub, type],
        );
        if (existing.named >= MAX_PROFILES)
          throw new AiSummaryError('AI_PROFILE_LIMIT');
        await db.query(
          `INSERT INTO user_ai_named_profiles(id,user_id,name,type,is_default,provider_override,transport_mode,credential_generation,secret_envelope)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            profileId,
            user.sub,
            name,
            type,
            existing.same_type === 0,
            ...values,
          ],
        );
      } else {
        const isDefault = requestedDefault ?? old.is_default;
        if (isDefault && !old.is_default) await this.clearOtherDefault(db, old);
        if (old.legacy && routeChanged)
          await db.query(
            `UPDATE user_ai_profiles SET provider_override=$2,transport_mode=$3,credential_generation=$4,secret_envelope=$5,
          revision=revision+1,updated_at=clock_timestamp() WHERE user_id=$1`,
            [user.sub, ...values],
          );
        if (!old.legacy && routeChanged) {
          await db.query(
            `UPDATE user_ai_named_profiles SET name=$2,provider_override=$3,transport_mode=$4,credential_generation=$5,secret_envelope=$6,
            is_default=$7,revision=revision+1,route_revision=route_revision+1 WHERE id=$1`,
            [profileId, name, ...values, isDefault],
          );
        } else if (
          routeChanged ||
          old.name !== name ||
          isDefault !== old.is_default
        ) {
          await db.query(
            'UPDATE user_ai_named_profiles SET name=$2,is_default=$3,revision=revision+1 WHERE id=$1',
            [profileId, name, isDefault],
          );
        }
      }
      return {
        profile: this.dto(await savedNamedProfile(db, user.sub, profileId)),
      };
    });
  }

  change(user: AuthUser, id: string, raw: unknown, remove: boolean) {
    requirePersonalProfileUser(user);
    fields(raw, ['expectedRevision']);
    profileVersion(raw.expectedRevision);
    return this.sessions.read(user, async (db) => {
      await this.repo.profile(db, user.sub);
      const old = await savedNamedProfile(db, user.sub, id);
      if (old.type === 'embedding' && !this.analyticsRoutes('embedding'))
        throw new AiSummaryError('AI_DISABLED');
      if (old.profile_revision !== raw.expectedRevision)
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      if (remove) {
        if (old.legacy)
          await db.query(
            `UPDATE user_ai_profiles SET provider_override=NULL,
          credential_generation=credential_generation+CASE WHEN secret_envelope IS NULL THEN 0 ELSE 1 END,
          secret_envelope=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE user_id=$1`,
            [user.sub],
          );
        await db.query('DELETE FROM user_ai_named_profiles WHERE id=$1', [id]);
        return { deletedId: id };
      }
      if (!old.is_default) {
        await this.clearOtherDefault(db, old);
        await db.query(
          'UPDATE user_ai_named_profiles SET is_default=true,revision=revision+1 WHERE id=$1',
          [id],
        );
      }
      return { profile: this.dto(await savedNamedProfile(db, user.sub, id)) };
    });
  }
}
