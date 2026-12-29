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

    // The Auth API Pack must be enabled for the demo tenant to exercise the
    // ClientApp admin API; the seed tenant doesn't carry it by default.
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

    // Give the NOTIFY-driven AcceptedAudiencesRegistry a moment to refresh
    // in-process before minting/verifying a token for the new audience.
    await new Promise((resolve) => setTimeout(resolve, 300));

    const appLogin = await login(clientAppId);
    expect(appLogin.status).toBe(201);
    const appAccessToken = appLogin.body.accessToken as string;

    const meResponse = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${appAccessToken}`);

    expect(meResponse.status).toBe(200);
    expect(meResponse.body.user.email).toBe('admin@test.com');
  });
});
