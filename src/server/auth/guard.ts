import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { verifyApiKey, type ApiKey } from './apiKeys.js';
import { getSession, readSessionToken } from './sessions.js';
import type { User } from './users.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: Actor;
    user?: User;
    apiKey?: ApiKey;
  }
}

// Same shape as the API's other errors: { code, error }.
function deny(reply: FastifyReply, status: 401 | 403): FastifyReply {
  return status === 401
    ? reply.code(401).send({ code: 'unauthorized', error: 'Sign in to continue' })
    : reply.code(403).send({ code: 'forbidden', error: 'You are not allowed to do this' });
}

/** Fastify preHandlers bound to a database. They set req.actor (and req.user / req.apiKey). */
export function makeGuards(db: Db) {
  function fromSession(req: FastifyRequest): boolean {
    const token = readSessionToken(req.headers.cookie);
    const s = token ? getSession(db, token) : null;
    if (!s) return false;
    req.user = s.user;
    req.actor = { kind: 'user', userId: s.user.id };
    return true;
  }

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!fromSession(req)) await deny(reply, 401);
  };

  const requireOwner = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!fromSession(req)) return void (await deny(reply, 401));
    if (req.user!.role !== 'owner') await deny(reply, 403);
  };

  const requireUserOrApiKey = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = req.headers['x-api-key'];
    const key = Array.isArray(header) ? header[0] : header;
    if (key) {
      const k = verifyApiKey(db, key);
      if (!k) return void (await deny(reply, 401));
      req.apiKey = k;
      req.actor = { kind: 'api_key', keyId: k.id };
      return;
    }
    if (!fromSession(req)) await deny(reply, 401);
  };

  return { requireUser, requireOwner, requireUserOrApiKey };
}
