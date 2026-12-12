import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createPcoHttp } from '../../../src/server/pco/http.js';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('PCO write guard', () => {
  it('pco module only issues GET', () => {
    const src = walk('src/server/pco').map((f) => readFileSync(f, 'utf8')).join('\n');
    // Any `method` property whose value is not the literal 'GET' (covers variables, templates).
    expect(src).not.toMatch(/\bmethod\s*:\s*(?!['"]GET['"])\S/);
    expect(src).not.toMatch(/\bmethod\s*[,}]/); // shorthand property
    expect(src).not.toMatch(/\.method\s*=/);
  });

  it('PcoHttp exposes only get and getAll', () => {
    const http = createPcoHttp({ appId: 'a', secret: 'b' });
    expect(Object.keys(http).sort()).toEqual(['get', 'getAll']);
  });

  it('no file outside src/server/pco references the PCO host', () => {
    const offenders = walk('src')
      .filter((f) => !f.startsWith('src/server/pco/'))
      .filter((f) => /planningcenteronline\.com/i.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
