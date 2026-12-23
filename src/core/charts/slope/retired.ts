import { withVariantRule } from '../../retired';

/** The settings only some slopes draw (see core/retired.ts). */
export const retiredSettings = withVariantRule('slope', {
  variants: ['lines', 'diverging'],
  drop({ variant }, ignore) {
    if (variant === 'diverging') ignore("variant 'diverging'", 'legend', 'annotations');
    else ignore("variant 'lines'", 'diverging');
  },
});
