import { resolveAdjacentSeriesWarningRule } from './adjacentSeries';
import { contrastRatio } from './color';
import { bulletBandPaints, lineBandAuthoredWarnings } from './colorRecipes';
import { groundTextWarnings, highlightPaintWarnings, managedCodes, markLostOnBandWarnings, othersShadeUnavailableWarnings } from './paintWarnings';
import { pieRamp } from './pieRamp';
import { paintColor, paintTokenColor, visibleTintAmount } from './theme';
import type { LintWarning, PaintWarningRule } from './types/scene';
import type { Theme } from './types/theme';

/** Regenerate only warnings whose truth depends on the active paint theme. */
export function resolvePaintWarnings(theme: Theme, rules: readonly PaintWarningRule[]): LintWarning[] {
  return rules.flatMap((rule): LintWarning[] => {
    if (rule.kind === 'series-adjacent-similar') return resolveAdjacentSeriesWarningRule(rule, theme);
    if (rule.kind === 'highlight-reads-as-loss') return highlightPaintWarnings(theme, rule.chart);
    if (rule.kind === 'bullet-band-lightness') {
      const warnings: LintWarning[] = [];
      bulletBandPaints(theme, rule.count, rule.poor, rule.good, warnings, rule.light === true);
      return warnings;
    }
    if (rule.kind === 'line-band-authored-contrast') return lineBandAuthoredWarnings(theme, rule.base, rule.seriesId, rule.authoredSource, rule.authored);
    if (rule.kind === 'others-shade-unavailable') return othersShadeUnavailableWarnings(theme, rule.base);
    if (rule.kind === 'mark-lost-on-band') return markLostOnBandWarnings(theme, rule.pairs);
    if (rule.kind === 'table-ground-text') return groundTextWarnings(theme, rule.texts);
    if (rule.kind === 'pie-ramp-crowded') {
      const base = paintColor(theme, rule.base);
      const ramp = pieRamp(base, theme.color.background, rule.count, rule.withOthers ? paintTokenColor(theme, 'othersMark') : undefined, rule.othersShade !== 'apart', theme.marks?.contrastEdge !== true);
      return ramp.distinguishableCount < rule.count ? [{
        code: rule.kind,
        severity: 'warn',
        message: `${rule.count} slices exceed the ${ramp.distinguishableCount} distinguishable tint steps of '${base}'; adjacent slices may read alike — group small slices into 'Others'`,
      }] : [];
    }
    const background = theme.color.background;
    const floor = contrastRatio(background, '#FFFFFF') > contrastRatio(background, '#000000') ? 3 : 1.4;
    const sunk = rule.options.flatMap((option) => {
      const token = paintColor(theme, option.paint);
      const amount = visibleTintAmount(theme, {
        kind: 'visible-tint', base: option.paint, amount: option.amount, floor: 'mark',
      });
      return amount === 0 && contrastRatio(token, background) < floor
        ? [`'${option.label}' (${token}, ${contrastRatio(token, background).toFixed(2)}:1)`]
        : [];
    });
    return sunk.length ? [{
      code: rule.kind,
      severity: 'warn',
      message: `the theme's tone for ${sunk.join(', ')} does not reach ${floor}:1 on the background '${background}', so it is drawn at full strength and may still be hard to see`,
      suggest: "separate color.bad / color.good / color.neutral from color.background in the theme — a response option the reader cannot see is a missing mark, not a subtle one",
    }] : [];
  });
}

/** Preserve ordinary warnings and the original insertion points of managed warnings. */
export function refreshPaintWarnings(
  warnings: readonly LintWarning[],
  rules: readonly PaintWarningRule[],
  theme: Theme,
): LintWarning[] {
  const managed = managedCodes(rules);
  const ordinary = warnings.filter((warning) => !managed.has(warning.code));
  const result: LintWarning[] = [];
  for (let i = 0; i <= ordinary.length; i++) {
    for (const rule of rules) {
      if (Math.min(rule.before, ordinary.length) === i) result.push(...resolvePaintWarnings(theme, [rule]));
    }
    if (i < ordinary.length) result.push(ordinary[i]!);
  }
  return result;
}
