import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { APP_ACCESS_DENIED_MESSAGE } from '../app-access/app-access.constants';
import { AppAccessService } from '../app-access/app-access.service';
import { ClientApp } from '../integrations/entities/client-app.entity';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { MembershipsService } from '../memberships/memberships.service';
import { SessionAnomalyService } from '../session-anomaly/session-anomaly.service';
import { AuditService } from '../audit/audit.service';
import { SessionsService } from '../sessions/sessions.service';
import { TenantsService } from '../tenants/tenants.service';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';
import { LogoutDto } from './dto/logout.dto';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';
import { TokenPair } from './types/token-pair.type';
import { AuthMeResponse } from './types/auth-me-response.type';
import type {
  AuthContext,
  AuthenticatedPrincipal,
  IssuedSession,
  IssueSessionParams,
} from './types/auth-session.type';

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly tenantsService: TenantsService,
    private readonly entitlementsService: EntitlementsService,
    private readonly membershipsService: MembershipsService,
    private readonly sessionsService: SessionsService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly anomalyService: SessionAnomalyService,
    private readonly auditService: AuditService,
    @InjectRepository(ClientApp)
    private readonly clientAppsRepository: Repository<ClientApp>,
    private readonly appAccessService: AppAccessService,
  ) {}

  /**
   * Resolves the access-token audience for a first-party login that targets a
   * specific app. Scoped by tenant so an app from another tenant is unreachable
   * (BOLA-safe). Returns undefined when no app is targeted or the app has no
   * dedicated audience (callers fall back to the default audience). Rejects a
   * clientAppId that does not belong to the tenant.
   */
  async resolveAppAudience(
    tenantId: string,
    clientAppId?: string | null,
  ): Promise<string | undefined> {
    if (!clientAppId) {
      return undefined;
    }
    const app = await this.clientAppsRepository.findOne({
      where: { id: clientAppId, tenantId },
    });
    if (!app) {
      throw new UnauthorizedException('Invalid client app for this tenant');
    }
    if (!app.isActive) {
      // Inactive apps keep no dedicated audience: the active-only audience
      // verify registry (Task 1) would reject it, so fall back to the shared
      // default instead of minting a token the app itself can't present.
      return undefined;
    }
    return app.audience ?? undefined;
  }

  async login(dto: LoginDto, context?: AuthContext): Promise<TokenPair> {
    const { user, membership } = await this.authenticate(dto);

    if (dto.clientAppId) {
      // Access control is separate from token shaping: this applies whether
      // or not the app has a dedicated audience.
      const hasAccess = await this.appAccessService.hasAccess(
        user.id,
        dto.clientAppId,
      );
      if (!hasAccess) {
        throw new ForbiddenException(APP_ACCESS_DENIED_MESSAGE);
      }
    }

    const audience = await this.resolveAppAudience(
      membership.tenantId,
      dto.clientAppId,
    );

    const { tokenPair } = await this.issueSession({
      userId: user.id,
      tenantId: membership.tenantId,
      role: membership.role,
      ctx: context,
      loginKind: 'password',
      ...(audience == null ? {} : { audience }),
      ...(dto.clientAppId == null ? {} : { clientAppId: dto.clientAppId }),
    });

    return tokenPair;
  }

  /**
   * Verifies credentials, resolves the tenant (by id or slug) and the active
   * membership, and enforces the inactive-tenant rule. Issues nothing: callers
   * decide how to mint the session (`login`, the OAuth authorization flow).
   */
  async authenticate(dto: LoginDto): Promise<AuthenticatedPrincipal> {
    const user = await this.usersService.findByEmailWithMemberships(dto.email);

    if (!user || !user.isActive) {
      // Equalize timing so an unknown/inactive email is indistinguishable from
      // a wrong password (both pay one bcrypt comparison).
      await this.passwordService.dummyVerify(dto.password);
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordOk = await this.passwordService.verify(
      dto.password,
      user.passwordHash,
    );

    if (!passwordOk) {
      throw new UnauthorizedException('Invalid credentials');
    }

    let tenantId = dto.tenantId ?? null;

    if (!tenantId && dto.tenantSlug) {
      const tenant = await this.tenantsService.findBySlug(dto.tenantSlug);

      if (!tenant) {
        throw new UnauthorizedException('Tenant is required');
      }

      tenantId = tenant.id;
    }

    if (!tenantId) {
      throw new UnauthorizedException('Tenant is required');
    }

    const membership = await this.membershipsService.findActiveMembership(
      user.id,
      tenantId,
    );

    if (!membership) {
      throw new UnauthorizedException('User has no access to this tenant');
    }

    const tenant =
      membership.tenant ??
      (await this.tenantsService.findById(membership.tenantId));

    if (!tenant) {
      throw new UnauthorizedException('User has no access to this tenant');
    }

    if (!tenant.isActive && membership.role !== 'OWNER') {
      throw new UnauthorizedException('Tenant is inactive');
    }

    return { user, membership, tenant };
  }

  /**
   * Creates a session for an already-authenticated principal: anomaly
   * analysis, token pair (optionally for another audience / OAuth client),
   * refresh-token hash and audit event.
   */
  async issueSession(params: IssueSessionParams): Promise<IssuedSession> {
    const ctx = params.ctx;
    const refreshExpiresAt = this.tokenService.buildRefreshExpiryDate();

    const session = await this.sessionsService.createEmpty({
      userId: params.userId,
      tenantId: params.tenantId,
      expiresAt: refreshExpiresAt,
      userAgent: ctx?.userAgent ?? null,
      ip: ctx?.ip ?? null,
    });

    await this.anomalyService.analyze({
      userId: params.userId,
      tenantId: params.tenantId,
      sessionId: session.id,
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      loginKind: params.loginKind,
    });

    const tokenPair = await this.tokenService.generateTokenPair({
      userId: params.userId,
      tenantId: params.tenantId,
      roles: [params.role],
      sessionId: session.id,
      ...(params.audience == null ? {} : { audience: params.audience }),
      ...(params.issuer == null ? {} : { issuer: params.issuer }),
      ...(params.clientId == null ? {} : { clientId: params.clientId }),
      ...(params.scope == null ? {} : { scope: params.scope }),
      ...(params.clientAppId == null
        ? {}
        : { clientAppId: params.clientAppId }),
    });

    await this.sessionsService.updateRefreshToken(
      session.id,
      tokenPair.refreshToken,
    );

    await this.auditService.emit({
      tenantId: params.tenantId,
      system: 'auth',
      category: 'access',
      action: params.auditAction ?? 'AUTH_LOGIN',
      actorType: 'user',
      actorId: params.userId,
      resourceType: 'session',
      resourceId: session.id,
      outcome: 'success',
      detail: {
        role: params.role,
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
        ...(params.auditDetail ?? {}),
      },
    });

    return { tokenPair, sessionId: session.id };
  }

  async refresh(dto: RefreshDto, context?: AuthContext): Promise<TokenPair> {
    const payload = await this.tokenService.verifyRefreshToken(
      dto.refreshToken,
    );

    const currentSession = await this.sessionsService.findActiveById(
      payload.sid,
    );

    if (!currentSession) {
      // Reuse detection: a syntactically valid refresh token whose session is
      // no longer active means the token was already rotated or revoked and is
      // now being replayed — the hallmark of a stolen token. Revoke the whole
      // family so any still-live token in it (e.g. the one the legitimate
      // rotation produced) dies too.
      const knownSession = await this.sessionsService.findById(payload.sid);

      if (knownSession) {
        await this.sessionsService.revokeFamily(
          knownSession.familyId,
          'refresh_token_reuse_detected',
        );
      }

      throw new UnauthorizedException('Session is not active');
    }

    if (this.sessionsService.isExpired(currentSession)) {
      await this.sessionsService.revokeById(currentSession.id, 'expired');
      throw new UnauthorizedException('Refresh token expired');
    }

    try {
      await this.sessionsService.assertRefreshTokenMatch(
        currentSession,
        dto.refreshToken,
      );
    } catch {
      await this.sessionsService.revokeFamily(
        currentSession.familyId,
        'refresh_token_reuse_detected',
      );
      throw new UnauthorizedException('Invalid refresh token');
    }

    const membership = await this.membershipsService.findActiveMembership(
      currentSession.userId,
      currentSession.tenantId,
    );

    if (!membership) {
      await this.sessionsService.revokeFamily(
        currentSession.familyId,
        'membership_revoked',
      );
      throw new UnauthorizedException('Membership is no longer active');
    }

    const tenant = await this.tenantsService.findById(currentSession.tenantId);

    if (!tenant) {
      await this.sessionsService.revokeFamily(
        currentSession.familyId,
        'tenant_missing',
      );
      throw new UnauthorizedException('Tenant is no longer available');
    }

    if (!tenant.isActive && membership.role !== 'OWNER') {
      await this.sessionsService.revokeFamily(
        currentSession.familyId,
        'tenant_inactive',
      );
      throw new UnauthorizedException('Tenant is inactive');
    }

    // First-party per-app sessions: re-check access and re-resolve the
    // audience on every rotation instead of blindly re-stamping whatever was
    // stored on the previous refresh token. This closes the window where a
    // revoked app grant (or a changed/cleared app audience) would otherwise
    // keep minting valid app-audience tokens for up to the refresh-token
    // lifetime (7d).
    //
    // Transition: refresh tokens minted BEFORE `clientAppId` was added to the
    // payload carry `appAudience` with no `clientAppId`. Those are treated as
    // legacy here — re-stamp the stored audience, no `hasAccess` re-check —
    // and age out naturally within the refresh lifetime as users re-login and
    // receive `clientAppId`-bearing tokens instead.
    let appAudience: string | undefined;
    if (payload.oauth == null && payload.clientAppId != null) {
      const hasAccess = await this.appAccessService.hasAccess(
        currentSession.userId,
        payload.clientAppId,
      );
      if (!hasAccess) {
        await this.sessionsService.revokeFamily(
          currentSession.familyId,
          'app_access_revoked',
        );
        throw new UnauthorizedException('App access has been revoked');
      }
      appAudience = await this.resolveAppAudience(
        currentSession.tenantId,
        payload.clientAppId,
      );
    } else if (payload.oauth == null && payload.appAudience != null) {
      appAudience = payload.appAudience;
    }

    const refreshExpiresAt = this.tokenService.buildRefreshExpiryDate();

    const nextSession = await this.sessionsService.createEmpty({
      userId: currentSession.userId,
      tenantId: currentSession.tenantId,
      familyId: currentSession.familyId,
      expiresAt: refreshExpiresAt,
      userAgent: context?.userAgent ?? currentSession.userAgent,
      ip: context?.ip ?? currentSession.ip,
    });

    const tokenPair = await this.tokenService.generateTokenPair({
      userId: nextSession.userId,
      tenantId: nextSession.tenantId,
      roles: [membership.role],
      sessionId: nextSession.id,
      // OAuth-issued families keep their client, audience and issuer across
      // rotations, so a refresh can never widen them back to the default.
      ...(payload.oauth == null
        ? {}
        : {
            audience: payload.oauth.audience,
            issuer: payload.oauth.issuer,
            clientId: payload.oauth.clientId,
            scope: payload.oauth.scope,
          }),
      // First-party per-app sessions: re-resolved audience (fresh, see
      // above) or the legacy stored value — never the raw stored value for a
      // clientAppId-bearing token.
      ...(payload.oauth == null && appAudience != null
        ? { audience: appAudience }
        : {}),
      // Keep re-checking access on every subsequent rotation, not just the
      // first one.
      ...(payload.oauth == null && payload.clientAppId != null
        ? { clientAppId: payload.clientAppId }
        : {}),
    });

    await this.sessionsService.updateRefreshToken(
      nextSession.id,
      tokenPair.refreshToken,
    );

    await this.sessionsService.revokeWithReplacement(
      currentSession.id,
      nextSession.id,
      'rotated',
    );

    return tokenPair;
  }

  async logout(dto: LogoutDto): Promise<void> {
    if (dto.sessionId) {
      await this.sessionsService.revokeById(dto.sessionId, 'logout');
      return;
    }

    if (dto.refreshToken) {
      const payload = await this.tokenService.verifyRefreshToken(
        dto.refreshToken,
      );
      await this.sessionsService.revokeById(payload.sid, 'logout');
      return;
    }

    throw new UnauthorizedException('Refresh token or sessionId is required');
  }

  async logoutAll(userId: string): Promise<void> {
    await this.sessionsService.revokeAllForUser(userId, 'logout_all');
  }

  async me(
    userId: string,
    tenantId: string,
    sessionId?: string | null,
  ): Promise<AuthMeResponse> {
    const user = await this.usersService.findById(userId);
    const tenant = await this.tenantsService.findById(tenantId);
    const membership = await this.membershipsService.findActiveMembership(
      userId,
      tenantId,
    );

    if (!user || !tenant || !membership) {
      throw new UnauthorizedException('Profile not found');
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
      },
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        planCode: tenant.planCode ?? null,
        billingBypass: tenant.billingBypass,
        entitlements: this.entitlementsService.resolveForTenant(tenant),
      },
      roles: [membership.role],
      sessionId: sessionId ?? null,
    };
  }
}
