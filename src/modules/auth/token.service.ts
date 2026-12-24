import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { durationToMilliseconds } from '../../common/utils/duration.util';
import { AccessTokenPayload } from './types/access-token-payload.type';
import type { JwtConfig } from './types/jwt-config.type';
import type {
  RefreshTokenOAuthClaims,
  RefreshTokenPayload,
} from './types/refresh-token-payload.type';
import { TokenPair } from './types/token-pair.type';

@Injectable()
export class TokenService {
  private readonly jwtConfig: JwtConfig;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {
    this.jwtConfig = this.configService.get<JwtConfig>('jwt')!;
  }

  async signAccessToken(params: {
    userId: string;
    tenantId: string;
    roles: string[];
    sessionId: string;
    actorType?: 'user' | 'service_account';
    name?: string;
    email?: string;
    clientAppId?: string;
    serviceAccountId?: string;
    environmentId?: string;
    scopes?: string[];
    clientId?: string;
    audience?: string;
    issuer?: string;
  }): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: params.userId,
      tenantId: params.tenantId,
      roles: params.roles,
      sessionId: params.sessionId,
      actorType: params.actorType ?? 'user',
      ...(params.name == null ? {} : { name: params.name }),
      ...(params.email == null ? {} : { email: params.email }),
      ...(params.clientAppId == null
        ? {}
        : { clientAppId: params.clientAppId }),
      ...(params.serviceAccountId == null
        ? {}
        : { serviceAccountId: params.serviceAccountId }),
      ...(params.environmentId == null
        ? {}
        : { environmentId: params.environmentId }),
      ...(params.scopes == null ? {} : { scopes: params.scopes }),
      ...(params.clientId == null ? {} : { clientId: params.clientId }),
      type: 'access',
    };

    return this.jwtService.signAsync(payload, {
      privateKey: this.jwtConfig.privateKey,
      algorithm: 'RS256',
      keyid: this.jwtConfig.kid,
      issuer: params.issuer ?? this.jwtConfig.issuer,
      audience: params.audience ?? this.jwtConfig.audience,
      expiresIn: this.jwtConfig.accessExpiresIn as never,
    });
  }

  async signRefreshToken(params: {
    userId: string;
    tenantId: string;
    sessionId: string;
    oauth?: RefreshTokenOAuthClaims;
    appAudience?: string;
  }): Promise<string> {
    const payload: RefreshTokenPayload = {
      sub: params.userId,
      sid: params.sessionId,
      tid: params.tenantId,
      type: 'refresh',
      ...(params.oauth == null ? {} : { oauth: params.oauth }),
      ...(params.appAudience == null
        ? {}
        : { appAudience: params.appAudience }),
    };

    return this.jwtService.signAsync(payload, {
      secret: this.jwtConfig.refreshSecret,
      issuer: this.jwtConfig.issuer,
      audience: this.jwtConfig.audience,
      expiresIn: this.jwtConfig.refreshExpiresIn as never,
    });
  }

  async generateTokenPair(params: {
    userId: string;
    tenantId: string;
    roles: string[];
    sessionId: string;
    /** OIDC profile display name (user tokens only). */
    name?: string;
    /** OIDC email claim (user tokens only). */
    email?: string;
    /** Access-token audience. Defaults to the configured audience. */
    audience?: string;
    /** Access-token issuer. Defaults to the configured issuer. */
    issuer?: string;
    /** OAuth client id; when set the refresh token carries the OAuth claims. */
    clientId?: string;
    /** Space-delimited OAuth scope (exposed as `scopes` in the access token). */
    scope?: string | null;
  }): Promise<TokenPair> {
    const scopes = params.scope ? params.scope.split(' ') : undefined;
    const accessToken = await this.signAccessToken({
      userId: params.userId,
      tenantId: params.tenantId,
      roles: params.roles,
      sessionId: params.sessionId,
      ...(params.name == null ? {} : { name: params.name }),
      ...(params.email == null ? {} : { email: params.email }),
      ...(params.audience == null ? {} : { audience: params.audience }),
      ...(params.issuer == null ? {} : { issuer: params.issuer }),
      ...(params.clientId == null ? {} : { clientId: params.clientId }),
      ...(params.clientId == null || scopes == null ? {} : { scopes }),
    });
    // A first-party login that targeted a specific app audience carries it on
    // the refresh token so rotations keep it; OAuth families use `oauth`
    // instead. Default-audience sessions carry neither.
    const isFirstPartyAppAudience =
      params.clientId == null &&
      params.audience != null &&
      params.audience !== this.jwtConfig.audience;
    const refreshToken = await this.signRefreshToken({
      userId: params.userId,
      tenantId: params.tenantId,
      sessionId: params.sessionId,
      ...(params.clientId == null
        ? {}
        : {
            oauth: {
              clientId: params.clientId,
              audience: params.audience ?? this.jwtConfig.audience,
              issuer: params.issuer ?? this.jwtConfig.issuer,
              scope: params.scope ?? null,
            },
          }),
      ...(isFirstPartyAppAudience ? { appAudience: params.audience } : {}),
    });

    return {
      accessToken,
      refreshToken,
      accessTokenExpiresIn: this.getAccessTokenExpiresInSeconds(),
      refreshTokenExpiresIn: this.getRefreshTokenExpiresInSeconds(),
    };
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    try {
      const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(
        token,
        {
          publicKey: this.jwtConfig.publicKey,
          algorithms: ['RS256'],
          issuer: this.jwtConfig.issuer,
          audience: this.jwtConfig.acceptedAudiences,
        },
      );

      if (payload.type !== 'access') {
        throw new UnauthorizedException('Invalid token type');
      }

      return payload;
    } catch {
      throw new UnauthorizedException('Invalid access token');
    }
  }

  async verifyRefreshToken(token: string): Promise<RefreshTokenPayload> {
    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        token,
        {
          secret: this.jwtConfig.refreshSecret,
          issuer: this.jwtConfig.issuer,
          audience: this.jwtConfig.audience,
        },
      );

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Invalid token type');
      }

      return payload;
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  buildRefreshExpiryDate(): Date {
    return new Date(
      Date.now() + durationToMilliseconds(this.jwtConfig.refreshExpiresIn),
    );
  }

  getAccessTokenExpiresInSeconds(): number {
    return Math.floor(
      durationToMilliseconds(this.jwtConfig.accessExpiresIn) / 1000,
    );
  }

  getRefreshTokenExpiresInSeconds(): number {
    return Math.floor(
      durationToMilliseconds(this.jwtConfig.refreshExpiresIn) / 1000,
    );
  }
}
