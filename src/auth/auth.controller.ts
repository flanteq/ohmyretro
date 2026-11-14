import { AuthService } from './auth.service';
import {
  Controller,
  Post,
  Get,
  Body,
  Res,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import type { LdapIdentity, OAuthIdentity } from './identity.types';
import { SessionService } from './session.service';
import { SecuritySettings } from './security.settings';
import { publicUser } from './auth.helper';
import { getAvatarUrl } from './avatar.util';
import { OAuthGuard } from './oauth.guard';

type IdentityRequest<T> = Request & { user: T; oauthRedirect?: string };
@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessions: SessionService,
    private readonly settings: SecuritySettings,
  ) {}
  @Get('me')
  getMe(@Req() req: Request) {
    return {
      user: req.auth?.user ? publicUser(req.auth.user) : null,
      sessionId: req.auth?.sessionId || null,
    };
  }
  private async finish(
    result: Awaited<ReturnType<AuthService['loginGuest']>>,
    res: Response,
  ) {
    res.cookie(
      'token',
      result.token,
      this.settings.cookie(new Date(result.expiresAt)),
    );
    const user = {
      ...result.user,
      avatarUrl: await getAvatarUrl(result.user.sub),
    };
    return { user: publicUser(user), sessionId: result.sessionId };
  }
  @Post('guest')
  async guestLogin(
    @Body() body: { username: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.finish(await this.authService.loginGuest(body?.username), res);
  }
  @Post('ldap')
  @UseGuards(AuthGuard('ldap'))
  async ldapLogin(
    @Req() req: IdentityRequest<LdapIdentity>,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.finish(await this.authService.loginLdap(req.user), res);
  }
  @Get('google') @UseGuards(OAuthGuard) googleLogin() {}
  @Get('github') @UseGuards(OAuthGuard) githubLogin() {}
  @Get('google/callback')
  @UseGuards(OAuthGuard)
  async googleCallback(
    @Req() req: IdentityRequest<OAuthIdentity>,
    @Res() res: Response,
  ) {
    return this.callback(req, res);
  }
  @Get('github/callback')
  @UseGuards(OAuthGuard)
  async githubCallback(
    @Req() req: IdentityRequest<OAuthIdentity>,
    @Res() res: Response,
  ) {
    return this.callback(req, res);
  }
  private async callback(req: IdentityRequest<OAuthIdentity>, res: Response) {
    try {
      await this.finish(await this.authService.loginOAuth(req.user), res);
      return res.redirect(req.oauthRedirect || '/myboards');
    } catch {
      return res.redirect('/?authError=AUTH_OAUTH_FAILED');
    }
  }
  @Post('logout')
  async logout(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body?: { expectedSessionId?: string },
  ) {
    const expected =
      typeof body?.expectedSessionId === 'string'
        ? body.expectedSessionId
        : null;
    const h = req.auth?.user?.session;
    if (!h || expected !== h.id)
      return res.json({ ok: true, revoked: false, sessionId: expected });
    const revoked = await this.sessions.revoke(h);
    return res.json({ ok: true, revoked, sessionId: h.id });
  }
}
