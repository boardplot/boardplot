import { compositeColor, mixColors, parseColor } from '../../color';
import type { PaintRecipes } from '../../paintRecipes';
import type { Theme, ThemeTable } from '../../types/theme';
import { farGround, paintColor, warnColor } from '../../theme';

/**
 * A table ink by role: the authored `table.inks` key, else the text ink, or
 * `table.inks.secondary` (else the muted ink) for the roles that step back.
 * 'rule' is `table.ruleInk`, else 25% of the ink in the background.
 */
export function tableInkColor(theme: Pick<Theme, 'color' | 'table'>, role: keyof NonNullable<ThemeTable['inks']> | 'rule'): string {
  if (role === 'rule') return theme.table?.ruleInk ?? mixColors(theme.color.ink, theme.color.background, 0.25);
  const ink = theme.table?.inks?.[role];
  if (ink !== undefined) return ink;
  if (role === 'secondary') return theme.color.inkMuted;
  return SECONDARY_TABLE_ROLES.has(role) ? tableInkColor(theme, 'secondary') : theme.color.ink;
}

const SECONDARY_TABLE_ROLES: ReadonlySet<string> = new Set(['qualifier', 'operator', 'driver', 'toggle']);

/**
 * The grounds a judged cell and a size bar paint under `table.tones: 'fill'`
 * and a cell's `bar`, one answer for both table surfaces. A key the theme
 * leaves out washes its role toward the background.
 */
export function cellGrounds(theme: Theme): { good: string; goodStrong: string; warn: string; bad: string; bar: string; barMuted: string } {
  const { background } = theme.color;
  const table = theme.table;
  const wash = (color: string, weight: number) => mixColors(color, background, weight);
  return {
    good: table?.grounds?.good ?? wash(theme.color.goodFill ?? theme.color.good, 0.12),
    goodStrong: table?.grounds?.goodStrong ?? wash(theme.color.goodFill ?? theme.color.good, 0.24),
    warn: table?.grounds?.warn ?? wash(theme.color.warnFill ?? warnColor(theme), 0.18),
    bad: table?.grounds?.bad ?? wash(theme.color.badFill ?? theme.color.bad, 0.18),
    bar: table?.bar?.fill ?? wash(theme.color.ink, 0.085),
    barMuted: table?.bar?.muted ?? wash(theme.color.inkMuted, 0.05),
  };
}

type CellGroundRole = keyof ReturnType<typeof cellGrounds>;

/** A cell ground as an opaque colour over the background, for a scene paint: an rgba() ground is laid over the page. */
function cellGroundColor(theme: Theme, role: CellGroundRole): string {
  const color = cellGrounds(theme)[role];
  const alpha = /^rgba\([^)]*,\s*([0-9.]+)\s*\)$/i.exec(color.trim())?.[1];
  return alpha === undefined ? color : mixColors(color, theme.color.background, Number(alpha));
}

/** The grounds and inks of a table cell, for every chart that draws some of its marks as a table does. */
export const tablePaints: PaintRecipes = {
  colors: {
    'table-ground': (theme, source) => source.ground === 'section' ? theme.table?.grounds?.section ?? theme.color.background : cellGroundColor(theme, source.ground),
    'table-ink': (theme, source) => tableInkColor(theme, source.role),
    'page-side-ground': (theme, source) => {
      const color = compositeColor(paintColor(theme, source.ground), theme.color.background);
      return parseColor(color) === null || farGround(theme, source.ground) !== undefined ? theme.color.background : color;
    },
  },
};
