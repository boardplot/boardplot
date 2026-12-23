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

/** Gantt row and weekend shading resolves its tint in the active theme. */
export function ganttRowPaint(key?: true): Paint {
  return { token: 'others', theme: { kind: 'gantt-row-tint', ...(key ? { key } : {}) } };
}

export const surfaceRecipes: PaintRecipes = {
  colors: {
    'surface-floor': (theme, source) => surfaceFloorColor(theme, paintColor(theme, source.base), source.surfaces.map((paint) => paintColor(theme, paint))),
    'gantt-row-tint': (theme, source) => tint(paintTokenColor(theme, 'others'), Math.min(resolveSurface(theme).ganttRowTint, source.key ? 0.8 : 1), theme.color.background),
  },
};
