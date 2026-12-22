import { withVariantRule } from '../../retired';

/** The retired settings of cohort: each is accepted for good and warns `option-deprecated` (see core/retired.ts). */
export const retiredSettings = withVariantRule('cohort', {
  variants: ['heatmap', 'pure', 'stepped'],
  drop({ options: { sort, designatedPeriod }, variant = 'heatmap' }, ignore) {
    const on = `variant '${variant}'`;
    if (variant === 'heatmap') {
      // The heatmap does not run the exhibit layout.
      ignore(on, 'cohortSizeLabel', 'exhibitLabel', 'heightFill', 'showPercentSign', 'formatScope', 'excludeCurrentPeriod', 'sort.categories');
      // Sort.segments 'reverse' puts the newest cohort first, and the other reorderings would scramble the staircase.
      const segments = (sort as { segments?: unknown } | undefined)?.segments;
      if (segments === 'asc' || segments === 'desc') ignore(on, 'sort.segments');
    }
    // false stays with its own refusal, which names the one variant that takes it.
    if (variant !== 'pure' && typeof designatedPeriod === 'number') ignore(on, 'designatedPeriod');
    if (variant !== 'heatmap') ignore(on, 'averages');
    if (variant === 'pure') ignore(on, 'legend', 'formatScope', 'colors');
  },
}, [
  { at: 'options.exhibitStyle', to: 'options.variant' },
]);
