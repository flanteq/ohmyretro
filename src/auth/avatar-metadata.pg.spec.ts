import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { AvatarMetadataService } from './avatar-metadata.service';
import { AvatarStore } from './avatar.util';
import { r1Describe, r1Fixture } from '../../test/r1-fixture';
import express from 'express';
import { avatarAssets } from './avatar-assets';
import { stub } from '../../test/test-types';

r1Describe('R5.1 avatar metadata with isolated PostgreSQL/filesystem', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>;
  let directory: string;
  let store: AvatarStore;
  let avatars: AvatarMetadataService;
  const png = (background: string) =>
    sharp({ create: { width: 4, height: 4, channels: 4, background } })
      .png()
      .toBuffer();
  beforeEach(async () => {
    f = await r1Fixture();
    directory = await mkdtemp(join(tmpdir(), 'r51be-avatars-'));
    store = new AvatarStore(directory);
    avatars = new AvatarMetadataService(f.pool, f.sessions, store);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await f?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  const metadata = async (id: string) =>
    (
      await f.pool.query<{
        avatar_version: string | null;
        avatar_initialized: boolean;
      }>('SELECT avatar_version,avatar_initialized FROM users WHERE id=$1', [
        id,
      ])
    ).rows[0];

  it('imports legacy sources resumably, blocks unknown rows, preserves sources and renders batch metadata', async () => {
    const actor = await f.user('github');
    const absent = await f.user('github');
    const bytes = await png('red');
    await writeFile(join(directory, `${actor.sub}.png`), bytes);
    await f.pool.query('UPDATE users SET avatar_initialized=false');
    await expect(avatars.assertInitialized()).rejects.toThrow(
      'AVATAR_IMPORT_REQUIRED',
    );
    expect(await avatars.importLegacy(1)).toBe(1);
    expect(await avatars.importLegacy(1)).toBe(1);
    expect(await avatars.importLegacy(1)).toBe(0);
    await avatars.assertInitialized();
    const version = (await metadata(actor.sub)).avatar_version!;
    expect(
      await readFile(join(directory, actor.sub, `${version}.png`)),
    ).toEqual(bytes);
    expect(await readFile(join(directory, `${actor.sub}.png`))).toEqual(bytes);
    expect((await metadata(absent.sub)).avatar_version).toBeNull();
    const board = await f.board(actor);
    const users = await f.service.getUsersByBoard(board.id, undefined, [
      actor.sub,
      absent.sub,
    ]);
    expect(users.find((user) => user.id === actor.sub)?.avatarUrl).toContain(
      version,
    );
    expect(users.find((user) => user.id === absent.sub)?.avatarUrl).toBeNull();
    const fs = jest
      .spyOn(store, 'url')
      .mockRejectedValue(new Error('No hot filesystem reads'));
    await f.service.getUsersByBoard(board.id, undefined, [absent.sub]);
    expect(fs).not.toHaveBeenCalled();
  });

  it('serializes replace/delete, cleans unreferenced versions and does not restore old bytes after restart', async () => {
    const actor = await f.user('github');
    const original = await png('red');
    await writeFile(join(directory, `${actor.sub}.png`), original);
    const first = await avatars.change(actor, original);
    const firstVersion = (await metadata(actor.sub)).avatar_version;
    const second = await avatars.change(actor, await png('blue'));
    expect(second).not.toBe(first);
    expect(await readdir(join(directory, actor.sub))).not.toContain(
      `${firstVersion}.png`,
    );
    const operations = await Promise.all([
      avatars.change(actor, await png('green')),
      avatars.change(actor, null),
    ]);
    expect(operations[1]).toBeNull();
    expect(await metadata(actor.sub)).toEqual({
      avatar_version: null,
      avatar_initialized: true,
    });
    expect(await readdir(join(directory, actor.sub))).toEqual([]);
    expect(await readFile(join(directory, `${actor.sub}.png`))).toEqual(
      original,
    );
    const restarted = new AvatarMetadataService(
      f.pool,
      f.sessions,
      new AvatarStore(directory),
    );
    expect(await restarted.importLegacy()).toBe(0);
    expect(await restarted.verify(actor.sub)).toBeNull();
  });

  it('serves canonical current bytes while retained legacy originals return HTTP404 before and after deletion', async () => {
    const actor = await f.user('github');
    const bytes = await png('red');
    await writeFile(join(directory, `${actor.sub}.png`), bytes);
    const url = await avatars.change(actor, bytes);
    const app = express();
    app.use('/avatars', ...avatarAssets(directory));
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing test port');
      const base = `http://127.0.0.1:${address.port}`;
      const current = await fetch(base + url);
      expect(current.status).toBe(200);
      expect(Buffer.from(await current.arrayBuffer())).toEqual(bytes);
      expect((await fetch(`${base}/avatars/${actor.sub}.png`)).status).toBe(
        404,
      );
      await avatars.change(actor, null);
      expect((await fetch(base + url)).status).toBe(404);
      expect((await fetch(`${base}/avatars/${actor.sub}.png`)).status).toBe(
        404,
      );
      expect(await readFile(join(directory, `${actor.sub}.png`))).toEqual(
        bytes,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('keeps the current file and SQL pointer on definite rollback and resolves an uncertain outcome by reading metadata', async () => {
    const actor = await f.user('github');
    await avatars.change(actor, await png('red'));
    const before = await metadata(actor.sub);
    const final = jest
      .spyOn(f.sessions, 'final')
      .mockRejectedValueOnce(new Error('R51_FINAL_FAILURE'));
    await expect(avatars.change(actor, await png('blue'))).rejects.toThrow(
      'R51_FINAL_FAILURE',
    );
    expect(await metadata(actor.sub)).toEqual(before);
    await avatars.verify(actor.sub);
    expect((await readdir(join(directory, actor.sub))).length).toBe(2);
    final.mockRestore();
    const read = stub<typeof f.sessions.read>(f.sessions.read.bind(f.sessions));
    jest
      .spyOn(f.sessions, 'read')
      .mockImplementationOnce(async (user, operation) => {
        await read(user, operation);
        throw Object.assign(new Error('COMMIT_UNKNOWN'), {
          commitUnknown: true,
        });
      });
    const cleanup = jest.spyOn(avatars, 'cleanup');
    await expect(avatars.change(actor, await png('green'))).rejects.toThrow(
      'COMMIT_UNKNOWN',
    );
    expect(cleanup).not.toHaveBeenCalled();
    expect((await metadata(actor.sub)).avatar_version).not.toBe(
      before.avatar_version,
    );
    await avatars.verify(actor.sub);
    await avatars.cleanup(actor.sub);
    expect((await readdir(join(directory, actor.sub))).length).toBe(1);
  });

  it('reports missing/corrupt current assets without clearing SQL or deleting recovery sources', async () => {
    const actor = await f.user('github');
    const bytes = await png('red');
    await writeFile(join(directory, `${actor.sub}.png`), bytes);
    await avatars.change(actor, bytes);
    const before = await metadata(actor.sub);
    const file = join(directory, actor.sub, `${before.avatar_version}.png`);
    await writeFile(file, 'corrupt');
    await expect(avatars.cleanup(actor.sub)).rejects.toThrow(
      'AVATAR_VERSION_CORRUPT',
    );
    expect(await metadata(actor.sub)).toEqual(before);
    expect(await readFile(join(directory, `${actor.sub}.png`))).toEqual(bytes);
    await rm(file);
    await expect(avatars.verify(actor.sub)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await metadata(actor.sub)).toEqual(before);
    await rm(directory, { recursive: true });
    await f.pool.query(
      'UPDATE users SET avatar_version=NULL,avatar_initialized=false WHERE id=$1',
      [actor.sub],
    );
    await expect(avatars.importLegacy()).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await metadata(actor.sub)).avatar_initialized).toBe(false);
  });
});
