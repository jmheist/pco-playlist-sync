import type { FastifyRequest, FastifyServerOptions } from 'fastify';

/** Query parameters whose values never reach the logs (OAuth code/state, keys, passwords, tokens). */
const SENSITIVE_PARAMS = new Set([
  'code',
  'state',
  'key',
  'api_key',
  'apikey',
  'password',
  'token',
  'secret',
  'client_secret',
  'access_token',
  'refresh_token',
]);
const REDACTED = '[redacted]';

/** The URL as it may be logged: sensitive query values and invite tokens in the path replaced. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  const path = (q < 0 ? url : url.slice(0, q)).replace(/^(\/api\/invites\/)[^/]+/, `$1${REDACTED}`);
  if (q < 0) return path;
  const params = new URLSearchParams(url.slice(q + 1));
  let changed = false;
  for (const k of new Set(params.keys())) {
    if (SENSITIVE_PARAMS.has(k.toLowerCase())) {
      params.set(k, REDACTED);
      changed = true;
    }
  }
  return `${path}?${changed ? params.toString() : url.slice(q + 1)}`;
}

/** Fields redacted wherever they appear in a log object (bodies and headers are not logged by default anyway). */
const REDACT_PATHS = [
  'password',
  'key',
  'secret',
  '*.password',
  '*.key',
  '*.secret',
  '*.clientSecret',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers.authorization',
];

/** A pino destination (tests pass a collecting stream). */
export interface LogStream {
  write(msg: string): void;
}

export function loggerOptions(level: string, stream?: LogStream): FastifyServerOptions['logger'] {
  if (level === 'silent') return false;
  return {
    level,
    ...(stream ? { stream } : {}),
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    serializers: {
      req: (req: FastifyRequest) => ({
        method: req.method,
        url: redactUrl(req.url),
        host: req.host,
        remoteAddress: req.ip,
        remotePort: req.socket?.remotePort,
      }),
    },
  };
}
