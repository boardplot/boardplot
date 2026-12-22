import { prepareFractionData } from '../../normalize/fraction';
import { calendarCategories } from '../../calendarLabels';
import { chartSizing, NARROW_FORM, sideKeyGivesWay } from '../../sizing';
/** Zod-free heatmap chart registration. */

import type { ChartCore } from '../../registry';
import type { HeatmapData } from '../../types/data';
import type { HeatmapOptions } from '../../types/options';
import { yieldingWidths } from './columnTracks';
import { layoutHeatmap, type HeatmapDerived, type HeatmapMarks } from './layout';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { tablePaints } from '../table/paintRecipes';

export const heatmapCore: ChartCore<HeatmapData, HeatmapOptions, HeatmapMarks, HeatmapDerived> = {
  type: 'heatmap',
  retired: retiredSettings,
  sizing: chartSizing('heatmap'),
  title: 'Heatmap / matrix',
  summary: 'Row × column matrix — continuous or discrete color scale, in-cell values or Harvey balls',
  aliases: ['matrix'],
  layout: withPaints(tablePaints, (data, options) => {
    const prepared = prepareFractionData(data);
    const geo = layoutHeatmap(prepared, options);
    // The heatmap's last form is its narrow form (wrapped row names): the key beside the plot gives way only there.
    return (options as { [NARROW_FORM]?: true } | undefined)?.[NARROW_FORM] ? sideKeyGivesWay(options!, geo, (keyAbove) => layoutHeatmap(prepared, keyAbove)) : geo;
  }),
  finishLayout: (layout) => yieldingWidths('heatmap', layout, (data) => data.categories.map((category) => (typeof category === 'object' ? category.id : category)), {
    head: (id) => `category:${id}`, cell: (label, id) => label.startsWith('point:') && label.endsWith(`:${id}`),
  }),
  categoryLabels: calendarCategories,
  prepare: prepareFractionData,
  defaults: { scale: 'continuous', variant: 'value' },
  annotationKinds: ['cagr', 'diff', 'callout', 'note', 'delta', 'abs', 'text', 'line', 'arrow', 'box']
};
