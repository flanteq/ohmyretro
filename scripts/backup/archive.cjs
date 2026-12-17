const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGzip, createGunzip } = require('node:zlib');
const {
  AVATAR,
  AVATAR_LIMIT,
  Failure,
  enoughSpace,
  openRegular,
  syncDirectory,
} = require('./files.cjs');

const BLOCK = 512;
const MAX_JSON = 16 * 1024 * 1024;
const DUMP = 'database.dump';
const AUTHENTICATION = 'authentication.json';
const MANIFEST = 'manifest.json';
const FORMAT_VERSION = 1;
const SHA256 = /^[0-9a-f]{64}$/;
const EMPTY_BLOCK = Buffer.alloc(BLOCK);

function invalid(message = 'The archive is malformed or incomplete.') {
  return new Failure('ARCHIVE_INVALID', message);
}

function round(size) {
  return (BLOCK - (size % BLOCK)) % BLOCK;
}

function checksum(block) {
  let value = 8 * 32;
  for (let index = 0; index < BLOCK; index++) {
    if (index < 148 || index >= 156) value += block[index];
  }
  return value;
}

function octalField(block, value, start, length) {
  block.write(
    value.toString(8).padStart(length - 1, '0'),
    start,
    length - 1,
    'ascii',
  );
}

function tarHeader(name, size) {
  const header = Buffer.alloc(BLOCK);
  const slash = name.lastIndexOf('/');
  const basename = slash < 0 ? name : name.slice(slash + 1);
  header.write(basename, 0, 100, 'ascii');
  if (slash >= 0) header.write(name.slice(0, slash), 345, 155, 'ascii');
  octalField(header, 0o600, 100, 8);
  octalField(header, 0, 108, 8);
  octalField(header, 0, 116, 8);
  if (size <= 0o77777777777) octalField(header, size, 124, 12);
  else {
    // GNU tar's positive base-256 number encoding extends the USTAR size limit.
    header[124] = 0x80;
    header.writeBigUInt64BE(BigInt(size), 128);
  }
  octalField(header, 0, 136, 12);
  header[156] = 48;
  header.write('ustar\0' + '00', 257, 8, 'ascii');
  header.write(
    checksum(header).toString(8).padStart(6, '0') + '\0 ',
    148,
    8,
    'ascii',
  );
  return header;
}

function tarNumber(bytes) {
  if (
    bytes[0] === 0x80 &&
    bytes.length === 12 &&
    bytes.subarray(1, 4).equals(Buffer.alloc(3))
  ) {
    const number = bytes.readBigUInt64BE(4);
    if (number <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(number);
    throw invalid();
  }
  const value = bytes.toString('latin1');
  if (!/^[0-7]+[\x00 ]*$/.test(value)) throw invalid();
  return Number.parseInt(value, 8);
}

function tarText(bytes) {
  const last = bytes.indexOf(0);
  const finish = last < 0 ? bytes.length : last;
  if (bytes.subarray(finish).some((byte) => byte !== 0)) throw invalid();
  return bytes.toString('latin1', 0, finish);
}

function parseHeader(header) {
  if (header.equals(EMPTY_BLOCK)) return null;
  if (
    header.toString('latin1', 257, 265) !== 'ustar\0' + '00' ||
    header[156] !== 48 ||
    tarNumber(header.subarray(148, 156)) !== checksum(header)
  )
    throw invalid();
  const base = tarText(header.subarray(0, 100));
  const prefix = tarText(header.subarray(345, 500));
  return {
    path: prefix ? `${prefix}/${base}` : base,
    size: tarNumber(header.subarray(124, 136)),
  };
}

async function* tarContents(work, records) {
  for (const record of records) {
    yield tarHeader(record.path, record.size);
    const handle = await openRegular(join(work, record.path));
    try {
      let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > record.size) throw invalid();
        yield chunk;
      }
      if (size !== record.size) throw invalid();
    } finally {
      await handle.close();
    }
    if (round(record.size)) yield EMPTY_BLOCK.subarray(0, round(record.size));
  }
  yield EMPTY_BLOCK;
  yield EMPTY_BLOCK;
}

async function publishArchive(root, work, name, records, signal) {
  const temporary = join(work, 'archive.partial');
  const destination = join(root, name);
  await pipeline(
    Readable.from(tarContents(work, records)),
    createGzip(),
    createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
    { signal },
  );
  const handle = await fs.open(temporary, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  try {
    // link(2) publishes a complete file atomically and cannot replace a name.
    await fs.link(temporary, destination);
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Failure(
        'BACKUP_NAME_EXISTS',
        'A backup with this name exists. Choose a new name.',
      );
    throw error;
  }
  await syncDirectory(root);
}

class TarReader {
  constructor(stream, signal) {
    this.stream = stream[Symbol.asyncIterator]();
    this.signal = signal;
    this.pending = Buffer.alloc(0);
  }

  async *read(size) {
    while (size) {
      this.signal.throwIfAborted();
      if (!this.pending.length) {
        const next = await this.stream.next();
        if (next.done) throw invalid();
        this.pending = next.value;
      }
      const available = Math.min(size, this.pending.length);
      yield this.pending.subarray(0, available);
      this.pending = this.pending.subarray(available);
      size -= available;
    }
  }

  async block(size) {
    const chunks = [];
    for await (const bytes of this.read(size)) chunks.push(bytes);
    return Buffer.concat(chunks, size);
  }

  async pad(size) {
    if ((await this.block(size)).some((value) => value !== 0)) throw invalid();
  }

  async eof() {
    const next = await this.stream.next();
    if (this.pending.length || !next.done) throw invalid();
  }
}

function parseManifest(bytes) {
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (!manifest || manifest.formatVersion !== FORMAT_VERSION)
    throw new Failure(
      'BACKUP_FORMAT_VERSION',
      'This backup format version is unsupported.',
    );
  if (
    typeof manifest.applicationVersion !== 'string' ||
    typeof manifest.createdAt !== 'string' ||
    !SHA256.test(manifest.buildFingerprint) ||
    !SHA256.test(manifest.avatarReferenceDigest) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length < 2 ||
    !Number.isSafeInteger(manifest.pendingJobs?.summary) ||
    manifest.pendingJobs.summary < 0 ||
    !Number.isSafeInteger(manifest.pendingJobs?.analytics) ||
    manifest.pendingJobs.analytics < 0
  )
    throw invalid();
  const names = new Set();
  let total = 0;
  for (const [index, file] of manifest.files.entries()) {
    if (
      !file ||
      typeof file.path !== 'string' ||
      (index === 0
        ? file.path !== AUTHENTICATION
        : index === 1
          ? file.path !== DUMP
          : !AVATAR.test(file.path)) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      !SHA256.test(file.sha256) ||
      names.has(file.path) ||
      (index === 0 && file.size > MAX_JSON) ||
      (index === 1 && file.size < 5) ||
      (index > 1 &&
        (file.size > AVATAR_LIMIT ||
          (file.path.split('/').length === 3 &&
            !file.path.endsWith(`/${file.sha256}.png`))))
    )
      throw invalid();
    names.add(file.path);
    total += file.size;
    if (!Number.isSafeInteger(total)) throw invalid();
  }
  return { manifest, total };
}

async function extractEntry(reader, entry, work) {
  const destination = join(work, entry.path);
  await fs.mkdir(join(destination, '..'), { recursive: true, mode: 0o700 });
  const handle = await fs.open(destination, 'wx', 0o600);
  const hash = createHash('sha256');
  try {
    for await (const chunk of reader.read(entry.size)) {
      hash.update(chunk);
      await handle.writeFile(chunk);
    }
  } finally {
    await handle.close();
  }
  await reader.pad(round(entry.size));
  if (hash.digest('hex') !== entry.sha256)
    throw new Failure(
      'ARCHIVE_HASH_MISMATCH',
      'An archive file failed its SHA-256 integrity check.',
    );
}

async function readArchive(root, work, name, signal, preflightManifest) {
  let handle;
  try {
    handle = await openRegular(join(root, name));
  } catch (error) {
    if (['ELOOP', 'ENOENT'].includes(error.code))
      throw new Failure(
        'ARCHIVE_UNAVAILABLE',
        'Use the name of a complete backup file in /backup.',
      );
    throw error;
  }
  const source = handle.createReadStream({ autoClose: false });
  const gunzip = createGunzip();
  // pipeline owns both streams and forwards failures to the reader; consume
  // the rejection here and await it after the streaming archive validation.
  const extraction = pipeline(source, gunzip, { signal }).then(
    () => null,
    (error) => error,
  );
  const reader = new TarReader(gunzip, signal);
  try {
    const metadata = parseHeader(await reader.block(BLOCK));
    if (
      metadata?.path !== MANIFEST ||
      metadata.size < 2 ||
      metadata.size > MAX_JSON
    )
      throw invalid();
    const { manifest, total } = parseManifest(
      await reader.block(metadata.size),
    );
    await reader.pad(round(metadata.size));
    await preflightManifest(manifest);
    await enoughSpace(root, total + manifest.files.length * BLOCK);
    for (const entry of manifest.files) {
      const header = parseHeader(await reader.block(BLOCK));
      if (header?.path !== entry.path || header.size !== entry.size)
        throw invalid();
      await extractEntry(reader, entry, work);
    }
    await reader.pad(2 * BLOCK);
    await reader.eof();
    const error = await extraction;
    if (error) throw error;
    const authentication = JSON.parse(
      await fs.readFile(join(work, AUTHENTICATION), 'utf8'),
    );
    if (
      !authentication ||
      typeof authentication !== 'object' ||
      Array.isArray(authentication)
    )
      throw invalid();
    return { manifest, authentication };
  } catch (error) {
    if (error instanceof Failure || signal.aborted || error.code === 'ENOSPC')
      throw error;
    throw invalid();
  } finally {
    source.destroy();
    gunzip.destroy();
    await extraction;
    await handle.close();
  }
}

module.exports = {
  AUTHENTICATION,
  DUMP,
  FORMAT_VERSION,
  MANIFEST,
  MAX_JSON,
  publishArchive,
  readArchive,
};
