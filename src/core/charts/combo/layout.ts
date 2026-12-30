import { a11yDescription } from '../../a11yDescription';
import { hasLabelPosition, refuseLabelPosition } from '../band/labelPosition';
import { copyFrame } from '../../footer';
import { hasCompleteTextWidths } from '../../fontMetrics/injected';
import { sk, stackParts } from '../band/stacks';
import { chartString } from '../../strings/combo';
import { withSegmentSeams } from '../../markVisibility';
import { withLocaleStrings } from '../../strings';
import { emphasisWeight, keepsRightMargin, labelEdgeAir, secondaryFont, strokeToken } from '../../theme';
import { structureCount } from '../../structureCounts';
/**
 * Combo chart (registry type 'combo') — column + line/area over
 * one ChartData; `Series.kind` does the switching ('column' default). All
 * column-kind series stack into ONE group per category (column chart's
 * stacking approach); line/area series draw over them, lines on top.
 *
 * A line or area series with `axis: 'secondary'` draws on a second scale
 * and warns 'dual-axis'. The scales share gridline rows by default.
 *
 * `options.secondaryAxis.ruler` is the other right-hand axis: a RELABELLING of
 * the primary domain as a share of a declared total. It creates no second
 * scale, so it never carries 'dual-axis'; it pins the primary domain to the
 * total so the top tick row is exactly 100%, and it reserves and claims the
 * right gutter through the same emit as the secondary axis.
 *
 * `layoutCombo` runs five phases, each a function from typed structs
 * to one new struct:
 *   1. domain and scales: `resolveComboDomain` (domain.ts), then
 *      `solveComboFrame` and `comboPlotArea` (plot.ts);
 *   2. mark geometry: `layoutComboMarks` (marks.ts);
 *   3. label planning: `planComboLabels` (labels.ts), then `solveLabels`;
 *   4. annotations: `runAnnotatePass`;
 *   5. geometry assembly: `assembleComboGeometry`.
 * No phase writes to the run's OccupiedIndex. The frame and the marks claim
 * into fresh indexes of their own, which this function commits in claim
 * order. Label planning then reads the committed index through a read-only
 * `OccupiedView` (the grand-total rhythm and the end-label pairing), and
 * only the solver and the annotation pass write to it.
 */

import { nextStaircase, runStaircase, seatStaircase, STAIRCASE, STAIRCASE_MAX_PAD } from '../../label/staircase';
import { partialIds } from '../../partialPeriod';
import { NO_STACK_MEAN, noTotal } from '../../stackAdds';
import { emitForecastDividers, placeForecastHeaders } from '../line/forecast';
import { haloOverRules, raiseOverRules } from '../band/labels';
import type { AnnotatePassResult } from '../../annotate';
import { BAND_PAD, HEAD_ROOM, keepsLabels, LEG_ROOM, lostBracketRoom, TOLERANCE_NEED, VALUE_LINE_RESERVE, withBracketRoom } from '../../annotateParts';
import { emptyAnnotatePass, emitEventLane, percentLevels, runAnnotatePass, settleEventLane, bracketsOverColumns, hiddenValueLineReserve, spliceAnnotationNodes } from '../../annotatePass';
import { categoryTargetFields } from '../../annotateFields';
import { rectSeriesAdjacentWarnings } from '../../adjacentSeries';
import { boxGap, rectsOverlap, type Rect } from '../../geometry';
import { labelsToNodes } from '../../label/emit';
import { commitClaims, createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import { leadShiftedTotals } from '../band/crowdedRow';
import { layoutSeats, losesLabel } from '../band/seatTrial';
import { missesLabel } from '../../label/lost';
import { LATE_SEAT, type LateSeated } from '../../label/lateSeat';
import { DENSE_CATEGORY_COUNT } from '../../denseCharts';
import { PRIORITY, solveLabels, type LabelRequest, type SolveCtx, type SolveResult } from '../../label/solver';
import { HOST_CLAIMS, withUnprintedClaims, type HostClaims } from '../../claims/ids';
import { COLLECT_IDENTITIES } from '../../seriesIdentity';
import type { TickBandDerived } from '../../label/tickRow';
import { bandSizing, DIGIT_SEAT, type DigitSeated, PLOT_FLOOR_RECT, plotForFloor } from '../../sizing';
import { categoryAnchors } from '../band/categoryAnchor';
import type { Id } from '../../types/cell';
import type { ChartData } from '../../types/data';
import type { Geometry, LintWarning, PaintWarningRule, PlacedLabel, SceneNode, ShownMark, ShownTexts } from '../../types/scene';
import { applyComboAxisTitlePaint, comboAxisTitleSwatches } from './axisTitles';
import { BOUNDS_AS_GIVEN, resolveComboDomain, resolveComboEnv, OWN_NETS, TOTALS_AXIS, FLOAT_BAND_CLEARANCE, LINE_BAND_CLEARANCE, REFERENCE_SEATS, REFERENCE_YIELDS, type ReferenceSeats } from './domain';
import { comboValueLabels, drawsShares, flagDroppedEndpointLabels, INSIDE_ENDPOINT_IDS, insideEndpointGutters, unusedEndpointGutters, type EndpointGutters } from './endpoints';
import { applyGrowthInk, growthOverflows, lowerLiftedValues, raiseStackTotals, referenceLabels, seatLineValuesOverSegments, seatColumnValuesUnderReferences, paretoCurveFitsWithoutGutters, planComboLabels, stackNeedsTotalsAxis } from './labels';
import { layoutComboMarks } from './marks';
import { MARKER_R, type ComboArea, type ComboDomain, type ComboEnv, type ComboMarkGeometry, type ComboPaints, type GrowthItem } from './model';
import { comboPaints, contentOf, comboPlotArea, drawComboFrame, eventFrameHeights, GROWTH_IN_NOTE, growthItems, lineOfNets, prepareComboFrame, refitComboFrame, solveComboFrame, toDateOnTotals } from './plot';
import { PARTIAL_KEY, toDateFits, toDateRoom } from '../../partialPeriod';
import type { ComboOptions } from '../../types/options';
import { DEFER_DENSITY_NOTES, authoredNotes, POINTED_NOTES, withAuthoredFootnotes, type FrameWidthMeasurements, type InternalFootnoteOptions } from '../../frame';
import type { EmittedLane } from '../../eventLane';
import { ANOMALY_FLAG_GAP, ANOMALY_FLAG_H, anomalyReceipt, columnCorridorPaint, lineAnomalyFurniture, seatFlaggedValues } from '../column/anomaly';
import { lastTickOverflow, TICK_LABEL_RESERVE } from '../column/model';
import type { AnomalyDerived } from '../column/types';
import type { LineAnomaly } from '../line/model';
import { bandHatch, fillShadingKinds, fillShadings, regroundOnShadings, withoutEvents } from '../line/shared';
import { pushAll } from '../../arrays';
import { emptyIdRecord } from '../../idRecords';
import { requestMemo } from '../../layoutPlan';
import { layoutStepKey } from '../../theme';
import { currentSmallValues, formatScopeKey } from '../../formatPrecision';
import { sameContent } from '../../sizing';
import { resolveSize } from '../../normalize/shared';
import { LEGEND_HEIGHT, comparableOptions } from '../../frame';
import { AUTO_LEGEND } from '../../legendPolicy';
import { TARGET_SIZE } from '../../target';

export interface ComboMarks {
  /** One stacked group per category (single column series ⇒ one segment). */
  columns: {
    categoryId: Id;
    rect: Rect;
    segments: { seriesId: Id; rect: Rect; nodeId: Id }[];
  }[];
  /** One entry per line/area-kind series with at least one plotted point. */
  lines: {
    seriesId: Id;
    kind: 'line' | 'area';
    axis: 'primary' | 'secondary';
    nodeId: Id; // the line path
    fcNodeId?: Id;
    areaNodeId?: Id; // area-kind only: the fill path under the line
    points: { categoryId: Id; x: number; y: number; markerNodeId?: Id }[];
  }[];
  /** One entry per drawn reference value (tick, line or marker), as on column and bar. */
  referenceTicks: { seriesId: Id; categoryId: Id; rect: Rect; nodeId: Id }[];
  /**
   * Value texts no node of the value's own carries (ShownMark): the would-be
   * text of a line point without a marker, and a single column's value its
   * drawn total prints.
   */
  shown?: ShownMark[];
}

export interface ComboDerived {
  /** Column-part stack totals per category (empty when no column series). */
  stackTotals: Record<Id, number>;
  /** The column-series parts of each total in stackTotals, per category × series. */
  stackParts: Record<Id, Record<Id, number>>;
  /** Second value scale only: its nice [min, max] domain. */
  secondaryDomain?: [number, number];
  /** The growth statements (dualAxis.growth), computed from the received values. */
  growth?: GrowthItem[];
  /** The anomaly rule over the line series and what it flagged (options.anomaly). */
  anomaly?: AnomalyDerived;
  /** The tick-band receipt: absent only when the category tick row is not rendered. */
  tickBand?: TickBandDerived;
}

/** The corridor rules and flag markers over the one line series (options.anomaly), on its own axis. */
function comboAnomalyMarks(env: ComboEnv, domain: ComboDomain, anomaly: LineAnomaly, area: ComboArea, geometry: ComboMarkGeometry) {
  const line = geometry.marks.lines.find((mark) => mark.seriesId === anomaly.seriesId);
  const onSecondary = line?.axis === 'secondary';
  const series = domain.lines.find((s) => s.id === anomaly.seriesId)!;
  return lineAnomalyFurniture(env.theme, { strings: domain.options.strings,
    anomaly: anomaly.model, corridorShown: anomaly.corridorShown, statFmt: anomaly.statFmt, corridorFmt: anomaly.corridorFmt, fmt: domain.valueFmtOf(series),
    corridorPaint: columnCorridorPaint(domain.options.colorblindSafe), plot: area.plot, y: onSecondary ? area.y2 : area.y,
    labelX: area.anomalyLabelX,
    seriesId: anomaly.seriesId, points: line?.points ?? [], font: area.labelFont, measure: env.measure,
    nodes: geometry.nodes, claims: geometry.claims,
  });
}

/** Phase 4: annotations. Stack totals for column categories; {seriesId, categoryId} points for lines. */
function annotateCombo(
  env: ComboEnv,
  domain: ComboDomain,
  area: ComboArea,
  geometry: ComboMarkGeometry,
  occupied: OccupiedIndex,
  solveCtx: SolveCtx,
  labelRequests?: LabelRequest[],
): AnnotatePassResult {
  if (!labelRequests && !domain.options.annotations?.length && hasCompleteTextWidths(env.measure)) return emptyAnnotatePass();
  const { cats, columns, secondaryActive, secondaryDomain } = domain;
  const secondarySeries = domain.lines.filter(series => series.axis === 'secondary');
  const { band, y, y0, y2, plot } = area;
  const lineById = new Map(domain.lines.map((s) => [s.id, s] as const));
  const resolveAnchor = categoryAnchors(cats, (norm, ci, c) => {
    if (norm.seriesId) {
      const owner = { categoryId: c.id, seriesId: norm.seriesId };
      const named = [...columns, ...domain.lines, ...domain.refs].find((s) => s.id === norm.seriesId);
      const series = { format: named?.format, percentLevel: named !== undefined && percentLevels([named]), ...(named && columns.length + domain.lines.length > 1 ? { series: { id: named.id, label: named.label } } : {}) };
      // The value as the series' own point or segment label prints it: its unit, scale and precision.
      const markValueText = (s: NonNullable<typeof named>, v: number): string => domain.valueFmtOf(s, s.vals[ci])(v);
      const reference = domain.refs.find((s) => s.id === norm.seriesId);
      if (reference && geometry.nodes.some((node) => node.id === `ref:${reference.id}:${c.id}`)) {
        const v = reference.vals[ci]!.v;
        if (v === null) return null;
        return { x: band.center(ci), y: (reference.axis === 'secondary' ? y2 : y)(v), value: v, date: c.date, label: c.label, owner, ...series };
      }
      const ls = lineById.get(norm.seriesId);
      if (ls) {
        const v = ls.vals[ci]!.v;
        if (v === null) return null;
        const yFor = ls.axis === 'secondary' && secondaryActive ? y2 : y;
        return { x: band.center(ci), y: norm.edge === 'start' ? y0 : yFor(v), value: v, markValueText: markValueText(ls, v), date: c.date, label: c.label, owner, lineAnchored: true, ...series };
      }
      const e = geometry.segEdges.get(sk(norm.seriesId, c.id));
      if (!e) return null;
      const edge = norm.edge ?? 'end';
      const yy = edge === 'start' ? y(e.v0) : edge === 'end' ? y(e.v1) : y(Math.max(e.v0, e.v1));
      return { x: band.center(ci), y: yy, value: e.v, ...(named ? { markValueText: markValueText(named, e.v) } : {}), date: c.date, label: c.label,
        // One column series: its value prints as the category's total, so both ways to write the anchor draw alike.
        owner: columns.length === 1 ? { categoryId: c.id } : owner, ...series };
    }
    // category level: column stack total
    if (columns.length === 0) return null;
    const topPlotted = domain.posTop[ci]! > 0 ? domain.posTop[ci]! : domain.negBot[ci]!;
    return { x: band.center(ci), y: norm.edge === 'start' ? y0 : y(topPlotted), value: domain.stackTotals[c.id]!, format: columns.length === 1 ? columns[0]!.format : undefined, percentLevel: percentLevels(columns), underLines: true, ...noTotal(domain.columnsAdd, domain.anyByCat[ci]! && !domain.incompleteCats.has(c.id)), date: c.date, label: c.label, owner: { categoryId: c.id } };
  });
  // extend the rect liftArm sees upward into the reserved headroom
  const lift = area.topPad - area.axisTitles.height - 8;
  const annPlot: Rect = { x: plot.x, y: plot.y - lift, w: plot.w, h: plot.h + lift };
  const ceilingRects: Rect[] = [
    ...(area.axisTitles.height > 0 ? [{ x: area.frame.plot.x, y: area.frame.plot.y, w: area.frame.plot.w, h: area.axisTitles.height }] : []),
    ...area.valueLineRows.values(),
  ];
  return runAnnotatePass({
    target: domain.options.target,
    // The growth bracket seats its label on its run.
    cagrLabelOnArm: true,
    // A difference over columns in between runs over them, as on column.
    spanBracket: (annotation) => bracketsOverColumns(annotation, { cats, dataSeries: columns }),
    // Events belong to the event lane.
    annotations: withoutEvents(domain.options.annotations ?? []),
    resolve: resolveAnchor,
    defaultSpan: cats.length >= 2 && columns.length > 0 ? { from: cats[0]!.id, to: cats[cats.length - 1]!.id } : undefined,
    occupied,
    plot: annPlot,
    // The axis titles stand over the plot: a leg does not end over them.
    laneCeiling: annPlot.y,
    bandCeiling: area.frame.plot.y,
    ceilingRects,
    valueLineRows: area.valueLineRows,
    theme: env.theme,
    measure: env.measure,
    format: domain.options.format,
    locale: domain.options.locale?.language,
    levelSpec: domain.valueSpec,
    strings: domain.options.strings,
    valueLinePercentLevels: domain.options.unit === '%' || percentLevels([...columns, ...domain.lines.filter(series => series.axis === 'primary')]),
    secondaryPercentLevels: Boolean(domain.options.secondaryAxis?.ruler) || secondarySeries.length > 0 && secondarySeries.every(series => series.unit === '%' || percentLevels([series])),
    secondaryFormat: secondarySeries.every(series => series.format === secondarySeries[0]?.format) ? secondarySeries[0]?.format : undefined,
    solveCtx,
    labelRequests,
    yScale: y,
    ...(secondaryDomain ? { ySecondaryScale: y2 } : {}),
    meanValue: domain.mean,
    ...(domain.columnsAdd ? {} : { meanMissing: NO_STACK_MEAN }),
    meanSpan: domain.meanSpan,
    partialCategories: partialIds(cats),
    ...(area.rightAxisReserve > 0 ? { secondTickColumn: { x: area.rightTickX, y: plot.y, w: area.rightAxisReserve, h: plot.h } } : {}),
    // Category bands for the band annotation, as on column.
    ...categoryTargetFields(cats.map((c) => c.id), plot, (i) => band.center(i), 'x'),
    // A ruler ends at its total, and an authored maximum ends the axis.
    toleranceHeadroom: !domain.options.secondaryAxis?.ruler && domain.options.valueAxis?.max === undefined ? STAIRCASE_MAX_PAD : 0,
    columnSize: (seriesId) => columns.length > 1 ? undefined : geometry.marks.columns.flatMap((column) => column.segments).find((segment) => !seriesId || segment.seriesId === seriesId)?.rect.w,
  });
}

/** Phase 5: the scene in paint order, the x axis, the derived record, the description and the paint lint. */
function assembleComboGeometry(input: {
  env: ComboEnv;
  domain: ComboDomain;
  area: ComboArea;
  paints: ComboPaints;
  geometry: ComboMarkGeometry;
  solved: SolveResult;
  annotated: AnnotatePassResult;
  occupied: OccupiedIndex;
  warnings: LintWarning[];
  lane: EmittedLane | undefined;
}): Geometry<ComboMarks, ComboDerived> {
  const { env, domain, area, geometry, solved, annotated, warnings, lane } = input;
  const { cats, columns, lines, refs, stackTotals, secondaryDomain } = domain;
  const { frame, catPlan, band, plot, showCatTickRow, strongFont, labelFont, tickFont } = area;
  const catFont = catPlan.font;
  const allLabels: PlacedLabel[] = [...solved.placed, ...annotated.labels];
  // A drawn total states the stack's values; one column's total prints that column's value, which its record reads.
  const shown: ShownMark[] = [...(geometry.marks.shown ?? [])];
  const totalShows = new Map<Id, ShownTexts>();
  for (const label of allLabels) {
    const categoryId = label.owner.categoryId;
    if (label.kind !== 'grandTotal' || label.hidden !== undefined || !label.shows || categoryId === undefined) continue;
    totalShows.set(categoryId, label.shows);
    const ci = cats.findIndex((c) => c.id === categoryId);
    const single = ci < 0 ? undefined : domain.totalColumns[ci];
    if (single) shown.push({ owner: { seriesId: single.id, categoryId }, shows: label.shows, drawn: true });
  }
  const nodes = [...frame.nodes, ...geometry.nodes];
  // A band shades behind the marks, as on column.
  spliceAnnotationNodes(nodes, annotated.nodes, allLabels);
  // An area fill covers the shadings behind it: they draw through it, under the columns
  // (fillShadings), and a value on its own fill takes its ink against the mix it lies on.
  const lastFill = nodes.reduce((at, node, i) => (node.part === 'area' ? i : at), -1);
  if (lastFill >= 0) {
    const outlines = geometry.areaGrounds.map((ground, k) => ({ id: `${ground.seriesId}:${k}`, seriesId: ground.seriesId, top: [...ground.top], bottom: [...ground.bottom], paint: ground.paint, forecast: false }));
    const shaded = fillShadings(nodes, outlines, fillShadingKinds(withoutEvents(domain.options.annotations ?? [])), area.plot, strokeToken(env.theme, 'rule'), bandHatch(env.theme, domain.options.hatchStrength));
    // A page-colour gap keeps each column apart from the fill and the mixes behind it,
    // whatever their colours, as the seams between stacked bands do.
    const gap = strokeToken(env.theme, 'rule');
    const gaps = geometry.marks.columns.filter((column) => column.segments.length > 0).map(({ categoryId, rect }): SceneNode => ({
      t: 'rect', id: `columnGap:${categoryId}`, rect: { x: rect.x - gap, y: rect.y - gap, w: rect.w + 2 * gap, h: rect.h + 2 * gap },
      fill: { token: 'background' }, owner: {}, part: 'columnGap',
    }));
    nodes.splice(lastFill + 1, 0, ...shaded.nodes, ...gaps);
    regroundOnShadings(allLabels, shaded.grounds);
  }
  const bandLabelIds = new Set(annotated.placed.filter((ann) => ann.kind === 'band').map((ann) => ann.labelId));
  pushAll(nodes, labelsToNodes(env.theme, allLabels, (l) =>
      l.id.startsWith('forecast:') ? secondaryFont(env.theme) : bandLabelIds.has(l.id) || l.id.startsWith('tick:')
        ? tickFont
        : l.kind === 'grandTotal' || l.kind === 'total'
        ? strongFont
        : l.kind === 'category'
          ? area.stairTop !== undefined ? tickFont : catFont
          : l.kind === 'annotation' || l.kind === 'valueLine'
            ? { ...labelFont, weight: emphasisWeight(env.theme) }
            : labelFont, nodes,
    ));
  // The event lane draws its own text (styled header runs), after the labels.
  if (lane) pushAll(nodes, lane.nodes);
  const axes = [
    {
      axis: 'x' as const,
      baselineNodeId: 'axis:baseline',
      ticks: cats.map((c, i) => ({ at: c.id, pos: band.center(i), labelId: showCatTickRow || area.stairTop !== undefined ? `category:${c.id}` : undefined })),
    },
    ...geometry.axes,
  ];
  // the column stack states totals only when its parts add; one column series is its own total.
  const totalsAdd = columns.length > 0 && domain.columnsAdd;
  const paintWarningRules: PaintWarningRule[] = [];
  pushAll(warnings, rectSeriesAdjacentWarnings(nodes, input.paints.css, 'vertical', env.highlights, env.theme, { rules: paintWarningRules, before: warnings.filter(warning => !['pie-ramp-crowded', 'likert-ramp-invisible', 'band-lightness-insufficient', 'series-adjacent-similar', 'highlight-reads-as-loss'].includes(warning.code)).length }));
  const catTickMaxLines = catPlan.maxLines;
  return {
    type: 'combo',
    size: env.size,
    // Bands stretch to the frame, so the layout reports the width its
    // categories actually want and a host can shrink the canvas to it.
    sizing: bandSizing('combo', env.size, plot.w, band.step),
    plot,
    ...(area.floorPlot ? { [PLOT_FLOOR_RECT]: area.floorPlot } : {}),
    ...(annotated.bandNeed > 0 ? { [BAND_PAD]: annotated.bandNeed } : {}),
    ...(annotated.toleranceNeed > 0 ? { [TOLERANCE_NEED]: annotated.toleranceNeed } : {}),
    ...lostBracketRoom(annotated, domain.options.annotations, area.padFull),
    scene: withSegmentSeams(nodes, env.theme),
    labels: lane ? [...allLabels, ...lane.labels] : allLabels,
    axes,
    annotations: lane ? [...annotated.placed, ...lane.placed] : annotated.placed,
    legend: frame.legend,
    frame: frame.frame,
    marks: shown.length > 0 ? { ...geometry.marks, shown } : geometry.marks,
    derived: {
      stackTotals: totalsAdd ? Object.assign(emptyIdRecord<number>(), stackTotals) : {},
      stackParts: totalsAdd ? stackParts(stackTotals, cats, columns, (si, ci) => columns[si]!.vals[ci]!.v) : {},
      ...(domain.roundingAdjustments.length > 0 && contentOf(domain, 'segment', ['absolute'])?.includes('percent') ? { roundingAdjustments: domain.roundingAdjustments } : {}),
      ...(domain.options.dualAxis?.growth ? { growth: growthItems(domain) } : {}),
      ...(domain.anomaly ? { anomaly: anomalyReceipt(domain.anomaly.model) } : {}),
      ...(secondaryDomain ? { secondaryDomain } : {}),
      ...(showCatTickRow
        ? {
            tickBand: {
              reserved: area.catBandH,
              measuredLines: catTickMaxLines,
              lineHeight: catFont.size * 1.2,
              extra: catPlan.rowHeight - catTickMaxLines * catFont.size * 1.2,
              dateNumeric: area.dateNumericTicks,
              position: 'below' as const,
            },
          }
        : {}),
    },
    a11y: a11yDescription(domain.options, ['Combo chart', 'Kombinationsdiagramm'], [structureCount('series', columns.length + lines.length, undefined, domain.options), structureCount('categories', cats.length, undefined, domain.options)], {
      counts: [...(domain.anomaly?.model?.counts ?? []), structureCount('categories', cats.length, undefined, domain.options),
        ...(columns.length ? [structureCount('series', columns.length, chartString(domain.options, 'stackedColumnSeriesCount', { v1: columns.length }))] : []),
        ...(lines.length ? [structureCount('series', lines.length, chartString(domain.options, 'lineAreaSeriesCount', { v1: lines.length }))] : []),
        ...(refs.length ? [structureCount('reference-series', refs.length, chartString(domain.options, 'referenceSeriesCount', { v1: refs.length }))] : [])],
    }),
    warnings,
    paintWarningRules,
    debug: {
      occupied: input.occupied.snapshot(),
      decisions: [...solved.decisions, ...annotated.decisions],
    },
  };
}

const CATEGORY_NOTED = Symbol('categoryNoted');

export function layoutCombo(
  data: ChartData,
  options: ComboOptions = {},
): Geometry<ComboMarks, ComboDerived> {
  if (hasLabelPosition(options)) {
    const columns = data.series.filter(series => series.role !== 'reference' && (series.kind ?? 'column') === 'column');
    if (columns.length !== 1) refuseLabelPosition(options, columns.length === 0 ? 'combo without columns' : 'stacked combo',
      columns.length === 0 ? [] : ['center', 'insideEnd', 'insideBase']);
  }
  let base = withLocaleStrings(options);
  const draw = (seats?: ReferenceSeats) => layoutSeats(seats ? { ...base, [REFERENCE_SEATS]: seats } as ComboOptions : base, next => {
    let pad = (next as { [BAND_PAD]?: number })[BAND_PAD] ?? 0;
    const at = (room: number) => layoutComboPass(data, { ...next, [BAND_PAD]: room } as ComboOptions);
    let result = at(pad);
    for (let step = 0; step < 2; step++) {
      const bandNeed = Math.ceil((result as { [BAND_PAD]?: number })[BAND_PAD] ?? 0);
      if (bandNeed <= 0) break;
      result = at(pad += bandNeed);
    }
    // A tolerance band that ends over the plot gets the headroom it lacks, kept only where it costs no label.
    // The size checks read the plot without that headroom, so the band changes no chart size.
    const toleranceNeed = Math.ceil((result as { [TOLERANCE_NEED]?: number })[TOLERANCE_NEED] ?? 0);
    if (toleranceNeed > 0) {
      const roomy = at(pad + toleranceNeed);
      if (!(TOLERANCE_NEED in roomy) && keepsLabels(result.labels, roomy.labels)) { result = Object.assign(roomy, { [PLOT_FLOOR_RECT]: plotForFloor(result) }); pad += toleranceNeed; }
      else delete (result as { [TOLERANCE_NEED]?: number })[TOLERANCE_NEED];
    }
    result = withBracketRoom(result, (room) => at(pad + room));
    delete (result as { [BAND_PAD]?: number })[BAND_PAD];
    return result;
  });
  const seatedDraw = () => data.series.some(series => series.role === 'reference') ? seatReferences(draw) : draw();
  const drawn = (): ComboGeometry => {
    try {
      return seatedDraw();
    } catch (error) {
      if (error !== NET_UNSEATED) throw error;
      base = { ...base, [OWN_NETS]: true } as ComboOptions;
      return seatedDraw();
    }
  };
  let geometry = drawn();
  // Without a bound that the data passes, the scale can cost a label. The axis then runs over its bound to the data.
  if (hidesLabels(geometry) && geometry.warnings.some(({ code, fix }) => /^value-axis-(min|max)-ignored$/.test(code) && fix?.[0]?.op === 'remove')) {
    base = { ...base, [BOUNDS_AS_GIVEN]: true } as ComboOptions;
    const given = drawn();
    if (losesLabel(given.labels, geometry.labels)) geometry = given;
  }
  // Beside the plot, the statements of percent columns can take the width that column and line values need. The note then takes the statements.
  const unprinted = ({ labels }: ComboGeometry) => labels.filter(({ kind, hidden }) => (kind === 'segment' || kind === 'point') && hidden !== undefined).length;
  if (unprinted(geometry) > 0 && geometry.derived.growth?.some(({ level }) => level !== undefined) && geometry.labels.some(({ id }) => id.startsWith('growth:'))) {
    base = { ...base, [GROWTH_IN_NOTE]: true } as ComboOptions;
    const noted = drawn();
    if (unprinted(noted) < unprinted(geometry)) geometry = noted;
  }
  // On a narrow canvas a note states the growth, and no label does.
  return withUnprintedClaims(Object.assign(geometry, { [DEFER_DENSITY_NOTES]: true }), (geometry.derived.growth ?? []).map(({ seriesId }) => `growth:${seriesId}`)
    .filter((id) => !geometry.labels.some((label) => label.id === id)));
}

type ComboGeometry = Geometry<ComboMarks, ComboDerived>;

/** A column value that a reference mark moved off the column top (grandTotalLabels). */
const offReference = (label: PlacedLabel): boolean => LATE_SEAT in label && label.slot.endsWith('Reference');
/** A value that only `reseat` or a reference mark seats counts as hidden here, so it does not decide how the reference values print. */
const seated = (label: PlacedLabel): boolean => label.hidden === undefined && (label as DigitSeated)[DIGIT_SEAT] === undefined && !offReference(label);
const hidesLabels = (geometry: ComboGeometry): boolean => geometry.labels.some((label) => !seated(label) && label.hidden !== 'redundant');

/** Whether `geometry` prints every label that `other` prints. */
const printsAll = (geometry: ComboGeometry, other: ComboGeometry): boolean => !losesLabel(other.labels.filter(seated), geometry.labels.filter(seated));

/** Internal, on a drawing with reference values: whether naming each in its nearest free seat, on the same marks, prints a label that is lost here. */
const NAMED_WINS = Symbol('namedWins');

/** The reference values beside their own marks, unless a label is lost that prints with every value named in the nearest free seat. */
function seatReferences(draw: (seats?: ReferenceSeats) => ComboGeometry): ComboGeometry {
  const own: ComboGeometry & { [NAMED_WINS]?: () => boolean } = draw(), namedWins = own[NAMED_WINS];
  // It holds the whole pass, so the finished drawing does not keep it.
  delete own[NAMED_WINS];
  if (!hidesLabels(own) || namedWins?.() === false) return own;
  const named = draw('named');
  if (printsAll(own, named)) return own;
  const yielding = draw('yield');
  return printsAll(yielding, named) ? yielding : named;
}

interface ComboFrameSeed {
  domain: ComboDomain;
  framed: ReturnType<typeof solveComboFrame>;
  warnings: LintWarning[];
}

interface ComboPrepared { shape: object; env: ComboEnv; domain: ComboDomain; paints: ComboPaints; warnings: LintWarning[] }

/** The series, formats, scales and paints of a pass. They read neither the height nor the key, so a size search works them out once per width. */
function prepareCombo(data: ChartData, options: ComboOptions): ComboPrepared {
  const size = resolveSize(options.size);
  const shape = comparableOptions({ ...options, size: undefined, legend: undefined }, LEGEND_HEIGHT, AUTO_LEGEND, TARGET_SIZE, BAND_PAD);
  const known = requestMemo<ComboPrepared[]>(data, `combo:${size.width}:${layoutStepKey()}:${currentSmallValues()}:${formatScopeKey(options)}`, () => []);
  // A window rewrites more of the options than the annotations.
  let same = options.window || options.viewDomain ? undefined : known.find((entry) => sameContent(entry.shape, shape));
  if (!same) {
    const warnings: LintWarning[] = [];
    const env = resolveComboEnv(options, warnings);
    const domain = resolveComboDomain(data, options, warnings, env.theme);
    known.push(same = { shape, env, domain, paints: comboPaints(env, domain), warnings });
    if (options.window || options.viewDomain) return same;
  }
  const { annotations } = same.domain.options;
  return { ...same, env: { ...same.env, size }, domain: { ...same.domain, options: annotations === options.annotations ? options : { ...options, annotations } } };
}

/** A note can change its text without changing the plot or any mark. */
function layoutComboPass(
  data: ChartData,
  options: ComboOptions = {},
  /** Internal: the end-label gutters of a second run (see unusedEndpointGutters). */
  gutterOverride?: EndpointGutters,
): Geometry<ComboMarks, ComboDerived> {
  const { env, domain, paints, warnings } = prepareCombo(data, options);
  return layoutComboFramePass(data, options, gutterOverride, env, { ...domain }, paints, warnings, undefined);
}

function comboLabelContext(options: ComboOptions, env: ComboEnv, domain: ComboDomain, area: ComboArea, geometry: ComboMarkGeometry): SolveCtx {
  return {
    // A host chart names the claims of combo's labels (claims/ids.ts).
    ...(HOST_CLAIMS in options ? { [HOST_CLAIMS]: (options as { [HOST_CLAIMS]?: HostClaims })[HOST_CLAIMS] } : {}),
    focus: options.focus,
    density: env.density,
    pins: options.labelPlacements ?? {},
    labelOffsets: options.labelOffsets,
    measure: env.measure,
    plot: area.plot,
    canvas: { x: 0, y: 0, w: env.size.width, h: env.size.height },
    darkInk: env.theme.color.ink,
    lightInk: env.theme.color.inkInverse,
    labelPad: 2,
    // A line or area value reads as its own point's (label/ownership.ts).
    pointOwnership: {
      points: geometry.plans.flatMap((plan) => plan.pts.map((p) => ({ seriesId: plan.s.id, categoryId: domain.cats[p.ci]!.id, x: p.x, y: p.y }))),
      categoryX: new Map(domain.cats.map((c, ci) => [c.id, area.band.center(ci)])),
    },
  };
}

function comboEndpointIds(area: ComboArea, domain: ComboDomain): Set<Id> {
  const ids = new Set<Id>();
  for (const ends of [area.first, area.last]) for (const [series, end] of ends) ids.add(`point:${series}:${domain.cats[end.ci]!.id}`);
  return ids;
}

function failedEndpointGutters(labels: PlacedLabel[], ends: Set<Id>, area: ComboArea, domain: ComboDomain, env: ComboEnv) {
  const ids = new Set<Id>();
  for (const label of labels) {
    if (!ends.has(label.id)) continue;
    // A last-resort seat past the plot edge counts as a missing endpoint too.
    const past = label.hidden === undefined && String(label.slot).includes('PastColumn')
      && (label.rect.x < area.plot.x - 0.5 || label.rect.x + label.rect.w > area.plot.x + area.plot.w + 0.5);
    if (label.hidden === 'collision' || past) ids.add(label.id);
  }
  if (ids.size === 0) return undefined;
  const room = insideEndpointGutters({ ids, first: area.first, last: area.last, cats: domain.cats,
    width: area.endpointWidth, font: area.labelFont, measure: env.measure, markerR: MARKER_R });
  return { ids, resize: room.first > 0 || room.last > 0 };
}

const TOTAL_NEEDS_AXIS = Symbol('totalNeedsAxis');
/** A line prints the nets (lineOfNets) and one of them found no seat, neither on the line nor as the chart's own net. */
const NET_UNSEATED = Symbol('netUnseated');

/** An inside-end reserve changes the plot and marks, but keeps the prepared data and scales. */
function layoutComboFramePass(
  data: ChartData,
  options: ComboOptions,
  gutterOverride: EndpointGutters | undefined,
  env: ComboEnv,
  domain: ComboDomain,
  paints: ComboPaints,
  domainWarnings: LintWarning[],
  frameSeed?: ComboFrameSeed,
): Geometry<ComboMarks, ComboDerived> {
  const warnings = [...domainWarnings];
  /** The chart from its data on, and from the frame on with the scales and paints of this pass. */
  const redo = (patch: object) => layoutComboPass(data, { ...options, ...patch }, gutterOverride);
  const again = (patch: object) => layoutComboFramePass(data, { ...options, ...patch }, gutterOverride, env, { ...domain, options: { ...domain.options, ...patch } }, paints, domainWarnings, frameSeed);
  const canRetainGutterFrame = domain.options === options && !domain.withLineBandClearance;
  const { size } = env;
  const hasEvents = domain.options.annotations?.some(annotation => annotation.kind === 'event');
  // Totals stand in for the value axis only while every one of them prints; one without a seat brings the axis back.
  const standsIn = (label: PlacedLabel) => !domain.showPrimaryAxis && domain.options.valueAxis?.show === undefined
    && (label.kind === 'grandTotal' || (domain.ticksFromLabels === true && label.kind === 'point'));
  const mayYield = (options as { [REFERENCE_SEATS]?: ReferenceSeats })[REFERENCE_SEATS] === 'yield' && !(REFERENCE_YIELDS in options);
  // Where no other retry stands between the solve and that axis, the solve stops at the first such total.
  const stopsForAxis = options.categoryLabels !== 'staircase' && !mayYield && !toDateOnTotals(env, domain).size;
  // A clean frame stays independent of the plot's measured height floor.
  // Event lanes still settle from scratch because the band changes their key.
  const solve = (key: Parameters<typeof solveComboFrame>[4], out: LintWarning[]) => {
    if (hasEvents) return solveComboFrame(env, domain, paints, out, key);
    const retained = frameSeed && refitComboFrame(env, frameSeed.domain, domain, frameSeed.framed);
    if (!retained) {
      const frameWarnings: LintWarning[] = [];
      frameSeed = { domain, framed: solveComboFrame(env, domain, paints, frameWarnings, key), warnings: frameWarnings };
    } else frameSeed = { ...frameSeed!, domain, framed: retained };
    pushAll(out, frameSeed.warnings);
    const framed = frameSeed.framed;
    return { ...framed, frame: { ...framed.frame, frame: copyFrame(framed.frame.frame) } };
  };
  // The event lane sizes itself and the key with the frame and plot passes.
  const settle = () => {
    const frameWarnings: LintWarning[] = [];
    const reuse = hasEvents && hasCompleteTextWidths(env.measure);
    let prepared: ReturnType<typeof prepareComboFrame> | undefined;
    const rows: FrameWidthMeasurements = {};
    return settleEventLane({
      annotations: domain.options.annotations ?? [], categories: domain.cats, events: options.events, language: options.locale?.language,
      inline: false, options, footnotesOff: (options as InternalFootnoteOptions).footnotesOff,
      theme: env.theme, measure: env.measure, size, compact: options.mode === 'compact',
      solve: reuse ? (key, out) => {
        prepared ??= prepareComboFrame(env, domain, paints, frameWarnings);
        pushAll(out, frameWarnings);
        return drawComboFrame(prepared, key, rows);
      } : solve,
      area: (framed, w) => comboPlotArea(env, domain, paints, framed, gutterOverride, w),
      axis: (area) => ({ x: (ci) => area.band.center(ci), step: area.band.step, plot: area.plot }),
      warnings,
      keyHeights: reuse ? () => eventFrameHeights(prepared!.input) : undefined,
      reuseDateArea: reuse,
    });
  };
  let settled = settle();
  let area = settled.area;
  // The scale pair clears a measured total-label row, rather than a fixed percentage.
  if ((options as { [LINE_BAND_CLEARANCE]?: number })[LINE_BAND_CLEARANCE] === undefined) {
    const scaleH = area.y(domain.dLo) - area.y(domain.dHi);
    const mode = comboValueLabels(options, domain.anatomy, domain.cats.length, domain.lineFloat !== undefined);
    const interiorValues = mode === 'all' || mode === 'extremes' || domain.anomaly !== undefined;
    // The anatomy seats a single column's values inside the column tops when
    // every one fits, and each line value above its point: the line then
    // clears the column tops by its marker and a gap, not by a label row.
    const insideTotals = domain.anatomy && domain.columns.length === 1 && !domain.anomaly
      && domain.cats.every((c, ci) => env.measure(domain.totalFmtOf(ci)(domain.stackTotals[c.id] ?? 0), area.labelFont).width + 4 <= area.band.bandwidth);
    const anomalyRoom = domain.anomaly ? ANOMALY_FLAG_GAP + ANOMALY_FLAG_H : 0;
    const valueRow = env.measure('0', area.labelFont).height + 14;
    const clearance = (insideTotals ? MARKER_R + 8 : area.gtH + (interiorValues ? valueRow : 8)) + anomalyRoom;
    // A floated line prints its low under its point, so it keeps a value row over the column values.
    const floatClearance = (insideTotals ? MARKER_R + 8 : area.gtH) + valueRow + anomalyRoom;
    if (scaleH > 0 && domain.secondaryActive && domain.columns.length > 0) {
      const measured = clearance / scaleH;
      const floatMeasured = floatClearance / scaleH;
      const next = domain.withLineBandClearance?.(measured, floatMeasured);
      // Keep the first measured clearance on later note/gutter retries, even
      // when it picks the same scales and this pass can finish as it stands.
      options = { ...options, [LINE_BAND_CLEARANCE]: measured, [FLOAT_BAND_CLEARANCE]: floatMeasured } as ComboOptions;
      if (next) {
        domain = { ...next.domain, options: domain.options };
        domainWarnings = next.warnings;
        warnings.length = 0;
        pushAll(warnings, domainWarnings);
      }
      domain.options = { ...domain.options, [LINE_BAND_CLEARANCE]: measured, [FLOAT_BAND_CLEARANCE]: floatMeasured } as ComboOptions;
      if (next) {
        // The pair changed. Refit the frame with those scales; data, formats,
        // stacks, anomaly detection and paints do not need another pass.
        settled = settle();
        area = settled.area;
      }
    }
  }
  if (!(GROWTH_IN_NOTE in options) && growthOverflows(env, area)) return redo({ [GROWTH_IN_NOTE]: true });
  const categoryNotes = area.showCatTickRow ? area.catPlan.cutNotes : [];
  if (categoryNotes.length > 0 && !(CATEGORY_NOTED in options)) {
    const current = authoredNotes(options);
    const authored = (options as InternalFootnoteOptions).authoredFootnotes ?? current;
    return redo({ ...withAuthoredFootnotes(options, [...current, ...categoryNotes], authored), [CATEGORY_NOTED]: true, [POINTED_NOTES]: categoryNotes });
  }
  // A Pareto share cannot fill a gutter if all its candidates stay on the plot, even before collision checks.
  // Keep the full trial if an earlier sizing retry, authored move or annotation can change that decision.
  if (!gutterOverride && (area.gutters.first > 0 || area.gutters.last > 0)
    && drawsShares(options)
    && hasCompleteTextWidths(env.measure) && !(COLLECT_IDENTITIES in options)
    && !Object.keys(options.labelOffsets ?? {}).length && area.stairTop === undefined
    && (domain.showPrimaryAxis || domain.options.valueAxis?.show !== undefined) && !domain.running.size
    && !domain.anatomy && !domain.anomaly && domain.lines.length === 1 && domain.lines[0]!.kind === 'line'
    && domain.options.annotations?.every(annotation => annotation.kind === 'valueLine')
    && paretoCurveFitsWithoutGutters(env, domain, area)) {
    const gutters = { first: 0, last: 0 };
    // A viewport, average marker or refitted scale can change the options or warnings on the next pass.
    if (canRetainGutterFrame) return layoutComboFramePass(data, domain.options, gutters, env, domain, paints, domainWarnings, frameSeed);
    return layoutComboPass(data, domain.options, gutters);
  }
  if (!domain.showPrimaryAxis && domain.options.valueAxis?.show === undefined && domain.cats.length > DENSE_CATEGORY_COUNT
    && !domain.options.annotations?.length && !domain.anomaly && !(HOST_CLAIMS in options)
    && !area.forecast.length && !domain.cats.some(c => c.partial) && options.categoryLabels !== 'staircase'
    && hasCompleteTextWidths(env.measure) && stackNeedsTotalsAxis(env, domain, area)) {
    return redo({ [TOTALS_AXIS]: true });
  }
  const geometry = layoutComboMarks(env, domain, area, paints);
  const anomalyMarks = domain.anomaly ? comboAnomalyMarks(env, domain, domain.anomaly, area, geometry) : undefined;
  const canvas = { x: 0, y: 0, w: size.width, h: size.height };
  const occupied = createOccupiedIndex(canvas);
  commitClaims(occupied, settled.framed.claims);
  commitClaims(occupied, geometry.claims);
  const insideBefore = (options as { [INSIDE_ENDPOINT_IDS]?: Set<Id> })[INSIDE_ENDPOINT_IDS];
  const tryInside = !drawsShares(options) && insideBefore === undefined;
  // A dense chart can decide its endpoint gutter before preparing interior line seats.
  // Author moves, the staircase, forecasts and partial periods can change an earlier seat or retry.
  // A floated line already has its own band, so place its ends in the ordinary pass.
  const probeEnds = tryInside && !domain.lineFloat && (area.first.size > 0 || area.last.size > 0) && domain.cats.length > DENSE_CATEGORY_COUNT && domain.showPrimaryAxis
    && options.categoryLabels !== 'staircase' && !domain.cats.some(c => c.partial) && hasCompleteTextWidths(env.measure)
    && !domain.options.annotations?.length && !domain.anomaly && !area.forecast.length && !geometry.areaGrounds.length
    && !options.focus && !(HOST_CLAIMS in options)
    && !Object.keys(options.labelPlacements ?? {}).length && !Object.keys(options.labelOffsets ?? {}).length
    && domain.lines.every(series => series.vals.every(cell => cell.priority === undefined));
  let ends: Set<Id> | undefined;
  let trialContext: SolveCtx | undefined;
  let earlyRetry: Set<Id> | undefined;
  const requests = planComboLabels(env, domain, area, geometry, paints, warnings, probeEnds ? planned => {
    ends = comboEndpointIds(area, domain);
    let lastPriority = Infinity;
    for (const request of planned) if (ends.has(request.id)) lastPriority = Math.min(lastPriority, request.priority);
    // A later interior request has at most the highlighted extreme's priority.
    if (!Number.isFinite(lastPriority) || lastPriority <= PRIORITY.extreme + PRIORITY.highlightBonus) return false;
    const prefix = planned.filter(request => request.pinnedSlot || request.priority >= lastPriority);
    // A computed peak can move ahead of its neighbours. Only use a prefix
    // when each such move stays after the endpoints.
    if (domain.options.mode === 'compact' && planned.some(request => request.rowPeak &&
      prefix.some(earlier => earlier.id === request.id || request.rowPeak!.neighbours.includes(earlier.id)))) return false;
    const probe = createOccupiedIndex(area.plot);
    commitClaims(probe, occupied);
    trialContext = comboLabelContext(options, env, domain, area, geometry);
    const retry = failedEndpointGutters(solveLabels(prefix, probe, trialContext).placed, ends, area, domain, env);
    if (!retry?.resize) return false;
    earlyRetry = retry.ids;
    return true;
  } : undefined);
  if (earlyRetry) return again({ [INSIDE_ENDPOINT_IDS]: earlyRetry });
  if (!requests) return redo({ [TOTALS_AXIS]: true });
  const stair = area.stairTop === undefined ? undefined : seatStaircase({
    categories: domain.cats, band: area.band, top: area.stairTop, left: area.plot.x, right: area.plot.x + area.plot.w,
    floor: area.y0, above: domain.options.labels !== false ? area.gtH + 4 : 0, font: area.tickFont, measure: env.measure,
    tops: domain.posTop, options, cap: STAIRCASE_MAX_PAD * area.frame.plot.h, occupied, requests,
  });
  // The divider and its "FC" sit between the last actual and the first forecast
  // category (the shared helper takes the midpoint of their centres); the divider reaches
  // up through the totals row to its "FC".
  const centre = (ci: number) => area.band.center(ci);
  const dividerTop = area.forecastHeaderY + env.measure(options.strings!.forecastHeader!, secondaryFont(env.theme)).height + 8;
  const divided: Rect = { ...area.plot, y: dividerTop, h: area.plot.y + area.plot.h - dividerTop };
  placeForecastHeaders(area.forecast, centre, divided, area.forecastHeaderY, secondaryFont(env.theme), env.measure, requests, occupied, options.strings!.forecastHeader!, 'band');
  emitForecastDividers(env.theme, area.forecast, centre, divided, geometry.nodes, 'band');
  if (anomalyMarks) seatFlaggedValues(requests, domain.anomaly!.seriesId, anomalyMarks, geometry.segments.map((segment) => segment.rect));
  const solveCtx = trialContext ?? comboLabelContext(options, env, domain, area, geometry);
  // The arrow of a difference ends over the total of its column: a line value keeps out of that place.
  const heads = (domain.options.annotations ?? []).flatMap((ann) => {
    const end = (ann.kind === 'diff' || ann.kind === 'delta') && bracketsOverColumns(ann, { cats: domain.cats, dataSeries: domain.columns }) ? ann.kind === 'diff' ? ann.to : ann.at : undefined;
    return typeof end === 'string' ? end : end !== undefined && 'categoryId' in end ? end.categoryId : [];
  });
  if (heads.length > 0) for (const request of requests) {
    if (request.kind !== 'point' || solveCtx.pins[request.id] || !heads.includes(request.owner.categoryId!)) continue;
    const ci = domain.cats.findIndex(({ id }) => id === request.owner.categoryId);
    const room = area.gtH + HEAD_ROOM;
    const head = { x: area.band.center(ci) - LEG_ROOM, y: area.y(domain.posTop[ci]!) - room, w: LEG_ROOM * 2, h: room };
    request.candidates = request.candidates.filter(({ rect }) => !rectsOverlap(rect, head));
  }
  const unseated = domain.refs.length > 0 && !(REFERENCE_SEATS in options) ? createOccupiedIndex(canvas) : undefined;
  if (unseated) commitClaims(unseated, occupied);
  // Reference lines and endpoints take their seats before column values.
  const joint = (domain.options.annotations ?? []).some(annotation => annotation.kind === 'valueLine');
  const annotatedFirst = joint ? annotateCombo(env, domain, area, geometry, occupied, solveCtx, requests) : undefined;
  const chartIds = new Set(requests.map(request => request.id));
  const netLine = lineOfNets(domain);
  const netLost = (label: PlacedLabel) => netLine !== undefined && label.kind === 'grandTotal' && label.hidden !== undefined && label.hidden !== 'redundant'
    && netLine.at.has(domain.cats.findIndex(({ id }) => id === label.owner.categoryId));
  let solved: SolveResult;
  try {
    solved = annotatedFirst
      ? { placed: annotatedFirst.labels.filter(label => chartIds.has(label.id)), decisions: annotatedFirst.decisions.filter(decision => chartIds.has(decision.labelId)), warnings: [] }
      : solveLabels(requests, occupied, solveCtx, stopsForAxis ? label => {
        if (netLost(label)) throw NET_UNSEATED;
        if (standsIn(label) && label.hidden !== 'redundant') throw TOTAL_NEEDS_AXIS;
      } : undefined);
  } catch (error) {
    if (error !== TOTAL_NEEDS_AXIS) throw error;
    return redo({ [TOTALS_AXIS]: true });
  }
  if (annotatedFirst) {
    annotatedFirst.labels = annotatedFirst.labels.filter(label => !chartIds.has(label.id));
    annotatedFirst.decisions = annotatedFirst.decisions.filter(decision => !chartIds.has(decision.labelId));
  }
  if (solved.placed.some(netLost)) throw NET_UNSEATED;
  // options.categoryLabels 'staircase': the names take the height they need, or the chart falls back to the row.
  const staircase = runStaircase(env.theme, options.categoryLabels, options, stair, solved.placed, occupied, geometry.nodes, warnings);
  const nextStair = nextStaircase(options, staircase);
  if (nextStair) return redo({ [STAIRCASE]: nextStair });
  // A running period keeps a cue: a to-date total without a seat, or words wider than the drawn column, bring the hatch key back.
  const toDate = toDateOnTotals(env, domain);
  if (toDate.size > 0 && (!toDateFits(options.strings?.toDate ?? chartString(options, 'toDate'), env.theme, env.measure, toDateRoom(area.band.bandwidth))
    || solved.placed.some(l => l.kind === 'grandTotal' && l.hidden !== undefined && toDate.has(l.owner.categoryId ?? '')))) {
    return redo({ [PARTIAL_KEY]: true });
  }
  // A reference value that took the only seat of another label gives it back, once.
  if (mayYield) {
    const ticks = solved.placed.filter((label) => label.kind === 'tick' && label.hidden === undefined);
    const lost = new Set(solved.placed.filter((label) => label.kind !== 'tick' && label.hidden !== undefined && label.hidden !== 'redundant').map((label) => label.id));
    const wanted = requests.filter((request) => lost.has(request.id)).flatMap((request) => request.candidates);
    const yields = new Set(ticks.filter((tick) => wanted.some((seat) => boxGap(seat.rect, tick.rect) < 2)).map((tick) => tick.id));
    if (yields.size > 0) return redo({ [REFERENCE_YIELDS]: yields });
  }
  // Column values that a reference mark moved stand in for the axis, and let the chart be shorter, only where every other number prints too.
  const moved = solved.placed.filter(offReference);
  const missing = moved.length > 0 && solved.placed.some((l) => ['grandTotal', 'point', 'tick'].includes(l.kind) && l.hidden !== undefined && l.hidden !== 'redundant');
  if (solved.placed.some((l) => standsIn(l) && (missing || l.hidden !== undefined && l.hidden !== 'redundant'))) {
    return redo({ [TOTALS_AXIS]: true });
  }
  if (!missing) for (const label of moved) delete (label as LateSeated)[LATE_SEAT];
  const retry = tryInside ? failedEndpointGutters(solved.placed, ends ?? comboEndpointIds(area, domain), area, domain, env) : undefined;
  if (retry?.resize) return again({ [INSIDE_ENDPOINT_IDS]: retry.ids });
  if (retry) {
    // A zero reserve keeps the same plot. Retain which ends failed for later frame changes.
    options = { ...options, [INSIDE_ENDPOINT_IDS]: retry.ids } as ComboOptions;
    domain.options = { ...domain.options, [INSIDE_ENDPOINT_IDS]: retry.ids } as ComboOptions;
  }
  // A second run also gives back the inside room of end labels that still found no seat.
  if (insideBefore?.size) {
    const printed = new Set(solved.placed.filter(label => insideBefore.has(label.id) && label.hidden === undefined).map(label => label.id));
    if (printed.size < insideBefore.size) return again({ [INSIDE_ENDPOINT_IDS]: printed });
  }
  // A second run drops an end-label gutter the solver left empty.
  const gutters = gutterOverride ? undefined : unusedEndpointGutters(area.gutters, solved, area.plot);
  if (gutters) return layoutComboPass(data, domain.options, gutters);
  // A right valueLine label with no seat on its line gets the gutter it needs, once.
  // Only right labels offer insideStart; a right gutter cannot seat a left one.
  // This repeat starts from the data: the warning about a flat line then names the scale that is drawn.
  if (annotatedFirst && !(VALUE_LINE_RESERVE in options)) {
    const reserve = hiddenValueLineReserve(annotatedFirst.labels.filter((l) => l.slots.includes('insideStart')), (text) => env.measure(text, { ...area.labelFont, weight: emphasisWeight(env.theme) }).width, size.width);
    if (reserve > 0) return redo({ [VALUE_LINE_RESERVE]: reserve });
  }
  lowerLiftedValues(solved, geometry, occupied, solveCtx, area.labelFont.size);
  raiseStackTotals(solved, requests, domain, area, geometry, occupied, solveCtx);
  seatColumnValuesUnderReferences(solved, requests, domain, area, geometry, occupied, solveCtx);
  seatLineValuesOverSegments(solved, requests, geometry, occupied, solveCtx);
  flagDroppedEndpointLabels(solved);
  // A reference value is furniture beside its mark, in the muted ink (as on bar and column). On a column it keeps the ink of that fill.
  for (const label of solved.placed) if (label.id.startsWith('tick:') && !label.hidden && !('theme' in label.ink)) label.ink = { token: 'inkMuted' };
  const crossed = haloOverRules(solved.placed, occupied, new Set(['referenceLine', 'valueLine']));
  applyComboAxisTitlePaint(solved.placed, area.axisTitles);
  geometry.nodes.push(...comboAxisTitleSwatches(env.theme, solved.placed, area.axisTitles, occupied));
  applyGrowthInk(solved.placed, area);
  pushAll(warnings, solved.warnings);
  const annotated = annotatedFirst ?? annotateCombo(env, domain, area, geometry, occupied, solveCtx);
  // annotation rules arrive after value placement; larger values need their crossing halo too.
  for (const id of haloOverRules(solved.placed, occupied, new Set(['referenceLine', 'valueLine']))) crossed.add(id);
  // A reference value beside the last column that passes the frame margin gets the room to end there, unless a label would lose its seat for it.
  if (!(TICK_LABEL_RESERVE in options) && !keepsRightMargin(options)) {
    const reserve = lastTickOverflow(solved.placed, domain.cats.at(-1)?.id, size.width - labelEdgeAir(env.theme, options, size.width, 2));
    if (reserve > 0) {
      const reserved = again({ [TICK_LABEL_RESERVE]: reserve });
      const hidden = (labels: readonly PlacedLabel[]) => labels.filter((label) => label.hidden !== undefined).length, here = [...solved.placed, ...annotated.labels];
      // A category row chooses its own names.
      if (hidden(reserved.labels) <= hidden(here) && !missesLabel(here, reserved.labels, (label) => label.hidden === undefined && label.kind !== 'category')) return reserved;
    }
  }
  const drawn = annotatedFirst && new Set(solved.placed.flatMap((label) => label.hidden === undefined ? [label.id] : []));
  pushAll(warnings, drawn ? annotated.warnings.filter((warning) => warning.code !== 'label-hidden' || !drawn.has(String(warning.detail?.labelId))) : annotated.warnings);
  // A tick gives way to the value-line label drawn on it, and only then.
  for (const tick of geometry.yieldingTicks) {
    const label = annotated.labels.find((l) => l.id === `valueLine:${tick.annotationId}` && !l.hidden);
    if (!label || !rectsOverlap(label.rect, tick.rect)) continue;
    geometry.nodes = geometry.nodes.filter((node) => node.id !== tick.labelId);
    for (const axis of geometry.axes) for (const t of axis.ticks) if (t.labelId === tick.labelId) delete t.labelId;
  }
  const lane = settled.lane
    ? emitEventLane(env.theme, {
        ...settled.lane,
        axis: { x: (ci) => area.band.center(ci), step: area.band.step, plot: area.plot },
        mode: 'stop', baseline: area.plot.y + area.plot.h, occupied, solveCtx,
      })
    : undefined;
  if (lane) pushAll(warnings, lane.warnings);
  if (domain.columns.length > 1) leadShiftedTotals(solved, requests, occupied, solveCtx, domain.cats, area.band);
  const assembled = assembleComboGeometry({ env, domain, area, paints, geometry, solved, annotated, occupied, warnings, lane });
  assembled.scene = raiseOverRules(assembled.scene, crossed);
  if (unseated) (assembled as { [NAMED_WINS]?: () => boolean })[NAMED_WINS] = () => {
    // The label of a value line can take a seat in a wider margin, which another pass gives it.
    if (assembled.labels.some(({ kind, hidden }) => kind === 'valueLine' && hidden)) return true;
    const ticks: LabelRequest[] = [], at = requests.findIndex(({ kind }) => kind === 'tick');
    referenceLabels(env, { ...domain, options: { ...domain.options, [REFERENCE_SEATS]: 'named' } as ComboOptions }, area, geometry, paints, ticks);
    const named = requests.filter(({ kind }) => kind !== 'tick');
    named.splice(at < 0 ? named.length : at, 0, ...ticks);
    const placed = joint ? annotateCombo(env, domain, area, geometry, unseated, solveCtx, named).labels
      : [...solveLabels(named, unseated, solveCtx).placed, ...annotateCombo(env, domain, area, geometry, unseated, solveCtx).labels];
    return losesLabel(placed.filter(seated), assembled.labels.filter(seated));
  };
  return assembled;
}
