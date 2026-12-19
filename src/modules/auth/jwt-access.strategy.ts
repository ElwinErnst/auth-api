import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccessTokenPayload } from './types/access-token-payload.type';
import type { JwtConfig } from './types/jwt-config.type';

@Injectable()
export class JwtAccessStrategy extends PassportStrategy(
  Strategy,
  'jwt-access',
) {
  constructor(private readonly configService: ConfigService) {
    const jwt = configService.get<JwtConfig>('jwt')!;
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: jwt.publicKey,
      issuer: jwt.issuer,
      // Accept the default first-party audience and every registered per-app
      // audience, so an app-scoped token can still reach auth-api endpoints.
      audience: jwt.acceptedAudiences,
      ignoreExpiration: false,
      // Pin the algorithm so a token can't be presented under a different
      // (e.g. "none" or a symmetric alg verified against the public key) alg.
      // Access tokens are signed RS256 and verified with the public key.
      algorithms: ['RS256'],
    });
  }

  validate(payload: AccessTokenPayload): AccessTokenPayload {
    return payload;
  }
}
