import type { Request } from 'express';
import type { AuthUserExtended } from './auth.context';
export function getAuthToken(req: Request): string | undefined {
  const token = (req.cookies as Record<string, string> | undefined)?.token;
  const header = req.headers.authorization;
  return (
    token ||
    (header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined)
  );
}
export function publicUser(user: AuthUserExtended) {
  return {
    sub: user.sub,
    name: user.name,
    type: user.type,
    avatarUrl: user.avatarUrl,
  };
}
