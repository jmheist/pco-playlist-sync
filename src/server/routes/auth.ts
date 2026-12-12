import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/audit.js';
import { acceptInvite, isInviteValid } from '../auth/invites.js';
import { clearSessionCookie, createSession, destroySession, getSession, readSessionToken, sessionCookie } from '../auth/sessions.js';
import { changePassword, MAX_PASSWORD_LENGTH, verifyLogin, type User } from '../auth/users.js';
import { isSecure, type RouteCtx } from './context.js';
import { ApiError } from './errors.js';

export const credentialsSchema = z.object({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  newPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export const publicUser = (u: User) => ({ id: u.id, email: u.email, role: u.role });

/** Starts a session for the user and sets the cookie. */
export function signIn(ctx: RouteCtx, req: FastifyRequest, reply: FastifyReply, user: User): void {
  const { token, expiresAt } = createSession(ctx.services.db, user.id, ctx.services.now());
  reply.header('set-cookie', sessionCookie(token, expiresAt, isSecure(req, ctx.config)));
}

/** Sign-in routes; `invites: false` (recovery mode) leaves out invite acceptance, which creates users. */
export function registerAuthRoutes(app: FastifyInstance, ctx: RouteCtx, opts: { invites?: boolean } = {}): void {
  const { db } = ctx.services;
  const { requireUser } = ctx.guards;

  app.post('/api/auth/login', async (req, reply) => {
    const { email, password } = credentialsSchema.parse(req.body);
    const user = await verifyLogin(db, email, password, req.ip, ctx.services.now());
    if (!user) throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect');
    signIn(ctx, req, reply, user);
    return publicUser(user);
  });

  // No session required: always clears the cookie; ends and audits the session only if there was one.
  app.post('/api/auth/logout', async (req, reply) => {
    const token = readSessionToken(req.headers.cookie);
    const session = token ? getSession(db, token) : null;
    if (token && session) {
      destroySession(db, token);
      audit(db, { actor: { kind: 'user', userId: session.user.id }, action: 'auth.logout', targetType: 'user', targetId: session.user.id });
    }
    reply.header('set-cookie', clearSessionCookie(isSecure(req, ctx.config)));
    return reply.code(204).send();
  });

  app.get('/api/auth/me', { preHandler: requireUser }, async (req) => publicUser(req.user!));

  // Change your own password: keeps this session, signs out everywhere else.
  app.post('/api/auth/password', { preHandler: requireUser }, async (req, reply) => {
    const { currentPassword, newPassword } = passwordChangeSchema.parse(req.body);
    await changePassword(db, req.user!.id, currentPassword, newPassword, {
      keepSessionToken: readSessionToken(req.headers.cookie),
      ip: req.ip,
      now: ctx.services.now(),
    });
    return reply.code(204).send();
  });

  if (opts.invites === false) return;

  const tokenParams = z.object({ token: z.string().min(1).max(256) });

  app.get('/api/invites/:token', async (req) => {
    const { token } = tokenParams.parse(req.params);
    return { valid: isInviteValid(db, token, ctx.services.now()) };
  });

  app.post('/api/invites/:token/accept', async (req, reply) => {
    const { token } = tokenParams.parse(req.params);
    const { email, password } = credentialsSchema.parse(req.body);
    const user = acceptInvite(db, token, email, password, ctx.services.now());
    signIn(ctx, req, reply, user);
    return reply.code(201).send(publicUser(user));
  });
}
