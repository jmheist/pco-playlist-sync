import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createInvite } from '../auth/invites.js';
import { listUsers, removeUser, resetPassword, transferOwnership } from '../auth/users.js';
import type { RouteCtx } from './context.js';

const idParams = z.object({ id: z.string().min(1).max(64) });

export function registerUserRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db } = s;
  const { requireUser, requireOwner } = ctx.guards;

  // No password hashes: only the public fields.
  app.get('/api/users', { preHandler: requireUser }, async () =>
    listUsers(db)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((u) => ({ id: u.id, email: u.email, role: u.role, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })),
  );

  // Invites create admins; any signed-in user may invite. The link (with its token) is shown once.
  app.post('/api/users/invites', { preHandler: requireUser }, async (req, reply) => {
    const base = ctx.config.publicUrl ?? `${req.protocol}://${req.host}`;
    const { url, expiresAt } = createInvite(db, req.actor!, base, s.now());
    return reply.code(201).send({ url, expiresAt });
  });

  app.delete('/api/users/:id', { preHandler: requireOwner }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    removeUser(db, req.actor!, id);
    return reply.code(204).send();
  });

  app.post('/api/users/:id/transfer-ownership', { preHandler: requireOwner }, async (req) => {
    const { id } = idParams.parse(req.params);
    transferOwnership(db, req.actor!, id);
    return { ok: true };
  });

  // Owner only. The temporary password is returned once and never stored in plain text.
  app.post('/api/users/:id/reset-password', { preHandler: requireOwner }, async (req) => {
    const { id } = idParams.parse(req.params);
    return resetPassword(db, req.actor!, id);
  });
}
