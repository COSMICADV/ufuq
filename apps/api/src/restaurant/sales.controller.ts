import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestLocale } from '../common/request-locale.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import { SalesQueryDto } from './restaurant.dto.js';
import { RestaurantSalesService } from './sales.service.js';
import type { SalesReportPayload } from './sales.service.js';

/** `GET /restaurant/sales` — the owner's sales report. */
@Controller('restaurant')
export class RestaurantSalesController {
  constructor(@Inject(RestaurantSalesService) private readonly sales: RestaurantSalesService) {}

  @Get('sales')
  async report(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SalesReportPayload>> {
    return single(await this.sales.report(ctx, query), { locale });
  }
}
