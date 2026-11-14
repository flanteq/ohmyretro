import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  BadRequestException,
} from '@nestjs/common';
import { defer, finalize } from 'rxjs';
import type { Request } from 'express';
import type { StorageEngine } from 'multer';
import { RateLimitError } from '../auth/rate-limiter';
import { SecuritySettings } from '../auth/security.settings';

// Multer owns its stream error callback. On abort release the storage buffers
// before its parser callback settles, without decrementing Multer's counter twice.
export const avatarMemoryStorage: StorageEngine = {
  _handleFile(req, file, callback) {
    const chunks: Buffer[] = [];
    let size = 0;
    const abort = () =>
      file.stream.destroy(new BadRequestException('AVATAR_UPLOAD_ABORTED'));
    const cleanup = () => {
      req.off('aborted', abort);
      chunks.length = 0;
    };
    req.once('aborted', abort);
    file.stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
    });
    file.stream.once('error', cleanup);
    file.stream.once('end', () => {
      const buffer = Buffer.concat(chunks, size);
      cleanup();
      callback(null, { buffer, size });
    });
  },
  _removeFile(_req, file, callback) {
    delete (file as Partial<Express.Multer.File>).buffer;
    callback(null);
  },
};
@Injectable()
export class AvatarUploadInterceptor implements NestInterceptor {
  private total = 0;
  private readonly actors = new Map<string, number>();
  constructor(private readonly settings: SecuritySettings) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<Request>();
    const actor = req.auth!.user!.sub;
    if (req.aborted) throw new BadRequestException('AVATAR_UPLOAD_ABORTED');
    if (
      this.total >= this.settings.limits.uploads ||
      (this.actors.get(actor) || 0) >= this.settings.limits.uploadsPerActor
    )
      throw new RateLimitError(1000);
    this.total++;
    this.actors.set(actor, (this.actors.get(actor) || 0) + 1);
    const abort = () => {
      req.emit('error', new BadRequestException('AVATAR_UPLOAD_ABORTED'));
    };
    req.once('aborted', abort);
    const timer = setTimeout(
      () => req.destroy(new BadRequestException('AVATAR_UPLOAD_ABORTED')),
      this.settings.limits.uploadTimeoutMs,
    );
    timer.unref?.();
    return defer(() => next.handle()).pipe(
      finalize(() => {
        clearTimeout(timer);
        req.off('aborted', abort);
        if (req.file) delete (req.file as Partial<Express.Multer.File>).buffer;
        this.total--;
        const remaining = this.actors.get(actor)! - 1;
        if (remaining) this.actors.set(actor, remaining);
        else this.actors.delete(actor);
      }),
    );
  }
}
