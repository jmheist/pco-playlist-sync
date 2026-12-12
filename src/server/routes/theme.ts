import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BUILTIN_THEMES, DEFAULT_THEME_ID, builtinTheme } from '../../shared/theme/builtins.js';
import type { ThemeData, ThemeEntry } from '../../shared/theme/model.js';
import {
  MAX_CUSTOM_THEMES,
  themeDataSchema,
  themeFileSchema,
  type CustomTheme,
} from '../../shared/theme/schema.js';
import type { Actor } from '../audit/audit.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

const BODY_LIMIT = 1_048_576;
const idBody = z.object({ id: z.string().min(1).max(64) }).strict();
const idParams = z.object({ id: z.string().min(1).max(64) });

const toEntry = (c: CustomTheme): ThemeEntry => {
  const { id, ...theme } = c;
  return { id, builtIn: false, theme: theme as ThemeData };
};

export function registerThemeRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { settings } = ctx.services;
  const { requireUser } = ctx.guards;

  const customs = () => settings.get('customThemes');
  const find = (id: string): ThemeEntry | undefined => {
    const c = customs().find((t) => t.id === id);
    return builtinTheme(id) ?? (c ? toEntry(c) : undefined);
  };
  const defaultEntry = () => builtinTheme(DEFAULT_THEME_ID)!;
  const active = (): ThemeEntry => find(settings.get('themeId')) ?? defaultEntry();

  const guardWritable = (id: string): void => {
    if (builtinTheme(id)) throw new ApiError(400, 'builtin_theme_readonly', 'Built-in themes cannot be changed');
  };
  const requireRoom = (): void => {
    if (customs().length >= MAX_CUSTOM_THEMES) {
      throw new ApiError(409, 'too_many_themes', `You can keep up to ${MAX_CUSTOM_THEMES} custom themes`);
    }
  };

  // Public: the sign-in page needs the look before anyone is signed in. Only the active theme, never the others.
  app.get('/api/theme', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return active();
  });

  app.get('/api/themes', { preHandler: requireUser }, async () => ({
    activeId: active().id,
    themes: [...BUILTIN_THEMES, ...customs().map(toEntry)],
  }));

  app.put('/api/theme', { preHandler: requireUser }, async (req) => {
    const { id } = idBody.parse(req.body);
    const entry = find(id);
    if (!entry) throw new ApiError(400, 'unknown_theme', 'That theme does not exist');
    const before = active().id;
    settings.set('themeId', id, req.actor!, {
      action: 'theme.changed',
      targetType: 'theme',
      targetId: id,
      before: { id: before },
      after: { id },
    });
    return entry;
  });

  const create = (action: 'theme.saved' | 'theme.imported') => (data: ThemeData, req: { actor?: Actor }): ThemeEntry => {
    requireRoom();
    const id = crypto.randomUUID();
    const theme: CustomTheme = { ...data, id };
    settings.set('customThemes', [...customs(), theme], req.actor!, {
      action,
      targetType: 'theme',
      targetId: id,
      after: { name: data.name },
    });
    return toEntry(theme);
  };

  app.post('/api/themes', { preHandler: requireUser, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const data = themeDataSchema.parse(req.body) as ThemeData;
    return reply.code(201).send(create('theme.saved')(data, req));
  });

  // Registered before /api/themes/:id so "import" is never read as an id (find-my-way prefers static segments anyway).
  app.post('/api/themes/import', { preHandler: requireUser, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const parsed = themeFileSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, 'invalid_theme_file', 'This isn’t a theme file this app can read.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const f = parsed.data;
    const data: ThemeData = { name: f.name, logo: f.logo, colors: f.colors, fonts: f.fonts, corners: f.corners };
    return reply.code(201).send(create('theme.imported')(data, req));
  });

  app.put('/api/themes/:id', { preHandler: requireUser, bodyLimit: BODY_LIMIT }, async (req) => {
    const { id } = idParams.parse(req.params);
    guardWritable(id);
    const data = themeDataSchema.parse(req.body) as ThemeData;
    const list = customs();
    if (!list.some((t) => t.id === id)) throw new ApiError(404, 'not_found', 'Theme not found');
    const theme: CustomTheme = { ...data, id };
    settings.set('customThemes', list.map((t) => (t.id === id ? theme : t)), req.actor!, {
      action: 'theme.saved',
      targetType: 'theme',
      targetId: id,
      after: { name: data.name },
    });
    return toEntry(theme);
  });

  app.delete('/api/themes/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    guardWritable(id);
    const list = customs();
    const gone = list.find((t) => t.id === id);
    if (!gone) throw new ApiError(404, 'not_found', 'Theme not found');
    const wasActive = settings.get('themeId') === id;
    settings.set('customThemes', list.filter((t) => t.id !== id), req.actor!, {
      action: 'theme.deleted',
      targetType: 'theme',
      targetId: id,
      before: { name: gone.name },
      after: { id, wasActive },
    });
    if (wasActive) {
      settings.set('themeId', DEFAULT_THEME_ID, req.actor!, {
        action: 'theme.changed',
        targetType: 'theme',
        targetId: DEFAULT_THEME_ID,
        before: { id },
        after: { id: DEFAULT_THEME_ID },
      });
    }
    return reply.code(204).send();
  });
}
