import { prepareFractionData } from '../../normalize/fraction';
import { calendarCategories } from '../../calendarLabels';
import { chartSizing } from '../../sizing';
/** Zod-free line chart registration. */

import { captionSizedPanelLayouts, type ChartCore } from '../../registry';
import type { LineChartData } from '../../types/data';
import { layoutLine, type LineDerived, type LineMarks } from './layout';
import { lowerLineX } from './continuous';
import { validateLineLogSource } from './log';
import type { LineOptions } from './types';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { lineRecipes } from '../../paints/line';
import { withRequestParts } from '../../requestParts';
import { lineInputWarnings } from './inputWarnings';

export const lineCore: ChartCore<LineChartData, LineOptions, LineMarks, LineDerived> = {
  type: 'line',
  retired: retiredSettings,
  frameOwnsSourceLimit: true,
  sizing: chartSizing('line'),
  title: 'Line / area',
  summary:
    'Time-series lines and areas: step interpolation, gap fills, target markers, event context, AC→FC dashing, stacked and 100% variants',
  aliases: ['profile'],
  layout: withRequestParts({ input: lineInputWarnings }, withPaints(lineRecipes, (data, options) => {
    if (options) validateLineLogSource(options, data);
    return layoutLine(prepareFractionData(lowerLineX(data, options)), options);
  })),
  categoryLabels: (categories, language) => calendarCategories(categories, language, true),
  // Without options (schema normalisation) data.x stays as authored; the request and the layout lower it.
  prepare: (data, options) => {
    if (options) validateLineLogSource(options, data);
    return prepareFractionData(options ? lowerLineX(data, options) : data);
  },
  defaults: { variant: 'line' },
  annotationKinds: ['cagr', 'diff', 'delta', 'note', 'callout', 'valueLine', 'indicator100', 'abs', 'event', 'band', 'text', 'line', 'arrow', 'box']
};

captionSizedPanelLayouts.add(lineCore.layout);
