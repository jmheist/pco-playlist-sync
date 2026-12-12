import { describe, expect, it } from 'vitest';
import { bestTextOn, contrast, ensureContrast, formatRatio, isHex, mix } from '../../../src/shared/theme/colors.js';

describe('colors', () => {
  it('validates #rrggbb only', () => {
    expect(isHex('#a1B2c3')).toBe(true);
    expect(isHex('#abc')).toBe(false);
    expect(isHex('a1b2c3')).toBe(false);
    expect(isHex('#a1b2c3ff')).toBe(false);
  });

  it('mixes per channel, t being the share of b', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#102030', '#ffffff', 0)).toBe('#102030');
    expect(mix('#102030', '#ffffff', 1)).toBe('#ffffff');
  });

  it('computes WCAG contrast', () => {
    expect(contrast('#000000', '#ffffff')).toBe(21);
    expect(contrast('#ffffff', '#000000')).toBe(21);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.478, 2);
  });

  it('ensureContrast steps toward the better extreme only as far as needed', () => {
    expect(ensureContrast('#a88e5c', '#f5f2ec', 3)).toBe('#a08757');
    expect(ensureContrast('#7a2e3a', '#100e0f')).toBe('#a26d75');
    expect(ensureContrast('#1f6b57', '#ffffff')).toBe('#1f6b57');
  });

  it('ensureContrast returns the extreme for a colour identical to the background', () => {
    expect(ensureContrast('#ffffff', '#ffffff')).toBe('#000000');
    expect(ensureContrast('#000000', '#000000')).toBe('#ffffff');
  });

  it('picks the better text colour', () => {
    expect(bestTextOn('#1f6b57')).toBe('#ffffff');
    expect(bestTextOn('#c4a978')).toBe('#000000');
  });

  it('formats ratios rounding down so a failing pair never shows as passing', () => {
    expect(formatRatio(4.49)).toBe('4.4');
    expect(formatRatio(21)).toBe('21.0');
  });
});
