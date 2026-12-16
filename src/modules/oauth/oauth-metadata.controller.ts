import { Controller, Get, Header, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OAuthConfig } from '../../config/oauth.config';
import { OAUTH_SUPPORTED_GRANT_TYPES } from './oauth.constants';

export type AuthorizationServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  jwks_uri: string;
  response_types_supported: string[];
  response_modes_supported: string[];
  grant_types_supported: string[];
  code_challenge_methods_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  authorization_response_iss_parameter_supported: boolean;
};

/**
 * RFC 8414 metadata. Served at the host root (excluded from the global `/api`
 * prefix) because the issuer is the bare AUTH_PUBLIC_URL origin.
 */
@Controller('.well-known')
export class OAuthMetadataController {
  constructor(private readonly configService: ConfigService) {}

  @Get('oauth-authorization-server')
  @Header('Cache-Control', 'public, max-age=300')
  getMetadata(): AuthorizationServerMetadata {
    const issuer = this.configService.get<OAuthConfig>('oauth')!.publicUrl;
    if (!issuer) {
      throw new NotFoundException();
    }

    return {
      issuer,
      authorization_endpoint: `${issuer}/api/oauth/authorize`,
      token_endpoint: `${issuer}/api/oauth/token`,
      registration_endpoint: `${issuer}/api/oauth/register`,
      jwks_uri: `${issuer}/api/.well-known/jwks.json`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: [...OAUTH_SUPPORTED_GRANT_TYPES],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    };
  }
}
