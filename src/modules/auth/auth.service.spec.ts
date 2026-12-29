import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

type Mocked<T> = { [K in keyof T]: jest.Mock };

describe('AuthService', () => {
  const user = {
    id: 'user-1',
    email: 'a@b.com',
    isActive: true,
    passwordHash: 'hash',
  };
  const tenant = { id: 'tenant-1', slug: 'acme', isActive: true };
  const membership = { tenantId: 'tenant-1', role: 'OWNER', tenant };
  const tokenPair = {
    accessToken: 'access',
    refreshToken: 'refresh-token',
    accessTokenExpiresIn: 900,
    refreshTokenExpiresIn: 604800,
  };

  let usersService: Mocked<{ findByEmailWithMemberships: unknown }>;
  let tenantsService: Mocked<{ findBySlug: unknown; findById: unknown }>;
  let membershipsService: Mocked<{ findActiveMembership: unknown }>;
  let sessionsService: Mocked<{
    createEmpty: unknown;
    updateRefreshToken: unknown;
    findActiveById: unknown;
    findById: unknown;
    isExpired: unknown;
    assertRefreshTokenMatch: unknown;
    revokeWithReplacement: unknown;
    revokeFamily: unknown;
  }>;
  let passwordService: Mocked<{ verify: unknown; dummyVerify: unknown }>;
  let tokenService: Mocked<{
    buildRefreshExpiryDate: unknown;
    generateTokenPair: unknown;
    verifyRefreshToken: unknown;
  }>;
  let anomalyService: Mocked<{ analyze: unknown }>;
  let auditService: Mocked<{ emit: unknown }>;
  let clientAppsRepository: Mocked<{ findOne: unknown }>;
  let appAccessService: Mocked<{ hasAccess: unknown }>;
  let service: AuthService;

  beforeEach(() => {
    usersService = {
      findByEmailWithMemberships: jest.fn().mockResolvedValue(user),
    };
    tenantsService = {
      findBySlug: jest.fn().mockResolvedValue(tenant),
      findById: jest.fn().mockResolvedValue(tenant),
    };
    membershipsService = {
      findActiveMembership: jest.fn().mockResolvedValue(membership),
    };
    sessionsService = {
      createEmpty: jest.fn().mockResolvedValue({ id: 'session-1' }),
      updateRefreshToken: jest.fn().mockResolvedValue(undefined),
      findActiveById: jest.fn(),
      findById: jest.fn(),
      isExpired: jest.fn().mockReturnValue(false),
      assertRefreshTokenMatch: jest.fn().mockResolvedValue(undefined),
      revokeWithReplacement: jest.fn().mockResolvedValue(undefined),
      revokeFamily: jest.fn().mockResolvedValue(undefined),
    };
    passwordService = {
      verify: jest.fn().mockResolvedValue(true),
      dummyVerify: jest.fn().mockResolvedValue(undefined),
    };
    tokenService = {
      buildRefreshExpiryDate: jest.fn().mockReturnValue(new Date()),
      generateTokenPair: jest.fn().mockResolvedValue(tokenPair),
      verifyRefreshToken: jest.fn(),
    };
    anomalyService = { analyze: jest.fn().mockResolvedValue({}) };
    auditService = { emit: jest.fn().mockResolvedValue(undefined) };
    clientAppsRepository = { findOne: jest.fn().mockResolvedValue(null) };
    appAccessService = { hasAccess: jest.fn().mockResolvedValue(true) };

    service = new AuthService(
      usersService as never,
      tenantsService as never,
      {} as never,
      membershipsService as never,
      sessionsService as never,
      passwordService as never,
      tokenService as never,
      anomalyService as never,
      auditService as never,
      clientAppsRepository as never,
      appAccessService as never,
    );
  });

  describe('login', () => {
    it('authenticates and issues a first-party session with the default audience', async () => {
      const result = await service.login(
        { email: 'a@b.com', password: 'secret1', tenantSlug: 'acme' },
        { ip: '1.2.3.4', userAgent: 'ua' },
      );

      expect(result).toBe(tokenPair);
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith({
        userId: 'user-1',
        tenantId: 'tenant-1',
        roles: ['OWNER'],
        sessionId: 'session-1',
      });
      expect(anomalyService.analyze).toHaveBeenCalledWith(
        expect.objectContaining({ loginKind: 'password', ip: '1.2.3.4' }),
      );
      expect(auditService.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'AUTH_LOGIN',
          resourceId: 'session-1',
        }),
      );
      // No clientAppId was requested: app-access is not even consulted
      // (regression guard — backward compatible with pre-app-access logins).
      expect(appAccessService.hasAccess).not.toHaveBeenCalled();
    });

    it('pays a dummy bcrypt verification for unknown emails', async () => {
      usersService.findByEmailWithMemberships.mockResolvedValue(null);

      await expect(
        service.login({
          email: 'x@b.com',
          password: 'secret1',
          tenantSlug: 'acme',
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(passwordService.dummyVerify).toHaveBeenCalled();
      expect(sessionsService.createEmpty).not.toHaveBeenCalled();
    });

    it('mints the app audience when logging into an app that has one', async () => {
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: 'crm-interesados',
        isActive: true,
      });

      await service.login({
        email: 'a@b.com',
        password: 'secret1',
        tenantSlug: 'acme',
        clientAppId: 'app-1',
      });

      // App access is checked regardless of audience shaping (access control
      // ≠ token shaping).
      expect(appAccessService.hasAccess).toHaveBeenCalledWith(
        'user-1',
        'app-1',
      );
      // Scoped by the resolved tenant (BOLA-safe).
      expect(clientAppsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'app-1', tenantId: 'tenant-1' },
      });
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({ audience: 'crm-interesados' }),
      );
      // Threaded through so a later refresh can re-check access and
      // re-resolve the audience (Finding 1).
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({ clientAppId: 'app-1' }),
      );
    });

    it('keeps the default audience when the targeted app has none', async () => {
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: null,
        isActive: true,
      });

      await service.login({
        email: 'a@b.com',
        password: 'secret1',
        tenantSlug: 'acme',
        clientAppId: 'app-1',
      });

      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.not.objectContaining({ audience: expect.anything() }),
      );
    });

    it('falls back to the default audience when the targeted app is inactive', async () => {
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: 'crm-interesados',
        isActive: false,
      });

      await service.login({
        email: 'a@b.com',
        password: 'secret1',
        tenantSlug: 'acme',
        clientAppId: 'app-1',
      });

      // Access is unaffected by the app's active flag — only audience
      // shaping is (an inactive app's audience would be rejected by the
      // active-only verify registry).
      expect(appAccessService.hasAccess).toHaveBeenCalledWith(
        'user-1',
        'app-1',
      );
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.not.objectContaining({ audience: expect.anything() }),
      );
    });

    it('rejects a clientAppId that does not belong to the tenant (no BOLA) and issues nothing', async () => {
      clientAppsRepository.findOne.mockResolvedValue(null);

      await expect(
        service.login({
          email: 'a@b.com',
          password: 'secret1',
          tenantSlug: 'acme',
          clientAppId: 'app-of-another-tenant',
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(sessionsService.createEmpty).not.toHaveBeenCalled();
      expect(tokenService.generateTokenPair).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when the user has no active app_membership for the requested app', async () => {
      appAccessService.hasAccess.mockResolvedValue(false);
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: 'crm-interesados',
        isActive: true,
      });

      await expect(
        service.login({
          email: 'a@b.com',
          password: 'secret1',
          tenantSlug: 'acme',
          clientAppId: 'app-1',
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(appAccessService.hasAccess).toHaveBeenCalledWith(
        'user-1',
        'app-1',
      );
      expect(sessionsService.createEmpty).not.toHaveBeenCalled();
      expect(tokenService.generateTokenPair).not.toHaveBeenCalled();
    });
  });

  describe('authenticate', () => {
    it('returns user, membership and tenant without issuing a session', async () => {
      const principal = await service.authenticate({
        email: 'a@b.com',
        password: 'secret1',
        tenantId: 'tenant-1',
      });

      expect(principal).toEqual({ user, membership, tenant });
      expect(sessionsService.createEmpty).not.toHaveBeenCalled();
    });

    it('rejects an inactive tenant for non-owners', async () => {
      membershipsService.findActiveMembership.mockResolvedValue({
        ...membership,
        role: 'MEMBER',
        tenant: { ...tenant, isActive: false },
      });

      await expect(
        service.authenticate({
          email: 'a@b.com',
          password: 'secret1',
          tenantId: 'tenant-1',
        }),
      ).rejects.toThrow('Tenant is inactive');
    });

    it('rejects a request without tenant', async () => {
      await expect(
        service.authenticate({ email: 'a@b.com', password: 'secret1' }),
      ).rejects.toThrow('Tenant is required');
    });
  });

  describe('issueSession', () => {
    it('forwards audience, issuer, client and scope and records the given audit action', async () => {
      const result = await service.issueSession({
        userId: 'user-1',
        tenantId: 'tenant-1',
        role: 'MEMBER',
        loginKind: 'password',
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        clientId: 'client-1',
        scope: 'crm.read',
        auditAction: 'OAUTH_TOKEN_ISSUED',
        auditDetail: { clientId: 'client-1' },
      });

      expect(result).toEqual({ tokenPair, sessionId: 'session-1' });
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith({
        userId: 'user-1',
        tenantId: 'tenant-1',
        roles: ['MEMBER'],
        sessionId: 'session-1',
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        clientId: 'client-1',
        scope: 'crm.read',
      });
      expect(sessionsService.updateRefreshToken).toHaveBeenCalledWith(
        'session-1',
        'refresh-token',
      );
      expect(auditService.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'OAUTH_TOKEN_ISSUED',
          detail: expect.objectContaining({ clientId: 'client-1' }) as unknown,
        }),
      );
    });
  });

  describe('refresh', () => {
    const activeSession = {
      id: 'session-1',
      userId: 'user-1',
      tenantId: 'tenant-1',
      familyId: 'family-1',
      userAgent: 'ua',
      ip: '1.2.3.4',
    };

    beforeEach(() => {
      sessionsService.findActiveById.mockResolvedValue(activeSession);
      sessionsService.createEmpty.mockResolvedValue({
        ...activeSession,
        id: 'session-2',
      });
    });

    it('keeps the default audience for first-party refresh tokens', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
      });

      await service.refresh({ refreshToken: 'refresh-token' });

      expect(tokenService.generateTokenPair).toHaveBeenCalledWith({
        userId: 'user-1',
        tenantId: 'tenant-1',
        roles: ['OWNER'],
        sessionId: 'session-2',
      });
    });

    it('preserves the OAuth client, audience and issuer across rotation', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
        oauth: {
          clientId: 'client-1',
          audience: 'crm-mcp',
          issuer: 'https://auth.example.com',
          scope: null,
        },
      });

      await service.refresh({ refreshToken: 'refresh-token' });

      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({
          audience: 'crm-mcp',
          issuer: 'https://auth.example.com',
          clientId: 'client-1',
        }),
      );
      expect(sessionsService.revokeWithReplacement).toHaveBeenCalledWith(
        'session-1',
        'session-2',
        'rotated',
      );
    });

    it('preserves a first-party per-app audience across rotation (no logout on refresh)', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
        appAudience: 'crm-interesados',
      });

      await service.refresh({ refreshToken: 'refresh-token' });

      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({ audience: 'crm-interesados' }),
      );
      // Not an OAuth rotation.
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.not.objectContaining({ clientId: expect.anything() }),
      );
      // Legacy token (no clientAppId): no app-access re-check.
      expect(appAccessService.hasAccess).not.toHaveBeenCalled();
    });

    it('re-checks app access and re-resolves the audience for a refresh token carrying clientAppId', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
        clientAppId: 'app-1',
      });
      appAccessService.hasAccess.mockResolvedValue(true);
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: 'crm-interesados-v2',
        isActive: true,
      });

      await service.refresh({ refreshToken: 'refresh-token' });

      expect(appAccessService.hasAccess).toHaveBeenCalledWith(
        'user-1',
        'app-1',
      );
      // Re-resolved fresh, not re-stamped from a stored value.
      expect(clientAppsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'app-1', tenantId: 'tenant-1' },
      });
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({
          audience: 'crm-interesados-v2',
          clientAppId: 'app-1',
        }),
      );
    });

    it('fails the refresh and revokes the family when the app grant was revoked', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
        clientAppId: 'app-1',
      });
      appAccessService.hasAccess.mockResolvedValue(false);

      await expect(
        service.refresh({ refreshToken: 'refresh-token' }),
      ).rejects.toThrow(UnauthorizedException);

      expect(appAccessService.hasAccess).toHaveBeenCalledWith(
        'user-1',
        'app-1',
      );
      expect(sessionsService.revokeFamily).toHaveBeenCalledWith(
        'family-1',
        'app_access_revoked',
      );
      expect(tokenService.generateTokenPair).not.toHaveBeenCalled();
      expect(sessionsService.createEmpty).not.toHaveBeenCalled();
    });

    it('falls back to the default audience when a revalidated app lost its dedicated audience', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        sub: 'user-1',
        sid: 'session-1',
        tid: 'tenant-1',
        type: 'refresh',
        clientAppId: 'app-1',
      });
      appAccessService.hasAccess.mockResolvedValue(true);
      clientAppsRepository.findOne.mockResolvedValue({
        id: 'app-1',
        tenantId: 'tenant-1',
        audience: null,
        isActive: true,
      });

      await service.refresh({ refreshToken: 'refresh-token' });

      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.objectContaining({ clientAppId: 'app-1' }),
      );
      expect(tokenService.generateTokenPair).toHaveBeenCalledWith(
        expect.not.objectContaining({ audience: expect.anything() }),
      );
    });
  });
});
