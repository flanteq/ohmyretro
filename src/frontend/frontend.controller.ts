import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { SessionService } from '../auth/session.service';
import {
  Controller,
  Get,
  Param,
  Req,
  Res,
  UnauthorizedException,
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { join } from 'path';
import { BoardsService } from '../boards/boards.service';
import {
  GLOBAL_POLICY,
  BOARD_POLICY,
  PHASE_POLICY,
  PHASE_TRANSITIONS,
} from '../boards/boards.policy';

@Controller()
export class FrontendController {
  constructor(
    private readonly boardsService: BoardsService,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly appConfig: AppConfig,
  ) {}

  @Get('api/ui')
  config() {
    return {
      displayTimeZone: this.appConfig.app.displayTimeZone,
      serverTime: Date.now(),
      providers: {
        google: this.appConfig.auth.google.enabled,
        github: this.appConfig.auth.github.enabled,
        ldap: this.appConfig.auth.ldap.enabled,
      },
      policies: {
        global: GLOBAL_POLICY,
        board: BOARD_POLICY,
        phase: PHASE_POLICY,
        transitions: PHASE_TRANSITIONS,
      },
    };
  }

  @Get('api/boards/:id/view')
  async board(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ) {
    const auth = req.auth;
    if (!auth?.isAuthenticated || !auth.user) throw new UnauthorizedException();
    return this.sessions.read(auth.user, async (client) => {
      const board = await this.boardsService.getBoardById(id, client);
      if (!board) throw new NotFoundException('BOARD_NOT_FOUND');
      const role = await this.boardsService.roleGet(id, auth.user!.sub, client);
      if (!role) return { board: { id, name: board.name }, needsAccess: true };
      return { board, role, needsAccess: false };
    });
  }

  @Get('icon.png')
  icon(@Res() res: Response) {
    return res.sendFile(join(process.cwd(), 'client-dist', 'icon.png'));
  }

  @Get(['/', '/myboards', '/my-action-items', '/profile', '/board/:id'])
  shell(@Res() res: Response) {
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(join(process.cwd(), 'client-dist', 'index.html'));
  }
}
