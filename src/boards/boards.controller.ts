import { assertLifecycleGeneration } from './trash/board-lifecycle';
import { myBoardsQuery } from './my-boards-query';
import { clientTimeZone } from '../auth/preferences.validation';
import { pick, projectBoard, projectRefs } from './board-projections';
import { renameName } from './board-name';
import type { DurableSuccess } from './boards.gateway';
import {
  object,
  uuid,
  password,
  page,
  rejectAnonymousUpdate,
} from '../common/runtime-validation';
import { RateLimiter } from '../auth/rate-limiter';
import { SessionService } from '../auth/session.service';
import { BoardsGateway } from './boards.gateway';
import { BoardsService } from './boards.service';
import {
  Controller,
  Get,
  Delete,
  Param,
  Patch,
  Post,
  Req,
  Query,
  Body,
  UnauthorizedException,
  ForbiddenException,
  Header,
} from '@nestjs/common';
import type { Request } from 'express';
import { CommentsService } from 'src/comments/comments.service';
import { PermissionService } from '../permissions/permissions.service';
import { BoardsRepository } from './boards.repository';
import * as bcrypt from 'bcrypt';
import {
  commandError,
  validateCommand,
  errorStatus,
} from './board-command.types';
import type { CommandInput } from './board-command.types';
import type { DeleteConfirmation } from '../action-items/types';
import { HttpException } from '@nestjs/common';

@Controller('api/boards')
export class BoardsController {
  constructor(
    private readonly boardsService: BoardsService,
    private readonly boardsGateway: BoardsGateway,
    private readonly commentsService: CommentsService,
    private readonly permissionService: PermissionService,
    private readonly boardsRepo: BoardsRepository,
    private readonly sessions: SessionService,
    private readonly rates: RateLimiter,
  ) {}

  @Post()
  async createBoard(
    @Req() req: Request,
    @Body()
    body: {
      board_name: string;
      columns: string[];
      column_names: string[];
      column_colors?: string[];
      password?: string | null;
      hide_ideas?: boolean;
      hide_votes?: boolean;
      anonymous?: boolean;
      commandId: string;
      issuedAt: number;
    },
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();

    const user = auth.user!;
    object(body);
    let release: (() => void) | undefined;
    try {
      validateCommand(body);
      this.rates.take('actor', user.sub);
      release = this.rates.admit(user.sub, 'global');
      return await this.boardsService.createBoard(
        user,
        {
          name: body['board_name'],
          columns: body['columns'],
          column_names: body['column_names'],
          column_colors: body.column_colors,
          password: body.password ?? null,
          hide_ideas: body.hide_ideas,
          hide_votes: body.hide_votes,
          anonymous: body.anonymous,
        },
        body,
      );
    } catch (error) {
      this.fail(error, body.commandId);
    } finally {
      release?.();
    }
  }

  @Post('auth')
  async authBoard(
    @Req() req: Request,
    @Body() body: { boardId: string; password: string } & CommandInput,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    object(body);
    rejectAnonymousUpdate(body);
    uuid(body.boardId, 'boardId');
    validateCommand(body);
    password(body.password, false);
    const current = await this.boardsRepo.getBoardById(body.boardId);
    if (!current)
      throw new HttpException(
        commandError(new Error('BOARD_NOT_FOUND'), body.commandId),
        404,
      );
    assertLifecycleGeneration(current, body.expectedLifecycleGeneration);
    const board = await this.boardsRepo.getBoardPassword(body.boardId);
    if (!board)
      throw new HttpException(
        commandError(new Error('BOARD_NOT_FOUND'), body.commandId),
        404,
      );
    if (!board?.password_hash)
      throw new ForbiddenException('BOARD_INVALID_PASSWORD');
    const isValid = await bcrypt.compare(body.password, board.password_hash);
    if (
      !isValid &&
      current.is_guest &&
      !(await this.boardsRepo.getBoardById(body.boardId))
    )
      throw new HttpException(
        commandError(new Error('BOARD_NOT_FOUND'), body.commandId),
        404,
      );
    if (!isValid) throw new ForbiddenException('BOARD_INVALID_PASSWORD');
    const result = await this.boardsGateway.httpPasswordJoin(
      body.boardId,
      auth.user!,
      body,
      board.password_hash,
    );
    this.check(result);
    const role =
      result.value && 'client' in result.value
        ? pick(result.value, ['client', 'role'])
        : {};
    return { ...role, ...this.meta(result) };
  }

  @Post(':id/close')
  async handleCloseBoard(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() body: CommandInput,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user!;
    uuid(id, 'boardId');
    object(body);
    try {
      const result = await this.boardsGateway.httpPhase(
        id,
        user,
        'closed',
        'board:state:close',
        body,
      );
      this.check(result);
      const board = result.value;

      return {
        message: `BOARD_CLOSED`,
        ...(board ? { board: projectBoard(board) } : {}),
        ...this.meta(result),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.fail(error, body?.commandId);
    }
  }

  @Post(':id/reopen')
  async handleReopenBoard(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() body: CommandInput,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user!;
    uuid(id, 'boardId');
    object(body);
    try {
      const result = await this.boardsGateway.httpPhase(
        id,
        user,
        'created',
        'board:state:reopen',
        body,
      );
      this.check(result);
      const board = result.value;

      return {
        message: `BOARD_REOPENED`,
        ...(board ? { board: projectBoard(board) } : {}),
        ...this.meta(result),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.fail(error, body?.commandId);
    }
  }

  @Get('my')
  @Header('Cache-Control', 'no-store')
  async getMyBoards(
    @Req() req: Request,
    @Query('ownerPage') ownerPage?: string,
    @Query('participantPage') participantPage?: string,
    @Query('actionItems') actionItems?: string,
    @Query() query?: Record<string, unknown>,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) {
      throw new UnauthorizedException();
    }
    const user = auth.user!;
    const filters = myBoardsQuery(query ?? {});
    const deviceTimeZone = clientTimeZone(req);
    page(ownerPage, 'ownerPage');
    page(participantPage, 'participantPage');
    const result = await this.sessions.read(user, (client) =>
      this.boardsService.getBoardsByUser(
        user,
        ownerPage,
        participantPage,
        client,
        actionItems,
        filters,
        deviceTimeZone,
      ),
    );
    return { ...result, capacity: this.boardsGateway.capacitySnapshot() };
  }

  @Patch(':id/name')
  async renameBoard(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    let release: (() => void) | undefined;
    try {
      const { auth } = req;
      if (!auth?.isAuthenticated || !auth.user)
        throw new Error('AUTH_UNAUTHORIZED');
      uuid(id, 'boardId');
      const boardId = id.toLowerCase();
      const name = renameName(body);
      this.rates.take('actor', auth.user.sub);
      this.rates.take('board', boardId);
      release = this.rates.admit(auth.user.sub, boardId);
      return await this.boardsService.renameBoard(auth.user, boardId, name);
    } catch (error) {
      this.fail(error);
    } finally {
      release?.();
    }
  }

  @Delete(':id')
  async deleteBoard(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() body: DeleteConfirmation,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user!;
    uuid(id, 'boardId');
    object(body);
    try {
      const result = await this.boardsGateway.httpDelete(id, user, body);
      this.check(result);
      return { message: `BOARD_DELETED`, boardId: id, ...this.meta(result) };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.fail(error, body?.commandId);
    }
  }
  private meta(result: DurableSuccess) {
    return {
      ...pick(result, [
        'ok',
        'status',
        'commandId',
        'replayed',
        'needsSync',
        'lifecycle',
        'lifecycleGeneration',
      ]),
      result: {
        refs: projectRefs(result.result.refs),
        ...pick(result.result, ['resourceGone']),
      },
      stream:
        result.stream === null
          ? null
          : pick(result.stream, [
              'boardId',
              'joinRequestId',
              'subscriptionId',
              'epoch',
              'revision',
            ]),
    };
  }
  private check<T extends { ok: boolean; status?: string }>(
    result: T,
  ): asserts result is T & { ok: true } {
    if (!result.ok) {
      const code = 'code' in result ? result.code : undefined;
      throw new HttpException(
        result,
        errorStatus(typeof code === 'string' ? code : 'SERVER_ERROR'),
      );
    }
  }

  private fail(error: unknown, commandId?: string): never {
    const failure = commandError(error, commandId);
    throw new HttpException(failure, errorStatus(failure.code));
  }
}
