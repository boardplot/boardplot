import type { VariantRule } from '../../retired';

/** The settings only some slopes draw (see core/retired.ts). */
export const retiredSettings: readonly VariantRule[] = [
  {
    variants: ['lines', 'diverging'],
    drop({ variant }, ignore) {
      if (variant === 'diverging') ignore("variant 'diverging'", 'options.legend', 'options.annotations', 'annotations');
      else ignore("variant 'lines'", 'options.diverging');
    },
  },
];
