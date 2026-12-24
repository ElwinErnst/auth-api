import { registerAs } from '@nestjs/config';

export const OAUTH_CLAUDE_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

export const OAUTH_DEFAULT_CORS_ORIGINS = [
  'https://claude.ai',
  'https://claude.com',
];

export type OAuthConfig = {
  /** Public base URL (scheme + host [+ port]); `null` disables the OAuth AS. */
  publicUrl: string | null;
  /** RFC 8707 resource indicator (normalized) -> access-token audience. */
  resources: Record<string, string>;
  /** Audience used when a request carries no `resource`. */
  defaultAudience: string | null;
  /** Exact redirect URIs accepted at registration; `null` = scheme rules only. */
  allowedRedirectUris: string[] | null;
  /** Browser origins allowed by CORS on the token/metadata endpoints. */
  corsOrigins: string[];
  /** Authorization-code lifetime. */
  codeTtlSeconds: number;
};

type Env = Record<string, string | undefined>;

function isDevRuntime(env: Env): boolean {
  const runtime = env.NODE_ENV ?? 'development';
  return runtime === 'development' || runtime === 'test';
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Canonical form of a resource indicator: no fragment, no trailing slash, and
 * the scheme/host lower-cased by the URL parser. Returns `null` when the value
 * is not an absolute http(s) URI (RFC 8707 §2).
 */
export function normalizeResource(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hash) return null;
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}${url.search}`;
}

function parsePublicUrl(env: Env): string | null {
  const raw = env.AUTH_PUBLIC_URL?.trim();
  if (!raw) {
    return isDevRuntime(env) ? `http://localhost:${env.PORT ?? '3001'}` : null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('AUTH_PUBLIC_URL must be an absolute URL');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      'AUTH_PUBLIC_URL must be an origin without path, query or fragment',
    );
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error('AUTH_PUBLIC_URL must use https (http only for localhost)');
  }
  return url.origin;
}

function parseResources(
  env: Env,
  firstPartyAudience: string,
): Record<string, string> {
  const raw = env.OAUTH_RESOURCES?.trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('OAUTH_RESOURCES must be a JSON object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OAUTH_RESOURCES must be a JSON object');
  }

  const resources: Record<string, string> = {};
  for (const [resource, audience] of Object.entries(parsed)) {
    const normalized = normalizeResource(resource);
    if (!normalized) {
      throw new Error(`OAUTH_RESOURCES: invalid resource URI "${resource}"`);
    }
    if (typeof audience !== 'string' || !audience.trim()) {
      throw new Error(`OAUTH_RESOURCES: invalid audience for "${resource}"`);
    }
    if (audience.trim() === firstPartyAudience) {
      throw new Error(
        `OAUTH_RESOURCES: audience "${firstPartyAudience}" is reserved for first-party tokens`,
      );
    }
    resources[normalized] = audience.trim();
  }
  return resources;
}

export function parseOAuthConfig(env: Env): OAuthConfig {
  const firstPartyAudience = env.AUTH_JWT_AUDIENCE ?? 'zerotrust-api';
  const resources = parseResources(env, firstPartyAudience);

  const audiences = [...new Set(Object.values(resources))];
  const defaultAudience =
    env.OAUTH_DEFAULT_AUDIENCE?.trim() ||
    (audiences.length === 1 ? audiences[0] : null);
  if (defaultAudience === firstPartyAudience) {
    throw new Error(
      `OAUTH_DEFAULT_AUDIENCE cannot be the first-party audience "${firstPartyAudience}"`,
    );
  }

  const configuredRedirectUris = splitList(env.OAUTH_ALLOWED_REDIRECT_URIS);
  const corsOrigins = splitList(env.OAUTH_CORS_ORIGINS);

  // The Claude MCP auth callbacks must always be accepted so the connector
  // keeps working even when a custom allowlist is configured. When no allowlist
  // is set we keep `null` (scheme-only rules), which already permits them.
  const allowedRedirectUris =
    configuredRedirectUris.length > 0
      ? [...new Set([...configuredRedirectUris, ...OAUTH_CLAUDE_REDIRECT_URIS])]
      : null;

  return {
    publicUrl: parsePublicUrl(env),
    resources,
    defaultAudience,
    allowedRedirectUris,
    corsOrigins:
      corsOrigins.length > 0 ? corsOrigins : OAUTH_DEFAULT_CORS_ORIGINS,
    codeTtlSeconds: 60,
  };
}

export default registerAs('oauth', () => parseOAuthConfig(process.env));
