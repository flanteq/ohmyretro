import { BoardsService } from '../boards/boards.service';
import { Controller, Get, Param, Res, Req, NotFoundException, Next } from '@nestjs/common';
import { getAuthContext } from '../auth/auth.helper';
import type { Response, Request } from 'express';
import { GLOBAL_POLICY, BOARD_POLICY, PHASE_POLICY } from 'src/boards/boards.policy';

@Controller()
export class FrontendController {
  constructor(
    private readonly boardsService: BoardsService
  ) {}

  @Get('/')
  index(
    @Req() req: Request,
    @Res() res: Response
  ) {
    const auth = (req as any).auth;
    if( auth.isAuthenticated ) {
      const redirect = typeof req.query.redirect === 'string' ? req.query.redirect : 'myboards';
      return res.redirect(redirect);
    }
    const redirect = req.query.redirect;
    const GOOGLE_ENABLED = process.env.GOOGLE_OAUTH === 'true' && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_CALLBACK_URL;
    const GITHUB_ENABLED = process.env.GITHUB_OAUTH === 'true' && process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET && process.env.GITHUB_CALLBACK_URL;
    const LDAP_ENABLED = process.env.LDAP_AUTH === 'true' && process.env.LDAP_BASE_DN && process.env.LDAP_USER_FILTER && process.env.LDAP_URL && process.env.LDAP_BIND_DN;
    const LDAP_REALM = ( process.env.LDAP_BASE_DN ) ? process.env.LDAP_BASE_DN.split(',').filter(part => part.toLowerCase().startsWith('dc=')).map(part => part.split('=')[1]).join('.') : "";

    res.render('pages/login', {
      layout: 'layouts/login',
      ldapEnabled: LDAP_ENABLED,
      ldapRealm: LDAP_REALM,
      googleOAuthEnabled: GOOGLE_ENABLED,
      githubOAuthEnabled: GITHUB_ENABLED,
      oauthEnabled: GOOGLE_ENABLED || GITHUB_ENABLED,
      redirect
    });
  }

  @Get('board/:id')
  async serveBoard(
    @Param('id') boardId: string,
    @Req() req: Request,
    @Res() res: Response
  ) {
    const auth = (req as any).auth;
    const board = await this.boardsService.getBoardById( boardId );

    if( !auth.isAuthenticated ) {
      return res.redirect(`/?redirect=${encodeURIComponent(req.originalUrl)}`);
    }
    if( !board ) throw new NotFoundException();
    const member = await this.boardsService.roleGet(boardId, auth.user.sub);
    const needAuth = ( board.board_type == 'protected' && !member );
    res.render('pages/board', {
      layout: 'layouts/main',
      pageType: 'board',
      extraScripts: ['/js/socket.io.min.js', '/js/classes/Utils/RolePickerController.js'],
      board,
      auth,
      needAuth,
      globalPolicy: JSON.stringify(GLOBAL_POLICY),
      boardPolicy: JSON.stringify(BOARD_POLICY),
      phasePolicy: JSON.stringify(PHASE_POLICY)
    });
  }

  @Get('/myboards')
  serveBoards(
    @Res() res: Response,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if( !auth.isAuthenticated ) {
      return res.redirect(`/?redirect=${encodeURIComponent(req.originalUrl)}`);
    }
    res.render('pages/myboards', {
      layout: 'layouts/main',
      pageType: 'myboards',
      extraScripts: [],
      auth
    });
  }

  @Get('/profile')
  serveSettings(
    @Res() res: Response,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if( !auth.isAuthenticated ) {
      return res.redirect(`/?redirect=${encodeURIComponent(req.originalUrl)}`);
    }

    res.render('pages/profile', {
      layout: 'layouts/main',
      pageType: 'profile',
      extraScripts: [],
      auth
    });
  }
}
