import type { PaintRecipes } from '../paintRecipes';
import { paintColor, seriesPaint } from '../theme';
import type { Paint } from '../types/scene';
import type { Theme } from '../types/theme';
import { PALETTE_NORMAL_FLOOR, palettePerceptualDistance } from '../colorDistance';

/**
 * The story lines of a highlighted bump chart (line.bump). The first takes the
 * focus, the second the mark ink (or the first series colour a palette step
 * from the focus). A third and later one takes the first series colour that
 * is not in use and stays a palette step (PALETTE_NORMAL_FLOOR) from every
 * earlier story colour and from the context grey; with none left, the first
 * unused series colour. The choice reads the theme, so each third and later
 * line keeps it as a bump-story recipe that a repaint resolves again.
 */
export function bumpStoryPaints(theme: Theme, count: number): Paint[] {
  const css = (paint: Paint) => paintColor(theme, paint);
  const focus: Paint = { token: 'focus' };
  const pool = theme.color.series.map((_, index) => seriesPaint(index));
  const second = [{ token: 'markInk' } as Paint, ...pool]
    .find((paint) => palettePerceptualDistance(css(paint), css(focus)) >= PALETTE_NORMAL_FLOOR) ?? focus;
  const result: Paint[] = [focus, second];
  const grey = css({ token: 'neutralLight' });
  while (result.length < count) {
    const used = result.map(css);
    const unused = pool.filter((paint) => !used.includes(css(paint)));
    result.push(unused.find((paint) => [...used, grey].every((other) => palettePerceptualDistance(css(paint), other) >= PALETTE_NORMAL_FLOOR))
      ?? unused[0] ?? focus);
  }
  return result.slice(0, count);
}

/** The story colours, which a pie with several highlighted slices takes too. */
export const storyRecipes: PaintRecipes = { colors: { 'bump-story': (theme, source) => paintColor(theme, bumpStoryPaints(theme, source.count)[source.index]!) } };
