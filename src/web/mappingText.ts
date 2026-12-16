// How a mapping is described on the dashboard and the playlists page.
import type { PlaylistType } from '../shared/types';
import type { Mapping } from './api';
import { planRefLabel } from './format';

export const TYPE_LABELS: Record<PlaylistType, string> = { setlist: 'Setlist', songbook: 'Songbook', plan: 'Plans' };

/** Where the songs come from: the service type (and plan for a plan playlist). */
export function sourceText(m: Mapping): string {
  const st = m.serviceTypeName ?? 'Unknown service type';
  if (m.type === 'plan') {
    if (m.planIds.length > 1) return `${st}: ${m.planIds.length} plans`;
    return m.planTitle ? `${st}: ${m.planTitle}` : st;
  }
  if (m.type === 'songbook') return `${st}, ${m.weeksBack} weeks back to ${m.weeksAhead} ahead`;
  return st;
}

export function stateText(m: Mapping): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (m.state === 'frozen') return { label: 'Finished', tone: 'muted' };
  if (!m.enabled) return { label: 'Paused', tone: 'muted' };
  // Waiting for the next plan's songs is normal between services: the playlist keeps its songs, nothing to fix.
  if (m.state === 'needs_attention' && m.attentionReason === 'waiting_for_songs') return { label: 'Waiting for songs', tone: 'muted' };
  if (m.state === 'needs_attention') return { label: 'Needs attention', tone: 'warn' };
  return { label: 'Up to date', tone: 'ok' };
}

/** The past plan a waiting setlist is playing meanwhile, as the last sync recorded it. */
export function showingPlanName(m: Mapping): string | null {
  const p = m.attentionReason === 'waiting_for_songs' ? m.attentionPlan?.showing : null;
  return p ? (p.title ?? planRefLabel(p)) : null;
}

/** The plan a "waiting for songs" mapping waits on, as the last sync recorded it. */
export function waitingPlanName(m: Mapping): string | null {
  if (m.attentionReason !== 'waiting_for_songs' || !m.attentionPlan) return null;
  return m.attentionPlan.title ?? planRefLabel(m.attentionPlan);
}
