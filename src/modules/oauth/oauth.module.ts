import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReplayModule } from '../../common/replay/replay.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { SessionsModule } from '../sessions/sessions.module';
import { OAuthAuthorizationCode } from './entities/oauth-authorization-code.entity';
import { OAuthClient } from './entities/oauth-client.entity';
import { OAuthAdminController } from './oauth-admin.controller';
import { OAuthClientsService } from './oauth-clients.service';
import { OAuthMetadataController } from './oauth-metadata.controller';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';

/**
 * OAuth 2.1 authorization server (authorization_code + PKCE S256, refresh
 * rotation, RFC 7591 registration, RFC 8414 metadata) for remote MCP
 * clients such as Claude. Reuses AuthService for credentials and sessions.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([OAuthClient, OAuthAuthorizationCode]),
    AuthModule,
    SessionsModule,
    AuditModule,
    ReplayModule,
  ],
  controllers: [
    OAuthController,
    OAuthMetadataController,
    OAuthAdminController,
  ],
  providers: [OAuthService, OAuthClientsService],
})
export class OAuthModule {}
