import { contrastRatio, mixColors } from '../../color';
import type { PaintRecipes } from '../../paintRecipes';
import { paintColor } from '../../theme';
import type { Theme } from '../../types/theme';
import { palettePerceptualDistance } from '../../colorDistance';

/** How far (OKLab × 100) neighbouring segments of one focus-look column stay apart: the focus and base ramps a ramp step, the quiet ramp of the other categories less. */
const FOCUS_RAMP_STEP = { focus: 10, base: 10, rest: 3 } as const;

const focusRampsByTheme = new WeakMap<Theme, Map<string, string[]>>();

/**
 * The fills of a stacked column in the metric stack focus look, from the first measure up. The focus runs from
 * the accent, deepened toward the ink, through the accent washed toward the page to the light neutral. The base
 * window runs from the strong neutral to the light neutral. The other categories run from the light neutral,
 * a step toward the strong neutral, to the light neutral washed toward the page. Each part stands out from the
 * page less than the part before it, and the last one still shows. The first ramp whose parts all sit a ramp step
 * apart wins; where none does, the ramp with the widest smallest step. On a dark page the light neutral that ends
 * the focus and the base ramp steps toward the page as far as the order needs. A single measure takes the state's
 * own colour: the accent, the strong neutral or the light neutral. Decided in the theme painted in.
 */
function focusRampColors(theme: Theme, state: 'focus' | 'base' | 'rest', count: number): string[] {
  let known = focusRampsByTheme.get(theme);
  if (!known) focusRampsByTheme.set(theme, known = new Map());
  const key = `${state}:${count}`;
  let colors = known.get(key);
  if (!colors) known.set(key, colors = focusRampSearch(theme, state, count));
  return colors;
}

function focusRampSearch(theme: Theme, state: 'focus' | 'base' | 'rest', count: number): string[] {
  const page = theme.color.background, ink = theme.color.ink;
  const accent = paintColor(theme, { token: 'focus' }), strong = paintColor(theme, { token: 'neutralMark' }), light = paintColor(theme, { token: 'rest' });
  if (count < 2) return [state === 'focus' ? accent : state === 'base' ? strong : light];
  const at = (from: string, to: string) => Array.from({ length: count }, (_, i) => mixColors(to, from, i / (count - 1)));
  const spreads = Array.from({ length: 11 }, (_, i) => i * 0.05);
  const apart = (a: string, b: string) => palettePerceptualDistance(a, b, 'normal');
  const floor = state === 'rest' ? 1 : Math.min(1.4, contrastRatio(light, page));
  const pick = (ramps: string[][], step: number, clear: (colors: string[]) => boolean = () => true): string[] => {
    let best = ramps[0]!, widest = -1;
    for (const colors of ramps) {
      const shown = colors.map(color => contrastRatio(color, page));
      const ordered = shown.every((contrast, i) => contrast >= floor && (i === 0 || contrast < shown[i - 1]!)) && clear(colors);
      const closest = Math.min(...colors.flatMap((color, i) => colors.slice(i + 1).map(other => apart(color, other))));
      if (ordered && closest >= step) return colors;
      // An ordered ramp beats one that turns back; the page counts as one more colour to stay apart from.
      const width = ordered ? 1000 + closest : Math.min(closest, ...colors.map(color => apart(color, page)));
      if (width > widest) { widest = width; best = colors; }
    }
    return best;
  };
  if (state === 'rest') return pick(spreads.map(spread => at(mixColors(strong, light, 0.1 + spread), mixColors(light, page, 0.35 + spread))), FOCUS_RAMP_STEP.rest);
  const darkPage = contrastRatio(page, '#FFFFFF') > contrastRatio(page, '#000000');
  const ends = [light, ...(darkPage ? [0.15, 0.3, 0.45, 0.6].map(wash => mixColors(page, light, wash)) : [])];
  const base = pick(ends.flatMap(end => spreads.map(spread => at(mixColors(strong, ink, 1 - 1.6 * spread), end))), FOCUS_RAMP_STEP.base);
  if (state === 'base') return base;
  // The focus deepens its accent toward the ink, less where that brings it near the base column (a dark page).
  const washes = [...spreads.map(spread => 0.55 + spread), ...spreads.slice(1, 10).map(spread => 0.55 - spread)];
  const focus = ends.flatMap(end => [0.75, 0.85, 1].flatMap(deep => washes.map(wash => Array.from({ length: count }, (_, i) =>
    i === 0 ? mixColors(accent, ink, deep) : i === count - 1 ? end : mixColors(accent, page, 1 - wash * i / (count - 2 || 1))))));
  return pick(focus, FOCUS_RAMP_STEP.focus, colors => apart(colors[0]!, base[0]!) >= FOCUS_RAMP_STEP.focus);
}

export const focusPaints: PaintRecipes = { colors: { 'focus-ramp': (theme, source) => focusRampColors(theme, source.state, source.count)[source.index]! } };
