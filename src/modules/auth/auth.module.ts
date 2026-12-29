import { forwardRef, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppAccessModule } from '../app-access/app-access.module';
import { ClientApp } from '../integrations/entities/client-app.entity';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { SessionAnomalyModule } from '../session-anomaly/session-anomaly.module';
import { AuditModule } from '../audit/audit.module';
import { SessionsModule } from '../sessions/sessions.module';
import { TenantsModule } from '../tenants/tenants.module';
import { UsersModule } from '../users/users.module';
import { AcceptedAudiencesRegistry } from './accepted-audiences.registry';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwksController } from './jwks.controller';
import { JwtAccessStrategy } from './jwt-access.strategy';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

@Module({
  imports: [
    JwtModule.register({}),
    TypeOrmModule.forFeature([ClientApp]),
    EntitlementsModule,
    UsersModule,
    TenantsModule,
    MembershipsModule,
    SessionsModule,
    SessionAnomalyModule,
    AuditModule,
    // AppAccessModule -> IntegrationsModule -> AuthModule, so importing it
    // here directly closes a cycle back to this module.
    forwardRef(() => AppAccessModule),
  ],
  controllers: [AuthController, JwksController],
  providers: [
    AuthService,
    TokenService,
    PasswordService,
    JwtAccessStrategy,
    AcceptedAudiencesRegistry,
  ],
  exports: [
    AuthService,
    TokenService,
    PasswordService,
    AcceptedAudiencesRegistry,
  ],
})
export class AuthModule {}
