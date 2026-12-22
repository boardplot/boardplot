import { withVariantRule } from '../../retired';

/** The retired settings of waterfall: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings = withVariantRule('waterfall', {
  // An omitted variant with annotations stays vertical, so only the named one has no part for them.
  drop({ variant }, ignore) { if (variant === 'horizontal') ignore("variant 'horizontal'", 'annotations'); },
}, [
  { at: 'options.orient', to: 'options.variant' },
]);
