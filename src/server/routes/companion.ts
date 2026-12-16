import { asc } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mappings } from '../db/schema.js';
import { listNeedsReview } from '../matching/resolve.js';
import type { RouteCtx } from './context.js';
import { syncActions } from './sync.js';

const idParams = z.object({ id: z.string().min(1).max(64) });

/**
 * Small, stable endpoints for Bitfocus Companion and scripts (X-API-Key or a session). See docs/companion-api.md.
 * Read-only against PCO like everything else; refreshes write only to the mapped Spotify playlists.
 */
export function registerCompanionRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db, secrets } = s;
  const { requireUserOrApiKey } = ctx.guards;
  const sync = syncActions(ctx);

  const rows = () => db.select().from(mappings).orderBy(asc(mappings.createdAt), asc(mappings.id)).all();
  /**
   * A setlist waiting for its next plan's songs is fine (it plays the last plan's songs meanwhile), so Companion
   * sees `ok`; `attentionReason` still says `waiting_for_songs`.
   */
  const stateOf = (m: { state: string; attentionReason: string | null }) =>
    m.attentionReason === 'waiting_for_songs' ? 'ok' : m.state;

  // DB only: no PCO or Spotify calls (Companion polls this every few seconds).
  app.get('/api/status', { preHandler: requireUserOrApiKey }, async () => {
    const all = rows();
    return {
      mappings: all.map((m) => ({
        id: m.id,
        name: m.name,
        type: m.type,
        enabled: m.enabled,
        state: stateOf(m),
        attentionReason: m.attentionReason,
        lastSyncedAt: m.lastSyncedAt,
        trackCount: m.lastTrackCount, // as of the last successful sync
      })),
      needsReview: listNeedsReview(db).length,
      connections: {
        pco: { connected: s.pcoConnected() },
        spotify: {
          connected: secrets.get('spotify.refreshToken') !== null,
          needsReconnect: all.some((m) => m.attentionReason === 'connection_broken'),
        },
      },
    };
  });

  app.get('/api/playlists', { preHandler: requireUserOrApiKey }, async () =>
    rows().map((m) => ({
      id: m.id,
      name: m.name,
      type: m.type,
      enabled: m.enabled,
      state: stateOf(m),
      attentionReason: m.attentionReason,
      lastSyncedAt: m.lastSyncedAt,
      spotifyPlaylistId: m.spotifyPlaylistId,
      spotifyUrl: `https://open.spotify.com/playlist/${m.spotifyPlaylistId}`,
    })),
  );

  app.post('/api/playlists/:id/refresh', { preHandler: requireUserOrApiKey }, async (req) => {
    const { id } = idParams.parse(req.params);
    return sync.one(req, id);
  });

  app.post('/api/refresh-all', { preHandler: requireUserOrApiKey }, async (req) => sync.all(req));
}
