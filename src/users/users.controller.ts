import {
  AvatarUploadInterceptor,
  avatarMemoryStorage,
} from './avatar-upload.interceptor';
import {
  Controller,
  Post,
  Delete,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  CanActivate,
  ExecutionContext,
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
  Req,
  HttpException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { BoardsGateway } from '../boards/boards.gateway';
import { avatarStore } from '../auth/avatar.util';
import { AvatarMetadataService } from '../auth/avatar-metadata.service';
import { RateLimiter, RateLimitError } from '../auth/rate-limiter';
@Injectable()
export class AvatarGuard implements CanActivate {
  constructor(private readonly rates: RateLimiter) {}
  canActivate(context: ExecutionContext) {
    const auth = context.switchToHttp().getRequest<Request>().auth;
    if (!auth?.user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    if (auth.user.type === 'guest')
      throw new ForbiddenException('GUESTS_FORBIDDEN');
    try {
      this.rates.take('avatar', auth.user.sub);
    } catch (error) {
      if (error instanceof RateLimitError)
        throw new HttpException(
          {
            code: error.message,
            message: error.message,
            retryAfterMs: error.retryAfterMs,
          },
          429,
        );
      throw error;
    }
    return true;
  }
}
@Controller('api/users')
@UseGuards(AvatarGuard)
export class UsersController {
  constructor(
    private readonly avatars: AvatarMetadataService,
    private readonly gateway: BoardsGateway,
  ) {}
  @Post('avatar')
  @UseInterceptors(
    AvatarUploadInterceptor,
    FileInterceptor('avatar', {
      storage: avatarMemoryStorage,
      limits: {
        fileSize: 1048576,
        files: 1,
        fields: 0,
        parts: 2,
        fieldNameSize: 64,
        headerPairs: 32,
      },
    }),
  )
  async uploadAvatar(
    @UploadedFile() file: Express.Multer.File,
    @Req() req: Request,
  ) {
    if (!file) throw new BadRequestException('AVATAR_NO_FILE');
    const buffer = await avatarStore.decode(file.buffer);
    return this.apply(req, buffer);
  }
  @Delete('avatar')
  async deleteAvatar(@Req() req: Request) {
    return this.apply(req, null);
  }
  private async apply(req: Request, bytes: Buffer | null) {
    const user = req.auth!.user!;
    const avatarUrl = await this.avatars.change(user, bytes);
    user.avatarUrl = avatarUrl;
    try {
      await this.gateway.notifyUserUpdated(user);
    } catch {
      /* Committed metadata is repaired by progress if live delivery fails. */
    }
    return { ok: true, avatarUrl };
  }
}
