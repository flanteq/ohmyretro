const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const ROOT = '/backup';
const AVATARS = path.resolve(__dirname, '../../static/avatars');
const AVATAR_LIMIT = 1024 * 1024;
const RESERVE = 16 * 1024 * 1024;
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const AVATAR = new RegExp(
  `^avatars/(?:${UUID}\\.png|${UUID}/[0-9a-f]{64}\\.png)$`,
);
const USER_DIRECTORY = new RegExp(`^${UUID}$`);
const LEGACY_TEMP = new RegExp(`^\\.${UUID}\\.${UUID}\\.tmp$`);
const VERSION_TEMP = new RegExp(`^\\.${UUID}\\.tmp$`);
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,112}\.tar\.gz$/;

class Failure extends Error {
  constructor(code, message, exit = 3) {
    super(message);
    this.code = code;
    this.exit = exit;
  }
}

async function syncDirectory(directory) {
  const handle = await fs.open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function backupMount() {
  try {
    const mounts = (await fs.readFile('/proc/self/mountinfo', 'utf8')).split(
      '\n',
    );
    if (
      !mounts.some((line) => line.split(' ')[4] === ROOT) ||
      (await fs.realpath(ROOT)) !== ROOT
    )
      throw new Failure(
        'BACKUP_MOUNT_REQUIRED',
        'Mount a dedicated persistent directory at /backup.',
      );
    await fs.access(ROOT, constants.R_OK | constants.W_OK | constants.X_OK);
    return ROOT;
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(
      'BACKUP_MOUNT_ACCESS',
      'Verify /backup is mounted and the administrator can read and write it.',
    );
  }
}

async function enoughSpace(directory, needed) {
  const stat = await fs.statfs(directory, { bigint: true });
  const available = stat.bsize * stat.bavail;
  if (available < BigInt(needed) + BigInt(RESERVE)) {
    const location = directory.startsWith(ROOT)
      ? '/backup'
      : 'avatar directory';
    throw new Failure(
      'INSUFFICIENT_SPACE',
      `Free more space on the ${location} filesystem (available ${available} bytes, need ${BigInt(needed) + BigInt(RESERVE)} bytes).`,
    );
  }
}

async function openRegular(file) {
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile())
      throw new Failure(
        'FILE_TYPE',
        'The data directory or archive contains an unexpected file type.',
      );
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function digestFile(file) {
  const handle = await openRegular(file);
  try {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      size += chunk.length;
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function writePrivate(file, bytes) {
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function checkAvatarRoot(writable = false) {
  try {
    if (
      (await fs.realpath(AVATARS)) !== AVATARS ||
      !(await fs.lstat(AVATARS)).isDirectory()
    )
      throw new Error();
    await fs.access(
      AVATARS,
      constants.R_OK | constants.X_OK | (writable ? constants.W_OK : 0),
    );
  } catch {
    throw new Failure(
      'AVATAR_DIRECTORY',
      'Provide the configured avatar directory as a readable, real directory and allow writes for restore.',
    );
  }
}

async function avatarInventory() {
  await checkAvatarRoot();
  const files = [];
  for (const root of await fs.readdir(AVATARS, { withFileTypes: true })) {
    if (root.isDirectory() && USER_DIRECTORY.test(root.name)) {
      for (const entry of await fs.readdir(path.join(AVATARS, root.name), {
        withFileTypes: true,
      })) {
        if (entry.isFile() && VERSION_TEMP.test(entry.name)) continue;
        files.push({ name: `avatars/${root.name}/${entry.name}`, entry });
      }
    } else if (!(root.isFile() && LEGACY_TEMP.test(root.name))) {
      files.push({ name: `avatars/${root.name}`, entry: root });
    }
  }
  let bytes = 0;
  for (const { name, entry } of files) {
    if (!entry.isFile() || !AVATAR.test(name))
      throw new Failure(
        'AVATAR_FILE_INVALID',
        'The avatar directory contains a path outside the supported avatar layout.',
      );
    const info = await fs.lstat(
      path.join(AVATARS, name.slice('avatars/'.length)),
    );
    if (!info.isFile() || info.size > AVATAR_LIMIT)
      throw new Failure(
        'AVATAR_FILE_INVALID',
        'An avatar has an unexpected file type or size.',
      );
    bytes += info.size;
  }
  return { names: files.map(({ name }) => name).sort(), bytes };
}

async function copyAvatars(work, names, signal) {
  const records = [];
  for (const name of names) {
    signal.throwIfAborted();
    const source = await openRegular(
      path.join(AVATARS, name.slice('avatars/'.length)),
    );
    let bytes;
    try {
      const limit = Buffer.alloc(AVATAR_LIMIT + 1);
      let size = 0;
      while (size < limit.length) {
        const { bytesRead } = await source.read(
          limit,
          size,
          limit.length - size,
          null,
        );
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > AVATAR_LIMIT)
        throw new Failure(
          'AVATAR_FILE_INVALID',
          'An avatar exceeds the supported size.',
        );
      bytes = limit.subarray(0, size);
    } finally {
      await source.close();
    }
    const destination = path.join(work, name);
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (name.split('/').length === 3 && path.basename(name) !== `${sha256}.png`)
      throw new Failure(
        'AVATAR_INTEGRITY',
        'A versioned avatar does not match its stored content hash.',
      );
    records.push({ path: name, size: bytes.length, sha256 });
  }
  return records;
}

async function assertAvatarReady(client, stage) {
  const { rows } = await client.query(
    'SELECT id::text,avatar_version,avatar_initialized FROM public.users WHERE NOT avatar_initialized OR avatar_version IS NOT NULL',
  );
  const { AvatarStore } = require('../../dist/auth/avatar.util.js');
  const store = new AvatarStore(path.join(stage, 'avatars'));
  for (const row of rows) {
    if (!row.avatar_initialized || !/^[0-9a-f]{64}$/.test(row.avatar_version))
      throw new Failure(
        'AVATAR_METADATA',
        'Complete the existing avatar import and verification before backing up.',
      );
    try {
      await store.verifyVersion(row.id, row.avatar_version);
    } catch {
      throw new Failure(
        'AVATAR_INTEGRITY',
        'A user references an avatar that is missing or fails the existing integrity check.',
      );
    }
  }
  return rows.map(({ id, avatar_version: version }) => ({ id, version }));
}

async function assertEmptyAvatars(bytes) {
  await checkAvatarRoot(true);
  // The target may be a mount point, so replace individual top-level entries.
  if ((await fs.readdir(AVATARS)).length)
    throw new Failure(
      'TARGET_AVATARS_NOT_EMPTY',
      'Restore requires an empty target avatar directory. Retain the current directory and mount a fresh one.',
    );
  await enoughSpace(AVATARS, bytes);
}

async function installAvatars(work, manifest, signal, installed) {
  const dirs = new Set([AVATARS]);
  for (const file of manifest.files.filter(({ path }) => AVATAR.test(path))) {
    signal.throwIfAborted();
    const destination = path.join(AVATARS, file.path.slice('avatars/'.length));
    const directory = path.dirname(destination);
    if (!dirs.has(directory)) {
      await fs.mkdir(directory, { mode: 0o700 });
      dirs.add(directory);
      installed.unshift({ path: directory, directory: true });
    }
    // Open exclusively before copying so both partial and complete files can be
    // removed by this attempt if SQL never commits.
    const handle = await fs.open(destination, 'wx', 0o600);
    installed.unshift({ path: destination });
    try {
      const bytes = await fs.readFile(path.join(work, file.path));
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  for (const directory of [...dirs].reverse()) await syncDirectory(directory);
}

async function removeInstalledAvatars(installed) {
  for (const entry of installed) {
    if (entry.directory) await fs.rmdir(entry.path);
    else await fs.unlink(entry.path);
  }
  await syncDirectory(AVATARS);
}

module.exports = {
  AVATAR,
  AVATAR_LIMIT,
  NAME,
  Failure,
  backupMount,
  enoughSpace,
  openRegular,
  digestFile,
  writePrivate,
  syncDirectory,
  avatarInventory,
  copyAvatars,
  assertAvatarReady,
  assertEmptyAvatars,
  installAvatars,
  removeInstalledAvatars,
};
