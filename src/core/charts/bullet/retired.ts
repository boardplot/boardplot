import { withVariantRule } from '../../retired';

/** The settings only some bullets draw (see core/retired.ts). */
export const retiredSettings = withVariantRule('bullet', { drop({ options }, ignore) { if (options.sharedScale === 'percentOfTarget') ignore("with sharedScale 'percentOfTarget'", 'targetColumns'); } });
