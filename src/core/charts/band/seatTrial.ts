import type { ChartOptions } from '../../registry';
import { PLAN_ONLY } from '../../layoutPlan';
import type { PlacedLabel } from '../../types';
import { missesLabel } from '../../label/lost';

/** Set for a layout that may offer a seat that can cost another label its own. */
export const SEAT_TRIAL = Symbol('seatTrial');

/** Internal, on a hidden label that no layout at this size can print. */
export const NO_SEAT = Symbol('noSeat');
export type SeatlessLabel = PlacedLabel & { [NO_SEAT]?: true };

interface SeatTrial {
  /** False in the second layout, which leaves those seats out. */
  offers: boolean;
  used: boolean;
  /** What a part of the first layout drew without asking for such a seat. */
  alike?: { options: ChartOptions; drawn: unknown };
}
const trialOf = (options: ChartOptions) => (options as { [SEAT_TRIAL]?: SeatTrial })[SEAT_TRIAL];

/** Whether the planner may offer such a seat now. Ask only where the seat makes a difference: each use costs a second layout. */
export function triesSeat(options: ChartOptions): boolean {
  const trial = trialOf(options);
  if (trial?.offers) trial.used = true;
  return trial?.offers === true;
}

/** Draws a part of a layout. Where it asks for no such seat, the second layout takes the drawing of the first. */
export function drawnAlike<T>(options: ChartOptions, draw: () => T): T {
  const trial = trialOf(options);
  if (!trial) return draw();
  if (!trial.offers) {
    const { alike } = trial;
    const same = alike && Reflect.ownKeys({ ...alike.options, ...options }).every((key) => Reflect.get(alike.options, key) === Reflect.get(options, key));
    return same ? alike.drawn as T : draw();
  }
  const { used } = trial;
  trial.used = false;
  const drawn = draw();
  trial.alike = trial.used ? undefined : { options, drawn };
  trial.used ||= used;
  return drawn;
}

/** Whether a label that `before` prints, on its own or in another label, is missing in `after`. */
export const losesLabel = (before: readonly PlacedLabel[], after: readonly PlacedLabel[]): boolean =>
  missesLabel(before, after, ({ hidden, printedIn }) => hidden === undefined || printedIn !== undefined);

/** The layout with the seats of `triesSeat`, or the one without them where they cost a label its seat.
 * A 'redundant' value counts too: the seats can shrink the plot until a segment is too thin for it.
 * A card that only lends its height keeps the first: no reader sees its labels. */
export function layoutSeats<O extends ChartOptions, T extends { labels: PlacedLabel[] }>(options: O, layout: (options: O) => T): T {
  const trial: SeatTrial = { offers: true, used: false };
  const result = layout({ ...options, [SEAT_TRIAL]: trial });
  if (!trial.used || PLAN_ONLY in options || !result.labels.some((label) => label.hidden !== undefined && label.printedIn === undefined && !(NO_SEAT in label))) return result;
  trial.offers = false;
  const plain = layout(trial.alike ? { ...options, [SEAT_TRIAL]: trial } : options);
  return losesLabel(plain.labels, result.labels) ? plain : result;
}
