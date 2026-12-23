import type { AnchorResolution } from '../../annotate';
import { runAnnotatePass } from '../../annotatePass';
import { pushAll } from '../../arrays';
import { warnReferenceIgnored } from '../../dataGaps';
import { formatAutomaticPercent, smallRateDecimals } from '../../format';
import { authoredNotes, frameTextOptions, normalizeLegendOption, solveFrame } from '../../frame';
import type { Margin, Rect } from '../../geometry';
import { createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import type { SolveCtx } from '../../label/solver';
import { normalizeCategory, resolveHighlight, resolveSize } from '../../normalize/shared';
import { sideKeyOff } from '../../sizing';
import { defaultMeasurer } from '../../text';
import { colorRolePaints, mixedPaint, seriesPaint } from '../../theme';
import type { AnchorRef } from '../../types/annotations';
import { cellMeta } from '../../types/cell';
import type { ChartData, Series } from '../../types/data';
import type { FunnelOptions, LabelKind } from '../../types/options';
import type { LintWarning, OccupiedRect, Paint, PlacedLabel } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { chartPalette, chartTheme } from '../chartEnv';
import { labelOn } from '../labelOn';
import { refuseData } from '../refuseData';
import { clampedNote, deriveFunnel, funnelValueFormats, missingGlyph } from './derive';
import { STAGE_SHADE_MAX } from '../../paints/funnel';

/** What both layouts read: the options resolved, the data checked, its numbers and their texts. */
export function funnelInput(data: ChartData, options: FunnelOptions, warnings: LintWarning[]) {
  const theme = chartTheme(options);
  const ramp = chartPalette(theme, options.palette, warnings);
  const size = resolveSize(options.size);
  const highlights = new Set(resolveHighlight(options.highlight));
  if (!data || !Array.isArray(data.categories) || data.categories.length === 0) {
    refuseData('empty-data', ['categories'], 'funnel requires at least one stage');
  }
  if (!Array.isArray(data.series) || data.series.length === 0) {
    refuseData('empty-data', ['series'], 'funnel requires at least one series');
  }
  const stages = data.categories.map((category, index) => normalizeCategory(category as never, index));
  const plotted = data.series.filter((series) => series.role !== 'reference');
  warnReferenceIgnored(warnings, 'funnel', data.series);
  if (plotted.length === 0) refuseData('empty-data', ['series'], 'funnel requires at least one data-role series');
  const numbers = deriveFunnel(plotted, stages, options, warnings, data.series);
  const { cells, shownTotals } = numbers;
  const { valueText, totalFmt } = funnelValueFormats(plotted, cells, numbers.raster);
  /** The text a cell's label prints; `text` is the cell's value text when the caller already made it. */
  const cellText = (si: number, ci: number, value: number, text: string = valueText(si, ci, value)): string | null => {
    const label = cellMeta(cells[si]![ci]!)?.label;
    return label === false ? null : typeof label === 'string' ? label.replace(/\$\{value\}/g, text) : text;
  };
  // Series that share a colour role take distinct steps of it.
  const rolePaints = colorRolePaints(plotted);
  const palette = ramp ? options.palette : undefined;
  const paintOf = (series: Series, si: number, ci = 0): Paint => rampFunnelPaint(theme, plotted, series, ci, palette, stages.length)
    ?? (series.fill ? { css: series.fill } : series.colorRole ? rolePaints.get(series.id)! : seriesPaint(si, palette));
  return {
    ...numbers, theme, size, highlights, stages, plotted, valueText, cellText, paintOf,
    paletteRamp: Boolean(ramp),
    measure: options.measure ?? defaultMeasurer,
    labelOn: (kind: LabelKind): boolean => labelOn(options, kind),
    fmtPct: (rate: number): string => formatAutomaticPercent(rate * 100, smallRateDecimals(rate * 100), false, options.locale?.language),
    totalTexts: stages.map((stage, ci) => {
      const total = shownTotals[stage.id] ?? null;
      return total === null ? missingGlyph(theme) : plotted.length === 1 ? cellText(0, ci, total) ?? '' : totalFmt(total);
    }),
    /** A stage's paint where one series shades its paint by stage, so no two stages share a fill. */
    shadedPaint: (series: Series, si: number, ci: number, direction?: FunnelOptions['stageShade']): Paint => {
      const paint = paintOf(series, si, ci);
      return plotted.length > 1 || stages.length === 1 || series.fill || series.colorRole || rampFunnelPaint(theme, plotted, series, ci, palette, stages.length)
        ? paint : shadeStage(paint, ci, stages.length, direction);
    },
  };
}

/** The frame with the key of a stage split into several series, drawn above the plot unless the author turned it off. */
export function funnelFrame(input: ReturnType<typeof funnelInput>, options: FunnelOptions, margin: Margin, patternOf: (series: Series) => 'hatch45' | 'outline' | undefined, occupied: OccupiedIndex) {
  const { plotted, paintOf, size, theme, measure, clamped } = input;
  const legend = normalizeLegendOption(options.legend, plotted.length > 1 ? { position: 'top' } : undefined);
  const items = plotted.map((series, si) => ({ id: series.id, label: series.label ?? series.id, paint: paintOf(series, si), pattern: patternOf(series) }));
  if (legend?.order) {
    const rank = new Map(legend.order.map((id, index) => [id, index]));
    items.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  }
  return solveFrame({
    size,
    margin,
    ...frameTextOptions(options),
    footnotes: [...authoredNotes(options), ...clampedNote(clamped, options)],
    legend: legend ? { options: legend, items } : undefined,
    ...(sideKeyOff(options) ? { sideKeyGivesWay: true } : {}),
    theme,
    measure,
  }, occupied);
}

export function warnHiddenLabels(warnings: LintWarning[], placed: readonly PlacedLabel[], place: 'row' | 'stage'): void {
  for (const label of placed) {
    if (label.hidden !== 'collision' || label.owner.categoryId === undefined) continue;
    warnings.push({
      code: 'funnel-label-hidden',
      severity: 'warn',
      message: `label '${label.id}' could not stay in ${place} '${label.owner.categoryId}' without a collision — hidden`,
      owner: label.owner,
    });
  }
}

/**
 * The authored annotations keep their generic annotation ownership: their pass reads the solved
 * funnel, but not the synthetic row lanes, which mean something to row-owned labels only.
 * `keep` leaves out more claims, `claimMore` adds some for this pass alone.
 */
export function annotateFunnel(
  input: ReturnType<typeof funnelInput>, options: FunnelOptions, occupied: OccupiedIndex, warnings: LintWarning[],
  pass: { plot: Rect; solveCtx: SolveCtx; resolve: (ref: AnchorRef) => AnchorResolution | null } & Partial<Parameters<typeof runAnnotatePass>[0]>,
  keep: (claim: OccupiedRect) => boolean = () => true, claimMore?: (index: OccupiedIndex) => void,
) {
  const { size, stages, theme, measure, raster } = input;
  const index = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  for (const claim of occupied.snapshot()) {
    if (claim.part !== 'funnel-row-lane' && keep(claim)) index.claim(claim.rect, claim.kind, claim.owner, claim.part);
  }
  claimMore?.(index);
  const seeded = index.snapshot().length;
  const result = runAnnotatePass({
    annotations: options.annotations ?? [],
    valueAxis: 'horizontal',
    defaultSpan: stages.length > 1 ? { from: stages[0]!.id, to: stages.at(-1)!.id } : undefined,
    occupied: index,
    theme,
    measure,
    format: options.format,
    locale: options.locale?.language,
    levelSpec: raster.spec,
    strings: options.strings,
    ...pass,
  });
  pushAll(warnings, result.warnings);
  for (const claim of index.snapshot().slice(seeded)) occupied.claim(claim.rect, claim.kind, claim.owner, claim.part);
  return result;
}

/**
 * A funnel fill under `marks.funnelFill: 'ramp'`, both layouts:
 * a single series takes the series ramp by stage, an outcome split takes it
 * by series, and the lost share (colorRole 'status-lost' or 'bad') is the
 * bad fill at 45 %. The status colours never reach the bars, so a theme
 * whose status map borrows a text colour cannot fill a stage with it.
 * Undefined keeps the layout's own paint: the theme keeps 'status', or the
 * series authors a fill.
 */
function rampFunnelPaint(
  theme: Theme, plotted: readonly Series[], series: Series, stageIndex: number, palette: string | undefined, stageCount: number,
): Paint | undefined {
  if (theme.marks?.funnelFill !== 'ramp' || series.fill) return undefined;
  // A single series takes the ramp by stage only while every stage has a step
  // of its own: past the ramp's end the last two stages would share a fill,
  // so the layout's own paint takes over.
  const ramp = theme.color.palettes?.[palette ?? ''] ?? theme.color.series;
  if (plotted.length === 1 && stageCount > ramp.length) return undefined;
  const lost = (candidate: Series) => candidate.colorRole === 'status-lost' || candidate.colorRole === 'bad';
  if (lost(series)) return { token: 'badFill', tint: 0.55 };
  const rank = plotted.length === 1 ? stageIndex : plotted.filter((candidate) => !lost(candidate)).indexOf(series);
  return seriesPaint(Math.max(0, rank), palette);
}

function shadeStage(paint: Paint, index: number, count: number, direction: FunnelOptions['stageShade']): Paint {
  const progress = index / (count - 1);
  const amount = STAGE_SHADE_MAX * (direction === 'lighten' ? progress : 1 - progress);
  if (amount <= 0) return paint;
  return mixedPaint(paint, { token: 'background', theme: { kind: 'brighter-pole' } }, 1 - amount, 'token' in paint ? paint.token : 'series-1');
}
