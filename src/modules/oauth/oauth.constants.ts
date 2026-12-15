/**
 * Audit events must belong to a tenant chain. Client registration happens
 * before any user or tenant is involved, so it is recorded in a dedicated
 * platform-level chain keyed by the nil UUID.
 */
export const PLATFORM_AUDIT_TENANT_ID = '00000000-0000-0000-0000-000000000000';

export const OAUTH_SUPPORTED_GRANT_TYPES = [
  'authorization_code',
  'refresh_token',
] as const;

/** Routes served outside the global `/api` prefix (RFC 8414 well-known). */
export const OAUTH_GLOBAL_PREFIX_EXCLUDES = [
  '.well-known/oauth-authorization-server',
];

export const OAUTH_CSRF_COOKIE = 'oauth_csrf';
