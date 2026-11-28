import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { getAuthToken } from './auth.helper';
import { SessionService } from './session.service';
import { SecuritySettings } from './security.settings';
import { RateLimiter, RateLimitError } from './rate-limiter';
import { logicalPath } from '../config/app-path';
@Injectable()
export class AuthContextMiddleware implements NestMiddleware {
  constructor(
    private readonly sessions: SessionService,
    private readonly settings: SecuritySettings,
    private readonly rates: RateLimiter,
  ) {}
  async use(req: Request, res: Response, next: NextFunction) {
    try {
      // Express matches route names without case sensitivity. Fold only this
      // classifier; the request URL, params and immutable command input stay intact.
      const path = logicalPath(
        this.settings.config.app.basePath,
        req.originalUrl,
      )?.toLowerCase();
      if (path === undefined) throw new NotFoundException();
      if (
        !path.startsWith('/api/') ||
        [
          '/api/ui',
          '/api/health',
          '/api/health/ready',
          '/api/health/live',
        ].includes(path)
      )
        return next();
      const api = path.startsWith('/api/');
      if (
        api &&
        !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        !this.settings.allowed(req.headers.origin)
      )
        throw new ForbiddenException('ORIGIN_FORBIDDEN');
      const ip = this.settings.ip(req);
      if (path === '/api/auth/guest' && req.method === 'POST')
        this.rates.take('guest', ip);
      if (path === '/api/auth/ldap' && req.method === 'POST')
        this.rates.take('ldap', ip);
      if (/^\/api\/auth\/(google|github)$/.test(path))
        this.rates.take('oauth', ip);
      const identity = await this.sessions.authenticate(getAuthToken(req));
      req.auth = identity
        ? {
            user: identity.user,
            isAuthenticated: true,
            sessionId: identity.session.id,
          }
        : { user: null, isAuthenticated: false, sessionId: null };
      const publicPath =
        /^\/api\/auth\//.test(path) ||
        [
          '/api/ui',
          '/api/health',
          '/api/health/ready',
          '/api/health/live',
        ].includes(path);
      if (api && !publicPath) {
        if (!identity) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
        if (req.headers['x-session-id'] !== identity.session.id)
          throw new ConflictException('SESSION_CHANGED');
      }
      if (identity && req.method === 'POST' && path === '/api/boards') {
        this.rates.take('create', identity.user.sub);
        this.rates.take('createIp', ip);
      }
      if (identity && req.method === 'POST' && path === '/api/boards/auth') {
        const body = req.body as { boardId?: unknown } | undefined;
        const board =
          typeof body?.boardId === 'string'
            ? body.boardId.slice(0, 64)
            : 'invalid';
        this.rates.take('password', `${identity.user.sub}:${board}`);
        this.rates.take('passwordIp', ip);
      }
      if (path === '/api/auth/me')
        res.setHeader('Cache-Control', 'private, no-store');
      next();
    } catch (error) {
      if (error instanceof RateLimitError) {
        res.setHeader('Retry-After', Math.ceil(error.retryAfterMs / 1000));
        next(
          new HttpException(
            {
              code: error.message,
              message: error.message,
              retryAfterMs: error.retryAfterMs,
            },
            429,
          ),
        );
      } else next(error);
    }
  }
}
