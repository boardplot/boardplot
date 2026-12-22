import type { VariantRule } from '../../retired';

/** The settings only some bars draw (see core/retired.ts). */
export const retiredSettings: readonly VariantRule[] = [
  {
    variants: ['grouped', 'stacked', 'stacked100', 'football-field', 'tornado'],
    drop({ variant = 'grouped' }, ignore) {
      const on = `variant '${variant}'`;
      if (variant !== 'tornado') ignore(on, 'options.tornado', 'options.baseValue');
      if (variant === 'tornado' || variant === 'football-field') ignore(on, 'options.topN.showRestCount', 'options.annotations', 'annotations', 'options.sort.segments');
      if (variant === 'football-field') ignore(on, 'options.legend');
      else ignore(on, 'options.currentValue');
      if (variant === 'tornado' || variant === 'grouped') ignore(on, 'options.connectors', 'options.netLine', 'options.grandTotalLabels');
      if (variant === 'tornado') ignore(on, 'options.averageMarker');
    },
  },
];
