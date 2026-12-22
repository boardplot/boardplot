import { contrastRatio, mixColors } from '../../color';
import type { PaintRecipes } from '../../paintRecipes';
import { paintColor } from '../../theme';
import type { Paint } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { swatchApart } from '../../colorDistance';

/**
 * The Total bar of a table whose key names colours. Where the Total colour
 * reads as one of them (a theme whose first series colour is the Total
 * colour), it deepens toward black on a light page and white on a dark one,
 * until it stands a swatch step from every colour in the key.
 */
function totalApartColor(theme: Theme, apartFrom: readonly Paint[]): string {
  const total = paintColor(theme, { token: 'total' });
  const others = apartFrom.map((paint) => paintColor(theme, paint));
  const page = theme.color.background;
  const extreme = contrastRatio('#000000', page) >= contrastRatio('#ffffff', page) ? '#000000' : '#ffffff';
  for (let step = 0; step <= 20; step++) {
    const color = step === 0 ? total : mixColors(extreme, total, step / 20);
    if (others.every((other) => swatchApart(color, other))) return color;
  }
  return total;
}

export const bartablePaints: PaintRecipes = { colors: { 'total-apart': (theme, source) => totalApartColor(theme, source.apartFrom) } };
