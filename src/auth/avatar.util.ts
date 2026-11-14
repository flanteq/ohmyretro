import { open, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { RateLimitError } from './rate-limiter';

const MAX_BYTES = 1048576;
type CacheEntry = {
  key: string;
  url?: string;
  pending?: Promise<string | null>;
};
export class AvatarStore {
  readonly directory = join(process.cwd(), 'static', 'avatars');
  private cache = new Map<string, CacheEntry>();
  private generations = new Map<string, object>();
  private queues = new Map<string, Promise<void>>();
  private decoding = 0;
  private generation(id: string) {
    let generation = this.generations.get(id);
    if (!generation) {
      if (this.generations.size >= 4096) {
        const first = this.generations.keys().next();
        if (!first.done) {
          this.generations.delete(first.value);
          this.cache.delete(first.value);
        }
      }
      generation = {};
      this.generations.set(id, generation);
    }
    return generation;
  }
  private changed(id: string) {
    this.cache.delete(id);
    this.generations.delete(id);
    this.generation(id);
  }
  async decode(buffer: Buffer) {
    if (buffer.length > MAX_BYTES)
      throw new PayloadTooLargeException('AVATAR_TOO_LARGE');
    if (this.decoding >= 2) throw new RateLimitError(1000);
    this.decoding++;
    try {
      if (
        !buffer
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      )
        throw new BadRequestException('AVATAR_INVALID_IMAGE');
      if (
        buffer.length < 33 ||
        buffer.readUInt32BE(16) > 2048 ||
        buffer.readUInt32BE(20) > 2048 ||
        buffer.readUInt32BE(16) * buffer.readUInt32BE(20) > 4194304
      )
        throw new BadRequestException('AVATAR_DIMENSIONS');
      const result = await sharp(buffer, {
        limitInputPixels: 4194304,
        failOn: 'warning',
        animated: false,
      })
        .png()
        .toBuffer();
      if (result.length > MAX_BYTES)
        throw new PayloadTooLargeException('AVATAR_TOO_LARGE');
      return result;
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof PayloadTooLargeException
      )
        throw error;
      throw new BadRequestException('AVATAR_INVALID_IMAGE');
    } finally {
      this.decoding--;
    }
  }
  async run<T>(id: string, operation: () => Promise<T>) {
    if (this.queues.size >= 4096 && !this.queues.has(id))
      throw new RateLimitError(1000);
    const result = (this.queues.get(id) || Promise.resolve()).then(operation);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.queues.set(id, tail);
    void tail.then(() => {
      if (this.queues.get(id) === tail) this.queues.delete(id);
    });
    return result;
  }
  async replace(id: string, buffer: Buffer) {
    await mkdir(this.directory, { recursive: true });
    const temp = join(this.directory, `.${id}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, buffer, { flag: 'wx', mode: 0o600 });
      await rename(temp, join(this.directory, `${id}.png`));
      this.changed(id);
    } finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    return this.contentUrl(id, buffer);
  }
  async remove(id: string) {
    await unlink(join(this.directory, `${id}.png`)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    this.changed(id);
    return null;
  }
  private contentUrl(id: string, buffer: Buffer) {
    return `/avatars/${id}.png?t=${createHash('sha256').update(buffer).digest('hex')}`;
  }
  async url(id: string): Promise<string | null> {
    const generation = this.generation(id);
    let file: Awaited<ReturnType<typeof open>>;
    try {
      file = await open(join(this.directory, `${id}.png`), 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const stat = await file.stat({ bigint: true });
      if (stat.size > BigInt(MAX_BYTES) || !stat.isFile()) return null;
      const key = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
      if (this.generations.get(id) !== generation)
        return this.contentUrl(id, await file.readFile());
      const previous = this.cache.get(id);
      if (previous?.key === key) {
        if (previous.url) return previous.url;
        if (previous.pending) return await previous.pending;
      }
      if (this.cache.size >= 4096) {
        const first = this.cache.keys().next();
        if (!first.done) this.cache.delete(first.value);
      }
      const entry: CacheEntry = { key };
      this.cache.set(id, entry);
      const pending = file.readFile().then((buffer) => {
        const url = this.contentUrl(id, buffer);
        if (
          this.generations.get(id) === generation &&
          this.cache.get(id) === entry
        )
          entry.url = url;
        return url;
      });
      entry.pending = pending;
      return await pending;
    } finally {
      await file.close();
    }
  }
}
export const avatarStore = new AvatarStore();
export function getAvatarUrl(id: string) {
  return avatarStore.url(id);
}
