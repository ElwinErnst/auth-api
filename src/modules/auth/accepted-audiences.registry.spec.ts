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

  // `createQueryRunner` and each created query runner's `release` mock are
  // returned alongside the `DataSource` mock (rather than read back off it)
  // so assertions don't trip @typescript-eslint/unbound-method on a
  // `DataSource`-typed property.
  function makeDataSource(clients: FakeListenClient[]): {
    dataSource: DataSource;
    createQueryRunner: jest.Mock;
    releases: jest.Mock[];
  } {
    let index = 0;
    const releases: jest.Mock[] = [];
    const createQueryRunner = jest.fn().mockImplementation(() => {
      const client = clients[Math.min(index, clients.length - 1)];
      index += 1;
      const release = jest.fn().mockResolvedValue(undefined);
      releases.push(release);
      return {
        connect: jest.fn().mockResolvedValue(client),
        release,
      };
    });
    return {
      dataSource: { createQueryRunner } as unknown as DataSource,
      createQueryRunner,
      releases,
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
    afterEach(() => {
      jest.useRealTimers();
    });

    it('releases the dropped connection, backs off, and re-establishes the subscription and refresh() when the listen client errors', async () => {
      jest.useFakeTimers();

      const firstClient = new FakeListenClient();
      const secondClient = new FakeListenClient();
      const repository = makeRepository([{ audience: 'crm-interesados' }]);
      const { dataSource, createQueryRunner, releases } = makeDataSource([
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
      // Let the release() microtask settle before the backoff timer fires.
      await jest.advanceTimersByTimeAsync(0);

      // The dropped connection must be released back to the pool before a
      // new one is opened — otherwise every reconnect leaks a connection.
      expect(releases[0]).toHaveBeenCalledTimes(1);
      // No relisten yet: it's waiting out the backoff delay.
      expect(createQueryRunner).toHaveBeenCalledTimes(1);

      // Advance past the fixed reconnect backoff.
      await jest.advanceTimersByTimeAsync(5_000);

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

    it('ignores a NOTIFY on an unrelated channel on the same connection', async () => {
      const client = new FakeListenClient();
      const repository = makeRepository([]);
      const registry = new AcceptedAudiencesRegistry(
        repository,
        makeConfigService(),
        makeDataSource([client]).dataSource,
      );

      await registry.onModuleInit();
      (repository.find as jest.Mock).mockResolvedValue([
        { audience: 'unrelated-channel-aud' },
      ]);

      client.emit('notification', {
        channel: 'some_other_channel',
        payload: '',
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(registry.isAccepted('unrelated-channel-aud')).toBe(false);
    });
  });

  describe('onModuleDestroy', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('releases the held LISTEN query runner', async () => {
      const client = new FakeListenClient();
      const repository = makeRepository([]);
      const { dataSource, releases } = makeDataSource([client]);
      const registry = new AcceptedAudiencesRegistry(
        repository,
        makeConfigService(),
        dataSource,
      );

      await registry.onModuleInit();
      expect(releases[0]).not.toHaveBeenCalled();

      await registry.onModuleDestroy();

      expect(releases[0]).toHaveBeenCalledTimes(1);
    });

    it('clears a pending relisten timer and does not re-arm a new connection/timer afterward', async () => {
      jest.useFakeTimers();

      const firstClient = new FakeListenClient();
      const secondClient = new FakeListenClient();
      const repository = makeRepository([]);
      const { dataSource, createQueryRunner, releases } = makeDataSource([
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

      // Drop the connection: schedules a relisten backoff timer but doesn't
      // fire it yet.
      firstClient.emit('error', new Error('connection reset'));
      await jest.advanceTimersByTimeAsync(0);
      expect(releases[0]).toHaveBeenCalledTimes(1);
      expect(createQueryRunner).toHaveBeenCalledTimes(1);

      await registry.onModuleDestroy();

      // Advancing past the backoff delay must NOT re-arm a new connection:
      // the pending timer was cleared and `destroyed` blocks any re-listen.
      await jest.advanceTimersByTimeAsync(5_000);
      expect(createQueryRunner).toHaveBeenCalledTimes(1);
      expect(secondClient.query).not.toHaveBeenCalled();
    });
  });
});
