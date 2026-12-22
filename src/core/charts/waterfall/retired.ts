import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of waterfall: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.orient', to: 'options.variant' },
  // An omitted variant with annotations stays vertical, so only the named one has no part for them.
  { drop({ variant }, ignore) { if (variant === 'horizontal') ignore("variant 'horizontal'", 'options.annotations', 'annotations'); } },
];
