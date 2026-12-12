import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const isApi = (path: string) => path === '/api' || path.startsWith('/api/');
const pathOf = (req: FastifyRequest) => req.url.split('?')[0]!;

function apiNotFound(reply: FastifyReply) {
  return reply.code(404).send({ code: 'not_found', error: 'Not found' });
}

/** True if any decoded path segment starts with '.' (dotfiles, '..'); undecodable paths count too. */
function hasDotSegment(urlPath: string): boolean {
  try {
    return decodeURIComponent(urlPath).split(/[/\\]/).some((seg) => seg.startsWith('.'));
  } catch {
    return true;
  }
}

/**
 * A file under `root` (a real path) for the URL path, or null: also for dotfiles/dot-folders and for anything whose
 * real path (after symlinks) is outside `root`.
 */
function fileFor(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (hasDotSegment(urlPath)) return null; // dotfiles, and every '..'
  const segments = decoded.split('/').filter(Boolean);
  const within = (p: string) => p === root || p.startsWith(root + sep);
  const full = resolve(root, ...segments);
  if (!within(full)) return null;
  try {
    const real = realpathSync(full);
    return within(real) && statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function sendFile(reply: FastifyReply, file: string, cacheControl: string) {
  return reply
    .type(TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
    .header('cache-control', cacheControl)
    .header('x-content-type-options', 'nosniff')
    .send(createReadStream(file));
}

/**
 * Serves the built web UI from `webDir` for GET/HEAD outside /api: real files as-is (hashed /assets/ cached for a
 * year), other paths without a file extension get index.html (client-side routes). Server routes such as
 * /callback are registered routes and win over this not-found fallback. A missing `webDir` (dev, tests) only
 * means app paths answer 404.
 */
export function registerStaticUi(app: FastifyInstance, webDir: string | null): void {
  const root = webDir && existsSync(webDir) ? realpathSync(webDir) : null;
  const index = root ? resolve(root, 'index.html') : null;
  app.setNotFoundHandler(async (req, reply) => {
    const path = pathOf(req);
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isApi(path) || !root) return apiNotFound(reply);
    const file = fileFor(root, path);
    if (file) {
      const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      return sendFile(reply, file, cache);
    }
    // A missing asset (has an extension), a dot-path or a traversal attempt is a real 404; anything else is a
    // client-side route.
    if (extname(path) !== '' || hasDotSegment(path) || !index || !existsSync(index)) return apiNotFound(reply);
    return sendFile(reply, index, 'no-cache');
  });
}

const RECOVERY_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PCO Playlist Sync: recovery mode</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; color: #1d1d1f; }
  code { background: #f2f2f2; padding: 0.1rem 0.3rem; border-radius: 4px; }
  h1 { font-size: 1.5rem; }
</style>
</head>
<body>
<h1>This database belongs to a newer version</h1>
<p>The data was last used by a newer version of PCO Playlist Sync that changed it in a way this version cannot
read. Your data has not been migrated or downgraded; this version only reads it (signing in below records a
session).</p>
<p>Either start the newer version again, or restore the backup taken before that upgrade. Restoring loses any
changes made since that backup.</p>
<ul>
  <li>From the command line (always works, and the only way if no users exist yet):
  <code>docker exec &lt;container&gt; pps list-backups</code>, stop the app, then
  <code>pps restore-backup &lt;file&gt;</code>.</li>
  <li>Or the owner can list and restore backups with <code>GET /api/backups</code> and
  <code>POST /api/backups/&lt;file&gt;/restore</code> (sign in first with <code>POST /api/auth/login</code>).</li>
</ul>
</body>
</html>
`;

/** Recovery mode: every non-API GET shows the static recovery page (503); unknown /api paths are 404. */
export function registerRecoveryPage(app: FastifyInstance): void {
  app.setNotFoundHandler(async (req, reply) => {
    const path = pathOf(req);
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isApi(path)) return apiNotFound(reply);
    return reply.code(503).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(RECOVERY_PAGE);
  });
}
