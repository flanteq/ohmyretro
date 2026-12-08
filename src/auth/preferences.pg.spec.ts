import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { r3Describe, r3Fixture, gate } from '../../test/r3-fixture';
import { testConfig } from '../../test/config-fixture';
import { AppConfigModule } from '../config/app-config';
import { AuthContextMiddleware } from './auth.middleware';
import { SecurityModule } from './security.module';
import { SecuritySettings } from './security.settings';
import { RateLimiter } from './rate-limiter';
import { SessionService } from './session.service';
import { PreferencesService } from './preferences.service';
import { PreferencesRepository } from './preferences.repository';
import type { AuthUserExtended } from './auth.context';
import { ExportRepository } from '../boards/export/export.repository';
import { ExportService } from '../boards/export/export.service';
import { exportOptions } from '../boards/export/export.types';
import type { PoolClient } from 'pg';
import { PALETTES } from './preferences.types';

r3Describe('R15 self preferences, real HTTP and PostgreSQL concurrency', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: INestApplication,
    base: string,
    preferences: PreferencesService,
    repository: PreferencesRepository;
  const config = testConfig({ app: { displayTimeZone: 'Europe/Moscow' } });
  beforeAll(async () => {
    f = await r3Fixture();
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class Database {}
    const module = await Test.createTestingModule({
      imports: [AppConfigModule.register(config), Database, SecurityModule],
    })
      .overrideProvider(SessionService)
      .useValue(f.sessions)
      .overrideProvider(SecuritySettings)
      .useValue(f.settings)
      .compile();
    app = module.createNestApplication({ logger: false });
    app.use(cookieParser());
    const middleware = new AuthContextMiddleware(
      f.sessions,
      f.settings,
      app.get(RateLimiter),
    );
    app.use(middleware.use.bind(middleware));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    preferences = app.get(PreferencesService);
    repository = app.get(PreferencesRepository);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  async function actor(type: 'google' | 'guest' = 'google') {
    const original = await f.user(type);
    const issued = await f.sessions.transaction((db) =>
      f.sessions.issue(original, db),
    );
    const identity = (await f.sessions.authenticate(issued.token))!;
    return {
      user: identity.user,
      headers: {
        Authorization: `Bearer ${issued.token}`,
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        'X-Session-Id': issued.sessionId,
      },
    };
  }
  const row = async (user: AuthUserExtended) =>
    (
      await f.observer.query<{
        palette: string;
        display_time_zone: string | null;
        visual_style: string;
        revision: string;
      }>(
        'SELECT palette,display_time_zone,visual_style,revision::text FROM user_preferences WHERE user_id=$1',
        [user.sub],
      )
    ).rows;

  it('keeps sparse no-op storage, validates revisions before no-op, and resolves AUTO per device', async () => {
    const a = await actor();
    const request = async (zone?: string): Promise<unknown> => {
      const res = await fetch(base + '/api/preferences', {
        headers: {
          ...a.headers,
          ...(zone ? { 'X-Client-Time-Zone': zone } : {}),
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return res.json();
    };
    expect(await request('Pacific/Kiritimati')).toEqual({
      revision: '0',
      palette: 'default',
      timeZone: 'auto',
      visualStyle: 'classic',
      effectiveTimeZone: 'Pacific/Kiritimati',
      applicationTimeZone: 'Europe/Moscow',
    });
    expect(await request('America/Adak')).toMatchObject({
      revision: '0',
      timeZone: 'auto',
      effectiveTimeZone: 'America/Adak',
    });
    expect(await request()).toMatchObject({
      effectiveTimeZone: 'Europe/Moscow',
    });
    const noOp = await preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { visualStyle: 'classic' },
    });
    expect(noOp.revision).toBe('0');
    expect(await row(a.user)).toEqual([]);
    await expect(
      preferences.patch(a.user, {
        expectedRevision: '1',
        patch: { visualStyle: 'classic' },
      }),
    ).rejects.toThrow('PREFERENCES_VERSION_CONFLICT');
    expect(await row(a.user)).toEqual([]);
    const changed = await preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { palette: 'porcelain' },
    });
    expect(changed.revision).toBe('1');
    expect(
      (
        await preferences.patch(a.user, {
          expectedRevision: '1',
          patch: { palette: 'porcelain' },
        })
      ).revision,
    ).toBe('1');
    expect(await row(a.user)).toEqual([
      {
        palette: 'porcelain',
        display_time_zone: 'auto',
        visual_style: 'classic',
        revision: '1',
      },
    ]);
  });

  it('keeps explicit and application zones authoritative over valid device headers', async () => {
    const a = await actor();
    const manual = await preferences.patch(
      a.user,
      { expectedRevision: '0', patch: { timeZone: 'Europe/Berlin' } },
      'Asia/Tokyo',
    );
    expect(manual).toMatchObject({
      revision: '1',
      timeZone: 'Europe/Berlin',
      effectiveTimeZone: 'Europe/Berlin',
    });
    const inherited = await preferences.patch(
      a.user,
      { expectedRevision: '1', patch: { timeZone: null } },
      'Asia/Tokyo',
    );
    expect(inherited).toMatchObject({
      revision: '2',
      timeZone: null,
      effectiveTimeZone: 'Europe/Moscow',
    });
    const automatic = await preferences.patch(
      a.user,
      { expectedRevision: '2', patch: { timeZone: 'auto' } },
      'Asia/Tokyo',
    );
    expect(automatic).toMatchObject({
      revision: '3',
      timeZone: 'auto',
      effectiveTimeZone: 'Asia/Tokyo',
    });
    expect((await row(a.user))[0].display_time_zone).toBe('auto');
  });

  it('persists all six presets over HTTP, preserves no-op rows and applies CAS to the new presets', async () => {
    const a = await actor();
    // Materialize a default palette through a separate, explicit preference.
    // The normal sparse default/no-op contract is checked independently above.
    await preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { timeZone: null },
    });
    for (const palette of PALETTES) {
      const before = await preferences.get(a.user);
      const saved = await fetch(base + '/api/preferences', {
        method: 'PATCH',
        headers: a.headers,
        body: JSON.stringify({
          expectedRevision: before.revision,
          patch: { palette },
        }),
      });
      expect(saved.status).toBe(200);
      const state = await preferences.get(a.user);
      expect(await saved.json()).toEqual(state);
      expect(state).toMatchObject({ palette, timeZone: null });
      const stored = await row(a.user);
      expect(stored).toEqual([
        {
          palette,
          display_time_zone: null,
          visual_style: 'classic',
          revision: state.revision,
        },
      ]);
      const repeated = await fetch(base + '/api/preferences', {
        method: 'PATCH',
        headers: a.headers,
        body: JSON.stringify({
          expectedRevision: state.revision,
          patch: { palette },
        }),
      });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual(state);
      expect(await row(a.user)).toEqual(stored);
    }
    const beforeUnknown = await preferences.get(a.user);
    const invalid = await fetch(base + '/api/preferences', {
      method: 'PATCH',
      headers: a.headers,
      body: JSON.stringify({
        expectedRevision: beforeUnknown.revision,
        patch: { palette: 'graphite' },
      }),
    });
    expect(invalid.status).toBe(400);
    expect(await preferences.get(a.user)).toEqual(beforeUnknown);
    const initial = await preferences.patch(a.user, {
      expectedRevision: beforeUnknown.revision,
      patch: { palette: 'default' },
    });
    const responses = await Promise.all(
      ['sage', 'lavender'].map((palette) =>
        fetch(base + '/api/preferences', {
          method: 'PATCH',
          headers: a.headers,
          body: JSON.stringify({
            expectedRevision: initial.revision,
            patch: { palette },
          }),
        }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const final = await preferences.get(a.user);
    expect(['sage', 'lavender']).toContain(final.palette);
    expect(final.revision).toBe((BigInt(initial.revision) + 1n).toString());
    const staleNoOp = await fetch(base + '/api/preferences', {
      method: 'PATCH',
      headers: a.headers,
      body: JSON.stringify({
        expectedRevision: initial.revision,
        patch: { palette: final.palette },
      }),
    });
    expect(staleNoOp.status).toBe(409);
    expect(await preferences.get(a.user)).toEqual(final);
  });

  it('persists Folio, preserves sparse fields, and returns to Classic at the current revision', async () => {
    const a = await actor();
    const url = base + '/api/preferences';
    const update = (expectedRevision: string, patch: unknown) =>
      fetch(url, {
        method: 'PATCH',
        headers: a.headers,
        body: JSON.stringify({ expectedRevision, patch }),
      });

    const initial = await update('0', {
      palette: 'sage',
      timeZone: 'Europe/Berlin',
    });
    expect(initial.status).toBe(200);
    const folio = await update('1', { visualStyle: 'folio' });
    expect(folio.status).toBe(200);
    const saved: unknown = await folio.json();
    expect(saved).toMatchObject({
      revision: '2',
      palette: 'sage',
      timeZone: 'Europe/Berlin',
      visualStyle: 'folio',
    });
    expect(await row(a.user)).toEqual([
      {
        revision: '2',
        palette: 'sage',
        display_time_zone: 'Europe/Berlin',
        visual_style: 'folio',
      },
    ]);
    const read = await fetch(url, { headers: a.headers });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(saved);

    const palette = await update('2', { palette: 'saffron' });
    expect(palette.status).toBe(200);
    expect(await palette.json()).toMatchObject({
      revision: '3',
      palette: 'saffron',
      timeZone: 'Europe/Berlin',
      visualStyle: 'folio',
    });
    expect((await update('2', { visualStyle: 'classic' })).status).toBe(409);
    expect(await row(a.user)).toEqual([
      {
        revision: '3',
        palette: 'saffron',
        display_time_zone: 'Europe/Berlin',
        visual_style: 'folio',
      },
    ]);

    const classic = await update('3', { visualStyle: 'classic' });
    expect(classic.status).toBe(200);
    const reset: unknown = await classic.json();
    expect(reset).toMatchObject({
      revision: '4',
      palette: 'saffron',
      timeZone: 'Europe/Berlin',
      visualStyle: 'classic',
    });
    expect(await row(a.user)).toEqual([
      {
        revision: '4',
        palette: 'saffron',
        display_time_zone: 'Europe/Berlin',
        visual_style: 'classic',
      },
    ]);
    const reread = await fetch(url, { headers: a.headers });
    expect(reread.status).toBe(200);
    expect(await reread.json()).toEqual(reset);
  });

  it.each(['google', 'guest'] as const)(
    'uses Classic for a previous visual style in a %s session',
    async (type) => {
      const a = await actor(type);
      const url = base + '/api/preferences';
      const update = (expectedRevision: string, visualStyle: unknown) =>
        fetch(url, {
          method: 'PATCH',
          headers: a.headers,
          body: JSON.stringify({ expectedRevision, patch: { visualStyle } }),
        });
      expect((await update('0', 'modern')).status).toBe(400);
      expect((await update('0', 'quiet-professional')).status).toBe(400);
      expect(await row(a.user)).toEqual([]);
      await f.pool.query(
        'INSERT INTO user_preferences(user_id,visual_style,revision) VALUES($1,$2,1)',
        [a.user.sub, 'quiet-professional'],
      );
      const read = await fetch(url, { headers: a.headers });
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({
        revision: '1',
        visualStyle: 'classic',
        palette: 'default',
        timeZone: 'auto',
      });
      expect((await row(a.user))[0]).toMatchObject({
        revision: '1',
        visual_style: 'quiet-professional',
      });
      const reset = await update('1', 'classic');
      expect(reset.status).toBe(200);
      expect(await reset.json()).toMatchObject({
        revision: '2',
        visualStyle: 'classic',
      });
      expect((await row(a.user))[0]).toMatchObject({
        revision: '2',
        visual_style: 'classic',
      });
    },
  );

  it('uses supported defaults for newer stored appearance preferences and preserves them on unrelated PATCH requests', async () => {
    const a = await actor();
    const futurePalette = 'future-palette';
    const futureStyle = 'future-visual-style';
    await f.pool.query(
      'INSERT INTO user_preferences(user_id,palette,visual_style,revision) VALUES($1,$2,$3,7)',
      [a.user.sub, futurePalette, futureStyle],
    );
    const url = base + '/api/preferences';
    const update = (expectedRevision: string, patch: unknown) =>
      fetch(url, {
        method: 'PATCH',
        headers: a.headers,
        body: JSON.stringify({ expectedRevision, patch }),
      });

    const read = await fetch(url, { headers: a.headers });
    expect(read.status).toBe(200);
    const state: unknown = await read.json();
    expect(state).toMatchObject({
      revision: '7',
      visualStyle: 'classic',
      palette: 'default',
    });
    expect((await update('7', { palette: futurePalette })).status).toBe(400);
    expect((await update('7', { visualStyle: futureStyle })).status).toBe(400);

    const noOp = await update('7', { timeZone: 'auto' });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toEqual(state);
    expect((await row(a.user))[0]).toMatchObject({
      revision: '7',
      palette: futurePalette,
      visual_style: futureStyle,
    });

    const changed = await update('7', { timeZone: null });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      revision: '8',
      visualStyle: 'classic',
      palette: 'default',
      timeZone: null,
    });
    expect(await row(a.user)).toEqual([
      {
        revision: '8',
        visual_style: futureStyle,
        palette: futurePalette,
        display_time_zone: null,
      },
    ]);

    const resetPalette = await update('8', { palette: 'default' });
    expect(resetPalette.status).toBe(200);
    expect(await resetPalette.json()).toMatchObject({
      revision: '9',
      palette: 'default',
    });
    expect((await row(a.user))[0]).toMatchObject({
      revision: '9',
      palette: 'default',
      visual_style: futureStyle,
    });

    const resetStyle = await update('9', { visualStyle: 'classic' });
    expect(resetStyle.status).toBe(200);
    expect(await resetStyle.json()).toMatchObject({
      revision: '10',
      visualStyle: 'classic',
    });
    expect((await row(a.user))[0]).toMatchObject({
      revision: '10',
      palette: 'default',
      visual_style: 'classic',
    });
  });

  it('enforces self-only input, session fences, origin, bounded headers and standard conflict errors over HTTP', async () => {
    const a = await actor(),
      b = await actor();
    for (const path of [
      '/api/preferences?userId=' + b.user.sub,
      '/api/preferences?sub=' + b.user.sub,
    ]) {
      expect((await fetch(base + path, { headers: a.headers })).status).toBe(
        400,
      );
    }
    for (const body of [
      { expectedRevision: '0', patch: { userId: b.user.sub } },
      {
        expectedRevision: '0',
        patch: { palette: 'default' },
        userId: b.user.sub,
      },
    ]) {
      expect(
        (
          await fetch(base + '/api/preferences', {
            method: 'PATCH',
            headers: a.headers,
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await fetch(base + '/api/preferences', {
          headers: { ...a.headers, 'X-Session-Id': b.user.session!.id },
        })
      ).status,
    ).toBe(409);
    expect((await fetch(base + '/api/preferences')).status).toBe(401);
    expect(
      (
        await fetch(base + '/api/preferences', {
          method: 'PATCH',
          headers: { ...a.headers, Origin: 'https://foreign.invalid' },
          body: '{}',
        })
      ).status,
    ).toBe(403);
    for (const zone of [
      'auto',
      '+03:00',
      'No/Such_Zone',
      'UTC, UTC',
      'a'.repeat(101),
    ]) {
      expect(
        (
          await fetch(base + '/api/preferences', {
            headers: { ...a.headers, 'X-Client-Time-Zone': zone },
          })
        ).status,
      ).toBe(400);
    }
    const duplicate = new Headers(a.headers);
    duplicate.append('X-Client-Time-Zone', 'UTC');
    duplicate.append('X-Client-Time-Zone', 'UTC');
    expect(
      (await fetch(base + '/api/preferences', { headers: duplicate })).status,
    ).toBe(400);
    const conflict = await fetch(base + '/api/preferences', {
      method: 'PATCH',
      headers: a.headers,
      body: JSON.stringify({
        expectedRevision: '1',
        patch: { palette: 'default' },
      }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'PREFERENCES_VERSION_CONFLICT',
      message: 'PREFERENCES_VERSION_CONFLICT',
      correlationId: expect.any(String) as unknown,
    });
    expect(await row(a.user)).toEqual([]);
    expect(await row(b.user)).toEqual([]);
  });

  const stylePatch = { visualStyle: 'folio' } as const;
  const legacyPatch = {
    palette: 'saffron',
    timeZone: 'Europe/Berlin',
  } as const;
  it.each([
    { winner: 'style', firstPatch: stylePatch, secondPatch: legacyPatch },
    { winner: 'legacy', firstPatch: legacyPatch, secondPatch: stylePatch },
  ])(
    'serializes independent patches with the $winner write first and preserves both on retry',
    async ({ firstPatch, secondPatch }) => {
      const a = await actor();
      await f.pool.query(
        'INSERT INTO user_preferences(user_id,visual_style) VALUES($1,$2)',
        [a.user.sub, 'future-visual-style'],
      );
      const initial = await row(a.user);
      const issued = await f.sessions.transaction((db) =>
        f.sessions.issue(a.user, db),
      );
      const second = (await f.sessions.authenticate(issued.token))!.user;
      const stored = gate(),
        release = gate(),
        contended = gate();
      const save = repository.save.bind(
        repository,
      ) as PreferencesRepository['save'];
      const lock = repository.lock.bind(
        repository,
      ) as PreferencesRepository['lock'];
      jest.spyOn(repository, 'save').mockImplementationOnce(async (...args) => {
        const result = await save(...args);
        stored.release();
        await release.wait;
        return result;
      });
      jest
        .spyOn(repository, 'lock')
        .mockImplementationOnce(lock)
        .mockImplementationOnce((...args) => {
          const waiting = lock(...args);
          contended.release();
          return waiting;
        });
      const first = preferences.patch(a.user, {
        expectedRevision: '0',
        patch: firstPatch,
      });
      await stored.wait;
      const rejected = expect(
        preferences.patch(second, {
          expectedRevision: '0',
          patch: secondPatch,
        }),
      ).rejects.toThrow('PREFERENCES_VERSION_CONFLICT');
      try {
        await contended.wait;
        expect(await row(a.user)).toEqual(initial);
      } finally {
        release.release();
      }
      const committed = await first;
      expect(committed).toMatchObject({
        palette: 'default',
        timeZone: 'auto',
        visualStyle: 'classic',
        ...firstPatch,
        revision: '1',
      });
      await rejected;
      expect(await preferences.get(second)).toEqual(committed);
      const merged = await preferences.patch(second, {
        expectedRevision: committed.revision,
        patch: secondPatch,
      });
      expect(merged).toMatchObject({
        ...stylePatch,
        ...legacyPatch,
        revision: '2',
      });
      expect(await preferences.get(a.user)).toEqual(merged);
    },
  );

  it('rolls back failed/final-expired writes and never exposes an uncommitted preference', async () => {
    const a = await actor();
    const entered = gate(),
      release = gate();
    const save = repository.save.bind(
      repository,
    ) as PreferencesRepository['save'];
    const fail = jest
      .spyOn(repository, 'save')
      .mockImplementation(
        async (...args: Parameters<PreferencesRepository['save']>) => {
          await save(...args);
          entered.release();
          await release.wait;
          throw new Error('isolated rollback');
        },
      );
    const pending = preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { palette: 'rosewood' },
    });
    const outcome = pending.catch((e: Error) => e);
    await entered.wait;
    expect(await row(a.user)).toEqual([]);
    release.release();
    expect(((await outcome) as Error).message).toBe('isolated rollback');
    fail.mockRestore();
    expect(await row(a.user)).toEqual([]);
    const expire = jest
      .spyOn(f.sessions, 'final')
      .mockRejectedValue(new Error('AUTH_UNAUTHORIZED'));
    await expect(
      preferences.patch(a.user, {
        expectedRevision: '0',
        patch: { palette: 'rosewood' },
      }),
    ).rejects.toThrow('AUTH_UNAUTHORIZED');
    expire.mockRestore();
    expect(await row(a.user)).toEqual([]);
  });

  it('orders an admitted write before logout, then denies later writes from the revoked session', async () => {
    const a = await actor();
    const entered = gate(),
      release = gate();
    const save = repository.save.bind(
      repository,
    ) as PreferencesRepository['save'];
    jest
      .spyOn(repository, 'save')
      .mockImplementation(
        async (...args: Parameters<PreferencesRepository['save']>) => {
          const state = await save(...args);
          entered.release();
          await release.wait;
          return state;
        },
      );
    const pending = preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { palette: 'saffron' },
    });
    await entered.wait;
    const revoked = f.sessions.revoke(a.user.session!);
    release.release();
    expect((await pending).revision).toBe('1');
    expect(await revoked).toBe(true);
    await expect(
      preferences.patch(a.user, {
        expectedRevision: '1',
        patch: { palette: 'default' },
      }),
    ).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(await row(a.user)).toEqual([
      {
        palette: 'saffron',
        display_time_zone: 'auto',
        visual_style: 'classic',
        revision: '1',
      },
    ]);
  });

  it('rechecks revoke after middleware authentication while waiting for the SQL session row', async () => {
    const a = await actor();
    const blocker = await f.observer.connect();
    await blocker.query('BEGIN');
    try {
      await blocker.query(
        'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',
        [a.user.session!.id],
      );
      const entered = gate();
      const lock = f.sessions.lock.bind(f.sessions) as SessionService['lock'];
      jest
        .spyOn(f.sessions, 'lock')
        .mockImplementation((...args: Parameters<SessionService['lock']>) => {
          entered.release();
          return lock(...args);
        });
      const pending = preferences.patch(a.user, {
        expectedRevision: '0',
        patch: { palette: 'saffron' },
      });
      const outcome = pending.catch((e: Error) => e);
      await entered.wait;
      await blocker.query('COMMIT');
      expect(((await outcome) as Error).message).toBe('AUTH_UNAUTHORIZED');
      expect(await row(a.user)).toEqual([]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });

  it('uses one request-local zone for DST MyBoards bounds and freezes export formatting across a profile change', async () => {
    const a = await actor();
    const first = await f.board(a.user, 'closed'),
      second = await f.board(a.user, 'closed');
    await f.pool.query('UPDATE boards SET created_at=$2 WHERE id=$1', [
      first.id,
      '2026-03-29T21:59:59.999Z',
    ]);
    await f.pool.query('UPDATE boards SET created_at=$2 WHERE id=$1', [
      second.id,
      '2026-03-29T22:00:00Z',
    ]);
    await preferences.patch(a.user, {
      expectedRevision: '0',
      patch: { timeZone: 'Europe/Berlin' },
    });
    await f.sessions.read(a.user, async (db) => {
      const state = await preferences.resolve(db, a.user, 'Asia/Tokyo');
      const rows = await f.boards.myBoards(
        a.user,
        1,
        1,
        'all',
        db,
        { view: 'all', createdFrom: '2026-03-29', createdTo: '2026-03-29' },
        state.effectiveTimeZone,
      );
      expect(rows[0].boards.map((b) => b.id)).toContain(first.id);
      expect(rows[0].boards.map((b) => b.id)).not.toContain(second.id);
    });
    const exports = new ExportRepository(
      f.pool,
      f.sessions,
      f.service,
      preferences,
    );
    const options = exportOptions({ format: 'markdown', locale: 'en' });
    const frozen = await exports.capture(
      first.id,
      a.user,
      options,
      new AbortController().signal,
      undefined,
      'Asia/Tokyo',
    );
    expect(frozen.timeZone).toBe('Europe/Berlin');
    await preferences.patch(a.user, {
      expectedRevision: '1',
      patch: { timeZone: 'Asia/Tokyo' },
    });
    const renderer = new ExportService(exports, config);
    try {
      const bytes = await renderer.render(
        frozen.report,
        options,
        new AbortController().signal,
        frozen.timeZone,
      );
      expect(bytes.toString()).toContain('2026-03-29 23:59 Europe/Berlin');
      expect(bytes.toString()).not.toContain('Asia/Tokyo');
      await exports.handoff(
        first.id,
        a.user,
        frozen,
        new AbortController().signal,
        () => {},
      );
    } finally {
      await renderer.onModuleDestroy();
    }
    expect(
      (
        await f.sessions.read(a.user, (db: PoolClient) =>
          f.actionItems.repo.calendar(db),
        )
      ).timeZone,
    ).toBe('UTC');
  });
});
