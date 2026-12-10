import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';

import { BILLING_PERIODS, PLAN_FEATURES } from './billing-rules.js';
import type { BillingPeriod, PlanFeature } from './billing-rules.js';

export class CheckoutDto {
  @IsUUID()
  plan_id!: string;

  @IsIn(BILLING_PERIODS)
  period!: BillingPeriod;
}

export class SwitchPlanDto {
  @IsUUID()
  plan_id!: string;
}

/** The owner's plan editor. Every field is required on create, optional on update. */
export class PlanDto {
  @IsOptional()
  @TrimmedText()
  @IsString()
  @MaxLength(80)
  @NoControlCharacters()
  name_ar?: string;

  @IsOptional()
  @TrimmedText()
  @IsString()
  @MaxLength(80)
  @NoControlCharacters()
  name_en?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @TrimmedText()
  @IsString()
  @MaxLength(500)
  @NoControlCharacters()
  description_ar?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @TrimmedText()
  @IsString()
  @MaxLength(500)
  @NoControlCharacters()
  description_en?: string | null;

  @IsOptional()
  @IsIn(['per_user', 'flat'])
  pricing?: 'per_user' | 'flat';

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999)
  monthly_price?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999)
  yearly_price?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  max_users?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  trial_days?: number;

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  sort_order?: number;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(PLAN_FEATURES, { each: true })
  features?: PlanFeature[];
}

/** The owner assigns (or changes) a company's plan. */
export class AssignSubscriptionDto {
  @IsUUID()
  plan_id!: string;

  @IsOptional()
  @IsIn(BILLING_PERIODS)
  period?: BillingPeriod;

  /** Start (or restart) a trial of this many days from now; 0 ends any trial. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  trial_days?: number;

  /** Set the end of the paid period directly (an ISO date), or null to clear it. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  paid_until?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  grace_days?: number;
}

/** A payment the owner received outside Paymob (cash, transfer). */
export class ManualPaymentDto {
  @IsIn(BILLING_PERIODS)
  period!: BillingPeriod;

  /** Defaults to the plan's price for the company's active users. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99_999_999)
  amount?: number;

  @IsOptional()
  @TrimmedText()
  @IsString()
  @MaxLength(300)
  @NoControlCharacters()
  note?: string;
}
