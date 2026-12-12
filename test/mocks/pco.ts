import { http, HttpResponse, type HttpHandler } from 'msw';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import type { JsonApiResource } from '../../src/server/pco/http.js';

export const PCO_MOCK_BASE = 'https://api.planningcenteronline.com';

export interface PcoMockState {
  org: JsonApiResource;
  serviceTypes: JsonApiResource[];
  /** serviceTypeId -> plans */
  plans: Record<string, JsonApiResource[]>;
  /** planId -> plan times */
  planTimes: Record<string, JsonApiResource[]>;
  /** planId -> items (relationships point at songs/arrangements/keys) */
  items: Record<string, JsonApiResource[]>;
  songs: JsonApiResource[];
  /** songId -> arrangements */
  arrangements: Record<string, JsonApiResource[]>;
  keys: JsonApiResource[];
  attachments: {
    /** songId -> attachments */
    song: Record<string, JsonApiResource[]>;
    /** `${songId}/${arrangementId}` -> attachments */
    arrangement: Record<string, JsonApiResource[]>;
  };
  /** "Now" used for filter=future / filter=past. */
  now: Date;
  /** Requests that were not GET. Should always be empty. */
  violations: string[];
  /** Every GET request URL seen. */
  requests: string[];
  /** The X-PCO-API-Version header of every GET ('' when missing). */
  apiVersions: string[];
  /** Act as if Planning Center retired every version before this one (answers 400 unsupported_version_error). */
  minApiVersion: string | null;
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/pco');
const load = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;

export function fixtureState(): PcoMockState {
  return {
    org: load('organization.json'),
    serviceTypes: load('service_types.json'),
    plans: load('plans.json'),
    planTimes: load('plan_times.json'),
    items: load('items.json'),
    songs: load('songs.json'),
    arrangements: load('arrangements.json'),
    keys: load('keys.json'),
    attachments: load('attachments.json'),
    now: new Date('2025-12-10T12:00:00Z'),
    violations: [],
    requests: [],
    apiVersions: [],
    minApiVersion: null,
  };
}

const emptyState = (): PcoMockState => ({
  ...fixtureState(),
  serviceTypes: [],
  plans: {},
  planTimes: {},
  items: {},
  songs: [],
  arrangements: {},
  keys: [],
  attachments: { song: {}, arrangement: {} },
});

/** Paginate with PCO-style `per_page` / `offset`; links.next is absolute. */
function page(request: Request, all: JsonApiResource[]) {
  const url = new URL(request.url);
  const perPage = Number(url.searchParams.get('per_page') ?? 25);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const data = all.slice(offset, offset + perPage);
  const links: { self: string; next?: string } = { self: url.toString() };
  if (offset + perPage < all.length) {
    const next = new URL(url);
    next.searchParams.set('offset', String(offset + perPage));
    links.next = next.toString();
  }
  return { data, links, meta: { total_count: all.length, count: data.length } };
}

/** Registry of every mock instance, so test/setup.ts can fail any test that wrote to PCO. */
export const pcoMockRegistry: PcoMockState[] = [];

export function createPcoMock() {
  const state = fixtureState();
  pcoMockRegistry.push(state);

  // `violations` is never replaced: the global guard in test/setup.ts runs after per-file afterEach hooks
  // (vitest runs after-hooks in reverse), so a reset() there must not drop writes before the guard sees them.
  // Only the guard (or a test that provokes a violation on purpose) empties it.
  const keepViolations = <T extends Partial<PcoMockState>>(next: T) => ({ ...next, violations: state.violations });
  const reset = () => Object.assign(state, keepViolations(fixtureState()));
  /** Replace sections of the state. `seedPco({})` keeps fixtures; use `clearPco()` for blank. */
  const seedPco = (partial: Partial<PcoMockState>) => Object.assign(state, keepViolations(partial));
  const clearPco = () => Object.assign(state, keepViolations(emptyState()));

  const track = (request: Request) => state.requests.push(request.url);
  const doc = (body: object) => HttpResponse.json(body, { headers: { 'content-type': 'application/vnd.api+json' } });
  const notFound = () => HttpResponse.json({ errors: [{ status: '404', title: 'Not Found' }] }, { status: 404 });

  const handlers: HttpHandler[] = [
    // Runs first for every GET: records the requested API version and, when minApiVersion is set, answers like
    // Planning Center does for a retired version. Returning nothing passes the request on to the handlers below.
    http.get(/^https:\/\/api\.planningcenteronline\.com\//, ({ request }) => {
      const version = request.headers.get('x-pco-api-version') ?? '';
      state.apiVersions.push(version);
      if (state.minApiVersion !== null && version < state.minApiVersion) {
        return HttpResponse.json(
          { errors: [{ status: '400', code: 'unsupported_version_error', title: 'Unsupported Version' }] },
          { status: 400 },
        );
      }
      return undefined;
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2`, ({ request }) => {
      track(request);
      return doc({ data: state.org });
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/service_types`, ({ request }) => {
      track(request);
      return doc(page(request, state.serviceTypes));
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans`, ({ request, params }) => {
      track(request);
      const filter = new URL(request.url).searchParams.get('filter');
      let plans = [...(state.plans[String(params.stId)] ?? [])];
      const sortDate = (p: JsonApiResource) => new Date(String(p.attributes.sort_date)).getTime();
      const now = state.now.getTime();
      if (filter === 'future') plans = plans.filter((p) => sortDate(p) >= now).sort((a, b) => sortDate(a) - sortDate(b));
      else if (filter === 'past') plans = plans.filter((p) => sortDate(p) < now).sort((a, b) => sortDate(b) - sortDate(a));
      else if (filter === 'after' || filter === 'before') {
        const bound = new Date(String(new URL(request.url).searchParams.get(filter))).getTime();
        plans = plans.filter((p) => (filter === 'after' ? sortDate(p) >= bound : sortDate(p) <= bound));
        plans.sort((a, b) => sortDate(a) - sortDate(b));
      }
      else plans.sort((a, b) => sortDate(a) - sortDate(b));
      return doc(page(request, plans));
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans/:planId`, ({ request, params }) => {
      track(request);
      const plan = (state.plans[String(params.stId)] ?? []).find((p) => p.id === params.planId);
      return plan ? doc({ data: plan }) : notFound();
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans/:planId/plan_times`, ({ request, params }) => {
      track(request);
      return doc(page(request, state.planTimes[String(params.planId)] ?? []));
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans/:planId/items`, ({ request, params }) => {
      track(request);
      const items = state.items[String(params.planId)] ?? [];
      const body = page(request, items);
      const include = (new URL(request.url).searchParams.get('include') ?? '').split(',');
      const included: JsonApiResource[] = [];
      const seen = new Set<string>();
      const pools: Record<string, JsonApiResource[]> = {
        song: state.songs,
        arrangement: Object.values(state.arrangements).flat(),
        key: state.keys,
      };
      for (const item of body.data) {
        for (const rel of ['song', 'arrangement', 'key']) {
          if (!include.includes(rel)) continue;
          const ref = item.relationships?.[rel]?.data;
          if (!ref || Array.isArray(ref)) continue;
          const k = `${ref.type}:${ref.id}`;
          const found = pools[rel]?.find((r) => r.id === ref.id);
          if (found && !seen.has(k)) {
            seen.add(k);
            included.push(found);
          }
        }
      }
      return doc({ ...body, included });
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/songs/:songId/attachments`, ({ request, params }) => {
      track(request);
      return doc(page(request, state.attachments.song[String(params.songId)] ?? []));
    }),
    http.get(`${PCO_MOCK_BASE}/services/v2/songs/:songId/arrangements/:arrId/attachments`, ({ request, params }) => {
      track(request);
      return doc(page(request, state.attachments.arrangement[`${params.songId}/${params.arrId}`] ?? []));
    }),
    // The write guard: any non-GET to the PCO host is a bug. Record it and throw.
    // Matches any scheme/host ending in planningcenteronline.com.
    http.all(/^https?:\/\/([^/?#]*\.)?planningcenteronline\.com(:\d+)?(\/|\?|#|$)/i, ({ request }) => {
      if (request.method === 'GET') return notFound();
      const msg = `PCO write attempted: ${request.method} ${new URL(request.url).pathname}`;
      state.violations.push(msg);
      throw new Error(msg);
    }),
  ];

  /** Call in afterEach: fails the test if anything wrote to PCO (even if the app swallowed the error). */
  const assertNoWrites = () => {
    if (state.violations.length) throw new Error(state.violations.join('; '));
  };

  return { handlers, state, seedPco, clearPco, reset, assertNoWrites };
}
