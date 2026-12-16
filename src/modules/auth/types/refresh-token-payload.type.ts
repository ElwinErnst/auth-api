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
};
