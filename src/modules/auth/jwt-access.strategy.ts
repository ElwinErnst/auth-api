import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AcceptedAudiencesRegistry } from './accepted-audiences.registry';
import { AccessTokenPayload } from './types/access-token-payload.type';
import type { JwtConfig } from './types/jwt-config.type';

@Injectable()
export class JwtAccessStrategy extends PassportStrategy(
  Strategy,
  'jwt-access',
) {
  constructor(
    private readonly configService: ConfigService,
    private readonly acceptedAudiencesRegistry: AcceptedAudiencesRegistry,
  ) {
    const jwt = configService.get<JwtConfig>('jwt')!;
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: jwt.publicKey,
      issuer: jwt.issuer,
      // Audience is no longer checked statically here: the default and every
      // registered per-app audience live in AcceptedAudiencesRegistry, kept
      // fresh via LISTEN/NOTIFY, and are checked in `validate()` below.
      ignoreExpiration: false,
      // Pin the algorithm so a token can't be presented under a different
      // (e.g. "none" or a symmetric alg verified against the public key) alg.
      // Access tokens are signed RS256 and verified with the public key.
      algorithms: ['RS256'],
    });
  }

  validate(payload: AccessTokenPayload): AccessTokenPayload {
    if (!this.acceptedAudiencesRegistry.isAccepted(payload.aud)) {
      throw new UnauthorizedException('Invalid access token');
    }
    return payload;
  }
}
