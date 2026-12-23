import type { Rect } from '../../geometry';
import { shownNoteKinds } from '../../notes';
import type { BaseOptions, LabelDensity } from '../../types/options';
import type { EventOptions } from '../../types/annotations';
import { triesSeat } from './seatTrial';
import type { LabelRequest, RowPeak, SlotCandidate } from '../../label/solver';

export const KEEP_PANEL_LABEL_SELECTION = Symbol('keepPanelLabelSelection');

/** A disclosure can refit the plot. Authored moves and late annotations can claim seats after the value pass. */
export function canTryRowPeak(options: Pick<BaseOptions, 'notes' | 'annotations' | 'labelOffsets'> & { methodNote?: boolean; events?: EventOptions; [KEEP_PANEL_LABEL_SELECTION]?: true }): boolean {
  return !shownNoteKinds(options)?.includes('disclosure') && !options.events?.groups?.length && !(KEEP_PANEL_LABEL_SELECTION in options)
    && !options.labelOffsets && !options.annotations?.some(annotation => annotation.kind !== 'valueLine');
}

/** Add the tallest eligible column to the solver only when the usual rhythm drops it. */
export function planCrowdedRow(
  values: readonly (number | null | undefined)[],
  plot: Rect,
  kept: (index: number) => boolean,
  protectedAt: (index: number) => boolean,
  idAt: (index: number) => string,
  density: LabelDensity | undefined,
): { index: number; seat: RowPeak } | undefined {
  let index = -1;
  let highest = 0;
  let keepsHighest = false;
  for (let ci = 0; ci < values.length; ci++) {
    const value = values[ci];
    if (value != null && Number.isFinite(value) && value > 0 && value >= highest) {
      keepsHighest = kept(ci) || (value === highest && keepsHighest);
      index = ci;
      highest = value;
    }
  }
  if (index < 0 || keepsHighest || protectedAt(index)) return;
  // Minimal density leaves dropped values out of the note. Keep their seats.
  const neighbours = density === 'minimal' ? [] : [index - 1, index + 1]
    .filter(ci => ci >= 0 && ci < values.length && kept(ci) && !protectedAt(ci))
    .map(idAt);
  return { index, seat: { plot, neighbours } };
}

/** Whether late totals may be tried. Staircase names and a value line's caption are seated after them: names keep the room, and the trial falls back where a caption loses it. */
export function triesLateTotals(options: Parameters<typeof canTryRowPeak>[0] & Pick<BaseOptions, 'categoryLabels'>, valueLines: boolean): boolean {
  return canTryRowPeak(options) && options.categoryLabels !== 'staircase' && (!valueLines || triesSeat(options));
}

/**
 * In a row that prints every second total, the last, the highest and the first total try once more after every
 * other label has its seat (in that order): at the column's own top, then on a leader in the first free place
 * above it, as far up as a total may rise. A total that the plot edge moves off its own column gets no such
 * place, as it would read as the neighbour's.
 */
export function lateTotals(values: readonly (number | null | undefined)[]): (index: number, natural: SlotCandidate, column: { center: number; width: number }, reach: number) => Pick<LabelRequest, 'late'> {
  const drawn = values.flatMap((value, index) => value != null && value > 0 ? [{ value, index }] : []);
  const highest = drawn.reduce((a, b) => (b.value > a.value ? b : a), drawn[0]!);
  const order = [drawn.at(-1)?.index, highest?.index, drawn[0]?.index];
  return (index, natural, column, reach) => {
    const rank = order.indexOf(index);
    const { rect } = natural;
    if (rank < 0) return {};
    const onColumn = Math.abs(rect.x + rect.w / 2 - column.center) <= column.width;
    const seats: SlotCandidate[] = [];
    for (let lift = 4; onColumn && lift <= reach; lift += 4) seats.push({ ...natural, slot: 'aboveNeighbours', rect: { ...rect, y: rect.y - lift }, penalty: 2, reach, leaderFrom: { x: column.center, y: rect.y + rect.h + 4 }, leaderVertical: true });
    return { late: { rank, seats } };
  };
}
