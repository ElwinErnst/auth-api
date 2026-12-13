describe('jwtConfig', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.AUTH_JWT_PRIVATE_KEY;
    delete process.env.AUTH_JWT_PUBLIC_KEY;
    delete process.env.AUTH_JWT_KID;
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  function loadConfig() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const jwtConfig = require('./jwt.config').default;
    return jwtConfig();
  }

  it('exposes the configured RS256 keys and kid when env vars are set', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_JWT_ACCESS_SECRET = 'prod-access-secret';
    process.env.AUTH_JWT_REFRESH_SECRET = 'prod-refresh-secret';
    process.env.AUTH_JWT_PRIVATE_KEY =
      '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----';
    process.env.AUTH_JWT_PUBLIC_KEY =
      '-----BEGIN PUBLIC KEY-----\nxyz\n-----END PUBLIC KEY-----';
    process.env.AUTH_JWT_KID = 'kid-123';

    const config = loadConfig();

    expect(config.privateKey).toBe(
      '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
    );
    expect(config.publicKey).toBe(
      '-----BEGIN PUBLIC KEY-----\nxyz\n-----END PUBLIC KEY-----',
    );
    expect(config.kid).toBe('kid-123');
  });

  it('generates a valid ephemeral RSA keypair and default kid in development when unset', () => {
    process.env.NODE_ENV = 'development';

    const config = loadConfig();

    expect(config.privateKey).toMatch(/-----BEGIN PRIVATE KEY-----/);
    expect(config.publicKey).toMatch(/-----BEGIN PUBLIC KEY-----/);
    expect(config.kid).toBe('dev');
  });

  it('generates a valid ephemeral RSA keypair and default kid in test when unset', () => {
    process.env.NODE_ENV = 'test';

    const config = loadConfig();

    expect(config.privateKey).toMatch(/-----BEGIN PRIVATE KEY-----/);
    expect(config.publicKey).toMatch(/-----BEGIN PUBLIC KEY-----/);
    expect(config.kid).toBe('dev');
  });

  it('memoizes the ephemeral keypair across multiple config reads within the same process', () => {
    process.env.NODE_ENV = 'development';

    const first = loadConfig();
    const second = loadConfig();

    expect(second.privateKey).toBe(first.privateKey);
    expect(second.publicKey).toBe(first.publicKey);
  });

  it('throws in production when the key env vars are unset', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_JWT_ACCESS_SECRET = 'prod-access-secret';
    process.env.AUTH_JWT_REFRESH_SECRET = 'prod-refresh-secret';

    expect(() => loadConfig()).toThrow();
  });
});
