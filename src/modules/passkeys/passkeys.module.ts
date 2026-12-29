import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppAccessModule } from '../app-access/app-access.module';
import { UsersModule } from '../users/users.module';
import { AuthModule } from '../auth/auth.module';
import { SessionsModule } from '../sessions/sessions.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { SessionAnomalyModule } from '../session-anomaly/session-anomaly.module';
import { TenantsModule } from '../tenants/tenants.module';
import { PasskeysController } from './passkeys.controller';
import { PasskeysService } from './passkeys.service';
import { UserPasskey } from './entities/user-passkey.entity';
import { WebauthnChallenge } from './entities/webauthn-challenge.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserPasskey, WebauthnChallenge]),
    UsersModule,
    AuthModule,
    SessionsModule,
    MembershipsModule,
    SessionAnomalyModule,
    TenantsModule,
    // No cycle: nothing under app-access (integrations, memberships) imports
    // PasskeysModule, so a plain import is safe here (unlike AuthModule's own
    // import of AppAccessModule, which does close a cycle — see auth.module.ts).
    AppAccessModule,
  ],
  controllers: [PasskeysController],
  providers: [PasskeysService],
  exports: [PasskeysService],
})
export class PasskeysModule {}
