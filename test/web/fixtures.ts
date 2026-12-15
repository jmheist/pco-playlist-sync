import type { Mapping, ReviewItem } from '../../src/web/api';
import type { PlanSong, SpotifyTrack } from '../../src/shared/types';

export const owner = { id: 'u1', email: 'lead@example.org', role: 'owner' as const };
export const admin = { id: 'u2', email: 'keys@example.org', role: 'admin' as const };

export function mapping(extra: Partial<Mapping> = {}): Mapping {
  return {
    id: 'm1',
    type: 'setlist',
    name: 'Sunday Morning – Setlist',
    nameTemplate: null,
    description: null,
    serviceTypeId: 'st1',
    serviceTypeName: 'Sunday Morning',
    planId: null,
    planTitle: null,
    planIds: [],
    plans: [],
    missingPlanIds: [],
    missingPlanCount: 0,
    skipWords: [],
    skippedPlanIds: [],
    spotifyPlaylistId: 'pl1',
    public: false,
    enabled: true,
    pinnedPlanId: null,
    currentPlanId: 'p1',
    weeksBack: 8,
    weeksAhead: 4,
    state: 'ok',
    attentionReason: null,
    lastSyncedAt: '2026-12-09T12:00:00.000Z',
    trackCount: 6,
    attentionPlan: null,
    candidatePlans: null,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
    ...extra,
  };
}

export function track(id: string, extra: Partial<SpotifyTrack> = {}): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name: `Track ${id}`,
    artists: ['Band'],
    album: 'Album',
    albumArtUrl: null,
    durationMs: 245_000,
    explicit: false,
    ...extra,
  };
}

export function song(extra: Partial<PlanSong> = {}): PlanSong {
  return {
    itemId: 'i1',
    sequence: 1,
    songId: 's1',
    arrangementId: 'a1',
    title: 'Great Is Thy Faithfulness',
    author: 'Thomas Chisholm',
    ccli: '18723',
    arrangementName: 'Default',
    key: 'D',
    bpm: 72,
    links: [],
    ...extra,
  };
}

export function reviewItem(extra: Partial<ReviewItem> = {}): ReviewItem {
  const s = extra.song ?? song();
  return {
    songId: s.songId,
    arrangementId: s.arrangementId,
    song: s,
    current: null,
    candidates: [track('c1'), track('c2')],
    reason: 'low_confidence',
    usedBy: [{ mappingId: 'm1', name: 'Sunday Morning – Setlist' }],
    ...extra,
  };
}
