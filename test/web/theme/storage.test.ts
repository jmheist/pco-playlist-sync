import { beforeEach, describe, expect, it } from 'vitest';
import { readThemeCache, sanitizeThemeCache } from '../../../src/web/theme/storage';

const good = { v: 1, vars: { light: { '--paper': '#fff' }, dark: { '--paper': '#000' } }, favicon: { light: 'data:image/png;base64,AA', dark: null } };

describe('sanitizeThemeCache', () => {
  it('keeps a good cache', () => expect(sanitizeThemeCache(good)).toEqual(good));
  it('drops hostile keys, values and favicons', () => {
    const c = sanitizeThemeCache({
      v: 1,
      vars: { light: { display: 'none', '--a': 'url(x)', '--b': 'a;b', '--c': '#fff' }, dark: {} },
      favicon: { light: 'https://evil.test/a.png', dark: 'javascript:alert(1)' },
    });
    expect(c).toEqual({ v: 1, vars: { light: { '--c': '#fff' }, dark: {} }, favicon: { light: null, dark: null } });
  });
  it.each([null, 'x', { v: 2 }, { v: 1, vars: { light: 'abc', dark: {} } }, { v: 1, vars: { light: [], dark: {} } }])('refuses %j', (x) =>
    expect(sanitizeThemeCache(x)).toBeNull(),
  );
});

describe('readThemeCache', () => {
  beforeEach(() => localStorage.clear());
  it('returns null for broken JSON', () => {
    localStorage.setItem('pps.theme.v1', '{nope');
    expect(readThemeCache()).toBeNull();
  });
});
