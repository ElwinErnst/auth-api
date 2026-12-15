import { createHash, randomBytes, timingSafeEqual } from 'crypto';

const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

/** A S256 challenge is the base64url (unpadded) SHA-256: exactly 43 chars. */
export function isValidCodeChallenge(value: string): boolean {
  return CODE_CHALLENGE_RE.test(value);
}

/** RFC 7636 §4.1: 43-128 chars from the unreserved set. */
export function isValidCodeVerifier(value: string): boolean {
  return CODE_VERIFIER_RE.test(value);
}

export function computeS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!isValidCodeVerifier(verifier) || !isValidCodeChallenge(challenge)) {
    return false;
  }
  return constantTimeEqual(computeS256Challenge(verifier), challenge);
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 256-bit random, URL-safe token (authorization codes, CSRF tokens). */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Authorization codes are stored only as their SHA-256 hex digest. */
export function hashAuthorizationCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}
