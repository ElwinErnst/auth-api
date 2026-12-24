import type { User } from '../users/entities/user.entity';

/**
 * OIDC profile claims emitted in a user access token so consumers can resolve a
 * `sub` to a human-readable identity without a directory round-trip.
 */
export type ProfileClaims = { name: string; email: string };

/**
 * Display name for the `name` claim. Combines first and last name when present,
 * falling back to the email so the (required) claim is never empty/ambiguous for
 * a user with no name on file.
 */
export function deriveDisplayName(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
  email: string,
): string {
  const full = [firstName, lastName]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
    .trim();
  return full || email;
}

export function buildProfileClaims(
  user: Pick<User, 'firstName' | 'lastName' | 'email'>,
): ProfileClaims {
  return {
    name: deriveDisplayName(user.firstName, user.lastName, user.email),
    email: user.email,
  };
}
