import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import {
  CreatePriceDto,
  LabelsPrintedDto,
  LabelsQueryDto,
  LotsQueryDto,
  MarkdownDto,
  PricesQueryDto,
  UpdateSettingsDto,
  WriteOffDto,
} from './fresh.dto.js';
import { FreshService } from './fresh.service.js';
import type {
  FreshOptions,
  FreshSettings,
  LabelsPayload,
  LotPayload,
  StorePricePayload,
} from './fresh.service.js';

const uuid = new ParseUUIDPipe();

/**
 * 1to1OS Business — Supermarket fresh food (phase 2b): settings, lots near
 * expiry (markdowns and write-offs), store prices and shelf labels. A
 * company that is not a supermarket answers 404.
 */
@Controller('supermarket/fresh')
export class FreshController {
  constructor(@Inject(FreshService) private readonly service: FreshService) {}

  @Get('options')
  async options(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<FreshOptions>> {
    return single(await this.service.options(ctx), { locale });
  }

  @Patch('settings')
  async settings(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: UpdateSettingsDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<FreshSettings>> {
    return single(await this.service.updateSettings(ctx, dto, origin), { locale });
  }

  @Get('lots')
  async lots(
    @CurrentUser() ctx: AuthContext,
    @Query() query: LotsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LotPayload[]>> {
    return single(await this.service.lots(ctx, query), { locale });
  }

  @Post('lots/:id/markdown')
  async markdown(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: MarkdownDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LotPayload>> {
    return single(await this.service.markdown(ctx, id, dto, origin), { locale });
  }

  @Post('lots/:id/write-off')
  async writeOff(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: WriteOffDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LotPayload>> {
    return single(await this.service.writeOff(ctx, id, dto, origin), { locale });
  }

  @Get('prices')
  async prices(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PricesQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StorePricePayload[]>> {
    return single(await this.service.prices(ctx, query), { locale });
  }

  @Post('prices')
  async createPrice(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CreatePriceDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StorePricePayload>> {
    return single(await this.service.createPrice(ctx, dto, origin), { locale });
  }

  @Post('prices/:id/cancel')
  async cancelPrice(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StorePricePayload>> {
    return single(await this.service.cancelPrice(ctx, id, origin), { locale });
  }

  @Get('labels')
  async labels(
    @CurrentUser() ctx: AuthContext,
    @Query() query: LabelsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LabelsPayload>> {
    return single(await this.service.labels(ctx, query), { locale });
  }

  @Post('labels/printed')
  async labelsPrinted(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: LabelsPrintedDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<{ printed: number }>> {
    return single(await this.service.labelsPrinted(ctx, dto, origin), { locale });
  }
}
