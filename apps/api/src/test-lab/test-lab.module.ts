import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { OwnerKeyGuard } from '../owner/owner-key.guard.js';

import { TestLabController, TestLabOwnerController } from './test-lab.controller.js';
import { TestLabService } from './test-lab.service.js';

/** The test lab: the owner's builder and the in-app switcher — see `test-lab.service.ts`. */
@Module({
  imports: [AuthModule],
  controllers: [TestLabController, TestLabOwnerController],
  providers: [TestLabService, OwnerKeyGuard],
})
export class TestLabModule {}
