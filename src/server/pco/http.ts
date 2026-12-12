// PCO read-only HTTP client. This is the ONLY module that talks to Planning Center,
// and it deliberately exposes only GET. Do not add write methods (see writeGuard test).

export const DEFAULT_PCO_BASE_URL = 'https://api.planningcenteronline.com';
/** Where people create a Personal Access Token. A page link for the setup wizard, never requested by the app. */
export const PCO_TOKEN_PAGE_URL = `${DEFAULT_PCO_BASE_URL}/oauth/applications`;
/**
 * The Services API version every request asks for (X-PCO-API-Version). A request header overrides the version set on
 * the token, so the token's own Versions settings never matter. Planning Center keeps old versions working; if it ever
 * retires this one it answers 400 unsupported_version_error (PcoVersionUnsupportedError) and the app asks people to
 * update. Moving to a newer version is a code change, tested like any other.
 */
export const PCO_API_VERSION = '2018-11-01';
/** Planning Center requires a User-Agent that identifies the application. */
export const PCO_USER_AGENT = 'PCO Playlist Sync (https://github.com/jmheist/pco-playlist-sync)';
const MAX_RETRIES = 3;
const DEFAULT_RETRY_SECONDS = 1;
const MAX_RETRY_SECONDS = 60;
/** getAll safety net: no PCO collection we read comes near this many pages. */
export const MAX_PAGES = 500;
const UNREACHABLE = 'Could not reach Planning Center';

export interface JsonApiResource {
  type: string;
  id: string;
  attributes: Record<string, unknown>;
  relationships?: Record<
    string,
    { data: { type: string; id: string } | { type: string; id: string }[] | null }
  >;
}

export interface JsonApiDoc<T> {
  data: T;
  included?: JsonApiResource[];
  links?: { next?: string };
  meta?: Record<string, unknown>;
}

export interface PcoHttp {
  get<T>(path: string, query?: Record<string, string>): Promise<JsonApiDoc<T>>;
  getAll<T>(path: string, query?: Record<string, string>): Promise<T[]>;
}

export class PcoHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'PcoHttpError';
  }
}
export class PcoAuthError extends PcoHttpError {
  constructor(status: number, path: string) {
    super(`Planning Center rejected the credentials (HTTP ${status}) for ${path}`, status);
    this.name = 'PcoAuthError';
  }
}
/** Planning Center no longer serves PCO_API_VERSION. Updating the app fixes it; new credentials would not. */
export class PcoVersionUnsupportedError extends PcoHttpError {
  constructor(path: string) {
    super(
      `Planning Center no longer supports API version ${PCO_API_VERSION} (used for ${path}). Update PCO Playlist Sync to the newest release.`,
      400,
    );
    this.name = 'PcoVersionUnsupportedError';
  }
}
export class PcoRateLimitError extends PcoHttpError {
  constructor(path: string) {
    super(`Planning Center rate limit still exceeded after ${MAX_RETRIES} retries for ${path}`, 429);
    this.name = 'PcoRateLimitError';
  }
}

/** The write guard tripped. Deliberately NOT a PcoHttpError, so it is never reported as an outage. */
export class PcoWriteRefusedError extends Error {
  constructor(verb: string | undefined) {
    super(`PCO client refuses non-GET request (${String(verb)})`);
    this.name = 'PcoWriteRefusedError';
  }
}

/** Retry-After seconds -> ms. Missing/empty/invalid -> default; capped at 60s. */
export function retryDelayMs(header: string | null): number {
  const trimmed = header?.trim() ?? '';
  const secs = trimmed === '' ? NaN : Number(trimmed);
  const valid = Number.isFinite(secs) && secs >= 0 ? secs : DEFAULT_RETRY_SECONDS;
  return Math.min(valid, MAX_RETRY_SECONDS) * 1000;
}

/** Defence in depth: the only fetch this module uses refuses anything but GET. */
export function createGuardedFetch(inner: typeof fetch): typeof fetch {
  return (input, init) => {
    if (init?.method !== 'GET') throw new PcoWriteRefusedError(init?.method);
    return inner(input, init);
  };
}

/** True when a 400 body is Planning Center's unsupported_version_error. Never throws. */
async function isUnsupportedVersion(res: Response): Promise<boolean> {
  try {
    const body = (await res.json()) as { errors?: { code?: unknown }[] };
    return Array.isArray(body.errors) && body.errors.some((e) => e?.code === 'unsupported_version_error');
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createPcoHttp(
  creds: { appId: string; secret: string },
  opts: { baseUrl?: string; fetch?: typeof fetch } = {},
): PcoHttp {
  const base = new URL(opts.baseUrl ?? DEFAULT_PCO_BASE_URL);
  const doFetch = createGuardedFetch(opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)));
  const authorization = 'Basic ' + Buffer.from(`${creds.appId}:${creds.secret}`).toString('base64');

  function resolve(pathOrUrl: string, query?: Record<string, string>): URL {
    const url = new URL(pathOrUrl, base);
    // Never send credentials to a different host (e.g. a hostile links.next).
    if (url.origin !== base.origin) throw new PcoHttpError('Refusing to follow a link to another host', 0);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    return url;
  }

  async function request<T>(url: URL): Promise<JsonApiDoc<T>> {
    // Only the path (no query/credentials) is ever included in errors.
    const label = url.pathname;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url.toString(), {
          method: 'GET',
          headers: {
            Authorization: authorization,
            Accept: 'application/json',
            'X-PCO-API-Version': PCO_API_VERSION,
            'User-Agent': PCO_USER_AGENT,
          },
        });
      } catch (e) {
        if (e instanceof PcoWriteRefusedError) throw e; // a guard trip must never look like an outage
        throw new PcoHttpError(UNREACHABLE, 0); // network failure; the cause may carry the URL, so it is dropped
      }
      if (res.status === 429) {
        if (attempt >= MAX_RETRIES) throw new PcoRateLimitError(label);
        await sleep(retryDelayMs(res.headers.get('retry-after')));
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new PcoAuthError(res.status, label);
      if (res.status === 400 && (await isUnsupportedVersion(res))) throw new PcoVersionUnsupportedError(label);
      if (!res.ok) throw new PcoHttpError(`Planning Center request failed (HTTP ${res.status}) for ${label}`, res.status);
      try {
        return (await res.json()) as JsonApiDoc<T>;
      } catch {
        throw new PcoHttpError(UNREACHABLE, 0); // not JSON (e.g. a proxy's error page)
      }
    }
  }

  return {
    get: <T>(path: string, query?: Record<string, string>) => request<T>(resolve(path, query)),
    async getAll<T>(path: string, query?: Record<string, string>): Promise<T[]> {
      const out: T[] = [];
      const seen = new Set<string>();
      let next: string | undefined = resolve(path, query).toString();
      while (next) {
        const url = resolve(next);
        if (seen.has(url.toString())) throw new PcoHttpError(`Planning Center paging repeated a page for ${url.pathname}`, 0);
        if (seen.size >= MAX_PAGES) throw new PcoHttpError(`Planning Center paging exceeded ${MAX_PAGES} pages for ${url.pathname}`, 0);
        seen.add(url.toString());
        const doc: JsonApiDoc<T[]> = await request<T[]>(url);
        out.push(...doc.data);
        next = doc.links?.next;
      }
      return out;
    },
  };
}
