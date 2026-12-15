import {
  computeS256Challenge,
  generateOpaqueToken,
  hashAuthorizationCode,
  isValidCodeChallenge,
  verifyPkceS256,
} from './oauth-crypto.util';

describe('PKCE S256', () => {
  // RFC 7636 Appendix B test vector.
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

  it('matches the RFC 7636 test vector', () => {
    expect(computeS256Challenge(verifier)).toBe(challenge);
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
  });

  it('rejects a wrong verifier', () => {
    expect(verifyPkceS256('x'.repeat(43), challenge)).toBe(false);
  });

  it('rejects malformed verifiers and challenges', () => {
    expect(verifyPkceS256('short', challenge)).toBe(false);
    expect(verifyPkceS256(verifier, 'plain-challenge')).toBe(false);
    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(isValidCodeChallenge(`${challenge}=`)).toBe(false);
  });
});

describe('opaque tokens', () => {
  it('generates distinct URL-safe tokens and hashes them to sha256 hex', () => {
    const a = generateOpaqueToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateOpaqueToken());
    expect(hashAuthorizationCode(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});
