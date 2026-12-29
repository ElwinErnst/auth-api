import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { DataSource, LessThanOrEqual, Not, Repository } from 'typeorm';
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { promisify } from 'util';

const GRACE_WINDOW_HOURS = 24;
const MIN_ROTATION_INTERVAL_DAYS = 1;
const MAX_ROTATION_INTERVAL_DAYS = 365;
import { BillingMeteringService } from '../../common/modules/billing-metering/billing-metering.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { TenantsService } from '../tenants/tenants.service';
import { TokenService } from '../auth/token.service';
import { CLIENT_APP_AUDIENCES_CHANGED } from '../auth/accepted-audiences.registry';
import type { JwtConfig } from '../auth/types/jwt-config.type';
import { ClientApp } from './entities/client-app.entity';
import { ServiceAccount } from './entities/service-account.entity';
import { Environment, EnvironmentName } from './entities/environment.entity';
import { CreateClientAppDto } from './dto/create-client-app.dto';
import { UpdateClientAppDto } from './dto/update-client-app.dto';
import { CreateServiceAccountDto } from './dto/create-service-account.dto';
import { UpdateServiceAccountDto } from './dto/update-service-account.dto';
import { CreateEnvironmentDto } from './dto/create-environment.dto';
import { IssueServiceAccountTokenDto } from './dto/issue-service-account-token.dto';

const DEFAULT_ENVIRONMENT_NAME: EnvironmentName = 'production';

@Injectable()
export class IntegrationsService {
  private readonly scrypt = promisify(scryptCallback);
  private readonly logger = new Logger(IntegrationsService.name);
  private readonly jwtConfig: JwtConfig;

  constructor(
    @InjectRepository(ClientApp)
    private readonly clientAppsRepository: Repository<ClientApp>,
    @InjectRepository(ServiceAccount)
    private readonly serviceAccountsRepository: Repository<ServiceAccount>,
    @InjectRepository(Environment)
    private readonly environmentsRepository: Repository<Environment>,
    private readonly billingMetering: BillingMeteringService,
    private readonly tenantsService: TenantsService,
    private readonly entitlementsService: EntitlementsService,
    private readonly tokenService: TokenService,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {
    this.jwtConfig = this.configService.get<JwtConfig>('jwt')!;
  }

  async listClientApps(tenantId: string) {
    await this.assertAuthApiEnabled(tenantId);

    const apps = await this.clientAppsRepository.find({
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });

    return Promise.all(
      apps.map(async (app) => ({
        ...this.toClientApp(app),
        serviceAccounts: await this.listServiceAccounts(tenantId, app.id),
      })),
    );
  }

  async createClientApp(
    tenantId: string,
    dto: CreateClientAppDto,
    createdByUserId?: string | null,
  ) {
    const tenant = await this.assertAuthApiEnabled(tenantId);

    const currentCount = await this.clientAppsRepository.count({
      where: { tenantId },
    });
    const maxClientApps = tenant.maxClientApps ?? 0;

    if (maxClientApps > 0 && currentCount >= maxClientApps) {
      throw new ForbiddenException('Client app limit reached for this tenant');
    }

    const existing = await this.clientAppsRepository.findOne({
      where: { tenantId, slug: dto.slug },
    });

    if (existing) {
      throw new ConflictException(
        'Client app slug already exists in this tenant',
      );
    }

    const audience =
      dto.audience !== undefined
        ? await this.assertAudienceAssignable(dto.audience)
        : null;

    const app = this.clientAppsRepository.create({
      tenantId,
      name: dto.name,
      slug: dto.slug,
      description: dto.description?.trim() || null,
      audience,
      createdByUserId: createdByUserId ?? null,
      isActive: true,
    });

    const saved = await this.saveClientApp(app);

    // Every application starts with a `production` environment so keys, provider
    // connections and webhooks always have a tier to hang off. Extra tiers
    // (development / staging) are created explicitly.
    await this.ensureEnvironment(saved, DEFAULT_ENVIRONMENT_NAME);

    if (audience) {
      await this.notifyAudienceChanged();
    }

    return this.toClientApp(saved);
  }

  async updateClientApp(
    tenantId: string,
    clientAppId: string,
    dto: UpdateClientAppDto,
  ) {
    await this.assertAuthApiEnabled(tenantId);
    const app = await this.findClientApp(tenantId, clientAppId);

    if (dto.slug && dto.slug !== app.slug) {
      const existing = await this.clientAppsRepository.findOne({
        where: { tenantId, slug: dto.slug },
      });

      if (existing) {
        throw new ConflictException(
          'Client app slug already exists in this tenant',
        );
      }
    }

    let nextAudience = app.audience;
    if (dto.audience !== undefined) {
      nextAudience =
        dto.audience === null
          ? null
          : await this.assertAudienceAssignable(dto.audience, app.id);
    }
    const audienceChanged = nextAudience !== app.audience;

    Object.assign(app, {
      ...(dto.name == null ? {} : { name: dto.name }),
      ...(dto.slug == null ? {} : { slug: dto.slug }),
      ...(dto.description === undefined
        ? {}
        : { description: dto.description?.trim() || null }),
      ...(dto.isActive == null ? {} : { isActive: dto.isActive }),
      ...(dto.audience === undefined ? {} : { audience: nextAudience }),
    });

    const saved = await this.saveClientApp(app);

    if (audienceChanged) {
      await this.notifyAudienceChanged();
    }

    return this.toClientApp(saved);
  }

  async listEnvironments(tenantId: string, clientAppId: string) {
    await this.assertAuthApiEnabled(tenantId);
    await this.findClientApp(tenantId, clientAppId);

    const environments = await this.environmentsRepository.find({
      where: { tenantId, clientAppId },
      order: { createdAt: 'ASC' },
    });

    return environments.map((environment) => this.toEnvironment(environment));
  }

  async createEnvironment(
    tenantId: string,
    clientAppId: string,
    dto: CreateEnvironmentDto,
  ) {
    await this.assertAuthApiEnabled(tenantId);
    const app = await this.findClientApp(tenantId, clientAppId);

    const existing = await this.environmentsRepository.findOne({
      where: { clientAppId, name: dto.name },
    });

    if (existing) {
      throw new ConflictException(
        `Environment "${dto.name}" already exists for this application`,
      );
    }

    return this.toEnvironment(await this.ensureEnvironment(app, dto.name));
  }

  async listServiceAccounts(tenantId: string, clientAppId: string) {
    await this.assertAuthApiEnabled(tenantId);
    await this.findClientApp(tenantId, clientAppId);

    const accounts = await this.serviceAccountsRepository.find({
      where: { tenantId, clientAppId },
      order: { createdAt: 'ASC' },
    });

    return accounts.map((account) => this.toServiceAccount(account));
  }

  async createServiceAccount(
    tenantId: string,
    clientAppId: string,
    dto: CreateServiceAccountDto,
    createdByUserId?: string | null,
  ) {
    const tenant = await this.assertAuthApiEnabled(tenantId);
    const app = await this.findClientApp(tenantId, clientAppId);

    const currentCount = await this.serviceAccountsRepository.count({
      where: { tenantId, clientAppId },
    });
    const maxServiceAccounts = tenant.maxServiceAccounts ?? 0;

    if (maxServiceAccounts > 0 && currentCount >= maxServiceAccounts) {
      throw new ForbiddenException(
        'Service account limit reached for this tenant',
      );
    }

    // A key always binds to an environment. Caller may target one explicitly
    // (must belong to this app); otherwise it defaults to `production`.
    const environment = dto.environmentId
      ? await this.findEnvironmentForApp(app, dto.environmentId)
      : await this.ensureEnvironment(app, DEFAULT_ENVIRONMENT_NAME);

    const plainSecret = this.generateSecret();
    const secretHash = await this.hashSecret(plainSecret);
    const preview = `••••${plainSecret.slice(-6)}`;

    const account = this.serviceAccountsRepository.create({
      tenantId,
      clientAppId,
      environmentId: environment.id,
      name: dto.name,
      description: dto.description?.trim() || null,
      // New keys are least-privilege: only the scopes explicitly requested.
      scopes: dto.scopes ?? [],
      secretHash,
      secretPreview: preview,
      createdByUserId: createdByUserId ?? null,
      isActive: true,
      lastUsedAt: null,
    });

    const saved = await this.serviceAccountsRepository.save(account);

    return {
      serviceAccount: this.toServiceAccount(saved),
      clientSecret: plainSecret,
    };
  }

  async updateServiceAccount(
    tenantId: string,
    serviceAccountId: string,
    dto: UpdateServiceAccountDto,
  ) {
    await this.assertAuthApiEnabled(tenantId);
    const account = await this.findServiceAccount(tenantId, serviceAccountId);

    Object.assign(account, {
      ...(dto.name == null ? {} : { name: dto.name }),
      ...(dto.description === undefined
        ? {}
        : { description: dto.description?.trim() || null }),
      ...(dto.isActive == null ? {} : { isActive: dto.isActive }),
      ...(dto.scopes == null ? {} : { scopes: dto.scopes }),
    });

    return this.toServiceAccount(
      await this.serviceAccountsRepository.save(account),
    );
  }

  async rotateServiceAccountSecret(tenantId: string, serviceAccountId: string) {
    await this.assertAuthApiEnabled(tenantId);
    const account = await this.findServiceAccount(tenantId, serviceAccountId);
    return this.rotateInternal(account, 'manual');
  }

  async setRotationPolicy(
    tenantId: string,
    serviceAccountId: string,
    intervalDays: number | null,
  ) {
    await this.assertAuthApiEnabled(tenantId);
    const account = await this.findServiceAccount(tenantId, serviceAccountId);

    if (intervalDays !== null) {
      if (
        !Number.isInteger(intervalDays) ||
        intervalDays < MIN_ROTATION_INTERVAL_DAYS ||
        intervalDays > MAX_ROTATION_INTERVAL_DAYS
      ) {
        throw new BadRequestException(
          `rotationIntervalDays must be between ${MIN_ROTATION_INTERVAL_DAYS} and ${MAX_ROTATION_INTERVAL_DAYS}`,
        );
      }
      account.rotationIntervalDays = intervalDays;
      account.nextRotationAt = new Date(
        Date.now() + intervalDays * 86400 * 1000,
      );
    } else {
      account.rotationIntervalDays = null;
      account.nextRotationAt = null;
    }

    return this.toServiceAccount(
      await this.serviceAccountsRepository.save(account),
    );
  }

  async autoRotateDue(): Promise<{ rotated: number }> {
    const now = new Date();
    const due = await this.serviceAccountsRepository.find({
      where: {
        rotationIntervalDays: Not(null as unknown as number),
        nextRotationAt: LessThanOrEqual(now),
        isActive: true,
      },
      take: 100,
    });

    let rotated = 0;
    for (const account of due) {
      try {
        await this.rotateInternal(account, 'scheduled');
        rotated += 1;
      } catch (err) {
        this.logger.error(
          `auto-rotate failed for service_account=${account.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (rotated > 0) {
      this.logger.log(`auto-rotated ${rotated} service account secret(s)`);
    }

    return { rotated };
  }

  private async rotateInternal(
    account: ServiceAccount,
    trigger: 'manual' | 'scheduled',
  ) {
    const previousHash = account.secretHash;

    const plainSecret = this.generateSecret();
    account.secretHash = await this.hashSecret(plainSecret);
    account.secretPreview = `••••${plainSecret.slice(-6)}`;
    account.lastUsedAt = null;

    // Keep the previous secret valid for GRACE_WINDOW_HOURS so callers
    // that still hold it have time to migrate without an outage.
    account.previousSecretHash = previousHash;
    account.previousSecretExpiresAt = new Date(
      Date.now() + GRACE_WINDOW_HOURS * 3600 * 1000,
    );

    // Reschedule next rotation if an auto policy is in place.
    if (account.rotationIntervalDays !== null) {
      account.nextRotationAt = new Date(
        Date.now() + account.rotationIntervalDays * 86400 * 1000,
      );
    }

    const saved = await this.serviceAccountsRepository.save(account);

    this.logger.log(
      `rotated service_account=${account.id} trigger=${trigger} grace_hours=${GRACE_WINDOW_HOURS}`,
    );

    return {
      serviceAccount: this.toServiceAccount(saved),
      clientSecret: plainSecret,
    };
  }

  async issueServiceAccountToken(dto: IssueServiceAccountTokenDto) {
    const tenant = dto.tenantId
      ? await this.tenantsService.findById(dto.tenantId)
      : dto.tenantSlug
        ? await this.tenantsService.findBySlug(dto.tenantSlug)
        : null;

    if (!tenant) {
      throw new UnauthorizedException('Invalid service account credentials');
    }

    if (!tenant.isActive) {
      throw new UnauthorizedException('Invalid service account credentials');
    }

    const entitlements = this.entitlementsService.resolveForTenant(tenant);
    if (!entitlements.features.apiAuth) {
      throw new ForbiddenException(
        'Auth API Pack is not enabled for this tenant',
      );
    }

    const clientApp = await this.findClientAppForTokenIssuance(
      tenant.id,
      dto.clientAppId,
    );
    if (!clientApp.isActive) {
      throw new UnauthorizedException('Invalid service account credentials');
    }

    const account = await this.findServiceAccountForTokenIssuance(
      tenant.id,
      dto.serviceAccountId,
    );
    this.assertTokenIssuanceAllowed(account);

    if (account.clientAppId !== clientApp.id) {
      await this.registerTokenFailure(account);
      throw new UnauthorizedException('Invalid service account credentials');
    }

    if (!account.isActive) {
      await this.registerTokenFailure(account);
      throw new UnauthorizedException('Invalid service account credentials');
    }

    const secretOk = await this.verifySecret(
      dto.clientSecret,
      account.secretHash,
    );
    let usedPreviousSecret = false;

    if (!secretOk) {
      // Grace window: accept the previous secret if it hasn't expired yet,
      // so callers rotating their credential store don't hit an outage.
      const previousStillValid =
        account.previousSecretHash &&
        account.previousSecretExpiresAt &&
        account.previousSecretExpiresAt.getTime() > Date.now();

      if (previousStillValid) {
        const prevOk = await this.verifySecret(
          dto.clientSecret,
          account.previousSecretHash!,
        );
        if (prevOk) {
          usedPreviousSecret = true;
          this.logger.warn(
            `service_account=${account.id} authenticated with previous secret; grace_expires_at=${account.previousSecretExpiresAt!.toISOString()}`,
          );
        }
      }

      if (!usedPreviousSecret) {
        await this.registerTokenFailure(account);
        throw new UnauthorizedException('Invalid service account credentials');
      }
    }

    await this.clearTokenFailures(account);
    account.lastUsedAt = new Date();
    await this.serviceAccountsRepository.save(account);

    const sessionId = `sa:${account.id}`;
    const accessToken = await this.tokenService.signAccessToken({
      userId: account.id,
      tenantId: tenant.id,
      roles: ['API_CLIENT'],
      sessionId,
      actorType: 'service_account',
      clientAppId: clientApp.id,
      serviceAccountId: account.id,
      environmentId: account.environmentId ?? undefined,
      scopes: account.scopes ?? [],
    });

    await this.billingMetering.recordUsageEvent({
      tenantId: tenant.id,
      addonCode: 'AUTH_API',
      metric: 'service_account_tokens_issued',
      quantity: 1,
      sourceService: 'auth-api',
      actorType: 'service_account',
      clientAppId: clientApp.id,
      serviceAccountId: account.id,
      metadata: {
        tenantSlug: tenant.slug,
        clientAppSlug: clientApp.slug,
      },
    });

    return {
      accessToken,
      accessTokenExpiresIn: this.tokenService.getAccessTokenExpiresInSeconds(),
      tokenType: 'Bearer' as const,
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
      },
      clientApp: this.toClientApp(clientApp),
      serviceAccount: this.toServiceAccount(account),
    };
  }

  private async assertAuthApiEnabled(tenantId: string) {
    const tenant = await this.tenantsService.findById(tenantId);
    const entitlements = this.entitlementsService.resolveForTenant(tenant);

    if (!entitlements.features.apiAuth) {
      throw new ForbiddenException(
        'Auth API Pack is not enabled for this tenant',
      );
    }

    return tenant;
  }

  private async findClientApp(tenantId: string, clientAppId: string) {
    const app = await this.clientAppsRepository.findOne({
      where: { id: clientAppId, tenantId },
    });

    if (!app) {
      throw new NotFoundException('Client app not found');
    }

    return app;
  }

  /**
   * BOLA-safe assertion that a ClientApp belongs to the given tenant, for
   * other modules (e.g. app-access) to reuse instead of re-querying client_apps
   * and re-implementing the tenant-scoping check. Throws 404 on a mismatch.
   */
  async assertClientAppInTenant(tenantId: string, clientAppId: string) {
    return this.findClientApp(tenantId, clientAppId);
  }

  /**
   * Idempotently get-or-create a named environment for an application. Safe to
   * call repeatedly: the unique (client_app_id, name) index means a race just
   * re-reads the winner instead of duplicating.
   */
  private async ensureEnvironment(
    app: ClientApp,
    name: EnvironmentName,
  ): Promise<Environment> {
    const existing = await this.environmentsRepository.findOne({
      where: { clientAppId: app.id, name },
    });

    if (existing) {
      return existing;
    }

    const environment = this.environmentsRepository.create({
      tenantId: app.tenantId,
      clientAppId: app.id,
      name,
      slug: `${app.slug}-${name}`,
      isActive: true,
    });

    try {
      return await this.environmentsRepository.save(environment);
    } catch {
      // Lost a concurrent create race — the other writer won, so re-read it.
      const winner = await this.environmentsRepository.findOne({
        where: { clientAppId: app.id, name },
      });
      if (!winner) {
        throw new ConflictException('Could not create environment');
      }
      return winner;
    }
  }

  /**
   * Validates a candidate `client_apps.audience` before it is written:
   * trimmed, rejects the reserved default/accepted audiences (an app may
   * never take the audience the auth server already trusts for its own
   * first-party tokens), and enforces GLOBAL uniqueness (across every
   * tenant — the verify-side accepted-audiences set is tenant-blind, so a
   * cross-tenant duplicate would defeat per-app token blinding).
   */
  private async assertAudienceAssignable(
    audience: string,
    exceptAppId?: string,
  ): Promise<string> {
    const trimmed = audience.trim();
    const reserved = new Set([
      this.jwtConfig.audience,
      ...this.jwtConfig.acceptedAudiences,
    ]);

    if (reserved.has(trimmed)) {
      throw new ConflictException(
        'Audience is reserved and cannot be assigned to a client app',
      );
    }

    const existing = await this.clientAppsRepository.findOne({
      where: { audience: trimmed },
    });

    if (existing && existing.id !== exceptAppId) {
      throw new ConflictException(
        'Audience is already in use by another client app',
      );
    }

    return trimmed;
  }

  /**
   * Saves a `ClientApp`, translating a DB-level unique-violation on the
   * `UQ_client_apps_audience` partial index into the same `ConflictException`
   * `assertAudienceAssignable`'s `findOne` fast-path throws. That check is
   * check-then-act: two concurrent create/update calls can both pass it
   * before either `save()` commits, so the partial unique index (migration
   * `AddClientAppAudienceUniqueIndex`) is the actual backstop closing the
   * race — this just translates its violation into the same API error
   * instead of a raw 500.
   */
  private async saveClientApp(app: ClientApp): Promise<ClientApp> {
    try {
      return await this.clientAppsRepository.save(app);
    } catch (error) {
      if (this.isAudienceUniqueViolation(error)) {
        throw new ConflictException(
          'Audience is already in use by another client app',
        );
      }
      throw error;
    }
  }

  /** True if `error` is a Postgres unique-violation (23505) on the audience index. */
  private isAudienceUniqueViolation(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }
    const { code, constraint } = error as {
      code?: unknown;
      constraint?: unknown;
    };
    return code === '23505' && constraint === 'UQ_client_apps_audience';
  }

  /**
   * Signals every instance's in-memory `AcceptedAudiencesRegistry` to reload
   * after a create/update that created, changed, or cleared an app's
   * audience, so the new acceptance state takes effect live (no restart, no
   * per-request DB query on the verify hot path).
   *
   * Best-effort, post-commit semantics: by the time this runs, the
   * create/update above already committed, so this is a pure broadcast, not
   * part of that write. A failure here must not surface as a 500 for an
   * otherwise-successful request — swallowed and logged instead. No
   * retry/outbox: an instance that misses this NOTIFY still self-corrects on
   * its own boot-time `refresh()` and on the next audience change, so the
   * exposure window is bounded (never permanent) even without one.
   */
  private async notifyAudienceChanged(): Promise<void> {
    try {
      await this.dataSource.query("SELECT pg_notify($1, '')", [
        CLIENT_APP_AUDIENCES_CHANGED,
      ]);
    } catch (error) {
      this.logger.error(
        `Failed to notify ${CLIENT_APP_AUDIENCES_CHANGED}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async findEnvironmentForApp(
    app: ClientApp,
    environmentId: string,
  ): Promise<Environment> {
    const environment = await this.environmentsRepository.findOne({
      where: { id: environmentId, clientAppId: app.id, tenantId: app.tenantId },
    });

    if (!environment) {
      throw new NotFoundException('Environment not found for this application');
    }

    return environment;
  }

  private async findServiceAccount(tenantId: string, serviceAccountId: string) {
    const account = await this.serviceAccountsRepository.findOne({
      where: { id: serviceAccountId, tenantId },
    });

    if (!account) {
      throw new NotFoundException('Service account not found');
    }

    return account;
  }

  private async findClientAppForTokenIssuance(
    tenantId: string,
    clientAppId: string,
  ) {
    try {
      return await this.findClientApp(tenantId, clientAppId);
    } catch {
      throw new UnauthorizedException('Invalid service account credentials');
    }
  }

  private async findServiceAccountForTokenIssuance(
    tenantId: string,
    serviceAccountId: string,
  ) {
    try {
      return await this.findServiceAccount(tenantId, serviceAccountId);
    } catch {
      throw new UnauthorizedException('Invalid service account credentials');
    }
  }

  private assertTokenIssuanceAllowed(account: ServiceAccount): void {
    if (
      account.authBlockedUntil &&
      account.authBlockedUntil.getTime() > Date.now()
    ) {
      throw new UnauthorizedException('Too many failed attempts');
    }
  }

  private async registerTokenFailure(account: ServiceAccount): Promise<void> {
    const nextCount = (account.failedAuthAttempts ?? 0) + 1;
    account.failedAuthAttempts = nextCount;
    account.authBlockedUntil =
      nextCount >= 5 ? new Date(Date.now() + 5 * 60 * 1000) : null;
    await this.serviceAccountsRepository.save(account);
  }

  private async clearTokenFailures(account: ServiceAccount): Promise<void> {
    if (!account.failedAuthAttempts && !account.authBlockedUntil) {
      return;
    }

    account.failedAuthAttempts = 0;
    account.authBlockedUntil = null;
    await this.serviceAccountsRepository.save(account);
  }

  private generateSecret() {
    return `syt_${randomBytes(24).toString('hex')}`;
  }

  private async hashSecret(secret: string) {
    const salt = randomBytes(16).toString('hex');
    const derivedKey = (await this.scrypt(secret, salt, 64)) as Buffer;
    return `${salt}:${derivedKey.toString('hex')}`;
  }

  private async verifySecret(secret: string, storedHash: string) {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) {
      return false;
    }

    const actual = (await this.scrypt(secret, salt, 64)) as Buffer;
    const expected = Buffer.from(expectedHex, 'hex');

    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  private toClientApp(app: ClientApp) {
    return {
      id: app.id,
      tenantId: app.tenantId,
      name: app.name,
      slug: app.slug,
      description: app.description,
      audience: app.audience,
      createdByUserId: app.createdByUserId,
      isActive: app.isActive,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    };
  }

  private toEnvironment(environment: Environment) {
    return {
      id: environment.id,
      tenantId: environment.tenantId,
      clientAppId: environment.clientAppId,
      name: environment.name,
      slug: environment.slug,
      isActive: environment.isActive,
      createdAt: environment.createdAt,
      updatedAt: environment.updatedAt,
    };
  }

  private toServiceAccount(account: ServiceAccount) {
    return {
      id: account.id,
      tenantId: account.tenantId,
      clientAppId: account.clientAppId,
      environmentId: account.environmentId,
      scopes: account.scopes ?? [],
      name: account.name,
      description: account.description,
      secretPreview: account.secretPreview,
      createdByUserId: account.createdByUserId,
      isActive: account.isActive,
      lastUsedAt: account.lastUsedAt,
      rotationIntervalDays: account.rotationIntervalDays,
      nextRotationAt: account.nextRotationAt,
      previousSecretActiveUntil:
        account.previousSecretExpiresAt &&
        account.previousSecretExpiresAt.getTime() > Date.now()
          ? account.previousSecretExpiresAt
          : null,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }
}
