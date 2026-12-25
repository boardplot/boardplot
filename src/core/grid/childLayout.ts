/** Child requirements are measured at the width allocated by the grid. */
import type { Geometry, LayoutResult, RefusedLayout } from '../types/scene';
import type { Rect, Size } from '../geometry';
import { chartSizing, panelMinHeight, resolveSizing, sizeRefusal } from '../sizing';
import { maxOf, minOf } from '../arrays';
import { unitMagnitude } from '../formatSpec';
import { NormalizeError } from '../normalize/shared';
import { HEAD_ROOM, stringsIn } from '../frame';
import { KPI_HOST_TEXT, KPI_VALUE_SIZE } from '../typeFloors';
import type { GridOptions } from '../types/options';
import { categoryAnchorOptions } from './categoryInset';
import { END_LABEL_KEY } from './lineKeyTrial';
import type { PanelAnchoring } from './panelAlignment';
import { VALUE_FIT } from './valueFit';
import { withAnnotationOrigins, withoutAnnotationOrigins } from '../types/annotations';

type ChildChartLayout = (data: unknown, options: unknown) => LayoutResult;

/** The sizing of a grid or a panel that is as tall as its content. */
export const contentSizing = (width: number, minHeight: number, naturalHeight = minHeight, minWidth = 0): NonNullable<Geometry['sizing']> => ({ aspect: 'content', fit: 'content',
  minWidth, minHeight, measuredMinWidth: minWidth, measuredMinHeight: minHeight, naturalWidth: width, naturalHeight, comfortableWidth: width, comfortableHeight: naturalHeight });

/** Panel types that print a big figure in the kpi role and take part in one common figure size. */
export const hasKpiFigure = (type: string): boolean => type === 'kpi' || type === 'waffle';

/**
 * The smallest fitted figure among sibling KPI cards and waffle headlines.
 * A multi-panel waffle (more than one `label:total` node) prints panel
 * numbers, not a hero figure, so it does not take part.
 */
export function smallestKpiValueSize(children: Geometry[]): number | undefined {
  const figures = (child: Geometry) => child.scene
    .filter(node => (child.type === 'kpi' ? node.id === 'label:total:value' : node.id.startsWith('label:total:')) && node.t === 'text');
  const sizes = children.filter(child => hasKpiFigure(child.type)).map(child => ({ type: child.type, nodes: figures(child) }))
    .filter(({ type, nodes }) => type !== 'waffle' || nodes.length <= 1)
    .flatMap(({ nodes }) => nodes.map(node => node.t === 'text' ? node.font.size : Infinity));
  return sizes.length > 1 && maxOf(sizes) > minOf(sizes) ? minOf(sizes) : undefined;
}

/** Whether a panel's data names a unit anywhere: a series unit, a bar table panel unit. */
const namesUnit = (value: unknown): boolean => Array.isArray(value) ? value.some(namesUnit)
  : typeof value === 'object' && value !== null && Object.entries(value).some(([key, entry]) => (key === 'unit' ? typeof entry === 'string' : namesUnit(entry)));

/**
 * A grid unit that names a scale ("$m") is the unit of a panel that names none, and the grid prints it:
 * the panel's numbers follow its unit rule and take no second scale ("20M" under "$m").
 * A panel that names a unit in its options or its data keeps its own.
 */
export function inheritedScaleUnit(panelOptions: { unit?: unknown }, panelData: unknown, gridUnit: string | undefined): { unit?: string; unitShown?: true } {
  return panelOptions.unit === undefined && !namesUnit(panelData) && unitMagnitude(gridUnit) !== undefined ? { unit: gridUnit, unitShown: true } : {};
}

/** The panel input a refusal came from, for the grid to point it at the authored panel (`authoredPanelRefusal`). */
const refusedPanels = new WeakMap<NormalizeError, { panelId: string; data: unknown; options: unknown }>();

/** The panel a refusal came from, once: a grid that lays out again inside another pass maps it there. */
export function takeRefusedPanel(error: NormalizeError): { panelId: string; data: unknown; options: unknown } | undefined {
  const panel = refusedPanels.get(error);
  refusedPanels.delete(error);
  return panel;
}

/** A panel's annotations with their origin in the panel. The panel's own list replaces options.annotations, as at a chart root. */
export function panelAnnotations(panel: { annotations?: unknown[]; options?: object }): { annotations?: unknown[] } {
  if (panel.annotations) return { annotations: withAnnotationOrigins(panel.annotations, ['annotations']) };
  const own = (panel.options as { annotations?: unknown } | undefined)?.annotations;
  return Array.isArray(own) ? { annotations: withAnnotationOrigins(own, ['options', 'annotations']) } : {};
}

/** The internal options of a grid panel: what the alignment settled for it, and for a kpi card the text around it. */
export function settledOptions(panel: { type: string; title?: unknown; caption?: unknown }, grid: Omit<GridOptions, 'columns'>, anchored: PanelAnchoring | undefined, kpiValueSize: number | undefined): object {
  return {
    ...(hasKpiFigure(panel.type) && kpiValueSize !== undefined ? { [KPI_VALUE_SIZE]: kpiValueSize } : {}),
    ...(panel.type === 'kpi' ? { [KPI_HOST_TEXT]: stringsIn([panel.title, panel.caption, grid.title, grid.subtitle, grid.footnotes, grid.source]) } : {}),
    ...categoryAnchorOptions(anchored),
    ...(anchored?.headRoom ? { [HEAD_ROOM]: anchored.headRoom } : {}),
    ...(anchored?.valueFit ? { [VALUE_FIT]: anchored.valueFit } : {}),
    ...(anchored?.endKey ? { [END_LABEL_KEY]: true } : {}),
  };
}

/** A panel's options as the geometry records them for a caller: no measurer, and annotations without their origin. */
export function recordedPanelOptions(options: object & { measure?: unknown }): object {
  const { measure: _measure, ...rest } = options;
  return withoutAnnotationOrigins(rest);
}

/** The panel input a laid-out panel came from, where one of its warnings carries a field or a fix (`authoredPanelWarnings`). */
const laidOutPanels = new WeakMap<object, { data: unknown; options: unknown }>();

export const panelInput = (geometry: object): { data: unknown; options: unknown } | undefined => laidOutPanels.get(geometry);

export function layoutChildChart(
  data: unknown,
  options: unknown,
  layout: ChildChartLayout,
  panelId: string,
  fill = false,
): LayoutResult {
  try {
    const geometry = childLayout(data, options, layout, fill);
    if (geometry.warnings.some(warning => warning.field || warning.fix)) laidOutPanels.set(geometry, { data, options });
    return geometry;
  } catch (error) {
    if (error instanceof NormalizeError && !refusedPanels.has(error)) refusedPanels.set(error, { panelId, data, options });
    throw error;
  }
}

function childLayout(data: unknown, options: unknown, layout: ChildChartLayout, fill: boolean): LayoutResult {
  let geometry = layout(data, options);
  if (geometry.refused) return geometry;
  // Content panels stop at their natural height within a larger slot, unless they fill it. The
  // grid owns refusal/growth, so retain requirements even on a short probe.
  if (geometry.sizing?.fit === 'content' && !fill) {
    const height = geometry.sizing.naturalHeight;
    if (height < geometry.size.height) geometry = layout(data, { ...options as object, size: { width: geometry.size.width, height } });
  }
  if (geometry.refused) return geometry;
  // Canvas floors do not apply to panels. Measured content and frame
  // floors do. Variance strips keep the grid's existing short-plot policy.
  const { sizing } = geometry;
  if (sizing) {
    const minWidth = sizing.measuredMinWidth;
    const minHeight = panelMinHeight(geometry, options);
    geometry.sizing = resolveSizing({ ...sizing, minWidth, minHeight }, geometry.size, {
      minWidth, minHeight, naturalWidth: sizing.naturalWidth, naturalHeight: sizing.naturalHeight,
    });
  }
  return geometry;
}

type GridChild = { geometry: LayoutResult; row: number; column: number; rowSpan: number; columnSpan: number };
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Only rows occupied entirely by content-fit panels have a fixed content height. */
function contentRows(children: GridChild[], rows: number[], gaps: number[], automatic: boolean): (number | undefined)[] {
  return rows.map((_, row) => {
    const occupants = children.filter(child => child.row <= row && row < child.row + child.rowSpan);
    if (!automatic || occupants.length === 0 || occupants.some(child => child.geometry.sizing?.fit !== 'content')) return undefined;
    return maxOf(occupants.map(child => {
      const weight = sum(rows.slice(child.row, child.row + child.rowSpan));
      const height = child.geometry.sizing!.naturalHeight - sum(gaps.slice(child.row, child.row + child.rowSpan - 1));
      return Math.max(0, height) * rows[row]! / weight;
    }));
  });
}

/** Share the remaining canvas between flexible rows; authored weights bypass content fitting. */
export function gridRowHeights(height: number, children: GridChild[], rows: number[], gaps: number[]): number[] | undefined {
  const fixed = contentRows(children, rows, gaps, true);
  if (fixed.every(value => value === undefined)) return undefined;
  const flexibleWeight = sum(rows.filter((_, row) => fixed[row] === undefined));
  const remaining = Math.max(0, height - sum(gaps) - sum(fixed.map(value => value ?? 0)));
  return rows.map((weight, row) => fixed[row] ?? remaining * weight / flexibleWeight);
}

/**
 * Each spanned slot must hold its child's requirement, including fixed content rows.
 * `minimumRows` weights the rows for the minimum height only; the natural height keeps the slot `rows`.
 * `askedRows` weights them for the height the panels ask for (a tier asks for its plot floor, above its
 * minimum): the natural height is at least that.
 * `slotsFirst` reports the slot minimum, so a canvas short of it steps the type down before the tier minimums count.
 */
export function gridSizing(size: Size, area: Rect,
  children: GridChild[],
  rows: number[], columns: number[], rowGaps: number[], columnGaps: number[],
  automaticRows = false,
  minimumRows = rows,
  askedRows?: number[],
  slotsFirst = false,
) {
  const fixed = contentRows(children, rows, rowGaps, automaticRows);
  const required = (axis: 'row' | 'column', weights: number[], gaps: number[], mode: 'minimum' | 'natural' | 'asked' = 'minimum') => {
    const heights = weights.map((_, row) => axis === 'row' ? fixed[row] : undefined);
    const flexible = weights.map((weight, row) => heights[row] === undefined ? weight : 0);
    const total = sum(flexible);
    return sum(gaps) + sum(heights.map(value => value ?? 0)) + Math.max(0, maxOf(children.map(child => {
      const start = child[axis];
      const span = axis === 'row' ? child.rowSpan : child.columnSpan;
      const g = child.geometry;
      const need = axis === 'column' ? g.sizing?.minWidth ?? 0
        : (mode === 'natural' ? g.sizing?.naturalHeight : mode === 'asked' ? Math.max(g.sizing?.minHeight ?? 0, g.refused ? 0 : g.frame.plotMinHeight ?? 0) : g.sizing?.minHeight)
          ?? (g.refused ? 0 : Math.max(g.frame.minHeight ?? 0, g.frame.plotMinHeight ?? 0));
      const weight = sum(flexible.slice(start, start + span));
      const held = sum(heights.slice(start, start + span).map(value => value ?? 0));
      return weight === 0 ? 0 : Math.max(0, need - held - sum(gaps.slice(start, start + span - 1))) * total / weight;
    })));
  };
  const hasContentRows = fixed.some(value => value !== undefined);
  const content = hasContentRows || (children.length > 0 && children.every(child => child.geometry.sizing?.fit === 'content'));
  const policy = chartSizing('grid');
  const chrome = size.height - area.h;
  const slotMinimum = required('row', rows, rowGaps);
  const minimumHeight = minimumRows === rows ? slotMinimum : required('row', minimumRows, rowGaps);
  // Flexible rows keep their share of the grid's preferred aspect height.
  // Use that stable reference, not the current canvas, so measure and drawing agree.
  const naturalRows = hasContentRows ? Math.max(slotMinimum,
    sum(rowGaps) + sum(fixed.map(value => value ?? 0))
    + Math.max(0, resolveSizing(policy, size).naturalHeight - chrome - sum(rowGaps))
      * sum(rows.filter((_, row) => fixed[row] === undefined)) / sum(rows))
    : required('row', rows, rowGaps, 'natural');
  return resolveSizing(content ? { ...policy, fit: 'content', aspect: 'content', minHeight: 0 } : policy, size, {
    minWidth: size.width - area.w + required('column', columns, columnGaps),
    minHeight: chrome + (slotsFirst ? slotMinimum : Math.min(minimumHeight, slotMinimum)),
    ...(content ? { naturalHeight: chrome + naturalRows }
      // The minimum may come from tier minimums, below what the panels ask for: the natural height keeps that demand.
      : minimumHeight < slotMinimum ? { naturalHeight: Math.max(resolveSizing(policy, size).naturalHeight, chrome + slotMinimum, askedRows && size.height >= chrome + minimumHeight ? chrome + required('row', askedRows, rowGaps, 'asked') : 0) } : {}),
  });
}

/** Unwind a composition pass before any code reads a refused child's geometry. */
export class GridChildRefusal extends Error {
  constructor(readonly panelId: string, readonly child: RefusedLayout) {
    super(`Grid panel '${panelId}' refused layout`);
  }

  result(size: Size, sizing: RefusedLayout['sizing'], panelIndex: number): RefusedLayout {
    const result = sizeRefusal('grid', 'Grid', size, sizing);
    const childWarnings = this.child.warnings.map(warning => ({
      ...warning,
      field: ['data', 'panels', panelIndex, ...(warning.field ?? [])],
      ...(warning.fix ? { fix: warning.fix.map(fix => ({ ...fix,
        path: `/data/panels/${panelIndex}${fix.path}`,
      })) } : {}),
    }));
    result.warnings = this.child.warnings[0]?.code === 'size-below-floor'
      ? [...result.warnings, ...childWarnings] : [...childWarnings, ...result.warnings];
    return result;
  }
}
