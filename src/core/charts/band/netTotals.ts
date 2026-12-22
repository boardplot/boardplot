import type { Rect } from '../../geometry';
import type { SlotCandidate } from '../../label/solver';
import type { ChartOptions } from '../../registry';
import type { PlacedLabel } from '../../types';
import type { TextSize } from './labels';

/** Set for the layout that keeps every net total at the seats beside its tick first. */
const NET_BESIDE_TICK = Symbol('netBesideTick');

/**
 * A net total beside its tick: right of it, then above or below it, then over its column, clear of the
 * neighbours' columns and totals (`beside`). A side seat centred over the next column reads as that
 * column's total, so it comes last of all.
 */
export function netTotalCandidates(
  options: ChartOptions, { width: w, height: h }: TextSize, x: number, netY: number, column: { center: number; top: number }, nextX: number | undefined, beside: readonly Rect[],
): SlotCandidate[] {
  const over = nextX !== undefined && x + w / 2 > nextX;
  const seat = (slot: string, left: number, y: number, penalty: number): SlotCandidate => ({ slot, rect: { x: left, y, w, h }, penalty });
  const sides = [seat('rightOfNet', x, netY - h / 2, 0), seat('rightOfNetAbove', x, netY - h - 2, 1), seat('rightOfNetBelow', x, netY + 2, 2)];
  const left = column.center - w / 2;
  const own = column.top - h - 4;
  let clear = own;
  for (let hit: Rect | undefined; (hit = beside.find((rect) => rect.x < left + w + 2 && rect.x + rect.w > left - 2 && rect.y < clear + h + 2 && rect.y + rect.h > clear - 2));) clear = hit.y - h - 4;
  // Dense columns leave no room beside the tick: the net then stands over its column, as a total does, at most four lines up.
  if (NET_BESIDE_TICK in options) return [...sides, seat('aboveNet', left, own, 3)];
  const above = [...(clear < own && own - clear <= 4 * h + 8 ? [seat('aboveNetRaised', left, clear, 3)] : []), seat('aboveNet', left, own, 4)];
  return over ? [...above, ...sides.map((side) => ({ ...side, penalty: side.penalty + 5 }))] : [...sides, ...above];
}

/** Whether a label that `before` prints is missing in `after`. */
export function losesLabel(before: readonly PlacedLabel[], after: readonly PlacedLabel[]): boolean {
  const printed = (labels: readonly PlacedLabel[]) => labels.filter((label) => label.hidden === undefined || label.printedIn !== undefined);
  const kept = new Set(printed(after).map((label) => label.id));
  return printed(before).some((label) => !kept.has(label.id));
}

/** The layout with each net total over its own column, or with the seats beside its tick first where the former costs a label its seat. */
export function layoutNetTotals<O extends ChartOptions, T extends { labels: PlacedLabel[] }>(options: O, layout: (options: O) => T): T {
  const result = layout(options);
  if (!result.labels.some(({ kind, role }) => kind === 'grandTotal' && role === 'category')
    || !result.labels.some(({ hidden, printedIn }) => hidden !== undefined && printedIn === undefined)) return result;
  const beside = layout({ ...options, [NET_BESIDE_TICK]: true });
  return losesLabel(beside.labels, result.labels) ? beside : result;
}
