import type { Rect } from '../../geometry';
import type { BandScale } from '../../scale';
import { shownNoteKinds } from '../../notes';
import type { BaseOptions, LabelDensity } from '../../types/options';
import type { EventOptions } from '../../types/annotations';
import { triesSeat } from './seatTrial';
import type { OccupiedIndex } from '../../label/occupied';
import { lateSeatClear, leaderFor, sameOwner, solveLabels, type LabelRequest, type RowPeak, type SlotCandidate, type SolveCtx, type SolveResult } from '../../label/solver';
import { lineBox } from '../../label/fitText';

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
 * place, as it would read as the neighbour's. Nor does one that would stand on a leader over a taller column without a printed total.
 */
export function lateTotals(values: readonly (number | null | undefined)[], tops: readonly number[], band: BandScale, idAt: (index: number) => string): (index: number, natural: SlotCandidate, reach: number) => Pick<LabelRequest, 'late'> {
  const drawn = values.flatMap((value, index) => value != null && value > 0 ? [{ value, index }] : []);
  const highest = drawn.reduce((a, b) => (b.value > a.value ? b : a), drawn[0]!);
  const order = [drawn.at(-1)?.index, highest?.index, drawn[0]?.index];
  return (index, natural, reach) => {
    const rank = order.indexOf(index);
    const { rect } = natural;
    if (rank < 0) return {};
    const center = band.center(index);
    const shift = Math.abs(rect.x + rect.w / 2 - center);
    // The taller columns within the 2 px of air that the total needs. A total that the plot edge moves beside its column reads by its leader.
    const over = shift > band.bandwidth / 2 ? [] : tops.flatMap((top, n) =>
      top > tops[index]! && band.position(n) < rect.x + rect.w + 2 && band.position(n) + band.bandwidth > rect.x - 2 ? [idAt(n)] : []);
    return { late: { rank, seats: shift <= band.bandwidth ? liftedSeats(natural, center, reach) : [], over } };
  };
}

/** The seats over a total's own seat, each on a vertical leader from the top of its column. */
function liftedSeats(natural: SlotCandidate, center: number, reach: number): SlotCandidate[] {
  const { rect } = natural;
  const seats: SlotCandidate[] = [];
  for (let lift = 4; lift <= reach; lift += 4) seats.push({ ...natural, slot: 'aboveNeighbours', rect: { ...rect, y: rect.y - lift }, penalty: 2, reach, leaderFrom: { x: center, y: rect.y + rect.h + 4 }, leaderVertical: true });
  return seats;
}

/**
 * A stack total that the plot edge moves off its own column rises to the first free seat with a leader to that column.
 * Call it once every label and annotation has its seat: nothing else moves, and a total without such a seat stays.
 */
export function leadShiftedTotals(solved: SolveResult, requests: readonly LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, cats: readonly { id: string }[], band: { bandwidth: number; center(index: number): number }): void {
  for (const request of requests) {
    const natural = request.candidates[0];
    if (request.kind !== 'grandTotal' || natural?.slot !== 'aboveStack' || ctx.labelOffsets?.[request.id]) continue;
    const center = band.center(cats.findIndex(({ id }) => id === request.owner.categoryId));
    if (Math.abs(natural.rect.x + natural.rect.w / 2 - center) <= band.bandwidth / 2) continue;
    const label = solved.placed.find(({ id }) => id === request.id);
    if (!label || label.hidden !== undefined || label.pinned || label.rect.x !== natural.rect.x) continue;
    const putBack = occupied.hitsWhich({ ...label.rect, h: natural.rect.y + natural.rect.h - label.rect.y }, 0).flatMap((claim) => claim.kind === 'label' && sameOwner(claim.owner, label.owner) ? [occupied.release!(claim)] : []);
    const seats = liftedSeats({ ...natural, overRules: false }, center, 4 * lineBox(request.font) + 2 * 4).filter((seat) => leaderFor(seat) && lateSeatClear(occupied, request, seat, true));
    const again = solveLabels([{ ...request, redundant: false, rowPeak: undefined, late: undefined, leaderClear: true, candidates: seats }], occupied, ctx);
    const { hidden, rect, slot, leader } = again.placed[0]!;
    if (hidden !== undefined) {
      for (const back of putBack) back();
      continue;
    }
    Object.assign(label, { rect, slot, leader });
    delete label.halo;
    solved.decisions[solved.decisions.findIndex(({ labelId }) => labelId === label.id)] = again.decisions[0]!;
  }
}
