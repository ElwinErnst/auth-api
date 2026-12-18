import { IsUUID } from 'class-validator';

export class GrantAppAccessDto {
  @IsUUID()
  userId!: string;
}
