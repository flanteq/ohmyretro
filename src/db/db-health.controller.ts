import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DbService } from './db.service';

@Controller('api/health')
export class DbHealthController {
  constructor(private readonly database: DbService) {}

  @Get('live')
  @Header('Cache-Control', 'no-store')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready() {
    if (!(await this.database.ready()))
      throw new ServiceUnavailableException({ status: 'not_ready' });
    return { status: 'ready' };
  }
}
