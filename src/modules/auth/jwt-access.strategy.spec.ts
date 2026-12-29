import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { JwtAccessStrategy } from './jwt-access.strategy';
import { AcceptedAudiencesRegistry } from './accepted-audiences.registry';
import { AccessTokenPayload } from './types/access-token-payload.type';
import type { JwtConfig } from './types/jwt-config.type';

describe('JwtAccessStrategy', () => {
  const jwtConfig: JwtConfig = {
    issuer: 'auth',
    audience: 'zerotrust-api',
    acceptedAudiences: ['zerotrust-api'],
    accessSecret: 's',
    refreshSecret: 'r',
    accessExpiresIn: '15m',
    refreshExpiresIn: '7d',
    privateKey: 'priv',
    publicKey: 'pub',
    kid: 'kid-1',
  };

  const payload: AccessTokenPayload = {
    sub: 'user-123',
    tenantId: 'tenant-abc',
    roles: ['admin'],
    sessionId: 'session-xyz',
    type: 'access',
    aud: 'zerotrust-api',
  };

  function makeStrategy(isAccepted: boolean): JwtAccessStrategy {
    const configService = {
      get: jest.fn().mockReturnValue(jwtConfig),
    } as unknown as ConfigService;
    // Plain-object mock (not cast through the real class) so asserting on
    // `isAccepted` doesn't trip @typescript-eslint/unbound-method.
    const registry: { isAccepted: jest.Mock } = {
      isAccepted: jest.fn().mockReturnValue(isAccepted),
    };

    return new JwtAccessStrategy(
      configService,
      registry as unknown as AcceptedAudiencesRegistry,
    );
  }

  it('returns the payload when the registry accepts the token audience', () => {
    const strategy = makeStrategy(true);

    expect(strategy.validate(payload)).toBe(payload);
  });

  it('throws UnauthorizedException when the registry rejects the token audience', () => {
    const strategy = makeStrategy(false);

    expect(() => strategy.validate(payload)).toThrow(UnauthorizedException);
    expect(() => strategy.validate(payload)).toThrow('Invalid access token');
  });
});
