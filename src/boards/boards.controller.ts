import { COLUMN_COLORS } from '../columns/column-colors';
import { BoardsGateway } from './boards.gateway';
import { BoardsService } from './boards.service';
import { Controller, Get, Delete, Param, Post, Req, Query, Body, BadRequestException, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { CommentsService } from 'src/comments/comments.service';
import { PermissionService } from '../permissions/permissions.service';
import { BoardsRepository } from './boards.repository';
import * as bcrypt from 'bcrypt';

@Controller('api/boards')
export class BoardsController {
  constructor(
    private readonly boardsService: BoardsService,
    private readonly boardsGateway: BoardsGateway,
    private readonly commentsService: CommentsService,
    private readonly permissionService: PermissionService,
    private readonly boardsRepo: BoardsRepository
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
    },
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();

    const user = auth.user;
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
          typeof body.column_names[slot] !== 'string' ||
          !body.column_names[slot].trim(),
      )
    )
      throw new BadRequestException('BOARD_NOT_ALL_COLUMN_NAMES');
    if (
      body.column_colors !== undefined &&
      (!Array.isArray(body.column_colors) ||
        body.columns.some(
          (slot) =>
            !COLUMN_COLORS.includes(
              body.column_colors![slot] as (typeof COLUMN_COLORS)[number],
            ),
        ))
    )
      throw new BadRequestException('BOARD_INVALID_COLUMN_COLOR');
    return this.boardsService.createBoard(user, {
      name: body['board_name'],
      columns: body['columns'],
      column_names: body['column_names'],
      column_colors: body.column_colors,
      password: body.password ?? null,
    });
  }

  @Post('auth')
  async authBoard(
    @Req() req: Request,
    @Body() body: { boardId: string, password: string }
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const board = await this.boardsRepo.getBoardPassword( body.boardId );
    const isValid = await bcrypt.compare(body.password, board.password_hash);
    if (!isValid) throw new ForbiddenException('BOARD_INVALID_PASSWORD');
    return this.boardsService.roleSet( body.boardId, auth.user.sub, 'participant', 'protected' );
  }

  @Post(':id/close')
  async handleCloseBoard(
    @Param('id') id: string,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user;
    try {
      await this.permissionService.assertCan( user, id, 'board:state:close' );
      const board = await this.boardsRepo.changePhase( id, 'closed' );
      this.boardsGateway.notifyBoardPhase( board );
      console.log(`[board] Board ${board.name} manually closed`);
      return { message: `BOARD_CLOSED`, board };
    } catch( error ){
      throw new BadRequestException( error.message );
    }
  }

  @Post(':id/reopen')
  async handleReopenBoard(
    @Param('id') id: string,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user;
    try {
      await this.permissionService.assertCan( user, id, 'board:state:reopen' );
      const board = await this.boardsRepo.changePhase( id, 'created' );
      this.boardsGateway.notifyBoardPhase( board );
      console.log(`[board] Board ${board.name} manually reopened`);
      return { message: `BOARD_REOPENED`, board };
    } catch( error ){
      throw new BadRequestException( error.message );
    }
  }

  @Get('my')
  async getMyBoards(
    @Req() req: Request,
    @Query('ownerPage') ownerPage?: string,
    @Query('participantPage') participantPage?: string,
  ):Promise<any> {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) {
      throw new UnauthorizedException();
    }
    const user = auth.user;
    return this.boardsService.getBoardsByUser(
      user,
      ownerPage,
      participantPage,
    );
  }

  @Delete(':id')
  async deleteBoard(
    @Param('id') id: string,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    const user = auth.user;
    try {
      const board = await this.boardsService.getBoardById( id );
      await this.permissionService.assertCan( user, id, 'board:delete' );
      const deletedBoard = await this.boardsService.deleteBoard( id );
      this.boardsGateway.notifyBoardDeleted( id );
      return { message: `BOARD_DELETED`, boardId: deletedBoard.id };
    } catch( error ){
      throw new BadRequestException( error.message );
    }
  }

}
