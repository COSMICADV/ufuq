import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { GYM_ROLES } from './gym-rules.js';
import type { GymRole } from './gym-rules.js';

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

function OptionalText(max: number): PropertyDecorator {
  return (target, key) => {
    IsOptional()(target, key);
    ValidateIf((_: unknown, v: unknown) => v !== null)(target, key);
    Text(max)(target, key);
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_-]{8,64}$/;

export class GymStaffDto {
  /** null takes the person off the gym team. */
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsIn(GYM_ROLES)
  role!: GymRole | null;
}

export class PlanDto {
  @Text(80)
  @MinLength(1)
  name!: string;

  @IsIn(['period', 'visits'])
  kind!: 'period' | 'visits';

  /** How long it lasts (a visits pack: how long the visits stay valid). */
  @IsInt()
  @Min(1)
  @Max(1100)
  days!: number;

  @ValidateIf((dto: PlanDto) => dto.kind === 'visits')
  @IsInt()
  @Min(1)
  @Max(1000)
  visits?: number | null;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ClassDto {
  @Text(80)
  @MinLength(1)
  name!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  coach_id?: string | null;

  /** 0 = Sunday … 6 = Saturday. */
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @IsString()
  @Matches(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
  starts_at!: string;

  @IsInt()
  @Min(10)
  @Max(300)
  minutes!: number;

  @IsInt()
  @Min(1)
  @Max(500)
  capacity!: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class MemberDto {
  @Text(120)
  @MinLength(2)
  name!: string;

  @Text(30)
  @MinLength(5)
  phone!: string;

  @OptionalText(500)
  notes?: string | null;
}

export class MemberQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
}

export class SellDto {
  @IsString()
  @Matches(KEY)
  client_key!: string;

  @IsUUID()
  customer_id!: string;

  @IsUUID()
  plan_id!: string;

  /** Today when left out. */
  @IsOptional()
  @Matches(DATE)
  starts_on?: string;

  @IsIn(['cash', 'card'])
  paid_by!: 'cash' | 'card';
}

export class CancelMembershipDto {
  @Text(300)
  @MinLength(3)
  reason!: string;
}

export class CheckinDto {
  @IsUUID()
  customer_id!: string;
}

export class TimetableQueryDto {
  @IsOptional()
  @Matches(DATE)
  from?: string;
}

export class RosterQueryDto {
  @Matches(DATE)
  on_date!: string;
}

export class BookDto {
  @IsUUID()
  class_id!: string;

  @Matches(DATE)
  on_date!: string;

  @IsUUID()
  customer_id!: string;
}

export class DoorScanDto {
  /** What the scanner or camera read: a member's or staff member's door code. */
  @IsString()
  @MaxLength(64)
  code!: string;
}

export class JoinGymDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{16,64}$/)
  token!: string;
}

export class MyBookingDto {
  @IsUUID()
  class_id!: string;

  @Matches(DATE)
  on_date!: string;
}
