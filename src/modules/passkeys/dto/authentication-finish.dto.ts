import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

export class AuthenticationFinishDto {
  @IsObject()
  response!: AuthenticationResponseJSON;

  @IsString()
  @IsNotEmpty()
  tenantSlug!: string;

  /** App being logged into; selects the access-token audience (see login). */
  @IsOptional()
  @IsString()
  clientAppId?: string;
}
