import type { PlacedLabel } from '../types/scene';

/** Internal, on a hidden label that no layout at this size can print. */
export const NO_SEAT = Symbol('noSeat');

const drawn = (label: PlacedLabel): boolean => label.hidden === undefined;

/** Whether a label that `before` prints is missing in `after`. A caller can count more or fewer labels as printed (`prints`), or ask for the same words (`key`). */
export function missesLabel(before: readonly PlacedLabel[], after: readonly PlacedLabel[], prints = drawn, key = ({ id }: PlacedLabel): string => id): boolean {
  const kept = new Set<string>();
  for (const label of after) if (prints(label)) kept.add(key(label));
  return before.some((label) => prints(label) && !kept.has(key(label)));
}
