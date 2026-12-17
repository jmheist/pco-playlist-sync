import { describe, expect, it } from 'vitest';
import { DEFAULT_REPORTING_URL, loadConfig } from '../../src/server/config.js';

describe('loadConfig: usage reporting', () => {
  it('defaults to not forced off and the developer\'s reporting Worker', () => {
    const c = loadConfig({});
    expect(c.reportingForcedOff).toBe(false);
    expect(DEFAULT_REPORTING_URL).toBe('https://pco-playlist-sync-reports.pco-playlist-sync-reporter.workers.dev');
    expect(c.reportingUrl).toBe(DEFAULT_REPORTING_URL);
  });

  it.each(['off', '0', 'false', 'no', 'OFF'])('REPORTING=%s forces reporting off', (v) => {
    expect(loadConfig({ REPORTING: v }).reportingForcedOff).toBe(true);
  });

  it.each(['on', '1', 'true', 'yes', ''])('REPORTING=%j leaves it on', (v) => {
    expect(loadConfig({ REPORTING: v }).reportingForcedOff).toBe(false);
  });

  it('rejects an unknown REPORTING value', () => {
    expect(() => loadConfig({ REPORTING: 'maybe' })).toThrow(/REPORTING/);
  });

  it('takes REPORTING_URL, trimming trailing slashes, and rejects non-http URLs', () => {
    expect(loadConfig({ REPORTING_URL: 'https://r.example/' }).reportingUrl).toBe('https://r.example');
    expect(loadConfig({ REPORTING_URL: '' }).reportingUrl).toBe(DEFAULT_REPORTING_URL);
    expect(() => loadConfig({ REPORTING_URL: 'ftp://x' })).toThrow(/REPORTING_URL/);
  });
});
