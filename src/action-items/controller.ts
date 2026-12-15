import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUserExtended } from '../auth/auth.context';
import { commandError, errorStatus } from '../boards/board-command.types';
import { BoardsGateway } from '../boards/boards.gateway';
import { object, uuid } from '../common/runtime-validation';
import { ActionItemsService } from './service';
import {
  personalActionItemDashboardQuery,
  personalActionItemSectionsQuery,
} from './validation';

@Controller('api')
export class ActionItemsController {
  constructor(
    private readonly items: ActionItemsService,
    private readonly gateway: BoardsGateway,
  ) {}
  private async run<T>(
    req: Request,
    operation: (user: AuthUserExtended) => Promise<T>,
    commandId?: string,
  ) {
    try {
      if (!req.auth?.isAuthenticated || !req.auth.user)
        throw new Error('AUTH_UNAUTHORIZED');
      return await operation(req.auth.user);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const failure = commandError(error, commandId);
      throw new HttpException(failure, errorStatus(failure.code));
    }
  }
  @Get('action-items/my')
  @Header('Cache-Control', 'no-store')
  personal(
    @Req() req: Request,
    @Query('page') page?: unknown,
    @Query('filter') filter?: unknown,
    @Query('sort') sort?: unknown,
    @Query() query?: Record<string, unknown>,
  ) {
    return this.run(req, async (user) => {
      if (query?.view === 'dashboard')
        return this.items.personalList(
          user,
          personalActionItemDashboardQuery(query),
        );
      if (query?.view !== undefined)
        return this.items.personalSections(
          user,
          personalActionItemSectionsQuery(query),
        );
      return this.items.personal(user, page, undefined, filter, sort);
    });
  }
  @Get('action-items/my/:itemId')
  @Header('Cache-Control', 'no-store')
  personalDetail(@Req() req: Request, @Param('itemId') id: string) {
    return this.run(req, (user) => {
      uuid(id, 'actionItemId');
      return this.items.personal(user, undefined, id.toLowerCase());
    });
  }
  @Get('boards/:boardId/action-items')
  @Header('Cache-Control', 'no-store')
  list(@Req() req: Request, @Param('boardId') boardId: string) {
    return this.run(req, (user) => {
      uuid(boardId, 'boardId');
      return this.items.list(boardId.toLowerCase(), user);
    });
  }
  @Get('boards/:boardId/action-items/assignee-candidates')
  @Header('Cache-Control', 'no-store')
  candidates(@Req() req: Request, @Param('boardId') boardId: string) {
    return this.run(req, (user) => {
      uuid(boardId, 'boardId');
      return this.items.candidates(boardId.toLowerCase(), user);
    });
  }
  @Get('boards/:boardId/action-items/:itemId')
  @Header('Cache-Control', 'no-store')
  detail(
    @Req() req: Request,
    @Param('boardId') boardId: string,
    @Param('itemId') id: string,
  ) {
    return this.run(req, (user) => {
      uuid(boardId, 'boardId');
      uuid(id, 'actionItemId');
      return this.items.detail(boardId.toLowerCase(), id.toLowerCase(), user);
    });
  }
  @Get('boards/:boardId/delete-confirmation')
  @Header('Cache-Control', 'no-store')
  deleteConfirmation(@Req() req: Request, @Param('boardId') boardId: string) {
    return this.run(req, (user) => {
      uuid(boardId, 'boardId');
      return this.items.deleteConfirmation(boardId.toLowerCase(), user);
    });
  }
  @Post('boards/:boardId/action-items/:itemId/status')
  status(
    @Req() req: Request,
    @Param('boardId') boardId: string,
    @Param('itemId') id: string,
    @Body() body: unknown,
  ) {
    return this.run(
      req,
      async (user) => {
        uuid(boardId, 'boardId');
        uuid(id, 'actionItemId');
        object(body);
        if (
          Object.keys(body).some(
            (key) =>
              ![
                'commandId',
                'issuedAt',
                'expectedLifecycleGeneration',
                'expectedVersion',
                'status',
              ].includes(key),
          )
        )
          throw new Error('VALIDATION_ERROR');
        const result = await this.gateway.httpActionItemStatus(
          boardId,
          id,
          user,
          body,
        );
        if (!result.ok)
          throw new HttpException(result, errorStatus(result.code));
        return result;
      },
      typeof (body as { commandId?: unknown })?.commandId === 'string'
        ? (body as { commandId: string }).commandId
        : undefined,
    );
  }
  @Patch('boards/:boardId/action-items/:itemId')
  update(
    @Req() req: Request,
    @Param('boardId') boardId: string,
    @Param('itemId') id: string,
    @Body() body: unknown,
  ) {
    return this.run(
      req,
      async (user) => {
        uuid(boardId, 'boardId');
        uuid(id, 'actionItemId');
        object(body);
        if (
          Object.keys(body).some(
            (key) =>
              ![
                'commandId',
                'issuedAt',
                'expectedLifecycleGeneration',
                'expectedVersion',
                'patch',
              ].includes(key),
          )
        )
          throw new Error('VALIDATION_ERROR');
        const result = await this.gateway.httpActionItemUpdate(
          boardId,
          id,
          user,
          body,
        );
        if (!result.ok)
          throw new HttpException(result, errorStatus(result.code));
        return result;
      },
      typeof (body as { commandId?: unknown })?.commandId === 'string'
        ? (body as { commandId: string }).commandId
        : undefined,
    );
  }
  @Delete('boards/:boardId/action-items/:itemId')
  delete(
    @Req() req: Request,
    @Param('boardId') boardId: string,
    @Param('itemId') id: string,
    @Body() body: unknown,
  ) {
    return this.run(
      req,
      async (user) => {
        uuid(boardId, 'boardId');
        uuid(id, 'actionItemId');
        object(body);
        if (
          Object.keys(body).some(
            (key) =>
              ![
                'commandId',
                'issuedAt',
                'expectedLifecycleGeneration',
                'expectedVersion',
                'confirmed',
              ].includes(key),
          )
        )
          throw new Error('VALIDATION_ERROR');
        const result = await this.gateway.httpActionItemDelete(
          boardId,
          id,
          user,
          body,
        );
        if (!result.ok)
          throw new HttpException(result, errorStatus(result.code));
        return result;
      },
      typeof (body as { commandId?: unknown })?.commandId === 'string'
        ? (body as { commandId: string }).commandId
        : undefined,
    );
  }
}
