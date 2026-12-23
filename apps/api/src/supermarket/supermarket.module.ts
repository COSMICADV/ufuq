import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { WarehouseModule } from '../warehouse/warehouse.module.js';

import { BuyingController } from './buying.controller.js';
import { BuyingService } from './buying.service.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { EtaController } from './eta.controller.js';
import { ETA_FETCH, EtaRunner, EtaScheduler, EtaService } from './eta.service.js';
import { SystemActorService } from '../attendance/system-actor.service.js';

import { FreshController } from './fresh.controller.js';
import { FreshService } from './fresh.service.js';
import { OnlineController, OnlinePublicController } from './online.controller.js';
import { OnlineService } from './online.service.js';
import { PromotionsController } from './promotions.controller.js';
import { PromotionsService } from './promotions.service.js';
import { SupermarketController } from './supermarket.controller.js';
import { StylesService } from './styles.service.js';
import { SupermarketService } from './supermarket.service.js';

export interface SupermarketModuleOptions {
  /** Run the e-receipt sender (off in tests, which call the runner directly). */
  readonly scheduler: boolean;
}

/**
 * 1to1OS Business — Supermarket (phase 1: the till; 2a: buying; 2b: fresh
 * food; 3: customers, promotions, credit, e-receipts, offline). Sells through
 * the restaurant's shared sales base (branches, team, payment methods,
 * shifts) and takes stock out through the warehouse module's ledger.
 */
@Module({})
export class SupermarketModule {
  static register(options: SupermarketModuleOptions = { scheduler: false }): DynamicModule {
    return {
      module: SupermarketModule,
      imports: [AuthModule, WarehouseModule],
      controllers: [
        SupermarketController,
        BuyingController,
        FreshController,
        CustomersController,
        PromotionsController,
        EtaController,
        OnlineController,
        OnlinePublicController,
      ],
      providers: [
        SupermarketService,
        StylesService,
        BuyingService,
        FreshService,
        CustomersService,
        PromotionsService,
        EtaService,
        OnlineService,
        SystemActorService,
        EtaRunner,
        { provide: ETA_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        ...(options.scheduler ? [EtaScheduler] : []),
      ],
      exports: [EtaRunner],
    };
  }
}
