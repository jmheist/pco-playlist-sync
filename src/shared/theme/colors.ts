/** Colour maths for themes. Pure; no imports. Hex is `#rrggbb` only, lower-case. */

export type Hex = string;

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHex(s: string): boolean {
  return HEX.test(s);
}

function channels(h: Hex): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex(c: readonly number[]): Hex {
  return `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

/** Per sRGB channel `a + (b - a) * t`, rounded. `t` is the share of `b`. */
export function mix(a: Hex, b: Hex, t: number): Hex {
  const x = channels(a);
  const y = channels(b);
  return toHex(x.map((v, i) => Math.round(v + (y[i]! - v) * t)));
}

export function luminance(h: Hex): number {
  const [r, g, b] = channels(h).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Hex, b: Hex): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function bestTextOn(bg: Hex): Hex {
  return contrast('#ffffff', bg) >= contrast('#000000', bg) ? '#ffffff' : '#000000';
}

/**
 * Nudge `c` toward black or white (whichever reads better on `bg`) until it reaches `target`.
 * A colour identical to the background has no hue to preserve, so it jumps straight to the extreme.
 * If the target can't be reached, returns the extreme (the warning still shows).
 */
export function ensureContrast(c: Hex, bg: Hex, target = 4.5): Hex {
  if (contrast(c, bg) >= target) return c;
  const dir = contrast('#000000', bg) >= contrast('#ffffff', bg) ? '#000000' : '#ffffff';
  if (c.toLowerCase() === bg.toLowerCase()) return dir;
  for (let i = 1; i <= 20; i++) {
    const m = mix(c, dir, i * 0.05);
    if (contrast(m, bg) >= target) return m;
  }
  return dir;
}

/** Truncates, so 4.49 shows as 4.4 and never as a passing 4.5. */
export function formatRatio(r: number): string {
  return (Math.floor(r * 10) / 10).toFixed(1);
}
