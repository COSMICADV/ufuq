import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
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
  ApproveBillDto,
  BillsQueryDto,
  CreateOrderDto,
  EndOrderDto,
  OrdersQueryDto,
  PayBillDto,
  ReceiveDto,
  RecordBillDto,
  WarehouseQueryDto,
} from './buying.dto.js';
import { BuyingService } from './buying.service.js';
import type { BillPayload, BuyingOptions, OrderPayload, ReorderRow } from './buying.service.js';

const uuid = new ParseUUIDPipe();

/**
 * 1to1OS Business — Supermarket buying: purchase orders, receiving and
 * supplier bills. Every service method resolves the caller's supermarket
 * access; a company that is not a supermarket answers 404.
 */
@Controller('supermarket/purchasing')
export class BuyingController {
  constructor(@Inject(BuyingService) private readonly service: BuyingService) {}

  @Get('options')
  async options(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BuyingOptions>> {
    return single(await this.service.options(ctx), { locale });
  }

  @Get('reorder')
  async reorder(
    @CurrentUser() ctx: AuthContext,
    @Query() query: WarehouseQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ReorderRow[]>> {
    return single(await this.service.reorder(ctx, query.warehouse_id), { locale });
  }

  @Get('orders')
  async orders(
    @CurrentUser() ctx: AuthContext,
    @Query() query: OrdersQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload[]>> {
    return single(await this.service.listOrders(ctx, query), { locale });
  }

  @Get('orders/:id')
  async order(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.getOrder(ctx, id), { locale });
  }

  @Post('orders')
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CreateOrderDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.createOrder(ctx, dto, origin), { locale });
  }

  @Post('orders/:id/submit')
  async submit(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.submitOrder(ctx, id, origin), { locale });
  }

  @Post('orders/:id/approve')
  async approve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.approveOrder(ctx, id, origin), { locale });
  }

  @Post('orders/:id/cancel')
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: EndOrderDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.endOrder(ctx, id, 'cancel', dto, origin), { locale });
  }

  @Post('orders/:id/close')
  async close(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: EndOrderDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.endOrder(ctx, id, 'close', dto, origin), { locale });
  }

  @Post('orders/:id/receipts')
  async receive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ReceiveDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OrderPayload>> {
    return single(await this.service.receive(ctx, id, dto, origin), { locale });
  }

  @Post('orders/:id/bills')
  async bill(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: RecordBillDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BillPayload>> {
    return single(await this.service.recordBill(ctx, id, dto, origin, locale), { locale });
  }

  @Get('bills')
  async bills(
    @CurrentUser() ctx: AuthContext,
    @Query() query: BillsQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BillPayload[]>> {
    return single(await this.service.listBills(ctx, query, locale), { locale });
  }

  @Post('bills/:id/approve')
  async approveBill(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ApproveBillDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BillPayload>> {
    return single(await this.service.approveBill(ctx, id, dto, origin, locale), { locale });
  }

  @Post('bills/:id/pay')
  async pay(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: PayBillDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BillPayload>> {
    return single(await this.service.payBill(ctx, id, dto, origin, locale), { locale });
  }
}
