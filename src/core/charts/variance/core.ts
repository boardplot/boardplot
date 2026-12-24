import { prepareFractionData } from '../../normalize/fraction';
import { calendarCategories } from '../../calendarLabels';
import { chartSizing } from '../../sizing';
/** Zod-free variance chart registration. */

import type { ChartCore } from '../../registry';
import type { ChartData } from '../../types/data';
import type { VarianceOptions } from '../../types/options';
import { layoutVariance, type VarianceDerived, type VarianceMarks } from './layout';
import { retiredSettings } from './retired';

/** The series that variance.vs names is the reference, with or without the role: it never counts in the total it is compared with. */
function prepareVarianceData(data: ChartData, options?: VarianceOptions): ChartData {
  const prepared = prepareFractionData(data);
  const { vs, of } = options?.variance ?? {};
  const counts = (s: ChartData['series'][number]) => s?.role !== 'reference';
  if (of === vs || !Array.isArray(prepared?.series) || !prepared.series.some(s => s?.id === vs && counts(s))
    || !prepared.series.some(s => s?.id !== vs && counts(s))) return prepared;
  return { ...prepared, series: prepared.series.map(s => s?.id === vs ? { ...s, role: 'reference' as const } : s) };
}

export const varianceCore: ChartCore<
  ChartData,
  VarianceOptions,
  VarianceMarks,
  VarianceDerived
> = {
  type: 'variance',
  retired: retiredSettings,
  sizing: chartSizing('variance'),
  title: 'Variance / deviation',
  summary:
    'Variance tier vs PY/PL/FC: Δ columns, Δ% pins, or integrated good/bad caps on actuals',
  aliases: ['deviation'],
  layout: (data, options) => layoutVariance(prepareVarianceData(data, options), options),
  namesMustPrint: true,
  categoryLabels: calendarCategories,
  prepare: prepareVarianceData,
  defaults: {},
  annotationKinds: ['cagr', 'diff', 'delta', 'abs', 'note', 'callout', 'valueLine', 'text', 'line', 'arrow', 'box']
};
