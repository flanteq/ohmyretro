import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { OAuthStateStore } from './oauth-state.store';
import { appPath, logicalPath } from '../config/app-path';
@Injectable()
export class OAuthGuard implements CanActivate {
  constructor(
    private readonly state: OAuthStateStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const path =
      logicalPath(this.config.app.basePath, req.originalUrl)?.toLowerCase() ??
      '';
    const provider = path.startsWith('/api/auth/google') ? 'google' : 'github';
    if (!this.config.auth[provider].enabled) {
      res.redirect(
        appPath(this.config.app.basePath, '/?authError=AUTH_OAUTH_FAILED'),
      );
      return false;
    }
    try {
      if (req.query.error) {
        await this.state.consume(req, req.query.state);
        res.redirect(
          appPath(this.config.app.basePath, '/?authError=AUTH_OAUTH_FAILED'),
        );
        return false;
      }
      if (
        path.endsWith('/callback') &&
        (typeof req.query.code !== 'string' ||
          !req.query.code ||
          typeof req.query.state !== 'string')
      ) {
        res.redirect(
          appPath(this.config.app.basePath, '/?authError=AUTH_OAUTH_FAILED'),
        );
        return false;
      }
      return (await new (AuthGuard(provider))().canActivate(
        context,
      )) as boolean;
    } catch {
      res.redirect(
        appPath(this.config.app.basePath, '/?authError=AUTH_OAUTH_FAILED'),
      );
      return false;
    }
  }
}
