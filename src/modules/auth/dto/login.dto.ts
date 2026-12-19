import {
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(6)
  password!: string;

  @IsOptional()
  @ValidateIf((o: LoginDto) => !o.tenantSlug)
  @IsString()
  tenantId?: string;

  @IsOptional()
  @ValidateIf((o: LoginDto) => !o.tenantId)
  @IsString()
  tenantSlug?: string;

  /**
   * App the user is logging into. When set (and the app has a dedicated
   * audience), the access token is minted for that app's audience instead of
   * the shared first-party default.
   */
  @IsOptional()
  @IsString()
  clientAppId?: string;
}
