import { IoAdapter } from '@nestjs/platform-socket.io';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Server, ServerOptions } from 'socket.io';
import { appPath } from './app-path';

export class BasePathIoAdapter extends IoAdapter {
  constructor(
    app: NestExpressApplication,
    private readonly basePath: string,
  ) {
    super(app);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    return super.createIOServer(port, {
      ...options,
      path: appPath(this.basePath, '/socket.io'),
    }) as Server;
  }
}
