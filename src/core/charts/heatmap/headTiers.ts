import { maxOf } from '../../arrays';
import { wrapText, type FontSpec, type TextMeasurer } from '../../text';

/** Air between the two tiers of a staggered header, and between two names of one tier. */
const TIER_GAP = 3;
const TIER_NAME_GAP = 8;
const TIER_LEAN_MAX = 0.25;
/** Air between a tier tick and a lower-tier name beside it (a line never touches text). */
const TICK_CLEAR = 4;

export interface HeadTiers {
  infos: { lines: string[]; w: number; h: number; truncated: boolean }[];
  /** The left edge of each name. */
  xs: number[];
  /** How far each name stands from the grid, past the names of the near tier. */
  lift: number[];
  /** The columns whose name stands on the far tier: a hairline tick joins it to its column. */
  ticks: number[];
  height: number;
}

/**
 * Column names on two tiers between x0 and x1, each up to two columns wide and
 * centred over its column, or at the left edge `seat` names; undefined where a
 * name would be cut, meet another or miss its tick.
 */
export function planHeadTiers({ labels, font, centers, step, x0, x1, measure, oneLine = false, seat = (ci, w) => centers[ci]! - w / 2 }: {
  labels: readonly string[]; font: FontSpec; centers: readonly number[]; step: number; x0: number; x1: number; measure: TextMeasurer; oneLine?: boolean; seat?: (index: number, w: number) => number;
}): HeadTiers | undefined {
  const lineHt = font.size * (font.lineHeight ?? 1.2);
  // A name may take two columns; near the plot's edge it wraps to stay
  // centred, and a word wider than that ends at the edge.
  const info = (label: string, width: number, maxLines = 2) => {
    // A two-tier name wider than its own column wraps on two lines, so it does not reach
    // across the column rules beside it.
    const one = measure(label, font).width;
    if (one <= width && (oneLine || one <= step + 4 || !/\s/.test(label.trim()))) return { lines: [label], w: one, h: lineHt, truncated: false };
    if (one <= width) {
      const narrow = wrapText(label, font, Math.max(step + 4, ...label.split(/\s+/).map((word) => measure(word, font).width)), 2, measure);
      const nw = Math.max(1, ...narrow.lines.map((line) => measure(line, font).width));
      if (!narrow.truncated && narrow.lines.length === 2) return { lines: narrow.lines, w: nw, h: 2 * lineHt, truncated: false };
      return { lines: [label], w: one, h: lineHt, truncated: false };
    }
    const wrapped = wrapText(label, font, Math.max(1, width), maxLines, measure);
    const w = Math.max(1, ...wrapped.lines.map((line) => measure(line, font).width));
    return { lines: wrapped.lines, w, h: wrapped.lines.length * lineHt, truncated: wrapped.truncated || w > width + 1e-6 };
  };
  const twoCols = Math.min(2 * step, x1 - x0) - 2;
  const centred = (ci: number) => 2 * Math.min(step, centers[ci]! - x0, x1 - centers[ci]!) - 6;
  const widestWord = (label: string) => Math.max(1, ...label.split(/\s+/).map((word) => measure(word, font).width));
  // Either the even or the odd columns take the upper tier. A line never
  // touches text: a lower name stands between the ticks of its
  // upper neighbours, TICK_CLEAR clear of each, and wraps to stay there.
  for (const up of [0, 1]) {
    const room = (ci: number): readonly [number, number] => ci % 2 === up ? [x0, x1]
      : [ci > 0 ? centers[ci - 1]! + TICK_CLEAR : x0, ci < labels.length - 1 ? centers[ci + 1]! - TICK_CLEAR : x1];
    const limitOf = (ci: number) => Math.max(1, Math.min(twoCols, room(ci)[1] - room(ci)[0]));
    // Centred over its column and inside its room; a name crowding the next
    // one in its tier moves left while it still spans its column's centre.
    const xsOf = (list: ReturnType<typeof info>[]) => {
      const xs = list.map((item, ci) => Math.max(room(ci)[0], Math.min(room(ci)[1] - item.w, seat(ci, item.w))));
      for (let ci = list.length - 3; ci >= 0; ci--) {
        const limit = xs[ci + 2]! - TIER_NAME_GAP - list[ci]!.w;
        if (xs[ci]! > limit) xs[ci] = Math.max(room(ci)[0], centers[ci]! - list[ci]!.w, limit);
      }
      return xs;
    };
    // Each tier's names stay a word space apart, inside their room, and none is cut.
    const apartOf = (list: ReturnType<typeof info>[], xs: number[]) => list.every((item, ci) => !item.truncated
      && xs[ci]! <= centers[ci]! && xs[ci]! + item.w >= centers[ci]!
      && xs[ci]! >= room(ci)[0] - 1e-6 && xs[ci]! + item.w <= room(ci)[1] + 1e-6
      && (ci < 2 || xs[ci]! >= xs[ci - 2]! + list[ci - 2]!.w + TIER_NAME_GAP));
    // A name that cannot stand centred over its column leans toward its neighbours, and its tick then
    // meets the name away from its middle. Names that lean more than a quarter column wrap narrower, on
    // three lines where two do not fit, so the tick stays under the name. A one-line header skips this.
    const leans = (list: ReturnType<typeof info>[], xs: number[]) => !oneLine && list.some((item, ci) => Math.abs(xs[ci]! - seat(ci, item.w)) > TIER_LEAN_MAX * step);
    const nearOf = (maxLines: number) => labels.map((label, ci) => { const near = info(label, Math.min(limitOf(ci), Math.max(centred(ci), Math.min(twoCols, widestWord(label)))), maxLines); return near.truncated ? info(label, limitOf(ci)) : near; });
    let infos = labels.map((label, ci) => info(label, limitOf(ci)));
    let xs = xsOf(infos);
    const plain = apartOf(infos, xs);
    if (!plain || leans(infos, xs)) {
      const tries = (oneLine ? [2] : [2, 3]).map((maxLines) => { const list = nearOf(maxLines); return [list, xsOf(list)] as const; });
      const best = tries.find(([list, listXs]) => apartOf(list, listXs) && !leans(list, listXs)) ?? (plain ? undefined : tries[0]);
      if (best) [infos, xs] = [best[0], best[1]];
    }
    if (apartOf(infos, xs) && infos.every((info) => !info.truncated && (!oneLine || info.lines.length === 1))) {
      const upper = (ci: number) => ci % 2 === up;
      const tierH = [true, false].map((top) => maxOf(infos.filter((_, ci) => upper(ci) === top).map((info) => info.h)));
      return { infos, xs, lift: labels.map((_, ci) => (upper(ci) ? tierH[1]! + TIER_GAP : 0)), ticks: labels.map((_, ci) => ci).filter(upper), height: tierH[0]! + TIER_GAP + tierH[1]! };
    }
  }
  return undefined;
}
