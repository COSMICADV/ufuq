import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Env } from '@ufuq/config';
import type { Locale } from '@ufuq/i18n';
import type { Request, Response } from 'express';

import { APP_ENV } from '../app.tokens.js';
import type { AuthContext } from '../auth/auth-context.js';
import { setSessionCookies } from '../auth/cookies.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestLocale } from '../common/request-locale.js';
import { OwnerKeyGuard } from '../owner/owner-key.guard.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import { AddTesterDto, CreateTestLabDto, OneLoginDto, SwitchDto } from './test-lab.dto.js';
import { TestLabService } from './test-lab.service.js';
import type { LabCompany, LabPayload } from './test-lab.service.js';

const uuid = new ParseUUIDPipe();

function origin(request: Request): { ipAddress: string | null; userAgent: string | null } {
  return { ipAddress: request.ip ?? null, userAgent: request.headers['user-agent'] ?? null };
}

/** The switcher: who the caller can become inside their own test lab. */
@Controller('test-lab')
export class TestLabController {
  constructor(
    @Inject(TestLabService) private readonly service: TestLabService,
    @Inject(APP_ENV) private readonly env: Env,
  ) {}

  @Get()
  async show(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LabPayload>> {
    return single(await this.service.show(ctx), { locale });
  }

  /** One login for the whole lab: every company's owner account takes the caller's. */
  @Post('one-login')
  @HttpCode(200)
  async oneLogin(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: OneLoginDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<{ email: string; moved: number; skipped: string[] }>> {
    return single(await this.service.oneLogin(ctx, dto.email), { locale });
  }

  @Post('switch')
  @HttpCode(200)
  async switchTo(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: SwitchDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @RequestLocale() locale: Locale,
  ): Promise<
    SingleResponse<{ role_key: string; kind: string; accessToken?: string; refreshToken?: string }>
  > {
    const { session, roleKey, kind } = await this.service.switchTo(
      ctx,
      dto.user_id,
      ctx.clientType,
      origin(request),
    );
    if (ctx.clientType === 'web') {
      setSessionCookies(response, this.env, session.token, session.expiresAt);
      return single({ role_key: roleKey, kind }, { locale });
    }
    return single(
      {
        role_key: roleKey,
        kind,
        accessToken: session.token,
        ...(session.refreshToken !== null ? { refreshToken: session.refreshToken } : {}),
      },
      { locale },
    );
  }
}

/** The platform owner builds labs (owner key; no tenant session). */
@Public()
@Controller('owner/test-labs')
@UseGuards(OwnerKeyGuard)
export class TestLabOwnerController {
  constructor(@Inject(TestLabService) private readonly service: TestLabService) {}

  @Post()
  async create(
    @Body() dto: CreateTestLabDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<{ group: string; companies: LabCompany[] }>> {
    return single(await this.service.create(dto), { locale });
  }

  @Post(':group/testers')
  async addTester(
    @Param('group', uuid) group: string,
    @Body() dto: AddTesterDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LabCompany>> {
    return single(await this.service.addTester(group, dto), { locale });
  }
}
