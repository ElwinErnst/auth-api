import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { normalizeResource, type OAuthConfig } from '../../config/oauth.config';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import type { JwtConfig } from '../auth/types/jwt-config.type';
import type { RefreshTokenPayload } from '../auth/types/refresh-token-payload.type';
import type { TokenPair } from '../auth/types/token-pair.type';
import { SessionsService } from '../sessions/sessions.service';
import { OAuthAuthorizationCode } from './entities/oauth-authorization-code.entity';
import { OAuthClient } from './entities/oauth-client.entity';
import { OAuthClientsService } from './oauth-clients.service';
import {
  generateOpaqueToken,
  hashAuthorizationCode,
  isValidCodeChallenge,
  isValidCodeVerifier,
  verifyPkceS256,
} from './oauth-crypto.util';
import { OAuthError, type OAuthErrorCode } from './oauth-error';

type Params = Record<string, unknown>;

const MAX_STATE_LENGTH = 1024;
const MAX_SCOPE_LENGTH = 512;
// RFC 6749 §3.3 scope-token: %x21 / %x23-5B / %x5D-7E, space-delimited.
const SCOPE_RE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/;
// Consumed codes are kept a while so replays are recognized (and revoked).
const CODE_RETENTION_MS = 24 * 60 * 60 * 1000;

export type ValidatedAuthorizationRequest = {
  client: OAuthClient;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope: string | null;
  resource: string | null;
  audience: string;
};

/**
 * Raised while validating /oauth/authorize. When `redirectable` is false the
 * client or redirect URI could not be trusted, so the error must be shown to
 * the user instead of being sent to the redirect URI (RFC 6749 §4.1.2.1).
 */
export class AuthorizationRequestError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
    readonly redirectable: boolean,
    readonly redirectUri: string | null = null,
    readonly state: string | null = null,
  ) {
    super(description);
  }
}

export type OAuthTokenResponse = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope?: string;
};

/** Reads a single-valued string parameter; repeated parameters are invalid. */
export function readParam(params: Params, name: string): string | undefined {
  const value = params[name];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new OAuthError('invalid_request', `Parameter ${name} is malformed`);
  }
  return value;
}

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);
  private readonly config: OAuthConfig;
  private readonly firstPartyAudience: string;

  constructor(
    @InjectRepository(OAuthAuthorizationCode)
    private readonly codes: Repository<OAuthAuthorizationCode>,
    private readonly clientsService: OAuthClientsService,
    private readonly authService: AuthService,
    private readonly tokenService: TokenService,
    private readonly sessionsService: SessionsService,
    private readonly auditService: AuditService,
    configService: ConfigService,
  ) {
    this.config = configService.get<OAuthConfig>('oauth')!;
    this.firstPartyAudience = configService.get<JwtConfig>('jwt')!.audience;
  }

  get issuer(): string {
    return this.config.publicUrl!;
  }

  /** Validates the authorization request (GET and POST /oauth/authorize). */
  async validateAuthorizationRequest(
    params: Params,
  ): Promise<ValidatedAuthorizationRequest> {
    const fail = (code: OAuthErrorCode, description: string) =>
      new AuthorizationRequestError(code, description, false);

    let clientId: string | undefined;
    let redirectUri: string | undefined;
    try {
      clientId = readParam(params, 'client_id');
      redirectUri = readParam(params, 'redirect_uri');
    } catch {
      throw fail('invalid_request', 'Malformed client_id or redirect_uri');
    }
    if (!clientId) throw fail('invalid_request', 'client_id is required');

    const client = await this.clientsService.findByClientId(clientId);
    if (!client) throw fail('invalid_client', 'Unknown client');

    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw fail('invalid_request', 'redirect_uri does not match the client');
    }

    // From here on the redirect URI is trusted: errors go back to the client.
    const rawState = params.state;
    const state =
      typeof rawState === 'string' && rawState.length <= MAX_STATE_LENGTH
        ? rawState
        : null;
    const redirectError = (code: OAuthErrorCode, description: string) =>
      new AuthorizationRequestError(
        code,
        description,
        true,
        redirectUri,
        state,
      );

    const read = (name: string) => {
      try {
        return readParam(params, name);
      } catch {
        throw redirectError(
          'invalid_request',
          `Parameter ${name} is malformed`,
        );
      }
    };

    if (read('response_type') !== 'code') {
      throw redirectError(
        'unsupported_response_type',
        'response_type must be "code"',
      );
    }
    if (!client.grantTypes.includes('authorization_code')) {
      throw redirectError('unauthorized_client', 'Client cannot use this flow');
    }
    if (!state) {
      throw redirectError('invalid_request', 'state is required');
    }

    const codeChallenge = read('code_challenge');
    if (read('code_challenge_method') !== 'S256') {
      throw redirectError(
        'invalid_request',
        'code_challenge_method must be S256',
      );
    }
    if (!codeChallenge || !isValidCodeChallenge(codeChallenge)) {
      throw redirectError(
        'invalid_request',
        'A valid code_challenge is required',
      );
    }

    const scope = read('scope') ?? null;
    if (scope && (scope.length > MAX_SCOPE_LENGTH || !SCOPE_RE.test(scope))) {
      throw redirectError('invalid_scope', 'scope is malformed');
    }

    const rawResource = read('resource');
    let resource: string | null = null;
    let audience: string | null;
    if (rawResource) {
      resource = normalizeResource(rawResource);
      audience = resource ? (this.config.resources[resource] ?? null) : null;
      if (!audience) {
        throw redirectError('invalid_target', 'Unknown resource');
      }
    } else {
      audience = client.audience ?? this.config.defaultAudience;
    }
    if (!audience || audience === this.firstPartyAudience) {
      throw redirectError(
        'invalid_target',
        'A resource is required for this client',
      );
    }

    return {
      client,
      redirectUri,
      state,
      codeChallenge,
      scope,
      resource,
      audience,
    };
  }

  /**
   * Authenticates the user against the validated request and returns the
   * redirect URL carrying a fresh authorization code. Credential failures
   * surface as UnauthorizedException so the form can be shown again.
   */
  async authorize(
    request: ValidatedAuthorizationRequest,
    credentials: { email: string; password: string; tenantSlug?: string },
    ctx: { ip?: string | null; userAgent?: string | null },
  ): Promise<string> {
    const { client } = request;
    const { user, membership } = await this.authService.authenticate({
      email: credentials.email,
      password: credentials.password,
      ...(client.tenantId
        ? { tenantId: client.tenantId }
        : { tenantSlug: credentials.tenantSlug }),
    });

    const code = generateOpaqueToken();
    const now = Date.now();

    await this.codes.delete({
      expiresAt: LessThan(new Date(now - CODE_RETENTION_MS)),
    });
    await this.codes.insert({
      codeHash: hashAuthorizationCode(code),
      clientId: client.clientId,
      userId: user.id,
      tenantId: membership.tenantId,
      role: membership.role,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      codeChallengeMethod: 'S256',
      scope: request.scope,
      resource: request.resource,
      audience: request.audience,
      sessionId: null,
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      expiresAt: new Date(now + this.config.codeTtlSeconds * 1000),
      consumedAt: null,
    });

    await this.auditService.emit({
      tenantId: membership.tenantId,
      system: 'auth',
      category: 'access',
      action: 'OAUTH_CODE_ISSUED',
      actorType: 'user',
      actorId: user.id,
      resourceType: 'oauth_client',
      resourceId: client.clientId,
      outcome: 'success',
      detail: {
        audience: request.audience,
        resource: request.resource,
        scope: request.scope,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
    });

    return this.buildRedirect(request.redirectUri, {
      code,
      state: request.state,
    });
  }

  buildRedirect(redirectUri: string, params: Record<string, string>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    // RFC 9207: lets the client detect authorization-server mix-up.
    url.searchParams.set('iss', this.issuer);
    return url.toString();
  }

  async token(params: Params): Promise<OAuthTokenResponse> {
    const grantType = readParam(params, 'grant_type');
    if (grantType === 'authorization_code') {
      return this.exchangeAuthorizationCode(params);
    }
    if (grantType === 'refresh_token') {
      return this.exchangeRefreshToken(params);
    }
    if (!grantType) {
      throw new OAuthError('invalid_request', 'grant_type is required');
    }
    throw new OAuthError('unsupported_grant_type', 'Unsupported grant_type');
  }

  private async requireClient(params: Params): Promise<OAuthClient> {
    const clientId = readParam(params, 'client_id');
    if (!clientId) {
      throw new OAuthError('invalid_request', 'client_id is required');
    }
    const client = await this.clientsService.findByClientId(clientId);
    if (!client) {
      throw new OAuthError('invalid_client', 'Unknown client');
    }
    return client;
  }

  private async exchangeAuthorizationCode(
    params: Params,
  ): Promise<OAuthTokenResponse> {
    const code = readParam(params, 'code');
    const redirectUri = readParam(params, 'redirect_uri');
    const codeVerifier = readParam(params, 'code_verifier');
    const rawResource = readParam(params, 'resource');
    if (!code || !redirectUri || !codeVerifier) {
      throw new OAuthError(
        'invalid_request',
        'code, redirect_uri and code_verifier are required',
      );
    }
    const client = await this.requireClient(params);

    const codeHash = hashAuthorizationCode(code);
    const record = await this.codes.findOne({ where: { codeHash } });
    if (!record) {
      throw new OAuthError('invalid_grant', 'Invalid authorization code');
    }

    if (record.consumedAt) {
      await this.handleCodeReuse(record);
      throw new OAuthError('invalid_grant', 'Invalid authorization code');
    }

    if (
      record.clientId !== client.clientId ||
      record.redirectUri !== redirectUri ||
      record.expiresAt.getTime() <= Date.now()
    ) {
      throw new OAuthError('invalid_grant', 'Invalid authorization code');
    }

    if (
      !isValidCodeVerifier(codeVerifier) ||
      !verifyPkceS256(codeVerifier, record.codeChallenge)
    ) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed');
    }

    if (rawResource !== undefined) {
      const resource = normalizeResource(rawResource);
      if (!resource || resource !== record.resource) {
        throw new OAuthError(
          'invalid_target',
          'resource does not match the authorization request',
        );
      }
    }

    // Single use, enforced by the database: only one redemption can flip
    // consumed_at from NULL, a concurrent replay sees zero affected rows.
    const consumed = await this.codes.update(
      { codeHash, consumedAt: IsNull() },
      { consumedAt: new Date() },
    );
    if (!consumed.affected) {
      await this.handleCodeReuse(record);
      throw new OAuthError('invalid_grant', 'Invalid authorization code');
    }

    const { tokenPair, sessionId } = await this.authService.issueSession({
      userId: record.userId,
      tenantId: record.tenantId,
      role: record.role,
      ctx: { ip: record.ip, userAgent: record.userAgent },
      loginKind: 'password',
      audience: record.audience,
      issuer: this.issuer,
      clientId: client.clientId,
      scope: record.scope,
      auditAction: 'OAUTH_TOKEN_ISSUED',
      auditDetail: {
        grantType: 'authorization_code',
        clientId: client.clientId,
        audience: record.audience,
        resource: record.resource,
      },
    });

    await this.codes.update({ codeHash }, { sessionId });

    return this.toTokenResponse(tokenPair, record.scope);
  }

  /**
   * OAuth 2.1 §4.1.3: a replayed code must be rejected and the tokens issued
   * from it should be revoked — the whole rotation family, since the first
   * refresh token may already have been rotated.
   */
  private async handleCodeReuse(record: OAuthAuthorizationCode): Promise<void> {
    const latest = await this.codes.findOne({
      where: { codeHash: record.codeHash },
    });
    const sessionId = latest?.sessionId ?? record.sessionId;
    if (sessionId) {
      const session = await this.sessionsService.findById(sessionId);
      if (session) {
        await this.sessionsService.revokeFamily(
          session.familyId,
          'oauth_code_reuse',
        );
      }
    }

    this.logger.warn(
      `Authorization code replay for client=${record.clientId} user=${record.userId}`,
    );
    await this.auditService.emit({
      tenantId: record.tenantId,
      system: 'auth',
      category: 'access',
      action: 'OAUTH_CODE_REUSE',
      actorType: 'user',
      actorId: record.userId,
      resourceType: 'oauth_client',
      resourceId: record.clientId,
      outcome: 'failure',
      detail: { revokedSessionId: sessionId ?? null },
    });
  }

  private async exchangeRefreshToken(
    params: Params,
  ): Promise<OAuthTokenResponse> {
    const refreshToken = readParam(params, 'refresh_token');
    if (!refreshToken) {
      throw new OAuthError('invalid_request', 'refresh_token is required');
    }
    const client = await this.requireClient(params);
    if (!client.grantTypes.includes('refresh_token')) {
      throw new OAuthError('unauthorized_client', 'Client cannot refresh');
    }

    let payload: RefreshTokenPayload;
    try {
      payload = await this.tokenService.verifyRefreshToken(refreshToken);
    } catch {
      throw new OAuthError('invalid_grant', 'Invalid refresh token');
    }
    // Only refresh tokens minted for this client are accepted here: a
    // first-party token must never be exchanged at the OAuth endpoint.
    if (!payload.oauth || payload.oauth.clientId !== client.clientId) {
      throw new OAuthError('invalid_grant', 'Invalid refresh token');
    }

    const rawResource = readParam(params, 'resource');
    if (rawResource !== undefined) {
      const resource = normalizeResource(rawResource);
      const audience = resource ? this.config.resources[resource] : undefined;
      if (audience !== payload.oauth.audience) {
        throw new OAuthError('invalid_target', 'resource does not match');
      }
    }

    const requestedScope = readParam(params, 'scope');
    if (requestedScope !== undefined) {
      const granted = new Set((payload.oauth.scope ?? '').split(' '));
      if (requestedScope.split(' ').some((s) => !granted.has(s))) {
        throw new OAuthError(
          'invalid_scope',
          'scope exceeds the original grant',
        );
      }
    }

    let tokenPair: TokenPair;
    try {
      // No request context: the caller is the client's backend, and keeping
      // the user's original IP/UA preserves anomaly-detection history.
      tokenPair = await this.authService.refresh({ refreshToken }, {});
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new OAuthError('invalid_grant', 'Invalid refresh token');
      }
      throw error;
    }

    await this.auditService.emit({
      tenantId: payload.tid,
      system: 'auth',
      category: 'access',
      action: 'OAUTH_TOKEN_ISSUED',
      actorType: 'user',
      actorId: payload.sub,
      resourceType: 'oauth_client',
      resourceId: client.clientId,
      outcome: 'success',
      detail: {
        grantType: 'refresh_token',
        audience: payload.oauth.audience,
      },
    });

    return this.toTokenResponse(tokenPair, payload.oauth.scope);
  }

  private toTokenResponse(
    pair: TokenPair,
    scope: string | null,
  ): OAuthTokenResponse {
    return {
      access_token: pair.accessToken,
      token_type: 'Bearer',
      expires_in: pair.accessTokenExpiresIn,
      refresh_token: pair.refreshToken,
      ...(scope ? { scope } : {}),
    };
  }
}
