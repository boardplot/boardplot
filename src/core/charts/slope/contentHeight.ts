import { prepareFractionData } from '../../normalize/fraction';
import { withoutCallState } from '../../sizing';
import { ownTheme, typeClassCap, withTypeClassCap } from '../../target';
import type { ChartData } from '../../types/data';
import type { SlopeOptions } from '../../types/options';
import type { Geometry, LayoutResult } from '../../types/scene';
import type { ResolvedSizing } from '../../types/sizing';
import { slopeReferencePlotHeight, type SlopeDerived, type SlopeMarks } from './layout';

type SlopeGeometry = Geometry<SlopeMarks, SlopeDerived>;
type SlopeResult = LayoutResult<SlopeMarks, SlopeDerived>;

/**
 * A slope's content height is the taller of its two
 * end-label stacks at the label pitch (the line box, never under 13 px, as
 * the slope spreads them), never less than the plot the same spec gets on
 * a 720 x 405 canvas, plus the frame around the plot. A label the
 * chart hid as redundant claims no room.
 */
function contentHeight({ plot, size, labels }: SlopeGeometry, plotAt720: number): number {
  const stacks = [0, 0];
  for (const label of labels) {
    if (label.kind !== 'series' || label.hidden === 'redundant') continue;
    stacks[label.rect.x + label.rect.w / 2 < plot.x + plot.w / 2 ? 0 : 1]! += Math.max(label.rect.h, 13);
  }
  return Math.ceil(size.height - plot.h + Math.max(...stacks, plotAt720) - 1e-6);
}

/** Draws a slope of an `open` size at its content height; any other slope only reports it. */
export function slopeAtContentHeight(
  geometry: SlopeGeometry, data: ChartData, options: SlopeOptions, layout: (options: SlopeOptions) => SlopeResult, open: boolean,
): SlopeResult {
  const { size } = geometry;
  const drawnAt = (height: number): SlopeResult => open && Math.abs(height - size.height) > 2
    ? layout({ ...options, size: { width: size.width, height } }) : geometry;
  // Diverging panels measure their own natural height (diverging.ts).
  if (options.variant === 'diverging') return drawnAt(geometry.sizing!.naturalHeight);
  let plotAt720 = geometry.plot.h;
  if (size.width !== 720 || size.height !== 405) {
    // The 720 px reference is the wide card: its own class and the theme the author gave, not the narrow card's.
    const wide: SlopeOptions = { ...options, theme: ownTheme(options), size: { width: 720, height: 405 } };
    // Only the narrow cap is lifted: a card that stepped down to the S class keeps it.
    withTypeClassCap(typeClassCap() === 'XS' ? undefined : typeClassCap(), () => {
      const measured = slopeReferencePlotHeight(prepareFractionData(data), withoutCallState(wide));
      if (measured !== undefined) plotAt720 = measured;
      else {
        const reference = layout(wide);
        if (!reference.refused) plotAt720 = reference.plot.h;
      }
    });
  }
  const naturalHeight = contentHeight(geometry, plotAt720);
  const drawn = drawnAt(naturalHeight);
  if (!drawn.refused) drawn.sizing = { ...drawn.sizing, naturalHeight } as ResolvedSizing;
  return drawn;
}
