import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { static as serveStatic } from 'express';
import { join } from 'path';
import { SecuritySettings } from './auth/security.settings';
import { AppModule } from './app.module';
import { NotFoundExceptionFilter } from './frontend/notfound.exception';
import { validatePolicies } from './boards/boards.policy';
import { avatarAssets } from './auth/avatar-assets';

export async function bootstrap(
  config: import('../scripts/app-config.cjs').AppConfig,
) {
  validatePolicies();
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
  );
  app.set('trust proxy', app.get(SecuritySettings).trusted);
  app.use(
    '/assets',
    serveStatic(join(process.cwd(), 'client-dist', 'assets'), {
      immutable: true,
      maxAge: '1y',
    }),
  );
  app.use('/avatars', ...avatarAssets());
  app.useGlobalFilters(new NotFoundExceptionFilter());
  app.enableShutdownHooks();
  await app.listen(3000);
}
