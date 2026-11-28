import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from './auth.context';
import { SessionService } from './session.service';
import { avatarStore, AvatarStore, avatarVersionUrl } from './avatar.util';
import { APP_CONFIG, type AppConfig } from '../config/app-config';

type Metadata = {
  id: string;
  avatar_version: string | null;
  avatar_initialized: boolean;
};

@Injectable()
export class AvatarMetadataService implements OnModuleInit {
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    private readonly sessions: SessionService,
    @Optional() private readonly store: AvatarStore = avatarStore,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}
  onModuleInit() {
    return this.assertInitialized();
  }

  async change(user: AuthUser, bytes: Buffer | null) {
    return this.store.run(user.sub, async () => {
      // Do not use SessionService.external: an uncertain COMMIT must not be
      // reported as success now that the file and SQL pointer are separate.
      const version = await this.sessions.read(user, async (db) => {
        const current = await db.query<Metadata>(
          'SELECT id,avatar_version,avatar_initialized FROM users WHERE id=$1 FOR UPDATE',
          [user.sub],
        );
        if (!current.rows[0]) throw new Error('AUTH_UNAUTHORIZED');
        const next = bytes
          ? await this.store.publishVersion(user.sub, bytes)
          : null;
        await db.query(
          'UPDATE users SET avatar_version=$2,avatar_initialized=true WHERE id=$1',
          [user.sub, next],
        );
        return next;
      });
      // Only reached after a confirmed COMMIT. Cleanup failures leave harmless
      // orphans for the explicit maintenance pass; never undo committed metadata.
      await this.cleanup(user.sub).catch(() => {});
      return avatarVersionUrl(
        user.sub,
        version,
        this.config?.app.basePath ?? '',
      );
    });
  }

  private async transaction<T>(operation: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await operation(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  async assertInitialized() {
    const result = await this.pool.query<{ remaining: number }>(
      'SELECT count(*)::int AS remaining FROM users WHERE NOT avatar_initialized',
    );
    if (result.rows[0].remaining) throw new Error('AVATAR_IMPORT_REQUIRED');
  }

  // Explicit offline maintenance only; callers must verify their target first.
  async importLegacy(batchSize = 100) {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
      throw new Error('AVATAR_BATCH_INVALID');
    const pending = await this.pool.query<{ id: string }>(
      'SELECT id FROM users WHERE NOT avatar_initialized ORDER BY id LIMIT $1',
      [batchSize],
    );
    for (const { id } of pending.rows)
      await this.transaction(async (db) => {
        const row = (
          await db.query<Metadata>(
            'SELECT id,avatar_version,avatar_initialized FROM users WHERE id=$1 FOR UPDATE',
            [id],
          )
        ).rows[0];
        if (!row || row.avatar_initialized) return;
        const bytes = await this.store.legacyBytes(id);
        if (bytes) await this.store.decode(bytes);
        const version = bytes
          ? await this.store.publishVersion(id, bytes)
          : null;
        await db.query(
          'UPDATE users SET avatar_version=$2,avatar_initialized=true WHERE id=$1',
          [id, version],
        );
      });
    return pending.rowCount ?? 0;
  }

  async verify(id: string) {
    const row = (
      await this.pool.query<Metadata>(
        'SELECT id,avatar_version,avatar_initialized FROM users WHERE id=$1',
        [id],
      )
    ).rows[0];
    if (!row || !row.avatar_initialized)
      throw new Error('AVATAR_IMPORT_REQUIRED');
    if (row.avatar_version)
      await this.store.verifyVersion(id, row.avatar_version);
    return row.avatar_version;
  }

  async cleanup(id: string) {
    return this.transaction(async (db) => {
      const row = (
        await db.query<Metadata>(
          'SELECT id,avatar_version,avatar_initialized FROM users WHERE id=$1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!row || !row.avatar_initialized)
        throw new Error('AVATAR_IMPORT_REQUIRED');
      // A lost/corrupt mount must never cause deletion of the recovery source.
      if (row.avatar_version)
        await this.store.verifyVersion(id, row.avatar_version);
      await this.store.cleanupVersions(id, row.avatar_version);
    });
  }
}
