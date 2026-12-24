import { normalizeResource, parseOAuthConfig } from './oauth.config';

describe('parseOAuthConfig', () => {
  const prod = { NODE_ENV: 'production' };

  it('disables the authorization server outside dev when AUTH_PUBLIC_URL is unset', () => {
    expect(parseOAuthConfig(prod).publicUrl).toBeNull();
  });

  it('defaults to localhost in development', () => {
    expect(parseOAuthConfig({ NODE_ENV: 'test', PORT: '4000' }).publicUrl).toBe(
      'http://localhost:4000',
    );
  });

  it('normalizes AUTH_PUBLIC_URL to its origin', () => {
    expect(
      parseOAuthConfig({
        ...prod,
        AUTH_PUBLIC_URL: 'https://auth.example.com/',
      }).publicUrl,
    ).toBe('https://auth.example.com');
  });

  it('rejects a plain-http public URL outside localhost', () => {
    expect(() =>
      parseOAuthConfig({ ...prod, AUTH_PUBLIC_URL: 'http://auth.example.com' }),
    ).toThrow('https');
  });

  it('rejects a public URL with a path', () => {
    expect(() =>
      parseOAuthConfig({
        ...prod,
        AUTH_PUBLIC_URL: 'https://auth.example.com/api',
      }),
    ).toThrow('origin');
  });

  it('parses OAUTH_RESOURCES and derives the default audience when there is one', () => {
    const config = parseOAuthConfig({
      ...prod,
      OAUTH_RESOURCES: '{"https://crm.example.com/mcp/": "crm-mcp"}',
    });
    expect(config.resources).toEqual({
      'https://crm.example.com/mcp': 'crm-mcp',
    });
    expect(config.defaultAudience).toBe('crm-mcp');
  });

  it('refuses to map a resource to the first-party audience', () => {
    expect(() =>
      parseOAuthConfig({
        ...prod,
        OAUTH_RESOURCES: '{"https://crm.example.com/mcp": "zerotrust-api"}',
      }),
    ).toThrow('reserved');
    expect(() =>
      parseOAuthConfig({ ...prod, OAUTH_DEFAULT_AUDIENCE: 'zerotrust-api' }),
    ).toThrow('first-party');
  });

  it('rejects malformed OAUTH_RESOURCES', () => {
    expect(() => parseOAuthConfig({ ...prod, OAUTH_RESOURCES: '[1]' })).toThrow(
      'JSON object',
    );
    expect(() =>
      parseOAuthConfig({ ...prod, OAUTH_RESOURCES: '{"not a uri": "x"}' }),
    ).toThrow('invalid resource');
  });

  it('parses the redirect allowlist and CORS origins, always keeping the Claude callbacks', () => {
    const config = parseOAuthConfig({
      ...prod,
      OAUTH_ALLOWED_REDIRECT_URIS:
        'https://claude.ai/api/mcp/auth_callback, http://localhost:6274/cb',
    });
    expect(config.allowedRedirectUris).toEqual([
      'https://claude.ai/api/mcp/auth_callback',
      'http://localhost:6274/cb',
      'https://claude.com/api/mcp/auth_callback',
    ]);
    expect(config.corsOrigins).toEqual([
      'https://claude.ai',
      'https://claude.com',
    ]);
  });

  it('merges the Claude MCP callbacks into a custom allowlist so the connector never breaks', () => {
    const config = parseOAuthConfig({
      ...prod,
      OAUTH_ALLOWED_REDIRECT_URIS: 'https://app.example.com/cb',
    });
    expect(config.allowedRedirectUris).toEqual([
      'https://app.example.com/cb',
      'https://claude.ai/api/mcp/auth_callback',
      'https://claude.com/api/mcp/auth_callback',
    ]);
  });

  it('leaves the allowlist null (scheme-only rules) when none is configured', () => {
    expect(parseOAuthConfig(prod).allowedRedirectUris).toBeNull();
  });
});

describe('normalizeResource', () => {
  it('canonicalizes host case and trailing slashes', () => {
    expect(normalizeResource('HTTPS://CRM.example.com/mcp/')).toBe(
      'https://crm.example.com/mcp',
    );
    expect(normalizeResource('https://crm.example.com/')).toBe(
      'https://crm.example.com',
    );
  });

  it('rejects fragments and non-http schemes', () => {
    expect(normalizeResource('https://crm.example.com/mcp#x')).toBeNull();
    expect(normalizeResource('urn:crm')).toBeNull();
  });
});
