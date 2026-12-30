/** Request bodies for delivery areas and apps, timed offers and table bookings. */

import {
  ArrayMaxSize,
  IsArray,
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

import {
  MultilineText,
  NoControlCharacters,
  TrimmedText,
} from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { TIME_PATTERN } from './restaurant-rules.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    MinLength(1)(target, key);
    NoControlCharacters()(target, key);
  };
}

export class ZoneDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @Text(80)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative')
  fee!: string;

  @DecimalString()
  @IsAmount('non_negative')
  min_order!: string;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class DeliveryAppDto {
  @Text(60)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative', '100.00')
  commission!: string;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class OfferDto {
  @Text(80)
  name!: string;

  @DecimalString()
  @IsAmount('positive', '100.00')
  percent!: string;

  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];

  @Matches(TIME_PATTERN)
  start_time!: string;

  @Matches(TIME_PATTERN)
  end_time!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  category_ids!: string[];

  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  item_ids!: string[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export const RESERVATION_STATUSES = ['booked', 'seated', 'done', 'cancelled', 'no_show'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export class ReservationDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  table_id?: string | null;

  @Text(120)
  name!: string;

  @Text(40)
  @Matches(/^[+0-9٠-٩۰-۹ ()-]{5,40}$/)
  phone!: string;

  @IsInt()
  @Min(1)
  @Max(500)
  guests!: number;

  /** On the company's calendar and clock. */
  @Matches(DATE)
  date!: string;

  @Matches(TIME_PATTERN)
  time!: string;

  @IsInt()
  @Min(15)
  @Max(720)
  minutes!: number;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @MultilineText()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

export class ReservationStatusDto {
  @IsIn(RESERVATION_STATUSES)
  status!: ReservationStatus;
}

export class ReservationsQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsOptional()
  @Matches(DATE)
  date?: string;
}
