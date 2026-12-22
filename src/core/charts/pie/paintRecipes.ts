import { tint } from '../../color';
import type { PaintRecipes } from '../../paintRecipes';
import { pieRamp } from '../../pieRamp';
import { paintColor, paintTokenColor } from '../../theme';
import type { Paint } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { storyPaints } from '../storyPaints';

const rampOf = (theme: Theme, source: { base: Paint; count: number; withOthers?: true; othersShade?: 'apart' }) =>
  pieRamp(paintColor(theme, source.base), theme.color.background, source.count, source.withOthers ? paintTokenColor(theme, 'othersMark') : undefined, source.othersShade !== 'apart', theme.marks?.contrastEdge !== true);

export const piePaints: PaintRecipes = {
  colors: {
    ...storyPaints.colors,
    // A pie ramp washes from its own top colour, lifted on a dark page.
    'pie-ramp': (theme, source) => {
      const ramp = rampOf(theme, source);
      const amount = ramp.tints[source.index] ?? 0.82;
      return amount ? tint(ramp.base, amount, theme.color.background) : ramp.base;
    },
  },
  warnings: {
    'pie-ramp-crowded': (theme, rule) => {
      const { distinguishableCount } = rampOf(theme, rule);
      return distinguishableCount < rule.count ? [{
        code: rule.kind,
        severity: 'warn',
        message: `${rule.count} slices exceed the ${distinguishableCount} distinguishable tint steps of '${paintColor(theme, rule.base)}'; adjacent slices may read alike — group small slices into 'Others'`,
      }] : [];
    },
  },
};
