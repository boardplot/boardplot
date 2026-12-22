import { withVariantRule } from '../../retired';

/** The settings only some bars draw (see core/retired.ts). */
export const retiredSettings = withVariantRule('bar', {
  variants: ['grouped', 'stacked', 'stacked100', 'football-field', 'tornado'],
  drop({ variant = 'grouped' }, ignore) {
    const on = `variant '${variant}'`;
    if (variant !== 'tornado') ignore(on, 'tornado', 'baseValue');
    if (variant === 'tornado' || variant === 'football-field') ignore(on, 'topN.showRestCount', 'annotations', 'sort.segments');
    if (variant === 'football-field') ignore(on, 'legend');
    else ignore(on, 'currentValue');
    if (variant === 'tornado' || variant === 'grouped') ignore(on, 'connectors', 'netLine', 'grandTotalLabels');
    if (variant === 'tornado') ignore(on, 'averageMarker');
  },
});
