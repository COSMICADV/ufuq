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
  Query,
} from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestContext } from '../common/request-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { RequestLocale } from '../common/request-locale.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import {
  AssignRiderDto,
  CancelOnlineDto,
  CoversDto,
  DashboardQueryDto,
  DeliveredDto,
  OnlineOrdersQueryDto,
  OnlineSettingsDto,
  PickLineDto,
  PlaceOrderDto,
  SettleDto,
  SettlementQueryDto,
  ShopQueryDto,
} from './online.dto.js';
import { OnlineService } from './online.service.js';
import type {
  DashboardPayload,
  OnlineOrderPayload,
  OnlineSettingsPayload,
  RiderPayload,
  SettlementPayload,
  SettlementPreview,
  ShopPayload,
  TrackingPayload,
} from './online.service.js';

const uuid = new ParseUUIDPipe();

/**
 * 1to1OS Business — supermarket phase 4: online orders (the branch's side),
 * riders' cash, staff across branches and the owner's morning.
 */
@Controller('supermarket')
export class OnlineController {
  constructor(@Inject(OnlineService) private readonly service: OnlineService) {}

  @Get('online/settings')
  async settings(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineSettingsPayload[]>> {
    return single(await this.service.settings(ctx), { locale });
  }

  @Put('online/settings/:branchId')
  async saveSettings(
    @CurrentUser() ctx: AuthContext,
    @Param('branchId', uuid) branchId: string,
    @Body() dto: OnlineSettingsDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineSettingsPayload[]>> {
    return single(await this.service.saveSettings(ctx, branchId, dto, origin), { locale });
  }

  @Get('online/orders')
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: OnlineOrdersQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload[]>> {
    return single(await this.service.list(ctx, query), { locale });
  }

  @Get('online/orders/:id')
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.get(ctx, id), { locale });
  }

  @Post('online/orders/:id/pick')
  @HttpCode(200)
  async pick(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.startPicking(ctx, id), { locale });
  }

  @Put('online/orders/:id/lines/:lineId')
  async pickLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Param('lineId', uuid) lineId: string,
    @Body() dto: PickLineDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.pickLine(ctx, id, lineId, dto), { locale });
  }

  @Post('online/orders/:id/ready')
  @HttpCode(200)
  async ready(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.ready(ctx, id), { locale });
  }

  @Get('online/riders')
  async riders(
    @CurrentUser() ctx: AuthContext,
    @Query('branch_id') branchId: string | undefined,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<RiderPayload[]>> {
    return single(await this.service.riders(ctx, branchId || undefined), { locale });
  }

  @Post('online/orders/:id/rider')
  @HttpCode(200)
  async assign(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: AssignRiderDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.assign(ctx, id, dto.rider_id), { locale });
  }

  @Post('online/orders/:id/out')
  @HttpCode(200)
  async out(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.out(ctx, id), { locale });
  }

  @Post('online/orders/:id/delivered')
  @HttpCode(200)
  async delivered(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: DeliveredDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.delivered(ctx, id, dto), { locale });
  }

  @Post('online/orders/:id/back')
  @HttpCode(200)
  async back(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.back(ctx, id), { locale });
  }

  @Post('online/orders/:id/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: CancelOnlineDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OnlineOrderPayload>> {
    return single(await this.service.cancel(ctx, id, dto, origin), { locale });
  }

  @Get('online/settlement')
  async preview(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SettlementQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SettlementPreview>> {
    return single(await this.service.settlementPreview(ctx, query.rider_id), { locale });
  }

  @Post('online/settlements')
  async settle(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: SettleDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SettlementPayload>> {
    return single(await this.service.settle(ctx, dto, origin), { locale });
  }

  @Get('team/covers')
  async covers(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<Record<string, string[]>>> {
    return single(await this.service.covers(ctx), { locale });
  }

  @Put('team/:employeeId/covers')
  async setCovers(
    @CurrentUser() ctx: AuthContext,
    @Param('employeeId', uuid) employeeId: string,
    @Body() dto: CoversDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<Record<string, string[]>>> {
    return single(await this.service.setCovers(ctx, employeeId, dto, origin), { locale });
  }

  @Get('dashboard')
  async dashboard(
    @CurrentUser() ctx: AuthContext,
    @Query() query: DashboardQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DashboardPayload>> {
    return single(await this.service.dashboard(ctx, query), { locale });
  }
}

/** The public order page: whoever has the branch's link (no session). */
@Public()
@Controller('public/shop')
export class OnlinePublicController {
  constructor(@Inject(OnlineService) private readonly service: OnlineService) {}

  @Get(':slug')
  async shop(
    @Param('slug') slug: string,
    @Query() query: ShopQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ShopPayload>> {
    return single(await this.service.shop(slug, query.q), { locale });
  }

  @Post(':slug/orders')
  async place(
    @Param('slug') slug: string,
    @Body() dto: PlaceOrderDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TrackingPayload & { id: string }>> {
    return single(await this.service.place(slug, dto, origin), { locale });
  }

  @Get(':slug/orders/:id')
  async track(
    @Param('slug') slug: string,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TrackingPayload & { id: string }>> {
    return single(await this.service.track(slug, id), { locale });
  }
}
