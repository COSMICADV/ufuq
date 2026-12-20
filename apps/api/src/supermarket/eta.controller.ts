import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestContext } from '../common/request-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { RequestLocale } from '../common/request-locale.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import { EtaPosDto, EtaReceiptsQueryDto, EtaSettingsDto } from './eta.dto.js';
import { EtaService } from './eta.service.js';
import type { EtaReceiptPayload, EtaSettingsPayload } from './eta.service.js';

const uuid = new ParseUUIDPipe();

/** 1to1OS Business — supermarket e-receipts to the tax authority (owner only). */
@Controller('supermarket/e-receipts')
export class EtaController {
  constructor(@Inject(EtaService) private readonly service: EtaService) {}

  @Get('settings')
  async settings(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<EtaSettingsPayload>> {
    return single(await this.service.settings(ctx), { locale });
  }

  @Patch('settings')
  async update(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: EtaSettingsDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<EtaSettingsPayload>> {
    return single(await this.service.updateSettings(ctx, dto, origin), { locale });
  }

  @Put('pos/:branchId')
  async pos(
    @CurrentUser() ctx: AuthContext,
    @Param('branchId', uuid) branchId: string,
    @Body() dto: EtaPosDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<EtaSettingsPayload>> {
    return single(await this.service.putPos(ctx, branchId, dto, origin), { locale });
  }

  @Get('receipts')
  async receipts(
    @CurrentUser() ctx: AuthContext,
    @Query() query: EtaReceiptsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<EtaReceiptPayload[]>> {
    return single(await this.service.receipts(ctx, query), { locale });
  }

  @Post('receipts/:id/retry')
  async retry(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<EtaSettingsPayload>> {
    return single(await this.service.retry(ctx, id, origin), { locale });
  }
}
