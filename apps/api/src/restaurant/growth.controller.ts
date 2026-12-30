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
  DeliveryAppDto,
  OfferDto,
  ReservationDto,
  ReservationsQueryDto,
  ReservationStatusDto,
  ZoneDto,
} from './growth.dto.js';
import { RestaurantGrowthService } from './growth.service.js';
import type {
  DeliveryAppPayload,
  OfferPayload,
  ReservationPayload,
  ZonePayload,
} from './growth.service.js';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- as above.
import { BranchQueryDto } from './restaurant.dto.js';

const uuid = new ParseUUIDPipe();

/** Delivery areas and apps, timed offers and table bookings. The service checks who may. */
@Controller('restaurant')
export class RestaurantGrowthController {
  constructor(@Inject(RestaurantGrowthService) private readonly growth: RestaurantGrowthService) {}

  @Get('delivery/zones')
  async zones(
    @CurrentUser() ctx: AuthContext,
    @Query() query: BranchQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ZonePayload[]>> {
    return single(await this.growth.zones(ctx, query.branch_id), { locale });
  }

  @Post('delivery/zones')
  async createZone(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: ZoneDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ZonePayload[]>> {
    return single(await this.growth.saveZone(ctx, null, dto, origin), { locale });
  }

  @Patch('delivery/zones/:id')
  async updateZone(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ZoneDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ZonePayload[]>> {
    return single(await this.growth.saveZone(ctx, id, dto, origin), { locale });
  }

  @Get('delivery/apps')
  async apps(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DeliveryAppPayload[]>> {
    return single(await this.growth.apps(ctx), { locale });
  }

  @Post('delivery/apps')
  async createApp(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: DeliveryAppDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DeliveryAppPayload[]>> {
    return single(await this.growth.saveApp(ctx, null, dto, origin), { locale });
  }

  @Patch('delivery/apps/:id')
  async updateApp(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: DeliveryAppDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DeliveryAppPayload[]>> {
    return single(await this.growth.saveApp(ctx, id, dto, origin), { locale });
  }

  @Get('menu/offers')
  async offers(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OfferPayload[]>> {
    return single(await this.growth.offers(ctx), { locale });
  }

  @Post('menu/offers')
  async createOffer(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: OfferDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OfferPayload[]>> {
    return single(await this.growth.saveOffer(ctx, null, dto, origin), { locale });
  }

  @Patch('menu/offers/:id')
  async updateOffer(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: OfferDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OfferPayload[]>> {
    return single(await this.growth.saveOffer(ctx, id, dto, origin), { locale });
  }

  @Get('reservations')
  async reservations(
    @CurrentUser() ctx: AuthContext,
    @Query() query: ReservationsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ReservationPayload[]>> {
    return single(await this.growth.reservations(ctx, query.branch_id, query.date), { locale });
  }

  @Post('reservations')
  async createReservation(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: ReservationDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ReservationPayload>> {
    return single(await this.growth.saveReservation(ctx, null, dto, origin), { locale });
  }

  @Patch('reservations/:id')
  async updateReservation(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ReservationDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ReservationPayload>> {
    return single(await this.growth.saveReservation(ctx, id, dto, origin), { locale });
  }

  @Patch('reservations/:id/status')
  async reservationStatus(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ReservationStatusDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ReservationPayload>> {
    return single(await this.growth.setReservationStatus(ctx, id, dto.status, origin), { locale });
  }
}
