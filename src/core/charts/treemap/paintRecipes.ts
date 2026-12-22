import { tint } from '../../color';
import type { PaintRecipes } from '../../paintRecipes';
import { pieRamp } from '../../pieRamp';
import { paintColor, rampStep, seriesPaint } from '../../theme';
import type { Paint } from '../../types/scene';
import type { Theme } from '../../types/theme';

/**
 * A treemap group by rank on one colour family: `color.treemap`, else
 * `color.stack`, else the first series colour stepped toward the page.
 */
export function groupRampPaint(index: number, count: number): Paint {
  return { token: 'series-1', theme: { kind: 'group-ramp', index, count } };
}

function groupRampColor(theme: Theme, source: { index: number; count: number }): string {
  const steps = [theme.color.treemap, theme.color.stack].find((own) => own !== undefined && own.length >= 2);
  if (steps) return rampStep(steps, source.index, source.count);
  const ramp = pieRamp(paintColor(theme, seriesPaint(0)), theme.color.background, source.count, undefined, false, theme.marks?.contrastEdge !== true);
  const amount = ramp.tints[source.index] ?? 0.82;
  return amount ? tint(ramp.base, amount, theme.color.background) : ramp.base;
}

export const treemapPaints: PaintRecipes = { colors: { 'group-ramp': groupRampColor } };
