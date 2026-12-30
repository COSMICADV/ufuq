/** A supervisor's (or the owner's) approval by PIN, shared by every till. */

import { IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export const PIN_PATTERN = /^[0-9]{4,6}$/;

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
