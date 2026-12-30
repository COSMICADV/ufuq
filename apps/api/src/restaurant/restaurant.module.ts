import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';

import { AuthModule } from '../auth/auth.module.js';
import { WarehouseModule } from '../warehouse/warehouse.module.js';

import { CafeController } from './cafe.controller.js';
import { CafeService } from './cafe.service.js';
import { RestaurantGrowthController } from './growth.controller.js';
import { RestaurantGrowthService } from './growth.service.js';
import { LoyaltyController } from './loyalty.controller.js';
import { LoyaltyService } from './loyalty.service.js';
import { RestaurantMenuService, MAX_MENU_IMAGE_BYTES } from './menu.service.js';
import { RestaurantOrdersService } from './orders.service.js';
import { RestaurantPaymentsService } from './payments.service.js';
import { RestaurantOnlineService } from './online.service.js';
import { RestaurantController, RestaurantOnlinePublicController } from './restaurant.controller.js';
import { SystemActorService } from '../attendance/system-actor.service.js';
import { RestaurantEvents } from './restaurant-events.js';
import { RestaurantSalesController } from './sales.controller.js';
import { RestaurantSalesService } from './sales.service.js';
import { RestaurantSetupService } from './setup.service.js';
import { RestaurantStockHistoryService } from './stock-history.service.js';

/**
 * 1to1OS Business — Restaurants & Cafés (phase R1: branches, team, visual
 * menu, tables, POS orders, kitchen display, waiter and pickup hand-over,
 * live updates). Menu photos use the process-wide private bucket; one small
 * file per upload, kept in memory, never written to disk.
 */
@Module({
  imports: [
    AuthModule,
    WarehouseModule,
    MulterModule.register({
      limits: { fileSize: MAX_MENU_IMAGE_BYTES + 1, files: 1, fields: 2, parts: 3, fieldSize: 64 },
    }),
  ],
  controllers: [
    RestaurantController,
    RestaurantOnlinePublicController,
    CafeController,
    LoyaltyController,
    RestaurantGrowthController,
    RestaurantSalesController,
  ],
  providers: [
    RestaurantSetupService,
    RestaurantMenuService,
    RestaurantOrdersService,
    RestaurantEvents,
    RestaurantPaymentsService,
    CafeService,
    LoyaltyService,
    RestaurantGrowthService,
    RestaurantOnlineService,
    SystemActorService,
    RestaurantSalesService,
    RestaurantStockHistoryService,
  ],
})
export class RestaurantModule {}
