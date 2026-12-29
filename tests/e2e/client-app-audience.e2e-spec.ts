import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { Tenant } from '../../src/modules/tenants/entities/tenant.entity';
import { ClientApp } from '../../src/modules/integrations/entities/client-app.entity';
import { Session } from '../../src/modules/sessions/entities/session.entity';

describe('Client app settable audience (e2e)', () => {
  let app: INestApplication;
  let tenantsRepository: Repository<Tenant>;
  let clientAppsRepository: Repository<ClientApp>;
  let sessionsRepository: Repository<Session>;
  let tenantId: string;
  let originalBillingBypass: boolean;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.init();

    tenantsRepository = moduleFixture.get<Repository<Tenant>>(
      getRepositoryToken(Tenant),
    );
    clientAppsRepository = moduleFixture.get<Repository<ClientApp>>(
      getRepositoryToken(ClientApp),
    );
    sessionsRepository = moduleFixture.get<Repository<Session>>(
      getRepositoryToken(Session),
    );

    const tenant = await tenantsRepository.findOneOrFail({
      where: { slug: 'sentinel-labs' },
    });
    tenantId = tenant.id;
    originalBillingBypass = tenant.billingBypass;

    // The Auth API Pack must be enabled for the demo tenant to exercise the
    // ClientApp admin API; the seed tenant doesn't carry it by default. This
    // tenant is shared with other e2e specs, so the original value is
    // restored in `afterAll` to avoid leaking state across spec files.
    if (!tenant.billingBypass) {
      tenant.billingBypass = true;
      await tenantsRepository.save(tenant);
    }
  });

  beforeEach(async () => {
    await sessionsRepository
      .createQueryBuilder()
      .delete()
      .from(Session)
      .execute();
    await clientAppsRepository
      .createQueryBuilder()
      .delete()
      .from(ClientApp)
      .where('slug = :slug', { slug: 'audience-e2e-app' })
      .execute();
  });

  afterAll(async () => {
    if (!originalBillingBypass) {
      await tenantsRepository.update(
        { id: tenantId },
        { billingBypass: originalBillingBypass },
      );
    }
    if (app) {
      await app.close();
    }
  });

  const login = async (clientAppId?: string) =>
    request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        email: 'admin@test.com',
        password: '123456',
        tenantSlug: 'sentinel-labs',
        ...(clientAppId ? { clientAppId } : {}),
      });

  /**
   * The registry refresh after an audience-change NOTIFY is async, so retry
   * the login a bounded number of times instead of a fixed sleep — passes as
   * soon as the registry has picked it up, and doesn't flake under load the
   * way a fixed delay would.
   */
  const loginUntilAccepted = async (
    clientAppId: string,
    attempts = 15,
    delayMs = 50,
  ) => {
    let last: Awaited<ReturnType<typeof login>> | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      last = await login(clientAppId);
      if (last.status === 201) {
        return last;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return last!;
  };

  it('PATCH sets an audience, and a subsequent login with that clientAppId mints a token GET /api/auth/me accepts', async () => {
    const adminLogin = await login();
    expect(adminLogin.status).toBe(201);
    const adminToken = adminLogin.body.accessToken as string;

    const adminMe = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminMe.status).toBe(200);
    const adminUserId = adminMe.body.user.id as string;

    const createRes = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Audience E2E App', slug: 'audience-e2e-app' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.audience).toBeNull();
    const clientAppId = createRes.body.id as string;

    const patchRes = await request(app.getHttpServer())
      .patch(`/api/tenants/${tenantId}/client-apps/${clientAppId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ audience: 'audience-e2e-app-aud' });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.audience).toBe('audience-e2e-app-aud');

    // Forward-compatible with the next task: login will require an active
    // app_membership whenever a clientAppId is passed, so grant the admin
    // user access to this app now (AppAccessService.grant requires the user
    // to already be an active tenant member, which the seeded admin is).
    const grantRes = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps/${clientAppId}/members`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: adminUserId });
    expect([200, 201]).toContain(grantRes.status);

    // The NOTIFY-driven AcceptedAudiencesRegistry refreshes asynchronously;
    // retry the login until it picks up the new audience instead of a fixed
    // sleep (see `loginUntilAccepted`).
    const appLogin = await loginUntilAccepted(clientAppId);
    expect(appLogin.status).toBe(201);
    const appAccessToken = appLogin.body.accessToken as string;

    const meResponse = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${appAccessToken}`);

    expect(meResponse.status).toBe(200);
    expect(meResponse.body.user.email).toBe('admin@test.com');
  });

  /** Decodes a JWT's payload segment without verifying it (test-only helper). */
  const decodeJwtPayload = (token: string): Record<string, unknown> =>
    JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

  it('a revoked app grant fails the next refresh instead of keeping the family alive (Finding 1)', async () => {
    const adminLogin = await login();
    const adminToken = adminLogin.body.accessToken as string;

    const adminMe = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    const adminUserId = adminMe.body.user.id as string;

    const createRes = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Audience E2E App', slug: 'audience-e2e-app' });
    const clientAppId = createRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps/${clientAppId}/members`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: adminUserId });

    const appLogin = await login(clientAppId);
    expect(appLogin.status).toBe(201);
    const refreshToken = appLogin.body.refreshToken as string;

    const revokeRes = await request(app.getHttpServer())
      .delete(
        `/api/tenants/${tenantId}/client-apps/${clientAppId}/members/${adminUserId}`,
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(revokeRes.status).toBe(204);

    const refreshRes = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken });

    expect(refreshRes.status).toBe(401);

    // The family is revoked, not just this one rotation rejected: a retry
    // with the same (still cryptographically valid) refresh token must also
    // fail, proving the session itself died rather than a transient check.
    const retryRes = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken });
    expect(retryRes.status).toBe(401);
  });

  it('refresh re-resolves a changed app audience instead of re-stamping the stale one (Finding 1/2)', async () => {
    const adminLogin = await login();
    const adminToken = adminLogin.body.accessToken as string;

    const adminMe = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    const adminUserId = adminMe.body.user.id as string;

    const createRes = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Audience E2E App', slug: 'audience-e2e-app' });
    const clientAppId = createRes.body.id as string;

    await request(app.getHttpServer())
      .patch(`/api/tenants/${tenantId}/client-apps/${clientAppId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ audience: 'audience-e2e-app-aud' });

    await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/client-apps/${clientAppId}/members`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: adminUserId });

    const appLogin = await loginUntilAccepted(clientAppId);
    expect(appLogin.status).toBe(201);
    const refreshToken = appLogin.body.refreshToken as string;
    expect(decodeJwtPayload(appLogin.body.accessToken as string).aud).toBe(
      'audience-e2e-app-aud',
    );

    // Change the app's audience after the token was minted.
    const patchRes = await request(app.getHttpServer())
      .patch(`/api/tenants/${tenantId}/client-apps/${clientAppId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ audience: 'audience-e2e-app-aud-v2' });
    expect(patchRes.status).toBe(200);

    const refreshRes = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken });

    expect(refreshRes.status).toBe(201);
    // Fresh resolution, not the stale value captured at login time.
    expect(
      decodeJwtPayload(refreshRes.body.accessToken as string).aud,
    ).toBe('audience-e2e-app-aud-v2');
  });
});
