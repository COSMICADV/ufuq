/** Request bodies for /supermarket/e-receipts. Secrets are write-only. */

import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { NoControlCharacters, TrimmedText } from '../company-structure/validation.js';

function Text(max: number): PropertyDecorator {
  return (target, key) => {
    TrimmedText()(target, key);
    IsString()(target, key);
    MaxLength(max)(target, key);
    NoControlCharacters()(target, key);
  };
}

export class EtaSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(['preprod', 'production'])
  environment?: 'preprod' | 'production';

  /** The company's tax registration number. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(/^[0-9]{9,30}$/)
  rin?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(200)
  @MinLength(2)
  trade_name?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Matches(/^[0-9]{4,10}$/)
  activity_code?: string | null;

  @IsOptional()
  @IsIn(['EGS', 'GS1'])
  item_type?: 'EGS' | 'GS1';

  /** For products with no code of their own. */
  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(100)
  default_item_code?: string | null;

  @IsOptional()
  @ValidateIf((_: unknown, v: unknown) => v !== null)
  @Text(200)
  client_id?: string | null;

  /** Write-only: left out or empty keeps the one saved. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  client_secret?: string;
}

export class EtaPosDto {
  @Text(50)
  @MinLength(1)
  branch_code!: string;

  @Text(100)
  @MinLength(2)
  governate!: string;

  @Text(100)
  @MinLength(2)
  region_city!: string;

  @Text(200)
  @MinLength(2)
  street!: string;

  @Text(100)
  @MinLength(1)
  building_number!: string;

  @Text(100)
  @MinLength(2)
  device_serial!: string;

  @IsOptional()
  @Text(100)
  os_version?: string;

  @IsOptional()
  @Text(100)
  model_framework?: string;

  /** Write-only: left out or empty keeps the one saved. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  pre_shared_key?: string;
}

export class EtaReceiptsQueryDto {
  @IsOptional()
  @IsIn(['queued', 'submitted', 'valid', 'invalid', 'failed'])
  status?: string;
}
