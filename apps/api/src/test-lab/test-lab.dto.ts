/** Request bodies for the test lab (the owner's builder and the in-app switcher). */

import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const lower = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreateTestLabDto {
  @Transform(lower) @IsEmail() @MaxLength(200) email!: string;
  @Transform(trim) @IsString() @Length(1, 100) name!: string;
  @IsString() @Length(8, 200) password!: string;
}

export class AddTesterDto {
  @Transform(lower) @IsEmail() @MaxLength(200) email!: string;
  @Transform(trim) @IsString() @Length(1, 100) name!: string;
  @IsString() @Length(8, 200) password!: string;
}

export class SwitchDto {
  @IsUUID() user_id!: string;
}

export class OneLoginDto {
  /** A new address for the lab's one login; left out, the caller's own is copied. */
  @IsOptional() @Transform(lower) @IsEmail() @MaxLength(200) email?: string;
}
