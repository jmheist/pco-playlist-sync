import { renderPage } from './page.js';
import { computeStats, DAY } from './stats.js';
import { D1Store, type Store } from './store.js';
import { validateReport } from './validate.js';

export interface Env { DB: D1Database; STATS_PASSWORD: string }

const MAX_BODY = 8192;
const MIN_GAP_MS = 20 * 3_600_000;
const RETENTION_MS = 400 * DAY;
const USERNAME = 'jacob';

const text = (status: number, body = '', headers: Record<string, string> = {}) =>
  new Response(body || null, { status, headers: { 'cache-control': 'no-store', ...headers } });

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/** Constant-time comparison: both sides are hashed to equal length first. */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

async function authorized(req: Request, password: string): Promise<boolean> {
  if (!password) return false;
  const header = req.headers.get('authorization') ?? '';
  if (!header.startsWith('Basic ')) return false;
  let decoded: string;
  try { decoded = atob(header.slice(6).trim()); } catch { return false; }
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const userOk = await safeEqual(decoded.slice(0, i), USERNAME);
  const passOk = await safeEqual(decoded.slice(i + 1), password);
  return userOk && passOk;
}

async function receive(req: Request, store: Store, now: number): Promise<Response> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY) return text(413);
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) return text(413);

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return text(400); }
  const body = validateReport(json);
  if (!body) return text(400);

  // Only the validated body is stored: never request headers such as the sender's IP or country.
  // The rate-limit check and the insert are one atomic store call.
  const stored = await store.addIfNoneSince(
    { receivedAt: now, installId: body.installId, appVersion: body.appVersion, body },
    now - MIN_GAP_MS,
  );
  return text(stored ? 204 : 429);
}

export async function handle(req: Request, env: { STATS_PASSWORD: string }, store: Store, now: number): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === '/v1/report') {
    if (req.method !== 'POST') return text(405, '', { allow: 'POST' });
    return receive(req, store, now);
  }
  if (url.pathname === '/') {
    if (req.method !== 'GET') return text(405, '', { allow: 'GET' });
    if (!(await authorized(req, env.STATS_PASSWORD))) {
      return text(401, 'Authentication required', { 'www-authenticate': 'Basic realm="stats", charset="UTF-8"' });
    }
    const stats = computeStats(await store.installsSummary(), await store.since(now - 30 * DAY), now);
    return new Response(renderPage(stats), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
      },
    });
  }
  return text(404);
}

/** The daily cron: drop reports past the retention window. */
export async function runScheduled(store: Store, now: number): Promise<number> {
  return store.deleteBefore(now - RETENTION_MS);
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env, new D1Store(env.DB), Date.now());
  },
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await runScheduled(new D1Store(env.DB), Date.now());
  },
};
