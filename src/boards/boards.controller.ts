import { RateLimiter } from '../auth/rate-limiter';
import { SessionService } from '../auth/session.service';
import { COLUMN_COLORS } from '../columns/column-colors';
import { BoardsGateway } from './boards.gateway';
import { BoardsService } from './boards.service';
import {
  Controller,
  Get,
  Delete,
  Param,
  Post,
  Req,
  Query,
  Body,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';
import { CommentsService } from 'src/comments/comments.service';
import { PermissionService } from '../permissions/permissions.service';
import { BoardsRepository } from './boards.repository';
import * as bcrypt from 'bcrypt';
import { commandError, validateCommand } from './board-command.types';
import type { CommandInput } from './board-command.types';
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
      commandId: string;
      issuedAt: number;
    },
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();

    const user = auth.user!;
    if (typeof body.board_name !== 'string' || !body.board_name.trim())
      throw new BadRequestException('BOARD_EMPTY_NAME');
    if (
      !Array.isArray(body.columns) ||
      body.columns.length < 2 ||
      body.columns.length > 5 ||
      new Set(body.columns).size !== body.columns.length ||
      body.columns.some(
        (slot) => typeof slot !== 'string' || !/^[0-4]$/.test(slot),
      )
    )
      throw new BadRequestException('BOARD_TOO_LESS_COLUMNS');
    if (
      !Array.isArray(body.column_names) ||
      body.columns.some(
        (slot) =>
          typeof body.column_names[Number(slot)] !== 'string' ||
          !body.column_names[Number(slot)].trim(),
      )
    )
      throw new BadRequestException('BOARD_NOT_ALL_COLUMN_NAMES');
    if (
      body.column_colors !== undefined &&
      (!Array.isArray(body.column_colors) ||
        body.columns.some(
          (slot) =>
            !COLUMN_COLORS.includes(
              body.column_colors![
                Number(slot)
              ] as (typeof COLUMN_COLORS)[number],
            ),
        ))
    )
      throw new BadRequestException('BOARD_INVALID_COLUMN_COLOR');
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
    const board = await this.boardsRepo.getBoardPassword(body.boardId);
    if (!board?.password_hash)
      throw new ForbiddenException('BOARD_INVALID_PASSWORD');
    const isValid = await bcrypt.compare(body.password, board.password_hash);
    if (!isValid) throw new ForbiddenException('BOARD_INVALID_PASSWORD');
    const result = await this.boardsGateway.httpPasswordJoin(
      body.boardId,
      auth.user!,
      body,
      board.password_hash,
    );
    this.check(result);
    return { ...(result.value ?? {}), ...this.meta(result) };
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
        ...(board ? { board } : {}),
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
        ...(board ? { board } : {}),
        ...this.meta(result),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.fail(error, body?.commandId);
    }
  }

  @Get('my')
  async getMyBoards(
    @Req() req: Request,
    @Query('ownerPage') ownerPage?: string,
    @Query('participantPage') participantPage?: string,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) {
      throw new UnauthorizedException();
    }
    const user = auth.user!;
    return this.sessions.read(user, (client) =>
      this.boardsService.getBoardsByUser(
        user,
        ownerPage,
        participantPage,
        client,
      ),
    );
  }

  @Delete(':id')
  async deleteBoard(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() body: CommandInput,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user!;
    try {
      const result = await this.boardsGateway.httpDelete(id, user, body);
      this.check(result);
      return { message: `BOARD_DELETED`, boardId: id, ...this.meta(result) };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.fail(error, body?.commandId);
    }
  }
  private meta<T extends { value?: unknown }>(result: T) {
    const meta = { ...result };
    delete meta.value;
    return meta;
  }
  private check<T extends { ok: boolean; status?: string }>(
    result: T,
  ): asserts result is T & { ok: true } {
    if (!result.ok) {
      const code = 'code' in result ? result.code : undefined;
      throw new HttpException(
        result,
        result.status === 'unknown'
          ? 503
          : code === 'AUTH_UNAVAILABLE'
            ? 503
            : code === 'SERVER_ERROR'
              ? 500
              : code === 'AUTH_UNAUTHORIZED'
                ? 401
                : code === 'RATE_LIMITED'
                  ? 429
                  : 400,
      );
    }
  }

  private fail(error: unknown, commandId?: string): never {
    const failure = commandError(error, commandId);
    throw new HttpException(
      failure,
      failure.retryable
        ? 503
        : failure.code === 'AUTH_UNAVAILABLE'
          ? 503
          : failure.code === 'SERVER_ERROR'
            ? 500
            : failure.code === 'AUTH_UNAUTHORIZED'
              ? 401
              : failure.code === 'RATE_LIMITED'
                ? 429
                : 400,
    );
  }
}
