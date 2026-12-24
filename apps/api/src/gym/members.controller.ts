import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestContext } from '../common/request-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { RequestLocale } from '../common/request-locale.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import { DoorScanDto, JoinGymDto, MyBookingDto } from './gym.dto.js';
import { GymMembersService } from './members.service.js';
import type {
  CodePayload,
  DoorResult,
  InvitePayload,
  MyGymPayload,
  MyGymRow,
} from './members.service.js';

const uuid = new ParseUUIDPipe();

/** `/gym/*` — the front desk's invites, a staff member's own door code, and the door. */
@Controller('gym')
export class GymDoorController {
  constructor(@Inject(GymMembersService) private readonly service: GymMembersService) {}

  @Post('members/:id/invite')
  async invite(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<InvitePayload>> {
    return single(await this.service.invite(ctx, id, origin), { locale });
  }

  @Get('my-code')
  async myCode(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CodePayload>> {
    return single(await this.service.staffCode(ctx), { locale });
  }

  @Post('door/scan')
  @HttpCode(200)
  async scan(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: DoorScanDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DoorResult>> {
    return single(await this.service.scan(ctx, dto.code, origin), { locale });
  }
}

/** `/member/gyms/*` — a gym member, from their own 1to1OS account. */
@Controller('member/gyms')
export class MemberGymsController {
  constructor(@Inject(GymMembersService) private readonly service: GymMembersService) {}

  @Get()
  async list(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MyGymRow[]>> {
    return single(await this.service.myGyms(ctx), { locale });
  }

  @Post('join')
  @HttpCode(200)
  async join(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: JoinGymDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MyGymRow>> {
    return single(await this.service.join(ctx, dto.token, origin), { locale });
  }

  @Get(':companyId')
  async one(
    @CurrentUser() ctx: AuthContext,
    @Param('companyId', uuid) companyId: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MyGymPayload>> {
    return single(await this.service.myGym(ctx, companyId), { locale });
  }

  @Get(':companyId/code')
  async code(
    @CurrentUser() ctx: AuthContext,
    @Param('companyId', uuid) companyId: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CodePayload>> {
    return single(await this.service.myCode(ctx, companyId), { locale });
  }

  @Post(':companyId/bookings')
  async book(
    @CurrentUser() ctx: AuthContext,
    @Param('companyId', uuid) companyId: string,
    @Body() dto: MyBookingDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MyGymPayload>> {
    return single(await this.service.myBook(ctx, companyId, dto), { locale });
  }

  @Post(':companyId/bookings/:id/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('companyId', uuid) companyId: string,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MyGymPayload>> {
    return single(await this.service.myCancel(ctx, companyId, id), { locale });
  }
}
