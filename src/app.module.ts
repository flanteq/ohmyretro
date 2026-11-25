import { AppService } from './app.service';
import { AuthContextMiddleware } from './auth/auth.middleware';
import { SecurityModule } from './auth/security.module';
import { AuthModule } from './auth/auth.module';
import { BoardsModule } from './boards/boards.module';
import { AppConfigModule, type AppConfig } from './config/app-config';
import { DbModule } from './db/db.module';
import { FrontendController } from './frontend/frontend.controller';
import {
  DynamicModule,
  MiddlewareConsumer,
  Module,
  NestModule,
} from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { ScheduleModule } from '@nestjs/schedule';
import { I18nService } from './i18n/i18n.service';

@Module({
  imports: [
    DbModule,
    SecurityModule,
    BoardsModule,
    AuthModule,
    ScheduleModule.forRoot(),
  ],
  controllers: [FrontendController],
  providers: [AppService, I18nService],
})
export class AppModule implements NestModule {
  static register(config: AppConfig): DynamicModule {
    return { module: AppModule, imports: [AppConfigModule.register(config)] };
  }
  constructor(private readonly i18n: I18nService) {}

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(cookieParser(), AuthContextMiddleware).forRoutes('*');
  }
}
