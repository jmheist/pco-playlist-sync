import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import {
  createGuardedFetch,
  retryDelayMs,
  createPcoHttp,
  PcoAuthError,
  PcoHttpError,
  PcoRateLimitError,
  PcoWriteRefusedError,
  PcoVersionUnsupportedError,
  PCO_API_VERSION,
  PCO_TOKEN_PAGE_URL,
  PCO_USER_AGENT,
} from '../../../src/server/pco/http.js';

const BASE = 'https://api.planningcenteronline.com';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());

const creds = { appId: 'app-id-xyz', secret: 'sekret-abc' };

describe('PCO_TOKEN_PAGE_URL', () => {
  it('is Planning Center’s Personal Access Token page', () => {
    expect(PCO_TOKEN_PAGE_URL).toBe('https://api.planningcenteronline.com/oauth/applications');
  });
});

describe('createPcoHttp', () => {
  it('sends Basic auth and query params', async () => {
    let auth = '';
    let url = '';
    server.use(
      http.get(`${BASE}/services/v2/service_types`, ({ request }) => {
        auth = request.headers.get('authorization') ?? '';
        url = request.url;
        return HttpResponse.json({ data: [] });
      }),
    );
    await createPcoHttp(creds).get('/services/v2/service_types', { per_page: '5' });
    expect(auth).toBe('Basic ' + Buffer.from('app-id-xyz:sekret-abc').toString('base64'));
    expect(new URL(url).searchParams.get('per_page')).toBe('5');
  });

  it('getAll follows links.next across 3 pages', async () => {
    server.use(
      http.get(`${BASE}/services/v2/songs`, ({ request }) => {
        const page = new URL(request.url).searchParams.get('page') ?? '1';
        const n = Number(page);
        return HttpResponse.json({
          data: [{ id: String(n) }],
          links: n < 3 ? { next: `${BASE}/services/v2/songs?page=${n + 1}` } : {},
        });
      }),
    );
    const all = await createPcoHttp(creds).getAll<{ id: string }>('/services/v2/songs');
    expect(all.map((d) => d.id)).toEqual(['1', '2', '3']);
  });

  it('retries 429 honouring Retry-After (fake timers)', async () => {
    vi.useFakeTimers();
    let calls = 0;
    server.use(
      http.get(`${BASE}/services/v2/x`, () => {
        calls++;
        if (calls === 1) return new HttpResponse(null, { status: 429, headers: { 'Retry-After': '1' } });
        return HttpResponse.json({ data: { id: 'ok' } });
      }),
    );
    const p = createPcoHttp(creds).get<{ id: string }>('/services/v2/x');
    await vi.advanceTimersByTimeAsync(1000);
    const doc = await p;
    expect(doc.data.id).toBe('ok');
    expect(calls).toBe(2);
  });

  it('throws PcoRateLimitError after 3 retries', async () => {
    vi.useFakeTimers();
    let calls = 0;
    server.use(
      http.get(`${BASE}/services/v2/x`, () => {
        calls++;
        return new HttpResponse(null, { status: 429, headers: { 'Retry-After': '1' } });
      }),
    );
    const p = createPcoHttp(creds).get('/services/v2/x');
    const assertion = expect(p).rejects.toBeInstanceOf(PcoRateLimitError);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(calls).toBe(4);
  });

  it('401 throws PcoAuthError without leaking credentials', async () => {
    server.use(http.get(`${BASE}/services/v2/x`, () => new HttpResponse(null, { status: 401 })));
    const err = await createPcoHttp(creds).get('/services/v2/x').catch((e) => e);
    expect(err).toBeInstanceOf(PcoAuthError);
    expect(String(err.message)).not.toContain('sekret-abc');
    expect(String(err.message)).not.toContain('app-id-xyz');
  });

  it('pins the API version and identifies the app on every request', async () => {
    const seen: { version: string | null; agent: string | null }[] = [];
    server.use(
      http.get(`${BASE}/services/v2/x`, ({ request }) => {
        seen.push({ version: request.headers.get('x-pco-api-version'), agent: request.headers.get('user-agent') });
        return HttpResponse.json({ data: [] });
      }),
    );
    await createPcoHttp(creds).get('/services/v2/x');
    expect(seen).toEqual([{ version: '2018-11-01', agent: PCO_USER_AGENT }]);
    expect(PCO_API_VERSION).toBe('2018-11-01');
    expect(PCO_USER_AGENT).toMatch(/^PCO Playlist Sync \(https:\/\/github\.com\//);
  });

  it('400 unsupported_version_error throws PcoVersionUnsupportedError (a PcoHttpError, not an auth error)', async () => {
    server.use(
      http.get(`${BASE}/services/v2/x`, () =>
        HttpResponse.json({ errors: [{ status: '400', code: 'unsupported_version_error', title: 'Unsupported Version' }] }, { status: 400 }),
      ),
    );
    const err = await createPcoHttp(creds).get('/services/v2/x').catch((e) => e);
    expect(err).toBeInstanceOf(PcoVersionUnsupportedError);
    expect(err).toBeInstanceOf(PcoHttpError);
    expect(err).not.toBeInstanceOf(PcoAuthError);
    expect(err.message).toContain('2018-11-01');
    expect(err.message).toContain('Update PCO Playlist Sync');
  });

  it('any other 400 stays a plain PcoHttpError, even with an unreadable body', async () => {
    for (const res of [
      () => HttpResponse.json({ errors: [{ code: 'something_else' }] }, { status: 400 }),
      () => new HttpResponse('not json', { status: 400 }),
    ]) {
      server.use(http.get(`${BASE}/services/v2/x`, res));
      const err = await createPcoHttp(creds).get('/services/v2/x').catch((e) => e);
      expect(err).toBeInstanceOf(PcoHttpError);
      expect(err).not.toBeInstanceOf(PcoVersionUnsupportedError);
      expect(err.status).toBe(400);
    }
  });

  it('other non-2xx throws PcoHttpError with status', async () => {
    server.use(http.get(`${BASE}/services/v2/x`, () => new HttpResponse(null, { status: 500 })));
    const err = await createPcoHttp(creds).get('/services/v2/x').catch((e) => e);
    expect(err).toBeInstanceOf(PcoHttpError);
    expect(err.status).toBe(500);
  });

  it('429 without Retry-After waits the default 1s, not 0', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, 'setTimeout');
    let calls = 0;
    server.use(
      http.get(`${BASE}/services/v2/x`, () => {
        calls++;
        return calls === 1 ? new HttpResponse(null, { status: 429 }) : HttpResponse.json({ data: { id: 'ok' } });
      }),
    );
    const p = createPcoHttp(creds).get('/services/v2/x');
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(spy.mock.calls.some((c) => c[1] === 1000)).toBe(true);
    spy.mockRestore();
  });

  it('a network failure throws PcoHttpError("Could not reach Planning Center", 0) without credentials', async () => {
    server.use(http.get(`${BASE}/services/v2/service_types`, () => HttpResponse.error()));
    const err = await createPcoHttp(creds).get('/services/v2/service_types').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PcoHttpError);
    expect(err).toMatchObject({ message: 'Could not reach Planning Center', status: 0 });
    expect(String(err)).not.toContain(creds.secret);
  });

  it('a response that is not JSON throws PcoHttpError', async () => {
    server.use(http.get(`${BASE}/services/v2/service_types`, () => new HttpResponse('<html>oops', { status: 200 })));
    await expect(createPcoHttp(creds).get('/services/v2/service_types')).rejects.toMatchObject({
      name: 'PcoHttpError',
      message: 'Could not reach Planning Center',
      status: 0,
    });
  });

  it('getAll stops on a repeating links.next', async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/services/v2/songs`, () => {
        calls++;
        return HttpResponse.json({ data: [{ id: String(calls) }], links: { next: `${BASE}/services/v2/songs?page=2` } });
      }),
    );
    await expect(createPcoHttp(creds).getAll('/services/v2/songs')).rejects.toBeInstanceOf(PcoHttpError);
    expect(calls).toBe(2);
  });

  it('getAll gives up after 500 pages', async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/services/v2/songs`, () => {
        calls++;
        return HttpResponse.json({ data: [], links: { next: `${BASE}/services/v2/songs?page=${calls + 1}` } });
      }),
    );
    await expect(createPcoHttp(creds).getAll('/services/v2/songs')).rejects.toThrow(/500 pages/);
    expect(calls).toBe(500);
  });

  it('retryDelayMs handles empty/invalid/huge values', () => {
    expect(retryDelayMs(null)).toBe(1000);
    expect(retryDelayMs('')).toBe(1000);
    expect(retryDelayMs('abc')).toBe(1000);
    expect(retryDelayMs('-5')).toBe(1000);
    expect(retryDelayMs('3')).toBe(3000);
    expect(retryDelayMs('9999')).toBe(60000);
  });

  it('guarded fetch rejects non-GET methods', () => {
    const inner = vi.fn();
    const f = createGuardedFetch(inner as unknown as typeof fetch);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', undefined]) {
      expect(() => f('https://x.test/', { method: m })).toThrow(/non-GET/);
      // A guard trip is never disguised as an outage.
      expect(() => f('https://x.test/', { method: m })).toThrow(PcoWriteRefusedError);
      try {
        f('https://x.test/', { method: m });
      } catch (e) {
        expect(e).not.toBeInstanceOf(PcoHttpError);
      }
    }
    expect(inner).not.toHaveBeenCalled();
    f('https://x.test/', { method: 'GET' });
    expect(inner).toHaveBeenCalledOnce();
  });
});
