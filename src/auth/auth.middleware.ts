import { getAuthContext } from './auth.helper';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

@Injectable()
export class AuthContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction) {
    req.auth = getAuthContext( req );
    next();
  }
}

@Injectable()
export class AuthRedirectMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: Function) {
    const redirect = req.query.redirect as string;
    if (redirect) {
      res.cookie('auth_redirect', redirect, { httpOnly: true, sameSite: 'lax' });
    }
    next();
  }
}
