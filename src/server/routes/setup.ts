import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createOwner } from '../auth/users.js';
import { users } from '../db/schema.js';
import { credentialsSchema, publicUser, signIn } from './auth.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

export function registerSetupRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { db, settings, secrets } = ctx.services;
  const userCount = () => db.select({ n: sql<number>`count(*)` }).from(users).get()!.n;
  const spotifyConnected = () => secrets.get('spotify.refreshToken') !== null;

  app.get('/api/setup/status', async () => ({
    needsOwner: userCount() === 0,
    pcoConnected: ctx.services.pcoConnected(),
    spotifyConnected: spotifyConnected(),
    setupComplete: settings.get('setupComplete'),
  }));

  app.post('/api/setup/owner', async (req, reply) => {
    if (userCount() > 0) throw new ApiError(403, 'owner_exists', 'Setup has already created an owner');
    const { email, password } = credentialsSchema.parse(req.body);
    const user = createOwner(db, email, password); // re-checks inside a transaction; throws owner_exists (403)
    signIn(ctx, req, reply, user);
    return reply.code(201).send(publicUser(user));
  });

  // Not in the original plan: the wizard's last step marks setup done (it can map as many playlists as it likes first).
  app.post('/api/setup/complete', { preHandler: ctx.guards.requireUser }, async (req) => {
    if (!ctx.services.pcoConnected() || !spotifyConnected()) {
      throw new ApiError(409, 'setup_incomplete', 'Connect Planning Center and Spotify first');
    }
    if (!settings.get('setupComplete')) settings.set('setupComplete', true, req.actor!);
    return { setupComplete: true };
  });
}
