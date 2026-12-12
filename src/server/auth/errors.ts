export type AuthErrorCode =
  | 'forbidden'
  | 'not_found'
  | 'invalid_invite'
  | 'invalid_email'
  | 'weak_password'
  | 'email_taken'
  | 'owner_exists'
  | 'wrong_password'
  | 'rate_limited';

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
