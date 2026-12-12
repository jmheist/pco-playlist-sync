/**
 * Mock Planning Center + Spotify as real HTTP servers, for the Playwright end-to-end suite.
 *
 * It reuses the msw handlers and fixtures from test/mocks/{pco,spotify}.ts: each incoming request is rebuilt as a
 * Request for the real upstream URL (e.g. https://api.planningcenteronline.com/...) and run through the handlers
 * directly, so there is one implementation of the mock behaviour. Three listeners stand in for the three upstream
 * hosts (the app's PCO_BASE_URL must have no path prefix, so each host needs its own origin):
 *
 *   PCO            http://127.0.0.1:4101   (+ /__control/* for the tests)
 *   Spotify API    http://127.0.0.1:4102
 *   Spotify accts  http://127.0.0.1:4103   (/authorize redirects back with code + state; /api/token is msw's)
 *
 * Safety it enforces on top of the unit mocks (all recorded in `violations`, asserted by the specs after each test):
 *   - any non-GET request to the PCO mock;
 *   - any call to a Spotify endpoint removed in Feb 2026;
 *   - any playlist write that contains an explicit track.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { JsonApiResource } from '../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../src/shared/types.js';
import { E2E, MOCK_PORTS } from './e2e-constants.js';
import { createPcoMock, PCO_MOCK_BASE } from './pco.js';
import { createSpotifyMock, SPOTIFY_ACCOUNTS_BASE, SPOTIFY_API_BASE } from './spotify.js';

const DAY = 86_400_000;

const track = (id: string, name: string, artists: string[], explicit: boolean): SpotifyTrack => ({
  id,
  uri: `spotify:track:${id}`,
  name,
  artists,
  album: `${name} (album)`,
  albumArtUrl: null,
  durationMs: 200_000,
  explicit,
});

/** Spotify catalog: one clean song, one ambiguous song (two equally good clean versions), one only-explicit song. */
export const CATALOG: SpotifyTrack[] = [
  track('JoyClean0001', 'Joy to the World', ['Isaac Watts'], false),
  track('JoyExplicit01', 'Joy to the World', ['Isaac Watts'], true),
  track('HolyAlpha0001', 'Holy Spirit', ['Choir Alpha'], false),
  track('HolyBeta00001', 'Holy Spirit', ['Choir Beta'], false),
  track('DirtyExpl0001', 'Dirty Anthem', ['Explicit Band'], true),
];

const song = (id: string, title: string, author: string): JsonApiResource => ({
  type: 'Song',
  id,
  attributes: { title, author, ccli_number: null, admin: null, copyright: null },
});

const songItem = (id: string, sequence: number, songId: string, title: string): JsonApiResource => ({
  type: 'Item',
  id,
  attributes: { sequence, title, item_type: 'song' },
  relationships: { song: { data: { type: 'Song', id: songId } }, arrangement: { data: null }, key: { data: null } },
});


export function startMockServers(host = '127.0.0.1') {
  const pco = createPcoMock();
  const spotify = createSpotifyMock();
  /** Safety violations beyond what the msw mocks record themselves. */
  const violations: string[] = [];
  const authorizeRequests: string[] = [];
  let requestSeq = 0;

  /** Search that understands the app's real queries (`track:"X" artist:"Y"`, `"X"`) as well as plain text. */
  const searchHandler = http.get(`${SPOTIFY_API_BASE}/v1/search`, ({ request }) => {
    const early = spotify.gate(request) ?? spotify.unauthorized(request);
    if (early) return early;
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit') ?? 5);
    if (limit > 10) return HttpResponse.json({ error: { status: 400, message: 'Invalid limit' } }, { status: 400 });
    const q = url.searchParams.get('q') ?? '';
    const term = (/track:"([^"]+)"/.exec(q)?.[1] ?? /"([^"]+)"/.exec(q)?.[1] ?? q).toLowerCase();
    const hits = spotify.state.catalog.filter((t) => `${t.name} ${t.artists.join(' ')}`.toLowerCase().includes(term)).slice(0, limit);
    const items = hits.map((t) => ({
      type: 'track',
      id: t.id,
      uri: t.uri,
      name: t.name,
      duration_ms: t.durationMs,
      explicit: t.explicit,
      artists: t.artists.map((name) => ({ name })),
      album: { name: t.album, images: [] },
    }));
    return HttpResponse.json({ tracks: { items, total: items.length, limit } });
  });

  const handlers: Record<'pco' | 'spotifyApi' | 'spotifyAccounts', HttpHandler[]> = {
    pco: pco.handlers,
    spotifyApi: [searchHandler, ...spotify.handlers],
    spotifyAccounts: spotify.handlers,
  };

  function reset(): void {
    const now = new Date();
    pco.reset();
    const start = new Date(now.getTime() + 3 * DAY);
    const end = new Date(start.getTime() + 2 * 3_600_000);
    pco.seedPco({
      now,
      org: { type: 'Organization', id: '1', attributes: { name: E2E.orgName, time_zone: 'America/Chicago', date_format: '%m/%d/%Y' } },
      serviceTypes: [{ type: 'ServiceType', id: E2E.serviceTypeId, attributes: { name: E2E.serviceTypeName, sequence: 0, archived_at: null } }],
      plans: {
        [E2E.serviceTypeId]: [
          {
            type: 'Plan',
            id: E2E.planId,
            attributes: {
              title: 'E2E Sunday',
              dates: start.toDateString(),
              sort_date: start.toISOString(),
              last_time_at: end.toISOString(),
              items_count: 3,
              plan_times_count: 1,
            },
          },
        ],
      },
      planTimes: {
        [E2E.planId]: [
          { type: 'PlanTime', id: '7100', attributes: { name: 'Service', time_type: 'service', starts_at: start.toISOString(), ends_at: end.toISOString() } },
        ],
      },
      items: {
        [E2E.planId]: [
          songItem('9100', 1, '300', E2E.songs.clean),
          songItem('9101', 2, '301', E2E.songs.ambiguous),
          songItem('9102', 3, '302', E2E.songs.explicitOnly),
        ],
      },
      songs: [song('300', E2E.songs.clean, 'Isaac Watts'), song('301', E2E.songs.ambiguous, 'Chris Tomlin'), song('302', E2E.songs.explicitOnly, 'Explicit Band')],
      arrangements: { '300': [], '301': [], '302': [] },
      keys: [],
      attachments: { song: {}, arrangement: {} },
    });
    spotify.reset();
    spotify.seed({ catalog: CATALOG.map((t) => ({ ...t })) });
    violations.length = 0;
    authorizeRequests.length = 0;
  }
  reset();

  /** What the specs look at. */
  function snapshot() {
    const playlists = [...spotify.state.playlists].map(([id, p]) => ({
      id,
      name: p.name,
      public: p.public,
      trackUris: [...p.trackUris],
      tracks: p.trackUris.map((u) => spotify.state.catalog.find((t) => t.uri === u) ?? null),
    }));
    return {
      violations: [...pco.state.violations, ...spotify.state.violations, ...violations],
      pcoRequests: pco.state.requests.length,
      authorizeRequests: [...authorizeRequests],
      playlists,
      /** Spotify API writes (anything but GET), "METHOD path". */
      spotifyWrites: spotify.state.requests
        .filter((r) => !r.startsWith('GET '))
        .map((r) => {
          const [method, url] = r.split(' ') as [string, string];
          return `${method} ${new URL(url).pathname}`;
        }),
      tokenRequests: spotify.state.tokenRequests.length,
    };
  }

  const bodyOf = (req: IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  async function dispatch(role: keyof typeof handlers, upstreamBase: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const method = req.method ?? 'GET';
    const { pathname, search, searchParams } = new URL(req.url ?? '/', 'http://mock.local');

    // ---- control endpoints (PCO port only; never part of a real upstream) ----
    if (role === 'pco' && pathname.startsWith('/__control/')) {
      if (pathname === '/__control/state') return send(200, snapshot());
      if (pathname === '/__control/reset' && method === 'POST') {
        reset();
        return send(200, { ok: true });
      }
      // Simulates someone editing the playlist on Spotify (the next sync must put it back).
      if (pathname === '/__control/playlist-tracks' && method === 'POST') {
        const { id, trackUris } = JSON.parse((await bodyOf(req)).toString('utf8')) as { id: string; trackUris: string[] };
        const playlist = spotify.state.playlists.get(id);
        if (!playlist) return send(404, { error: 'no such playlist' });
        playlist.trackUris = [...trackUris];
        return send(200, { ok: true });
      }
      return send(404, { error: 'unknown control endpoint' });
    }

    // ---- safety checks that do not depend on the msw handlers ----
    const raw = method === 'GET' || method === 'HEAD' ? null : await bodyOf(req);
    if (role === 'pco' && method !== 'GET') {
      violations.push(`PCO write attempted: ${method} ${pathname}`);
      return send(405, { errors: [{ status: '405', title: 'Read-only mock' }] });
    }
    if (role === 'spotifyApi') {
      if (/^\/v1\/playlists\/[^/]+\/tracks$/.test(pathname) || /^\/v1\/users\/[^/]+\/playlists$/.test(pathname) || (method === 'GET' && pathname === '/v1/tracks')) {
        violations.push(`Removed Spotify endpoint called: ${method} ${pathname}`);
      }
      if ((method === 'PUT' || method === 'POST') && /^\/v1\/playlists\/[^/]+\/items$/.test(pathname)) {
        let uris: unknown;
        try {
          uris = (JSON.parse(raw?.toString('utf8') || '{}') as { uris?: unknown }).uris;
        } catch {
          uris = undefined;
        }
        const bad = (Array.isArray(uris) ? (uris as string[]) : []).filter((u) => {
          const t = spotify.state.catalog.find((c) => c.uri === u);
          return !t || t.explicit;
        });
        if (bad.length) {
          violations.push(`Playlist write with explicit or unknown track(s): ${bad.join(', ')}`);
          return send(400, { error: { status: 400, message: 'refused by mock: explicit or unknown track' } });
        }
      }
    }
    if (role === 'spotifyAccounts' && method === 'GET' && pathname === '/authorize') {
      const redirect = searchParams.get('redirect_uri');
      const state = searchParams.get('state');
      if (!redirect || !state || !searchParams.get('client_id') || !searchParams.get('code_challenge')) {
        return send(400, { error: 'invalid_request' });
      }
      authorizeRequests.push(search);
      const back = new URL(redirect);
      back.searchParams.set('code', `mock-code-${++requestSeq}`);
      back.searchParams.set('state', state);
      res.writeHead(302, { location: back.toString() });
      return void res.end();
    }

    // ---- run the msw handlers against the real upstream URL ----
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== 'host') headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const request = new Request(`${upstreamBase}${pathname}${search}`, { method, headers, ...(raw ? { body: new Uint8Array(raw) } : {}) });
    try {
      for (const handler of handlers[role]) {
        const result = await handler.run({ request, requestId: String(++requestSeq) });
        if (result?.response) {
          const out = result.response;
          res.writeHead(out.status, Object.fromEntries(out.headers));
          return void res.end(Buffer.from(await out.arrayBuffer()));
        }
      }
      return send(404, { error: 'no mock handler', path: pathname });
    } catch (e) {
      return send(500, { error: e instanceof Error ? e.message : String(e) });
    }
  }

  const listen = (port: number, role: keyof typeof handlers, upstream: string): Promise<Server> =>
    new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        dispatch(role, upstream, req, res).catch((e: unknown) => {
          res.writeHead(500);
          res.end(String(e));
        });
      });
      server.once('error', reject);
      server.listen(port, host, () => resolve(server));
    });

  return Promise.all([
    listen(MOCK_PORTS.pco, 'pco', PCO_MOCK_BASE),
    listen(MOCK_PORTS.spotifyApi, 'spotifyApi', SPOTIFY_API_BASE),
    listen(MOCK_PORTS.spotifyAccounts, 'spotifyAccounts', SPOTIFY_ACCOUNTS_BASE),
  ]).then((servers) => ({
    reset,
    snapshot,
    close: () => Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))).then(() => undefined),
  }));
}

// Entry point when run directly (`tsx test/mocks/server.ts`, started by playwright.config.ts).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const running = await startMockServers();
  console.log(`Mock PCO/Spotify servers listening on ${Object.values(MOCK_PORTS).join(', ')}`);
  const stop = () => void running.close().then(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
