import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, Repository } from 'typeorm';
import { IntegrationsService } from './integrations.service';
import { ClientApp } from './entities/client-app.entity';
import { ServiceAccount } from './entities/service-account.entity';
import { Environment } from './entities/environment.entity';
import { BillingMeteringService } from '../../common/modules/billing-metering/billing-metering.service';
import { TenantsService } from '../tenants/tenants.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { TokenService } from '../auth/token.service';
import { CLIENT_APP_AUDIENCES_CHANGED } from '../auth/accepted-audiences.registry';
import type { JwtConfig } from '../auth/types/jwt-config.type';

describe('IntegrationsService - client app audience', () => {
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

  let clientAppsRepository: jest.Mocked<
    Pick<Repository<ClientApp>, 'create' | 'save' | 'findOne' | 'count'>
  >;
  let environmentsRepository: jest.Mocked<
    Pick<Repository<Environment>, 'findOne' | 'create' | 'save'>
  >;
  let dataSource: { query: jest.Mock };
  let service: IntegrationsService;
  let nextAppId: number;

  beforeEach(() => {
    nextAppId = 1;

    clientAppsRepository = {
      create: jest.fn((input) => ({ ...input })),
      save: jest.fn(async (app) => ({
        id: `app-${nextAppId++}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...app,
      })),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<Repository<ClientApp>>;

    environmentsRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((input) => ({ ...input })),
      save: jest.fn(async (env) => ({
        id: 'env-1',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...env,
      })),
    } as unknown as jest.Mocked<Repository<Environment>>;

    dataSource = { query: jest.fn().mockResolvedValue(undefined) };

    const tenantsService = {
      findById: jest.fn().mockResolvedValue({ id: 'tenant-1', maxClientApps: 0 }),
    } as unknown as TenantsService;

    const entitlementsService = {
      resolveForTenant: jest.fn().mockReturnValue({ features: { apiAuth: true } }),
    } as unknown as EntitlementsService;

    const configService = {
      get: jest.fn().mockReturnValue(jwtConfig),
    } as unknown as ConfigService;

    service = new IntegrationsService(
      clientAppsRepository as unknown as Repository<ClientApp>,
      {} as unknown as Repository<ServiceAccount>,
      environmentsRepository as unknown as Repository<Environment>,
      {} as unknown as BillingMeteringService,
      tenantsService,
      entitlementsService,
      {} as unknown as TokenService,
      configService,
      dataSource as unknown as DataSource,
    );
  });

  describe('createClientApp', () => {
    it('persists a valid audience and returns it from toClientApp', async () => {
      const result = await service.createClientApp('tenant-1', {
        name: 'Estudios Bíblicos',
        slug: 'estudios-biblicos',
        audience: 'estudios-biblicos',
      });

      expect(result.audience).toBe('estudios-biblicos');
    });

    it('rejects the reserved default audience', async () => {
      await expect(
        service.createClientApp('tenant-1', {
          name: 'App',
          slug: 'app-x',
          audience: 'zerotrust-api',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects a reserved value with surrounding whitespace (trimmed before check)', async () => {
      await expect(
        service.createClientApp('tenant-1', {
          name: 'App',
          slug: 'app-x',
          audience: 'zerotrust-api ',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects an audience already used by another app in any tenant', async () => {
      clientAppsRepository.findOne
        .mockResolvedValueOnce(null) // slug uniqueness check
        .mockResolvedValueOnce({
          id: 'other-app',
          audience: 'estudios-biblicos',
        } as ClientApp); // audience uniqueness check

      await expect(
        service.createClientApp('tenant-2', {
          name: 'App',
          slug: 'app-y',
          audience: 'estudios-biblicos',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects a colliding value with surrounding whitespace (trimmed before check)', async () => {
      clientAppsRepository.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'other-app',
          audience: 'estudios-biblicos',
        } as ClientApp);

      await expect(
        service.createClientApp('tenant-2', {
          name: 'App',
          slug: 'app-y',
          audience: 'estudios-biblicos ',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('emits a NOTIFY on CLIENT_APP_AUDIENCES_CHANGED when an audience is set', async () => {
      await service.createClientApp('tenant-1', {
        name: 'App',
        slug: 'app-z',
        audience: 'app-z-aud',
      });

      expect(dataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_notify'),
        [CLIENT_APP_AUDIENCES_CHANGED],
      );
    });

    it('does not emit NOTIFY when no audience is provided', async () => {
      await service.createClientApp('tenant-1', {
        name: 'App',
        slug: 'app-no-aud',
      });

      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('swallows a failed NOTIFY instead of failing an already-committed create (best-effort, post-commit)', async () => {
      dataSource.query.mockRejectedValueOnce(new Error('connection lost'));

      await expect(
        service.createClientApp('tenant-1', {
          name: 'App',
          slug: 'app-notify-fail',
          audience: 'app-notify-fail-aud',
        }),
      ).resolves.toEqual(expect.objectContaining({ slug: 'app-notify-fail' }));
    });

    it('maps a DB-level unique-violation on the audience index to ConflictException (TOCTOU backstop)', async () => {
      // The findOne pre-check passes (no known colliding row yet — e.g. a
      // concurrent request committed between the check and this save), but
      // the partial unique index on client_apps.audience still rejects the
      // write at the database.
      clientAppsRepository.save.mockRejectedValueOnce(
        Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
          constraint: 'UQ_client_apps_audience',
        }),
      );

      await expect(
        service.createClientApp('tenant-1', {
          name: 'App',
          slug: 'app-race',
          audience: 'raced-aud',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('does not mask an unrelated unique-violation (e.g. slug) as an audience conflict', async () => {
      clientAppsRepository.save.mockRejectedValueOnce(
        Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
          constraint: 'UQ_client_apps_tenant_slug',
        }),
      );

      await expect(
        service.createClientApp('tenant-1', {
          name: 'App',
          slug: 'app-race',
          audience: 'raced-aud',
        }),
      ).rejects.toThrow('duplicate key value violates unique constraint');
    });
  });

  describe('updateClientApp', () => {
    function queueApp(overrides: Partial<ClientApp> = {}): void {
      clientAppsRepository.findOne.mockResolvedValueOnce({
        id: 'app-1',
        tenantId: 'tenant-1',
        name: 'App',
        slug: 'app-1',
        description: null,
        audience: null,
        isActive: true,
        createdByUserId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      } as ClientApp);
    }

    it('clears the audience when passed null', async () => {
      queueApp({ audience: 'old-aud' });

      const result = await service.updateClientApp('tenant-1', 'app-1', {
        audience: null,
      });

      expect(result.audience).toBeNull();
    });

    it('leaves the audience untouched when the field is omitted', async () => {
      queueApp({ audience: 'kept-aud' });

      const result = await service.updateClientApp('tenant-1', 'app-1', {
        name: 'Renamed',
      });

      expect(result.audience).toBe('kept-aud');
    });

    it('sets a new valid audience', async () => {
      queueApp({ audience: null });

      const result = await service.updateClientApp('tenant-1', 'app-1', {
        audience: 'new-aud',
      });

      expect(result.audience).toBe('new-aud');
    });

    it('emits NOTIFY when setting a new audience', async () => {
      queueApp({ audience: null });

      await service.updateClientApp('tenant-1', 'app-1', {
        audience: 'new-aud',
      });

      expect(dataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_notify'),
        [CLIENT_APP_AUDIENCES_CHANGED],
      );
    });

    it('emits NOTIFY when clearing an audience to null', async () => {
      queueApp({ audience: 'old-aud' });

      await service.updateClientApp('tenant-1', 'app-1', {
        audience: null,
      });

      expect(dataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_notify'),
        [CLIENT_APP_AUDIENCES_CHANGED],
      );
    });

    it('does not emit NOTIFY when the field is omitted', async () => {
      queueApp({ audience: 'kept-aud' });

      await service.updateClientApp('tenant-1', 'app-1', { name: 'Renamed' });

      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('rejects an update to a reserved audience', async () => {
      queueApp({ audience: null });

      await expect(
        service.updateClientApp('tenant-1', 'app-1', {
          audience: 'zerotrust-api',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects an update colliding with another app globally', async () => {
      queueApp({ audience: null });
      clientAppsRepository.findOne.mockResolvedValueOnce({
        id: 'other-app',
        audience: 'taken-aud',
      } as ClientApp);

      await expect(
        service.updateClientApp('tenant-1', 'app-1', {
          audience: 'taken-aud',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows updating an app to keep its own current audience (no self-conflict)', async () => {
      queueApp({ audience: 'own-aud' });
      clientAppsRepository.findOne.mockResolvedValueOnce({
        id: 'app-1',
        audience: 'own-aud',
      } as ClientApp);

      const result = await service.updateClientApp('tenant-1', 'app-1', {
        audience: 'own-aud',
      });

      expect(result.audience).toBe('own-aud');
    });
  });
});
