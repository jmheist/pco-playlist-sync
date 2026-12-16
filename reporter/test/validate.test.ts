import { describe, expect, it } from 'vitest';
import { validateReport } from '../src/validate.js';
import { report } from './helpers.js';

const clone = () => JSON.parse(JSON.stringify(report())) as Record<string, any>;

describe('validateReport', () => {
  it('accepts the spec example', () => {
    expect(validateReport(report())).toEqual(report());
  });
  it('accepts an empty errors object', () => {
    expect(validateReport(report({ errors: {} }))).not.toBeNull();
  });
  it('rejects non-objects', () => {
    for (const v of [null, 'x', 5, [], undefined]) expect(validateReport(v)).toBeNull();
  });
  it('rejects an unknown top-level key', () => {
    expect(validateReport({ ...report(), extra: 1 })).toBeNull();
  });
  it('rejects a missing top-level key', () => {
    const r = clone(); delete r.users;
    expect(validateReport(r)).toBeNull();
  });
  it('rejects an unknown nested key', () => {
    const r = clone(); r.playlists.extra = 1;
    expect(validateReport(r)).toBeNull();
    const s = clone(); s.settings.extra = 1;
    expect(validateReport(s)).toBeNull();
  });
  it('rejects bad numbers', () => {
    for (const bad of [-1, 1.5, 1_000_001, '3', null, NaN]) {
      const r = clone(); r.users = bad;
      expect(validateReport(r), String(bad)).toBeNull();
    }
    const nested = clone(); nested.syncs.runs = -1;
    expect(validateReport(nested)).toBeNull();
    expect(validateReport(report({ users: 1_000_000 }))).not.toBeNull();
  });
  it('rejects schema 2', () => {
    expect(validateReport({ ...report(), schema: 2 })).toBeNull();
  });
  it('rejects an installId that is not a uuid', () => {
    expect(validateReport(report({ installId: 'not-a-uuid' }))).toBeNull();
  });
  it('rejects an uppercase installId', () => {
    expect(validateReport(report({ installId: '3F2B8C1E-5A4D-4E6F-9B7A-1C2D3E4F5A6B' }))).toBeNull();
  });
  it('rejects __proto__ and constructor keys, top level and nested', () => {
    for (const key of ['__proto__', 'constructor']) {
      const top = JSON.parse(JSON.stringify(report()).replace(/^\{/, `{"${key}":{"x":1},`));
      expect(validateReport(top), `top ${key}`).toBeNull();
      const nested = JSON.parse(JSON.stringify(report()).replace('"playlists":{', `"playlists":{"${key}":1,`));
      expect(validateReport(nested), `nested ${key}`).toBeNull();
      const errs = JSON.parse(JSON.stringify(report()).replace('"errors":{', `"errors":{"${key}":1,`));
      expect(validateReport(errs), `errors ${key}`).toBeNull();
    }
  });
  it('rejects an errors key outside the kind list', () => {
    const r = clone(); r.errors = { 'my message': 1 };
    expect(validateReport(r)).toBeNull();
  });
  it('rejects bad appVersion values', () => {
    expect(validateReport(report({ appVersion: '1'.repeat(41) }))).toBeNull();
    expect(validateReport(report({ appVersion: '1.0 beta' }))).toBeNull();
    expect(validateReport(report({ appVersion: '' }))).toBeNull();
    expect(validateReport(report({ appVersion: '1'.repeat(40) }))).not.toBeNull();
  });
  it('rejects bad enums and arch', () => {
    const r = clone(); r.updateChannel = 'nightly';
    expect(validateReport(r)).toBeNull();
    expect(validateReport(report({ arch: 'https://evil.test/x' }))).toBeNull();
  });
});
