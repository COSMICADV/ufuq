import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';

import { GymController } from './gym.controller.js';
import { GymService } from './gym.service.js';
import { GymDoorController, MemberGymsController } from './members.controller.js';
import { GymMembersService } from './members.service.js';

/** 1to1OS Business — fitness centers: memberships, check-ins and class bookings. */
@Module({
  imports: [AuthModule],
  controllers: [GymController, GymDoorController, MemberGymsController],
  providers: [GymService, GymMembersService],
})
export class GymModule {}
