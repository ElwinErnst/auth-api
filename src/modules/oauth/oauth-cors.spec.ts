import { buildCorsOptionsDelegate } from './oauth-cors';

function resolve(
  delegate: ReturnType<typeof buildCorsOptionsDelegate>,
  path: string,
  origin?: string,
) {
  let result: unknown;
  delegate({ path, headers: { origin } }, (_err, options) => {
    result = options;
  });
  return result as { origin: unknown; credentials: boolean };
}

describe('buildCorsOptionsDelegate', () => {
  const oauthOrigins = ['https://claude.ai'];

  it('allows claude.ai on the token and metadata endpoints without credentials', () => {
    const delegate = buildCorsOptionsDelegate(
      ['https://app.example.com'],
      oauthOrigins,
    );

    for (const path of [
      '/api/oauth/token',
      '/.well-known/oauth-authorization-server',
    ]) {
      expect(resolve(delegate, path, 'https://claude.ai')).toEqual(
        expect.objectContaining({
          origin: 'https://claude.ai',
          credentials: false,
        }),
      );
    }
  });

  it('does not open other routes to claude.ai', () => {
    const delegate = buildCorsOptionsDelegate(
      ['https://app.example.com'],
      oauthOrigins,
    );

    expect(resolve(delegate, '/api/auth/login', 'https://claude.ai')).toEqual({
      origin: ['https://app.example.com'],
      credentials: true,
    });
    expect(
      resolve(delegate, '/api/oauth/authorize', 'https://claude.ai').origin,
    ).toEqual(['https://app.example.com']);
  });

  it('keeps the previous reflect-any behavior when no global allowlist is set', () => {
    const delegate = buildCorsOptionsDelegate(null, oauthOrigins);

    expect(resolve(delegate, '/api/auth/login', 'https://x.test')).toEqual({
      origin: true,
      credentials: true,
    });
  });
});
