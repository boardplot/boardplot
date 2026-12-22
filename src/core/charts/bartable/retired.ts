import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of bartable: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.cascade', to: 'options.variant', values: { true: 'cascade' } },
  { at: 'options.panelScale', to: 'options.sharedScale', values: { own: false, shared: true } },
  {
    variants: ['panels', 'cascade'],
    drop({ options: { cascade, rounding }, variant = 'panels' }, ignore) {
      // 'sum-consistent' keeps its own refusal; under a cascade the share settings decide.
      if (variant !== 'cascade' && rounding === 'nearest') ignore(`variant '${variant}'`, 'options.rounding');
      // A share change needs no years: only a CAGR reads them.
      const growth = (cascade as { growth?: { measure?: unknown } } | undefined)?.growth;
      if (growth?.measure === 'share-change') ignore("growth measure 'share-change'", 'options.cascade.growth.years');
    },
  },
];
