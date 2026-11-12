import { AuthService } from './auth.service';
import { Controller, Post, Get, Body, Res, Req, UseGuards, Query } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { BoardsGateway } from '../boards/boards.gateway';
import { getAuthToken } from './auth.helper';

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly boardsGateway: BoardsGateway,
  ) {}
  @Get('me')
  getMe(@Req() req) {
    return (!req.auth?.isAuthenticated) ? { user: null } : { user: req.auth.user };
  }

  @Post('guest')
  async guestLogin(
    @Body() body: { username: string },
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.authService.loginGuest( body.username );
    res.cookie('token', result.token, {
      httpOnly: true,
      sameSite: 'lax'
    });
    return result;
  }

  @Post('ldap')
  @UseGuards(AuthGuard('ldap'))
  async ldapLogin(
    @Req() req,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ldapUSer = (req as any).user;
    const result = await this.authService.loginLdap( ldapUSer );
    res.cookie('token', result.token, {
      httpOnly: true,
      sameSite: 'lax'
    });

    return result;
  }

  @Get('google')
  @UseGuards(AuthGuard('google'))
  googleLogin( ) {
  }

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  async googleCallback(
    @Req() req: any,
    @Res() res: Response,
  ) {
    const oauthUser = (req as any).user;
    const redirect = req.cookies['auth_redirect'] || '/myboards';
    const result = await this.authService.loginOAuth(oauthUser);
    res.clearCookie('auth_redirect');
    res.cookie('token', result.token, {
      httpOnly: true,
      sameSite: 'lax',
    });
    return res.redirect(redirect);
  }

  @Get('github')
  @UseGuards(AuthGuard('github'))
  githubLogin() {
  }

  @Get('github/callback')
  @UseGuards(AuthGuard('github'))
  async githubCallback(@Req() req, @Res() res: Response) {
    const oauthUser = (req as any).user;
    const redirect = req.cookies['auth_redirect'] || '/myboards';
    const result = await this.authService.loginOAuth(oauthUser);
    res.clearCookie('auth_redirect');
    res.cookie('token', result.token, {
      httpOnly: true,
      sameSite: 'lax',
    });
    res.redirect(redirect);
  }

  @Post('logout')
  logout(
    @Req() req,
    @Res() res: Response
  ) {
    const token = getAuthToken(req);
    if (req.auth?.isAuthenticated && token)
      this.boardsGateway.disconnectSession(req.auth.user.sub, token);
    res.clearCookie('token');
    return res.json({ ok: true });
  }
}
