import { withVariantRule } from '../../retired';

/** The retired settings of heatmap: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings = withVariantRule('heatmap', { drop({ variant }, ignore) { if (variant === 'harvey') ignore("variant 'harvey'", 'cap'); } }, [
  { at: 'options.glyph', to: 'options.variant' },
]);
