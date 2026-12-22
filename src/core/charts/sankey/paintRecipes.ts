import { compositeColor, contrastRatio, mixColors, parseColor } from '../../color';
import { markVisibilityFloor } from '../../markVisibility';
import type { PaintRecipes } from '../../paintRecipes';
import type { Paint, ThemePaintSource } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { resolveSurface, darkPage, paintColor } from '../../theme';

/**
 * A sankey ribbon carries its flow value, so it is a data mark: on a light page
 * it clears the mark floor (markVisibilityFloor). The alpha starts at the
 * theme's `surface.ribbonAlpha` and rises only as far as the floor needs, so
 * crossing ribbons still show through each other. A base that misses the floor
 * even when opaque draws opaque and warns as a series (series-invisible).
 * A dark page keeps `surface.ribbonAlpha`: its 3:1 floor needs ribbons of up to
 * 97% alpha, and those hide the node bar they leave and the ribbons they cross.
 */
export function ribbonPaint(base: Paint): Paint {
  return { token: 'css' in base ? 'background' : base.token, theme: { kind: 'ribbon', base } };
}

function ribbonColor(theme: Theme, source: Extract<ThemePaintSource, { kind: 'ribbon' }>): string {
  const page = theme.color.background;
  const base = compositeColor(paintColor(theme, source.base), page);
  const rgb = parseColor(base);
  if (!rgb) return base;
  const hex = (value: number) => Math.round(value).toString(16).padStart(2, '0');
  const translucent = (alpha: number) => `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}${hex(alpha)}`;
  const start = Math.round(resolveSurface(theme).ribbonAlpha * 255);
  if (darkPage(theme)) return translucent(start);
  for (let alpha = start; alpha < 255; alpha++) {
    if (contrastRatio(mixColors(base, page, alpha / 255), page) >= markVisibilityFloor(page)) return translucent(alpha);
  }
  return base;
}

export const sankeyPaints: PaintRecipes = { colors: { ribbon: ribbonColor } };
