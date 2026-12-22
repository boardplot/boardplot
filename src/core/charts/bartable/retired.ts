import { withVariantRule } from '../../retired';

/** The retired settings of bartable: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings = withVariantRule('bartable', {
  variants: ['panels', 'cascade'],
  drop({ options: { cascade, rounding }, variant = 'panels' }, ignore) {
    // 'sum-consistent' keeps its own refusal; under a cascade the share settings decide.
    if (variant !== 'cascade' && rounding === 'nearest') ignore(`variant '${variant}'`, 'rounding');
    // A share change needs no years: only a CAGR reads them.
    const growth = (cascade as { growth?: { measure?: unknown } } | undefined)?.growth;
    if (growth?.measure === 'share-change') ignore("growth measure 'share-change'", 'cascade.growth.years');
  },
}, [
  { at: 'options.cascade', to: 'options.variant', values: { true: 'cascade' } },
  { at: 'options.panelScale', to: 'options.sharedScale', values: { own: false, shared: true } },
]);
