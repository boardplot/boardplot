import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of funnel: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.layout', to: 'options.variant' },
  {
    variants: ['rows', 'centered'],
    drop({ variant }, ignore) {
      if (variant === 'centered') ignore("variant 'centered'", 'options.worstDropCallout', 'options.bandFraction');
      else ignore("variant 'rows'", 'options.totalCvr', 'options.stageShade');
    },
  },
];
