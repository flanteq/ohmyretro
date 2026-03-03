import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { join } from 'path';
import { NotFoundExceptionFilter } from './frontend/notfound.exception';
import { i18nMiddleware } from './i18n/i18n.middleware';
import { I18nService } from './i18n/i18n.service';
import cookieParser from 'cookie-parser';
import { validatePolicies } from './boards/boards.policy';

async function bootstrap() {
  validatePolicies();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const i18n = app.get(I18nService);

  const viewsPath = join(__dirname, '..', 'src/frontend/views');
  const partialsPath = join(viewsPath, 'partials');

  // Renderer
  app.setBaseViewsDir(viewsPath);
  app.setViewEngine('hbs');

  // Including hbs & partials
  const hbs = require('hbs');
  hbs.registerPartials(partialsPath);
  hbs.registerPartials(join(partialsPath, 'sidebar'));
  hbs.registerPartials(join(partialsPath, 'login'));

  // HBS helpers
  hbs.registerHelper('eq', (a, b) => a === b);
  hbs.registerHelper('isOwner', (board, auth) => board?.owner_id === auth?.user?.sub);
  hbs.registerHelper('isBoard', pageType => pageType === 'board');
  hbs.registerHelper('isMyBoards', pageType => pageType === 'myboards');
  hbs.registerHelper('isGuest', (auth) => auth?.user.type === 'guest');

  app.use(cookieParser());
  app.use(i18nMiddleware(i18n));
  app.useGlobalFilters( new NotFoundExceptionFilter() );

  await app.init();
  await app.listen(3000);
}
bootstrap();
