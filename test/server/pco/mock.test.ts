import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { createPcoHttp, type JsonApiResource } from '../../../src/server/pco/http.js';
import { createPcoMock } from '../../mocks/pco.js';

const mock = createPcoMock();
const server = setupServer(...mock.handlers);
const pco = createPcoHttp({ appId: 'a', secret: 'b' });
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mock.reset());
afterAll(() => server.close());

describe('mock PCO', () => {
  it('serves org, service types, future plans and paged results', async () => {
    expect((await pco.get<JsonApiResource>('/services/v2')).data.attributes.time_zone).toBe('America/Chicago');
    expect(await pco.getAll('/services/v2/service_types')).toHaveLength(2);
    const future = await pco.getAll<JsonApiResource>('/services/v2/service_types/100/plans', { filter: 'future', per_page: '1' });
    expect(future.map((p) => p.id)).toEqual(['5002', '5003']);
    const past = await pco.getAll<JsonApiResource>('/services/v2/service_types/100/plans', { filter: 'past' });
    expect(past.map((p) => p.id)).toEqual(['5001']);
  });

  it('serves items with included song/arrangement/key, and attachments', async () => {
    const doc = await pco.get<JsonApiResource[]>('/services/v2/service_types/100/plans/5002/items', { include: 'song,arrangement,key' });
    expect(doc.data).toHaveLength(5);
    expect(doc.included?.map((i) => i.type).sort()).toEqual(['Arrangement', 'Key', 'Song', 'Song']);
    expect(await pco.getAll('/services/v2/songs/300/attachments')).toHaveLength(1);
    expect(await pco.getAll('/services/v2/songs/300/arrangements/400/attachments')).toHaveLength(1);
    expect(await pco.getAll('/services/v2/service_types/100/plans/5002/plan_times')).toHaveLength(2);
    expect((await pco.get<JsonApiResource>('/services/v2/service_types/100/plans/5002')).data.id).toBe('5002');
  });

  it('records and rejects any non-GET to the PCO host', async () => {
    const res = await fetch('https://api.planningcenteronline.com/services/v2/songs', { method: 'POST', body: '{}' });
    expect(res.status).toBe(500);
    expect(() => mock.assertNoWrites()).toThrow(/PCO write attempted: POST/);
    mock.state.violations.length = 0; // deliberate; the global guard would otherwise fail this test
  });

  it('guards any planningcenteronline.com host and scheme', async () => {
    const res = await fetch('http://services.planningcenteronline.com/services/v2/songs/1', { method: 'DELETE' });
    expect(res.status).toBe(500);
    expect(mock.state.violations).toHaveLength(1);
    mock.state.violations.length = 0;
  });

  it('only ever records GET requests', async () => {
    await pco.getAll('/services/v2/service_types');
    expect(mock.state.requests.length).toBeGreaterThan(0);
    expect(mock.state.violations).toEqual([]);
  });
});
