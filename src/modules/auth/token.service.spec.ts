import { generateKeyPairSync } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as jwt from 'jsonwebtoken';
import { DataSource, Repository } from 'typeorm';
import { AcceptedAudiencesRegistry } from './accepted-audiences.registry';
import { ClientApp } from '../integrations/entities/client-app.entity';
import { TokenService } from './token.service';
import type { JwtConfig } from './types/jwt-config.type';

/** Builds a registry with its LISTEN wiring untouched (tests call refresh() directly). */
function makeAcceptedAudiencesRegistry(
  jwtConfig: JwtConfig,
  activeAppAudiences: string[] = [],
): AcceptedAudiencesRegistry {
  const configService = {
    get: jest.fn().mockReturnValue(jwtConfig),
  } as unknown as ConfigService;
  const repository = {
    find: jest
      .fn()
      .mockResolvedValue(activeAppAudiences.map((audience) => ({ audience }))),
  } as unknown as Repository<ClientApp>;
  const dataSource = {} as unknown as DataSource;

  return new AcceptedAudiencesRegistry(repository, configService, dataSource);
}

// Decode a JWT protected header without trusting the service under test.
function decodeProtectedHeader(token: string): Record<string, unknown> {
  const [headerSegment] = token.split('.');
  return JSON.parse(
    Buffer.from(headerSegment, 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
}

describe('TokenService (RS256 access tokens)', () => {
  const TEST_KID = 'test-kid-1';

  let jwtConfig: JwtConfig;
  let service: TokenService;

  const signParams = {
    userId: 'user-123',
    tenantId: 'tenant-abc',
    roles: ['admin'],
    sessionId: 'session-xyz',
  };

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    jwtConfig = {
      issuer: 'auth',
      audience: 'zerotrust-api',
      acceptedAudiences: ['zerotrust-api', 'crm-interesados'],
      accessSecret: 'change-me-access-secret',
      refreshSecret: 'change-me-refresh-secret',
      accessExpiresIn: '15m',
      refreshExpiresIn: '7d',
      privateKey,
      publicKey,
      kid: TEST_KID,
    };

    const configService = {
      get: jest.fn().mockReturnValue(jwtConfig),
    } as unknown as ConfigService;

    // 'crm-app-dynamic' is NOT in the static acceptedAudiences list; it only
    // becomes acceptable through the registry's DB-backed refresh(), proving
    // the verify path consults the live registry rather than static config.
    const registry = makeAcceptedAudiencesRegistry(jwtConfig, [
      'crm-app-dynamic',
    ]);
    await registry.refresh();

    service = new TokenService(new JwtService(), configService, registry);
  });

  it('signs with a protected header carrying alg:RS256 and the configured kid', async () => {
    const token = await service.signAccessToken(signParams);

    const header = decodeProtectedHeader(token);

    expect(header.alg).toBe('RS256');
    expect(header.kid).toBe(TEST_KID);
  });

  it('produces a token that verifies against the public key with RS256 and the expected claims', async () => {
    const token = await service.signAccessToken(signParams);

    const payload = jwt.verify(token, jwtConfig.publicKey, {
      algorithms: ['RS256'],
      issuer: 'auth',
      audience: 'zerotrust-api',
    }) as jwt.JwtPayload;

    expect(payload.sub).toBe('user-123');
    expect(payload.tenantId).toBe('tenant-abc');
    expect(payload.type).toBe('access');
    expect(payload.iss).toBe('auth');
    expect(payload.aud).toBe('zerotrust-api');
  });

  it('accepts a freshly signed RS256 access token via verifyAccessToken', async () => {
    const token = await service.signAccessToken(signParams);

    const payload = await service.verifyAccessToken(token);

    expect(payload.sub).toBe('user-123');
    expect(payload.tenantId).toBe('tenant-abc');
    expect(payload.type).toBe('access');
  });

  it('rejects an HS256 token presented to verifyAccessToken', async () => {
    const hsToken = await new JwtService().signAsync(
      { sub: 'user-123', tenantId: 'tenant-abc', type: 'access' },
      {
        secret: jwtConfig.accessSecret,
        issuer: jwtConfig.issuer,
        audience: jwtConfig.audience,
        expiresIn: '15m',
      },
    );

    await expect(service.verifyAccessToken(hsToken)).rejects.toThrow(
      'Invalid access token',
    );
  });

  describe('audience override (OAuth clients)', () => {
    it('keeps the configured audience and no OAuth claims by default', async () => {
      const pair = await service.generateTokenPair(signParams);

      const access = jwt.decode(pair.accessToken) as jwt.JwtPayload;
      expect(access.aud).toBe('zerotrust-api');
      expect(access.clientId).toBeUndefined();

      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.oauth).toBeUndefined();
    });

    it('signs the access token for the given audience/issuer and binds the refresh token to the client', async () => {
      const pair = await service.generateTokenPair({
        ...signParams,
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        clientId: 'client-1',
        scope: 'crm.read',
      });

      const access = jwt.verify(pair.accessToken, jwtConfig.publicKey, {
        algorithms: ['RS256'],
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
      }) as jwt.JwtPayload;
      expect(access.clientId).toBe('client-1');
      expect(access.scopes).toEqual(['crm.read']);

      // First-party verification (zerotrust-api audience) must reject it.
      await expect(service.verifyAccessToken(pair.accessToken)).rejects.toThrow(
        'Invalid access token',
      );

      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.oauth).toEqual({
        clientId: 'client-1',
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        scope: 'crm.read',
      });
    });
  });

  describe('first-party per-app audience (continuity across refresh)', () => {
    it('stamps the app audience on the access token and carries it on the refresh token (no OAuth)', async () => {
      const pair = await service.generateTokenPair({
        ...signParams,
        audience: 'crm-interesados',
      });

      const access = jwt.verify(pair.accessToken, jwtConfig.publicKey, {
        algorithms: ['RS256'],
        audience: 'crm-interesados',
        issuer: 'auth',
      }) as jwt.JwtPayload;
      expect(access.type).toBe('access');

      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      // Carried for continuity, but NOT as OAuth claims.
      expect(refresh.oauth).toBeUndefined();
      expect(refresh.appAudience).toBe('crm-interesados');
    });

    it('does not carry an appAudience for a plain default-audience session', async () => {
      const pair = await service.generateTokenPair(signParams);
      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.appAudience).toBeUndefined();
    });

    it('carries clientAppId on the refresh token (alongside appAudience) when the login targeted an app', async () => {
      const pair = await service.generateTokenPair({
        ...signParams,
        audience: 'crm-interesados',
        clientAppId: 'app-1',
      });
      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.clientAppId).toBe('app-1');
      expect(refresh.appAudience).toBe('crm-interesados');
    });

    it('carries clientAppId even when the targeted app has no dedicated audience', async () => {
      const pair = await service.generateTokenPair({
        ...signParams,
        clientAppId: 'app-1',
      });
      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.clientAppId).toBe('app-1');
      expect(refresh.appAudience).toBeUndefined();
    });

    it('does not carry clientAppId when the login did not target an app', async () => {
      const pair = await service.generateTokenPair(signParams);
      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.clientAppId).toBeUndefined();
    });

    it('never carries clientAppId on an OAuth-issued refresh token', async () => {
      const pair = await service.generateTokenPair({
        ...signParams,
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        clientId: 'client-1',
        scope: 'crm.read',
      });
      const refresh = await service.verifyRefreshToken(pair.refreshToken);
      expect(refresh.clientAppId).toBeUndefined();
    });

    it('verifyAccessToken accepts a registered per-app audience (so /me still works)', async () => {
      const token = await service.signAccessToken({
        ...signParams,
        audience: 'crm-interesados',
      });
      const payload = await service.verifyAccessToken(token);
      expect(payload.sub).toBe('user-123');
    });

    it('verifyAccessToken accepts an audience registered only via AcceptedAudiencesRegistry (not in static acceptedAudiences)', async () => {
      const token = await service.signAccessToken({
        ...signParams,
        audience: 'crm-app-dynamic',
      });
      const payload = await service.verifyAccessToken(token);
      expect(payload.sub).toBe('user-123');
    });

    it('verifyAccessToken rejects an unregistered audience', async () => {
      const token = await service.signAccessToken({
        ...signParams,
        audience: 'not-registered',
      });
      await expect(service.verifyAccessToken(token)).rejects.toThrow(
        'Invalid access token',
      );
    });
  });
});
