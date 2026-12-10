import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { collection, single } from '../common/envelope.js';
import { RequestContext } from '../common/request-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { RequestLocale } from '../common/request-locale.js';
import { OwnerKeyGuard } from '../owner/owner-key.guard.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import {
  AssignSubscriptionDto,
  CheckoutDto,
  ManualPaymentDto,
  PlanDto,
  SwitchPlanDto,
} from './billing.dto.js';
import { BillingService } from './billing.service.js';
import { OwnerBillingService } from './owner-billing.service.js';

/** `/billing` — the company's subscription. Status for everyone; the rest needs `settings.update`. */
@Controller('billing')
export class BillingController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Get('status')
  async status(@CurrentUser() ctx: AuthContext, @RequestLocale() locale: Locale): Promise<unknown> {
    return single(await this.billing.status(ctx), { locale });
  }

  @Get()
  async summary(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.billing.summary(ctx), { locale });
  }

  @Post('checkout')
  @HttpCode(200)
  async checkout(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CheckoutDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.billing.checkout(ctx, dto, origin, locale), { locale });
  }

  @Post('plan')
  @HttpCode(200)
  async switchPlan(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: SwitchPlanDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.billing.switchPlan(ctx, dto, origin), { locale });
  }

  @Get('payments/:id')
  async payment(
    @CurrentUser() ctx: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.billing.payment(ctx, id), { locale });
  }
}

/** `/billing/plans` — the offered plans and prices, public: the website's pricing section reads them. */
@Public()
@Controller('billing/plans')
export class PublicPlansController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Get()
  async plans(@RequestLocale() locale: Locale): Promise<unknown> {
    const rows = await this.billing.publicPlans();
    return collection(
      rows,
      rows.length,
      { page: 1, perPage: Math.max(1, rows.length) },
      { locale },
    );
  }
}

/**
 * Paymob's server-to-server callback. Public (Paymob has no session); the
 * HMAC signature in `?hmac=` is what authenticates it, checked before
 * anything is read or written.
 */
@Public()
@Controller('billing/paymob')
export class PaymobWebhookController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Post('webhook')
  @HttpCode(200)
  async webhook(@Body() body: unknown, @Query('hmac') hmac: string | undefined): Promise<unknown> {
    return {
      received: true,
      result: await this.billing.handleCallback(body, typeof hmac === 'string' ? hmac : ''),
    };
  }
}

/**
 * XPay's webhook. Public; the `XPay-Signature` header over the raw request
 * bytes (kept by the body parser for this one path) is what authenticates it.
 */
@Public()
@Controller('billing/xpay')
export class XpayWebhookController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Req() request: Request & { rawBody?: Buffer },
    @Headers('xpay-signature') signature: string | undefined,
  ): Promise<unknown> {
    return {
      received: true,
      result: await this.billing.handleXpayWebhook(request.rawBody, signature),
    };
  }
}

/** The platform owner's billing API — the owner key on every call (see {@link OwnerKeyGuard}). */
@Public()
@Controller('owner/billing')
@UseGuards(OwnerKeyGuard)
export class OwnerBillingController {
  constructor(@Inject(OwnerBillingService) private readonly owner: OwnerBillingService) {}

  @Get('plans')
  async plans(@RequestLocale() locale: Locale): Promise<unknown> {
    const rows = await this.owner.listPlans();
    return collection(
      rows,
      rows.length,
      { page: 1, perPage: Math.max(1, rows.length) },
      { locale },
    );
  }

  @Post('plans')
  async createPlan(@Body() dto: PlanDto, @RequestLocale() locale: Locale): Promise<unknown> {
    return single(await this.owner.createPlan(dto), { locale });
  }

  @Post('plans/:id')
  @HttpCode(200)
  async updatePlan(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PlanDto,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.owner.updatePlan(id, dto), { locale });
  }

  @Get('subscriptions')
  async subscriptions(@RequestLocale() locale: Locale): Promise<unknown> {
    const rows = await this.owner.listSubscriptions();
    return collection(
      rows,
      rows.length,
      { page: 1, perPage: Math.max(1, rows.length) },
      { locale },
    );
  }

  @Post('subscriptions/:companyId')
  @HttpCode(200)
  async assign(
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Body() dto: AssignSubscriptionDto,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.owner.assign(companyId, dto), { locale });
  }

  @Get('subscriptions/:companyId/payments')
  async payments(
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    const rows = await this.owner.payments(companyId);
    return collection(
      rows,
      rows.length,
      { page: 1, perPage: Math.max(1, rows.length) },
      { locale },
    );
  }

  @Post('subscriptions/:companyId/payments')
  async manualPayment(
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Body() dto: ManualPaymentDto,
    @RequestLocale() locale: Locale,
  ): Promise<unknown> {
    return single(await this.owner.manualPayment(companyId, dto), { locale });
  }
}
