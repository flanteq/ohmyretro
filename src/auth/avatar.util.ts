import { existsSync, statSync } from 'fs';
import { join } from 'path';

export function getAvatarUrl(userId: string): string | null {
  const base = join(process.cwd(), 'static', 'avatars');

  const pngPath = join(base, `${userId}.png`);
  if (existsSync(pngPath)) {
    const { mtimeMs } = statSync(pngPath);
    return `/avatars/${userId}.png?t=${Math.floor(mtimeMs)}`;
  }

  return null;
}
