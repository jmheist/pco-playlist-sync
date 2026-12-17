import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadOrCreateInstallId } from '../../../src/server/reporting/installId.js';
import { makeTempDir } from '../../helpers/db.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('loadOrCreateInstallId', () => {
  it('creates the file once (mode 0600) and returns the same id afterwards', () => {
    const { dir } = makeTempDir();
    const first = loadOrCreateInstallId(dir);
    expect(first).toMatch(UUID_V4);
    expect(existsSync(join(dir, 'install-id'))).toBe(true);
    expect(statSync(join(dir, 'install-id')).mode & 0o777).toBe(0o600);
    expect(loadOrCreateInstallId(dir)).toBe(first);
  });

  it('replaces a file holding garbage with a new uuid', () => {
    const { dir } = makeTempDir();
    writeFileSync(join(dir, 'install-id'), 'not a uuid');
    const id = loadOrCreateInstallId(dir);
    expect(id).toMatch(UUID_V4);
    expect(readFileSync(join(dir, 'install-id'), 'utf8').trim()).toBe(id);
    expect(loadOrCreateInstallId(dir)).toBe(id);
  });
});
