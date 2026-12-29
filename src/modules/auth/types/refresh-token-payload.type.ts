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
   *
   * Transition note: tokens minted before `clientAppId` (below) existed carry
   * `appAudience` with no `clientAppId`. `AuthService.refresh` treats that
   * combination as legacy and keeps re-stamping this stored value without
   * re-checking app access — those tokens age out naturally within the
   * refresh-token lifetime (7d) as users re-login and get `clientAppId`-bearing
   * tokens instead.
   */
  appAudience?: string;
  /**
   * The ClientApp a first-party login targeted (set whenever `login`/passkey
   * auth received a `clientAppId`, regardless of whether the app has a
   * dedicated audience). Carried so `AuthService.refresh` can re-run
   * `AppAccessService.hasAccess` and re-resolve the audience on every
   * rotation — a revoked grant or a changed/cleared audience is picked up
   * within one refresh instead of silently surviving for the token's whole
   * lifetime. Distinct from `oauth`, which is reserved for third-party
   * OAuth-issued families (those never carry `clientAppId`).
   */
  clientAppId?: string;
};
