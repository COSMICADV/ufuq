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
  AdjustmentDto,
  CreateCustomerDto,
  CustomerPaymentDto,
  CustomersQueryDto,
  PhoneQueryDto,
  StatementQueryDto,
  UpdateCustomerDto,
} from './customers.dto.js';
import { CustomersService } from './customers.service.js';
import type { CustomerDetail, CustomerPayload, StatementPayload } from './customers.service.js';

const uuid = new ParseUUIDPipe();

/**
 * 1to1OS Business — the company's customers and their account (supermarket
 * phase 3). One list per company: `/customers` serves a restaurant or cafe
 * too; `/supermarket/customers` stays for the store's screens.
 */
@Controller(['supermarket/customers', 'customers'])
export class CustomersController {
  constructor(@Inject(CustomersService) private readonly service: CustomersService) {}

  @Get()
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CustomersQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerPayload[]>> {
    return single(await this.service.list(ctx, query), { locale });
  }

  @Get('lookup')
  async lookup(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PhoneQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerPayload>> {
    return single(await this.service.byPhone(ctx, query.phone), { locale });
  }

  @Post()
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CreateCustomerDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerPayload>> {
    return single(await this.service.create(ctx, dto, origin), { locale });
  }

  @Get(':id')
  async detail(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerDetail>> {
    return single(await this.service.detail(ctx, id), { locale });
  }

  @Patch(':id')
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateCustomerDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerPayload>> {
    return single(await this.service.update(ctx, id, dto, origin), { locale });
  }

  @Get(':id/statement')
  async statement(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Query() query: StatementQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StatementPayload>> {
    return single(await this.service.statement(ctx, id, query.month), { locale });
  }

  @Post(':id/payments')
  async pay(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: CustomerPaymentDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerDetail>> {
    return single(await this.service.pay(ctx, id, dto, origin), { locale });
  }

  @Post(':id/adjustments')
  async adjust(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: AdjustmentDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CustomerDetail>> {
    return single(await this.service.adjust(ctx, id, dto, origin), { locale });
  }
}
