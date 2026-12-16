import { createHash, createPublicKey, randomBytes } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import * as request from 'supertest';

// OAuth config is read when AppModule is imported, so set it first and
// import the module dynamically below.
const RESOURCE = 'https://crm.example.com/mcp';
const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
const ISSUER = 'http://localhost:3001';
process.env.AUTH_PUBLIC_URL = ISSUER;
process.env.OAUTH_RESOURCES = JSON.stringify({ [RESOURCE]: 'crm-mcp' });

type TokenBody = {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  error?: string;
};

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function extract(html: string, name: string): string {
  const match = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
  if (!match) throw new Error(`field ${name} not found`);
  return match[1];
}

describe('OAuth authorization server (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    const { OAUTH_GLOBAL_PREFIX_EXCLUDES } =
      await import('../../src/modules/oauth/oauth.constants');
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api', { exclude: OAUTH_GLOBAL_PREFIX_EXCLUDES });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  const http = () =>
    request(app.getHttpServer() as Parameters<typeof request>[0]);

  async function registerClient(): Promise<string> {
    const response = await http()
      .post('/api/oauth/register')
      .send({
        client_name: 'Claude',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    expect(response.status).toBe(201);
    return (response.body as { client_id: string }).client_id;
  }

  async function authorize(
    clientId: string,
    challenge: string,
    password = '123456',
  ) {
    const query = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      state: 'state-123',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
    };
    const form = await http().get('/api/oauth/authorize').query(query);
    expect(form.status).toBe(200);
    const cookie = form.headers['set-cookie'] as unknown as string[];

    return http()
      .post('/api/oauth/authorize')
      .set('Cookie', cookie)
      .type('form')
      .send({
        ...query,
        csrf_token: extract(form.text, 'csrf_token'),
        email: 'admin@test.com',
        password,
        tenant: 'sentinel-labs',
      });
  }

  async function obtainCode(clientId: string, challenge: string) {
    const response = await authorize(clientId, challenge);
    expect(response.status).toBe(303);
    const location = new URL(response.headers.location);
    expect(location.origin + location.pathname).toBe(REDIRECT_URI);
    expect(location.searchParams.get('state')).toBe('state-123');
    expect(location.searchParams.get('iss')).toBe(ISSUER);
    return location.searchParams.get('code')!;
  }

  function exchange(clientId: string, code: string, verifier: string) {
    return http().post('/api/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: RESOURCE,
    });
  }

  function refresh(clientId: string, refreshToken: string) {
    return http().post('/api/oauth/token').type('form').send({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    });
  }

  it('publishes RFC 8414 metadata at the host root', async () => {
    const response = await http().get(
      '/.well-known/oauth-authorization-server',
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      issuer: ISSUER,
      token_endpoint: `${ISSUER}/api/oauth/token`,
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('rejects registration with a non-https redirect URI', async () => {
    const response = await http()
      .post('/api/oauth/register')
      .send({ redirect_uris: ['http://evil.example.com/cb'] });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: 'invalid_redirect_uri' });
  });

  it('serves the login form with a strict CSP and an anti-CSRF cookie', async () => {
    const clientId = await registerClient();
    const { challenge } = pkcePair();

    const response = await http().get('/api/oauth/authorize').query({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      state: 's',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
    });

    expect(response.status).toBe(200);
    expect(response.headers['content-security-policy']).toContain(
      "form-action 'self' https://claude.ai",
    );
    expect(response.text).not.toContain('<script');
    expect(String(response.headers['set-cookie'])).toContain('oauth_csrf=');
  });

  it('runs the full authorization_code + PKCE flow and refresh rotation', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await obtainCode(clientId, challenge);

    const tokenResponse = await exchange(clientId, code, verifier);
    expect(tokenResponse.status).toBe(200);
    expect(tokenResponse.headers['cache-control']).toBe('no-store');
    const tokens = tokenResponse.body as TokenBody;
    expect(tokens.token_type).toBe('Bearer');

    // Verify like the MCP server would: JWKS + issuer + audience.
    const jwks = await http().get('/api/.well-known/jwks.json');
    const [jwk] = (jwks.body as { keys: Record<string, string>[] }).keys;
    const claims = jwt.verify(
      tokens.access_token,
      createPublicKey({ key: jwk, format: 'jwk' }),
      { algorithms: ['RS256'], issuer: ISSUER, audience: 'crm-mcp' },
    ) as jwt.JwtPayload;
    expect(claims.clientId).toBe(clientId);
    expect(claims.roles).toEqual(['OWNER']);

    // Audience isolation: not accepted by first-party endpoints.
    const me = await http()
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tokens.access_token}`);
    expect(me.status).toBe(401);

    const rotated = await refresh(clientId, tokens.refresh_token);
    expect(rotated.status).toBe(200);
    const rotatedTokens = rotated.body as TokenBody;
    expect(rotatedTokens.refresh_token).not.toBe(tokens.refresh_token);
    expect((jwt.decode(rotatedTokens.access_token) as jwt.JwtPayload).aud).toBe(
      'crm-mcp',
    );

    // Replaying the rotated-away refresh token kills the family.
    const replay = await refresh(clientId, tokens.refresh_token);
    expect(replay.status).toBe(400);
    expect(replay.body).toMatchObject({ error: 'invalid_grant' });
    expect((await refresh(clientId, rotatedTokens.refresh_token)).status).toBe(
      400,
    );
  });

  it('rejects a wrong PKCE verifier', async () => {
    const clientId = await registerClient();
    const { challenge } = pkcePair();
    const code = await obtainCode(clientId, challenge);

    const response = await exchange(clientId, code, pkcePair().verifier);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: 'invalid_grant' });
  });

  it('revokes the issued session when an authorization code is reused', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await obtainCode(clientId, challenge);

    const first = await exchange(clientId, code, verifier);
    expect(first.status).toBe(200);

    const second = await exchange(clientId, code, verifier);
    expect(second.status).toBe(400);
    expect(second.body).toMatchObject({ error: 'invalid_grant' });

    const refreshAfterReuse = await refresh(
      clientId,
      (first.body as TokenBody).refresh_token,
    );
    expect(refreshAfterReuse.status).toBe(400);
  });

  it('shows a generic error and issues no code on wrong credentials', async () => {
    const clientId = await registerClient();
    const response = await authorize(
      clientId,
      pkcePair().challenge,
      'wrong-pw',
    );

    expect(response.status).toBe(200);
    expect(response.headers.location).toBeUndefined();
    expect(response.text).toContain('No pudimos iniciar sesión');
  });

  it('rejects the form without the anti-CSRF cookie', async () => {
    const clientId = await registerClient();
    const response = await http()
      .post('/api/oauth/authorize')
      .type('form')
      .send({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        state: 's',
        code_challenge: pkcePair().challenge,
        code_challenge_method: 'S256',
        resource: RESOURCE,
        csrf_token: 'forged',
        email: 'admin@test.com',
        password: '123456',
        tenant: 'sentinel-labs',
      });

    expect(response.status).toBe(200);
    expect(response.headers.location).toBeUndefined();
  });

  it('does not accept first-party refresh tokens', async () => {
    const clientId = await registerClient();
    const login = await http().post('/api/auth/login').send({
      email: 'admin@test.com',
      password: '123456',
      tenantSlug: 'sentinel-labs',
    });
    expect(login.status).toBe(201);

    const response = await refresh(
      clientId,
      (login.body as { refreshToken: string }).refreshToken,
    );
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: 'invalid_grant' });
  });

  it('answers unsupported grant types in OAuth format', async () => {
    const response = await http()
      .post('/api/oauth/token')
      .type('form')
      .send({ grant_type: 'password' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: 'unsupported_grant_type',
      error_description: 'Unsupported grant_type',
    });
  });
});
