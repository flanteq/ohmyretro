import { randomUUID } from 'node:crypto';
import {
  Catch,
  ArgumentsHost,
  ExceptionFilter,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { logicalPath } from '../config/app-path';
import { sendShell } from './shell';

@Catch(NotFoundException)
export class NotFoundExceptionFilter implements ExceptionFilter {
  constructor(private readonly basePath = '') {}
  catch(exception: NotFoundException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    const path = logicalPath(this.basePath, req.originalUrl);
    if (
      req.method === 'GET' &&
      path !== null &&
      !/^\/(api|assets|avatars|socket\.io)(\/|$)/i.test(path) &&
      req.accepts('html')
    ) {
      sendShell(res.status(404), this.basePath);
      return;
    }
    const code =
      exception.message === 'BOARD_NOT_FOUND' ? 'BOARD_NOT_FOUND' : 'HTTP_404';
    res.status(404).json({ code, message: code, correlationId: randomUUID() });
  }
}
