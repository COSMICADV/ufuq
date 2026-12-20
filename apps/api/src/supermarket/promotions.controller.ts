import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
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
import { PromotionDto, PromotionsQueryDto } from './promotions.dto.js';
import { PromotionsService } from './promotions.service.js';
import type { PromotionPayload } from './promotions.service.js';

const uuid = new ParseUUIDPipe();

/** 1to1OS Business — supermarket promotions (phase 3). */
@Controller('supermarket/promotions')
export class PromotionsController {
  constructor(@Inject(PromotionsService) private readonly service: PromotionsService) {}

  @Get()
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PromotionsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PromotionPayload[]>> {
    return single(await this.service.list(ctx, query), { locale });
  }

  @Get('till')
  async till(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PromotionPayload[]>> {
    return single(await this.service.forTill(ctx), { locale });
  }

  @Post()
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: PromotionDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PromotionPayload>> {
    return single(await this.service.create(ctx, dto, origin), { locale });
  }

  @Put(':id')
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: PromotionDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PromotionPayload>> {
    return single(await this.service.update(ctx, id, dto, origin), { locale });
  }

  @Post(':id/end')
  async end(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PromotionPayload>> {
    return single(await this.service.end(ctx, id, origin), { locale });
  }
}
