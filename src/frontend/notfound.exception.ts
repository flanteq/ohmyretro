import { randomUUID } from 'node:crypto';
import {
  Catch,
  ArgumentsHost,
  ExceptionFilter,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { join } from 'path';

@Catch(NotFoundException)
export class NotFoundExceptionFilter implements ExceptionFilter {
  catch(exception: NotFoundException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    if (
      req.method === 'GET' &&
      !/^\/(api|assets|avatars|socket\.io)(\/|$)/.test(req.path) &&
      req.accepts('html')
    ) {
      res
        .status(404)
        .sendFile(join(process.cwd(), 'client-dist', 'index.html'));
      return;
    }
    const code =
      exception.message === 'BOARD_NOT_FOUND' ? 'BOARD_NOT_FOUND' : 'HTTP_404';
    res.status(404).json({ code, message: code, correlationId: randomUUID() });
  }
}
