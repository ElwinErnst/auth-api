import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Reset de contraseña (mismo mínimo que en el alta). */
  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string;
}
