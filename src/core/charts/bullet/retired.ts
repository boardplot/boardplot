import type { VariantRule } from '../../retired';

/** The settings only some bullets draw (see core/retired.ts). */
export const retiredSettings: readonly VariantRule[] = [
  { drop({ options }, ignore) { if (options.sharedScale === 'percentOfTarget') ignore("with sharedScale 'percentOfTarget'", 'options.targetColumns'); } },
];
