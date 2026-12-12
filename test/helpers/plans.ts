import type { JsonApiResource } from '../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../src/shared/types.js';
import type { createPcoMock } from '../mocks/pco.js';
import type { createSpotifyMock } from '../mocks/spotify.js';

export const ST = '100';
const HOUR = 3_600_000;

export const track = (id: string, extra: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
  id,
  uri: `spotify:track:${id}`,
  name: `Song ${id}`,
  artists: ['Band'],
  album: 'Album',
  albumArtUrl: null,
  durationMs: 1,
  explicit: false,
  ...extra,
});

export interface PlanSongSpec {
  id: string;
  /** Spotify link on the PCO song (default: a clean catalog track `t<id>`); null for none. */
  link?: string | null;
  title?: string;
}

/** PCO + Spotify mock builders shared by route tests (PCO state is read-only to the app). */
export function planBuilders(pco: ReturnType<typeof createPcoMock>, sp: ReturnType<typeof createSpotifyMock>) {
  function addSong(spec: PlanSongSpec): void {
    if (pco.state.songs.some((s) => s.id === spec.id)) return;
    pco.state.songs.push({ type: 'Song', id: spec.id, attributes: { title: spec.title ?? `Song ${spec.id}`, author: null, ccli_number: null } });
    const link = spec.link === undefined ? `t${spec.id}` : spec.link;
    if (link !== null) {
      pco.state.attachments.song[spec.id] = [
        { type: 'Attachment', id: `att-${spec.id}`, attributes: { linked_url: `https://open.spotify.com/track/${link}` } },
      ];
      if (!sp.state.catalog.some((t) => t.id === link)) sp.state.catalog.push(track(link));
    }
  }

  function addPlan(id: string, start: Date, songs: (string | PlanSongSpec)[] = []): void {
    (pco.state.plans[ST] ??= []).push({ type: 'Plan', id, attributes: { title: `Plan ${id}`, sort_date: start.toISOString() } });
    pco.state.planTimes[id] = [
      {
        type: 'PlanTime',
        id: `pt-${id}`,
        attributes: { time_type: 'service', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 1.5 * HOUR).toISOString() },
      },
    ];
    pco.state.items[id] = songs.map((raw, i): JsonApiResource => {
      const spec = typeof raw === 'string' ? { id: raw } : raw;
      addSong(spec);
      return {
        type: 'Item',
        id: `${id}-i${i}`,
        attributes: { sequence: i + 1, title: spec.title ?? `Song ${spec.id}`, item_type: 'song' },
        relationships: { song: { data: { type: 'Song', id: spec.id } }, arrangement: { data: null } },
      };
    });
  }

  function seedServiceType(): void {
    pco.clearPco();
    pco.state.serviceTypes = [{ type: 'ServiceType', id: ST, attributes: { name: 'Sunday Morning' } }];
  }

  return { addPlan, addSong, seedServiceType };
}
