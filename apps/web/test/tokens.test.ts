import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// WCAG 2.2 AA text contrast of the design tokens in both themes (ux-benchmark §7.11 "Contrast"), computed from
// apps/web/src/styles/tokens.css. axe checks rendered pages; this checks every pair, including ones no e2e reaches.
const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
function block(selector: string): Record<string, string> {
  const body = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!.trim()]));
}
const themes = { light: block(':root'), dark: block('.dark') };
/** A token's colour, following `var(--other)` references within the theme. */
const colour = (tokens: Record<string, string>, name: string): string => { const value = tokens[name]!; const ref = /^var\(--([\w-]+)\)$/.exec(value); return ref ? colour(tokens, ref[1]!) : value; };

/** oklch(L C H) → relative luminance (WCAG 2.x), through OKLab and linear sRGB (clamped to the gamut). */
function luminance(value: string): number {
  const match = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (!match) throw new Error(`Not an opaque oklch() colour: ${value}`);
  const [l, c, h] = [Number(match[1]), Number(match[2]), Number(match[3]) * Math.PI / 180];
  const a = c * Math.cos(h); const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_);
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_);
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const contrast = (one: string, two: string) => { const [x, y] = [luminance(one), luminance(two)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

// [text token, background token]: every pair the components put text on.
const TEXT_PAIRS: [string, string][] = [
  ['foreground', 'background'], ['card-foreground', 'card'], ['popover-foreground', 'popover'],
  ['muted-foreground', 'background'], ['muted-foreground', 'card'], ['muted-foreground', 'muted'],
  ['primary-foreground', 'primary'], ['secondary-foreground', 'secondary'], ['accent-foreground', 'accent'],
  ['destructive', 'background'], ['destructive', 'card'],
  ['sidebar-foreground', 'sidebar'], ['sidebar-accent-foreground', 'sidebar-accent'],
  // The accent text colour: the active navigation link, the workflow step numbers, the operator card icon.
  ['text-accent', 'sidebar-accent'], ['text-accent', 'background'], ['text-accent', 'muted'],
  // The test-mode banner of the workspace (PR-40).
  ['test-mode-foreground', 'test-mode'],
];
// `sidebar-primary` is only a border (the active link's left edge), so `sidebar-primary-foreground` is not checked.

describe('design tokens', () => {
  it('parses both themes', () => {
    expect(Object.keys(themes.light).length).toBeGreaterThan(30);
    expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
    expect(contrast('oklch(1 0 0)', 'oklch(0 0 0)')).toBeCloseTo(21, 0);
    expect(contrast('oklch(.556 0 0)', 'oklch(.97 0 0)')).toBeLessThan(4.5); // shadcn's muted text on muted: 4.34
  });

  for (const [theme, tokens] of Object.entries(themes)) {
    it(`keeps every text pair at 4.5:1 or more in the ${theme} theme (WCAG 1.4.3)`, () => {
      const failures = TEXT_PAIRS.map(([text, background]) => ({ pair: `${text} on ${background}`, ratio: Math.round(contrast(colour(tokens, text), colour(tokens, background)) * 100) / 100 })).filter(({ ratio }) => ratio < 4.5);
      expect(failures).toEqual([]);
    });
  }
});
