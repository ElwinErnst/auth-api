import { createPublicKey } from 'crypto';
import { Controller, Get, Header } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { JwtConfig } from './types/jwt-config.type';

type Jwk = {
  kty: string;
  n: string;
  e: string;
  kid: string;
  use: 'sig';
  alg: 'RS256';
};

function toJwk(publicKeyPem: string, kid: string): Jwk {
  const { n, e } = createPublicKey(publicKeyPem).export({
    format: 'jwk',
  }) as { n: string; e: string };

  return { kty: 'RSA', n, e, kid, use: 'sig', alg: 'RS256' };
}

// Public endpoint: exposes only public-key material (kty/n/e/kid/use/alg) so
// token consumers can verify RS256 signatures. Never include private-key
// fields here.
@Controller('.well-known')
export class JwksController {
  constructor(private readonly configService: ConfigService) {}

  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  getJwks(): { keys: Jwk[] } {
    const jwtConfig = this.configService.get<JwtConfig>('jwt')!;

    const keys: Jwk[] = [toJwk(jwtConfig.publicKey, jwtConfig.kid)];

    const nextPublicKey = process.env.AUTH_JWT_PUBLIC_KEY_NEXT?.trim();
    const nextKid = process.env.AUTH_JWT_KID_NEXT?.trim();
    if (nextPublicKey && nextKid) {
      keys.push(toJwk(nextPublicKey, nextKid));
    }

    return { keys };
  }
}
