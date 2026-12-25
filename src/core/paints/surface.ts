import { contrastRatio, mixColors, tint } from '../color';
import { markVisibilityFloor } from '../markVisibility';
import type { Paint } from '../types/scene';
import type { PaintRecipes } from '../paintRecipes';
import type { Theme } from '../types/theme';
import { paintColor, paintTokenColor, resolveSurface } from '../theme';

/**
 * A fill that separates from the page and the page-like surfaces it may lie
 * on without an outline: a pale status bar deepens toward the mark ink
 * until it clears the page floor on each of them; a fill that already does
 * stays as it is.
 */
export function surfaceFloorPaint(base: Paint, surfaces: Paint[]): Paint {
  return { token: 'css' in base ? 'background' : base.token, theme: { kind: 'surface-floor', base, surfaces } };
}

function surfaceFloorColor(theme: Theme, base: string, surfaces: string[]): string {
  const grounds = [theme.color.background, ...surfaces];
  // A little over the floor, so the mark-visibility check never lands on the edge.
  const floor = markVisibilityFloor(theme.color.background) + 0.05;
  const markInk = paintTokenColor(theme, 'markInk');
  for (let step = 0; step <= 50; step++) {
    const fill = step === 0 ? base : mixColors(markInk, base, step / 50);
    if (grounds.every((ground) => contrastRatio(fill, ground) >= floor)) return fill;
  }
  return markInk;
}

/** Gantt row and weekend shading resolves its tint in the active theme; 'crossing' is a weekend on a shaded row. */
export function ganttRowPaint(look?: 'key' | 'crossing'): Paint {
  return { token: 'others', theme: { kind: 'gantt-row-tint', ...(look ? { look } : {}) } };
}

function ganttRowColor(theme: Theme, look?: 'key' | 'crossing'): string {
  const { background, ink } = theme.color;
  const wash = tint(paintTokenColor(theme, 'others'), Math.min(resolveSurface(theme).ganttRowTint, look === 'key' ? 0.8 : 1), background);
  if (look !== 'crossing') return wash;
  // As far from the shaded row as that row is from the page. A strong authored wash takes a small step, so the band stays a surface.
  const step = Math.min(contrastRatio(wash, background), 1.25);
  let share = 0;
  while (share < 1 && contrastRatio(mixColors(ink, wash, share), wash) < step) share += 0.01;
  return mixColors(ink, wash, share);
}

export const surfaceRecipes: PaintRecipes = {
  colors: {
    'surface-floor': (theme, source) => surfaceFloorColor(theme, paintColor(theme, source.base), source.surfaces.map((paint) => paintColor(theme, paint))),
    'gantt-row-tint': (theme, source) => ganttRowColor(theme, source.look),
  },
};
