import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { durationToMilliseconds } from '../../common/utils/duration.util';
import { AccessTokenPayload } from './types/access-token-payload.type';
import type { JwtConfig } from './types/jwt-config.type';
import { RefreshTokenPayload } from './types/refresh-token-payload.type';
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
    clientAppId?: string;
    serviceAccountId?: string;
    environmentId?: string;
    scopes?: string[];
  }): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: params.userId,
      tenantId: params.tenantId,
      roles: params.roles,
      sessionId: params.sessionId,
      actorType: params.actorType ?? 'user',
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
      type: 'access',
    };

    return this.jwtService.signAsync(payload, {
      privateKey: this.jwtConfig.privateKey,
      algorithm: 'RS256',
      keyid: this.jwtConfig.kid,
      issuer: this.jwtConfig.issuer,
      audience: this.jwtConfig.audience,
      expiresIn: this.jwtConfig.accessExpiresIn as never,
    });
  }

  async signRefreshToken(params: {
    userId: string;
    tenantId: string;
    sessionId: string;
  }): Promise<string> {
    const payload: RefreshTokenPayload = {
      sub: params.userId,
      sid: params.sessionId,
      tid: params.tenantId,
      type: 'refresh',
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
  }): Promise<TokenPair> {
    const accessToken = await this.signAccessToken(params);
    const refreshToken = await this.signRefreshToken({
      userId: params.userId,
      tenantId: params.tenantId,
      sessionId: params.sessionId,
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
          audience: this.jwtConfig.audience,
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
