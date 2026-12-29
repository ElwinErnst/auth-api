import { EventEmitter } from 'events';
import { ConfigService } from '@nestjs/config';
import { DataSource, Repository } from 'typeorm';
import {
  AcceptedAudiencesRegistry,
  CLIENT_APP_AUDIENCES_CHANGED,
} from './accepted-audiences.registry';
import { ClientApp } from '../integrations/entities/client-app.entity';
import type { JwtConfig } from './types/jwt-config.type';

/** Fake raw `pg` client good enough to drive LISTEN/NOTIFY wiring in tests. */
class FakeListenClient extends EventEmitter {
  query = jest.fn().mockResolvedValue(undefined);
}

describe('AcceptedAudiencesRegistry', () => {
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

  function makeConfigService(): ConfigService {
    return {
      get: jest.fn().mockReturnValue(jwtConfig),
    } as unknown as ConfigService;
  }

  function makeRepository(
    rows: Array<{ audience: string | null }>,
  ): Repository<ClientApp> {
    return {
      find: jest.fn().mockResolvedValue(rows),
    } as unknown as Repository<ClientApp>;
  }

  // `createQueryRunner` is returned alongside the `DataSource` mock (rather
  // than read back off it) so assertions don't trip
  // @typescript-eslint/unbound-method on a `DataSource`-typed property.
  function makeDataSource(clients: FakeListenClient[]): {
    dataSource: DataSource;
    createQueryRunner: jest.Mock;
  } {
    let index = 0;
    const createQueryRunner = jest.fn().mockImplementation(() => {
      const client = clients[Math.min(index, clients.length - 1)];
      index += 1;
      return {
        connect: jest.fn().mockResolvedValue(client),
        release: jest.fn().mockResolvedValue(undefined),
      };
    });
    return {
      dataSource: { createQueryRunner } as unknown as DataSource,
      createQueryRunner,
    };
  }

  describe('isAccepted', () => {
    it('returns true for the configured default audience', () => {
      const registry = new AcceptedAudiencesRegistry(
        makeRepository([]),
        makeConfigService(),
        makeDataSource([new FakeListenClient()]).dataSource,
      );

      expect(registry.isAccepted('zerotrust-api')).toBe(true);
    });

    it('returns true for an active app audience loaded from the repo', async () => {
      const registry = new AcceptedAudiencesRegistry(
        makeRepository([{ audience: 'crm-interesados' }]),
        makeConfigService(),
        makeDataSource([new FakeListenClient()]).dataSource,
      );
      await registry.refresh();

      expect(registry.isAccepted('crm-interesados')).toBe(true);
    });

    it('returns true when one element of a string[] aud is accepted', async () => {
      const registry = new AcceptedAudiencesRegistry(
        makeRepository([{ audience: 'crm-interesados' }]),
        makeConfigService(),
        makeDataSource([new FakeListenClient()]).dataSource,
      );
      await registry.refresh();

      expect(registry.isAccepted(['unknown-aud', 'crm-interesados'])).toBe(
        true,
      );
    });

    it('returns false for an unknown audience', async () => {
      const registry = new AcceptedAudiencesRegistry(
        makeRepository([]),
        makeConfigService(),
        makeDataSource([new FakeListenClient()]).dataSource,
      );
      await registry.refresh();

      expect(registry.isAccepted('not-registered')).toBe(false);
    });
  });

  describe('refresh', () => {
    it('reflects a newly-added active app audience and drops a removed/deactivated one', async () => {
      const repository = makeRepository([{ audience: 'crm-interesados' }]);
      const registry = new AcceptedAudiencesRegistry(
        repository,
        makeConfigService(),
        makeDataSource([new FakeListenClient()]).dataSource,
      );
      await registry.refresh();
      expect(registry.isAccepted('crm-interesados')).toBe(true);

      (repository.find as jest.Mock).mockResolvedValue([
        { audience: 'new-app-aud' },
      ]);
      await registry.refresh();

      expect(registry.isAccepted('new-app-aud')).toBe(true);
      expect(registry.isAccepted('crm-interesados')).toBe(false);
      // Default audience is never dropped.
      expect(registry.isAccepted('zerotrust-api')).toBe(true);
    });
  });

  describe('LISTEN subscription resilience', () => {
    it('re-establishes the subscription and re-runs refresh() when the listen client errors', async () => {
      const firstClient = new FakeListenClient();
      const secondClient = new FakeListenClient();
      const repository = makeRepository([{ audience: 'crm-interesados' }]);
      const { dataSource, createQueryRunner } = makeDataSource([
        firstClient,
        secondClient,
      ]);
      const registry = new AcceptedAudiencesRegistry(
        repository,
        makeConfigService(),
        dataSource,
      );

      await registry.onModuleInit();
      expect(createQueryRunner).toHaveBeenCalledTimes(1);
      expect(firstClient.query).toHaveBeenCalledWith(
        `LISTEN "${CLIENT_APP_AUDIENCES_CHANGED}"`,
      );

      // A new audience appears while the connection is down.
      (repository.find as jest.Mock).mockResolvedValue([
        { audience: 'while-disconnected-aud' },
      ]);

      firstClient.emit('error', new Error('connection reset'));
      // Let the async re-listen/refresh chain settle.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(createQueryRunner).toHaveBeenCalledTimes(2);
      expect(secondClient.query).toHaveBeenCalledWith(
        `LISTEN "${CLIENT_APP_AUDIENCES_CHANGED}"`,
      );
      expect(registry.isAccepted('while-disconnected-aud')).toBe(true);
    });

    it('calls refresh() again on a NOTIFY for the audiences-changed channel', async () => {
      const client = new FakeListenClient();
      const repository = makeRepository([]);
      const registry = new AcceptedAudiencesRegistry(
        repository,
        makeConfigService(),
        makeDataSource([client]).dataSource,
      );

      await registry.onModuleInit();
      (repository.find as jest.Mock).mockResolvedValue([
        { audience: 'notified-aud' },
      ]);

      client.emit('notification', {
        channel: CLIENT_APP_AUDIENCES_CHANGED,
        payload: '',
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(registry.isAccepted('notified-aud')).toBe(true);
    });
  });
});
