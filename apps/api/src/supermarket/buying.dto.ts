/**
 * Request bodies and queries for /supermarket/purchasing. Amounts and
 * quantities are decimal strings, never Numbers; dates are YYYY-MM-DD.
 */

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { ORDER_LINES_MAX } from './buying-rules.js';

const QUANTITY = /^[0-9]{1,9}(\.[0-9]{1,3})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

export const ORDER_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'partially_received',
  'received',
  'closed',
  'cancelled',
] as const;
export const BILL_STATUSES = ['matched', 'needs_review', 'approved', 'paid', 'cancelled'] as const;

export class WarehouseQueryDto {
  @IsUUID()
  warehouse_id!: string;
}

export class OrdersQueryDto {
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: (typeof ORDER_STATUSES)[number];

  @IsOptional()
  @IsUUID()
  warehouse_id?: string;
}

export class BillsQueryDto {
  @IsOptional()
  @IsIn(BILL_STATUSES)
  status?: (typeof BILL_STATUSES)[number];
}

export class OrderLineDto {
  @IsUUID()
  product_id!: string;

  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  /** The agreed cost per unit; the product's cost price when left out. */
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  unit_cost?: string;
}

export class CreateOrderDto {
  @IsUUID()
  supplier_id!: string;

  @IsUUID()
  warehouse_id!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(500)
  note?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(DATE)
  expected_on?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ORDER_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  lines!: OrderLineDto[];

  /** Submit at once (otherwise it stays a draft). */
  @IsOptional()
  @IsBoolean()
  submit?: boolean;
}

export class EndOrderDto {
  @Text(300)
  @MinLength(2)
  reason!: string;
}

export class ReceiptLineDto {
  @IsUUID()
  line_id!: string;

  /** Accepted into stock. */
  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  /** Arrived damaged and refused. */
  @IsOptional()
  @IsString()
  @Matches(QUANTITY)
  damaged?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(60)
  lot_code?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(DATE)
  expiry_date?: string | null;
}

export class ReceiveDto {
  @IsString()
  @Matches(CLIENT_KEY)
  client_key!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(500)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ORDER_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => ReceiptLineDto)
  lines!: ReceiptLineDto[];
}

export class BillLineDto {
  @IsUUID()
  line_id!: string;

  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  @DecimalString()
  @IsAmount('non_negative')
  unit_price!: string;
}

export class RecordBillDto {
  @Text(60)
  @MinLength(1)
  reference!: string;

  @Matches(DATE)
  bill_date!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ORDER_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => BillLineDto)
  lines!: BillLineDto[];
}

export class ApproveBillDto {
  @Text(300)
  @MinLength(2)
  note!: string;
}

export class PayBillDto {
  @Text(60)
  @MinLength(2)
  method!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(100)
  reference?: string | null;
}
