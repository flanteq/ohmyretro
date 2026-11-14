import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimitError } from './rate-limiter';
@Catch(HttpException, RateLimitError)
export class SecurityExceptionFilter implements ExceptionFilter {
  catch(error: HttpException | RateLimitError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    const req = host.switchToHttp().getRequest<Request>();
    const status = error instanceof RateLimitError ? 429 : error.getStatus();
    const original =
      error instanceof RateLimitError
        ? { message: 'RATE_LIMITED', retryAfterMs: error.retryAfterMs }
        : error.getResponse();
    const body =
      typeof original === 'object' && original
        ? (original as Record<string, unknown>)
        : { message: original };
    if (body.status === 'not_ready') {
      res.status(status).json(body);
      return;
    }
    const raw = typeof body.message === 'string' ? body.message : '';
    const message =
      req.originalUrl.split('?')[0] === '/api/users/avatar' && status === 413
        ? 'AVATAR_TOO_LARGE'
        : /^[A-Z][A-Z0-9_]{0,63}$/.test(raw)
          ? raw
          : `HTTP_${status}`;
    const retryAfterMs =
      typeof body.retryAfterMs === 'number' ? body.retryAfterMs : undefined;
    if (retryAfterMs !== undefined)
      res.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
    res.status(status).json({ ...body, message, code: message });
  }
}
