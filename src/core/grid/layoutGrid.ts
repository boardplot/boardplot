import { ownTheme } from '../target';
import { a11yDescription } from '../a11yDescription';
import { structureCount } from '../structureCounts';
import { VALUE_FIT, valueFitOf } from './valueFit';
import { alignCategoryPanels, alignValueLengths, alignValuePanels, dropHeadRoomFloors, expectedColumnShare, fitVarianceBars, floorIsPlotFloor, shareCategoryNames, type PanelAnchoring } from './panelAlignment';
import { END_LABEL_KEY, endsInKey, GRID_LINE_KEY_TRIAL, INLINE_FALLBACK_MAX_WIDTH, type GridLineKeyTrial } from './lineKeyTrial';
import { categoryAnchorOptions, COLUMN_TOP_PAD, columnNameBand, panelAnchoring } from './categoryInset';
import { chartString } from '../strings/layoutGrid';
/**
 * Grid — facets AND variance tiers, one primitive.
 * `sharedAxis: 'category'` aligns panels column-for-column via a two-pass
 * layout: pass 1 discovers each panel's plot rect, pass 2 re-lays out with
 * left/right margins adjusted so every plot spans the same x-range. Child
 * geometries are id-prefixed and translated into place — the composed scene
 * stays paint-ready; renderers still add nothing.
 */

import { HEAD_ROOM, LEFT_OUT_OF_NOTE, panelNoteTexts, MIN_PLOT_H, slotDemandHeight, type FrameInput } from '../frame';
import { collectGridLegendItems, gridLegendInput, gridPanelsKeepEndNames, hatchStrengthFor, solveGridFrame } from './gridKey';
import { balanceVarianceTierPlots, gridShare, VARIANCE_TIER, varianceTierChromeFloor, varianceTierWeights } from './varianceTiers';
import { boundsOf, sameRect, type Rect } from '../geometry';
import { createOccupiedIndex } from '../label/occupied';
import { PRIORITY, solveLabels, translateLeaderPath, type LabelRequest } from '../label/solver';
import type { OwnerRef } from '../types/cell';
import { NormalizeError, resolveCanvasOptions, resolveSize } from '../normalize/shared';
import { mergeLocale } from '../normalize/optionShapes';
import { HEIGHT_PROBE, plotForFloor } from '../sizing';
import { captionSizedPanelLayouts, getChart } from '../registry';
import { panelNoteData } from '../panelNoteData';
import { GridChildRefusal, gridRowHeights, gridSizing, hasKpiFigure, inheritedScaleUnit, layoutChildChart, panelAnnotations, recordedPanelOptions, smallestKpiValueSize } from './childLayout';
import { KPI_HOST_TEXT, KPI_VALUE_SIZE } from '../typeFloors';
import { stringsIn } from '../frame';
import { authoredStrings } from '../strings';
import { defaultMeasurer, isCachedTextMeasurer, wrapText, type FontSpec, type TextMeasurer } from '../text';
import { lineBoxes } from '../textClip';
import { optionKey, PLAN_ONLY, UNPAINTED } from '../layoutPlan';
import { layoutStepKey, panelTypeClass, resolveTheme, themeForWidth, typeWidthClass, type TypeWidthClass } from '../theme';
import type { GridData, GridPanel } from '../types/data';
import type { ThemeRef } from '../types/theme';
import type { GridOptions, LegendOptions, LocaleSpec } from '../types/options';
import type { AxisGeometry, Geometry, LayoutResult, LintWarning, PlacedLabel, SceneNode } from '../types/scene';
import { isRecord } from '../lint/shared';
import { maxOf, minOf } from '../arrays';

export interface GridMarks {
  panels: {
    id: string;
    type: string;
    plot: Rect;
    content: Rect;
    title: string;
    chart?: { options: object; geometry: Geometry; offset: { x: number; y: number }; warningOffset?: number; warningOwnerPrefix?: string; theme?: ThemeRef };
    titleNodeId?: string;
    captionNodeId?: string;
  }[];
}

export interface GridDerived {
  sharedPlotX?: number;
  sharedPlotW?: number;
  tierGap?: number;
}

const TIER_WEIGHT_FIRST = 2.2;
const TIER_SLACK_PASSES = 32;
const TIER_SLACK_BACKOFFS = 8;
/** The plot a squashed tier keeps (balanceVarianceTierPlots steps in at 10 px), with rounding room. */
const TIER_PLOT_FLOOR = 10.5;
/** The warnings of a panel that keeps a value off its plot. */
const DROPPED_VALUE_WARNINGS = new Set(['label-hidden', 'values-in-note', 'value-labels-dropped-series']);

/**
 * The name every panel shares as options.scaleGroup.y, or null. Panels on one
 * value scale must get equal slot heights — otherwise identical domains map to
 * different pixel-per-unit rates and "same scale" is a lie the eye catches.
 */
export function sharedYGroup(panels: { options?: object }[]): string | null {
  let group: string | null = null;
  for (const p of panels) {
    const sg = (p.options as Record<string, unknown> | undefined)?.scaleGroup;
    const y =
      sg !== null && typeof sg === 'object' && !Array.isArray(sg)
        ? (sg as Record<string, unknown>).y
        : undefined;
    if (typeof y !== 'string') return null;
    if (group === null) group = y;
    else if (group !== y) return null;
  }
  return group;
}

export function tierWeights(panels: { type?: string; options?: object }[]): number[] {
  const uniformScale = sharedYGroup(panels) !== null;
  const varianceWeights = !uniformScale ? varianceTierWeights(panels) : undefined;
  if (varianceWeights) return varianceWeights;
  return panels.map((_, index) =>
    index === 0 && panels.length > 1 && !uniformScale ? TIER_WEIGHT_FIRST : 1,
  );
}

/** A panel caption wrapped to its width, with the box it fills. */
export function measuredCaption(text: string, font: FontSpec, width: number, measure: TextMeasurer) {
  const { lines, truncated } = wrapText(text, font, width, Number.MAX_SAFE_INTEGER, measure);
  const sizes = lines.map(line => measure(line, font));
  // A word wider than the width is cut; `title` keeps the whole text for the warning and the reading.
  return { lines, ...(truncated ? { title: text } : {}), width: Math.max(...sizes.map(size => size.width)),
    height: Math.max(...sizes.map(size => size.height)) + (lines.length - 1) * font.size * (font.lineHeight ?? 1.2) };
}

/**
 * The first tier that has not explicitly suppressed category labels. Over variance tiers the column panel
 * owns them wherever it is listed, so the tiers stand where variancePosition puts them.
 */
export function sharedCategoryLabelOwner(panels: { type?: string; options?: object }[]): number {
  const labelled = (panel: { options?: object }) => {
    const options = isRecord(panel.options) ? panel.options : {};
    if (options.labels === false) return false;
    return !isRecord(options.labels) || options.labels.category !== false;
  };
  const column = varianceTierWeights(panels) ? panels.findIndex((panel) => panel.type === 'column' && labelled(panel)) : -1;
  return column >= 0 ? column : panels.findIndex(labelled);
}

/**
 * Bottom-up tier order: the shared category-axis owner anchors the exhibit. The other tiers stand over it in
 * authored order, or under it in authored order with `variancePosition: 'below'`.
 */
export function bottomUpTierOrder(panels: { type?: string; options?: object }[], position: GridOptions['variancePosition'] = 'above'): number[] {
  const owner = sharedCategoryLabelOwner(panels);
  const indexes = panels.map((_, index) => index);
  // With every category label off, 'below' still anchors on the column panel.
  const anchor = owner >= 0 ? owner : position === 'below' ? panels.findIndex((panel) => panel.type === 'column') : -1;
  if (anchor < 0) return indexes;
  const others = indexes.filter((index) => index !== anchor);
  return position === 'below' ? [...others.reverse(), anchor] : [anchor, ...others];
}

function soloPanelReserve(share: GridOptions['sharedAxis'], panels: GridPanel[]): number {
  if (share !== 'category' || panels.length !== 1) return 0;
  const panel = panels[0]!;
  const hasCaption =
    (typeof panel.title === 'string' && panel.title.trim().length > 0) ||
    (typeof panel.caption === 'string' && panel.caption.trim().length > 0);
  const marginTop = (panel.options as { margin?: { top?: number } } | undefined)?.margin?.top;
  return hasCaption ? (typeof marginTop === 'number' ? marginTop : 20) : 0;
}

/**
 * Facet gaps: the one internal set of gaps between grid panels. Not an option and
 * not a schema field; a theme moves them only through `space.tierGap` and `space.facetGap`.
 *
 * - Tier gap (`theme.space.tierGap`): between stacked tiers of a one-column grid.
 * - Facet gap (`theme.space.facetGap`, 28 px in the default theme): between the rows and the
 *   columns of plain facets; the authored grid's `gutters` also default to it.
 * - FACET_HEADED_ROW_GAP (5 px): between the rows of facets that carry their own heading band
 *   (an axis label baseline stands 27 px over the next heading).
 * - Headed column gap (`facetHeadedColumnGap`): between the columns of those facets. The facet gap
 *   scaled along FACET_HEADED_COLUMN_LADDER, the gutter per card width
 *   (20 / 24 / 32 / 40 / 48 px at 320 / 400 / 480 / 720 / 960 for the default 28 px).
 *
 * The grid chart hands the headed gaps to the composer under FACET_GAPS; without it the
 * composer uses the tier gap or the facet gap.
 */
const FACET_HEADED_ROW_GAP = 5;
const FACET_HEADED_COLUMN_LADDER: readonly (readonly [width: number, gap: number])[] = [[320, 20], [400, 24], [480, 32], [720, 40], [960, 48]];
/** The default theme's facet gap, the base the ladder is measured against. */
const FACET_GAP_BASE = 28;

/** The column gap of headed facets on a card `width` px wide (see Facet gaps). */
function facetHeadedColumnGap(facetGap: number, width: number): number {
  // Linear between the ladder's widths; the end steps hold outside them.
  const ladder = FACET_HEADED_COLUMN_LADDER;
  const i = ladder.findIndex(([w]) => w >= width);
  let gap: number;
  if (i === 0) gap = ladder[0]![1];
  else if (i < 0) gap = ladder[ladder.length - 1]![1];
  else {
    const [w0, g0] = ladder[i - 1]!;
    const [w1, g1] = ladder[i]!;
    gap = g0 + ((g1 - g0) * (width - w0)) / (w1 - w0);
  }
  return Math.round((gap * facetGap) / FACET_GAP_BASE);
}

/** The gaps of headed facets (see Facet gaps). */
export function facetHeadedGaps(facetGap: number, width: number): { row: number; column: number } {
  return { row: FACET_HEADED_ROW_GAP, column: facetHeadedColumnGap(facetGap, width) };
}

/** Internal option key: the row and column gaps the grid chart sets for headed facets. */
export const FACET_GAPS = Symbol('facetGaps');

/** The height of a column panel's category row (columnNameBand) and its height floor. */
interface PanelChrome { band?: number; floor?: number }
/** Internal option key: the panel chrome of headed facets that the layouts of one request have measured, by panel and width. */
export const PANEL_CHROMES = Symbol('panelChromes');
export type PanelChromes = Map<string, PanelChrome>;

/** Internal option key: the panel ids of each shared y scale group the grid chart resolved; a clamped or log panel left its group. */
export const SCALE_GROUP_MEMBERS = Symbol('scaleGroupMembers');

type GridChild = {
  def: NonNullable<ReturnType<typeof getChart>>;
  geo: Geometry;
  recordOptions: object;
  sameGridKey?: boolean;
  tierCaption?: string;
  tierDetail?: string;
  /** The category inset and head room the alignment settled; both relayouts below read the same holder. */
  anchored?: PanelAnchoring;
};

export function layoutGrid(data: GridData, options: GridOptions = {}): LayoutResult<GridMarks, GridDerived> {
  options = resolveCanvasOptions(options);
  if (!data || !Array.isArray(data.panels) || data.panels.length === 0) {
    throw new NormalizeError('empty-data', 'panels', 'grid requires at least one panel');
  }
  const size = resolveSize(options.size);
  // Panels inherit the GRID canvas's width class (a panel is not a canvas).
  const gridClass: TypeWidthClass = panelTypeClass(options) ?? typeWidthClass(size.width);
  const theme = themeForWidth(resolveTheme(options.theme), gridClass);
  const measure = options.measure ?? defaultMeasurer;
  const share = gridShare(data.panels, options.sharedAxis);
  const compactTiers = share === 'category' && data.panels.length > 1;
  const varianceTiers = compactTiers && varianceTierWeights(data.panels) !== undefined;
  const varianceWeights = varianceTiers && sharedYGroup(data.panels) === null ? tierWeights(data.panels) : undefined;
  const warnings: LintWarning[] = [];
  if (share === 'category' && ((options.columns ?? 1) !== 1 || options.panelOrder !== undefined)) {
    warnings.push({ code: 'grid-tier-order', severity: 'warn',
      message: 'Category tiers use one column and bottom-up order, with the category-axis owner at the bottom; columns and panelOrder do not set their visual order',
      suggest: "use sharedAxis: 'none' for facet columns in array or panelOrder order" });
  }
  if (options.valueAxis?.break) warnings.push({ code: 'axis-break-unsupported', severity: 'warn', message: "chart type 'grid' does not support valueAxis.break — ignored" });
  let legendInput: FrameInput['legend'];
  if (options.legend && options.legend !== 'none' && options.legend !== 'auto') {
    const legendOptions: LegendOptions =
      typeof options.legend === 'string' ? { position: options.legend } : options.legend;
    legendInput = gridLegendInput(collectGridLegendItems(data.panels, options, measure), legendOptions, options, warnings);
  }

  // ---- grid-level frame ----
  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const frameResult = solveGridFrame(options, legendInput, theme, measure, occupied);
  const area = frameResult.plot;

  // ---- panel slots ----
  const n = data.panels.length;
  const categoryOwner = compactTiers ? sharedCategoryLabelOwner(data.panels) : -1;
  const bottomUpOrder = bottomUpTierOrder(data.panels, options.variancePosition);
  const columns = share === 'category' ? 1 : Math.max(1, options.columns ?? 1);
  const rows = Math.ceil(n / columns);
  const facetGaps = (options as { [FACET_GAPS]?: { row: number; column: number } })[FACET_GAPS];
  const gap = columns === 1 ? theme.space.tierGap : facetGaps?.column ?? theme.space.facetGap;
  const rowGap = columns === 1 ? gap : facetGaps?.row ?? gap;
  const slots: Rect[] = [];
  if (share === 'category') {
    const gap = theme.space.tierGap;
    const weights = tierWeights(data.panels);
    const wSum = weights.reduce((a, b) => a + b, 0);
    const usable = area.h - gap * (n - 1);
    let y = area.y + area.h;
    for (const i of bottomUpOrder) {
      const h = (usable * weights[i]!) / wSum;
      y -= h;
      slots[i] = { x: area.x, y, w: area.w, h };
      y -= gap;
    }
  } else {
    const cols = columns;
    const cw = (area.w - gap * (cols - 1)) / cols;
    const ch = (area.h - rowGap * (rows - 1)) / rows;
    for (let i = 0; i < n; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      slots.push({ x: area.x + c * (cw + gap), y: area.y + r * (ch + rowGap), w: cw, h: ch });
    }
  }

  // ---- category consistency check (sharedAxis mode) ----
  if (share === 'category') {
    const idLists = data.panels.map((p) => {
      const d = p.data as { categories?: ({ id?: string } | string)[] } | undefined;
      return Array.isArray(d?.categories) ? d.categories.map((c) => (typeof c === 'string' ? c : c.id)) : null;
    });
    const first = idLists.findIndex((ids) => ids !== null);
    const firstIds = idLists[first];
    const other = idLists.findIndex((ids) => ids !== null && firstIds != null
      && (ids.length !== firstIds.length || ids.some((id, index) => id !== firstIds[index])));
    // Shared positions over different categories would put one
    // panel's Q3 above another's Mar, so the grid is refused, not drawn.
    if (other >= 0) {
      warnings.push({
        code: 'grid-category-mismatch',
        severity: 'error',
        message: `sharedAxis "category" aligns every panel on one category axis, but panel '${data.panels[other]!.id}' has categories ${idLists[other]!.join(', ')} where panel '${data.panels[first]!.id}' has ${firstIds!.join(', ')}`,
        suggest: "give every panel the same category ids in the same order, or set options.sharedAxis to 'none' so each panel keeps its own axis. The independent axes can need more room; leave the height open or increase the chart size.",
        field: ['data', 'panels', other, 'data', 'categories'],
      });
    }
  }

  // ---- layout children (two passes when aligning) ----
  // All compact tier headings share the same font. Width alone can change their wrapping in this pass.
  const headings = compactTiers && isCachedTextMeasurer(measure)
    ? new Map<number, Map<string, ReturnType<typeof measuredCaption>>>() : undefined;
  const headingSize = (text: string, font: FontSpec, width: number) => {
    if (!headings) return measuredCaption(text, font, width, measure);
    let byText = headings.get(width);
    if (!byText) headings.set(width, byText = new Map());
    let size = byText.get(text);
    if (!size) byText.set(text, size = measuredCaption(text, font, width, measure));
    return size;
  };
  // A built-in variance tier names its reference and whether it shows a percent.
  // These stay fixed across slot heights during this draw.
  const varianceNames = varianceWeights && measure === defaultMeasurer ? new Map<number, string>() : undefined;
  let uniformLineEndpointLegend = false;
  // under legend 'none', or a key row that keys only some series, each line
  // panel keeps the end names it can fit; a panel that cannot fit them is keyed by the grid.
  const keepEndNames = gridPanelsKeepEndNames(options);
  let kpiValueSize: number | undefined;
  const layoutPanel = (
    panel: GridPanel,
    panelIndex: number,
    slot: Rect,
    marginLR?: { left?: number; right?: number; bottom?: number },
    anchored?: PanelAnchoring,
    keyTrial?: 'check' | GridChild,
  ): GridChild => {
    const def = getChart(panel.type);
    if (!def) {
      throw new NormalizeError('unknown-type', `panels[${panel.id}].type`, `unknown chart type '${panel.type}'`);
    }
    const panelOpts = resolveCanvasOptions((panel.options ?? {}) as Record<string, unknown>);
    const authoredTitle =
      typeof panelOpts.title === 'string' && panelOpts.title.trim().length > 0 ? panelOpts.title : undefined;
    const panelCaption = (panel as GridPanel & { caption?: unknown }).caption;
    const tierDetail =
      compactTiers && typeof panelCaption === 'string' && panelCaption.trim().length > 0
        ? panelCaption.trim()
        : undefined;
    const labels =
      compactTiers && panelIndex !== categoryOwner ? withoutCategoryLabels(panelOpts.labels) : panelOpts.labels;
    const suppressTitle = compactTiers && panelOpts.title !== false && (authoredTitle !== undefined || def.type === 'variance');
    const opts = {
      ...def.defaults,
      ...panelOpts,
      ...(options.colorblindSafe !== undefined && panelOpts.colorblindSafe === undefined ? { colorblindSafe: options.colorblindSafe } : {}),
      ...(hasKpiFigure(def.type) && kpiValueSize !== undefined ? { [KPI_VALUE_SIZE]: kpiValueSize } : {}),
      ...(def.type === 'kpi' ? { [KPI_HOST_TEXT]: stringsIn([panelCaption, (panel as { title?: unknown }).title, options.title, options.subtitle, options.footnotes, options.source]) } : {}),
      // The value is the panel count, so a tier knows whether it is the only one (isSingleVarianceTier).
      ...(varianceTiers && def.type === 'variance' ? { [VARIANCE_TIER]: data.panels.length } : {}),
      // The categories move inside the plot, so stacked panels keep one plot rectangle.
      ...categoryAnchorOptions(anchored),
      ...(anchored?.headRoom ? { [HEAD_ROOM]: anchored.headRoom } : {}),
      ...(anchored?.valueFit ? { [VALUE_FIT]: anchored.valueFit } : {}),
      ...(anchored?.endKey ? { [END_LABEL_KEY]: true } : {}),
      ...(compactTiers
        ? { ...(suppressTitle ? { title: '' } : {}), ...(labels !== undefined ? { labels } : {}) }
        : {}),
      ...panelAnnotations(panel),
      ...(legendInput && (def.type === 'column' || def.type === 'combo') ? { [Symbol.for('boardplot.panelKeyed')]: true } : {}),
      ...(uniformLineEndpointLegend && def.type === 'line'
        ? { gridEndpointIdentity: 'legend' as const }
        : {}),
      ...inheritedScaleUnit(panelOpts, panel.data, options.unit),
      target: options.target, theme: panelOpts.theme ?? ownTheme(options),
      locale: mergeLocale(options.locale, (panelOpts.locale ?? undefined) as LocaleSpec | string | undefined),
      ...hatchStrengthFor(panelOpts as Record<string, unknown>, options),
      ...(options.strings ? { strings: { ...authoredStrings(options), ...(panelOpts.strings as object) } } : {}),
      size: { width: slot.w, height: slot.h },
      ...(marginLR
        ? { margin: { ...(panelOpts.margin as object | undefined), ...marginLR } }
        : {}),
      measure,
      typeClass: panelTypeClass(options) ?? typeWidthClass(resolveSize(options.size).width),
      ...(PLAN_ONLY in options || UNPAINTED in options ? { [UNPAINTED]: true } : {}),
    };
    if (keyTrial && keyTrial !== 'check') {
      // Keep the caption margin from the equivalent draw. Build the options in their usual order.
      const { margin } = keyTrial.recordOptions as { margin?: object };
      const recorded = margin ? { ...opts, margin } : opts;
      return { ...keyTrial, recordOptions: recordedPanelOptions(recorded) };
    }
    const check: GridLineKeyTrial | undefined = keyTrial === 'check' && measure === defaultMeasurer && !uniformLineEndpointLegend
      && !keepEndNames && def.type === 'line' && slot.w <= INLINE_FALLBACK_MAX_WIDTH && captionSizedPanelLayouts.has(def.layout)
      ? { calls: 0, same: true } : undefined;
    const draw = (next: object) => {
      const child = layoutChildChart(panel.data, check ? { ...next, [GRID_LINE_KEY_TRIAL]: check } : next, def.layout as (data: unknown, options: unknown) => LayoutResult, panel.id);
      if (child.refused) throw new GridChildRefusal(panel.id, child);
      return child;
    };
    // Plain column and line panels return geometry at either margin. Their authored caption already fixes the reserve.
    const knownCaption = compactTiers && authoredTitle !== undefined && reusePanels && !opts.annotations?.length
      && captionSizedPanelLayouts.has(def.layout);
    const knownVariance = varianceNames?.get(panelIndex);
    const probe = knownCaption || knownVariance !== undefined ? undefined : draw(opts);
    const autoTierName = knownVariance ?? (probe?.derived as { tierName?: unknown } | undefined)?.tierName;
    if (varianceNames && def.type === 'variance' && !opts.annotations?.length
      && probe && varianceTierChromeFloor.has(probe.plot) && typeof autoTierName === 'string') {
      varianceNames.set(panelIndex, autoTierName);
    }
    const tierCaption = compactTiers && panelOpts.title !== false
      ? authoredTitle ?? (typeof autoTierName === 'string' ? autoTierName : undefined)
      : undefined;
    const tierFont = { family: theme.type.family, ...theme.type.axis };
    const tierReserve = compactTiers
      ? (tierCaption ? headingSize(tierCaption, tierFont, slot.w).height : 0) +
        (tierCaption && tierDetail ? theme.space.labelPad : 0) +
        (tierDetail ? headingSize(tierDetail, tierFont, slot.w).height : 0) +
        (tierCaption || tierDetail ? theme.space.labelPad : 0)
      : 0;
    const childMargin: Record<string, unknown> = isRecord(opts.margin) ? opts.margin : {};
    const marginTop = typeof childMargin.top === 'number' ? childMargin.top : 20;
    let finalOptions = tierReserve > 0 ? { ...opts, margin: { ...childMargin, top: Math.max(marginTop, tierReserve) } } : opts;
    let geo;
    try {
      geo = tierReserve > marginTop ? draw(finalOptions) : probe ?? draw(opts);
    } catch (error) {
      // Attribute an invalid original input to the original panel options before its caption margin was applied.
      if (!probe && tierReserve > marginTop) draw(opts);
      throw error;
    }
    // upper endpoint labels can extend above the plot's top margin.
    // Reserve the caption above the child's first ink, not just above its plot.
    if (options.target && tierReserve > 0) {
      for (let pass = 0; pass < 3; pass++) {
        const missing = Math.ceil(tierReserve - occupiedBounds(geo, measure).y);
        if (missing <= 0) break;
        const margin = finalOptions.margin as Record<string, number> | undefined;
        finalOptions = { ...finalOptions, margin: { ...margin, top: (margin?.top ?? marginTop) + missing } };
        geo = draw(finalOptions);
      }
    }
    return {
      def,
      geo,
      recordOptions: recordedPanelOptions(finalOptions),
      ...(check?.calls && check.same ? { sameGridKey: true } : {}),
      tierCaption,
      ...(tierDetail ? { tierDetail } : {}),
    };
  };

  const baseMargins = data.panels.map((p) => {
    const m = resolveCanvasOptions((p.options ?? {}) as Pick<GridOptions, 'canvas' | 'margin'>).margin;
    return { left: m?.left ?? 28, right: m?.right ?? 28 };
  });

  let sharedX: number | undefined;
  let sharedW: number | undefined;
  const landsOnEndpointLegend = (children: GridChild[]): boolean =>
    children.some(
      (child) =>
        child.def.type === 'line' &&
        (child.geo.derived as { endpointLabelEconomy?: { strategy?: unknown } })
          .endpointLabelEconomy?.strategy === 'legend',
    );
  const alignedPanels = (children: GridChild[]) => children.map((child, i) => {
    const anchored = child.anchored ??= panelAnchoring(child.def.type, data.panels[i]!.options);
    const columnOptions = child.recordOptions as { annotations?: unknown[]; ratioTier?: unknown; labels?: { category?: boolean; point?: boolean; segment?: boolean } };
    return {
      geometry: child.geo, slot: slots[i]!,
      // With the category row off and no ratio tier, the column only subtracts room from its frame.
      columnPlotFloor: child.def.type === 'column' && captionSizedPanelLayouts.has(child.def.layout)
        && measure === defaultMeasurer && child.geo.labels.length === 0 && child.geo.warnings.length === 0
        && !columnOptions.ratioTier && !columnOptions.annotations?.length && columnOptions.labels?.category === false
        && columnOptions.labels.point === false && columnOptions.labels.segment === false,
      margin: (child.recordOptions as { margin?: { left?: number; right?: number; bottom?: number } }).margin ?? {},
      anchored,
      relayout: (margin: { left?: number; right?: number; bottom?: number }) => {
        Object.assign(child, layoutPanel(data.panels[i]!, i, slots[i]!, margin, anchored));
        return child.geo;
      },
    };
  });
  let lostPlot = 0;
  const alignSharedValues = (children: GridChild[]) => {
    const panels = alignedPanels(children);
    if (share !== 'category') shareCategoryNames(panels);
    const resolved = (options as { [SCALE_GROUP_MEMBERS]?: Record<string, string[]> })[SCALE_GROUP_MEMBERS];
    if (resolved) {
      for (const ids of Object.values(resolved)) {
        const members = panels.filter((_, i) => ids.includes(data.panels[i]!.id));
        const across = members.filter((child) => valueFitOf(child.geometry));
        alignValueLengths(across);
        const lost = alignValuePanels(members.filter((child) => !across.includes(child)), theme);
        // Panels side by side gave up plot for a neighbour's heading: an automatic height settles again with that room.
        if (lost > 0 && share !== 'category') {
          slotDemandHeight.add(frameResult.frame);
          lostPlot = Math.max(lostPlot, lost);
        }
      }
      return children;
    }
    const groups = new Set(data.panels.map(panel => (panel.options as { scaleGroup?: { y?: string } })?.scaleGroup?.y));
    for (const group of groups) if (group !== undefined) {
      alignValuePanels(panels.filter((_, i) => (data.panels[i]!.options as { scaleGroup?: { y?: string } })?.scaleGroup?.y === group), theme);
    }
    return children;
  };
  // A custom measurer can return a new width on a second call.
  const reusePanels = isCachedTextMeasurer(measure);
  // Facet rows on one scale: a row with a taller heading or name band takes that height from the canvas, not from
  // its plots, so every row keeps one plot height and no row ends in a blank band.
  const scaleGroups = Object.values((options as { [SCALE_GROUP_MEMBERS]?: Record<string, string[]> })[SCALE_GROUP_MEMBERS] ?? {});
  const rowsOnOneScale = rows >= 2 && scaleGroups.length === 1 && scaleGroups[0]!.length === n;
  const inRow = <T>(values: T[], row: number) => values.slice(row * columns, (row + 1) * columns);
  /** What each row takes above and below its plots. */
  const rowChromes = (panels: { plot: { y: number; h: number }; h: number }[]) => Array.from({ length: rows }, (_, row) =>
    maxOf(inRow(panels, row).map(({ plot }) => plot.y)) + maxOf(inRow(panels, row).map(({ plot, h }) => h - plot.y - plot.h)));
  /** Give every row its chrome and one plot height. False when the slots have it already, or have no room for it. */
  const seatRows = (chrome: number[]): boolean => {
    const plot = (area.h - rowGap * (rows - 1) - chrome.reduce((sum, height) => sum + height, 0)) / rows;
    if (plot < MIN_PLOT_H || chrome.every((height, row) => Math.abs(plot + height - slots[row * columns]!.h) <= 0.25)) return false;
    let y = area.y;
    chrome.forEach((height, row) => {
      for (const slot of inRow(slots, row)) Object.assign(slot, { y, h: plot + height });
      y += plot + height + rowGap;
    });
    return true;
  };
  const fitRows = (children: GridChild[]): GridChild[] => {
    if (!rowsOnOneScale || !seatRows(rowChromes(children.map(({ geo }) => ({ plot: plotForFloor(geo), h: geo.size.height }))))) return children;
    const fitted = children.map((child, i) => {
      const anchored = { ...panelAnchoring(child.def.type, data.panels[i]!.options), endKey: endsInKey(child.geo) };
      return { ...layoutPanel(data.panels[i]!, i, slots[i]!, undefined, anchored), anchored };
    });
    // A lower row can move an end value into a key row, which needs its height too. A key row stays, so this ends.
    return fitted.some(({ geo, anchored }) => !anchored.endKey && endsInKey(geo)) ? fitRows(fitted) : fitted;
  };
  // The heading and the category row of a column panel take the same room at every height, so one layout of a request
  // gives it. The next heights then draw each panel once, where fitRows and levelTops would seat it.
  const topMargin = (i: number) => (data.panels[i]!.options as { margin?: { top?: number } } | undefined)?.margin?.top ?? 0;
  const chromes = (options as { [PANEL_CHROMES]?: PanelChromes })[PANEL_CHROMES];
  const panelChrome = chromes && rowsOnOneScale && reusePanels && data.panels.every((panel) => panel.type === 'column')
    ? data.panels.map((panel, i) => {
      const { margin, ...rest } = (panel.options ?? {}) as { margin?: object };
      const key = `${i}:${slots[i]!.w}:${layoutStepKey()}:${optionKey({ ...rest, ...margin, top: 0 })}`;
      if (!chromes.has(key)) chromes.set(key, {});
      return chromes.get(key)!;
    }) : undefined;
  /** The plot of a column panel in a slot of this height, with `room` under its heading, as the column layout computes it. */
  const plotIn = (i: number, height: number, room = 0) => {
    const top = topMargin(i) + room;
    return { y: top + COLUMN_TOP_PAD, h: height - top - panelChrome![i]!.band! - COLUMN_TOP_PAD };
  };
  const drawSeated = (): GridChild[] | undefined => {
    if (!panelChrome || panelChrome.some(({ band }) => band === undefined)) return undefined;
    const even = slots.map((slot) => ({ ...slot }));
    const plots = even.map(({ h }, i) => plotIn(i, h));
    if (plots.some(({ h }) => h <= MIN_PLOT_H) || !seatRows(rowChromes(plots.map((plot, i) => ({ plot, h: even[i]!.h }))))) return undefined;
    const tops = plots.map((_, i) => maxOf(inRow(plots, Math.floor(i / columns)).map(({ y }) => y)));
    const rooms = plots.map(({ y }, i) => (tops[i]! - y > 0.01 ? tops[i]! - y : 0));
    const heights = rooms.map((room, i) => plotIn(i, slots[i]!.h, room).h);
    const seated = maxOf(heights) - minOf(heights) > 0.01 ? undefined : data.panels.map((panel, i) => {
      const anchored: PanelAnchoring = { ...panelAnchoring(panel.type, panel.options), endKey: false, ...(rooms[i]! > 0 ? { headRoom: rooms[i]! } : {}) };
      return { ...layoutPanel(panel, i, slots[i]!, undefined, anchored), anchored };
    });
    // A floor of whole px can round either way once its room is taken off.
    const wholeFloor = (floor: number) => Math.abs(floor - Math.round(floor)) < 1e-6;
    // The drawn plots confirm the room. Otherwise the panels are laid out step by step.
    if (!seated?.every(({ geo }, i) => plotForFloor(geo).y === plotIn(i, 0, rooms[i]!).y && plotForFloor(geo).h === heights[i]!
      && floorIsPlotFloor(geo) && geo.frame.plotMinHeight! - rooms[i]! >= panelChrome[i]!.floor! - 0.01
      && (rooms[i] === 0 || !wholeFloor(geo.frame.plotMinHeight! - rooms[i]!)))) {
      even.forEach((slot, i) => Object.assign(slots[i]!, slot));
      return undefined;
    }
    seated.forEach(({ geo }, i) => { if (rooms[i]! > 0) dropHeadRoomFloors(geo, rooms[i]!); });
    if (rooms.some((room) => room > 0)) {
      slotDemandHeight.add(frameResult.frame);
      lostPlot = Math.max(lostPlot, maxOf(plots.map((_, i) => plotIn(i, slots[i]!.h).h)) - minOf(heights));
    }
    return seated;
  };
  const drawChildren = (): GridChild[] => {
    if (share === 'category' && n > 1) {
      // Variance bars take the width of the columns drawn before them, so fitVarianceBars has nothing to draw again.
      const inPanelOrder = (draw: (p: GridPanel, i: number, anchored?: PanelAnchoring) => GridChild) => {
        let share: number | undefined;
        return data.panels.map((p, i) => {
          const { variant = 'absolute', bandFraction } = (p.options ?? {}) as { variant?: string; bandFraction?: number };
          const anchored = share !== undefined && p.type === 'variance' && variant === 'absolute' && bandFraction === undefined
            ? { ...panelAnchoring(p.type, p.options), columnShare: share } : undefined;
          const child = draw(p, i, anchored);
          if (p.type === 'column') share ??= expectedColumnShare(child.geo);
          return anchored && !child.anchored ? { ...child, anchored } : child;
        });
      };
      let pass1 = inPanelOrder((p, i, anchored) => layoutPanel(p, i, slots[i]!, baseMargins[i], anchored, 'check'));
      if (!uniformLineEndpointLegend && !keepEndNames && landsOnEndpointLegend(pass1)) {
        uniformLineEndpointLegend = true;
        pass1 = pass1.map((child, i) => reusePanels && child.def.type !== 'line'
          ? child : layoutPanel(data.panels[i]!, i, slots[i]!, baseMargins[i], undefined, child.sameGridKey ? child : undefined));
      }
      sharedX = maxOf(pass1.map((c) => c.geo.plot.x));
      const sharedR = minOf(pass1.map((c) => c.geo.plot.x + c.geo.plot.w));
      sharedW = sharedR - sharedX;
      const aligned = inPanelOrder((p, i, anchored) => {
        const c1 = pass1[i]!;
        // Pass-2 compensation must start from the margin the child ACTUALLY
        // applied, not the one we requested: charts that widen their margin for
        // label reserves (line's endpoint names, derived.rightInset) would
        // otherwise clamp our request and overshoot sharedR — misaligned tiers.
        const effRight =
          typeof (c1.geo.derived as { rightInset?: unknown }).rightInset === 'number'
            ? (c1.geo.derived as { rightInset: number }).rightInset
            : baseMargins[i]!.right;
        const effLeft =
          typeof (c1.geo.derived as { leftInset?: unknown }).leftInset === 'number'
            ? (c1.geo.derived as { leftInset: number }).leftInset
            : baseMargins[i]!.left;
        const left = effLeft + (sharedX! - c1.geo.plot.x);
        const right = effRight + (c1.geo.plot.x + c1.geo.plot.w - sharedR);
        if (reusePanels && left === baseMargins[i]!.left && right === baseMargins[i]!.right) return c1;
        return layoutPanel(p, i, slots[i]!, { left, right }, anchored);
      });
      const panels = alignedPanels(aligned);
      alignCategoryPanels(panels, theme);
      fitVarianceBars(panels);
      return alignSharedValues(aligned);
    }
    const seated = drawSeated();
    if (seated) {
      shareCategoryNames(alignedPanels(seated));
      return seated;
    }
    let children = data.panels.map((p, i) => layoutPanel(p, i, slots[i]!));
    panelChrome?.forEach((chrome, i) => {
      const { geo } = children[i]!;
      const block = geo.frame.plotRect;
      if (floorIsPlotFloor(geo) && block && block.y + block.h >= geo.size.height - 0.01) Object.assign(chrome, { band: columnNameBand.get(geo.plot), floor: geo.frame.plotMinHeight });
    });
    if (!uniformLineEndpointLegend && !keepEndNames && landsOnEndpointLegend(children)) {
      uniformLineEndpointLegend = true;
      children = children.map((child, i) => reusePanels && child.def.type !== 'line'
        ? child : layoutPanel(data.panels[i]!, i, slots[i]!));
    }
    const fitted = fitRows(children);
    // The height search draws plots squashed to their last pixels again at a taller canvas: nothing to align here.
    return panelChrome && (options as { [HEIGHT_PROBE]?: true })[HEIGHT_PROBE] && fitted.every(({ geo }) => plotForFloor(geo).h <= MIN_PLOT_H)
      ? fitted : alignSharedValues(fitted);
  };

  // The plot height the slots hold over the least one that gives every variance tier its share, read before packing.
  let tierSpare: number | undefined;
  // Set when packing leaves a tier squashed: each tier then takes its text rows from the column.
  let tierRows = false;
  const spareTiers = (height: number) => { tierSpare ??= height; };
  const balance = (children: GridChild[]): GridChild[] => {
    if (!varianceWeights) return children;
    const clamped = children.some(child => child.geo.plot.h <= 10);
    if (measure === defaultMeasurer && clamped
      && !data.panels.some(panel => (panel.options as { theme?: unknown } | undefined)?.theme)
      && data.panels.every((panel, i) => {
        const opts = resolveCanvasOptions((panel.options ?? {}) as { margin?: { top?: number; bottom?: number }; scaleGroup?: object; annotations?: unknown[] });
        return !opts.scaleGroup && !opts.annotations?.length && !panel.annotations?.length
          && (opts.margin?.top ?? 0) >= 0 && (opts.margin?.bottom ?? 0) >= 0
          && (panel.type === 'variance' ? varianceTierChromeFloor.has(children[i]!.geo.plot)
            : captionSizedPanelLayouts.has(children[i]!.def.layout));
      })) {
      // If the taller probe is clamped it already keeps the original group.
      // Otherwise each variance plot uses at least its value rows and bottom
      // margin. Even giving every other pixel to the plots can rule out 10 px.
      const available = slots.reduce((sum, slot, i) => sum + slot.h - (varianceTierChromeFloor.get(children[i]!.geo.plot) ?? 0), 0);
      const totalWeight = varianceWeights.reduce((sum, w) => sum + w, 0);
      const need = 10 * totalWeight / minOf(varianceWeights);
      if (available < (tierRows ? 10 * n : need) - 1e-6) {
        spareTiers(available - need);
        return children;
      }
    }
    if (measure !== defaultMeasurer || !clamped) {
      return balanceVarianceTierPlots(slots, children, varianceWeights, drawChildren, spareTiers, tierRows);
    }
    // Keep the clamped group so a failed taller probe restores its children and
    // shared plot range without re-laying out every panel.
    const saved = { slots: slots.map(slot => ({ ...slot })), children, sharedX, sharedW };
    return balanceVarianceTierPlots(slots, children, varianceWeights, () => {
      if (slots.every((s, i) => sameRect(s, saved.slots[i]!))) {
        sharedX = saved.sharedX;
        sharedW = saved.sharedW;
        return saved.children;
      }
      return drawChildren();
    }, spareTiers, tierRows);
  };

  const measureTierContents = (laidOut: GridChild[]) => {
    const childContent = laidOut.map((child) => occupiedBounds(child.geo, measure));
    const tierLabels = laidOut.map((child, index) => {
      if (!child.tierCaption && !child.tierDetail) return undefined;
      const font = { family: theme.type.family, ...theme.type.axis };
      const titleSize = child.tierCaption ? headingSize(child.tierCaption, font, child.geo.size.width) : undefined;
      const detailSize = child.tierDetail ? headingSize(child.tierDetail, font, child.geo.size.width) : undefined;
      const lineGap = titleSize && detailSize ? theme.space.labelPad : 0;
      const height = (titleSize?.height ?? 0) + lineGap + (detailSize?.height ?? 0);
      let y = childContent[index]!.y - theme.space.labelPad - height;
      const title = titleSize ? { x: 0, y, w: titleSize.width, h: titleSize.height } : undefined;
      y += (titleSize?.height ?? 0) + lineGap;
      const detail = detailSize ? { x: 0, y, w: detailSize.width, h: detailSize.height } : undefined;
      const occupied = createOccupiedIndex({ x: 0, y: 0, w: child.geo.size.width, h: child.geo.size.height });
      // Both seats for a heading have the same vertical span. Only claims within a label pad can block them.
      const pad = Math.max(0, theme.space.labelPad);
      const first = title ?? detail!;
      const last = detail ?? title!;
      const bottom = last.y + last.h + pad;
      for (const claim of child.geo.debug.occupied) {
        if (claim.rect.y >= bottom || claim.rect.y + claim.rect.h + pad <= first.y) continue;
        occupied.claim(claim.rect, claim.kind, claim.owner, claim.part);
      }
      const requests: LabelRequest[] = [];
      const candidates = (rect: Rect) => [
        { slot: 'tierLeft', rect, penalty: 0 },
        { slot: 'tierPlotLeft', rect: { ...rect, x: child.geo.plot.x }, penalty: 1 },
      ];
      for (const [id, text, size, rect, priority] of [
        ['tier:caption', child.tierCaption, titleSize, title, PRIORITY.total],
        ['tier:detail', child.tierDetail, detailSize, detail, PRIORITY.valueLine],
      ] as const) {
        if (text && size && rect) requests.push({ id, kind: 'axisTitle', typeRole: 'axis', owner: {}, text,
          lines: headings ? [...size.lines] : size.lines, ...(size.title ? { title: size.title } : {}), font, priority, candidates: candidates(rect) });
      }
      const solved = solveLabels(requests, occupied, {
        density: 'full',
        pins: {},
        measure,
        plot: child.geo.plot,
        canvas: { x: 0, y: 0, w: child.geo.size.width, h: child.geo.size.height },
        darkInk: theme.color.ink,
        lightInk: theme.color.inkInverse,
        labelPad: theme.space.labelPad,
      });
      for (const label of solved.placed) label.ink = { token: 'inkMuted' };
      return { font, solved };
    });
    // Tier furniture is solved against the child's full occupied index inside
    // a dedicated band. Including the chosen labels in packing keeps the token
    // gap exact between adjacent tier contents.
    const localContent = childContent.map((bounds, index) => {
      const tier = tierLabels[index];
      const placed = tier?.solved.placed.filter((label) => !label.hidden).map((label) => label.rect) ?? [];
      return placed.length > 0 ? boundsOf([bounds, ...placed]) : bounds;
    });
    return { tierLabels, localContent };
  };

  // Single-tier grids pack and fill exactly like compact multi-tier grids;
  // without this, bottom-anchored packing pools ALL slack between the
  // frame furniture and the panel's first ink. The solo panel's caption band
  // is painted by the caption mirror (charts/grid/layout.ts) INSIDE the
  // prepared margin.top at the STATIC slot top, so when the panel declares a
  // title/caption the pack area must keep that margin clear — content packs
  // below `area.y + margin.top`, never into the band.
  const packedTiers = share === 'category' && data.panels.every(panel => getChart(panel.type)?.sizing.fit !== 'content');
  const packReserve = soloPanelReserve(share, data.panels);

  const rowOf = (index: number) => share === 'category' ? n - 1 - bottomUpOrder.indexOf(index) : Math.floor(index / columns);
  const rowWeights = share === 'category' ? [...bottomUpOrder].reverse().map(index => tierWeights(data.panels)[index]!) : Array(rows).fill(1);
  const rowGaps = Array(rows - 1).fill(rowGap);
  try {
  let children = drawChildren();
  kpiValueSize = smallestKpiValueSize(children.map(child => child.geo));
  if (kpiValueSize !== undefined) children = drawChildren();
  const sizingChildren = () => children.map((child, i) => ({
    geometry: child.geo, row: rowOf(i), column: i % columns, rowSpan: 1, columnSpan: 1,
  }));
  const heights = gridRowHeights(area.h, sizingChildren(), rowWeights, rowGaps);
  if (heights) {
    let y = area.y;
    const starts = heights.map((height, row) => { const start = y; y += height + (rowGaps[row] ?? 0); return start; });
    slots.forEach((slot, index) => { slot.y = starts[rowOf(index)]!; slot.h = heights[rowOf(index)]!; });
    children = drawChildren();
  }
  children = balance(children);
  let tierContents = measureTierContents(children);
  let effectiveTierGap = theme.space.tierGap;
  // Heading air (theme.space.tierHeadingGap): a tier with a heading stands at least twice as far from the
  // tier above it as the heading stands from its own panel, so the heading reads with the panel below it.
  // The heading sits labelPad over its panel's first box, and a legend row centres its text up to one more
  // labelPad lower. The air is the first room a short canvas takes back: a fixed height without room for it
  // keeps the plain tier gap.
  const headingAir = Math.max(0, (theme.space.tierHeadingGap ?? theme.space.tierGap + 3 * theme.space.labelPad) - theme.space.tierGap);
  const topTier = bottomUpOrder[bottomUpOrder.length - 1];
  const headed = (i: number) => packedTiers && i !== topTier && Boolean(children[i]!.tierCaption || children[i]!.tierDetail);
  const headedCount = () => data.panels.filter((_, i) => headed(i)).length;
  const airTotal = () => headingAir * headedCount();
  let tierAir = headingAir;
  const gapAbove = (i: number) => effectiveTierGap + (headed(i) ? tierAir : 0);
  /** The gaps absorb a deficit (a negative slack): the heading air first, then the plain gaps down to their floor. */
  const absorb = (slack: number) => {
    const deficit = Math.max(0, -slack);
    const air = airTotal();
    tierAir = air > 0 && deficit <= air ? headingAir - deficit / headedCount() : 0;
    effectiveTierGap = theme.space.tierGap - (n > 1 ? Math.max(0, deficit - air) / (n - 1) : 0);
  };
  const requirements = () => gridSizing(size, area, sizingChildren(),
    packedTiers ? [...bottomUpOrder].reverse().map(index => children[index]!.geo.sizing!.minHeight) : rowWeights,
    Array(columns).fill(1), rowGaps, Array(columns - 1).fill(gap), true);
  const hiddenLabels = () => children.map((child, i) => [...child.geo.labels, ...tierContents.tierLabels[i]?.solved.placed ?? []]
    .flatMap((label) => label.hidden ? [`${i}/${label.id}`] : []));
  // Over a stacked column the segment values set the height (withTierPlot).
  const plainTiers = varianceWeights !== undefined && data.panels.every((panel) => (panel.options as { variant?: unknown } | undefined)?.variant !== 'stacked');
  /** A variance tier on its plot floor hides its name or a value. */
  const tierSquashed = () => plainTiers && hiddenLabels().some((hidden, i) =>
    hidden.length > 0 && children[i]!.def.type === 'variance' && children[i]!.geo.plot.h <= TIER_PLOT_FLOOR);
  let tierRepaired = false;
  let plainFits = () => true;
  const packTiers = (repair: boolean) => {
    const weights = tierWeights(data.panels);
    const wSum = weights.reduce((sum, weight) => sum + weight, 0);
    const gapFloor = Math.min(4, theme.space.tierGap);
    const gapCapacity = (theme.space.tierGap - gapFloor) * (n - 1);
    const contentTotal = () => tierContents.localContent.reduce((sum, bounds) => sum + bounds.h, 0);
    const tierMinimums = () => children.map((child) => child.geo.sizing?.minHeight ?? 0);
    const settle = (heights: number[]) => {
      slots.forEach((slot, index) => { slots[index] = { ...slot, h: heights[index]! }; });
      let y = area.y + area.h;
      for (const i of bottomUpOrder) { y -= slots[i]!.h; slots[i] = { ...slots[i]!, y }; y -= theme.space.tierGap; }
      children = balance(drawChildren());
      tierContents = measureTierContents(children);
    };
    // A panel that the weights give less than its own minimum draws a flat strip, although the
    // canvas holds every minimum. Each panel takes its minimum, the rest follows the weights.
    const minimums = tierMinimums();
    const usable = area.h - theme.space.tierGap * (n - 1);
    if (repair && !varianceWeights && slots.some((slot, i) => slot.h + 0.5 < minimums[i]! && children[i]!.geo.plot.h < (children[i]!.geo.frame.plotMinHeight ?? 0)) && minimums.reduce((a, b) => a + b, 0) <= usable) {
      tierRepaired = true;
      settle(heightsHoldingMinimums(usable, weights, minimums));
    }
    // Content that needs more than the canvas gives (a tier at its plot floor keeps its frame) takes
    // the height from the panels that still have plot to give, down to their minimums.
    const squeeze = (deficit: number): boolean => {
      const give = children.map((child, i) => child.geo.plot.h > TIER_PLOT_FLOOR ? weights[i]! : 0);
      const giveSum = give.reduce((a, b) => a + b, 0);
      if (giveSum === 0) return false;
      const before = { slots: slots.map((slot) => ({ ...slot })), children, tierContents, total: contentTotal(), sharedX, sharedW };
      tierRepaired = true;
      const floors = tierMinimums();
      settle(slots.map((slot, i) => Math.max(Math.min(slot.h, floors[i]!), slot.h - deficit * give[i]! / giveSum)));
      if (contentTotal() < before.total - 0.5) return true;
      before.slots.forEach((slot, i) => { slots[i] = slot; });
      ({ children, tierContents, sharedX, sharedW } = before);
      return false;
    };
    const slackNow = () => area.h - packReserve - theme.space.tierGap * (n - 1) - airTotal() - contentTotal();
    plainFits = () => slackNow() >= -gapCapacity - airTotal() - 1;
    for (let pass = 0; pass < TIER_SLACK_PASSES; pass++) {
      const slack = slackNow();
      if (slack < 0 && slack >= -gapCapacity - airTotal()) {
        absorb(slack);
        break;
      }
      if (slack < -gapCapacity - airTotal()) {
        if (!repair || !squeeze(-slack - gapCapacity - airTotal())) {
          tierAir = 0;
          break;
        }
        continue;
      }
      if (slack <= theme.space.tierGap) break;
      const previousSlots = slots.map((slot) => ({ ...slot }));
      const previousChildren = children;
      const previousTierContents = tierContents;
      const previousSharedX = sharedX;
      const previousSharedW = sharedW;
      const growth = Math.max(slack, wSum * theme.space.tierGap);
      let accepted = false;
      for (let backoff = 0; backoff < TIER_SLACK_BACKOFFS; backoff++) {
        previousSlots.forEach((slot, index) => {
          slots[index] = { ...slot };
        });
        const fraction = 2 ** -backoff;
        for (let i = 0; i < n; i++) {
          slots[i] = { ...slots[i]!, h: slots[i]!.h + (growth * fraction * weights[i]!) / wSum };
        }
        children = balance(drawChildren());
        tierContents = measureTierContents(children);
        const remaining =
          area.h -
          packReserve -
          theme.space.tierGap * (n - 1) -
          airTotal() -
          tierContents.localContent.reduce((sum, bounds) => sum + bounds.h, 0);
        // Growth never takes the heading air: a taller plot is not worth a heading that loses its panel.
        if (remaining >= -gapCapacity) {
          absorb(remaining);
          accepted = true;
          break;
        }
      }
      if (!accepted) {
        previousSlots.forEach((slot, index) => {
          slots[index] = slot;
        });
        children = previousChildren;
        tierContents = previousTierContents;
        sharedX = previousSharedX;
        sharedW = previousSharedW;
        break;
      }
    }
    if (repair && slackNow() < -gapCapacity - airTotal() - 1) {
      warnings.push({ code: 'grid-panel-too-short', severity: 'warn',
        message: `the tiers need ${Math.ceil(-slackNow() - gapCapacity - airTotal())} px more height than the canvas gives, so the top tier runs into the frame above it`,
        suggest: 'increase the grid height' });
    }
  };
  // A short probe already needs a larger canvas. Packing slack there cannot
  // make it renderable and can repeatedly cross label-wrapping thresholds.
  if (packedTiers && requirements().minHeight <= size.height) {
    const state = () => ({ slots: slots.map((slot) => ({ ...slot })), children, tierContents, sharedX, sharedW, gap: effectiveTierGap, air: tierAir, warnings: warnings.slice() });
    const restore = (saved: ReturnType<typeof state>) => {
      saved.slots.forEach((slot, i) => { slots[i] = slot; });
      ({ children, tierContents, sharedX, sharedW } = saved);
      effectiveTierGap = saved.gap;
      tierAir = saved.air;
      warnings.length = 0;
      warnings.push(...saved.warnings);
    };
    const start = state();
    tierRepaired = false;
    packTiers(true);
    if (tierRepaired) {
      // A repair gives way when it raises a panel's minimum above the canvas, or when the plain
      // packing fits the canvas and keeps more values: it exists for tiers that do not fit.
      const repaired = state();
      const raised = requirements().minHeight > size.height;
      const droppedValues = () => children.reduce((sum, child) => sum + child.geo.warnings.filter((warning) => DROPPED_VALUE_WARNINGS.has(warning.code)).length, 0);
      const repairedDrops = droppedValues();
      restore(start);
      packTiers(false);
      const fits = plainFits();
      if (!raised && !(fits && droppedValues() < repairedDrops)) restore(repaired);
    }
    if (tierSquashed()) {
      const squashed = state();
      const hidden = hiddenLabels().flat();
      restore(start);
      tierRows = true;
      children = balance(children);
      tierContents = measureTierContents(children);
      packTiers(true);
      const left = hiddenLabels().flat();
      if (left.length === hidden.length || left.some((id) => !hidden.includes(id))) restore(squashed);
    }
  } else tierAir = 0;
  const required = requirements();
  // The heading air is asked for, not required: an open height makes room for it, a short canvas does without.
  let natural = Math.max(required.naturalHeight + Math.ceil(lostPlot * rows), required.minHeight + airTotal());
  // Where packing leaves a tier squashed, an open height grows until every tier takes its share, and the grown canvas
  // names that height too. A canvas under the natural height is measured there first.
  const tiersFit = Math.ceil(size.height - (tierSpare ?? Infinity) - 1e-6);
  if (plainTiers && tiersFit > natural) {
    slotDemandHeight.add(frameResult.frame);
    if (size.height === tiersFit || size.height >= natural && tierSquashed()) natural = tiersFit;
    // At that height the column can miss the last text row that a value needs. Then the canvas grows by that row too.
    const column = children.findIndex((child) => child.def.type === 'column');
    const { geo: drawn, recordOptions, anchored } = children[column]!;
    const rowPx = measure('0', { family: theme.type.family, ...theme.type.label }).height;
    const grown = tiersFit + Math.ceil(rowPx * varianceWeights!.reduce((sum, value) => sum + value, 0) / varianceWeights![column]!);
    const hides = (geo: Geometry) => geo.labels.filter((label) => label.kind === 'point' && label.hidden).length;
    const hidesAt = (change: number) => hides(layoutPanel(data.panels[column]!, column, { ...slots[column]!, h: slots[column]!.h + change },
      (recordOptions as { margin?: { left?: number; right?: number; bottom?: number } }).margin, anchored).geo);
    if (size.height === tiersFit ? hides(drawn) > 0 && hidesAt(rowPx) < hides(drawn) : size.height === grown && hidesAt(-rowPx) > hides(drawn)) natural = grown;
  }
  const sizing = natural === required.naturalHeight ? required : { ...required, naturalHeight: natural };
  const { tierLabels, localContent } = tierContents;
  const panelY = slots.map((slot) => slot.y);
  if (packedTiers) {
    let cursor = area.y + area.h;
    for (const i of bottomUpOrder) {
      const bounds = localContent[i]!;
      panelY[i] = cursor - (bounds.y + bounds.h);
      cursor = bounds.y + panelY[i]! - gapAbove(i);
    }
  }

  // ---- compose ----
  const scene: SceneNode[] = [...frameResult.nodes];
  const labels: PlacedLabel[] = [];
  const axes: AxisGeometry[] = [];
  const annotations: Geometry['annotations'] = [];
  const occupiedAll = occupied.snapshot().slice();
  const decisions: Geometry['debug']['decisions'] = [];
  const marks: GridMarks = { panels: [] };

  children.forEach((child, i) => {
    const panel = data.panels[i]!;
    const slot = slots[i]!;
    const prefix = `${panel.id}/`;
    const dx = slot.x;
    const dy = panelY[i]!;
    const geo = child.geo;

    const warningOffset = appendPanel({ scene, labels, axes, annotations, occupied: occupiedAll, decisions, warnings }, panel, geo, dx, dy);
    const tier = tierLabels[i];
    let titleNodeId: string | undefined;
    let captionNodeId: string | undefined;
    for (const label of tier?.solved.placed ?? []) {
      const moved = {
        ...label,
        id: prefix + label.id,
        ...(label.claimIds ? { claimIds: label.claimIds.map((id) => prefix + id) } : {}),
        rect: { ...label.rect, x: label.rect.x + dx, y: label.rect.y + dy },
      };
      if (label.hidden) {
        labels.push(moved);
        continue;
      }
      const part = label.id === 'tier:caption' ? 'tierCaption' : 'panelCaption';
      const nodeId = `${prefix}${label.id}`;
      moved.nodeId = nodeId;
      labels.push(moved);
      scene.push({
        t: 'text', typeRole: 'axis',
        id: nodeId,
        x: moved.rect.x,
        y: moved.rect.y,
        lines: moved.lines,
        ...(moved.title ? { title: moved.title } : {}),
        align: 'start',
        font: tier!.font,
        ink: moved.ink,
        owner: moved.owner,
        part,
        origin: { owner: moved.owner, panels: [panel.id] },
      });
      occupiedAll.push({ rect: moved.rect, kind: 'label', owner: moved.owner, part });
      if (label.id === 'tier:caption') titleNodeId = nodeId;
      else captionNodeId = nodeId;
    }
    for (const decision of tier?.solved.decisions ?? []) {
      decisions.push({ ...decision, labelId: prefix + decision.labelId });
    }
    for (const warning of tier?.solved.warnings ?? []) {
      warnings.push({ ...warning, message: `[${panel.id}] ${warning.message}` });
    }
    const content = localContent[i]!;
    marks.panels.push({
      id: panel.id,
      type: panel.type,
      chart: { options: child.recordOptions, geometry: geo, offset: { x: dx, y: dy }, warningOffset, ...((panel.options as { theme?: ThemeRef } | undefined)?.theme ? { theme: (panel.options as { theme?: ThemeRef }).theme } : {}) },
      plot: { x: geo.plot.x + dx, y: geo.plot.y + dy, w: geo.plot.w, h: geo.plot.h },
      content: { x: content.x + dx, y: content.y + dy, w: content.w, h: content.h },
      title: child.tierCaption ?? (geo.a11y.title || child.def.title || panel.id),
      ...(titleNodeId ? { titleNodeId } : {}),
      ...(captionNodeId ? { captionNodeId } : {}),
    });
  });

  const compactNotes = children.flatMap((child) => child.geo.a11y.compactNotes ?? []);
  return {
    type: 'grid',
    size,
    sizing,
    plot: area,
    scene,
    labels,
    axes,
    annotations,
    frame: frameResult.frame,
    legend: frameResult.legend,
    marks,
    derived: {
      sharedPlotX: sharedX,
      sharedPlotW: sharedW,
      ...(compactTiers ? { tierGap: effectiveTierGap } : {}),
    },
    a11y: a11yDescription(options, chartString(options, share === 'category' && n > 1 ? 'alignedExhibit' : 'chartGrid'), [structureCount('panels', n, undefined, options)], {
      counts: children.flatMap((child, i) =>
        [...(child.geo.a11y.counts ?? []), ...(child.geo.a11y.titleCounts ?? [])]
          .filter(count => marks.panels[i]!.title.includes(count.text))),
      ...(compactNotes.length > 0 ? { compactNotes } : {}),
    }),
    warnings,
    debug: { occupied: occupiedAll, decisions },
  };
  } catch (error) {
    if (!(error instanceof GridChildRefusal)) throw error;
    const index = data.panels.findIndex(panel => panel.id === error.panelId);
    return error.result(size, gridSizing(size, area, [{ geometry: error.child,
      row: rowOf(index), column: index % columns, rowSpan: 1, columnSpan: 1,
    }], rowWeights, Array(columns).fill(1), rowGaps, Array(columns - 1).fill(gap), true), index);
  }

}

type PlacedLabelCoordinateField = {
  [K in keyof PlacedLabel]-?: NonNullable<PlacedLabel[K]> extends
    | Rect
    | NonNullable<PlacedLabel['leader']>
    ? K
    : never;
}[keyof PlacedLabel];

/** Fails to compile when a label gets a coordinate that appendPanel does not move. */
const PLACED_LABEL_TRANSLATION_IS_EXHAUSTIVE:
  Exclude<PlacedLabelCoordinateField, 'rect' | 'backing' | 'leader'> extends never ? true : never = true;

/**
 * Move a laid out panel to its place in the grid; every id takes the panel's prefix. `localOwner` gives it to the
 * ids an owner holds too, and moves the leader paths. Returns the index of the panel's first warning.
 */
export function appendPanel(
  into: Pick<Geometry, 'scene' | 'labels' | 'axes' | 'annotations' | 'warnings'> & Geometry['debug'],
  panel: { id: string; type: string; data?: unknown; options?: object; annotations?: unknown },
  geometry: Geometry, dx: number, dy: number, localOwner?: (owner: OwnerRef, prefix: string) => OwnerRef,
): number {
  void PLACED_LABEL_TRANSLATION_IS_EXHAUSTIVE;
  const prefix = `${panel.id}/`;
  const prefixed = (id: string | undefined) => id ? prefix + id : undefined;
  const moved = (rect: Rect): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
  const owned = <T extends { owner?: OwnerRef }>(part: T): T => localOwner && part.owner ? { ...part, owner: localOwner(part.owner, prefix) } : part;
  const legendItems = new Map((geometry.legend?.items ?? []).flatMap(item => [
    [item.swatchNodeId, item.id] as const,
    [item.labelId, item.id] as const,
  ]));
  for (const node of geometry.scene) {
    const legendItem = node.origin?.legendItem ?? legendItems.get(node.id);
    into.scene.push({
      ...owned(node),
      id: prefix + node.id,
      tx: (node.tx ?? 0) + dx,
      ty: (node.ty ?? 0) + dy,
      origin: {
        owner: node.origin?.owner ?? node.owner,
        panels: [panel.id, ...(node.origin?.panels ?? [])],
        ...(legendItem === undefined ? {} : { legendItem }),
      },
    } as SceneNode);
  }
  const noteData = panelNoteData(panel.type, panel.data, (panel.options as { locale?: { language?: string } } | undefined)?.locale?.language);
  const noteTexts = panelNoteTexts(geometry, noteData, panel.options as Record<string, unknown> | undefined, panel.annotations);
  for (const label of geometry.labels) {
    const noteText = noteTexts.texts.get(label.id);
    into.labels.push({
      ...owned(label),
      ...(noteText === undefined ? {} : { noteText }),
      ...(noteTexts.leftOut.has(label.id) ? { [LEFT_OUT_OF_NOTE]: true as const } : {}),
      id: prefix + label.id,
      ...(label.claimIds ? { claimIds: label.claimIds.map((id) => prefix + id) } : {}),
      nodeId: prefixed(label.nodeId),
      rect: moved(label.rect),
      backing: label.backing && moved(label.backing),
      ...(localOwner && label.leader ? { leader: { ...label.leader, d: translateLeaderPath(label.leader.d, dx, dy) } } : {}),
    });
  }
  for (const axis of geometry.axes) {
    into.axes.push({
      ...axis,
      baselineNodeId: prefixed(axis.baselineNodeId),
      ticks: axis.ticks.map((tick) => ({
        ...tick,
        pos: tick.pos + (axis.axis === 'x' ? dx : dy),
        labelId: prefixed(tick.labelId),
        gridNodeId: prefixed(tick.gridNodeId),
      })),
      scenarioBands: axis.scenarioBands?.map((band) => ({ ...band, rect: moved(band.rect) })),
    });
  }
  for (const annotation of geometry.annotations) {
    into.annotations.push({
      ...annotation,
      id: prefix + annotation.id,
      // The event anchor is a child-scene rect: move it with the panel.
      ...(annotation.event?.anchor ? { event: { ...annotation.event, anchor: moved(annotation.event.anchor) } } : {}),
      nodeIds: annotation.nodeIds.map((id) => prefix + id),
      labelId: prefixed(annotation.labelId),
      // The label NODE is prefixed as a node (`<panel>/label:<id>`), not as a
      // labelId — see PlacedAnnotation.labelNodeId. Concatenating `label:`
      // onto the prefixed labelId names a node that does not exist.
      labelNodeId: annotation.labelId && prefix + (annotation.labelNodeId ?? `label:${annotation.labelId}`),
    });
  }
  for (const claim of geometry.debug.occupied) into.occupied.push({ ...owned(claim), rect: moved(claim.rect) });
  for (const decision of geometry.debug.decisions) into.decisions.push({ ...decision, labelId: prefix + decision.labelId });
  const warningOffset = into.warnings.length;
  // A child's field and fix are relative to the panel: `authoredPanelWarnings` moves them into the authored panel.
  for (const warning of geometry.warnings) {
    into.warnings.push({ ...owned(warning), message: `[${panel.id}] ${warning.message}`, detail: { ...warning.detail, panelId: panel.id } });
  }
  return warningOffset;
}

export function withoutCategoryLabels(labels: unknown): unknown {
  if (labels === false) return false;
  return { ...(isRecord(labels) ? labels : {}), category: false };
}

/** Slot heights that hold every panel's minimum: a panel under its share keeps the minimum, the others split the rest by weight. */
export function heightsHoldingMinimums(usable: number, weights: readonly number[], minimums: readonly number[]): number[] {
  const held = new Set<number>();
  for (;;) {
    const free = usable - [...held].reduce((sum, i) => sum + minimums[i]!, 0);
    const open = weights.reduce((sum, weight, i) => sum + (held.has(i) ? 0 : weight), 0);
    const heights = weights.map((weight, i) => held.has(i) ? minimums[i]! : free * weight / open);
    const under = heights.flatMap((height, i) => !held.has(i) && height < minimums[i]! ? [i] : []);
    if (under.length === 0) return heights;
    under.forEach((i) => held.add(i));
  }
}

/**
 * What a panel covers when the grid packs it. A rotated name claims only a small square at its
 * anchor (the panel reserves the band itself), so the box of each rotated text is added: a panel
 * moved by its claims alone would draw its names past the canvas.
 */
export function occupiedBounds(geometry: Geometry, measure: TextMeasurer): Rect {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  let hasBounds = false;
  const include = (x: number, y: number, w: number, h: number) => {
    hasBounds = true;
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x + w);
    y2 = Math.max(y2, y + h);
  };
  for (const item of geometry.debug.occupied) {
    if (item.kind !== 'reserved') include(item.rect.x, item.rect.y, item.rect.w, item.rect.h);
  }
  for (const node of geometry.scene) {
    if (node.t !== 'text' || !node.rotate || node.opacity === 0) continue;
    for (const box of lineBoxes(node, measure)) include(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
  }
  if (!hasBounds) return geometry.plot;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
