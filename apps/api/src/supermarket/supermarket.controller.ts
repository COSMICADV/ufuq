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
import { SetPinDto } from '../restaurant/approvals.dto.js';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- as above.
import {
  CashMoveDto,
  CloseTillDto,
  CreateSaleDto,
  DayQueryDto,
  OpenTillDto,
  ReturnSaleDto,
  SalesQueryDto,
  ShiftsQueryDto,
  StyleGridDto,
  UpdateProductDto,
  UpdateVariantDto,
  VoidSaleDto,
} from './supermarket.dto.js';
import { StylesService } from './styles.service.js';
import type { StylePayload } from './styles.service.js';
import { SupermarketService } from './supermarket.service.js';
import type {
  CatalogueProduct,
  DayPayload,
  SalePayload,
  SupermarketMePayload,
  TillShiftPayload,
} from './supermarket.service.js';

const uuid = new ParseUUIDPipe();

/**
 * 1to1OS Business — Supermarket. No company role permission gates these
 * routes: every service method resolves the caller's supermarket access
 * (the owner, or a cashier or supervisor in one branch), and a company that
 * is not a supermarket answers 404. Branches, the team and payment methods
 * are set up through /restaurant (the shared sales base).
 */
@Controller('supermarket')
export class SupermarketController {
  constructor(
    @Inject(SupermarketService) private readonly service: SupermarketService,
    @Inject(StylesService) private readonly styles: StylesService,
  ) {}

  @Get('me')
  async me(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SupermarketMePayload>> {
    return single(await this.service.me(ctx), { locale });
  }

  @Put('me/pin')
  async setPin(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: SetPinDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<{ has_pin: true }>> {
    return single(await this.service.setPin(ctx, dto, origin), { locale });
  }

  // --- Products ---------------------------------------------------------------

  @Get('catalogue')
  async catalogue(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CatalogueProduct[]>> {
    return single(await this.service.catalogue(ctx), { locale });
  }

  @Get('products')
  async products(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CatalogueProduct[]>> {
    return single(await this.service.products(ctx), { locale });
  }

  @Patch('products/:id')
  async updateProduct(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateProductDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CatalogueProduct>> {
    return single(await this.service.updateProduct(ctx, id, dto, origin), { locale });
  }

  // --- Styles: sizes and colours ----------------------------------------------

  @Get('styles/:id')
  async style(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StylePayload>> {
    return single(await this.styles.get(ctx, id), { locale });
  }

  @Put('styles/:id')
  async saveStyle(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: StyleGridDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StylePayload>> {
    return single(await this.styles.saveGrid(ctx, id, dto, origin), { locale });
  }

  @Patch('styles/:id/variants/:variantId')
  async updateVariant(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Param('variantId', uuid) variantId: string,
    @Body() dto: UpdateVariantDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StylePayload>> {
    return single(await this.styles.updateVariant(ctx, id, variantId, dto, origin), { locale });
  }

  // --- Tills ------------------------------------------------------------------

  @Get('shifts/current')
  async currentShift(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload | null>> {
    return single(await this.service.currentShift(ctx), { locale });
  }

  @Get('shifts')
  async shifts(
    @CurrentUser() ctx: AuthContext,
    @Query() query: ShiftsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload[]>> {
    return single(await this.service.listShifts(ctx, query), { locale });
  }

  @Get('shifts/:id')
  async shift(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload>> {
    return single(await this.service.getShift(ctx, id), { locale });
  }

  @Post('shifts')
  async openShift(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: OpenTillDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload>> {
    return single(await this.service.openShift(ctx, dto, origin), { locale });
  }

  @Post('shifts/:id/close')
  async closeShift(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: CloseTillDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload>> {
    return single(await this.service.closeShift(ctx, id, dto, origin), { locale });
  }

  @Post('shifts/:id/cash')
  async moveCash(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: CashMoveDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<TillShiftPayload>> {
    return single(await this.service.moveCash(ctx, id, dto, origin), { locale });
  }

  @Get('day')
  async day(
    @CurrentUser() ctx: AuthContext,
    @Query() query: DayQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DayPayload>> {
    return single(await this.service.day(ctx, query), { locale });
  }

  // --- Sales ------------------------------------------------------------------

  @Post('sales')
  async createSale(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CreateSaleDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalePayload>> {
    return single(await this.service.createSale(ctx, dto, origin), { locale });
  }

  @Get('sales')
  async sales(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalePayload[]>> {
    return single(await this.service.listSales(ctx, query), { locale });
  }

  @Get('sales/:id')
  async sale(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalePayload>> {
    return single(await this.service.getSale(ctx, id), { locale });
  }

  @Post('sales/:id/void')
  async voidSale(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: VoidSaleDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalePayload>> {
    return single(await this.service.voidSale(ctx, id, dto, origin), { locale });
  }

  @Post('sales/:id/returns')
  async returnSale(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ReturnSaleDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalePayload>> {
    return single(await this.service.returnSale(ctx, id, dto, origin), { locale });
  }
}
