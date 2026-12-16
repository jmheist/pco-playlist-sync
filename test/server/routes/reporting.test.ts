import { describe, expect, it } from 'vitest';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { buildRouteTestApp, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

describe('reporting API', () => {
  it('GET returns the defaults', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'GET', url: '/api/reporting', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ enabled: true, noticeSeen: false, forcedOff: false, lastSentAt: null, lastBody: null });
  });

  it('GET derives lastSentAt and lastBody from the stored last report', async () => {
    const { app, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    services.settings.set('reportingLastReport', { sentAt: 1234, body: JSON.stringify({ schema: 1, users: 2 }) }, { kind: 'system' });
    const res = await app.inject({ method: 'GET', url: '/api/reporting', headers: { cookie } });
    expect(res.json()).toMatchObject({ lastSentAt: 1234, lastBody: { schema: 1, users: 2 } });
  });

  it('GET answers lastBody null when the stored body is corrupt', async () => {
    const { app, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    services.settings.set('reportingLastReport', { sentAt: 99, body: '{not json' }, { kind: 'system' });
    const res = await app.inject({ method: 'GET', url: '/api/reporting', headers: { cookie } });
    expect(res.json()).toMatchObject({ lastSentAt: 99, lastBody: null });
  });

  it('PATCH stores the change and audits it as settings.changed', async () => {
    const { app, services, db } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'PATCH', url: '/api/reporting', headers: { cookie }, payload: { noticeSeen: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ enabled: true, noticeSeen: true });
    expect(services.settings.get('reportingNoticeSeen')).toBe(true);
    const rows = queryAudit(db, { action: 'settings.changed', limit: 50 }).items;
    expect(rows.some((r) => r.targetId === 'reportingNoticeSeen')).toBe(true);

    const off = await app.inject({ method: 'PATCH', url: '/api/reporting', headers: { cookie }, payload: { enabled: false } });
    expect(off.json().enabled).toBe(false);
  });

  it('PATCH enabled true or false also marks the notice seen', async () => {
    for (const enabled of [true, false]) {
      const { app, services } = await buildRouteTestApp();
      const cookie = await setupOwner(app);
      expect(services.settings.get('reportingNoticeSeen')).toBe(false);
      const res = await app.inject({ method: 'PATCH', url: '/api/reporting', headers: { cookie }, payload: { enabled } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ enabled, noticeSeen: true });
      expect(services.settings.get('reportingNoticeSeen')).toBe(true);
    }
  });

  it('PATCH rejects an empty body and unknown keys with 400', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    for (const payload of [{}, { x: 1 }, { reportingLastReport: null }]) {
      const res = await app.inject({ method: 'PATCH', url: '/api/reporting', headers: { cookie }, payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it('requires a signed-in user', async () => {
    const { app } = await buildRouteTestApp();
    expect((await app.inject({ method: 'GET', url: '/api/reporting' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PATCH', url: '/api/reporting', payload: { enabled: false } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/diagnostics' })).statusCode).toBe(401);
  });

  it('when forced off: GET says so and PATCH is 409 reporting_forced_off', async () => {
    const { app } = await buildRouteTestApp({ config: { reportingForcedOff: true } });
    const cookie = await setupOwner(app);
    const get = await app.inject({ method: 'GET', url: '/api/reporting', headers: { cookie } });
    expect(get.json().forcedOff).toBe(true);
    const patch = await app.inject({ method: 'PATCH', url: '/api/reporting', headers: { cookie }, payload: { enabled: true } });
    expect(patch.statusCode).toBe(409);
    expect(patch.json()).toMatchObject({ code: 'reporting_forced_off' });
  });

  it('GET /api/diagnostics returns the text', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'GET', url: '/api/diagnostics', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toMatch(/^<!-- Describe what went wrong above this line\. -->/);
  });
});
