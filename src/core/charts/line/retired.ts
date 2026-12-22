import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of line: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.variant', values: { stackedArea: 'stacked-area', area100: 'stacked100-area' } },
  {
    variants: ['line', 'area', 'stacked-area', 'stacked100-area', 'bump'],
    drop({ options: { valueAxis }, variant }, ignore) {
      const percent = (valueAxis as { percent?: unknown } | undefined)?.percent;
      if (variant === 'stacked100-area' || (percent && variant !== 'bump')) ignore("variant 'stacked100-area'", 'options.rebase100');
    },
  },
];
