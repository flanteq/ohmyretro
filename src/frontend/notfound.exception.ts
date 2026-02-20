import { Catch, ArgumentsHost, ExceptionFilter, HttpException, NotFoundException } from '@nestjs/common';
import { Request, Response } from 'express';
import { getAuthContext } from '../auth/auth.helper';

@Catch(NotFoundException)
export class NotFoundExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    const auth = getAuthContext( req );
    if( !auth.isAuthenticated && req.headers.accept?.includes('text/html') ) {
      return res.redirect(`/?redirect=${encodeURIComponent(req.originalUrl)}`);
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status === 404 && req.headers.accept?.includes('text/html')) {
      return res.status(404).render('pages/404', {
        layout: `layouts/main`,
        pageType: 'error',
        path: req.originalUrl,
      });
    }
    res.status(status).json({
      statusCode: status,
      path: req.originalUrl,
      message:
        exception instanceof HttpException ? exception.getResponse() : 'Internal error',
    });
  }
}
