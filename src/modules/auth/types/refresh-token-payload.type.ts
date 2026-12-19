/**
 * Present only on refresh tokens minted through the OAuth authorization
 * server: rotations re-issue access tokens for the same client, audience and
 * issuer instead of falling back to the first-party defaults.
 */
export type RefreshTokenOAuthClaims = {
  clientId: string;
  audience: string;
  issuer: string;
  scope: string | null;
};

export type RefreshTokenPayload = {
  sub: string;
  sid: string;
  tid: string;
  type: 'refresh';
  oauth?: RefreshTokenOAuthClaims;
  /**
   * First-party per-app access-token audience (set when the login targeted a
   * ClientApp with its own audience). Carried so a refresh re-stamps the same
   * audience instead of reverting to the shared default. Distinct from `oauth`,
   * which is reserved for third-party OAuth-issued families.
   */
  appAudience?: string;
};
