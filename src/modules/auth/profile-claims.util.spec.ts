import { buildProfileClaims, deriveDisplayName } from './profile-claims.util';

describe('deriveDisplayName', () => {
  it('joins first and last name', () => {
    expect(deriveDisplayName('Ada', 'Lovelace', 'ada@example.com')).toBe(
      'Ada Lovelace',
    );
  });

  it('uses whichever name part is present', () => {
    expect(deriveDisplayName('Ada', null, 'ada@example.com')).toBe('Ada');
    expect(deriveDisplayName(null, 'Lovelace', 'ada@example.com')).toBe(
      'Lovelace',
    );
  });

  it('falls back to the email when no name is on file', () => {
    expect(deriveDisplayName(null, null, 'ada@example.com')).toBe(
      'ada@example.com',
    );
    expect(deriveDisplayName('', '  ', 'ada@example.com')).toBe(
      'ada@example.com',
    );
  });
});

describe('buildProfileClaims', () => {
  it('returns the display name and email', () => {
    expect(
      buildProfileClaims({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      }),
    ).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' });
  });
});
