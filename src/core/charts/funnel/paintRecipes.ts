import { contrastRatio, mixColors } from '../../color';
import { markVisibilityFloor } from '../../markVisibility';
import type { PaintRecipes } from '../../paintRecipes';
import type { Paint, ThemePaintSource } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { oklabLightness } from '../../colorDistance';
import { visibleTintAmount, paintColor } from '../../theme';

/**
 * The pole a stage ramp brightens toward: the page in light, ink in dark.
 * A dark theme's heatTop caps it. When the mixed base already sits at or above
 * that cap there is no room to brighten, so the ramp fades toward the page.
 */
function brighterPole(theme: Theme, base?: string): string {
  const { background, ink } = theme.color;
  if ((oklabLightness(background) ?? 0) >= (oklabLightness(ink) ?? 0)) return background;
  // heatTop falls back to the mark ink; with neither set the ink is no cap.
  const heatTop = theme.color.heatTop ?? theme.color.markInk;
  if (heatTop === undefined) return ink;
  if (base === undefined) return heatTop;
  return (oklabLightness(heatTop) ?? 0) > (oklabLightness(base) ?? 0) ? heatTop : background;
}

/** The widest wash a funnel stage takes toward its brighter pole (shadeStage). */
export const STAGE_SHADE_MAX = 0.6;

/**
 * A stage that fades toward the page keeps the mark floor on it. The visible-tint
 * walk pulls the widest wash back until it clears the floor, and every stage's
 * wash shrinks by the same factor, so the stages stay evenly apart and no two
 * share a fill. A dark theme drew its first stage at 2.35:1 on the card.
 */
function stageWashWeight(theme: Theme, base: Paint, weight: number): number | 'ink' {
  const reach = visibleTintAmount(theme, { kind: 'visible-tint', base, amount: STAGE_SHADE_MAX, floor: 'mark' });
  if (reach >= STAGE_SHADE_MAX) return weight;
  // Half the span or more toward the page keeps six stages apart after RGB rounding.
  if (reach >= STAGE_SHADE_MAX / 2) return 1 - (1 - weight) * (reach / STAGE_SHADE_MAX);
  // Too little room toward the page to keep the floor and the stages apart. A base that clears
  // the floor turns toward the ink; a base under it has no legal stage at all and keeps its
  // shading, so the stages stay apart.
  const background = theme.color.background;
  return contrastRatio(paintColor(theme, base), background) >= markVisibilityFloor(background) ? 'ink' : weight;
}

/** A stage colour: the series colour shaded toward the brighter pole. */
function stageColor(theme: Theme, source: Extract<ThemePaintSource, { kind: 'mix' }>): string {
  const from = paintColor(theme, source.from);
  const to = brighterPole(theme, from);
  if (to !== theme.color.background) return mixColors(from, to, source.weight);
  const weight = stageWashWeight(theme, source.from, source.weight);
  // No room toward the page for a base that clears the floor: its stages shade toward the ink
  // instead, so each stays at or above the floor and apart.
  if (weight === 'ink') return mixColors(from, theme.color.ink, source.weight);
  return mixColors(from, to, weight);
}

export const funnelPaints: PaintRecipes = { colors: { mix: stageColor, 'brighter-pole': (theme) => brighterPole(theme) } };
