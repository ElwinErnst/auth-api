export type AccessTokenPayload = {
  sub: string;
  tenantId: string;
  roles: string[];
  sessionId: string;
  actorType?: 'user' | 'service_account';
  /** OIDC profile display name (user tokens only). */
  name?: string;
  /** OIDC email claim (user tokens only). */
  email?: string;
  clientAppId?: string;
  serviceAccountId?: string;
  environmentId?: string;
  scopes?: string[];
  /** OAuth client the token was issued to (authorization-code flow). */
  clientId?: string;
  type: 'access';
};
