/**
 * Request bodies and queries for /restaurant. Amounts are decimal strings,
 * parsed by @ufuq/money and never by Number; text is trimmed and refuses
 * control characters; ids are UUIDs.
 */

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
  ValidateNested,
} from 'class-validator';

import {
  MultilineText,
  NoControlCharacters,
  TrimmedText,
} from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { ApprovalDto } from './approvals.dto.js';
import { RECIPE_LINES_MAX } from './recipe-rules.js';
import { WASTE_REASONS } from './cafe-rules.js';
import type { WasteReason } from './cafe-rules.js';
import { PAYMENT_KINDS, REASON_KINDS } from './payment-rules.js';
import type { PaymentKind, ReasonKind } from './payment-rules.js';
import { ORDER_STATUSES, ORDER_TYPES, STAFF_ROLES, TIME_PATTERN } from './restaurant-rules.js';
import type { OrderStatus, OrderType, RestaurantRoleKey } from './restaurant-rules.js';

const RATE_MAX = '100.00';

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

/** Text written in a box of several lines. */
function LongText(max: number): PropertyDecorator {
  return (target, key) => {
    MultilineText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
  };
}

/** The same, where an explicit null clears it. */
function OptionalLongText(max: number): PropertyDecorator {
  return (target, key) => {
    IsOptional()(target, key);
    ValidateIf((_: unknown, v: unknown) => v !== null)(target, key);
    LongText(max)(target, key);
  };
}

/** Optional text where an explicit null clears it. */
function OptionalText(max: number): PropertyDecorator {
  return (target, key) => {
    IsOptional()(target, key);
    ValidateIf((_: unknown, v: unknown) => v !== null)(target, key);
    Text(max)(target, key);
  };
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

export class CreateBranchDto {
  @Text(120)
  @MinLength(1)
  name!: string;

  @OptionalText(300)
  address?: string | null;

  @OptionalText(40)
  phone?: string | null;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative', RATE_MAX)
  tax_rate?: string;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative', RATE_MAX)
  service_rate?: string;
}

export class UpdateBranchDto {
  @IsOptional()
  @Text(120)
  @MinLength(1)
  name?: string;

  @OptionalText(300)
  address?: string | null;

  @OptionalText(40)
  phone?: string | null;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative', RATE_MAX)
  tax_rate?: string;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative', RATE_MAX)
  service_rate?: string;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;

  /** The warehouse the kitchen draws ingredients from; null stops stock deduction. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  warehouse_id?: string | null;
}

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------

export class UpdateStaffDto {
  @IsUUID()
  branch_id!: string;

  /** Which of these the business may give is checked by the service. */
  @IsIn(STAFF_ROLES)
  role!: RestaurantRoleKey;

  @OptionalText(80)
  job_title?: string | null;

  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  working_days!: number[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(TIME_PATTERN)
  shift_start?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(TIME_PATTERN)
  shift_end?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(480)
  break_minutes?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Cafe: the station a barista or cook works at; null: every station. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  station_id?: string | null;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export class CreateTableDto {
  @IsUUID()
  branch_id!: string;

  @Text(30)
  @MinLength(1)
  label!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  seats?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  default_waiter_id?: string | null;
}

export class UpdateTableDto {
  @IsOptional()
  @Text(30)
  @MinLength(1)
  label?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  seats?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  default_waiter_id?: string | null;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class BranchQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

export class CategoryDto {
  @Text(80)
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sort_order?: number;

  /** Cafe: where its items are made; null: every station's screen. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  station_id?: string | null;
}

export class UpdateCategoryDto {
  @IsOptional()
  @Text(80)
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sort_order?: number;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  station_id?: string | null;
}

export class SizeDto {
  @Text(60)
  @MinLength(1)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;
}

export class OptionDto {
  @IsIn(['extra', 'customization'])
  kind!: 'extra' | 'customization';

  @Text(80)
  @MinLength(1)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;
}

class ItemFields {
  @OptionalLongText(600)
  description?: string | null;

  @OptionalLongText(1000)
  ingredients?: string | null;

  @OptionalLongText(4000)
  recipe?: string | null;

  @OptionalLongText(2000)
  prep_instructions?: string | null;

  /** The item's code with the tax authority, for e-receipts. */
  @OptionalText(100)
  eta_item_code?: string | null;

  @IsOptional()
  @IsBoolean()
  available?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sort_order?: number;

  /** Replaces every size when present. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => SizeDto)
  sizes?: SizeDto[];

  /** Replaces every extra and customization when present. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => OptionDto)
  options?: OptionDto[];
}

export class CreateItemDto extends ItemFields {
  @IsUUID()
  category_id!: string;

  @Text(120)
  @MinLength(1)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;
}

export class UpdateItemDto extends ItemFields {
  @IsOptional()
  @IsUUID()
  category_id?: string;

  @IsOptional()
  @Text(120)
  @MinLength(1)
  name?: string;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  price?: string;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

// ---------------------------------------------------------------------------
// Recipes (phase R2)
// ---------------------------------------------------------------------------

export class RecipeLineDto {
  @IsUUID()
  product_id!: string;

  /** Null or absent: the item's recipe; a size id: that size's own recipe. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  size_id?: string | null;

  /** Per one unit of the item, in the product's unit; up to three decimals. */
  @IsString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  quantity!: string;
}

export class RecipeDto {
  @IsArray()
  @ArrayMaxSize(RECIPE_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => RecipeLineDto)
  lines!: RecipeLineDto[];
}

export class MenuQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  archived?: 'true' | 'false';
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export class OrderLineDto {
  @IsUUID()
  menu_item_id!: string;

  @IsOptional()
  @IsUUID()
  size_id?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID(undefined, { each: true })
  option_ids?: string[];

  /** Cafe: choices from the item's choice groups. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsUUID(undefined, { each: true })
  choice_ids?: string[];

  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;

  @OptionalText(300)
  notes?: string | null;
}

export class CounterPaymentDto {
  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;

  /** Given on top, when the cafe takes tips. */
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  tip?: string;
}

export class CreateOrderDto {
  /** A fresh random key per tap of "Confirm" — a repeat returns the first order. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsIn(ORDER_TYPES)
  type!: OrderType;

  @ValidateIf((dto: CreateOrderDto) => dto.type === 'dine_in')
  @IsUUID()
  table_id?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  waiter_id?: string | null;

  @ValidateIf(
    (dto: CreateOrderDto) =>
      dto.type === 'delivery' || (dto.customer_name !== undefined && dto.customer_name !== null),
  )
  @Text(120)
  @MinLength(1)
  customer_name?: string | null;

  @ValidateIf(
    (dto: CreateOrderDto) =>
      dto.type === 'delivery' || (dto.customer_phone !== undefined && dto.customer_phone !== null),
  )
  @Text(40)
  @Matches(/^[+0-9٠-٩۰-۹ ()-]{5,40}$/)
  customer_phone?: string | null;

  @ValidateIf((dto: CreateOrderDto) => dto.type === 'delivery')
  @LongText(400)
  @MinLength(3)
  delivery_address?: string | null;

  /** The delivery area, required where the branch has any. */
  @IsOptional()
  @IsUUID()
  zone_id?: string;

  /** Typed in from a delivery app, whose courier collects it; its own number beside it. */
  @IsOptional()
  @IsUUID()
  app_id?: string;

  @OptionalText(60)
  app_reference?: string | null;

  /** Taken while the till had no connection: when. */
  @IsOptional()
  @IsISO8601({ strict: true })
  taken_at?: string;

  @OptionalText(500)
  notes?: string | null;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  discount?: string;

  /** Why: a discount reason from the company's list, or free text when none is chosen. */
  @IsOptional()
  @IsUUID()
  discount_reason_id?: string;

  @OptionalText(200)
  discount_note?: string | null;

  /** A supervisor's PIN, for a discount above the company's limit. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  approval?: ApprovalDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  items!: OrderLineDto[];

  /**
   * Cafe, paid at the counter: the order's payments, taken with it in one
   * step, so it reaches the bar only once paid. Together they must cover
   * the total exactly.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => CounterPaymentDto)
  payments?: CounterPaymentDto[];

  /** Cafe, phase 3: the customer, from the company's one customer list. */
  @IsOptional()
  @IsUUID()
  customer_id?: string;

  /** A full stamp card gives one unit of this line (its index in `items`) free. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  redeem_line?: number;
}

export const ORDER_VIEWS = [
  'active',
  'kitchen',
  'waiter',
  'pickup',
  'history',
  // The delivery screen, and a rider's own run.
  'delivery',
  'rides',
] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export class OrdersQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsIn(ORDER_VIEWS)
  view!: OrderView;

  /** Cafe: one station's screen (its lines, and lines for any station). */
  @IsOptional()
  @IsUUID()
  station_id?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number.parseInt(value, 10) : value,
  )
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class StatusDto {
  @IsIn(ORDER_STATUSES.filter((s) => s !== 'cancelled'))
  status!: Exclude<OrderStatus, 'cancelled'>;
}

export class CancelDto {
  /** Free text: required without a listed reason, else an optional note. */
  @ValidateIf((dto: CancelDto) => dto.reason_id === undefined || dto.reason !== undefined)
  @LongText(300)
  @MinLength(2)
  reason?: string;

  /** Phase R3: a cancel reason from the company's list. */
  @IsOptional()
  @IsUUID()
  reason_id?: string;
}

export class WaiterDto {
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  waiter_id!: string | null;
}

export class MoveTableDto {
  @IsUUID()
  table_id!: string;
}

export class MergeOrderDto {
  /** The order whose lines join this one's bill. */
  @IsUUID()
  order_id!: string;
}

export class ImageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(12)
  v?: string;
}

// ---------------------------------------------------------------------------
// Payments, shifts and reasons (phase R3)
// ---------------------------------------------------------------------------

export class PaymentMethodDto {
  @Text(60)
  @MinLength(1)
  name!: string;

  @IsIn(PAYMENT_KINDS)
  kind!: PaymentKind;
}

export class UpdatePaymentMethodDto {
  @IsOptional()
  @Text(60)
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsIn(PAYMENT_KINDS)
  kind?: PaymentKind;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ReasonDto {
  @IsIn(REASON_KINDS)
  kind!: ReasonKind;

  @Text(100)
  @MinLength(2)
  name!: string;
}

export class UpdateReasonDto {
  @IsOptional()
  @Text(100)
  @MinLength(2)
  name?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ReasonsQueryDto {
  @IsOptional()
  @IsIn(REASON_KINDS)
  kind?: ReasonKind;
}

export class OpenShiftDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @DecimalString()
  @IsAmount('non_negative')
  opening_cash!: string;
}

export class CloseShiftDto {
  @DecimalString()
  @IsAmount('non_negative')
  counted_cash!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(300)
  note?: string | null;
}

export class ShiftQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;
}

export class PaidItemDto {
  @IsUUID()
  item_id!: string;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;
}

export class PaymentDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;

  /** Splitting by item: what this payment covers. `amount` must be those items' share. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PaidItemDto)
  items?: PaidItemDto[];

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  tip?: string;
}

export class RefundDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  /** The method the money goes back through. */
  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;

  /** A reason from the company's list; required when the list has any. */
  @IsOptional()
  @IsUUID()
  reason_id?: string;

  /** Free text: required without a listed reason, else an optional note. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(200)
  note?: string | null;
}

// ---------------------------------------------------------------------------
// The cafe
// ---------------------------------------------------------------------------

export class MadeDto {
  @IsBoolean()
  made!: boolean;
}

export class CafeSettingsDto {
  @IsOptional()
  @IsBoolean()
  counter_first?: boolean;

  @IsOptional()
  @IsBoolean()
  prices_include_tax?: boolean;

  @IsOptional()
  @IsBoolean()
  tips?: boolean;

  /** Percent of the subtotal a cashier may take off alone; null: no limit. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @DecimalString()
  @IsAmount('non_negative', RATE_MAX)
  discount_limit?: string | null;
}

export class StationDto {
  @Text(60)
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sort_order?: number;
}

export class UpdateStationDto {
  @IsOptional()
  @Text(60)
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sort_order?: number;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class ChoiceDto {
  /** An existing choice keeps its id (and its recipe); a new one has none. */
  @IsOptional()
  @IsUUID()
  id?: string;

  @Text(80)
  @MinLength(1)
  name!: string;

  @DecimalString()
  @IsAmount('non_negative')
  price!: string;

  @IsOptional()
  @IsBoolean()
  available?: boolean;

  /** A dish of the menu (and its size): the choice is a part of a combo. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  menu_item_id?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @IsUUID()
  size_id?: string | null;
}

export class ChoiceGroupDto {
  @Text(80)
  @MinLength(1)
  name!: string;

  @IsInt()
  @Min(0)
  @Max(20)
  min_choices!: number;

  @IsInt()
  @Min(1)
  @Max(20)
  max_choices!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sort_order?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ChoiceDto)
  choices!: ChoiceDto[];
}

export class UpdateChoiceGroupDto extends ChoiceGroupDto {
  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class ItemGroupsDto {
  /** In the order the till shows them. */
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID(undefined, { each: true })
  group_ids!: string[];
}

export class ChoiceRecipeLineDto {
  @IsUUID()
  product_id!: string;

  @DecimalString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  quantity!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  replaces_product_id?: string | null;
}

export class ChoiceRecipeDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ChoiceRecipeLineDto)
  lines!: ChoiceRecipeLineDto[];
}

export class WasteDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsUUID()
  product_id!: string;

  @DecimalString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  quantity!: string;

  @IsIn(WASTE_REASONS)
  reason!: WasteReason;

  @OptionalText(300)
  note?: string | null;
}

export class CafeDayQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  /** A calendar day (YYYY-MM-DD) in the company's time zone; today when absent. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}

export class PrepRecipeLineDto {
  @IsUUID()
  product_id!: string;

  @DecimalString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  quantity!: string;
}

export class PrepRecipeDto {
  @IsUUID()
  product_id!: string;

  @DecimalString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  yield!: string;

  @OptionalText(500)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => PrepRecipeLineDto)
  lines!: PrepRecipeLineDto[];
}

export class UpdatePrepRecipeDto extends PrepRecipeDto {
  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class BatchDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsUUID()
  recipe_id!: string;

  @DecimalString()
  @Matches(/^\d{1,6}(\.\d{1,3})?$/)
  batches!: string;
}

export class CountLineDto {
  @IsUUID()
  product_id!: string;

  @DecimalString()
  @Matches(/^\d{1,12}(\.\d{1,3})?$/)
  counted!: string;
}

export class StockCountDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @OptionalText(300)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CountLineDto)
  lines!: CountLineDto[];
}

export class CostQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to!: string;
}

// ---------------------------------------------------------------------------
// The cafe, phase 3: the stamp card
// ---------------------------------------------------------------------------

export class LoyaltyProgramDto {
  @Text(80)
  @MinLength(1)
  name!: string;

  @IsInt()
  @Min(2)
  @Max(50)
  stamps_needed!: number;

  @IsBoolean()
  active!: boolean;

  /** The menu items that earn a stamp and that a full card gives free. */
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  item_ids!: string[];
}

export class StampAdjustDto {
  /** Stamps to add (positive) or take off (negative). */
  @IsInt()
  @Min(-50)
  @Max(50)
  stamps!: number;

  @Text(300)
  @MinLength(1)
  note!: string;
}

// ---------------------------------------------------------------------------
// Delivery: riders and their cash
// ---------------------------------------------------------------------------

export class RiderDto {
  @IsUUID()
  rider_id!: string;
}

export class DoorPaymentDto {
  @IsIn(['cash', 'card'])
  paid_by!: 'cash' | 'card';
}

export class RiderQueryDto {
  @IsUUID()
  rider_id!: string;
}

export class RiderSettleDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @IsUUID()
  rider_id!: string;

  @DecimalString()
  @IsAmount('non_negative')
  counted_cash!: string;

  @IsOptional()
  @Text(300)
  note?: string | null;
}

/** The public order page of a restaurant or cafe: no session, checked here and again in the service. */
export class PlaceMenuOrderDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  client_key!: string;

  @Text(120)
  @MinLength(2)
  name!: string;

  @Text(30)
  @MinLength(5)
  phone!: string;

  @IsIn(['delivery', 'pickup'])
  mode!: 'delivery' | 'pickup';

  @ValidateIf((dto: PlaceMenuOrderDto) => dto.mode === 'delivery')
  @LongText(400)
  @MinLength(5)
  address?: string | null;

  @IsOptional()
  @IsUUID()
  zone_id?: string;

  @OptionalText(500)
  note?: string | null;

  @IsIn(['cash', 'card'])
  payment!: 'cash' | 'card';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  items!: OrderLineDto[];
}

export class MenuOnlineSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsBoolean()
  delivery!: boolean;

  @IsBoolean()
  pickup!: boolean;

  @DecimalString()
  @IsAmount('non_negative')
  delivery_fee!: string;

  @DecimalString()
  @IsAmount('non_negative')
  min_order!: string;

  @OptionalText(300)
  note?: string | null;
}

// ---------------------------------------------------------------------------
// The owner's sales report
// ---------------------------------------------------------------------------

export class SalesQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  /** First day, `YYYY-MM-DD`; today when left out. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  /** Last day, `YYYY-MM-DD`, included; today when left out. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

// ---------------------------------------------------------------------------
// Stock on a past day, and cost changes
// ---------------------------------------------------------------------------

export class CostChangeDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsUUID()
  product_id!: string;

  /** What one unit costs from now on. */
  @Matches(/^\d{1,13}(\.\d{1,2})?$/)
  new_cost!: string;

  @IsString()
  @MaxLength(500)
  reason!: string;
}
