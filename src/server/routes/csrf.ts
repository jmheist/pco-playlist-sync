import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Backup-file uploads send raw bytes. The Origin check below still applies, and octet-stream needs a CORS preflight. */
const RAW_UPLOAD_PATHS = new Set(['/api/backups/upload', '/api/setup/restore']);

/** host[:port] with the scheme's default port dropped, lower-cased. */
function normalHost(host: string, scheme: string): string {
  const h = host.toLowerCase();
  const def = scheme === 'https' ? ':443' : ':80';
  return h.endsWith(def) ? h.slice(0, -def.length) : h;
}

function hasBody(req: FastifyRequest): boolean {
  const len = req.headers['content-length'];
  return (len !== undefined && Number(len) > 0) || req.headers['transfer-encoding'] !== undefined;
}

function originAllowed(req: FastifyRequest, config: Config, origin: string): boolean {
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false; // includes Origin: null
  }
  const scheme = o.protocol.replace(':', '');
  const oh = normalHost(o.host, scheme);
  if (oh === normalHost(req.host, scheme)) return true;
  if (config.publicUrl) {
    try {
      return new URL(config.publicUrl).origin === o.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * CSRF hardening for /api writes (the session cookie is SameSite=Lax, this adds belt and braces):
 * - a body must be JSON (blocks cross-site form / text posts that need no preflight) → else 415;
 * - a present Origin must be this app → else 403. API-key requests without a cookie skip the Origin check.
 */
export function registerCsrfGuard(app: FastifyInstance, config: Config): void {
  app.addHook('onRequest', async (req, reply) => {
    if (!MUTATING.has(req.method) || !req.url.startsWith('/api/')) return;
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const rawUpload = type === 'application/octet-stream' && RAW_UPLOAD_PATHS.has(req.url.split('?')[0]!);
    if (hasBody(req) && type !== 'application/json' && !rawUpload) {
      return reply.code(415).send({ code: 'unsupported_media_type', error: 'Send JSON (Content-Type: application/json)' });
    }
    const origin = req.headers.origin;
    const apiKeyOnly = req.headers['x-api-key'] !== undefined && !req.headers.cookie;
    if (origin !== undefined && !apiKeyOnly && !originAllowed(req, config, origin)) {
      return reply.code(403).send({ code: 'bad_origin', error: 'Cross-origin request refused' });
    }
  });
}
