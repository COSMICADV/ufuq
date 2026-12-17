import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { WarehouseModule } from '../warehouse/warehouse.module.js';

import { SupermarketController } from './supermarket.controller.js';
import { SupermarketService } from './supermarket.service.js';

/**
 * 1to1OS Business — Supermarket (phase 1: the till). Sells through the
 * restaurant's shared sales base (branches, team, payment methods, shifts)
 * and takes stock out through the warehouse module's ledger.
 */
@Module({
  imports: [AuthModule, WarehouseModule],
  controllers: [SupermarketController],
  providers: [SupermarketService],
})
export class SupermarketModule {}
