import { UnauthorizedException } from '@nestjs/common';
import { parseOAuthConfig } from '../../config/oauth.config';
import type { OAuthAuthorizationCode } from './entities/oauth-authorization-code.entity';
import type { OAuthClient } from './entities/oauth-client.entity';
import {
  computeS256Challenge,
  hashAuthorizationCode,
} from './oauth-crypto.util';
import { OAuthError } from './oauth-error';
import { AuthorizationRequestError, OAuthService } from './oauth.service';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = 'https://crm.example.com/mcp';
const VERIFIER = 'a'.repeat(20) + 'B'.repeat(23);
const CHALLENGE = computeS256Challenge(VERIFIER);

async function expectOAuthError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(OAuthError);
  await promise.catch((error: OAuthError) => expect(error.code).toBe(code));
}

describe('OAuthService', () => {
  const client: OAuthClient = {
    id: 'id-1',
    clientId: 'client-1',
    clientName: 'Claude',
    redirectUris: [REDIRECT],
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: 'none',
    tenantId: null,
    tenant: null,
    audience: 'crm-mcp',
    createdAt: new Date(),
  };

  let codes: {
    findOne: jest.Mock;
    insert: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let clientsService: { findByClientId: jest.Mock };
  let authService: {
    authenticate: jest.Mock;
    issueSession: jest.Mock;
    refresh: jest.Mock;
  };
  let tokenService: { verifyRefreshToken: jest.Mock };
  let sessionsService: { findById: jest.Mock; revokeFamily: jest.Mock };
  let auditService: { emit: jest.Mock };
  let service: OAuthService;

  const tokenPair = {
    accessToken: 'at',
    refreshToken: 'rt',
    accessTokenExpiresIn: 900,
    refreshTokenExpiresIn: 604800,
  };

  function codeRecord(
    overrides: Partial<OAuthAuthorizationCode> = {},
  ): OAuthAuthorizationCode {
    return {
      codeHash: hashAuthorizationCode('the-code'),
      clientId: 'client-1',
      userId: 'user-1',
      tenantId: 'tenant-1',
      role: 'MEMBER',
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      codeChallengeMethod: 'S256',
      scope: null,
      resource: RESOURCE,
      audience: 'crm-mcp',
      sessionId: null,
      ip: '1.2.3.4',
      userAgent: 'browser',
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
      createdAt: new Date(),
      ...overrides,
    };
  }

  const authorizeParams = (overrides: Record<string, unknown> = {}) => ({
    response_type: 'code',
    client_id: 'client-1',
    redirect_uri: REDIRECT,
    state: 'xyz',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    resource: RESOURCE,
    ...overrides,
  });

  const tokenParams = (overrides: Record<string, unknown> = {}) => ({
    grant_type: 'authorization_code',
    code: 'the-code',
    client_id: 'client-1',
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    ...overrides,
  });

  beforeEach(() => {
    codes = {
      findOne: jest.fn().mockResolvedValue(codeRecord()),
      insert: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    clientsService = { findByClientId: jest.fn().mockResolvedValue(client) };
    authService = {
      authenticate: jest.fn().mockResolvedValue({
        user: { id: 'user-1' },
        membership: { tenantId: 'tenant-1', role: 'MEMBER' },
        tenant: { id: 'tenant-1' },
      }),
      issueSession: jest
        .fn()
        .mockResolvedValue({ tokenPair, sessionId: 'session-1' }),
      refresh: jest.fn().mockResolvedValue(tokenPair),
    };
    tokenService = { verifyRefreshToken: jest.fn() };
    sessionsService = {
      findById: jest.fn().mockResolvedValue({ familyId: 'family-1' }),
      revokeFamily: jest.fn().mockResolvedValue(undefined),
    };
    auditService = { emit: jest.fn().mockResolvedValue(undefined) };

    const config = parseOAuthConfig({
      NODE_ENV: 'production',
      AUTH_PUBLIC_URL: 'https://auth.example.com',
      OAUTH_RESOURCES: JSON.stringify({ [RESOURCE]: 'crm-mcp' }),
    });
    const configService = {
      get: (key: string) =>
        key === 'oauth' ? config : { audience: 'zerotrust-api' },
    };

    service = new OAuthService(
      codes as never,
      clientsService as never,
      authService as never,
      tokenService as never,
      sessionsService as never,
      auditService as never,
      configService as never,
    );
  });

  describe('validateAuthorizationRequest', () => {
    it('accepts a well-formed request and resolves the resource audience', async () => {
      const request = await service.validateAuthorizationRequest(
        authorizeParams({ resource: `${RESOURCE}/` }),
      );
      expect(request).toEqual(
        expect.objectContaining({
          redirectUri: REDIRECT,
          state: 'xyz',
          resource: RESOURCE,
          audience: 'crm-mcp',
        }),
      );
    });

    it('does not redirect when the redirect_uri is not registered', async () => {
      const promise = service.validateAuthorizationRequest(
        authorizeParams({ redirect_uri: 'https://evil.example.com/cb' }),
      );
      await expect(promise).rejects.toMatchObject({ redirectable: false });
    });

    it('does not redirect for an unknown client', async () => {
      clientsService.findByClientId.mockResolvedValue(null);
      await expect(
        service.validateAuthorizationRequest(authorizeParams()),
      ).rejects.toMatchObject({ code: 'invalid_client', redirectable: false });
    });

    it.each([
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: undefined }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ state: undefined }, 'invalid_request'],
      [{ resource: 'https://other.example.com/mcp' }, 'invalid_target'],
      [{ resource: [RESOURCE, RESOURCE] }, 'invalid_request'],
      [{ scope: 'bad"scope' }, 'invalid_scope'],
    ])('redirects with an error for %j', async (overrides, code) => {
      const error = await service
        .validateAuthorizationRequest(authorizeParams(overrides))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthorizationRequestError);
      expect(error).toMatchObject({ code, redirectable: true });
    });

    it('falls back to the client audience when no resource is sent', async () => {
      const request = await service.validateAuthorizationRequest(
        authorizeParams({ resource: undefined }),
      );
      expect(request.audience).toBe('crm-mcp');
    });

    it('never resolves to the first-party audience', async () => {
      clientsService.findByClientId.mockResolvedValue({
        ...client,
        audience: 'zerotrust-api',
      });
      await expect(
        service.validateAuthorizationRequest(
          authorizeParams({ resource: undefined }),
        ),
      ).rejects.toMatchObject({ code: 'invalid_target' });
    });
  });

  describe('authorize', () => {
    it('stores only the code hash and redirects with code, state and iss', async () => {
      const request =
        await service.validateAuthorizationRequest(authorizeParams());
      const url = new URL(
        await service.authorize(
          request,
          { email: 'a@b.com', password: 'secret1', tenantSlug: 'acme' },
          { ip: '1.2.3.4', userAgent: 'browser' },
        ),
      );

      const code = url.searchParams.get('code')!;
      expect(url.origin + url.pathname).toBe(REDIRECT);
      expect(url.searchParams.get('state')).toBe('xyz');
      expect(url.searchParams.get('iss')).toBe('https://auth.example.com');

      const [[inserted]] = codes.insert.mock.calls as [
        [OAuthAuthorizationCode],
      ];
      expect(inserted.codeHash).toBe(hashAuthorizationCode(code));
      expect(JSON.stringify(inserted)).not.toContain(code);
      expect(inserted.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        60_000,
      );
      expect(authService.authenticate).toHaveBeenCalledWith({
        email: 'a@b.com',
        password: 'secret1',
        tenantSlug: 'acme',
      });
      expect(auditService.emit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'OAUTH_CODE_ISSUED' }),
      );
    });

    it('uses the client fixed tenant instead of the submitted one', async () => {
      clientsService.findByClientId.mockResolvedValue({
        ...client,
        tenantId: 'fixed-tenant',
      });
      const request =
        await service.validateAuthorizationRequest(authorizeParams());
      await service.authorize(
        request,
        { email: 'a@b.com', password: 'secret1', tenantSlug: 'other' },
        {},
      );
      expect(authService.authenticate).toHaveBeenCalledWith({
        email: 'a@b.com',
        password: 'secret1',
        tenantId: 'fixed-tenant',
      });
    });

    it('propagates authentication failures without creating a code', async () => {
      authService.authenticate.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const request =
        await service.validateAuthorizationRequest(authorizeParams());
      await expect(
        service.authorize(request, { email: 'a@b.com', password: 'x' }, {}),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(codes.insert).not.toHaveBeenCalled();
    });
  });

  describe('token: authorization_code', () => {
    it('issues tokens for the resource audience with a correct PKCE verifier', async () => {
      const response = await service.token(tokenParams());

      expect(response).toEqual({
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: 'rt',
      });
      expect(authService.issueSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          tenantId: 'tenant-1',
          role: 'MEMBER',
          audience: 'crm-mcp',
          issuer: 'https://auth.example.com',
          clientId: 'client-1',
          auditAction: 'OAUTH_TOKEN_ISSUED',
          ctx: { ip: '1.2.3.4', userAgent: 'browser' },
        }),
      );
      expect(codes.update).toHaveBeenCalledWith(
        expect.objectContaining({
          codeHash: hashAuthorizationCode('the-code'),
        }),
        expect.objectContaining({ consumedAt: expect.any(Date) as unknown }),
      );
      expect(codes.update).toHaveBeenLastCalledWith(
        { codeHash: hashAuthorizationCode('the-code') },
        { sessionId: 'session-1' },
      );
    });

    it('rejects a wrong PKCE verifier without consuming the code', async () => {
      await expectOAuthError(
        service.token(tokenParams({ code_verifier: 'z'.repeat(43) })),
        'invalid_grant',
      );
      expect(codes.update).not.toHaveBeenCalled();
      expect(authService.issueSession).not.toHaveBeenCalled();
    });

    it('rejects an expired code', async () => {
      codes.findOne.mockResolvedValue(
        codeRecord({ expiresAt: new Date(Date.now() - 1) }),
      );
      await expectOAuthError(service.token(tokenParams()), 'invalid_grant');
      expect(authService.issueSession).not.toHaveBeenCalled();
    });

    it('rejects a different redirect_uri', async () => {
      await expectOAuthError(
        service.token(tokenParams({ redirect_uri: 'https://claude.ai/other' })),
        'invalid_grant',
      );
    });

    it('rejects a code issued to another client', async () => {
      codes.findOne.mockResolvedValue(codeRecord({ clientId: 'client-2' }));
      await expectOAuthError(service.token(tokenParams()), 'invalid_grant');
    });

    it('rejects a resource that differs from the authorization request', async () => {
      await expectOAuthError(
        service.token(tokenParams({ resource: 'https://other.example.com' })),
        'invalid_target',
      );
    });

    it('revokes the session family and audits when a consumed code is replayed', async () => {
      codes.findOne.mockResolvedValue(
        codeRecord({ consumedAt: new Date(), sessionId: 'session-1' }),
      );

      await expectOAuthError(service.token(tokenParams()), 'invalid_grant');

      expect(sessionsService.revokeFamily).toHaveBeenCalledWith(
        'family-1',
        'oauth_code_reuse',
      );
      expect(auditService.emit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'OAUTH_CODE_REUSE' }),
      );
      expect(authService.issueSession).not.toHaveBeenCalled();
    });

    it('treats losing the atomic consume race as a replay', async () => {
      codes.update.mockResolvedValueOnce({ affected: 0 });
      await expectOAuthError(service.token(tokenParams()), 'invalid_grant');
      expect(authService.issueSession).not.toHaveBeenCalled();
      expect(auditService.emit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'OAUTH_CODE_REUSE' }),
      );
    });

    it('returns invalid_client for an unknown client', async () => {
      clientsService.findByClientId.mockResolvedValue(null);
      const error = await service
        .token(tokenParams())
        .catch((e: OAuthError) => e);
      expect(error).toMatchObject({ code: 'invalid_client' });
      expect((error as OAuthError).getStatus()).toBe(401);
    });

    it('requires code_verifier', async () => {
      await expectOAuthError(
        service.token(tokenParams({ code_verifier: undefined })),
        'invalid_request',
      );
    });
  });

  describe('token: refresh_token', () => {
    const oauthPayload = {
      sub: 'user-1',
      sid: 'session-1',
      tid: 'tenant-1',
      type: 'refresh',
      oauth: {
        clientId: 'client-1',
        audience: 'crm-mcp',
        issuer: 'https://auth.example.com',
        scope: 'crm.read',
      },
    };

    it('delegates rotation to AuthService.refresh and returns the OAuth shape', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue(oauthPayload);

      const response = await service.token({
        grant_type: 'refresh_token',
        refresh_token: 'rt-old',
        client_id: 'client-1',
      });

      expect(authService.refresh).toHaveBeenCalledWith(
        { refreshToken: 'rt-old' },
        {},
      );
      expect(response).toEqual({
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: 'rt',
        scope: 'crm.read',
      });
    });

    it('rejects first-party refresh tokens', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        ...oauthPayload,
        oauth: undefined,
      });
      await expectOAuthError(
        service.token({
          grant_type: 'refresh_token',
          refresh_token: 'rt-old',
          client_id: 'client-1',
        }),
        'invalid_grant',
      );
      expect(authService.refresh).not.toHaveBeenCalled();
    });

    it('rejects refresh tokens of another client', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue({
        ...oauthPayload,
        oauth: { ...oauthPayload.oauth, clientId: 'client-2' },
      });
      await expectOAuthError(
        service.token({
          grant_type: 'refresh_token',
          refresh_token: 'rt-old',
          client_id: 'client-1',
        }),
        'invalid_grant',
      );
    });

    it('maps a rejected rotation (e.g. reuse) to invalid_grant', async () => {
      tokenService.verifyRefreshToken.mockResolvedValue(oauthPayload);
      authService.refresh.mockRejectedValue(
        new UnauthorizedException('Session is not active'),
      );
      await expectOAuthError(
        service.token({
          grant_type: 'refresh_token',
          refresh_token: 'rt-old',
          client_id: 'client-1',
        }),
        'invalid_grant',
      );
    });
  });

  it('rejects unsupported grant types', async () => {
    await expectOAuthError(
      service.token({ grant_type: 'password' }),
      'unsupported_grant_type',
    );
  });
});
