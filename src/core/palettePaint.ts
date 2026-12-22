import type { Paint } from './types/scene';
import type { Theme } from './types/theme';
import { seriesPaint } from './theme';

/**
 * Semantic layouts normally keep paints symbolic so the renderer owns theme
 * resolution. A named palette is a layout option, however, and is not visible
 * to the renderer. Materialise only the compatible semantic roles when a
 * valid named ramp was selected; judgment roles never pass through here.
 */
export function semanticPalettePaint(
  theme: Theme,
  name: string | undefined,
  token: 'neutral' | 'neutralMark' | 'neutralLight' | 'highlight' | 'focus' | 'spark' | 'total' | 'others' | 'sequential',
  tintAmount?: number,
): Paint {
  // The one sequential recipe tints
  // of series 1, or of the selected palette's first rank. The accent stays
  // for an authored focus.
  if (token === 'sequential') {
    const paint = seriesPaint(0, name !== undefined && theme.color.palettes?.[name] !== undefined ? name : undefined);
    return tintAmount === undefined ? paint : { ...paint, tint: tintAmount };
  }
  if (name === undefined || theme.color.palettes?.[name] === undefined) {
    return tintAmount === undefined ? { token } : { token, tint: tintAmount };
  }
  if (token === 'others') {
    return tintAmount === undefined ? { token } : { token, tint: tintAmount };
  }
  // A named palette outranks the spark role with its first rank, as it
  // outranks the neutral.
  const index = token === 'neutral' || token === 'neutralMark' || token === 'spark' || token === 'total' ? 0 : 1;
  return {
    ...seriesPaint(index, name),
    ...(tintAmount === undefined ? {} : { tint: tintAmount }),
  };
}
