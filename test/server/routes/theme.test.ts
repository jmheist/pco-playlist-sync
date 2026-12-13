import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { settings as settingsTable } from '../../../src/server/db/schema.js';
import { BUILTIN_THEMES } from '../../../src/shared/theme/builtins.js';
import { MAX_LOGO_BYTES } from '../../../src/shared/theme/schema.js';
import { buildRouteTestApp, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

let app: FastifyInstance;
let db: Db;
let cookie: string;

beforeEach(async () => {
  ({ app, db } = await buildRouteTestApp());
  cookie = await setupOwner(app);
});

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

function data(name = 'Youth Night'): Loose {
  return {
    name,
    logo: { light: PNG, dark: null },
    colors: {
      light: { background: '#fbf7f2', text: '#1d1a1b', accent: '#7a2e3a', overrides: {} },
      dark: null,
    },
    fonts: { heading: 'newsreader', headingItalic: true, body: 'inter', label: 'montserrat' },
    corners: 'soft',
  };
}
const file = (name?: string): Loose => ({ format: 'pco-playlist-sync-theme', version: 1, ...data(name) });

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, signedIn = true) =>
  app.inject({ method, url, ...(signedIn ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });

const stored = () => db.select().from(settingsTable).all().find((r) => r.key === 'customThemes')?.valueJson ?? '[]';
const auditOf = (action: string) => queryAudit(db, { action, limit: 50 }).items;

describe('GET /api/theme and /api/themes', () => {
  it('serves Default to a signed-out visitor, uncached, and guards the list', async () => {
    const res = await call('GET', '/api/theme', undefined, false);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ id: 'default', builtIn: true });
    expect((await call('GET', '/api/themes', undefined, false)).statusCode).toBe(401);
  });

  it('lists built-ins first, then custom themes in stored order', async () => {
    const a = (await call('POST', '/api/themes', data('A'))).json();
    const b = (await call('POST', '/api/themes', data('B'))).json();
    const list = (await call('GET', '/api/themes')).json();
    expect(list.activeId).toBe('default');
    expect(list.themes.map((t: Loose) => t.id)).toEqual([...BUILTIN_THEMES.map((t) => t.id), a.id, b.id]);
  });

  it('shows Default for an unknown stored themeId, on both routes', async () => {
    db.insert(settingsTable).values({ key: 'themeId', valueJson: JSON.stringify('gone') }).run();
    expect((await call('GET', '/api/theme', undefined, false)).json().id).toBe('default');
    expect((await call('GET', '/api/themes')).json().activeId).toBe('default');
  });
});

describe('choose, create, update, delete', () => {
  it('a created theme chosen as active is served to signed-out visitors, and never exposes the others', async () => {
    const mine = (await call('POST', '/api/themes', data('Mine'))).json();
    await call('POST', '/api/themes', data('Other'));
    const put = await call('PUT', '/api/theme', { id: mine.id });
    expect(put.statusCode, put.body).toBe(200);
    const pub = await call('GET', '/api/theme', undefined, false);
    expect(pub.json()).toMatchObject({ id: mine.id, builtIn: false, theme: { name: 'Mine' } });
    expect(pub.body).not.toContain('Other');
    expect(auditOf('theme.changed')[0]).toMatchObject({ before: { id: 'default' }, after: { id: mine.id } });
  });

  it('PUT /api/theme with an unknown id is 400 unknown_theme', async () => {
    const res = await call('PUT', '/api/theme', { id: 'nope' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('unknown_theme');
  });

  it('creates (201, uuid id), updates and audits without logo data', async () => {
    const created = await call('POST', '/api/themes', data('First'));
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const upd = await call('PUT', `/api/themes/${id}`, data('Renamed'));
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json()).toMatchObject({ id, builtIn: false, theme: { name: 'Renamed' } });
    const saved = auditOf('theme.saved');
    expect(saved).toHaveLength(2);
    expect(saved.every((e) => e.targetType === 'theme')).toBe(true);
  });

  it('PUT and DELETE on a built-in are 400 builtin_theme_readonly; unknown custom ids are 404', async () => {
    for (const res of [await call('PUT', '/api/themes/default', data()), await call('DELETE', '/api/themes/default')]) {
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('builtin_theme_readonly');
    }
    expect((await call('PUT', '/api/themes/nope', data())).statusCode).toBe(404);
    expect((await call('DELETE', '/api/themes/nope')).statusCode).toBe(404);
  });

  it('deleting the active theme falls back to Default and audits wasActive', async () => {
    const { id } = (await call('POST', '/api/themes', data())).json();
    await call('PUT', '/api/theme', { id });
    const del = await call('DELETE', `/api/themes/${id}`);
    expect(del.statusCode).toBe(204);
    expect((await call('GET', '/api/theme', undefined, false)).json().id).toBe('default');
    expect(auditOf('theme.deleted')[0]).toMatchObject({ targetId: id, after: { id, wasActive: true } });
  });

  it('deleting an inactive theme audits wasActive false', async () => {
    const { id } = (await call('POST', '/api/themes', data())).json();
    await call('DELETE', `/api/themes/${id}`);
    expect(auditOf('theme.deleted')[0]?.after).toEqual({ id, wasActive: false });
  });

  it('refuses a malformed save body with invalid_request', async () => {
    const res = await call('POST', '/api/themes', { name: '' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_request');
  });
});

describe('import', () => {
  it('accepts a valid theme file and audits theme.imported', async () => {
    const res = await call('POST', '/api/themes/import', file('Imported'));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ builtIn: false, theme: { name: 'Imported' } });
    expect(res.json().theme.format).toBeUndefined();
    expect(auditOf('theme.imported')).toHaveLength(1);
  });

  const mutations: [string, (f: Loose) => void][] = [
    ['wrong format', (f) => (f.format = 'x')],
    ['wrong version', (f) => (f.version = 2)],
    ['remote logo', (f) => (f.logo.light = 'https://example.com/a.png')],
    ['html logo', (f) => (f.logo.dark = 'data:text/html;base64,PHNjcmlwdD4=')],
    ['oversize logo', (f) => (f.logo.light = `data:image/png;base64,${Buffer.alloc(MAX_LOGO_BYTES + 1).toString('base64')}`)],
    ['unknown font', (f) => (f.fonts.body = 'comic-sans')],
    ['unknown corners', (f) => (f.corners = 'pointy')],
    ['long name', (f) => (f.name = 'x'.repeat(41))],
    ['malicious colour (CSS injection)', (f) => (f.colors.light.accent = 'red;}body{x:y')],
    ['short hex colour', (f) => (f.colors.light.background = '#fff')],
    ['non-hex colour', (f) => (f.colors.light.text = '#12345g')],
    ['malicious override colour', (f) => (f.colors.light.overrides = { page: 'red;}body{x:y' })],
    ['malicious dark colour', (f) => (f.colors.dark = { background: '#000000', text: '#ffffff', accent: 'url(x)', overrides: {} })],
    ['unknown override token', (f) => (f.colors.light.overrides = { notAToken: '#000000' })],
    ['extra top-level key', (f) => (f.extra = 1)],
    ['extra logo key', (f) => (f.logo.extra = 1)],
    ['extra colors key', (f) => (f.colors.extra = 1)],
    ['extra palette key', (f) => (f.colors.light.extra = 1)],
    ['extra fonts key', (f) => (f.fonts.extra = 1)],
  ];
  it.each(mutations)('refuses a file with %s and stores nothing', async (_n, mutate) => {
    const f = file();
    mutate(f);
    const res = await call('POST', '/api/themes/import', f);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'invalid_theme_file',
      error: 'This isn’t a theme file this app can read.',
      issues: expect.any(Array),
    });
    expect(stored()).toBe('[]');
  });

  it('refuses non-object bodies', async () => {
    const res = await call('POST', '/api/themes/import', [] as unknown as object);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_theme_file');
  });

  it('refuses the same malicious colours and extra keys on create', async () => {
    for (const mutate of [
      (d: Loose) => (d.colors.light.accent = 'red;}body{x:y'),
      (d: Loose) => (d.colors.light.accent = '#fff'),
      (d: Loose) => (d.colors.light.accent = '#12345g'),
      (d: Loose) => (d.extra = 1),
      (d: Loose) => (d.colors.light.extra = 1),
    ]) {
      const d = data();
      mutate(d);
      const res = await call('POST', '/api/themes', d);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('invalid_request');
    }
    expect(stored()).toBe('[]');
  });
});

describe('limits and audit', () => {
  it('the 21st create and the 21st import are 409 too_many_themes', async () => {
    for (let i = 0; i < 20; i++) expect((await call('POST', '/api/themes', data(`T${i}`))).statusCode).toBe(201);
    for (const res of [await call('POST', '/api/themes', data('21')), await call('POST', '/api/themes/import', file('21'))]) {
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('too_many_themes');
    }
    expect(JSON.parse(stored())).toHaveLength(20);
  });

  it('every theme action writes an audit row and none holds logo data', async () => {
    const a = (await call('POST', '/api/themes', data('A'))).json();
    await call('POST', '/api/themes/import', file('B'));
    await call('PUT', '/api/theme', { id: a.id });
    await call('PUT', `/api/themes/${a.id}`, data('A2'));
    await call('DELETE', `/api/themes/${a.id}`);
    for (const action of ['theme.saved', 'theme.imported', 'theme.changed', 'theme.deleted']) {
      expect(auditOf(action).length, action).toBeGreaterThan(0);
    }
    expect(queryAudit(db, { limit: 100 }).items.map((e) => JSON.stringify(e)).join('\n')).not.toContain('data:image');
    expect(auditOf('settings.changed').some((e) => e.targetId === 'customThemes' || e.targetId === 'themeId')).toBe(false);
  });

  it('writes are refused when signed out', async () => {
    expect((await call('POST', '/api/themes', data(), false)).statusCode).toBe(401);
    expect((await call('PUT', '/api/theme', { id: 'default' }, false)).statusCode).toBe(401);
  });
});
