import { contrastRatio } from './color';
import { mixedPaint, paintColor } from './theme';
import type { Paint } from './types/scene';
import type { Theme } from './types/theme';

/** The share of the ramp the lowest value of a min..max ramp keeps, so it never reads as empty. */
const SEQUENTIAL_FLOOR = 0.15;

/**
 * Where an unsigned value sits on a sequential ramp, 0 to 1. Data that
 * reaches zero keeps the zero anchor. Data that starts above zero spans its
 * own min..max (88 to 99 would otherwise paint one colour), and a flat set
 * sits in the middle rather than at full strength.
 */
export function sequentialShare(value: number, min: number, max: number): number {
  if (max <= min) return max > 0 ? 0.5 : 0;
  if (min <= 0) return max > 0 ? value / max : 0;
  return SEQUENTIAL_FLOOR + ((1 - SEQUENTIAL_FLOOR) * (value - min)) / (max - min);
}

/**
 * A plain segment colour within 2:1 of the total's reads as a small total. It
 * takes a light tint (60%, else 35%) of the first plain segment colour that
 * stands apart from the total, when that tint also stands apart from the total
 * and 1.3:1 from every colour in use. The check reads the theme painted in, so
 * a repaint reruns it.
 */
export function segmentApartPaints(theme: Theme, plain: readonly Paint[], others: readonly Paint[]): Paint[] {
  const totalCss = paintColor(theme, { token: 'total' });
  const apart = (paint: Paint) => contrastRatio(paintColor(theme, paint), totalCss) >= 2;
  const result = [...plain];
  const base = plain.find(apart);
  if (!base) return result;
  const tints = [0.6, 0.35];
  for (let index = 0; index < result.length; index++) {
    if (apart(result[index]!)) continue;
    const used = [...others, ...result].map((other) => paintColor(theme, other));
    const weight = tints.find((w) => {
      const candidate = mixedPaint(base, { token: 'background' }, w);
      const css = paintColor(theme, candidate);
      return apart(candidate) && used.every((other) => contrastRatio(css, other) >= 1.3);
    });
    if (weight !== undefined) result[index] = mixedPaint(base, { token: 'background' }, weight, 'neutral');
  }
  return result;
}
