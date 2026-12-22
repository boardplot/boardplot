import { withVariantRule } from '../../retired';

/** The retired settings of funnel: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings = withVariantRule('funnel', {
  variants: ['rows', 'centered'],
  drop({ variant }, ignore) {
    if (variant === 'centered') ignore("variant 'centered'", 'worstDropCallout', 'bandFraction');
    else ignore("variant 'rows'", 'totalCvr', 'stageShade');
  },
}, [
  { at: 'options.layout', to: 'options.variant' },
]);
