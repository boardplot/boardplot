import { CARD_MIN_WIDTH, chartSizing } from '../../sizing';
import { preparedMetricStack } from './metricStackLayout';
import { isMetricStackData, type MetricStackData } from './metricStack';
/** Zod-free grid chart registration. */

import type { ChartCore } from '../../registry';
import { gridRequiredKey } from '../../grid/gridKey';
import { compactStacks, layoutGrid, normalizeGridWithTheme, type GridDerived, type GridMarks } from './layout';
import {
  type ExplicitGridData,
  type GridInput,
  type GridLayoutOptions
} from './normalize';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { allRecipes } from '../../paints/all';
import { withRequestParts } from '../../requestParts';
import * as gridRequest from '../../grid/gridRequest';
import { comboInputWarnings, lineInputWarnings } from '../line/inputWarnings';

// Keep stack preparation in the lazy grid core, outside shared a11y imports.
function normalizeGridInput(raw: unknown, options?: GridLayoutOptions): ExplicitGridData | MetricStackData {
  return isMetricStackData(raw) ? preparedMetricStack(raw) : normalizeGridWithTheme(raw, options ?? {});
}

export const gridCore: ChartCore<GridInput, GridLayoutOptions, GridMarks, GridDerived> = {
  type: 'grid',
  retired: retiredSettings,
  sizing: { ...chartSizing('grid'), minWidth: CARD_MIN_WIDTH },
  title: 'Grid / multi-tier',
  summary: 'Facets, variance tiers and metric stacks with shared categories and computed readouts',
  aliases: ['facets'],
  // A panel's data is checked before the core of its type may have loaded.
  layout: withRequestParts({ grid: gridRequest, input: { ...lineInputWarnings, ...comboInputWarnings } }, withPaints(allRecipes, layoutGrid)),
  defaults: {},
  annotationKinds: [],
  prepare: normalizeGridInput,
  requiredKey: gridRequiredKey,
  compactForm: compactStacks
};
