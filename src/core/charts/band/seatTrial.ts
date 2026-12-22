import type { ChartOptions } from '../../registry';
import type { PlacedLabel } from '../../types';

/** Set for a layout that may offer a seat that can cost another label its own. */
export const SEAT_TRIAL = Symbol('seatTrial');

/** Whether the planner may offer such a seat now. Ask only where the seat makes a difference: each use costs a second layout. */
export function triesSeat(options: ChartOptions): boolean {
  const trial = (options as { [SEAT_TRIAL]?: { used: boolean } })[SEAT_TRIAL];
  if (trial) trial.used = true;
  return trial !== undefined;
}

/** Whether a label that `before` prints is missing in `after`. */
export function losesLabel(before: readonly PlacedLabel[], after: readonly PlacedLabel[]): boolean {
  const printed = (labels: readonly PlacedLabel[]) => labels.filter((label) => label.hidden === undefined || label.printedIn !== undefined);
  const kept = new Set(printed(after).map((label) => label.id));
  return printed(before).some((label) => !kept.has(label.id));
}

/** The layout with the seats of `triesSeat`, or the one without them where they cost a label its seat.
 * A 'redundant' value counts too: the seats can shrink the plot until a segment is too thin for it. */
export function layoutSeats<O extends ChartOptions, T extends { labels: PlacedLabel[] }>(options: O, layout: (options: O) => T): T {
  const trial = { used: false };
  const result = layout({ ...options, [SEAT_TRIAL]: trial });
  if (!trial.used || !result.labels.some(({ hidden, printedIn }) => hidden !== undefined && printedIn === undefined)) return result;
  const plain = layout(options);
  return losesLabel(plain.labels, result.labels) ? plain : result;
}
