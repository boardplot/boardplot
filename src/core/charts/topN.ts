/** Shared topN selection, rest aggregation and omission warnings. */

import { cleanSum } from '../geometry';
import { normalizeCategory, normalizeSeriesValues } from '../normalize/shared';
import { isDateCell } from '../types/cell';
import type { ChartData } from '../types/data';
import type { StringsSpec, TopNOptions } from '../types/options';
import type { LintWarning } from '../types/scene';

interface TopN { n: number; restLabel?: string; showRestCount?: boolean }

/** Default pie topN: the seven largest slices, the rest merged when it holds DEFAULT_REST_MIN slices or more. */
export const DEFAULT_TOP_N: TopNOptions = { n: 7, rest: true };
export const DEFAULT_REST_MIN = 3;

/**
 * Rank by size, largest first, authored order breaking ties; the first n
 * stay. With a threshold (bar only), a kept index under it goes too, but the
 * largest always stays. Both lists keep authored order.
 */
export function topNCut(sizes: readonly number[], n: number, threshold?: number): { kept: number[]; dropped: number[] } {
  const ranked = sizes.map((_, i) => i).sort((a, b) => sizes[b]! - sizes[a]! || a - b);
  const keep = new Set(ranked.slice(0, n));
  if (threshold !== undefined) {
    for (const i of [...keep]) if (sizes[i]! < threshold) keep.delete(i);
    if (keep.size === 0 && ranked.length > 0) keep.add(ranked[0]!);
  }
  const all = sizes.map((_, i) => i);
  return { kept: all.filter((i) => keep.has(i)), dropped: all.filter((i) => !keep.has(i)) };
}

/** A score or difference cannot form an additive rest bucket. */
export function topNRestUnsupported(type: 'dot' | 'variance', topN: TopNOptions): LintWarning | undefined {
  const ignored = (['restLabel', 'showRestCount', 'threshold'] as const).filter((key) => topN[key] !== undefined);
  if (topN.rest !== true && ignored.length === 0) return undefined;
  return {
    code: 'topn-rest-unsupported', severity: 'warn',
    message: (type === 'dot'
      ? 'topN.rest is not drawn on a dot chart because a sum of scores is not a score; the other categories are left out'
      : 'topN.rest is not drawn on a variance chart because a sum of differences or ratios is not the drawn comparison; the other categories are left out')
      + (ignored.length ? `. topN.${ignored.join(', topN.')} ${ignored.length === 1 ? 'was' : 'were'} ignored` : ''),
    suggest: 'remove topN.rest and any rest-only settings',
  };
}

/** Name every category removed by a topN cut without a rest bucket. */
export function topNOmitted(kept: number, total: number, labels: readonly string[]): LintWarning {
  return {
    code: 'topn-omitted', severity: 'info',
    message: `topN kept ${kept} of ${total} categories; omitted: ${labels.join(', ')}`,
  };
}

/**
 * The rest bucket's name: the authored restLabel, else strings.others, else
 * 'Others'; with the count when asked. A fold of one item has nothing to
 * collect, so without an authored restLabel it keeps that item's own name and no count.
 */
export function restLabel(topN: TopN, strings: StringsSpec | undefined, folded: readonly string[]): string {
  if (folded.length === 1 && topN.restLabel === undefined) return folded[0]!;
  return (topN.restLabel ?? strings?.others ?? 'Others') + (topN.showRestCount ? ` (${folded.length})` : '');
}

/** The sum of the folded values, cleaned of cancelling residue; null when every folded value is null (no data is not zero). */
export function restSum(values: readonly (number | null)[]): number | null {
  const nums = values.filter((x): x is number => x !== null);
  return nums.length ? cleanSum(nums) : null;
}

/**
 * Others is a sum and has no details of its own, so the details of the cells
 * folded into it leave the hover card. Adding them could mean nothing (a rate,
 * a name), so the chart says what went instead.
 */
export function restDetailsWarning(data: Pick<ChartData, 'categories' | 'series'>, drawn: ReadonlySet<string>): LintWarning | undefined {
  const categories = data.categories.map(normalizeCategory);
  const labels = new Set<string>();
  const keys = new Set<string>();
  data.series.forEach((series, index) => normalizeSeriesValues(series, categories, index).forEach((cell, i) => {
    const category = categories[i]!;
    if (drawn.has(category.id) || cell === null || typeof cell !== 'object' || isDateCell(cell) || !cell.details) return;
    labels.add(category.label ?? category.id);
    for (const key of Object.keys(cell.details)) keys.add(key);
  }));
  if (!keys.size) return undefined;
  return {
    code: 'details-topn-omitted', severity: 'warn',
    message: `topN Others sums values but not details; the details of ${[...labels].join(', ')} were dropped (${[...keys].join(', ')})`,
    suggest: 'raise topN.n to keep these categories, or aggregate them upstream and write the details on one category',
  };
}
