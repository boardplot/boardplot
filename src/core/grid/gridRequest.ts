/** What a request does for the panels of a grid: grid/core.ts hands it over (requestParts.ts). */
import { canonicalChartType } from '../registry';
import { substitute, NormalizeError } from '../normalize/shared';
import { type WidthGroup, type WidthStep, type WidthEntry, type WidthLevel, ownWidthGroups, type MovedWidths, staleWidthWarning } from '../widthRepair';
import { isRecord } from '../lint/shared';
import type { ColumnOverride, RenderTarget } from '../types/options';
import type { LintWarning } from '../types/scene';

/** The authored widths of a grid's panels, through nested grids at any depth, repeat templates and the slices that draw. */
export function panelWidthGroups(level: WidthLevel | undefined, path: readonly WidthStep[] = []): WidthGroup[] {
  const widthsOf = (entry: WidthEntry, step: WidthStep): WidthGroup[] => {
    const type = canonicalChartType(entry.type ?? '') ?? entry.type ?? '';
    const below = [...path, step];
    return type === 'grid' ? panelWidthGroups(entry.data, below) : ownWidthGroups(type, entry.options).map((group) => ({ ...group, path: below }));
  };
  if (Array.isArray(level?.panels)) return level.panels.flatMap((panel, index) => (isRecord(panel) ? widthsOf(panel, { id: (panel as WidthEntry).id!, index }) : []));
  const template = level?.template;
  if (!template) return [];
  const slices = template.data?.bySlice;
  if (!slices || !level?.repeat || (canonicalChartType(template.type ?? '') ?? template.type) !== 'grid') return widthsOf(template, 'template');
  // Only the values draw, each with its placeholder filled in, so ids and types are read from a filled copy. Keys and indexes fit the authored data.
  const placeholder = `$${level.repeat.dimension}`;
  return level.repeat.values.flatMap((value) => {
    if (!Object.hasOwn(slices, value)) return [];
    const step = { id: substitute(template.id ?? value, placeholder, value) as string, slice: value };
    return panelWidthGroups(substitute(slices[value], placeholder, value) as WidthLevel, [...path, step]);
  });
}

/** A copy of the grid data with one panel's overrides replaced. The caller's data stays as it is. */
export function withPanelOverrides(level: WidthLevel, [step, ...rest]: readonly WidthStep[], columnOverrides: Record<string, ColumnOverride>): WidthLevel {
  if (step !== 'template' && 'slice' in step!) {
    const template = level.template!;
    const slices = template.data!.bySlice!;
    return { ...level, template: { ...template, data: { ...template.data, bySlice: { ...slices, [step.slice]: withPanelOverrides(slices[step.slice]!, rest, columnOverrides) } } } };
  }
  const entry = step === 'template' ? level.template! : level.panels![step!.index]!;
  const next = rest.length > 0 ? { ...entry, data: withPanelOverrides(entry.data!, rest, columnOverrides) } : { ...entry, options: { ...entry.options, columnOverrides } };
  if (step === 'template') return { ...level, template: next };
  const panels = [...level.panels!];
  panels[step!.index] = next;
  return { ...level, panels };
}

/** Pass the parent target through both explicit and repeated grid panels.
 * The grid already passes its width class at each measured child width.
 */
export function inheritGridTarget<D>(data: D, target: RenderTarget, textScale: number, textSize?: number): D {
  if (data === null || typeof data !== 'object') return data;
  if (Object.hasOwn(data, 'measures') && Object.hasOwn(data, 'categories')) return data;
  // A panel draws at the grid's text scale, as at its target: the grid's own theme is already scaled.
  const panel = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value;
    const entry = value as { type?: string; options?: object };
    if (entry.type === 'text' || entry.type === 'legend') return entry;
    const { textScale: _own, textSize: ownSize, ...options } = (entry.options ?? {}) as { textScale?: number; textSize?: number };
    // `textSize` on the grid applies to every panel; a panel with another value is refused, not overridden.
    if (ownSize !== undefined && ownSize !== textSize) {
      throw new NormalizeError('grid-panel-text-size', 'options.textSize', 'a grid panel cannot set its own textSize', 'set textSize once on the grid', undefined, ['options', 'textSize']);
    }
    return { ...entry, options: { ...options, target, ...(textSize !== undefined ? { textSize } : textScale === 1 ? {} : { textScale }) } };
  };
  const grid = data as { panels?: unknown[]; template?: unknown };
  return { ...data,
    ...(Array.isArray(grid.panels) ? { panels: grid.panels.map(panel) } : {}),
    ...(grid.template ? { template: panel(grid.template) } : {}),
  };
}

interface PanelChart { geometry: GridLevel; warningOffset?: number }

interface GridLevel { warnings: LintWarning[]; marks: unknown }

interface StaleWidths { path: readonly WidthStep[]; columns: readonly string[] }

/**
 * The warnings a tried width left, gone from this level's list and from every level under it. Each list holds its
 * panels' lists as ranges that repainting a panel replaces, so each later range moves back by what left before it.
 */
function withoutStaleWidths<G extends GridLevel>(level: G, stale: readonly StaleWidths[]): G {
  const leaving = level.warnings.flatMap((warning, index) => (stale.some(({ path, columns }) => staleWidthWarning(warning, columns, path)) ? [index] : []));
  const marks = level.marks as { panels?: { id: string; chart?: PanelChart }[] } | undefined;
  const panels = marks?.panels?.map((panel) => {
    const chart = panel.chart;
    if (chart?.warningOffset === undefined) return panel;
    const offset = chart.warningOffset;
    const below = stale.flatMap(({ path, columns }) => {
      const [step, ...rest] = path;
      return step !== undefined && (step === 'template' || step.id === panel.id) ? [{ path: rest, columns }] : [];
    });
    return { ...panel, chart: { ...chart,
      warningOffset: offset - leaving.filter((index) => index < offset).length,
      geometry: below.length > 0 ? withoutStaleWidths(chart.geometry, below) : chart.geometry } };
  });
  return { ...level, ...(panels ? { marks: { ...marks, panels } } : {}), warnings: level.warnings.filter((_, index) => !leaving.includes(index)) };
}

/** The same for a grid at any depth. What the author's widths did joins the outermost list after all the ranges, so a repaint leaves it alone. */
export function movedGridWarnings<G extends GridLevel>(grid: G, groups: readonly WidthGroup[], fit: MovedWidths): G {
  const stale = groups.flatMap((group, at) => (fit.moved[at]!.length > 0 ? [{ path: group.path ?? [], columns: fit.moved[at]! }] : []));
  const kept = withoutStaleWidths(grid, stale);
  return { ...kept, warnings: [...kept.warnings, ...fit.warnings] };
}
