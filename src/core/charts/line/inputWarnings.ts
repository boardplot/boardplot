import { isRecord } from '../../lint/shared';
import type { LintWarning } from '../../types/scene';
import { parseISODate } from '../../isoDate';
import type { RequestOptions } from '../../request';

/** Category bands give equal space to readings even when the dates are an unequal distance apart. */
function categoryDateWarnings(data: unknown, options: RequestOptions & { xAxis?: unknown; variant?: unknown }): LintWarning[] {
  if (options.xAxis !== undefined || options.variant === 'bump' || !isRecord(data) || data.x !== undefined
    || !Array.isArray(data.categories) || data.categories.length < 3) return [];
  const dates: Date[] = [];
  for (const category of data.categories) {
    if (isRecord(category) && category.date !== undefined) return [];
    const name = isRecord(category) ? category.label ?? category.id : category;
    const date = typeof name === 'string' && name.length === 10 ? parseISODate(name) : null;
    if (!date) return [];
    dates.push(date);
  }
  const dayGaps = dates.slice(1).map((date, index) => (+date - +dates[index]!) / 86_400_000);
  if (dayGaps.some(gap => gap <= 0) || dayGaps.every(gap => gap === dayGaps[0])) return [];
  const weekdays = dates.every(date => date.getUTCDay() >= 1 && date.getUTCDay() <= 5);
  if (weekdays && dayGaps.every(gap => gap <= 5)) return [];

  const months = dates.map(date => 12 * date.getUTCFullYear() + date.getUTCMonth());
  const gap = months[1]! - months[0]!;
  if (gap > 0 && months.slice(1).every((month, index) => month - months[index]! === gap)) return [];
  return [{
    code: 'categories-are-dates', severity: 'warn', field: ['data', 'categories'],
    message: 'The category names are dates with unequal gaps.',
    suggest: "Move the dates to data.x, give each series its values in that order, and set options.xAxis to { type: 'time' }. Remove options.categoryAxis if present.",
  }];
}

function lineSecondaryAxisWarnings(data: unknown): LintWarning[] {
  if (!isRecord(data) || !Array.isArray(data.series)) return [];
  const ids = data.series.flatMap(series => isRecord(series) && series.axis === 'secondary' && typeof series.id === 'string'
    ? [`'${series.id}'`] : []);
  if (ids.length === 0) return [];
  return [{
    code: 'secondary-axis-ignored', severity: 'warn', field: ['data', 'series'],
    message: `Series ${ids.join(', ')} requested a second axis. The line chart draws every series on the shared scale. `
      + "Use type 'combo' and set kind: 'line' on the series assigned to axis: 'secondary'. The combo chart draws a second value scale and warns dual-axis.",
  }];
}

function dashOnActualWarnings(data: unknown, options: RequestOptions & { variant?: string; valueAxis?: { percent?: boolean } }, lineKindOnly = false): LintWarning[] {
  // valueAxis.percent turns a line chart into a 100% area, as drawnVariant in stackAdds.ts reads it.
  const variant = options.valueAxis?.percent ? 'stacked100-area' : options.variant;
  if ((!lineKindOnly && (variant === 'stacked-area' || variant === 'stacked100-area')) || !isRecord(data) || !Array.isArray(data.series)) return [];
  const isPlanOrForecast = (scenario: unknown): boolean => typeof scenario === 'string' && /^(FC|PL|FCST|BUD)$/i.test(scenario);
  const ids: string[] = [];
  for (const series of data.series) {
    if (!isRecord(series) || typeof series.id !== 'string' || series.role === 'reference') continue;
    // A combo column draws no stroke; its line and area series do.
    if (lineKindOnly && (series.kind ?? 'column') === 'column') continue;
    if (series.lineStyle !== 'dashed' && series.lineStyle !== 'dotted') continue;
    if (isPlanOrForecast(series.scenario)) continue;
    const cells = Array.isArray(series.values)
      ? series.values.map(entry => isRecord(entry) && 'categoryId' in entry ? entry.value : entry).filter(cell => cell != null) : [];
    if (cells.length && cells.every(cell => isRecord(cell) && isPlanOrForecast(cell.scenario))) continue;
    ids.push(`'${series.id}'`);
  }
  if (ids.length === 0) return [];
  return [{
    code: 'dash-on-actual-data', severity: 'warn', field: ['data', 'series'],
    message: `Series ${ids.join(', ')} ${ids.length === 1 ? 'uses' : 'use'} a dashed or dotted line. These styles usually mark a forecast or plan. Use a solid line for actual data. Set scenario 'FC' for a forecast${lineKindOnly ? " or scenario 'PL' for a plan" : ", scenario 'PL' for a plan, or role 'reference' for a context line"}.`,
  }];
}

export const lineInputWarnings = {
  line: (data: unknown, options: RequestOptions) => [...categoryDateWarnings(data, options), ...lineSecondaryAxisWarnings(data), ...dashOnActualWarnings(data, options)],
};
export const comboInputWarnings = { combo: (data: unknown, options: RequestOptions) => dashOnActualWarnings(data, options, true) };
