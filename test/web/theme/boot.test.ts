import html from '../../../src/web/index.html?raw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const match = /<script id="theme-boot">([\s\S]*?)<\/script>/.exec(html);
const run = () => new Function(match![1]!)();

const cache = {
  v: 1,
  vars: { light: { '--paper': '#faf9f6' }, dark: { '--paper': '#0b0b0b' } },
  favicon: { light: 'data:image/png;base64,AAAA', dark: null },
};

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-mode');
  document.head.querySelectorAll('link[rel="icon"]').forEach((l) => l.remove());
  document.head.insertAdjacentHTML('beforeend', '<link rel="icon" href="data:,">');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});

describe('theme-boot script', () => {
  it('is present, inline and short', () => {
    expect(match).not.toBeNull();
    expect(match![1]!.trim().split('\n').length).toBeLessThan(40);
    expect(html.indexOf('theme-boot')).toBeLessThan(html.indexOf('</head>'));
  });

  it('applies the cached dark variables when colorMode is dark', () => {
    localStorage.setItem('pps.theme.v1', JSON.stringify(cache));
    localStorage.setItem('pps.colorMode', 'dark');
    run();
    expect(document.documentElement.style.getPropertyValue('--paper')).toBe('#0b0b0b');
    expect(document.documentElement.dataset.mode).toBe('dark');
  });

  it('applies the favicon when cached', () => {
    localStorage.setItem('pps.theme.v1', JSON.stringify(cache));
    localStorage.setItem('pps.colorMode', 'light');
    run();
    expect(document.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe('data:image/png;base64,AAAA');
  });

  it('follows the system when mode is system', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    run();
    expect(document.documentElement.dataset.mode).toBe('dark');
  });

  it('survives broken JSON', () => {
    localStorage.setItem('pps.theme.v1', '{not json');
    expect(run).not.toThrow();
    expect(document.documentElement.dataset.mode).toBeTruthy();
  });

  it('survives localStorage throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(run).not.toThrow();
  });

  describe('hostile cache', () => {
    const put = (c: unknown) => {
      localStorage.setItem('pps.theme.v1', JSON.stringify(c));
      localStorage.setItem('pps.colorMode', 'light');
    };
    const style = () => document.documentElement.style;

    it('ignores keys that are not --* names', () => {
      put({ ...cache, vars: { ...cache.vars, light: { '--paper': '#faf9f6', 'background-image': 'red', display: 'none' } } });
      run();
      expect(style().getPropertyValue('--paper')).toBe('#faf9f6');
      expect(style().getPropertyValue('background-image')).toBe('');
      expect(style().getPropertyValue('display')).toBe('');
    });

    it('ignores hostile values', () => {
      put({ ...cache, vars: { ...cache.vars, light: { '--paper': 'url(https://evil.test/x)', '--ink': 'red; x: y', '--line': '#fff' } } });
      run();
      expect(style().getPropertyValue('--paper')).toBe('');
      expect(style().getPropertyValue('--ink')).toBe('');
      expect(style().getPropertyValue('--line')).toBe('#fff');
    });

    it('ignores non-object vars', () => {
      put({ ...cache, vars: { light: 'abc', dark: 'abc' } });
      run();
      expect(style().getPropertyValue('0')).toBe('');
      expect(document.documentElement.dataset.mode).toBe('light');
    });

    it.each(['https://evil.test/i.png', 'javascript:alert(1)', 'data:text/html;base64,AAAA'])('ignores favicon %s', (icon) => {
      put({ ...cache, favicon: { light: icon, dark: icon } });
      run();
      expect(document.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe('data:,');
    });
  });
});
