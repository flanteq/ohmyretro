import { AppService } from './app.service';
import { AuthContextMiddleware, AuthRedirectMiddleware } from './auth/auth.middleware';
import { AuthModule } from './auth/auth.module';
import { BoardsModule } from './boards/boards.module';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from './db/db.module';
import { FrontendController } from './frontend/frontend.controller';
import { join } from 'path';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import cookieParser from 'cookie-parser';
import { ScheduleModule } from '@nestjs/schedule';
import { I18nService } from './i18n/i18n.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'static'),
      exclude: ['/api'],
      serveRoot: '/'
    }),
    DbModule,
    BoardsModule,
    AuthModule,
    ScheduleModule.forRoot(),
  ],
  controllers: [
    FrontendController
  ],
  providers: [
    AppService,
    I18nService
  ],
})

export class AppModule implements NestModule {
  constructor(
    private readonly i18n: I18nService
  ) {};

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(cookieParser(), AuthContextMiddleware).forRoutes('*');
    consumer.apply(AuthRedirectMiddleware).forRoutes('api/auth');
  }
}
