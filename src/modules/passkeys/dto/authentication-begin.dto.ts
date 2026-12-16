import { IsEmail, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class AuthenticationBeginDto {
  // Opcional: con passkeys discoverable (residentKey:'required') el login
  // puede ser usernameless — el autenticador ofrece las passkeys del sitio y
  // el usuario se resuelve en el finish desde la credencial, sin email.
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsString()
  @IsNotEmpty()
  tenantSlug!: string;
}
