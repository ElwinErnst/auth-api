import type { TenantMembership } from '../../memberships/entities/tenant-membership.entity';
import type { Tenant } from '../../tenants/entities/tenant.entity';
import type { User } from '../../users/entities/user.entity';
import type { TokenPair } from './token-pair.type';

export type AuthContext = {
  userAgent?: string | null;
  ip?: string | null;
};

export type AuthenticatedPrincipal = {
  user: User;
  membership: TenantMembership;
  tenant: Tenant;
};

export type IssueSessionParams = {
  userId: string;
  tenantId: string;
  role: string;
  ctx?: AuthContext;
  loginKind: 'password' | 'passkey';
  /** Access-token audience. Defaults to the configured `AUTH_JWT_AUDIENCE`. */
  audience?: string;
  /** Access-token issuer. Defaults to the configured `AUTH_JWT_ISSUER`. */
  issuer?: string;
  /** OAuth client the tokens are issued to (adds `clientId` to the token). */
  clientId?: string;
  /** Space-delimited OAuth scope granted to the client. */
  scope?: string | null;
  /**
   * The ClientApp a first-party login targeted. Carried on the refresh token
   * so a later refresh can re-check app access and re-resolve the audience.
   */
  clientAppId?: string;
  /** Audit action to record. Defaults to `AUTH_LOGIN`. */
  auditAction?: string;
  auditDetail?: Record<string, unknown>;
};

export type IssuedSession = {
  tokenPair: TokenPair;
  sessionId: string;
};
