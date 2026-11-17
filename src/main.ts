import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { static as serveStatic } from 'express';
import { join } from 'path';
import { SecuritySettings } from './auth/security.settings';
import { AppModule } from './app.module';
import { NotFoundExceptionFilter } from './frontend/notfound.exception';
import { validatePolicies } from './boards/boards.policy';
import { avatarAssets } from './auth/avatar-assets';

async function bootstrap() {
  validatePolicies();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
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
  await app.listen(Number(process.env.APP_PORT) || 3000);
}
void bootstrap();
