import { APP_CONFIG } from '../config/app-config';
import { Global, Module } from '@nestjs/common';
import { DB_OPTIONS, DbService, runtimeDatabaseConfig } from './db.service';
import { DbHealthController } from './db-health.controller';

@Global()
@Module({
  providers: [
    {
      provide: DB_OPTIONS,
      useFactory: runtimeDatabaseConfig,
      inject: [APP_CONFIG],
    },
    DbService,
    {
      provide: 'PG_POOL',
      useFactory: (database: DbService) => database.pool,
      inject: [DbService],
    },
  ],
  controllers: [DbHealthController],
  exports: ['PG_POOL', DbService],
})
export class DbModule {}
