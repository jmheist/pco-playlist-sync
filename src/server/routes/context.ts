import type { FastifyRequest } from 'fastify';
import type { makeGuards } from '../auth/guard.js';
import type { Config } from '../config.js';
import type { AppServices } from '../services.js';

export interface RouteCtx {
  config: Config;
  services: AppServices;
  guards: ReturnType<typeof makeGuards>;
  /** This app's version (package.json). */
  version: string;
}

/** Cookies get `Secure` when the request came over HTTPS or the app's public URL is HTTPS. */
export function isSecure(req: FastifyRequest, config: Config): boolean {
  return req.protocol === 'https' || (config.publicUrl !== null && /^https:\/\//i.test(config.publicUrl));
}
