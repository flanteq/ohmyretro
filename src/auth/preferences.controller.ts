import {
  Body,
  Controller,
  Get,
  Header,
  Patch,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PreferencesService } from './preferences.service';
import {
  clientTimeZone,
  noPreferenceQuery,
  preferencesPatch,
} from './preferences.validation';

@Controller('api/preferences')
export class PreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Req() req: Request, @Query() query: Record<string, unknown>) {
    const user = req.auth?.user;
    if (!user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    noPreferenceQuery(query);
    return this.preferences.get(user, clientTimeZone(req));
  }

  @Patch()
  @Header('Cache-Control', 'private, no-store')
  patch(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    const user = req.auth?.user;
    if (!user) throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    noPreferenceQuery(query);
    return this.preferences.patch(
      user,
      preferencesPatch(body),
      clientTimeZone(req),
    );
  }
}
