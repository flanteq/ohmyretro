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
    res.status(404).json({ statusCode: 404, message: exception.message });
  }
}
