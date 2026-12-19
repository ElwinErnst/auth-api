import { generateKeyPairSync } from 'crypto';
import { registerAs } from '@nestjs/config';

function readSecret(envName: string, fallback: string) {
  const value = process.env[envName]?.trim();
  if (value) return value;

  const runtime = process.env.NODE_ENV ?? 'development';
  if (runtime === 'development' || runtime === 'test') {
    return fallback;
  }

  throw new Error(`${envName} must be configured outside development/test`);
}

const DEV_KID = 'dev';

// Generated at most once per process so the public key (and therefore the
// future JWKS output) stays stable for the lifetime of the run.
let ephemeralKeyPair: { privateKey: string; publicKey: string } | undefined;

function getEphemeralKeyPair() {
  if (!ephemeralKeyPair) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    ephemeralKeyPair = { privateKey, publicKey };
  }
  return ephemeralKeyPair;
}

function readKeyConfig(): {
  privateKey: string;
  publicKey: string;
  kid: string;
} {
  const privateKey = process.env.AUTH_JWT_PRIVATE_KEY?.trim();
  const publicKey = process.env.AUTH_JWT_PUBLIC_KEY?.trim();
  const kid = process.env.AUTH_JWT_KID?.trim();

  if (privateKey && publicKey && kid) {
    return { privateKey, publicKey, kid };
  }

  const runtime = process.env.NODE_ENV ?? 'development';
  if (runtime === 'development' || runtime === 'test') {
    const pair = getEphemeralKeyPair();
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, kid: DEV_KID };
  }

  throw new Error(
    'AUTH_JWT_PRIVATE_KEY, AUTH_JWT_PUBLIC_KEY, and AUTH_JWT_KID must be configured outside development/test',
  );
}

function readAcceptedAudiences(defaultAudience: string): string[] {
  const extra = (process.env.AUTH_JWT_ADDITIONAL_AUDIENCES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set([defaultAudience, ...extra])];
}

export default registerAs('jwt', () => {
  const audience = process.env.AUTH_JWT_AUDIENCE ?? 'zerotrust-api';
  return {
    issuer: process.env.AUTH_JWT_ISSUER ?? 'auth',
    audience,
    acceptedAudiences: readAcceptedAudiences(audience),
    accessSecret: readSecret(
      'AUTH_JWT_ACCESS_SECRET',
      'change-me-access-secret',
    ),
    refreshSecret: readSecret(
      'AUTH_JWT_REFRESH_SECRET',
      'change-me-refresh-secret',
    ),
    accessExpiresIn: process.env.AUTH_JWT_ACCESS_EXPIRES_IN ?? '15m',
    refreshExpiresIn: process.env.AUTH_JWT_REFRESH_EXPIRES_IN ?? '7d',
    ...readKeyConfig(),
  };
});
