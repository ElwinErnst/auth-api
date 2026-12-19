export type JwtConfig = {
  issuer: string;
  /** Default audience stamped on first-party access tokens. */
  audience: string;
  /**
   * Every first-party audience auth-api accepts when verifying its own access
   * tokens: the default plus any per-app audiences (`AUTH_JWT_ADDITIONAL_AUDIENCES`).
   * Lets app-scoped tokens still call auth-api endpoints (e.g. `/me`).
   */
  acceptedAudiences: string[];
  accessSecret: string;
  refreshSecret: string;
  accessExpiresIn: string;
  refreshExpiresIn: string;
  privateKey: string;
  publicKey: string;
  kid: string;
};
