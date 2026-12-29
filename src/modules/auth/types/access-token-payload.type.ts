export type AccessTokenPayload = {
  sub: string;
  tenantId: string;
  roles: string[];
  sessionId: string;
  actorType?: 'user' | 'service_account';
  clientAppId?: string;
  serviceAccountId?: string;
  environmentId?: string;
  scopes?: string[];
  /** OAuth client the token was issued to (authorization-code flow). */
  clientId?: string;
  type: 'access';
  /** Standard JWT audience claim, populated by jsonwebtoken on verify. */
  aud?: string | string[];
};
