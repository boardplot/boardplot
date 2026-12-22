import { mixColors } from '../color';
import type { PaintRecipes } from '../paintRecipes';
import { paintColor, paintTokenColor } from '../theme';
import type { Theme } from '../types/theme';
import { palettePerceptualDistance } from '../colorDistance';

/** How far, in OKLab x100, the land of a map region without data sits from the page. */
const QUIET_LAND_STEP = 6;
/** The land keeps this distance from every scale paint, so it never reads as the lowest class. */
const QUIET_LAND_APART = 6;
/** The land never washes closer to the page than this, so its shape stays on the page. */
const QUIET_LAND_FLOOR = 2.5;

/**
 * The quiet land of regions the data does not name (choropleth and tilemap):
 * the light neutral washed toward the page until it sits QUIET_LAND_STEP from
 * the page, then further toward the page while it reads closer than
 * QUIET_LAND_APART to a scale paint, never closer to the page than QUIET_LAND_FLOOR.
 * Only scale paints at least QUIET_LAND_STEP from the page count: a paler one
 * (the white middle of a diverging ramp) is not helped by a paler land.
 */
function quietLandColor(theme: Theme, apartFrom: readonly string[]): string {
  const page = theme.color.background;
  const base = paintTokenColor(theme, 'neutralLight');
  const fromPage = (color: string) => palettePerceptualDistance(color, page);
  const land = (w: number) => mixColors(base, page, w);
  let weight = 0;
  while (weight < 1 && fromPage(land(weight)) < QUIET_LAND_STEP) weight = Number((weight + 0.01).toFixed(2));
  const deeper = apartFrom.filter((paint) => fromPage(paint) >= QUIET_LAND_STEP);
  while (weight > 0.01 && fromPage(land(weight - 0.01)) >= QUIET_LAND_FLOOR
    && deeper.some((paint) => palettePerceptualDistance(land(weight), paint) < QUIET_LAND_APART)) weight = Number((weight - 0.01).toFixed(2));
  return land(weight);
}

export const geoRecipes: PaintRecipes = { colors: { 'quiet-land': (theme, source) => quietLandColor(theme, source.apartFrom.map((paint) => paintColor(theme, paint))) } };
