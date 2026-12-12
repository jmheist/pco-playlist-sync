import { describe, expect, it } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { loadConfig } from '../../src/server/config.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { baseConfig, buildTestApp } from '../helpers/app.js';
import { makeTempDir } from '../helpers/db.js';

describe('health', () => {
  it('GET /api/health returns ok and version', async () => {
    const app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', version: pkg.version });
    await app.close();
  });
});

describe('loadConfig', () => {
  it('loadConfig defaults', () => {
    expect(loadConfig({})).toMatchObject({ port: 8888, dataDir: '/data', publicUrl: null });
  });
  it('reads env overrides', () => {
    expect(
      loadConfig({ PORT: '9000', DATA_DIR: '/tmp/x', PUBLIC_URL: 'https://a.b', LOG_LEVEL: 'debug' }),
    ).toMatchObject({ port: 9000, dataDir: '/tmp/x', publicUrl: 'https://a.b', logLevel: 'debug' });
  });
  it('defaults TLS off, no proxy trust and the real upstream hosts', () => {
    expect(loadConfig({})).toMatchObject({
      tlsMode: 'off',
      publicHostname: null,
      trustProxy: false,
      pcoBaseUrl: 'https://api.planningcenteronline.com',
      spotifyApiBaseUrl: 'https://api.spotify.com',
      spotifyAccountsBaseUrl: 'https://accounts.spotify.com',
    });
  });
  it('reads TLS, proxy and base-URL overrides', () => {
    expect(
      loadConfig({
        TLS_MODE: 'selfsigned',
        PUBLIC_HOSTNAME: 'sync.lan',
        TRUST_PROXY: 'true',
        PCO_BASE_URL: 'http://127.0.0.1:9001/',
        SPOTIFY_API_BASE_URL: 'http://127.0.0.1:9002',
        SPOTIFY_ACCOUNTS_BASE_URL: 'http://127.0.0.1:9003',
      }),
    ).toMatchObject({
      tlsMode: 'selfsigned',
      publicHostname: 'sync.lan',
      trustProxy: true,
      pcoBaseUrl: 'http://127.0.0.1:9001',
      spotifyApiBaseUrl: 'http://127.0.0.1:9002',
      spotifyAccountsBaseUrl: 'http://127.0.0.1:9003',
    });
  });
  it('rejects an unknown TLS_MODE, TRUST_PROXY value or base URL', () => {
    expect(() => loadConfig({ TLS_MODE: 'acme' })).toThrow(/TLS_MODE/);
    expect(() => loadConfig({ TRUST_PROXY: 'maybe' })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ PCO_BASE_URL: 'ftp://x' })).toThrow(/PCO_BASE_URL/);
  });
});

describe('security headers', () => {
  it('sets anti-framing and referrer headers on API, static and error responses', async () => {
    const { dir } = makeTempDir();
    const web = join(dir, 'web');
    mkdirSync(web);
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>PCO Playlist Sync</title>');
    const app = await buildApp({ config: { ...baseConfig(), dataDir: dir }, version: pkg.version, webDir: web });
    try {
      for (const url of ['/', '/api/health', '/api/nope']) {
        const res = await app.inject({ method: 'GET', url });
        expect(res.headers['x-frame-options'], url).toBe('DENY');
        expect(res.headers['content-security-policy'], url).toBe("frame-ancestors 'none'");
        expect(res.headers['referrer-policy'], url).toBe('no-referrer');
      }
      expect((await app.inject({ method: 'GET', url: '/' })).body).toContain('PCO Playlist Sync');
    } finally {
      await app.close();
    }
  });
});
