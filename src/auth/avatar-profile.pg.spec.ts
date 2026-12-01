import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import type { PoolClient } from 'pg';
import { r1Fixture } from '../../test/r1-fixture';
import { AvatarStore } from './avatar.util';
import { AvatarMetadataService } from './avatar-metadata.service';

const profile =
  process.env.RUN_R51_AVATAR_PROFILE === '1' ? describe : describe.skip;
profile(
  'R5.1 matched avatar segment profile (not full progress or capacity)',
  () => {
    let f: Awaited<ReturnType<typeof r1Fixture>>;
    let directory: string;
    let store: AvatarStore;
    let avatars: AvatarMetadataService;
    let db: PoolClient;
    let board: Awaited<
      ReturnType<Awaited<ReturnType<typeof r1Fixture>>['board']>
    >;
    let actors: Awaited<
      ReturnType<Awaited<ReturnType<typeof r1Fixture>>['user']>
    >[];
    let ids: string[];
    let bytes: Buffer;
    const result: unknown[] = [];
    const publications: { present: number; elapsedMs: number }[] = [];
    const setup = { schemaMs: 0, actorsMs: 0, publications };
    beforeAll(async () => {
      const start = performance.now();
      f = await r1Fixture();
      directory = await mkdtemp(join(tmpdir(), 'r51be-avatar-profile-'));
      store = new AvatarStore(directory);
      avatars = new AvatarMetadataService(f.pool, f.sessions, store);
      db = await f.pool.connect();
      setup.schemaMs = performance.now() - start;
    }, 30000);
    beforeAll(async () => {
      const start = performance.now();
      const owner = await f.user('github');
      board = await f.board(owner);
      actors = [owner];
      for (let i = 1; i < 100; i += 10)
        actors.push(
          ...(await Promise.all(
            Array.from({ length: Math.min(10, 100 - i) }, () =>
              f.user('github'),
            ),
          )),
        );
      ids = actors.map((actor) => actor.sub);
      bytes = await sharp({
        create: { width: 8, height: 8, channels: 4, background: 'red' },
      })
        .png()
        .toBuffer();
      setup.actorsMs = performance.now() - start;
    }, 30000);
    describe.each([0, 50])('%i present avatars', (present) => {
      beforeAll(async () => {
        const start = performance.now();
        for (let i = 0; i < present; i += 10)
          await Promise.all(
            actors.slice(i, Math.min(i + 10, present)).map(async (actor) => {
              await writeFile(join(directory, `${actor.sub}.png`), bytes);
              await avatars.change(actor, bytes);
            }),
          );
        publications.push({ present, elapsedMs: performance.now() - start });
      }, 30000);
      it('compares identical SQL/users and files before/after metadata mapping', async () => {
        try {
          const before = async () => {
            const users = await f.service.getUsersByBoard(board.id, db, ids);
            await Promise.all(
              users.map(async (user) => ({
                ...user,
                avatarUrl: await store.url(user.id),
              })),
            );
            return Promise.all(
              users.map(
                async (user) => `${user.id}:${await store.url(user.id)}`,
              ),
            );
          };
          const after = async () =>
            (await f.service.getUsersByBoard(board.id, db, ids))
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((user) => `${user.id}:${user.avatarUrl}`);
          await before();
          await after();
          const opened = jest.spyOn(fs, 'open');
          const queried = jest.spyOn(db, 'query');
          const samples = { before: [] as number[], after: [] as number[] };
          const counts = {
            before: { open: 0, sql: 0 },
            after: { open: 0, sql: 0 },
          };
          for (let i = 0; i < 20; i++)
            for (const name of ['before', 'after'] as const) {
              const openCount = opened.mock.calls.length,
                sqlCount = queried.mock.calls.length;
              const start = performance.now();
              await (name === 'before' ? before() : after());
              samples[name].push(performance.now() - start);
              counts[name].open += opened.mock.calls.length - openCount;
              counts[name].sql += queried.mock.calls.length - sqlCount;
            }
          const summary = (name: 'before' | 'after') => {
            const values = [...samples[name]].sort((a, b) => a - b);
            return {
              medianMs: values[9],
              p95Ms: values[18],
              opensPerIteration: counts[name].open / 20,
              sqlPerIteration: counts[name].sql / 20,
            };
          };
          expect(counts.before.open).toBe(4000);
          expect(counts.after.open).toBe(0);
          expect(counts.before.sql).toBe(20);
          expect(counts.after.sql).toBe(20);
          result.push({
            users: 100,
            present,
            absent: 100 - present,
            iterations: 20,
            before: summary('before'),
            after: summary('after'),
            rawMs: samples,
            totals: counts,
          });
          opened.mockRestore();
          queried.mockRestore();
        } finally {
          jest.restoreAllMocks();
        }
      }, 30000);
    });
    afterAll(async () => {
      try {
        await writeFile(
          join(process.env.R51_EVIDENCE || tmpdir(), 'avatar-profile.json'),
          JSON.stringify(
            {
              scope:
                'Avatar segment only: same one users SQL, old duplicate FS URL resolution versus metadata mapping; warm application cache; Node open instrumentation; not full progress or an SLA',
              resources:
                'Node driver/app 1 CPU / 1536MiB; isolated PG16 0.5 CPU / 1GiB',
              setup,
              result,
            },
            null,
            2,
          ),
        );
      } finally {
        db?.release();
        jest.restoreAllMocks();
        await f?.close();
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    });
  },
);
