import { AuthContext } from './auth.context';
import { AuthUser } from './auth.context';
import { ConfigService } from '@nestjs/config';
import { getAvatarUrl } from './avatar.util';
import { Request } from 'express';
import * as jwt from 'jsonwebtoken';

export function getAuthToken(req: Request): string | undefined {
  return req.cookies?.token || req.headers['authorization']?.toString().replace('Bearer ', '').trim();
}

export function getAuthContext(req: Request): AuthContext {
  const config = new ConfigService();
  const JWT_SECRET = config.get<string>('JWT_SECRET');
  const token = getAuthToken(req);

  if (!JWT_SECRET) {
    throw new Error('JWT_SECRET is not defined');
  }

  if (!token) {
    return { user: null, isAuthenticated: false };
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET) as AuthUser;
    return {
      user: {
        ...payload,
        avatarUrl: getAvatarUrl(payload.sub)
      },
      isAuthenticated: true
    };
  } catch {
    return { user: null, isAuthenticated: false };
  }
}
