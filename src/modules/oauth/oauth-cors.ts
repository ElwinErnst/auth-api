import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

type CorsRequest = {
  path?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
};

type CorsCallback = (err: Error | null, options: CorsOptions) => void;

// Only the endpoints a browser-based OAuth client could call cross-origin.
const OAUTH_CORS_PATHS = [
  '/api/oauth/token',
  '/.well-known/oauth-authorization-server',
];

/**
 * Builds the per-request CORS delegate. Every route keeps the existing
 * global behavior (`globalOrigins`, or reflect-any when unset); the OAuth
 * token and metadata endpoints additionally accept `oauthOrigins`
 * (claude.ai by default) without credentials.
 */
export function buildCorsOptionsDelegate(
  globalOrigins: string[] | null,
  oauthOrigins: string[],
) {
  const globalOptions: CorsOptions = {
    origin: globalOrigins && globalOrigins.length > 0 ? globalOrigins : true,
    credentials: true,
  };

  return (req: CorsRequest, callback: CorsCallback): void => {
    const path = (req.path ?? req.url ?? '').split('?')[0];
    const origin = req.headers.origin;
    if (
      OAUTH_CORS_PATHS.includes(path) &&
      typeof origin === 'string' &&
      oauthOrigins.includes(origin)
    ) {
      callback(null, {
        origin,
        credentials: false,
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: [
          'Content-Type',
          'Authorization',
          'MCP-Protocol-Version',
        ],
      });
      return;
    }
    callback(null, globalOptions);
  };
}
