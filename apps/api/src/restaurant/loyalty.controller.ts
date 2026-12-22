import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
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
import { LoyaltyProgramDto, StampAdjustDto } from './restaurant.dto.js';
import { LoyaltyService } from './loyalty.service.js';
import type { LoyaltyCardPayload, LoyaltyProgramPayload } from './loyalty.service.js';

const uuid = new ParseUUIDPipe();

/** 1to1OS Business — the cafe's stamp card (phase 3). */
@Controller('restaurant/loyalty')
export class LoyaltyController {
  constructor(@Inject(LoyaltyService) private readonly service: LoyaltyService) {}

  @Get()
  async program(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LoyaltyProgramPayload>> {
    return single(await this.service.program(ctx), { locale });
  }

  @Put()
  async save(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: LoyaltyProgramDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LoyaltyProgramPayload>> {
    return single(await this.service.saveProgram(ctx, dto, origin), { locale });
  }

  @Get('cards/:customerId')
  async card(
    @CurrentUser() ctx: AuthContext,
    @Param('customerId', uuid) customerId: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LoyaltyCardPayload>> {
    return single(await this.service.card(ctx, customerId), { locale });
  }

  @Post('cards/:customerId/adjust')
  @HttpCode(200)
  async adjust(
    @CurrentUser() ctx: AuthContext,
    @Param('customerId', uuid) customerId: string,
    @Body() dto: StampAdjustDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<LoyaltyCardPayload>> {
    return single(await this.service.adjust(ctx, customerId, dto, origin), { locale });
  }
}
