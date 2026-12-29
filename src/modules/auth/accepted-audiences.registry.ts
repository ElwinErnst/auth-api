import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, QueryRunner, Repository } from 'typeorm';
import { ClientApp } from '../integrations/entities/client-app.entity';
import type { JwtConfig } from './types/jwt-config.type';

/**
 * Postgres NOTIFY channel used to push live audience changes to every
 * instance's in-memory registry. Emitted by whoever creates/updates/
 * deactivates a `client_apps.audience` (wired in a later task).
 */
export const CLIENT_APP_AUDIENCES_CHANGED = 'client_app_audiences_changed';

/** Minimal surface of the raw `pg` client we drive directly for LISTEN/NOTIFY. */
type ListenableConnection = {
  query: (queryText: string) => Promise<unknown>;
  on: (
    event: 'notification' | 'error' | 'end',
    listener: (...args: never[]) => void,
  ) => unknown;
};

/**
 * Tracks every first-party audience auth-api accepts when verifying its own
 * access tokens: the configured default/static set plus every active
 * `client_apps.audience`. Held in memory and refreshed on boot and whenever a
 * `CLIENT_APP_AUDIENCES_CHANGED` NOTIFY arrives, so the verify path never
 * queries the database per-request.
 *
 * With no app audiences set (all NULL), the accepted set equals
 * `jwt.acceptedAudiences`, so verification behavior is unchanged.
 */
@Injectable()
export class AcceptedAudiencesRegistry
  implements OnModuleInit, OnModuleDestroy
{
  /** Fixed delay before re-establishing a dropped LISTEN subscription, so a
   *  prolonged outage doesn't turn into a tight reconnect loop hammering
   *  Postgres. */
  private static readonly RELISTEN_DELAY_MS = 2_000;

  private readonly logger = new Logger(AcceptedAudiencesRegistry.name);
  private readonly jwtConfig: JwtConfig;
  private audiences: Set<string>;
  /** The currently checked-out LISTEN query runner, if any is open. */
  private activeQueryRunner: QueryRunner | undefined;
  /** The pending relisten backoff timer, if one is armed. */
  private relistenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set once `onModuleDestroy` has run, so no reconnect/backoff re-arms
   *  after teardown (would otherwise race module shutdown). */
  private destroyed = false;

  constructor(
    @InjectRepository(ClientApp)
    private readonly clientAppsRepository: Repository<ClientApp>,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {
    this.jwtConfig = this.configService.get<JwtConfig>('jwt')!;
    this.audiences = new Set(this.jwtConfig.acceptedAudiences);
  }

  async onModuleInit(): Promise<void> {
    await this.refresh();
    await this.listen();
  }

  /**
   * Releases the active LISTEN connection and cancels any pending relisten
   * backoff timer so the Nest app can shut down cleanly (no leaked
   * checked-out connection, no retry firing after teardown).
   */
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;

    if (this.relistenTimer) {
      clearTimeout(this.relistenTimer);
      this.relistenTimer = undefined;
    }

    if (this.activeQueryRunner) {
      const queryRunner = this.activeQueryRunner;
      this.activeQueryRunner = undefined;
      await this.releaseQueryRunner(queryRunner);
    }
  }

  /** True if any element of `aud` (single value or array) is an accepted audience. */
  isAccepted(aud: string | string[] | undefined): boolean {
    if (aud == null) {
      return false;
    }
    const values = Array.isArray(aud) ? aud : [aud];
    return values.some((value) => this.audiences.has(value));
  }

  /** Reloads the in-memory set from config + the current active app audiences. */
  async refresh(): Promise<void> {
    const rows = await this.clientAppsRepository.find({
      where: { isActive: true, audience: Not(IsNull()) },
      select: ['audience'],
    });
    const appAudiences = rows
      .map((row) => row.audience)
      .filter((audience): audience is string => audience != null);

    this.audiences = new Set([
      ...this.jwtConfig.acceptedAudiences,
      ...appAudiences,
    ]);
  }

  /**
   * Opens a dedicated connection and LISTENs for audience-change
   * notifications. If the connection errors or closes, the held connection
   * is released back to the pool and the subscription is re-established
   * (with the set refreshed) so it never silently freezes — and never leaks
   * a checked-out connection on every reconnect.
   */
  private async listen(): Promise<void> {
    if (this.destroyed) {
      return;
    }

    const queryRunner = this.dataSource.createQueryRunner();

    let client: ListenableConnection;
    try {
      // `connect()` resolves with the underlying raw `pg` connection itself
      // (checked out from the pool and held open for this query runner).
      client = (await queryRunner.connect()) as ListenableConnection;
    } catch (error) {
      this.logger.error(
        'Failed to open LISTEN connection for accepted audiences; retrying',
        error instanceof Error ? error.stack : undefined,
      );
      await this.releaseQueryRunner(queryRunner);
      this.scheduleRelisten();
      return;
    }

    if (this.destroyed) {
      // Destroyed while connecting: don't keep this connection checked out.
      await this.releaseQueryRunner(queryRunner);
      return;
    }

    this.activeQueryRunner = queryRunner;

    const onNotification = (msg?: { channel?: string }) => {
      // Defensive: this connection is only ever LISTENing on one channel
      // today, but guard by channel anyway so a future LISTEN added to the
      // same connection can't silently trigger an unrelated refresh here.
      if (msg?.channel !== CLIENT_APP_AUDIENCES_CHANGED) {
        return;
      }
      this.refresh().catch((error) =>
        this.logger.error(
          'Failed to refresh accepted audiences after notification',
          error instanceof Error ? error.stack : undefined,
        ),
      );
    };

    let relistening = false;
    const onDisconnect = (error?: unknown) => {
      if (relistening) {
        return;
      }
      relistening = true;
      if (this.activeQueryRunner === queryRunner) {
        this.activeQueryRunner = undefined;
      }
      if (error) {
        this.logger.error(
          'LISTEN connection for accepted audiences dropped; re-establishing',
          error instanceof Error ? error.stack : undefined,
        );
      } else {
        this.logger.warn(
          'LISTEN connection for accepted audiences closed; re-establishing',
        );
      }
      // Release the dropped connection back to the pool before opening a
      // new one, so repeated reconnects never leak checked-out connections.
      this.releaseQueryRunner(queryRunner)
        .catch((releaseError) =>
          this.logger.error(
            'Failed to release dropped LISTEN connection',
            releaseError instanceof Error ? releaseError.stack : undefined,
          ),
        )
        .finally(() => {
          if (!this.destroyed) {
            this.scheduleRelisten();
          }
        });
    };

    client.on('notification', onNotification);
    client.on('error', onDisconnect);
    client.on('end', () => onDisconnect());

    try {
      await client.query(`LISTEN "${CLIENT_APP_AUDIENCES_CHANGED}"`);
    } catch (error) {
      onDisconnect(error);
    }
  }

  /** Releases a `QueryRunner`'s checked-out connection back to the pool. */
  private async releaseQueryRunner(queryRunner: QueryRunner): Promise<void> {
    try {
      await queryRunner.release();
    } catch (error) {
      this.logger.error(
        'Failed to release accepted-audiences LISTEN query runner',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Re-establishes the LISTEN subscription and re-runs `refresh()` — a
   * dropped connection may have missed a NOTIFY, so the set is reloaded
   * from source instead of trusting whatever it last held. Waits a fixed
   * delay first so a prolonged outage backs off instead of retrying in a
   * tight loop.
   */
  private scheduleRelisten(): void {
    if (this.destroyed) {
      return;
    }
    this.relistenTimer = setTimeout(() => {
      this.relistenTimer = undefined;
      if (this.destroyed) {
        return;
      }
      Promise.all([this.refresh(), this.listen()]).catch((error) =>
        this.logger.error(
          'Failed to re-establish accepted-audiences LISTEN subscription',
          error instanceof Error ? error.stack : undefined,
        ),
      );
    }, AcceptedAudiencesRegistry.RELISTEN_DELAY_MS);
  }
}
