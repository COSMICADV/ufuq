/** Request bodies and queries for /supermarket/customers. Money is a decimal string. */

import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';
import { DecimalString, IsAmount } from '../payroll/dto/payroll.dto.js';

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const SIGNED_MONEY = /^-?[0-9]{1,12}(\.[0-9]{1,2})?$/;

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

export class CustomersQueryDto {
  /** A name or part of a phone number. */
  @IsOptional()
  @Text(120)
  q?: string;

  /** Only customers who owe something. */
  @IsOptional()
  @IsIn(['true', 'false'])
  owing?: 'true' | 'false';

  @IsOptional()
  @IsIn(['true', 'false'])
  archived?: 'true' | 'false';
}

export class PhoneQueryDto {
  @Text(30)
  @MinLength(5)
  phone!: string;
}

export class StatementQueryDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month!: string;
}

export class CreateCustomerDto {
  @Text(30)
  @MinLength(5)
  phone!: string;

  @Text(120)
  @MinLength(1)
  name!: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(500)
  notes?: string | null;

  /** The owner's to give: 0 or more. */
  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  credit_limit?: string;
}

export class UpdateCustomerDto {
  @IsOptional()
  @Text(30)
  @MinLength(5)
  phone?: string;

  @IsOptional()
  @Text(120)
  @MinLength(1)
  name?: string;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(500)
  notes?: string | null;

  @IsOptional()
  @DecimalString()
  @IsAmount('non_negative')
  credit_limit?: string;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class CustomerPaymentDto {
  @IsString()
  @Matches(CLIENT_KEY)
  client_key!: string;

  @IsUUID()
  method_id!: string;

  @DecimalString()
  @IsAmount('positive')
  amount!: string;
}

export class AdjustmentDto {
  /** Positive adds to what is owed; negative takes off. */
  @IsString()
  @Matches(SIGNED_MONEY)
  amount!: string;

  @Text(300)
  @MinLength(2)
  note!: string;
}
