import { HttpException } from '@nestjs/common';

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'access_denied';

/**
 * An error rendered in the RFC 6749 §5.2 / RFC 7591 §3.2.2 JSON shape:
 * `{ "error": "...", "error_description": "..." }`. `invalid_client` maps to
 * 401, everything else to 400.
 */
export class OAuthError extends HttpException {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
  ) {
    super(
      { error: code, error_description: description },
      code === 'invalid_client' ? 401 : 400,
    );
  }
}
