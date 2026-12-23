/**
 * Request bodies and queries for /supermarket. Amounts and quantities are
 * decimal strings, parsed by @ufuq/money and never by Number; text is trimmed
 * and refuses control characters; ids are UUIDs.
 */

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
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

import { PIN_PATTERN, SALE_LINES_MAX } from './supermarket-rules.js';

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;
/** Up to 999,999,999.999 — three decimals for weighed goods. */
const QUANTITY = /^[0-9]{1,9}(\.[0-9]{1,3})?$/;
const BARCODE = /^[0-9A-Za-z-]{3,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

/** A supervisor (or the owner) approving at the till with their PIN. */
export class ApprovalDto {
  @IsUUID()
  user_id!: string;

  @IsString()
  @Matches(PIN_PATTERN)
  pin!: string;
}

export class SetPinDto {
  @IsString()
  @Matches(PIN_PATTERN)
  pin!: string;

  /** The account password, so a borrowed session cannot set a PIN. */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password!: string;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export class BarcodeDto {
  @IsString()
  @Matches(BARCODE)
  code!: string;

  @IsString()
  @Matches(QUANTITY)
  pack_quantity!: string;
}

export class UpdateProductDto {
  @IsOptional()
  @IsBoolean()
  sold_by_weight?: boolean;

  /** A branch manager may order it for their own branch without approval. */
  @IsOptional()
  @IsBoolean()
  order_direct?: boolean;

  /** Replaces every barcode of the product. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => BarcodeDto)
  barcodes?: BarcodeDto[];

  /** The five-digit item code its scale prints on weighed labels; null clears it. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsString()
  @Matches(/^[0-9]{5}$/)
  scale_code?: string | null;
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

export class OpenTillDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @DecimalString()
  @IsAmount('non_negative')
  opening_cash!: string;
}

export class CloseTillDto {
  @DecimalString()
  @IsAmount('non_negative')
  counted_cash!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(300)
  note?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  approval?: ApprovalDto;
}

export class CashMoveDto {
  /** Positive puts cash in; negative takes it out. */
  @DecimalString()
  @IsAmount('non_zero')
  amount!: string;

  @Text(300)
  @MinLength(2)
  reason!: string;
}

export class ShiftsQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsOptional()
  @Matches(DATE)
  date?: string;
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

export class SaleLineDto {
  @IsUUID()
  product_id!: string;

  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  /** The code that was scanned, kept on the receipt line. */
  @IsOptional()
  @IsString()
  @Matches(BARCODE)
  barcode?: string;

  /** A price other than the product's own: needs a supervisor. */
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  unit_price?: string;

  /** Offline only: what the till charged for the line (promotions taken off). */
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  charged?: string;
}

export class TenderDto {
  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;

  /** Cash handed over, when more than the amount. */
  @IsOptional()
  @DecimalString()
  @IsAmount('positive')
  tendered?: string;
}

export class CreateSaleDto {
  /** A fresh random key per basket — sending it again returns the first sale. */
  @IsString()
  @Matches(CLIENT_KEY)
  client_key!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SALE_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => SaleLineDto)
  lines!: SaleLineDto[];

  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => TenderDto)
  payments!: TenderDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  approval?: ApprovalDto;

  /** The customer, by id (looked up by phone at the till). */
  @IsOptional()
  @IsUUID()
  customer_id?: string;

  /** Made while the till had no connection: kept as charged, at the time it was made. */
  @IsOptional()
  @IsBoolean()
  offline?: boolean;

  @IsOptional()
  @IsISO8601({ strict: true })
  sold_at?: string;
}

export class SalesQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsOptional()
  @IsUUID()
  shift_id?: string;

  /** A receipt number, to find a sale to give back. */
  @IsOptional()
  @Matches(/^[0-9]{1,9}$/)
  number?: string;

  @IsOptional()
  @Matches(DATE)
  date?: string;
}

export class VoidSaleDto {
  @IsOptional()
  @IsUUID()
  reason_id?: string;

  /** Required without a listed reason; an optional note after one. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(300)
  note?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  approval?: ApprovalDto;
}

export class ReturnLineDto {
  @IsUUID()
  line_id!: string;

  @IsString()
  @Matches(QUANTITY)
  quantity!: string;

  /** Back on the shelf (true) or damaged (false). */
  @IsBoolean()
  restock!: boolean;
}

export class RefundTenderDto {
  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;
}

export class ReturnSaleDto {
  @IsString()
  @Matches(CLIENT_KEY)
  client_key!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SALE_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines!: ReturnLineDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => RefundTenderDto)
  refunds!: RefundTenderDto[];

  @IsOptional()
  @IsUUID()
  reason_id?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(300)
  note?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  approval?: ApprovalDto;
}

export class DayQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @Matches(DATE)
  date!: string;
}

// ---------------------------------------------------------------------------
// Styles: one product in sizes and colours
// ---------------------------------------------------------------------------

export class StyleGridDto {
  /** In the owner's order: S, M, L. Empty for colours only. */
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  sizes!: string[];

  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  colours!: string[];
}

export class UpdateVariantDto {
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  selling_price?: string;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  cost_price?: string;

  /** The variant's one barcode; null clears it. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsString()
  @Matches(/^[0-9A-Za-z-]{4,64}$/)
  barcode?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
