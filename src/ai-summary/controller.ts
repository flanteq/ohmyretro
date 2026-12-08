import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthUser } from '../auth/auth.context';
import { commandError, errorStatus } from '../boards/board-command.types';
import { InputError } from '../common/runtime-validation';
import { AiSummaryService, strictInput } from './service';
import { CatalogService, catalogRevision } from './catalog.service';
import { namedProfileId, profileVersion } from './named-profiles';

function user(req: Request, query: Record<string, unknown>): AuthUser {
  if (!req.auth?.user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
  if (Object.keys(query).length) throw new InputError();
  return req.auth.user;
}
async function untilClosed<T>(
  req: Request,
  response: Response,
  operation: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController();
  const closed = () => {
    if (!response.writableFinished) controller.abort();
  };
  const aborted = () => controller.abort();
  response.once('close', closed);
  req.once('aborted', aborted);
  if (req.aborted || response.destroyed) aborted();
  try {
    return await operation(controller.signal);
  } finally {
    response.removeListener('close', closed);
    req.removeListener('aborted', aborted);
  }
}
@Controller('api/preferences/ai-summary')
export class AiSummaryProfileController {
  constructor(
    private readonly service: AiSummaryService,
    private readonly catalog: CatalogService,
  ) {}
  @Get('models') @Header('Cache-Control', 'private, no-store') async models(
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Record<string, unknown>,
  ) {
    if (
      Object.keys(query).length !== 1 ||
      !Object.hasOwn(query, 'expectedRevision')
    )
      throw new InputError();
    catalogRevision(query.expectedRevision);
    return untilClosed(req, response, (signal) =>
      this.catalog.list(user(req, {}), query.expectedRevision, signal),
    );
  }
  @Get() @Header('Cache-Control', 'private, no-store') get(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.profileGet(user(req, query));
  }
  @Put() @Header('Cache-Control', 'private, no-store') put(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profilePut(user(req, query), body);
  }
  @Delete() @Header('Cache-Control', 'private, no-store') remove(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profilePut(user(req, query), body, true);
  }
}
@Controller('api/preferences/ai-profiles')
export class NamedAiProfileController {
  constructor(
    private readonly service: AiSummaryService,
    private readonly catalog: CatalogService,
  ) {}

  @Get() @Header('Cache-Control', 'private, no-store') get(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.profiles.read(user(req, query));
  }

  @Post() @Header('Cache-Control', 'private, no-store') create(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profiles.write(user(req, query), body);
  }

  @Put(':id') @Header('Cache-Control', 'private, no-store') update(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profiles.write(
      user(req, query),
      body,
      namedProfileId(id),
    );
  }

  @Put(':id/default') @Header('Cache-Control', 'private, no-store') makeDefault(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profiles.change(
      user(req, query),
      namedProfileId(id),
      body,
      false,
    );
  }

  @Delete(':id') @Header('Cache-Control', 'private, no-store') remove(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.profiles.change(
      user(req, query),
      namedProfileId(id),
      body,
      true,
    );
  }

  @Get(':id/models') @Header('Cache-Control', 'private, no-store') models(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Record<string, unknown>,
  ) {
    strictInput(query, ['expectedRevision']);
    const expectedRevision = query.expectedRevision;
    profileVersion(expectedRevision);
    const profileId = namedProfileId(id);
    return untilClosed(req, response, (signal) =>
      this.catalog.list(user(req, {}), expectedRevision, signal, { profileId }),
    );
  }

  @Post(':id/check')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  check(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    const actor = user(req, query);
    strictInput(body, ['expectedRevision']);
    const expectedRevision = body.expectedRevision;
    profileVersion(expectedRevision);
    const profileId = namedProfileId(id);
    return untilClosed(req, response, async (signal) => {
      await this.catalog.list(actor, expectedRevision, signal, {
        profileId,
        fresh: true,
      });
      return { ok: true, check: 'catalog', profileRevision: expectedRevision };
    });
  }
}
@Controller('api/boards/:id/ai-summary')
export class AiSummaryController {
  constructor(private readonly service: AiSummaryService) {}
  @Get('sharing-recipients')
  @Header('Cache-Control', 'private, no-store')
  sharingRecipients(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.sharingRecipients(user(req, query), id);
  }
  @Post('sharing-requests')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  requestSharing(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.requestSharing(user(req, query), id, body);
  }
  @Get('result/source') @Header('Cache-Control', 'private, no-store') source(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.source(user(req, query), id);
  }
  @Post('result/edit')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  edit(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.editResult(user(req, query), id, body),
    );
  }
  @Post('result/revert')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  revert(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.revertResult(user(req, query), id, body),
    );
  }
  @Post('result/confirm-freshness')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  confirmFreshness(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.confirmFreshness(user(req, query), id, body),
    );
  }
  @Get() @Header('Cache-Control', 'private, no-store') get(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.read(user(req, query), id);
  }
  @Get('commands/:commandId')
  @Header('Cache-Control', 'private, no-store')
  lookup(
    @Param('id') id: string,
    @Param('commandId') commandId: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.lookup(user(req, query), id, commandId);
  }
  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.preview(user(req, query), id, body);
  }
  private async command(body: unknown, operation: () => Promise<unknown>) {
    try {
      return await operation();
    } catch (error) {
      const id =
        body &&
        typeof body === 'object' &&
        'commandId' in body &&
        typeof body.commandId === 'string'
          ? body.commandId
          : undefined;
      const failure = commandError(error, id);
      throw new HttpException(failure, errorStatus(failure.code));
    }
  }
  @Post('jobs')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  enqueue(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.enqueue(user(req, query), id, body),
    );
  }
  @Post('jobs/:jobId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cancel(
    @Param('id') id: string,
    @Param('jobId') jobId: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.cancel(user(req, query), id, jobId, body),
    );
  }
  @Post('result/delete')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  deleteResult(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.command(body, () =>
      this.service.deleteResult(user(req, query), id, body),
    );
  }
}

@Controller('api/preferences/ai-profile-sharing')
export class AiProfileSharingController {
  constructor(private readonly service: AiSummaryService) {}

  @Get() @Header('Cache-Control', 'private, no-store') inbox(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ) {
    return this.service.sharing.inbox(user(req, query));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  accept(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.sharing.accept(user(req, query), id, body);
  }

  @Post(':id/decline')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  decline(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.sharing.decide(user(req, query), id, body, 'decline');
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  revoke(
    @Param('id') id: string,
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.service.sharing.decide(user(req, query), id, body, 'revoke');
  }
}
