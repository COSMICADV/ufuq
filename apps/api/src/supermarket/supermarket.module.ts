import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { WarehouseModule } from '../warehouse/warehouse.module.js';

import { BuyingController } from './buying.controller.js';
import { BuyingService } from './buying.service.js';
import { FreshController } from './fresh.controller.js';
import { FreshService } from './fresh.service.js';
import { SupermarketController } from './supermarket.controller.js';
import { SupermarketService } from './supermarket.service.js';

/**
 * 1to1OS Business — Supermarket (phase 1: the till; phase 2a: buying). Sells through the
 * restaurant's shared sales base (branches, team, payment methods, shifts)
 * and takes stock out through the warehouse module's ledger.
 */
@Module({
  imports: [AuthModule, WarehouseModule],
  controllers: [SupermarketController, BuyingController, FreshController],
  providers: [SupermarketService, BuyingService, FreshService],
})
export class SupermarketModule {}
