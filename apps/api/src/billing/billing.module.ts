import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { SystemActorService } from '../attendance/system-actor.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { OwnerKeyGuard } from '../owner/owner-key.guard.js';

import {
  BillingController,
  OwnerBillingController,
  PaymobWebhookController,
  PublicPlansController,
  XpayWebhookController,
} from './billing.controller.js';
import { BillingReminderService, BillingScheduler } from './billing-reminders.js';
import { BillingService } from './billing.service.js';
import { OwnerBillingService } from './owner-billing.service.js';

/**
 * Business subscriptions and their payments (Paymob). The subscription check
 * itself is a global guard registered by `AppModule` after the session guard.
 */
@Module({})
export class BillingModule {
  static register(options: { scheduler: boolean }): DynamicModule {
    return {
      module: BillingModule,
      imports: [AuthModule],
      controllers: [
        PublicPlansController,
        BillingController,
        PaymobWebhookController,
        XpayWebhookController,
        OwnerBillingController,
      ],
      providers: [
        BillingService,
        OwnerBillingService,
        BillingReminderService,
        OwnerKeyGuard,
        SystemActorService,
        ...(options.scheduler ? [BillingScheduler] : []),
      ],
      exports: [BillingReminderService],
    };
  }
}
