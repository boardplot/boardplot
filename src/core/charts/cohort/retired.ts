import type { RetiredSetting, VariantRule } from '../../retired';

/** The retired settings of cohort: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings: readonly (RetiredSetting | VariantRule)[] = [
  { at: 'options.exhibitStyle', to: 'options.variant' },
  {
    variants: ['heatmap', 'pure', 'stepped'],
    drop({ options: { sort, designatedPeriod }, variant = 'heatmap' }, ignore) {
      const on = `variant '${variant}'`;
      if (variant === 'heatmap') {
        // The heatmap does not run the exhibit layout.
        ignore(on, ...['cohortSizeLabel', 'exhibitLabel', 'heightFill', 'showPercentSign', 'formatScope', 'excludeCurrentPeriod', 'sort.categories'].map((key) => `options.${key}`));
        // Sort.segments 'reverse' puts the newest cohort first, and the other reorderings would scramble the staircase.
        const segments = (sort as { segments?: unknown } | undefined)?.segments;
        if (segments === 'asc' || segments === 'desc') ignore(on, 'options.sort.segments');
      }
      // false stays with its own refusal, which names the one variant that takes it.
      if (variant !== 'pure' && typeof designatedPeriod === 'number') ignore(on, 'options.designatedPeriod');
      if (variant !== 'heatmap') ignore(on, 'options.averages');
      if (variant === 'pure') ignore(on, 'options.legend', 'options.formatScope', 'options.colors');
    },
  },
];
