import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AuthError, type AuthErrorCode } from '../auth/errors.js';
import { PcoAuthError, PcoHttpError, PcoVersionUnsupportedError } from '../pco/http.js';
import { PcoNotConnectedError } from '../services.js';
import { SpotifyAuthBrokenError, SpotifyUnavailableError } from '../spotify/auth.js';
import { SpotifyApiError } from '../spotify/client.js';

/** An error with an HTTP status and a stable machine-readable code (plus optional extra fields). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const AUTH_STATUS: Record<AuthErrorCode, number> = {
  forbidden: 403,
  not_found: 404,
  invalid_invite: 400,
  invalid_email: 400,
  weak_password: 400,
  email_taken: 409,
  owner_exists: 403,
  wrong_password: 403,
  rate_limited: 429,
};

function body(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { code, error: message, ...extra };
}

/** Maps domain errors to JSON responses. Spotify/PCO connection problems never surface as 500. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ApiError) return reply.code(err.status).send(body(err.code, err.message, err.extra));
    if (err instanceof ZodError) {
      return reply.code(400).send(
        body('invalid_request', 'The request is invalid', {
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        }),
      );
    }
    if (err instanceof AuthError) return reply.code(AUTH_STATUS[err.code]).send(body(err.code, err.message));
    if (err instanceof SpotifyAuthBrokenError) {
      return reply.code(409).send(body('spotify_reconnect_required', 'Spotify needs to be reconnected'));
    }
    if (err instanceof SpotifyUnavailableError) {
      return reply
        .code(503)
        .send(body('spotify_unavailable', 'Spotify is unavailable; try again shortly', { retryAfterMs: err.retryAfterMs ?? null }));
    }
    if (err instanceof SpotifyApiError) {
      return reply.code(502).send(body('spotify_error', `Spotify refused the request (HTTP ${err.status})`, { status: err.status }));
    }
    if (err instanceof PcoNotConnectedError) {
      return reply.code(409).send(body('pco_not_connected', 'Planning Center is not connected'));
    }
    if (err instanceof PcoAuthError) {
      return reply.code(409).send(body('pco_reconnect_required', 'Planning Center rejected the stored credentials'));
    }
    if (err instanceof PcoVersionUnsupportedError) {
      return reply
        .code(502)
        .send(body('pco_version_unsupported', 'Planning Center no longer supports the API version this release uses; update the app'));
    }
    if (err instanceof PcoHttpError) {
      return reply.code(502).send(body('pco_unavailable', 'Planning Center is unavailable; try again shortly'));
    }
    if ((err as FastifyError).code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send(body('too_large', 'That file is too large'));
    }
    const status = (err as FastifyError).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send(body((err as FastifyError).code ?? 'bad_request', err.message));
    }
    req.log.error(err);
    return reply.code(500).send(body('internal_error', 'Something went wrong'));
  });
}
