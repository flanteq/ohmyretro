import { Controller, Post, Delete, UploadedFile, UseInterceptors, BadRequestException, UnauthorizedException, Req, Res } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { getAvatarUrl } from '../auth/avatar.util';
import type { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { AuthService } from '../auth/auth.service';
import { BoardsGateway } from 'src/boards/boards.gateway';

@Controller('api/users')
export class UsersController {
  constructor(
    private readonly authService: AuthService,
    private readonly boardsGateway: BoardsGateway
  ) {}
  @Post('avatar')
  @UseInterceptors(FileInterceptor('avatar'))
  async uploadAvatar(
    @UploadedFile() file: Express.Multer.File,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    if (auth.user.type == "guest") throw new BadRequestException('GUESTS_FORBIDDEN');
    if (!file) throw new BadRequestException('AVATAR_NO_FILE');

    const ext = this.getExtension(file.mimetype);
    if (!ext) throw new BadRequestException('AVATAR_FILETYPE_ALLOWED');

    const avatarsDir = path.join(process.cwd(), 'static', 'avatars');
    fs.mkdirSync(avatarsDir, { recursive: true });
    const targetPath = path.join(avatarsDir, `${auth.user.sub}.${ext}`);
    const p = path.join(avatarsDir, `${auth.user.sub}.png`);
    if ( fs.existsSync(p) ) {
      fs.unlinkSync(p);
    }
    fs.writeFileSync(targetPath, file.buffer);
    const avatarUrl = getAvatarUrl(auth.user.sub);
    auth.user.avatarUrl = avatarUrl;

    await this.boardsGateway.notifyUserUpdated( auth.user );
    return {
      ok: true,
      avatarUrl: avatarUrl
    };
  }

  @Delete('avatar')
  async deleteAvatar(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ) {
    const auth = (req as any).auth;
    if (!auth?.isAuthenticated) throw new UnauthorizedException();
    if (auth.user.type == "guest") throw new BadRequestException('GUESTS_FORBIDDEN');
    const avatarsDir = path.join(process.cwd(), 'static', 'avatars');
    const p = path.join(avatarsDir, `${auth.user.sub}.png`);
    if ( fs.existsSync(p) ) {
      fs.unlinkSync(p);
    }
    const avatarUrl = getAvatarUrl(auth.user.sub);
    auth.user.avatarUrl = avatarUrl;

    await this.boardsGateway.notifyUserUpdated( auth.user );
    return {
      ok: true,
      avatarUrl: avatarUrl
    };
  }

  private getExtension(mime: string): 'jpg' | 'png' | null {
    if (mime === 'image/png') return 'png';
    return null;
  }
}
