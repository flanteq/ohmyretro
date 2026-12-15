import {
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Query,
  Body,
  Req,
  Header,
  HttpException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '../../auth/auth.context';
import { uuid, page } from '../../common/runtime-validation';
import { commandError, errorStatus } from '../board-command.types';
import { renameName } from '../board-name';
import { SeriesService } from './service';
@Controller('api/boards')
export class SeriesController {
  constructor(private readonly service: SeriesService) {}
  private async run<T>(
    req: Request,
    operation: (user: AuthUser) => Promise<T>,
    body?: unknown,
  ) {
    try {
      if (!req.auth?.isAuthenticated || !req.auth.user)
        throw new Error('AUTH_UNAUTHORIZED');
      return await operation(req.auth.user);
    } catch (error) {
      const failure = commandError(
        error,
        (body as { commandId?: string } | undefined)?.commandId,
      );
      throw new HttpException(failure, errorStatus(failure.code));
    }
  }
  private runForBoard<T>(
    req: Request,
    id: string,
    operation: (user: AuthUser, id: string) => Promise<T>,
    body?: unknown,
  ) {
    return this.run(
      req,
      (user) => {
        uuid(id, 'boardId');
        return operation(user, id.toLowerCase());
      },
      body,
    );
  }
  @Get('series/mine')
  @Header('Cache-Control', 'private, no-store')
  mine(@Req() req: Request) {
    return this.run(req, (user) => this.service.mine(user));
  }
  @Patch('series/:id/name')
  rename(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.run(req, (user) => {
      uuid(id, 'seriesId');
      return this.service.rename(user, id.toLowerCase(), renameName(body));
    });
  }
  @Get(':id/continuation')
  @Header('Cache-Control', 'no-store')
  context(@Req() req: Request, @Param('id') id: string) {
    return this.runForBoard(req, id, (user, key) =>
      this.service.context(user, key),
    );
  }
  @Post(':id/continue')
  continue(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.runForBoard(
      req,
      id,
      (user, key) => this.service.continue(user, key, body),
      body,
    );
  }
  @Get(':id/series/history')
  @Header('Cache-Control', 'no-store')
  history(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('page') requested?: string,
  ) {
    return this.runForBoard(req, id, (user, key) =>
      this.service.history(user, key, page(requested, 'page')),
    );
  }
  @Get(':id/series/action-items')
  @Header('Cache-Control', 'no-store')
  inherited(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('page') requested?: string,
  ) {
    return this.runForBoard(req, id, (user, key) =>
      this.service.inherited(user, key, page(requested, 'page')),
    );
  }
}
