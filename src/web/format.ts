// Small display helpers shared by the pages.
import type { Plan, PlanRef } from './api';

/** The URL if it is an absolute http(s) address, else null (never render javascript:, data: and the like as links). */
export function httpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** "Wed 9 Dec 2026, 12:00" in the viewer's locale; "never" for null. */
export function formatDateTime(iso: string | null | undefined, never = 'Never'): string {
  if (!iso) return never;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return never;
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Spotify IDs are base62; nothing else goes into an open.spotify.com URL or embed. */
export const SPOTIFY_ID = /^[A-Za-z0-9]{1,64}$/;

/**
 * A plan as the server describes it: its day (already in the PCO organization's time zone, so formatted without
 * shifting) and title, e.g. "Sun 13 Dec 2026: Advent 3".
 */
export function planRefLabel(p: Pick<PlanRef, 'title' | 'date'>): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? new Date(`${p.date}T12:00:00Z`) : null;
  const day = d
    ? d.toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    : '';
  if (!day) return p.title ?? 'A plan';
  return p.title ? `${day}: ${p.title}` : day;
}

/** First service time of a plan, in the viewer's clock ("" if unknown). */
export function planRefTime(p: PlanRef): string {
  const d = new Date(p.time);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Plans still to come (last service time not yet over), earliest first. */
export function upcomingPlans(plans: Plan[], now: Date = new Date()): Plan[] {
  return plans
    .filter((p) => new Date(p.lastTimeEnd).getTime() > now.getTime())
    .sort((a, b) => new Date(a.firstTimeStart).getTime() - new Date(b.firstTimeStart).getTime());
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
