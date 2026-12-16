/**
 * The default colours of the cohort rates: low, mid and high from the theme,
 * mixed as a spreadsheet colour scale does. Each paint names theme roles and a
 * weight, so a repaint resolves it again in the active theme.
 */

import { colorblindPaint, mixedPaint } from '../../theme';
import type { Paint } from '../../types/scene';
import type { CohortOptions } from './types';

/** The lowest, the median and the highest shown rate. */
export type RateStops = readonly [low: number, median: number, high: number];

/** An authored palette and colors 'sequential' paint tints of one colour instead. */
export function usesThreeColours(options: CohortOptions): boolean {
  return options.palette === undefined && options.colors !== 'sequential';
}

/** The stops of the shown rates; undefined when the chart shows none. */
export function rateStops(rates: readonly number[]): RateStops | undefined {
  if (rates.length === 0) return undefined;
  const sorted = [...rates].sort((a, b) => a - b);
  const half = sorted.length / 2;
  const median = Number.isInteger(half) ? (sorted[half - 1]! + sorted[half]!) / 2 : sorted[Math.floor(half)]!;
  return [sorted[0]!, median, sorted.at(-1)!];
}

/** Where a rate sits on the scale: 0 at the lowest, 0.5 at the median, 1 at the highest. A rate equal to the median sits at 0.5. */
export function scaleShare(rate: number, [low, median, high]: RateStops): number {
  if (rate < median) return (rate - low) / (median - low) / 2;
  return rate > median ? 0.5 + (rate - median) / (high - median) / 2 : 0.5;
}

/** The paint at `share` of the way from the low colour over the mid colour to the high colour. */
export function scalePaint(share: number, colorblindSafe: boolean | undefined): Paint {
  const mid: Paint = { token: 'cohortMid' };
  const end: Paint = share < 0.5
    ? colorblindSafe ? colorblindPaint('bad', true) : { token: 'cohortLow' }
    : colorblindSafe ? colorblindPaint('good', true) : { token: 'cohortHigh' };
  const weight = Math.abs(share - 0.5) * 2;
  return weight === 0 ? mid : weight === 1 ? end : mixedPaint(end, mid, weight, 'cohortMid');
}
