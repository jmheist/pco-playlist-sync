// Read-only Planning Center domain reads, built on PcoHttp (GET only).
import type { PlanSong, PlanSummary, SongLink } from '../../shared/types.js';
import type { JsonApiDoc, JsonApiResource, PcoHttp } from './http.js';

export interface PcoClient {
  getOrganization(): Promise<{ id: string; name: string; timeZone: string }>;
  listServiceTypes(): Promise<{ id: string; name: string }[]>;
  listPlans(serviceTypeId: string, range: { from: Date; to: Date }): Promise<PlanSummary[]>;
  getPlan(serviceTypeId: string, planId: string): Promise<PlanSummary>;
  getPlanSongs(serviceTypeId: string, planId: string): Promise<PlanSong[]>;
}

const SERVICES = '/services/v2';
const PAGE = '100';
const DAY_MS = 24 * 60 * 60 * 1000;

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const date = (v: unknown): Date | null => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
const earliest = (ds: Date[]) => new Date(Math.min(...ds.map((d) => d.getTime())));
const latest = (ds: Date[]) => new Date(Math.max(...ds.map((d) => d.getTime())));

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export function classifyLink(url: string): SongLink['kind'] {
  if (/^spotify:/i.test(url)) return 'spotify';
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'other';
  }
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (is('open.spotify.com')) return 'spotify';
  if (is('youtube.com') || is('youtu.be')) return 'youtube';
  if (is('music.apple.com')) return 'apple_music';
  return 'other';
}

export function createPcoClient(http: PcoHttp): PcoClient {
  /** Follow links.next via `get` so `included` is kept. Calls onPage per page; stop by returning false. */
  async function paged(
    path: string,
    query: Record<string, string>,
    onPage: (doc: JsonApiDoc<JsonApiResource[]>) => boolean | void,
  ): Promise<void> {
    let next: string | undefined = path;
    let q: Record<string, string> | undefined = query;
    while (next) {
      const doc: JsonApiDoc<JsonApiResource[]> = await http.get<JsonApiResource[]>(next, q);
      if (onPage(doc) === false) return;
      next = doc.links?.next;
      q = undefined;
    }
  }

  async function toSummary(serviceTypeId: string, plan: JsonApiResource): Promise<PlanSummary> {
    const base = `${SERVICES}/service_types/${serviceTypeId}/plans/${plan.id}`;
    const [times, items] = await Promise.all([
      http.getAll<JsonApiResource>(`${base}/plan_times`, { per_page: PAGE }),
      http.getAll<JsonApiResource>(`${base}/items`, { per_page: PAGE }),
    ]);
    const service = times.filter((t) => t.attributes.time_type === 'service');
    const starts = service.map((t) => date(t.attributes.starts_at)).filter((d): d is Date => d !== null);
    const ends = service
      .map((t) => date(t.attributes.ends_at) ?? date(t.attributes.starts_at))
      .filter((d): d is Date => d !== null);
    const sortDate = date(plan.attributes.sort_date) ?? new Date(0);
    return {
      id: plan.id,
      serviceTypeId,
      title: str(plan.attributes.title),
      firstTimeStart: starts.length ? earliest(starts) : sortDate,
      lastTimeEnd: ends.length ? latest(ends) : sortDate,
      songCount: items.filter((i) => i.attributes.item_type === 'song').length,
    };
  }

  async function attachmentLinks(path: string, source: SongLink['source']): Promise<SongLink[]> {
    const atts = await http.getAll<JsonApiResource>(path, { per_page: PAGE });
    const links: SongLink[] = [];
    for (const a of atts) {
      const url = str(a.attributes.linked_url) ?? str(a.attributes.url);
      if (url) links.push({ url, kind: classifyLink(url), source });
    }
    return links;
  }

  return {
    async getOrganization() {
      const { data } = await http.get<JsonApiResource>(SERVICES);
      return { id: data.id, name: str(data.attributes.name) ?? '', timeZone: str(data.attributes.time_zone) ?? 'UTC' };
    },

    async listServiceTypes() {
      const types = await http.getAll<JsonApiResource>(`${SERVICES}/service_types`, { per_page: PAGE });
      return types.map((t) => ({ id: t.id, name: str(t.attributes.name) ?? '' }));
    },

    async listPlans(serviceTypeId, range) {
      // Server-side `filter=after` narrows the list; the exact range is applied client-side
      // on firstTimeStart. A day of slack either side because sort_date can differ from
      // the first service time. (PCO allows only one filter at a time.)
      const after = new Date(range.from.getTime() - DAY_MS);
      const ceiling = range.to.getTime() + DAY_MS;
      const candidates: JsonApiResource[] = [];
      await paged(
        `${SERVICES}/service_types/${serviceTypeId}/plans`,
        { filter: 'after', after: after.toISOString(), per_page: PAGE },
        (doc) => {
          for (const plan of doc.data) {
            const t = (date(plan.attributes.sort_date) ?? new Date(0)).getTime();
            if (t <= ceiling) candidates.push(plan);
          }
        },
      );
      const summaries = await mapLimit(candidates, 4, (p) => toSummary(serviceTypeId, p));
      return summaries
        .filter((p) => p.firstTimeStart >= range.from && p.firstTimeStart <= range.to)
        .sort((a, b) => a.firstTimeStart.getTime() - b.firstTimeStart.getTime());
    },

    async getPlan(serviceTypeId, planId) {
      const { data } = await http.get<JsonApiResource>(`${SERVICES}/service_types/${serviceTypeId}/plans/${planId}`);
      return toSummary(serviceTypeId, data);
    },

    async getPlanSongs(serviceTypeId, planId) {
      const items: JsonApiResource[] = [];
      const included = new Map<string, JsonApiResource>();
      await paged(
        `${SERVICES}/service_types/${serviceTypeId}/plans/${planId}/items`,
        { include: 'song,arrangement,key', per_page: PAGE },
        (doc) => {
          items.push(...doc.data);
          for (const r of doc.included ?? []) included.set(`${r.type}:${r.id}`, r);
        },
      );

      const relRef = (item: JsonApiResource, name: string) => {
        const ref = item.relationships?.[name]?.data;
        return ref && !Array.isArray(ref) ? ref : null;
      };
      const rel = (item: JsonApiResource, name: string): JsonApiResource | null => {
        const ref = relRef(item, name);
        return ref ? (included.get(`${ref.type}:${ref.id}`) ?? null) : null;
      };

      const songItems = items
        .filter((i) => i.attributes.item_type === 'song' && relRef(i, 'song') !== null)
        .sort((a, b) => Number(a.attributes.sequence) - Number(b.attributes.sequence));

      const cache = new Map<string, Promise<SongLink[]>>();
      const cached = (key: string, path: string, source: SongLink['source']) => {
        let p = cache.get(key);
        if (!p) cache.set(key, (p = attachmentLinks(path, source)));
        return p;
      };

      const out: PlanSong[] = [];
      for (const item of songItems) {
        const songId = relRef(item, 'song')!.id;
        const arrangementId = relRef(item, 'arrangement')?.id ?? null;
        const song = rel(item, 'song');
        const arrangement = rel(item, 'arrangement');
        const key = rel(item, 'key');
        const [arrLinks, songLinks] = await Promise.all([
          arrangementId
            ? cached(`a:${songId}/${arrangementId}`, `${SERVICES}/songs/${songId}/arrangements/${arrangementId}/attachments`, 'arrangement')
            : Promise.resolve<SongLink[]>([]),
          cached(`s:${songId}`, `${SERVICES}/songs/${songId}/attachments`, 'song'),
        ]);
        const seen = new Set<string>();
        const links = [...arrLinks, ...songLinks].filter((l) => !seen.has(l.url) && seen.add(l.url));
        const ccli = song?.attributes.ccli_number;
        const bpm = arrangement?.attributes.bpm;
        out.push({
          itemId: item.id,
          sequence: Number(item.attributes.sequence),
          songId,
          arrangementId,
          title: str(song?.attributes.title) ?? str(item.attributes.title) ?? '',
          author: str(song?.attributes.author),
          ccli: ccli === null || ccli === undefined || ccli === '' ? null : String(ccli),
          arrangementName: str(arrangement?.attributes.name),
          key: str(key?.attributes.name),
          bpm: typeof bpm === 'number' && bpm > 0 ? bpm : null,
          links,
        });
      }
      return out;
    },
  };
}
