import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { Locale } from '@ufuq/i18n';

import type { AuthContext } from '../auth/auth-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { single } from '../common/envelope.js';
import type { SingleResponse } from '../common/envelope.js';
import { RequestContext } from '../common/request-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { RequestLocale } from '../common/request-locale.js';
import { notFound } from '../company-structure/tenant-scoped.service.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- NestJS reads DTO classes via emitDecoratorMetadata at runtime; `import type` would erase them from `design:paramtypes`.
import {
  BookDto,
  CancelMembershipDto,
  CheckinDto,
  ClassDto,
  GymStaffDto,
  MemberDto,
  MemberQueryDto,
  PlanDto,
  RosterQueryDto,
  SellDto,
  TimetableQueryDto,
} from './gym.dto.js';
import { GymService } from './gym.service.js';
import type {
  BookingPayload,
  CheckinPayload,
  ClassPayload,
  DashboardPayload,
  GymMePayload,
  MemberPayload,
  MemberRow,
  PlanPayload,
  SessionPayload,
  StaffPayload,
} from './gym.service.js';

const uuid = new ParseUUIDPipe();

/** `/gym/*` — a fitness center's plans, members, front desk and classes. */
@Controller('gym')
export class GymController {
  constructor(@Inject(GymService) private readonly service: GymService) {}

  @Get('me')
  async me(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<GymMePayload>> {
    return single(await this.service.me(ctx), { locale });
  }

  @Get('dashboard')
  async dashboard(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<DashboardPayload>> {
    return single(await this.service.dashboard(ctx), { locale });
  }

  // --- Team, plans, classes (owner) ----------------------------------------------------

  @Get('staff')
  async staff(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StaffPayload[]>> {
    return single(await this.service.staff(ctx), { locale });
  }

  @Put('staff/:employeeId')
  async setStaff(
    @CurrentUser() ctx: AuthContext,
    @Param('employeeId', uuid) employeeId: string,
    @Body() dto: GymStaffDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<StaffPayload[]>> {
    return single(await this.service.setStaff(ctx, employeeId, dto.role, origin), { locale });
  }

  @Get('plans')
  async plans(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PlanPayload[]>> {
    return single(await this.service.plans(ctx), { locale });
  }

  @Post('plans')
  async createPlan(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: PlanDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PlanPayload[]>> {
    return single(await this.service.savePlan(ctx, null, dto, origin), { locale });
  }

  @Put('plans/:id')
  async updatePlan(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: PlanDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<PlanPayload[]>> {
    return single(await this.service.savePlan(ctx, id, dto, origin), { locale });
  }

  @Get('classes')
  async classes(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ClassPayload[]>> {
    return single(await this.service.classes(ctx), { locale });
  }

  @Post('classes')
  async createClass(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: ClassDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ClassPayload[]>> {
    return single(await this.service.saveClass(ctx, null, dto, origin), { locale });
  }

  @Put('classes/:id')
  async updateClass(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: ClassDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<ClassPayload[]>> {
    return single(await this.service.saveClass(ctx, id, dto, origin), { locale });
  }

  // --- Members and memberships ---------------------------------------------------------

  @Get('members')
  async members(
    @CurrentUser() ctx: AuthContext,
    @Query() query: MemberQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MemberRow[]>> {
    return single(await this.service.members(ctx, query.q), { locale });
  }

  @Post('members')
  async addMember(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: MemberDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MemberPayload>> {
    return single(await this.service.addMember(ctx, dto), { locale });
  }

  @Get('members/:id')
  async member(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MemberPayload>> {
    return single(await this.service.member(ctx, id), { locale });
  }

  @Post('memberships')
  async sell(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: SellDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MemberPayload>> {
    return single(await this.service.sell(ctx, dto, origin), { locale });
  }

  @Post('memberships/:id/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Body() dto: CancelMembershipDto,
    @RequestContext() origin: RequestOrigin,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<MemberPayload>> {
    return single(await this.service.cancel(ctx, id, dto, origin), { locale });
  }

  // --- Front desk ----------------------------------------------------------------------

  @Post('checkins')
  async checkin(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: CheckinDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CheckinPayload>> {
    return single(await this.service.checkin(ctx, dto.customer_id), { locale });
  }

  @Get('checkins/today')
  async checkinsToday(
    @CurrentUser() ctx: AuthContext,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<CheckinPayload[]>> {
    return single(await this.service.checkinsToday(ctx), { locale });
  }

  // --- Classes: the week, rosters, bookings -------------------------------------------

  @Get('timetable')
  async timetable(
    @CurrentUser() ctx: AuthContext,
    @Query() query: TimetableQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<SessionPayload[]>> {
    return single(await this.service.timetable(ctx, query.from), { locale });
  }

  @Get('classes/:id/roster')
  async roster(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Query() query: RosterQueryDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BookingPayload[]>> {
    return single(await this.service.roster(ctx, id, query.on_date), { locale });
  }

  @Post('bookings')
  async book(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: BookDto,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BookingPayload[]>> {
    return single(await this.service.book(ctx, dto), { locale });
  }

  @Patch('bookings/:id/:step')
  async bookingStep(
    @CurrentUser() ctx: AuthContext,
    @Param('id', uuid) id: string,
    @Param('step') step: string,
    @RequestLocale() locale: Locale,
  ): Promise<SingleResponse<BookingPayload[]>> {
    if (step !== 'cancel' && step !== 'attend' && step !== 'unattend') throw notFound();
    return single(await this.service.bookingStep(ctx, id, step), { locale });
  }
}
