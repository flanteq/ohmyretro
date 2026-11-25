import { DynamicModule, Global, Module } from '@nestjs/common';
import type { AppConfig } from '../../scripts/app-config.cjs';
export type { AppConfig } from '../../scripts/app-config.cjs';
export const APP_CONFIG = Symbol('APP_CONFIG');
@Global()
@Module({})
export class AppConfigModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
