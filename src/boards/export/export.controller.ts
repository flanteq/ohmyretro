import {
  Body,
  Controller,
  Get,
  HttpException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { uuid } from '../../common/runtime-validation';
import { clientTimeZone } from '../../auth/preferences.validation';
import { isPublicErrorCode } from '../board-command.types';
import { ExportService } from './export.service';
import {
  assertExportActive,
  disposition,
  EXPORT_LIMITS,
  exportOptions,
} from './export.types';

@Controller('api/boards/:id/export')
export class ExportController {
  constructor(private readonly exports: ExportService) {}

  private scope(req: Request, res: Response, release?: () => void) {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('EXPORT_UNAVAILABLE'));
    const responseClose = () => {
      if (!res.writableFinished) abort();
    };
    const timer = setTimeout(() => {
      controller.abort(new Error('EXPORT_TIMEOUT'));
      if (res.headersSent && !res.writableFinished) res.destroy();
    }, EXPORT_LIMITS.requestMs);
    req.once('aborted', abort);
    res.once('close', responseClose);
    let unregister = () => {};
    const close = () => {
      clearTimeout(timer);
      req.removeListener('aborted', abort);
      res.removeListener('close', responseClose);
      unregister();
    };
    try {
      unregister = this.exports.registerScope(controller, () => {
        close();
        if (!res.writableFinished) res.destroy();
        release?.();
      });
    } catch (error) {
      close();
      release?.();
      throw error;
    }
    return {
      signal: controller.signal,
      close,
    };
  }

  @Get('status')
  async status(
    @Param('id') boardId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    uuid(boardId, 'boardId');
    clientTimeZone(req);
    const user = req.auth?.user;
    if (!user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    const scope = this.scope(req, res);
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      return await this.exports.repository.status(
        boardId.toLowerCase(),
        user,
        scope.signal,
      );
    } catch (error) {
      if (res.destroyed) return;
      this.fail(error);
    } finally {
      scope.close();
    }
  }

  @Post()
  async download(
    @Param('id') boardId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    uuid(boardId, 'boardId');
    const options = exportOptions(body);
    const deviceTimeZone = clientTimeZone(req);
    const user = req.auth?.user;
    if (!user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    const release = this.exports.acquire();
    const scope = this.scope(req, res, release);
    let handed = false,
      operationDone = false,
      responseDone = false;
    const cleanup = () => {
      if (!operationDone || (handed && !responseDone)) return;
      scope.close();
      res.removeListener('finish', finished);
      res.removeListener('close', finished);
      release();
    };
    const finished = () => {
      responseDone = true;
      cleanup();
    };
    res.once('finish', finished);
    res.once('close', finished);
    try {
      const frozen = await this.exports.repository.capture(
        boardId.toLowerCase(),
        user,
        options,
        scope.signal,
        () => this.exports.accept(user),
        deviceTimeZone,
      );
      const bytes = await this.exports.render(
        frozen.report,
        options,
        scope.signal,
        frozen.timeZone,
      );
      await this.exports.repository.handoff(
        boardId.toLowerCase(),
        user,
        frozen,
        scope.signal,
        () => {
          assertExportActive(scope.signal);
          if (res.destroyed) throw new Error('EXPORT_UNAVAILABLE');
          res.status(200);
          res.setHeader(
            'Content-Type',
            options.format === 'pdf'
              ? 'application/pdf'
              : 'text/markdown; charset=utf-8',
          );
          res.setHeader(
            'Content-Disposition',
            disposition(frozen.report.title, options.format),
          );
          res.setHeader('Content-Length', bytes.length);
          res.setHeader('Cache-Control', 'private, no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          handed = true;
          res.end(bytes);
        },
      );
    } catch (error) {
      // A read COMMIT can fail after HTTP enqueue. Never send a second response.
      if (!handed && !res.destroyed) this.fail(error);
    } finally {
      operationDone = true;
      cleanup();
    }
  }

  private fail(error: unknown): never {
    if (error instanceof Error && isPublicErrorCode(error.message)) throw error;
    if (error instanceof HttpException) throw error;
    throw new Error('EXPORT_UNAVAILABLE');
  }
}
