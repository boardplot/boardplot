import type { Rect } from '../../geometry';
import type { SlotCandidate } from '../../label/solver';
import type { ChartOptions } from '../../registry';
import type { TextSize } from './labels';
import { triesSeat } from './seatTrial';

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
  const raised = clear < own && own - clear <= 4 * h + 8;
  if (!(over || raised) || !triesSeat(options)) return [...sides, seat('aboveNet', left, own, 3)];
  const above = [...(raised ? [seat('aboveNetRaised', left, clear, 3)] : []), seat('aboveNet', left, own, 4)];
  return over ? [...above, ...sides.map((side) => ({ ...side, penalty: side.penalty + 5 }))] : [...sides, ...above];
}
