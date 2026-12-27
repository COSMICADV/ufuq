import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import {
  BatchDto,
  BranchQueryDto,
  CafeDayQueryDto,
  CostChangeDto,
  CafeSettingsDto,
  ChoiceGroupDto,
  ChoiceRecipeDto,
  CostQueryDto,
  ItemGroupsDto,
  MadeDto,
  MenuQueryDto,
  PrepRecipeDto,
  StationDto,
  StockCountDto,
  UpdateChoiceGroupDto,
  UpdatePrepRecipeDto,
  UpdateStationDto,
  WasteDto,
} from './restaurant.dto.js';
import { CafeService } from './cafe.service.js';
import { RestaurantStockHistoryService } from './stock-history.service.js';
import type { CostChangePayload, StockOnDayPayload } from './stock-history.service.js';
import type {
  BatchPayload,
  CafeSettingsPayload,
  ChoiceGroupPayload,
  ChoiceRecipePayload,
  CostReportPayload,
  CountPayload,
  PrepRecipePayload,
  StationPayload,
  StockProductPayload,
  WastePayload,
} from './cafe.service.js';
import { RestaurantOrdersService } from './orders.service.js';
import type { OrderPayload } from './orders.service.js';

const uuid = new ParseUUIDPipe();

/**
 * The cafe — a counter-first way of running Restaurants & Cafés: its
 * settings, stations, choice groups, the bar's line-by-line "made", and the
 * stock work behind the bar. Access is resolved by every service method, as
 * for the rest of /restaurant.
 */
@Controller('restaurant')
export class CafeController {
  constructor(
    @Inject(CafeService) private readonly cafe: CafeService,
    @Inject(RestaurantOrdersService) private readonly orders: RestaurantOrdersService,
    @Inject(RestaurantStockHistoryService) private readonly history: RestaurantStockHistoryService,
  ) {}

  // --- Settings and stations -------------------------------------------------

  @Get('cafe/settings')
  async settings(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CafeSettingsPayload>> {
    return single(await this.cafe.settings(ctx), { locale });
  }

  @Put('cafe/settings')
  async saveSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CafeSettingsDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CafeSettingsPayload>> {
    return single(await this.cafe.saveSettings(ctx, dto, origin), { locale });
  }

  @Get('stations')
  async stations(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StationPayload[]>> {
    return single(await this.cafe.stations(ctx), { locale });
  }

  @Post('stations')
  async createStation(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: StationDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StationPayload[]>> {
    return single(await this.cafe.createStation(ctx, dto, origin), { locale });
  }

  @Patch('stations/:id')
  async updateStation(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateStationDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StationPayload[]>> {
    return single(await this.cafe.updateStation(ctx, id, dto, origin), { locale });
  }

  // --- Choice groups ---------------------------------------------------------

  @Get('menu/groups')
  async groups(
    @CurrentUser() ctx: AuthContext,
    @Query() query: MenuQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ChoiceGroupPayload[]>> {
    return single(await this.cafe.groups(ctx, query.archived === 'true'), { locale });
  }

  @Post('menu/groups')
  async createGroup(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: ChoiceGroupDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ChoiceGroupPayload>> {
    return single(await this.cafe.createGroup(ctx, dto, origin), { locale });
  }

  @Put('menu/groups/:id')
  async updateGroup(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateChoiceGroupDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ChoiceGroupPayload>> {
    return single(await this.cafe.updateGroup(ctx, id, dto, origin), { locale });
  }

  @Put('menu/items/:id/groups')
  async setItemGroups(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ItemGroupsDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<{ readonly group_ids: string[] }>> {
    return single(await this.cafe.setItemGroups(ctx, id, dto.group_ids, origin), { locale });
  }

  @Get('menu/choices/:id/recipe')
  async choiceRecipe(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ChoiceRecipePayload>> {
    return single(await this.cafe.choiceRecipe(ctx, id), { locale });
  }

  @Put('menu/choices/:id/recipe')
  async setChoiceRecipe(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ChoiceRecipeDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ChoiceRecipePayload>> {
    return single(await this.cafe.setChoiceRecipe(ctx, id, dto, origin), { locale });
  }

  // --- The bar and kitchen screens -------------------------------------------

  @Post('orders/:id/items/:itemId/made')
  @HttpCode(200)
  async made(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Param('itemId', uuid) itemId: string,
    @Body() dto: MadeDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.orders.markMade(ctx, id, itemId, dto.made, origin), { locale });
  }

  // --- Stock behind the bar --------------------------------------------------

  @Get('stock/products')
  async stockProducts(
    @CurrentUser() ctx: AuthContext,
    @Query() query: BranchQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StockProductPayload[]>> {
    return single(await this.cafe.stockProducts(ctx, query.branch_id), { locale });
  }

  @Get('stock/waste')
  async waste(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CafeDayQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<WastePayload[]>> {
    return single(await this.cafe.waste(ctx, query.branch_id, query.date), { locale });
  }

  @Post('stock/waste')
  async logWaste(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: WasteDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<WastePayload>> {
    return single(await this.cafe.logWaste(ctx, dto, origin), { locale });
  }

  // --- Stock on a past day, and cost changes ---------------------------------

  @Get('stock/on-day')
  async stockOn(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CafeDayQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StockOnDayPayload>> {
    return single(await this.history.stockOn(ctx, query.branch_id, query.date), { locale });
  }

  @Get('stock/cost-changes')
  async costChanges(
    @CurrentUser() ctx: AuthContext,
    @Query() query: BranchQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CostChangePayload[]>> {
    return single(await this.history.costChanges(ctx, query.branch_id), { locale });
  }

  @Post('stock/cost-changes')
  async changeCost(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CostChangeDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CostChangePayload>> {
    return single(await this.history.changeCost(ctx, dto, origin), { locale });
  }

  @Get('prep-recipes')
  async prepRecipes(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PrepRecipePayload[]>> {
    return single(await this.cafe.prepRecipes(ctx), { locale });
  }

  @Post('prep-recipes')
  async createPrepRecipe(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: PrepRecipeDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PrepRecipePayload[]>> {
    return single(await this.cafe.savePrepRecipe(ctx, null, dto, origin), { locale });
  }

  @Put('prep-recipes/:id')
  async updatePrepRecipe(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: UpdatePrepRecipeDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PrepRecipePayload[]>> {
    return single(await this.cafe.savePrepRecipe(ctx, id, dto, origin), { locale });
  }

  @Get('stock/batches')
  async batches(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CafeDayQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BatchPayload[]>> {
    return single(await this.cafe.batches(ctx, query.branch_id, query.date), { locale });
  }

  @Post('stock/batches')
  async makeBatch(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: BatchDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BatchPayload>> {
    return single(await this.cafe.makeBatch(ctx, dto, origin), { locale });
  }

  @Get('stock/counts')
  async counts(
    @CurrentUser() ctx: AuthContext,
    @Query() query: BranchQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CountPayload[]>> {
    return single(await this.cafe.counts(ctx, query.branch_id), { locale });
  }

  @Post('stock/counts')
  async count(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: StockCountDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CountPayload>> {
    return single(await this.cafe.count(ctx, dto, origin), { locale });
  }

  @Get('cafe/costs')
  async costs(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CostQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CostReportPayload>> {
    return single(await this.cafe.costs(ctx, query), { locale });
  }
}
