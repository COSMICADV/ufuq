/** Request bodies for /supermarket/promotions. Money and percentages are decimal strings. */

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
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

import { PROMOTION_KINDS } from './customer-rules.js';
import type { PromotionKind } from './customer-rules.js';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const PERCENT = /^[0-9]{1,2}(\.[0-9]{1,2})?$/;

export class PromotionDto {
  @TrimmedText()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @NoControlCharacters()
  name!: string;

  @IsIn(PROMOTION_KINDS)
  kind!: PromotionKind;

  /** percent: 1–99. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsString()
  @Matches(PERCENT)
  percent?: string | null;

  /** amount: off each unit. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @DecimalString()
  @IsAmount('positive')
  amount?: string | null;

  /** multibuy: this many … */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(100)
  bundle_qty?: number | null;

  /** … for this price. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @DecimalString()
  @IsAmount('non_negative')
  bundle_price?: string | null;

  /** buy_get: buy this many … */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  buy_qty?: number | null;

  /** … get this many free. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  get_qty?: number | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  product_ids!: string[];

  /** Empty: every branch. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  branch_ids?: string[];

  /** Now when left out. */
  @IsOptional()
  @IsISO8601({ strict: true })
  starts_at?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsISO8601({ strict: true })
  ends_at?: string | null;

  /** ISO weekdays, 1 Monday … 7 Sunday; empty: every day. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days?: number[];

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(TIME)
  time_from?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(TIME)
  time_to?: string | null;
}

export class PromotionsQueryDto {
  /** Include ended promotions. */
  @IsOptional()
  @IsIn(['true', 'false'])
  history?: 'true' | 'false';
}
