import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth/auth.context';
import type { SessionService } from '../auth/session.service';
import { InputError, object, uuid } from '../common/runtime-validation';
import { AiSummaryError } from './errors';
import {
  namedProfileId,
  profileVersion,
  savedNamedProfile,
} from './named-profiles';
import type { AiSummaryRepository } from './repository';
import type { RouteResolver } from './route';
import {
  supportsEmbeddingProvider,
  type AiProfileType,
  type ProfileRow,
} from './types';

export const SUMMARY_SHARING = {
  operation: 'summary',
  scope: 'recipient_owned_boards',
  profileType: 'generative',
  units: 1,
} as const;

export function analyticsSharing(stage: AiProfileType) {
  return {
    operation:
      stage === 'embedding' ? 'analytics_embedding' : 'analytics_generative',
    scope: 'recipient_owned_series',
    profileType: stage,
    units: 1,
  } as const;
}

function findSharingOperation(value: unknown) {
  if (value === undefined || value === 'summary') return SUMMARY_SHARING;
  if (value === 'analytics_embedding') return analyticsSharing('embedding');
  if (value === 'analytics_generative') return analyticsSharing('generative');
  return null;
}

export function sharingOperation(value: unknown) {
  const operation = findSharingOperation(value);
  if (!operation) throw new InputError('VALIDATION_ERROR', 'operation');
  return operation;
}

type Operation = {
  operation: string;
  scope: string;
  profileType: AiProfileType;
  units: number;
};

type Status = 'pending' | 'accepted' | 'declined' | 'revoked' | 'invalidated';
type Sharing = {
  id: string;
  requester_id: string;
  profile_owner_id: string;
  operation: string;
  scope: string;
  status: Status;
  profile_type: AiProfileType;
  profile_id: string | null;
  profile_name: string | null;
  route_revision: string | null;
  route_binding: string | null;
  usage_limit: number | null;
};
type SharingView = Sharing & {
  requester_name: string;
  owner_name: string;
  current_profile_name: string | null;
  remaining: number | null;
  used: number;
};
type InboxEntry = SharingView & { approved_profile: ProfileRow | null };
type SharingOption = {
  grantId: string;
  profileId: string;
  profileName: string;
  profileOwnerName: string;
  provider: NonNullable<ProfileRow['provider_override']>['provider'];
  model: string;
  remaining: number;
  available: boolean;
  reason?: string;
};

const GROUP_MATCH = `s.requester_id=$1 AND s.profile_owner_id=$2
  AND s.operation=$3 AND s.scope=$4 AND s.profile_type=$5 AND s.profile_id=$6`;
const REMAINING = `(s.usage_limit - COALESCE(usage.allocated,0))::int`;
const VIEW_COLUMNS = `s.*, a.name AS requester_name, o.name AS owner_name,
  p.name AS current_profile_name,
  ${REMAINING} AS remaining,
  COALESCE(usage.consumed,0)::int AS used`;
const USAGE = `LEFT JOIN LATERAL (
    SELECT sum(u.units) AS allocated, sum(u.units) FILTER (WHERE u.state='consumed') AS consumed
    FROM ai_profile_usage u
    WHERE u.sharing_id=s.id AND u.operation=s.operation AND u.state IN ('reserved','consumed')
  ) usage ON s.usage_limit IS NOT NULL`;
const VIEW_FROM = `FROM ai_profile_sharing s JOIN users a ON a.id=s.requester_id
  JOIN users o ON o.id=s.profile_owner_id
  LEFT JOIN user_ai_named_profiles p ON p.id=s.profile_id AND p.user_id=s.profile_owner_id
  ${USAGE}`;
const VIEW = `SELECT ${VIEW_COLUMNS} ${VIEW_FROM}`;

export function sharingId(value: unknown, field = 'grantId') {
  if (typeof value !== 'string')
    throw new InputError('VALIDATION_ERROR', field);
  uuid(value, field);
  return value.toLowerCase();
}

function sharingFields(
  raw: unknown,
  fields: string[],
): asserts raw is Record<string, unknown> {
  object(raw);
  if (Object.keys(raw).some((key) => !fields.includes(key)))
    throw new InputError();
}

export class ProfileSharing {
  constructor(
    private readonly repo: AiSummaryRepository,
    private readonly sessions: SessionService,
    private readonly routes: RouteResolver,
    private readonly analyticsRoutes?: (
      type: AiProfileType,
    ) => RouteResolver | null,
  ) {}

  private requirePermanent(user: AuthUser) {
    if (user.type === 'guest') throw new Error('GUESTS_FORBIDDEN');
  }

  private dto(row: SharingView) {
    return {
      id: row.id,
      status: row.status,
      operation: row.operation,
      profileType: row.profile_type,
      requester: { id: row.requester_id, name: row.requester_name },
      profileOwner: { id: row.profile_owner_id, name: row.owner_name },
      ...(row.usage_limit !== null
        ? {
            profileName:
              (row.status === 'accepted' ? row.current_profile_name : null) ??
              row.profile_name!,
            limit: row.usage_limit,
            remaining: row.remaining!,
          }
        : {}),
    };
  }

  private async view(db: PoolClient, id: string) {
    const row = (await db.query<SharingView>(`${VIEW} WHERE s.id=$1`, [id]))
      .rows[0];
    return { sharing: this.dto(row) };
  }

  private groupValues(row: Sharing) {
    return [
      row.requester_id,
      row.profile_owner_id,
      row.operation,
      row.scope,
      row.profile_type,
      row.profile_id,
    ];
  }

  private groups<T extends SharingView>(rows: T[]) {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      if (row.status !== 'accepted') continue;
      const key = this.groupValues(row).join('/');
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    return groups;
  }

  inbox(user: AuthUser) {
    this.requirePermanent(user);
    return this.sessions.read(user, async (db) => {
      const { rows } = await db.query<InboxEntry>(
        `SELECT ${VIEW_COLUMNS},
          CASE WHEN s.requester_id=$1 AND s.status='accepted' AND s.usage_limit>COALESCE(usage.allocated,0)
            AND p.type=s.profile_type
            AND (CASE WHEN p.legacy THEN legacy.revision ELSE p.route_revision END)=s.route_revision
          THEN jsonb_build_object(
            'user_id', p.user_id,
            'profile_id', CASE WHEN NOT p.legacy THEN p.id END,
            'revision', s.route_revision::text,
            'provider_override', CASE WHEN p.legacy THEN legacy.provider_override ELSE p.provider_override END,
            'transport_mode', CASE WHEN p.legacy THEN legacy.transport_mode ELSE p.transport_mode END,
            'credential_generation', (CASE WHEN p.legacy THEN legacy.credential_generation ELSE p.credential_generation END)::text,
            'secret_envelope', CASE WHEN p.legacy THEN legacy.secret_envelope ELSE p.secret_envelope END
          ) END AS approved_profile
         ${VIEW_FROM}
         LEFT JOIN user_ai_profiles legacy ON p.legacy AND legacy.user_id=p.user_id
         WHERE s.requester_id=$1 OR s.profile_owner_id=$1 ORDER BY s.created_at DESC,s.id`,
        [user.sub],
      );
      const incoming = rows.filter((row) => row.profile_owner_id === user.sub);
      return {
        incoming: this.inboxDtos(incoming, false),
        outgoing: this.inboxDtos(
          rows.filter((row) => row.requester_id === user.sub),
          true,
        ),
        pendingIncomingCount: incoming.filter((row) => row.status === 'pending')
          .length,
      };
    });
  }

  private inboxDtos(rows: InboxEntry[], outgoing: boolean) {
    const groups = this.groups(rows);
    return rows.flatMap((row) => {
      if (row.status !== 'accepted') return this.dto(row);
      const group = groups.get(this.groupValues(row).join('/'))!;
      if (group[0] !== row) return [];
      const details = {
        ...this.dto(row),
        profileId: row.profile_id!,
        limit: group.reduce((sum, grant) => sum + grant.usage_limit!, 0),
        remaining: group.reduce((sum, grant) => sum + grant.remaining!, 0),
        used: group.reduce((sum, grant) => sum + grant.used, 0),
      };
      return outgoing ? { ...details, ...this.outgoingRoute(group) } : details;
    });
  }

  private outgoingRoute(group: InboxEntry[]) {
    const profile = group.find(
      (grant) => grant.approved_profile,
    )?.approved_profile;
    if (!profile?.provider_override?.model) return {};
    let binding: string;
    try {
      binding = this.binding(profile, group[0]);
    } catch (error) {
      if (error instanceof AiSummaryError) return {};
      throw error;
    }
    const remaining = group
      .filter(
        (grant) => grant.approved_profile && grant.route_binding === binding,
      )
      .reduce((sum, grant) => sum + grant.remaining!, 0);
    if (!remaining) return {};
    const { provider, model } = profile.provider_override;
    return { provider, model, remaining };
  }

  async request(
    db: PoolClient,
    user: AuthUser,
    operation: Operation,
    profileOwnerId: string,
  ) {
    this.requirePermanent(user);
    // Both board participants and users outside the board can be asked. The
    // invitation stores only identities and operation terms, never board data.
    const row = (
      await db.query<{ id: string }>(
        `INSERT INTO ai_profile_sharing AS existing(requester_id,profile_owner_id,operation,scope,profile_type)
      SELECT $1,id,$3,$4,$5 FROM users WHERE id=$2 AND type<>'guest' AND id<>$1
      ON CONFLICT (requester_id,profile_owner_id,operation,scope,profile_type) WHERE status='pending'
      DO UPDATE SET status=existing.status RETURNING id`,
        [
          user.sub,
          profileOwnerId,
          operation.operation,
          operation.scope,
          operation.profileType,
        ],
      )
    ).rows[0];
    if (!row) throw new AiSummaryError('AI_SHARING_RECIPIENT_NOT_FOUND');
    return this.view(db, row.id);
  }

  private async ownedRequest(db: PoolClient, owner: string, id: string) {
    const row = (
      await db.query<Sharing>(
        `SELECT * FROM ai_profile_sharing WHERE id=$1 AND profile_owner_id=$2 FOR UPDATE`,
        [id, owner],
      )
    ).rows[0];
    if (!row) throw new AiSummaryError('AI_SHARING_NOT_FOUND');
    return row;
  }

  private binding(profile: ProfileRow, row: Sharing) {
    const operation = findSharingOperation(row.operation);
    if (
      !operation ||
      operation.scope !== row.scope ||
      operation.profileType !== row.profile_type
    )
      throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
    const routes =
      operation.operation === 'summary' || !this.analyticsRoutes
        ? this.routes
        : this.analyticsRoutes(operation.profileType);
    if (!routes) throw new AiSummaryError('AI_DISABLED');
    if (
      operation.profileType === 'embedding' &&
      !supportsEmbeddingProvider(profile.provider_override?.provider)
    )
      throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
    this.requireReady(profile, routes);
    return routes.crypto.privateHmac(
      {
        route: profile.provider_override,
        revision: profile.revision,
        generation: profile.credential_generation,
        transport: profile.transport_mode,
        proxy:
          profile.transport_mode === 'global_proxy'
            ? routes.settings.proxy
            : null,
      },
      'sharing',
    );
  }

  accept(user: AuthUser, id: string, raw: unknown) {
    this.requirePermanent(user);
    id = sharingId(id);
    sharingFields(raw, ['profileId', 'expectedProfileRevision', 'limit']);
    if (typeof raw.profileId !== 'string')
      throw new InputError('VALIDATION_ERROR', 'profileId');
    const profileId = namedProfileId(raw.profileId);
    const expected = raw.expectedProfileRevision;
    profileVersion(expected);
    const limit = raw.limit;
    if (
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 2147483647
    )
      throw new InputError('VALIDATION_ERROR', 'limit');
    return this.sessions.read(user, async (db) => {
      await this.repo.profile(db, user.sub);
      const row = await this.ownedRequest(db, user.sub, id);
      if (
        row.status === 'accepted' &&
        row.profile_id === profileId &&
        row.usage_limit === limit
      )
        return this.view(db, id);
      if (row.status !== 'pending')
        throw new AiSummaryError('AI_SHARING_STATE_CHANGED');
      const profile = await savedNamedProfile(db, user.sub, profileId);
      if (profile.type !== row.profile_type)
        throw new AiSummaryError('AI_PROFILE_TYPE_MISMATCH');
      if (profile.profile_revision !== expected)
        throw new AiSummaryError('AI_PROFILE_VERSION_CONFLICT');
      await db.query(
        `UPDATE ai_profile_sharing SET status='accepted',profile_id=$2,profile_name=$3,
          route_revision=$4,route_binding=$5,usage_limit=$6 WHERE id=$1`,
        [
          id,
          profileId,
          profile.name,
          profile.revision,
          this.binding(profile, row),
          limit,
        ],
      );
      return this.view(db, id);
    });
  }

  decide(
    user: AuthUser,
    id: string,
    raw: unknown,
    decision: 'decline' | 'revoke',
  ) {
    this.requirePermanent(user);
    id = sharingId(id);
    sharingFields(raw, []);
    return this.sessions.read(user, async (db) => {
      // Approval, profile writes and revocation take this owner lock before
      // writing any grants. Reservations and sends serialize on grant rows.
      if (decision === 'revoke') await this.repo.profile(db, user.sub);
      const row = await this.ownedRequest(db, user.sub, id);
      const next = decision === 'decline' ? 'declined' : 'revoked';
      if (row.status === next) return this.view(db, id);
      const previous = decision === 'decline' ? 'pending' : 'accepted';
      if (row.status !== previous)
        throw new AiSummaryError('AI_SHARING_STATE_CHANGED');
      if (decision === 'revoke')
        await db.query(
          `UPDATE ai_profile_sharing s SET status='revoked'
           WHERE ${GROUP_MATCH} AND s.status='accepted'`,
          this.groupValues(row),
        );
      else
        await db.query(
          "UPDATE ai_profile_sharing SET status='declined' WHERE id=$1",
          [id],
        );
      return this.view(db, id);
    });
  }

  private requireReady(profile: ProfileRow, routes: RouteResolver) {
    if (!routes.crypto.available)
      throw new AiSummaryError('AI_CRYPTO_UNAVAILABLE');
    const readiness = routes.personalReadiness(profile.user_id, profile);
    if (!readiness?.generationRouteReady)
      throw new AiSummaryError(readiness?.reason ?? 'AI_ROUTE_UNAVAILABLE');
  }

  private async approvedProfile(
    db: PoolClient,
    row: Sharing,
    operation: Operation,
  ) {
    if (row.status !== 'accepted' || !row.profile_id) return null;
    try {
      const profile = await savedNamedProfile(
        db,
        row.profile_owner_id,
        row.profile_id,
      );
      return profile.type === operation.profileType ? profile : null;
    } catch (error) {
      if (
        error instanceof AiSummaryError &&
        error.message === 'AI_PROFILE_NOT_FOUND'
      )
        return null;
      throw error;
    }
  }

  private assertBound(profile: ProfileRow, row: Sharing) {
    if (
      profile.revision !== row.route_revision ||
      this.binding(profile, row) !== row.route_binding
    )
      throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
  }

  private values(actor: string, operation: Operation) {
    return [actor, operation.operation, operation.scope, operation.profileType];
  }

  private async grant(
    db: PoolClient,
    actor: string,
    operation: Operation,
    id: string,
    lock: boolean,
  ) {
    const matcher = `s.requester_id=$1 AND s.operation=$2 AND s.scope=$3 AND s.profile_type=$4 AND s.id=$5`;
    const values = [...this.values(actor, operation), id];
    if (lock) {
      // Separate statements are intentional: after waiting for a grant lock,
      // the usage and profile queries must see its previous holder's commits.
      const locked = await db.query(
        `SELECT s.id FROM ai_profile_sharing s WHERE ${matcher} FOR UPDATE`,
        values,
      );
      if (!locked.rowCount) throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
    }
    const row = (
      await db.query<SharingView>(`${VIEW} WHERE ${matcher}`, values)
    ).rows[0];
    if (!row) throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
    return row;
  }

  async resolve(
    db: PoolClient,
    actor: string,
    operation: Operation,
    id: string,
    mode: 'preview' | 'reserve' | 'intent' | 'recheck',
  ) {
    const row = await this.grant(
      db,
      actor,
      operation,
      id,
      mode === 'reserve' || mode === 'intent',
    );
    const profile = await this.approvedProfile(db, row, operation);
    if (!profile) throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
    this.assertBound(profile, row);
    const remaining =
      mode === 'preview'
        ? await this.previewRemaining(db, row, operation.units)
        : row.remaining!;
    if (mode === 'reserve' && remaining < operation.units)
      throw new AiSummaryError('AI_SHARING_LIMIT_EXCEEDED');
    return { profile, profileOwnerName: row.owner_name, remaining };
  }

  private async previewRemaining(db: PoolClient, seed: Sharing, units: number) {
    const { rows } = await db.query<{ id: string; remaining: number }>(
      `SELECT s.id,${REMAINING} AS remaining FROM ai_profile_sharing s ${USAGE}
       WHERE ${GROUP_MATCH} AND s.status='accepted'
         AND s.route_revision=$7 AND s.route_binding=$8`,
      [...this.groupValues(seed), seed.route_revision, seed.route_binding],
    );
    const selected = rows.find((row) => row.id === seed.id);
    if (!selected) throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
    if (selected.remaining < units)
      throw new AiSummaryError('AI_SHARING_LIMIT_EXCEEDED');
    return rows.reduce((sum, row) => sum + row.remaining, 0);
  }

  async options(db: PoolClient, actor: string, operation: Operation) {
    const { rows } = await db.query<SharingView>(
      `${VIEW} WHERE s.requester_id=$1 AND s.operation=$2 AND s.scope=$3 AND s.profile_type=$4
        AND s.status='accepted' ORDER BY s.created_at DESC,s.id`,
      this.values(actor, operation),
    );
    const options: SharingOption[] = [];
    for (const group of this.groups(rows).values()) {
      const profile = await this.approvedProfile(db, group[0], operation);
      if (!profile?.provider_override?.model) continue;
      const current = group.filter(
        (row) => row.route_revision === profile.revision,
      );
      if (!current.length) continue;
      const { provider, model } = profile.provider_override;
      let bound: SharingView[] = [];
      let reason: string | undefined;
      try {
        const binding = this.binding(profile, group[0]);
        bound = current.filter((row) => row.route_binding === binding);
        if (!bound.length) reason = 'AI_SHARING_UNAVAILABLE';
      } catch (error) {
        if (!(error instanceof AiSummaryError)) throw error;
        reason = error.message;
      }
      const selected = bound.find(
        (grant) => grant.remaining! >= operation.units,
      );
      if (!selected) reason ??= 'AI_SHARING_LIMIT_EXCEEDED';
      const representative = selected ?? bound[0] ?? current[0];
      options.push({
        grantId: representative.id,
        profileId: representative.profile_id!,
        profileName: profile.name,
        profileOwnerName: representative.owner_name,
        provider,
        model,
        remaining: bound.reduce((sum, grant) => sum + grant.remaining!, 0),
        available: !!selected,
        ...(reason ? { reason } : {}),
      });
    }
    return options;
  }

  async reserve(
    db: PoolClient,
    operation: Operation,
    id: string,
    launchId: string,
  ) {
    // The caller holds the grant lock and checked capacity before inserting its job.
    await db.query(
      `INSERT INTO ai_profile_usage(operation,launch_id,sharing_id,units,state)
       VALUES($1,$2,$3,$4,'reserved')`,
      [operation.operation, launchId, id, operation.units],
    );
  }

  async consume(
    db: PoolClient,
    operation: Operation,
    id: string,
    launchId: string,
  ) {
    const result = await db.query(
      `UPDATE ai_profile_usage SET state='consumed' WHERE operation=$1 AND launch_id=$2
       AND sharing_id=$3 AND state='reserved'`,
      [operation.operation, launchId, id],
    );
    if (!result.rowCount) throw new AiSummaryError('AI_SHARING_UNAVAILABLE');
  }
}
