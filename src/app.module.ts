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
import { AiSummaryModule } from './ai-summary/module';
import { AnalyticsController } from './ai-analytics/controller';

@Module({
  imports: [
    DbModule,
    SecurityModule,
    BoardsModule,
    AuthModule,
    AiSummaryModule,
    ScheduleModule.forRoot(),
  ],
  controllers: [FrontendController, AnalyticsController],
  providers: [AppService],
})
export class AppModule implements NestModule {
  static register(config: AppConfig): DynamicModule {
    return { module: AppModule, imports: [AppConfigModule.register(config)] };
  }
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(cookieParser(), AuthContextMiddleware).forRoutes('*');
  }
}
