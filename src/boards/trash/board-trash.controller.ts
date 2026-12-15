import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { CommandInput } from '../board-command.types';
import { commandError, errorStatus } from '../board-command.types';
import { BoardTrashService } from './board-trash.service';
@Controller('api/boards')
export class BoardTrashController {
  constructor(private readonly trash: BoardTrashService) {}
  private async run<T>(
    req: Request,
    operation: (user: NonNullable<Request['auth']>['user'] & {}) => Promise<T>,
    commandId?: string,
  ) {
    try {
      if (!req.auth?.isAuthenticated || !req.auth.user)
        throw new Error('AUTH_UNAUTHORIZED');
      return await operation(req.auth.user);
    } catch (error) {
      const result = commandError(error, commandId);
      throw new HttpException(result, errorStatus(result.code));
    }
  }
  @Get('trash') @Header('Cache-Control', 'private, no-store') list(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.run(req, (user) => {
      if (Object.keys(query).some((k) => k !== 'page'))
        throw new Error('VALIDATION_ERROR');
      return this.trash.list(user, query.page);
    });
  }
  @Delete('trash') @HttpCode(200) clear(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    return this.run(req, async (user) => ({
      message: 'BOARD_TRASH_CLEARED',
      deleted: await this.trash.clear(user, body),
    }));
  }
  @Post(':id/restore') @HttpCode(200) restore(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: CommandInput & { expectedRevision: string; confirmed: true },
  ) {
    return this.run(
      req,
      async (user) => ({
        message: 'BOARD_RESTORED',
        boardId: id,
        ...(await this.trash.restore(user, id, body)),
      }),
      body?.commandId,
    );
  }
  @Delete('trash/:id') purge(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: CommandInput & { expectedRevision: string; confirmed: true },
  ) {
    return this.run(
      req,
      async (user) => ({
        message: 'BOARD_PURGED',
        boardId: id,
        ...(await this.trash.purge(user, id, body)),
      }),
      body?.commandId,
    );
  }
}
