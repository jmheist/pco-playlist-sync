import { createHash, randomBytes } from 'node:crypto';

/** 32 random bytes, base64url. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 hex. Tokens are high-entropy, so a fast unsalted hash is appropriate. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
