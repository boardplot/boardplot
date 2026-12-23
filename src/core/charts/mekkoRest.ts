import { restSum } from './topN';

/**
 * The stacking mode of a mekko, shared by the drawing and its reading. A bar
 * with several data series stacks them as units; a unit stack on a percent
 * value axis is a percent stack.
 */
export function mekkoStackingMode(options: { variant?: 'stacked100' | 'stacked' | 'bar'; valueAxis?: { percent?: boolean } }, dataSeriesCount: number): 'percent' | 'unit' | 'bar' {
  let mode: 'percent' | 'unit' | 'bar' = { stacked100: 'percent', stacked: 'unit', bar: 'bar' }[options.variant ?? 'stacked100'] as 'percent' | 'unit' | 'bar';
  if (mode === 'bar' && dataSeriesCount > 1) mode = 'unit';
  return options.valueAxis?.percent && mode === 'unit' ? 'percent' : mode;
}

/** A mekko cell as an amount: in percent mode a percent cell converts through its category basis. */
export function mekkoAmount(cell: { v: number | null; isPct: boolean }, basis: number, percent: boolean): number | null {
  if (cell.v === null) return null;
  return cell.isPct && percent ? basis > 0 ? cell.v * basis / 100 : null : cell.v;
}

/**
 * The mekko Others sum, shared by the drawing and its reading: convert each
 * cell before adding. It lives here, not in mekko/, so the reading does not
 * link the mekko engine into the react/spec first load.
 */
export function poolMekkoAmounts(cells: readonly { v: number | null; isPct: boolean; basis: number }[], percent: boolean): number | null {
  const amounts = cells.map((cell) => mekkoAmount(cell, cell.basis, percent));
  return amounts.some((value) => value === null) ? null : restSum(amounts);
}

/**
 * The mekko Others cell. A rate (a bar height over a width series, or a percent
 * cell whose column width comes from elsewhere) does not add: Others is the
 * mean weighted by column width, which keeps the drawn area of the folded
 * columns. Without a width series a stacked column is as wide as its sum, so
 * its cells are amounts.
 */
export function poolMekkoCell(
  cells: readonly { v: number | null; isPct: boolean; basis: number; weight: number }[],
  mode: 'percent' | 'unit' | 'bar',
  widthSeries: boolean,
): { v: number | null; isPct: boolean } {
  const allPct = cells.every((cell) => cell.isPct);
  const isPct = allPct && (mode === 'bar' || (mode === 'unit' && widthSeries));
  if (!isPct && !(mode === 'bar' && widthSeries)) return { v: poolMekkoAmounts(cells, mode === 'percent'), isPct: false };
  if (cells.some((cell) => cell.v === null)) return { v: null, isPct };
  const weight = cells.reduce((sum, cell) => sum + cell.weight, 0);
  const weighted = (cell: { v: number | null; weight: number }) => cell.v! * (weight > 0 ? cell.weight : 1);
  return { v: cells.reduce((sum, cell) => sum + weighted(cell), 0) / (weight > 0 ? weight : cells.length), isPct };
}
