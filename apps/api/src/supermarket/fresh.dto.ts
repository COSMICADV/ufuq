/**
 * Request bodies and queries for /supermarket/fresh (phase 2b). Amounts and
 * quantities are decimal strings, never Numbers; dates are YYYY-MM-DD and
 * moments ISO 8601.
 */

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
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { EXPIRY_WARNING_DAYS_MAX, MARKDOWN_PERCENTS } from './fresh-rules.js';

const QUANTITY = /^[0-9]{1,9}(\.[0-9]{1,3})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

export class UpdateSettingsDto {
  @IsOptional()
  @IsString()
  @Matches(/^2[0-9]$/)
  scale_prefix?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(EXPIRY_WARNING_DAYS_MAX)
  expiry_warning_days?: number;
}

export class LotsQueryDto {
  @IsOptional()
  @IsUUID()
  warehouse_id?: string;

  /** soon (the default): expired or expiring within the warning days; all: every open lot. */
  @IsOptional()
  @IsIn(['soon', 'all'])
  show?: 'soon' | 'all';
}

export class MarkdownDto {
  /** A percentage off the price it sells at now. */
  @Type(() => Number)
  @IsInt()
  @IsIn([...MARKDOWN_PERCENTS])
  percent!: number;
}

export class WriteOffDto {
  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  @IsIn(['expired', 'damaged', 'other'])
  reason!: 'expired' | 'damaged' | 'other';

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(200)
  note?: string | null;
}

export class PricesQueryDto {
  @IsOptional()
  @IsUUID()
  product_id?: string;

  @IsOptional()
  @IsUUID()
  branch_id?: string;

  /** Include ended and cancelled prices. */
  @IsOptional()
  @IsIn(['true', 'false'])
  history?: 'true' | 'false';
}

export class CreatePriceDto {
  @IsUUID()
  product_id!: string;

  /** null: every branch. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  branch_id?: string | null;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;

  /** When it starts; now when left out. */
  @IsOptional()
  @IsISO8601({ strict: true })
  starts_at?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsISO8601({ strict: true })
  ends_at?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(200)
  note?: string | null;
}

export class LabelsQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  /** The day whose price changes need new labels (today when left out). */
  @IsOptional()
  @Matches(DATE)
  date?: string;
}

export class LabelsPrintedDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  product_ids!: string[];
}
