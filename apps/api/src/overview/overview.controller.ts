import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermission } from '../auth/decorators/permissions.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestLocale } from '../common/request-locale.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import { OverviewQueryDto } from './overview.dto.js';
import { OverviewService } from './overview.service.js';
import type { OverviewPayload } from './overview.service.js';

/** The owner's overview of the whole business: for whoever sees the company's reports. */
@Controller('overview')
export class OverviewController {
  constructor(@Inject(OverviewService) private readonly service: OverviewService) {}

  @Get()
  @RequirePermission('report.company')
  async overview(
    @CurrentUser() ctx: AuthContext,
    @Query() query: OverviewQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<OverviewPayload>> {
    return single(await this.service.overview(ctx, query.period ?? 'day', query.date, locale), {
      locale,
    });
  }
}
