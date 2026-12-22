import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of dot: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.averageMarker.includePartial', use: 'A dot chart averages every dot in scope.' },
  ...['options.topN.threshold', 'options.topN.rest', 'options.topN.restLabel', 'options.topN.showRestCount'].map((at) => ({ at, use: 'A dot chart draws no rest bucket, because a sum of scores is not a score.' })),
  {
    variants: ['dot', 'dumbbell', 'lollipop'],
    drop({ name, variant = name === 'dumbbell' || name === 'lollipop' ? name : 'dot' }, ignore) {
      if (variant !== 'dumbbell') ignore(`variant '${variant}'`, 'options.arrow', 'options.gapColumn');
    },
  },
];
