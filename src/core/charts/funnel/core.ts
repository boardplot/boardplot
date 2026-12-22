import { prepareFractionData } from '../../normalize/fraction';
import { calendarCategories } from '../../calendarLabels';
import { chartSizing, sideKeyGivesWay } from '../../sizing';
/** Zod-free funnel chart registration. */

import type { ChartCore } from '../../registry';
import type { ChartData } from '../../types/data';
import type { FunnelOptions } from '../../types/options';
import { layoutFunnel, type FunnelDerived, type FunnelMarks } from './layout';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { funnelRecipes } from '../../paints/funnel';

export const funnelCore: ChartCore<
  ChartData,
  FunnelOptions,
  FunnelMarks,
  FunnelDerived
> = {
  type: 'funnel',
  retired: retiredSettings,
  sizing: chartSizing('funnel'),
  title: 'Funnel / pipeline',
  summary:
    'Stage-flow funnel: stacked rows or an honest-width centered silhouette with derived conversion rates',
  layout: withPaints(funnelRecipes, (data, options) => {
    const prepared = prepareFractionData(data);
    const own: FunnelOptions = options ?? {};
    return sideKeyGivesWay(own, layoutFunnel(prepared, own), (keyAbove) => layoutFunnel(prepared, keyAbove));
  }),
  categoryLabels: calendarCategories,
  prepare: prepareFractionData,
  defaults: { worstDropCallout: false },
  annotationKinds: ['note', 'callout', 'delta', 'abs', 'diff', 'cagr', 'text', 'line', 'arrow', 'box']
};
