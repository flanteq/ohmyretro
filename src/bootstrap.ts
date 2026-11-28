import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { static as serveStatic } from 'express';
import { join } from 'path';
import { SecuritySettings } from './auth/security.settings';
import { AppModule } from './app.module';
import { NotFoundExceptionFilter } from './frontend/notfound.exception';
import { validatePolicies } from './boards/boards.policy';
import { avatarAssets } from './auth/avatar-assets';
import { appPath, logicalPath } from './config/app-path';
import { BasePathIoAdapter } from './config/base-path-io.adapter';
import type { Request, Response, NextFunction } from 'express';
import type { AppConfig } from './config/app-config';

export function configureApplication(
  app: NestExpressApplication,
  config: AppConfig,
) {
  const basePath = config.app.basePath;
  app.set('trust proxy', app.get(SecuritySettings).trusted);
  if (basePath) {
    app.setGlobalPrefix(basePath.slice(1));
  }
  app.use((req: Request, res: Response, next: NextFunction) => {
    const rawPath = req.originalUrl.split('?')[0];
    if (
      logicalPath(basePath, rawPath) === null ||
      (basePath &&
        /\\|\/\/|%(?:25)*(?:2f|5c|2e)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(rawPath))
    ) {
      res.status(404).end();
      return;
    }
    if (
      basePath &&
      rawPath === basePath &&
      ['GET', 'HEAD'].includes(req.method)
    ) {
      res.redirect(308, `${basePath}/${req.originalUrl.slice(rawPath.length)}`);
      return;
    }
    next();
  });
  app.useWebSocketAdapter(new BasePathIoAdapter(app, basePath));
  app.use(
    appPath(basePath, '/assets'),
    serveStatic(join(process.cwd(), 'client-dist', 'assets'), {
      immutable: true,
      maxAge: '1y',
    }),
  );
  app.use(appPath(basePath, '/avatars'), ...avatarAssets());
  app.useGlobalFilters(new NotFoundExceptionFilter(basePath));
}

export async function bootstrap(
  config: import('../scripts/app-config.cjs').AppConfig,
) {
  validatePolicies();
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
  );
  configureApplication(app, config);
  app.enableShutdownHooks();
  await app.listen(3000);
}
