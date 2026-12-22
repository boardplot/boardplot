import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of heatmap: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.glyph', to: 'options.variant' },
  { drop({ variant }, ignore) { if (variant === 'harvey') ignore("variant 'harvey'", 'options.cap'); } },
];
