export type AccessTokenPayload = {
  sub: string;
  tenantId: string;
  roles: string[];
  sessionId: string;
  actorType?: 'user' | 'service_account';
  /** Active ClientApp ids the user may access in this tenant (default-deny: []). */
  apps?: string[];
  clientAppId?: string;
  serviceAccountId?: string;
  environmentId?: string;
  scopes?: string[];
  /** OAuth client the token was issued to (authorization-code flow). */
  clientId?: string;
  type: 'access';
};
