import { generateKeyPairSync } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { JwksController } from './jwks.controller';
import type { JwtConfig } from './types/jwt-config.type';

describe('JwksController', () => {
  const TEST_KID = 'test-kid-1';
  let publicKey: string;
  let jwtConfig: JwtConfig;

  beforeAll(() => {
    const keyPair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    publicKey = keyPair.publicKey;

    jwtConfig = {
      issuer: 'auth',
      audience: 'zerotrust-api',
      acceptedAudiences: ['zerotrust-api'],
      accessSecret: 'change-me-access-secret',
      refreshSecret: 'change-me-refresh-secret',
      accessExpiresIn: '15m',
      refreshExpiresIn: '7d',
      privateKey: keyPair.privateKey,
      publicKey,
      kid: TEST_KID,
    };
  });

  async function buildApp(
    configOverrides: Partial<JwtConfig> & Record<string, unknown> = {},
  ): Promise<INestApplication> {
    const configService = {
      get: jest.fn().mockReturnValue({ ...jwtConfig, ...configOverrides }),
    } as unknown as ConfigService;

    const moduleRef = await Test.createTestingModule({
      controllers: [JwksController],
      providers: [{ provide: ConfigService, useValue: configService }],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    return app;
  }

  afterEach(() => {
    delete process.env.AUTH_JWT_PUBLIC_KEY_NEXT;
    delete process.env.AUTH_JWT_KID_NEXT;
  });

  it('returns 200 with no Authorization header and a well-formed JWK set', async () => {
    const app = await buildApp();

    const response = await request(app.getHttpServer()).get(
      '/.well-known/jwks.json',
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ keys: expect.any(Array) });
    expect(response.body.keys).toHaveLength(1);

    const [key] = response.body.keys;
    expect(key.kty).toBe('RSA');
    expect(key.kid).toBe(TEST_KID);
    expect(key.use).toBe('sig');
    expect(key.alg).toBe('RS256');
    expect(typeof key.n).toBe('string');
    expect(typeof key.e).toBe('string');

    await app.close();
  });

  it('sets a public Cache-Control header', async () => {
    const app = await buildApp();

    const response = await request(app.getHttpServer()).get(
      '/.well-known/jwks.json',
    );

    expect(response.headers['cache-control']).toMatch(/public/);
    expect(response.headers['cache-control']).toMatch(/max-age=\d+/);

    await app.close();
  });

  it('never exposes private key material', async () => {
    const app = await buildApp();

    const response = await request(app.getHttpServer()).get(
      '/.well-known/jwks.json',
    );

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toMatch(/BEGIN (RSA )?PRIVATE KEY/);
    for (const key of response.body.keys) {
      expect(key.d).toBeUndefined();
      expect(key.p).toBeUndefined();
      expect(key.q).toBeUndefined();
    }

    await app.close();
  });

  it('includes a second key when AUTH_JWT_PUBLIC_KEY_NEXT and AUTH_JWT_KID_NEXT are configured', async () => {
    const nextKeyPair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.AUTH_JWT_PUBLIC_KEY_NEXT = nextKeyPair.publicKey;
    process.env.AUTH_JWT_KID_NEXT = 'next-kid-2';

    const app = await buildApp();

    const response = await request(app.getHttpServer()).get(
      '/.well-known/jwks.json',
    );

    expect(response.body.keys).toHaveLength(2);
    const kids = response.body.keys.map((key: { kid: string }) => key.kid);
    expect(kids).toEqual(expect.arrayContaining([TEST_KID, 'next-kid-2']));

    await app.close();
  });
});
