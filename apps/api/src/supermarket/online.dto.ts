/** Request bodies and queries for online orders (phase 4). Money is a decimal string. */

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
  ValidateNested,
} from 'class-validator';

import {
  MultilineText,
  NoControlCharacters,
  TrimmedText,
} from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

import { PAY_KINDS } from './online-rules.js';
import type { PayKind } from './online-rules.js';

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const QUANTITY = /^[0-9]{1,9}(\.[0-9]{1,3})?$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

export class OnlineSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @DecimalString()
  @IsAmount('non_negative')
  delivery_fee!: string;

  @DecimalString()
  @IsAmount('non_negative')
  min_order!: string;

  @IsOptional()
  @Text(300)
  note?: string | null;
}

export class ShopQueryDto {
  @IsOptional()
  @Text(60)
  q?: string;
}

export class ShopLineDto {
  @IsUUID()
  product_id!: string;

  @Matches(QUANTITY)
  quantity!: string;
}

/** The public order form: no session, so every field is checked here and again in the service. */
export class PlaceOrderDto {
  @Matches(CLIENT_KEY)
  client_key!: string;

  @Text(120)
  @MinLength(2)
  name!: string;

  @Text(30)
  @MinLength(5)
  phone!: string;

  @MultilineText()
  @IsString()
  @MaxLength(400)
  @MinLength(5)
  address!: string;

  @IsOptional()
  @Text(500)
  note?: string | null;

  @IsIn(PAY_KINDS)
  payment!: PayKind;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => ShopLineDto)
  lines!: ShopLineDto[];
}

export const ONLINE_VIEWS = ['active', 'done', 'mine'] as const;
export type OnlineView = (typeof ONLINE_VIEWS)[number];

export class OnlineOrdersQueryDto {
  @IsOptional()
  @IsUUID()
  branch_id?: string;

  @IsIn(ONLINE_VIEWS)
  view!: OnlineView;
}

export class PickLineDto {
  /** What was packed; 0 when it is missing. */
  @Matches(QUANTITY)
  quantity!: string;

  /** Another product, after calling the customer (a swap). */
  @IsOptional()
  @IsUUID()
  product_id?: string;
}

export class AssignRiderDto {
  @IsUUID()
  rider_id!: string;
}

export class DeliveredDto {
  @IsIn(PAY_KINDS)
  paid_by!: PayKind;
}

export class CancelOnlineDto {
  @Text(300)
  @MinLength(2)
  reason!: string;
}

export class SettlementQueryDto {
  @IsUUID()
  rider_id!: string;
}

export class SettleDto {
  @Matches(CLIENT_KEY)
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

export class CoversDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  branch_ids!: string[];
}

export class DashboardQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}
