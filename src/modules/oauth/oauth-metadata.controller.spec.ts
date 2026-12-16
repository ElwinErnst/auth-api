import { NotFoundException } from '@nestjs/common';
import { parseOAuthConfig } from '../../config/oauth.config';
import { OAuthMetadataController } from './oauth-metadata.controller';

describe('OAuthMetadataController', () => {
  const build = (env: Record<string, string>) => {
    const config = parseOAuthConfig(env);
    return new OAuthMetadataController({ get: () => config } as never);
  };

  it('publishes RFC 8414 metadata rooted at AUTH_PUBLIC_URL', () => {
    const metadata = build({
      NODE_ENV: 'production',
      AUTH_PUBLIC_URL: 'https://auth.example.com',
    }).getMetadata();

    expect(metadata).toEqual({
      issuer: 'https://auth.example.com',
      authorization_endpoint: 'https://auth.example.com/api/oauth/authorize',
      token_endpoint: 'https://auth.example.com/api/oauth/token',
      registration_endpoint: 'https://auth.example.com/api/oauth/register',
      jwks_uri: 'https://auth.example.com/api/.well-known/jwks.json',
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('is not found when the authorization server is disabled', () => {
    expect(() => build({ NODE_ENV: 'production' }).getMetadata()).toThrow(
      NotFoundException,
    );
  });
});
