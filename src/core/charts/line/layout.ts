import { a11yDescription } from '../../a11yDescription';
import { withUnprintedClaims } from '../../claims/ids';
import { chartString } from '../../strings/line';
import { withLocaleStrings } from '../../strings';
import type { Theme } from '../../types/theme';
import { defaultMeasurer, isCachedTextMeasurer, type FontSpec } from '../../text';
import { structureCount } from '../../structureCounts';
import { seriesTextPaint, emphasisWeight, dashToken, secondaryFont, strokeToken } from '../../theme';
/**
 * Line / area chart — multi-series time profiles over
 * ChartData. Variants: plain lines, overlaid areas, stacked areas, and
 * 100%-stacked areas. Points sit at category band centers (crosses-between);
 * endpoint labels spread vertically in a reserved right margin; inline names
 * occupy the clearest interior line stretch; per-cell FC scenarios switch the
 * line to dashed from the last AC point onward; nulls
 * interpolate by default or break the line when interpolateGaps === false;
 * rebase100 re-indexes every series to 100 at a chosen category.
 *
 * `layoutLine` runs five phases: domain and scales (domain.ts,
 * paints.ts, plot.ts), mark geometry (scene.ts), label planning (labelPlan.ts)
 * with the solver, annotations through the `runAnnotatePass` call,
 * and the geometry assembly below. The marks claim after the frame.
 */

import { maxOf, minOf } from '../../arrays';
import { BAND_PAD, GAP_BRACKET_REFUSED, GAP_BRACKET_RESERVE, lostBracketRoom, VALUE_LINE_RESERVE, withBracketRoom } from '../../annotateParts';
import { gapBracketEngine } from '../../annotateGapBracket';
import { canvasMargin, keepsRightMargin, labelEdgeAir, marginAir, panelTypeClass, SAME_EDGE_AIR, textSides } from '../../theme';
import { calendarMonths } from '../../calendarLabels';
import { type InternalFootnoteOptions, unitMissing } from '../../frame';
import { applyValueAxisTitleInk } from '../../axis';
import { PARTIAL_KEY, partialIds, saysToDate, toDateFits } from '../../partialPeriod';
import type { AnchorResolution, AnnotatePassResult } from '../../annotate';
import { zoneYearSpan } from '../../timeAxis';
import { corridorEdgeRects, emitEventLane, emptyAnnotatePass, percentLevels, runAnnotatePass, settleEventLane, hiddenValueLineReserve, spliceAnnotationNodes } from '../../annotatePass';
import { categoryBandFromCenters, categoryTargetFields, type CategoryBand } from '../../annotateFields';
import { rectContains, rectsOverlap, type Rect } from '../../geometry';
import { deferLayout, PLAN_ONLY, requestMemo } from '../../layoutPlan';
import { DIGIT_SEAT, heightOmitted, ONE_FORM, plotFloorOf, plotForFloor, PLOT_FLOOR_RECT, type DigitSeated } from '../../sizing';
import { DeferredShownMarks } from '../../shownMarks';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { labelsToNodes } from '../../label/emit';
import { commitClaims, createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import type { TickBandDerived } from '../../label/tickRow';
import { labelCtx, leaderPieces, PRIORITY, seatLeader, solveLabels, type LabelRequest, type SolveCtx, type SolveResult } from '../../label/solver';
import { missesLabel } from '../../label/lost';
import { LATE_SEAT } from '../../label/lateSeat';
import { finalizeRatioTier, ratioTierSpacingWarnings, type FinalizedRatioTier, type RatioTierGeometry } from '../../ratioTier';
import { defaultAnnotationId, type AnchorRef } from '../../types/annotations';
import { noTotal } from '../../stackAdds';
import type { Id, OwnerRef } from '../../types/cell';
import type { LineChartData } from '../../types/data';
import type { Geometry, LegendGeometry, LintWarning, PlacedLabel, ShownMark, ShownTexts } from '../../types/scene';
import type { LiveSampling } from '../../live/types';
import { resolveLineDomain, resolveLineEnv } from './domain';
import { backForecastAreaLabels, emitForecastDividers, forecastDividerAt } from './forecast';
import { bandHatch, fillShadingKinds, fillShadings, forecastBoundaryX, regroundOnShadings, withoutEvents } from './shared';
import { lineEnds, placeEndNames, planLineLabels, type LineLabelPlan } from './labelPlan';
import { BUMP_FOLDED } from './bump';
import { X_PARTIAL_ROW } from './xTicks';
import { GRID_LINE_KEY_TRIAL, INLINE_FALLBACK_MAX_WIDTH, type GridLineKeyTrial } from '../../grid/lineKeyTrial';
import { bumpNamesMuted, centreEndNames, CROSSED_IN_TURN, END_LABEL_KEY, END_LABEL_WIDE, END_VALUE_ROOM, endUnitSuffix, type EndpointLabelStrategy, INLINE_FALLBACK, KEY_FIRST, lineToDateIds, OWN_END_AIR, PLOT_END_AIR, POINT_LABEL_CENTERED_ROOM, pointLabelsFollowShape, referenceNameRequests, seatsInTurn, UNIT_FIRST, usesEndLabelKey, usesInlineFallback } from './labels';
import { lineLabelModes } from './labelModes';
import { lineValueStats } from './means';
import { laneScale } from './continuous';
import type { LineAnomaly, LineArea, LineDomain, LineEnv, LineMarkGeometry, LinePaints, LineReserves, LineText } from './model';
import { viewportMeanSpan } from '../../viewport';
import { anomalyReceipt, columnCorridorPaint, lineAnomalyFurniture, seatFlaggedValues } from '../column/anomaly';
import type { AnomalyDerived } from '../column/types';
import type { TextMeasurer } from '../../text';
import type { NearZeroTail } from './nearZero';
import { lineText, linePaints } from './paints';
import { linePlotArea, lineReserves, POINT_ROOM, type PointRoom, pointRoomOf, sigRound, solveLineFrame } from './plot';
import { GOAL_SEATS } from './difference';
import { edgesAtCrossings } from './crossings';
import { layoutLineMarks } from './scene';
import type { LineOptions } from './types';
import { PLOT_W_FLOOR_DEMOTED } from '../../lint/space';
import type { LineTrend } from './trend';

import type { EmittedLane } from '../../eventLane';
import { pushAll } from '../../arrays';
import { rebaseNotes } from './footnotes';
import type { ClipRecord } from '../clamp';

export interface LineMarks {
  series: {
    seriesId: Id;
    /** Primary polyline path node (absent when the series has < 2 drawable points). */
    pathNodeId?: Id;
    /** Area fill path node (area variants only). */
    areaNodeId?: Id;
    /** Dashed AC→FC continuation path node, when a per-cell FC split exists. */
    fcPathNodeId?: Id;
    points: { categoryId: Id; x: number; y: number; nodeId?: Id; highlighted?: true; markerRadius?: number; clipped?: true }[];
  }[];
  /** The value texts of points without a node of their own (ShownMark): texts another series' label draws. */
  shown?: ShownMark[];
  /** The would-be texts of the points, made when a record asks. */
  wouldShow?: DeferredShownMarks;
  gapFills?: {
    nodeId: Id;
    sign: 'positive' | 'negative';
    fromCategoryId: Id;
    toCategoryId: Id;
  }[];
  targets?: {
    seriesId: Id;
    categoryId: Id;
    value: number;
    nodeId: Id;
    labelId?: Id;
  }[];
  /** Uncertainty fan, outermost band first. Present only when `options.fan` paints. */
  fan?: {
    bandIndex: number;
    nodeIds: Id[];
    low: Id;
    high: Id;
    label: string;
  }[];
  phases?: {
    id: Id;
    nodeId: Id;
    fromCategoryId: Id;
    toCategoryId: Id;
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    labelId: Id;
    boundaryNodeId?: Id;
  }[];
}

export interface PhaseDerived {
  seriesId: Id;
  interpolation: 'linear' | 'monotone';
  pointwiseExact: true;
  boundaries: {
    x: number;
    y: number;
    leftCategoryId: Id;
    rightCategoryId: Id;
  }[];
}

/**
 * The fan receipt.
 *
 * `method` is the constant `'declared-intervals'`, and that is the whole point:
 * THE ENGINE COMPUTES NO DISTRIBUTION. It paints the numbers the author
 * declared and verifies their internal consistency (nesting, containment,
 * orientation). Choosing an undeclared quantile method — exclusive vs
 * inclusive, vs R-7, `mean ± 1.96σ` on a skewed series — would be a silent
 * lie of exactly the class this product exists to prevent, and no single
 * choice is right for both "P10-P90 of a simulation" and "the range of three
 * planning scenarios". So there is deliberately no `confidence`, `sigma`,
 * `percentile` or `distribution` field here, and no scalar-σ shorthand on the
 * option: an author who wants an interval states its two bounds as data and
 * names what they mean.
 *
 * `origin` IS derived: it is the first category at which any band has non-zero
 * width, i.e. where the fan actually forks. That is a fact about the supplied
 * numbers, not an authored claim, so the engine reads it rather than accepting
 * it.
 */
export interface FanDerived {
  /** The central trajectory series id. */
  of: Id;
  /** First category id at which any band has non-zero width; null if none does. */
  origin: Id | null;
  method: 'declared-intervals';
  bands: {
    low: Id;
    high: Id;
    label: string;
    /** high − low per category, in plotted units; null where either bound is null. */
    widths: (number | null)[];
  }[];
}

/**
 * The bump receipt. Ranks are DERIVED here and never read from input; this
 * object is what lets a reader audit the derivation without re-measuring
 * pixels.
 *
 * `method` is 'competition' and is written out rather than assumed, because a
 * rank chart whose tie rule is undeclared is exactly the silent lie this
 * product exists to prevent. Standard competition ranking ("1224") means
 * rank = "number of entities strictly ahead, plus one", so tied entities SHARE
 * a rank and the next rank is skipped.
 *
 * Two alternatives were considered and refused:
 *  - dense ("1223"): with ties, "rank 3" would denote a different standing in
 *    different periods, so a line would move when nothing overtook anything;
 *  - fractional/average ("1, 2.5, 2.5, 4"): non-integer y positions imply a
 *    resolution the data does not have and break the one-row-per-rank reading
 *    of the axis.
 * Competition is also what league tables and leaderboards mean by "3rd", so
 * the chart matches the words the reader will speak.
 */
export interface BumpDerived {
  direction: 'higherIsBetter' | 'lowerIsBetter';
  method: 'competition';
  /** Largest rank assigned in any category (ties skip ranks, so this can exceed the entity count in no case, but participation gaps make it vary). */
  maxRank: number;
  /** Per entity, the rank in each category in category order; null where the entity has no value. */
  ranks: Record<Id, (number | null)[]>;
  /** One entry per tied GROUP (not per tied entity). */
  ties: { categoryId: Id; rank: number; seriesIds: Id[] }[];
  /** Non-null entity count per category — rank k means something different in a 12-entity period than in an 8-entity one. */
  participants: Record<Id, number>;
  /**
   * The precision the ranking cut was made at, as the format example the
   * exhibit prints its numbers with. Two values that render to the same string
   * are EQUAL for ranking and tie; the ranking never splits entities on a
   * difference the reader cannot see. See `sameToTheReader`.
   */
  comparedAt: string;
}

export interface LineDerived {
  /** The real values of points drawn at a clamp edge. */
  clipped?: ClipRecord[];
  /** Least-squares receipts; x is elapsed days or category positions, starting at the first displayed category. */
  trends?: LineTrend[];
  /** Computed shares moved from separate rounding to close a complete whole. */
  roundingAdjustments?: import('../../shareRounding').RoundingAdjustment[];
  /** Source and displayed identities for the live window. */
  liveWindow?: LiveSampling;
  /** The anomaly rule and what it flagged (options.anomaly), as column records it. */
  anomaly?: AnomalyDerived;
  /**
   * Last non-null PLOTTED value per data series. Under `variant: 'bump'` the
   * plotted quantity is the derived rank, so this field carries the last rank,
   * not the last metric value — the field keeps its meaning ("what was drawn"),
   * which is why it is stated here rather than silently changed.
   */
  endpoints: Record<Id, { categoryId: Id; value: number }>;
  /** Present only under `variant: 'bump'`; the full ranking receipt. */
  bump?: BumpDerived;
  /** Present only when `options.fan` resolves; the fan receipt. */
  fan?: FanDerived;
  /** Present only when a valid phase partition paints. */
  phases?: PhaseDerived;
  rebased?: true;
  /**
   * Effective right margin actually applied (authored margin widened by the
   * endpoint-label / right-indicator reserve). Engine callers that must
   * command exact plot edges (grid pass-2 alignment) rebase their request on
   * this, not on the margin they asked for.
   */
  rightInset: number;
  /** Effective left margin (widened by the indicator100 gutter reserve). */
  leftInset: number;
  ratioTier?: RatioTierGeometry;
  /** Receipt: absent only when the category tick row is not rendered. */
  tickBand?: TickBandDerived;
  /** Receipt for the endpoint-label strategy and its effective-pixel budget. */
  endpointLabelEconomy?: {
    strategy: EndpointLabelStrategy;
    maxGutterFraction: number;
    requiredGutter: number;
    appliedGutter: number;
    effectiveRequiredGutter: number;
    effectiveBudget: number;
    overflow: boolean;
  };
  /**
   * Near-zero group receipt: the series whose last value prints as zero. `mode: 'shared'`
   * means one joint end label, `'dropped'` means the group lost its labels and
   * `footnote` states the fact instead.
   */
  nearZeroTail?: NearZeroTail;
  /** Source-value variation that tells a crushed signal from a flat context line. */
  seriesValueStats: Record<Id, { range: number; mean: number; relativeRange: number }>;
  /** Marker that a sibling pair justifies its shared explicit y bounds; the space lint then skips its ink-envelope headroom check. */
  comparisonPinnedYDomain?: true;
}

/** After the solver: hidden target labels, the leader paths, the ratio tier. */
function settleLineLabels({ env, area, scene, plan, solved, occupied, warnings }: Omit<LineAssembly, 'annResult' | 'ratioTierResult' | 'lane'>): FinalizedRatioTier | undefined {
  for (const label of solved.placed) {
    if (!scene.targetLabelIds.has(label.id) || label.hidden !== 'collision') continue;
    warnings.push({
      code: 'target-label-hidden',
      severity: 'warn',
      message: `authored target label '${label.id}' could not be placed without a collision`,
      owner: label.owner,
      suggest: 'increase chart size, shorten the target label, or pin it to a free slot',
    });
  }
  for (const label of solved.placed) {
    if (label.hidden || !label.leader) continue;
    if (!plan.endpointLeaderAnchors.get(label.id)) continue;
    for (const [a, b] of leaderPieces(label.leader.d, 64)) occupied.claim({
      x: Math.min(a.x, b.x) - 0.5, y: Math.min(a.y, b.y) - 0.5,
      w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1,
    }, 'label', label.owner, 'endpointLeader');
  }
  const ratioTierResult = plan.ratioTierRequestState
    ? finalizeRatioTier(plan.ratioTierRequestState, solved.placed, occupied, env.theme, env.measure)
    : undefined;
  if (ratioTierResult) pushAll(scene.nodes, ratioTierResult.nodes);
  pushAll(warnings, ratioTierSpacingWarnings(area.ratioTier, solved.placed));
  return ratioTierResult;
}

/** Category spans shared by the annotation pass and its early reference-edge check. */
function lineCategoryBandResolver(domain: LineDomain, area: LineArea): (categoryId: Id) => CategoryBand | null {
  const { plot, xOf, categoryOrder: catIndex } = area;
  // Authored forecast category bands share the last actual point.
  const centred = categoryBandFromCenters(domain.cats.map((c) => c.id), plot, xOf, 'x');
  const splits = area.forecast.map((boundary) => ({ boundary, x: forecastBoundaryX(boundary, xOf, 'point') }));
  return (categoryId: Id): CategoryBand | null => {
    // A continuous axis: a band edge is an exact x, clipped to the plot.
    if (domain.x && area.xOfValue) {
      const x = domain.x.model.read(categoryId, 'options.annotations');
      return { x: Math.min(plot.x + plot.w, Math.max(plot.x, area.xOfValue(x))), w: 0 };
    }
    const band = centred(categoryId);
    const ci = catIndex.get(categoryId);
    if (!band || !('x' in band) || ci === undefined) return band;
    let left = band.x;
    let right = band.x + band.w;
    for (const { boundary, x } of splits) {
      if (ci === boundary.categoryIndex) left = x;
      if (ci === boundary.categoryIndex - 1) {
        right = x;
        left = Math.min(left, x);
      }
    }
    return { x: left, w: right - left };
  };
}

/** Phase 4: the annotation pass, anchored on the drawn points. */
function annotateLine({ env, domain, area, reserves, solveCtx }: LinePassHead, scene: LineMarkGeometry, occupied: OccupiedIndex, labelRequests?: LabelRequest[], printedLabels?: readonly PlacedLabel[]): AnnotatePassResult {
  const annotations = withoutEvents(reserves.annList);
  if (!annotations.length && !labelRequests?.length && isCachedTextMeasurer(env.measure)) return emptyAnnotatePass();
  const { options, cats, dataSeries, drawnSeries, refSeries, pv, rowOf, isStacked, cumTop, rebased, absOf, compositionInvalidAt } = domain;
  const { plot, y, xOf, categoryOrder: catIndex } = area;
  const unitFirst = (options as { [UNIT_FIRST]?: ReadonlyMap<Id, boolean> })[UNIT_FIRST];
  const anchorSeries = [...drawnSeries, ...refSeries.filter((s) => scene.nodes.some((node) => node.part === 'referenceLine' && node.owner.seriesId === s.id))];
  const anchorError = (ref: AnchorRef): string => {
    const norm = typeof ref === 'string' ? { categoryId: ref } : ref;
    const valid = `valid category ids: ${cats.map((c) => c.id).join(', ')}; valid series ids: ${anchorSeries.map((s) => s.id).join(', ')}`;
    if (!('categoryId' in norm)) return `line anchors need categoryId; ${valid}`;
    if (!catIndex.has(norm.categoryId)) return `unknown category '${norm.categoryId}'; ${valid}`;
    if (norm.seriesId && !anchorSeries.some((s) => s.id === norm.seriesId)) return `series '${norm.seriesId}' is not drawn; ${valid}`;
    return `no drawn value at category '${norm.categoryId}' for series '${norm.seriesId ?? drawnSeries[0]?.id}'; ${valid}`;
  };
  const resolveAnchor = (ref: AnchorRef): AnchorResolution | null => {
    const norm = typeof ref === 'string' ? { categoryId: ref, edge: 'total' as const } : ref;
    if (!('categoryId' in norm)) return null;
    const ci = catIndex.get(norm.categoryId);
    if (ci === undefined) return null;
    const c = cats[ci]!;
    // On a stack, a category anchor without a series reads every band, as column, bar, combo and mekko do.
    // The first band's value printed at the stack top read as the total.
    // A suppressed 100% category has no total. Directly authored shares have no amount to add, so their total is the plotted percent.
    // A missing component leaves the total unknown, as on mekko. A rebased stack prints an index, so it takes no series format.
    if (isStacked && !norm.seriesId && drawnSeries.length > 1) {
      if (compositionInvalidAt(ci)) return null;
      const top = drawnSeries[drawnSeries.length - 1]!;
      const amounts = drawnSeries.map(s => rebased ? pv[rowOf.get(s)!]![ci]! : absOf(s, ci));
      const sharesOnly = !rebased && drawnSeries.some((s, i) => amounts[i] === null && s.vals[ci]!.v !== null);
      const values = sharesOnly ? drawnSeries.map(s => pv[rowOf.get(s)!]![ci]!) : amounts;
      if (values.every(value => value === null)) return null;
      const value = values.reduce<number>((total, value) => total + (value ?? 0), 0);
      return {
        x: xOf(ci),
        y: y(cumTop[dataSeries.indexOf(top)]![ci]!),
        value,
        ...noTotal(true, !domain.incompleteStack.some(k => k.id === c.id)),
        ...(sharesOnly ? { pointValueText: domain.valueSpec.forSeries(top, top.vals[ci]?.format)(value), format: top.format } : { format: rebased ? undefined : top.format }),
        date: c.date, label: c.label ?? c.id,
        owner: { categoryId: c.id },
        lineAnchored: true,
      };
    }
    // default series for category-level anchors (cagr span, valueLine): first data series
    const s = norm.seriesId ? anchorSeries.find((x) => x.id === norm.seriesId) : drawnSeries[0];
    if (!s) return null;
    const di = dataSeries.indexOf(s);
    const v = pv[rowOf.get(s)!]![ci]!;
    if (v === null) return null;
    const py = isStacked && di >= 0 ? y(cumTop[di]![ci]!) : area.pointY(v);
    // Geometry is plotted units (percent under stacked100-area); the annotation VALUE
    // stays absolute. absOf === pvOf outside stacked100-area, and rebase100 is ignored under
    // stacked100-area, so under rebase100 the plotted index is the value.
    const value = rebased ? v : (absOf(s, ci) ?? v);
    // An annotation of the value alone still repeats a first value that prints its unit.
    const pointId = `point:${s.id}:${c.id}`;
    const withUnit = unitFirst?.has(pointId) ? (printedLabels ?? labelRequests)?.find((label) => label.id === pointId) : undefined;
    const markerRadius = scene.marks.series.find(entry => entry.seriesId === s.id)?.points.find(point => point.categoryId === c.id)?.markerRadius;
    return {
      x: xOf(ci),
      y: py,
      value,
      pointValueText: withUnit?.text ?? (rebased ? domain.fmt : domain.valueSpec.forSeries(s, s.vals[ci]?.format))(value),
      format: rebased ? undefined : s.format,
      date: c.date, label: c.label ?? c.id,
      owner: { categoryId: c.id, seriesId: s.id },
      // A category anchor reads the first drawn series, so it is named too.
      ...(dataSeries.length > 1 ? { series: { id: s.id, label: s.label } } : {}),
      lineAnchored: true,
      ...(markerRadius === undefined ? {} : { markerRadius }),
      ...(ci > 0 && pv[rowOf.get(s)!]!.findIndex((value) => value !== null) === ci ? { lineStart: true } : {}),
    };
  };
  const resolveCategoryBand = lineCategoryBandResolver(domain, area);
  // A one-period band on a continuous axis covers its period's slot: halfway to each drawn neighbour,
  // the same reach on the far side at the ends. An x no period is drawn at has no slot.
  const resolvePeriodSlot = (categoryId: Id): CategoryBand | null => {
    if (!domain.x || !area.xOfValue) return null;
    const shown = domain.x.shown;
    const at = shown.indexOf(domain.x.model.read(categoryId, 'options.annotations'));
    if (at < 0 || shown.length < 2) return null;
    const px = (i: number) => area.xOfValue!(shown[i]!);
    const x = px(at);
    const before = at > 0 ? (x - px(at - 1)) / 2 : (px(at + 1) - x) / 2;
    const after = at < shown.length - 1 ? (px(at + 1) - x) / 2 : before;
    const left = Math.max(plot.x, x - before);
    const right = Math.min(plot.x + plot.w, x + after);
    return right > left ? { x: left, w: right - left } : null;
  };
  // Use the data plot and the original subtraction for the header lane.
  // An equivalent addition can round an arm's last valid seat above its ceiling.
  const annPlot: Rect = {
    x: plot.x,
    y: area.forecastPlot.y - (area.topPad - 8 - area.axisTitleBand),
    w: plot.w,
    h: area.forecastPlot.h + (area.topPad - 8 - area.axisTitleBand),
  };
  const ceilingRects: Rect[] = area.axisTitle && area.axisShown
    ? [{ x: area.frame.plot.x, y: area.axisTitleY, w: area.axisTitle.width, h: area.axisTitle.height }]
    : [];
  return runAnnotatePass({
    target: domain.options.target,
    ...(annotations.some(({ kind }) => kind === 'valueLine') ? { labelEnd: env.size.width - labelEdgeAir(env.theme, domain.options, env.size.width, 0) } : {}),
    // Events belong to the event lane.
    annotations,
    resolve: resolveAnchor,
    anchorError,
    labelRequests,
    printedLabels,
    defaultSpan:
      cats.length >= 2 ? { from: cats[0]!.id, to: cats[cats.length - 1]!.id } : undefined,
    // A time axis reading's id is its ISO instant.
    ...(domain.x?.model.clock ? { elapsedYears: (from: AnchorResolution, to: AnchorResolution) => from.owner.categoryId === undefined || to.owner.categoryId === undefined ? undefined
      : zoneYearSpan(Date.parse(from.owner.categoryId), Date.parse(to.owner.categoryId), domain.x!.model.clock!) } : {}),
    occupied,
    plot: annPlot,
    laneCeiling: annPlot.y,
    bandCeiling: area.frame.plot.y,
    ceilingRects,
    theme: env.theme,
    measure: env.measure,
    format: options.format,
    locale: options.locale?.language,
    levelSpec: !rebased && percentLevels(dataSeries) ? { ...domain.valueSpec.percentSpec, suffix: '' } : rebased ? undefined : domain.valueSpec.spec,
    strings: options.strings,
    percentLevels: !rebased && percentLevels(dataSeries),
    sharesFormat: domain.variant === 'stacked100-area',
    valueLinePercentLevels: !rebased && (domain.variant === 'stacked100-area' || domain.options.unit === '%' || percentLevels(dataSeries)),
    solveCtx,
    yScale: y,
    meanValue: scene.meanValue,
    meanValueFor: scene.meanValueFor,
    meanSeries: (id) => domain.drawnSeries.length < 2 || (options as { [PLAIN_MEAN]?: true })[PLAIN_MEAN] ? undefined : (id === undefined ? domain.drawnSeries[0]! : domain.drawnSeries.find((s) => s.id === id))?.label,
    // A mean keeps every source period, and its label names them where the plot draws fewer.
    meanSpan: viewportMeanSpan(domain.population),
    ...categoryTargetFields(cats.map((c) => c.id), area.forecastPlot, xOf, 'x'),
    resolveCategoryBand,
    ...(domain.x ? { resolvePeriodSlot } : {}),
    partialCategories: partialIds(cats),
    // A key beside the plot takes the margin the bracket stands in.
    ...(env.isBump || cats.length === 0 || occupied.snapshot(undefined, true).some((claim) => claim.kind === 'legend' && claim.rect.x >= plot.x + plot.w) ? {} : { gapBracket: {
      engine: gapBracketEngine, categoryId: cats[cats.length - 1]!.id, spine: env.size.width - canvasMargin(env.theme, env.size.width).right, width: env.size.width,
      ...(options.gapFill ? { washed: options.gapFill.between } : {}),
      refused: (options as { [GAP_BRACKET_REFUSED]?: Id[] })[GAP_BRACKET_REFUSED],
      // Stacked ends sit at cumulative tops, so their distance is not the gap the number states.
      ...(isStacked ? { unavailable: 'the series are stacked, so the end points sit at cumulative tops and not at the values' } : {}),
    } }),
  });
}

/**
 * The value texts the records read where no label of their own states them:
 * the would-be texts of the points, and the value
 * one series' label draws for others (the first member of a near-zero group,
 * a tie's note or its kept value).
 */
function lineShownTexts(domain: LineDomain, reserves: LineReserves, plan: LineLabelPlan, labels: readonly PlacedLabel[], legend: LegendGeometry | undefined): { shown: ShownMark[]; wouldShow: DeferredShownMarks | undefined } {
  const visible = new Map(labels.filter((label) => label.hidden === undefined).map((label) => [String(label.id), label] as const));
  const shown: ShownMark[] = [];
  // A rebased chart plots an index; the record of a point holds its source value, which prints as its own set.
  if (domain.sourceFmt) for (const s of domain.drawnSeries) s.vals.forEach((val, ci) => {
    if (val.v !== null && domain.cats[ci]) shown.push({ owner: { seriesId: s.id, categoryId: domain.cats[ci]!.id }, shows: { value: domain.sourceFmt!(val.v) } });
  });
  const drawnFor = (labelId: Id, owners: readonly OwnerRef[], shows: ShownTexts | undefined) => {
    if (shows && visible.has(String(labelId))) for (const owner of owners) shown.push({ owner, shows, drawn: true });
  };
  // A near-zero group prints its one value at its first member's point (lastWithheld).
  const tail = reserves.endpoint.nearZeroTail;
  const [first, ...rest] = tail?.seriesIds ?? [];
  const ci = first === undefined ? undefined : domain.lastIdxOf.get(first);
  const category = ci === undefined ? undefined : domain.cats[ci];
  if (category) drawnFor(`point:${first}:${category.id}`, rest.map((seriesId) => ({ seriesId, categoryId: category.id })), visible.get(`point:${first}:${category.id}`)?.shows);
  for (const tie of plan.tieShows) drawnFor(tie.labelId, tie.owners, tie.shows);
  // The fallback key prints each series' last value after its name.
  for (const [seriesId, shows] of reserves.keyShows) {
    const last = domain.lastIdxOf.get(seriesId);
    if (last !== undefined && legend?.items.some((item) => item.id === seriesId)) shown.push({ owner: { seriesId, categoryId: domain.cats[last]!.id }, shows, drawn: true });
  }
  return { shown, wouldShow: plan.wouldShow.any ? new DeferredShownMarks(plan.wouldShow.all) : undefined };
}

/** The corridor rules and flag markers over the one drawn series (options.anomaly). */
function lineAnomalyMarks(theme: Theme, domain: LineDomain, anomaly: LineAnomaly, area: LineArea, text: LineText, scene: LineMarkGeometry, measure: TextMeasurer): ReturnType<typeof lineAnomalyFurniture> {
  const series = domain.drawnSeries.find((s) => s.id === anomaly.seriesId)!;
  const row = domain.pv[domain.rowOf.get(series)!]!;
  return lineAnomalyFurniture(theme, { strings: domain.options.strings,
    anomaly: anomaly.model, corridorShown: anomaly.corridorShown, statFmt: anomaly.statFmt, corridorFmt: anomaly.corridorFmt, fmt: domain.fmt,
    corridorPaint: columnCorridorPaint(domain.options.colorblindSafe), plot: area.forecastPlot, y: area.y, seriesId: series.id,
    // The rule numbers read in the right margin, which solveLineFrame reserves (anomalyRuleReserve).
    labelX: area.plot.x + area.plot.w + 4,
    points: domain.cats.flatMap((c, ci) => (row[ci] === null ? [] : [{ categoryId: c.id, x: area.xOf(ci), y: area.pointY(row[ci]!) }])),
    font: text.labelFont, measure, nodes: scene.nodes, claims: scene.claims,
  });
}

/** The derived receipts: live window, endpoints, bump, fan, phases, insets, ratio tier, tick band. */
function lineDerived(
  domain: LineDomain,
  area: LineArea,
  reserves: LineReserves,
  scene: LineMarkGeometry,
  ratioTierResult: FinalizedRatioTier | undefined,
): LineDerived {
  const { population, endpoints, bumpDerived, fan, rebased, drawnSeries, dLo, dHi } = domain;
  const { endpointLabelEconomy, nearZeroTail } = reserves.endpoint;
  const { catPlan } = area;
  const categoryFont = catPlan.font;
  const categoryTickMaxLines = catPlan.maxLines;
  const domainEpsilon = Math.max(Math.abs(dLo), Math.abs(dHi), 1) * 1e-9;
  return {
    ...(population?.sampling ? { liveWindow: population.sampling } : {}), endpoints,
    ...(domain.clamp ? { clipped: domain.clamp.records } : {}),
    ...(domain.trends.length ? { trends: domain.trends } : {}),
    ...(domain.roundingAdjustments ? { roundingAdjustments: domain.roundingAdjustments } : {}),
    ...(domain.anomaly ? { anomaly: anomalyReceipt(domain.anomaly.model) } : {}),
    ...(bumpDerived ? { bump: bumpDerived } : {}),
    ...(fan
      ? {
          fan: {
            of: fan.of.id,
            origin: fan.origin,
            method: 'declared-intervals' as const,
            bands: fan.bands.map((band) => ({
              low: band.low.id,
              high: band.high.id,
              label: band.label,
              // DISPLAY-side quantization, and relative: the receipt must
              // read the same in units and in millions (see sigRound).
              widths: band.widths.map((w) => sigRound(w)),
            })),
          },
        }
      : {}),
    ...(scene.phaseDerived ? { phases: scene.phaseDerived } : {}),
    ...(rebased ? { rebased: true as const } : {}),
    ...(endpointLabelEconomy ? { endpointLabelEconomy } : {}),
    ...(nearZeroTail ? { nearZeroTail } : {}),
    seriesValueStats: lineValueStats(drawnSeries, domainEpsilon, population?.values),
    rightInset: area.margin.right,
    // The EFFECTIVE plot inset, not the authored margin: grid's two-pass
    // alignment compensates from "the margin the child actually applied",
    // and that is the reserve-widened value the plot honours.
    // Start names stand between the margin and the plot, so a rank line reports the margin: it adds their column again.
    leftInset: (reserves.startReserve > 0 && area.leftMargin > reserves.indicatorLeftReserve ? Math.max(8, area.margin.left) : area.leftMargin) + area.categoryOverhang,
    ...(ratioTierResult ? { ratioTier: ratioTierResult.geometry } : {}),
    ...(area.showCategoryTickRow
      ? {
          tickBand: {
            reserved: area.categoryTickReserve,
            measuredLines: categoryTickMaxLines,
            lineHeight: categoryFont.size * 1.2,
            extra: catPlan.rowHeight - categoryTickMaxLines * categoryFont.size * 1.2,
            dateNumeric: catPlan.dateNumeric,
            position: 'below' as const,
          },
        }
      : {}),
  };
}

interface LineAssembly extends Pick<LinePassHead, 'env' | 'paints' | 'domain' | 'area' | 'text' | 'reserves' | 'scene' | 'plan' | 'warnings'> {
  solved: SolveResult;
  annResult: AnnotatePassResult;
  ratioTierResult: FinalizedRatioTier | undefined;
  occupied: OccupiedIndex;
  lane: EmittedLane | undefined;
}

/** Phase 5: every label into the scene, the x axis, the receipts and the accessible text. */
function assembleLineGeometry(input: LineAssembly): LineGeometry {
  const { env, domain, area, text, scene, plan, solved, annResult, warnings } = input;
  const { isBump } = env;
  const { options, cats, drawnSeries, variant } = domain;
  const { plot, xOf } = area;
  const { nodes, axes, marks } = scene;
  const allLabels: PlacedLabel[] = [...solved.placed, ...annResult.labels];
  const lineFocus = !isBump && !domain.isArea && variant === 'line' && env.anyHighlight && options.highlightMode !== 'fade';
  // An `abs` callout on a focus point restates that series' value, so it takes the series' face too.
  const focusAbs = new Map<string, Id>(lineFocus ? input.reserves.annList.flatMap((a, n) => {
    const at = a.kind === 'abs' && typeof a.at === 'object' && 'seriesId' in a.at ? a.at.seriesId : undefined;
    return at !== undefined && env.highlights.has(at) ? [[`annotation:${defaultAnnotationId(a, n)}`, at] as const] : [];
  }) : []);
  const focusSeriesOf = (label: PlacedLabel): Id | undefined => focusAbs.get(String(label.id)) ?? label.owner.seriesId;
  const focusOf = (label: PlacedLabel): boolean => {
    const id = focusSeriesOf(label);
    return lineFocus && id !== undefined && env.highlights.has(id) && drawnSeries.some(s => s.id === id);
  };
  const shared = new Set(input.reserves.endpoint.endLabels.filter(l => l.shared).map(l => l.id));
  const bumpStoryNames = bumpNamesMuted(env, options);
  for (const label of allLabels) {
    if (label.kind !== 'series' || shared.has(label.id)) continue;
    const index = drawnSeries.findIndex(s => s.id === label.owner.seriesId);
    if (index < 0) continue;
    // Under a highlight a story
    // name is bold in its line's ink, every other name the muted ink.
    const story = bumpStoryNames && env.highlights.has(label.owner.seriesId!);
    label.ink = bumpStoryNames && !story ? { token: 'inkMuted' } : seriesTextPaint(input.paints.keyPaint(drawnSeries[index]!, index));
    // A name the block stepped down to fit keeps its smaller size.
    label.font = { ...text.nameFont, ...(label.font && label.font.size < text.nameFont.size ? { size: label.font.size } : {}), ...(story || focusOf(label) ? { weight: emphasisWeight(env.theme) } : {}) };
  }
  // Under a grey highlight the focus series
  // prints its values bold in its own ink at every width, as its name.
  for (const label of allLabels) {
    if (label.kind === 'series' || !focusOf(label)) continue;
    if (label.kind !== 'point' && !focusAbs.has(String(label.id))) continue;
    const index = drawnSeries.findIndex(s => s.id === focusSeriesOf(label));
    label.ink = seriesTextPaint(input.paints.keyPaint(drawnSeries[index]!, index));
    label.font = { ...(label.font ?? text.labelFont), weight: emphasisWeight(env.theme) };
  }
  for (const label of allLabels) {
    if (label.kind !== 'point' || label.owner.categoryId === undefined || !env.pointHighlights.has(label.owner.categoryId)) continue;
    const index = drawnSeries.findIndex(series => series.id === label.owner.seriesId);
    const ci = cats.findIndex(category => category.id === label.owner.categoryId);
    if (index >= 0 && ci >= 0) label.ink = seriesTextPaint(input.paints.point(drawnSeries[index]!, index, ci));
  }
  // Label hierarchy: under a highlight the names and values of the other
  // series are secondary text, in their own line's text paint, so the focus series leads.
  const backdrop = (lineFocus || bumpStoryNames) ? secondaryFont(env.theme) : undefined;
  if (backdrop) for (const label of allLabels) {
    if ((label.kind !== 'series' && label.kind !== 'point') || shared.has(label.id)) continue;
    const id = label.owner.seriesId;
    const index = drawnSeries.findIndex(s => s.id === id);
    if (id === undefined || index < 0 || env.highlights.has(id)) continue;
    const font = label.font ?? text.labelFont;
    if (backdrop.size >= font.size) continue;
    if (label.kind === 'point' && 'token' in label.ink && label.ink.token === 'ink' && Object.keys(label.ink).length === 1) {
      label.ink = seriesTextPaint(input.paints.keyPaint(drawnSeries[index]!, index));
    }
    shrinkPlacedLabel(label, font, { ...font, size: backdrop.size });
  }
  spliceAnnotationNodes(nodes, annResult.nodes);
  const lane = input.lane;
  if (lane?.behind.length) {
    // Dotted event rules: behind the marks, above the gridlines.
    const lastGrid = nodes.map((node) => node.part).lastIndexOf('gridline');
    const firstMark = nodes.findIndex((node) => node.owner.seriesId !== undefined);
    const tail = nodes.splice(lastGrid >= 0 ? lastGrid + 1 : firstMark >= 0 ? firstMark : nodes.length);
    pushAll(nodes, lane.behind);
    pushAll(nodes, tail);
  }
  // An area fill covers the shadings behind it: they draw through it (fillShadings),
  // and a value on its own fill takes its ink against the mix it lies on.
  if (domain.isArea) {
    const lastFill = nodes.reduce((at, node, i) => (node.part === 'area' || node.part === 'forecastHatch' || node.part === 'areaSeparator' ? i : at), -1);
    if (lastFill >= 0) {
      const shaded = fillShadings(nodes, scene.rendered.areaOutlines, fillShadingKinds(withoutEvents(input.reserves.annList)), plot, strokeToken(env.theme, 'rule'), bandHatch(env.theme, options.hatchStrength));
      // A stacked band's edge (a page-colour line, or the stacked100 separator)
      // moves over the mixes, so the seams between bands stay as the page colour.
      const seams = domain.isStacked && shaded.nodes.length > 0 ? nodes.slice(0, lastFill + 1).filter((node) => (node.part === 'line' && node.owner.seriesId !== undefined) || node.part === 'areaSeparator') : [];
      nodes.splice(lastFill + 1, 0, ...shaded.nodes, ...seams);
      for (const seam of seams) nodes.splice(nodes.indexOf(seam), 1);
      regroundOnShadings(allLabels, shaded.grounds);
    }
  }
  emitForecastDividers(env.theme, area.forecast, xOf, area.forecastPlot, nodes, forecastDividerAt(domain));
  if (domain.isArea) backForecastAreaLabels(allLabels, drawnSeries, cats, plot, input.paints.areaFill, nodes);
  // A name seated on its line stands on a page-colour plate: a halo
  // follows the glyphs, so the line still showed in the letter gaps and
  // touched the name's ends.
  for (const label of allLabels) {
    if (label.kind === 'series' && label.halo && !label.hidden && label.slot.startsWith('inline:')) {
      label.plate = true;
      label.halo = false;
    }
  }
  const bandLabelIds = new Set(
    annResult.placed.filter((ann) => ann.kind === 'band').map((ann) => ann.labelId),
  );
  const { tickFont, labelFont } = text;
  const categoryFont = area.catPlan.font;
  const labelNodes = labelsToNodes(env.theme, allLabels, (l) =>
    plan.ratioTierRequestState?.fontByLabelId.get(l.id) ??
    (l.id.startsWith('forecast:') ? text.secondaryFont : bandLabelIds.has(l.id) || l.id.startsWith('tieLabel:')
      ? tickFont
      : l.kind === 'category'
        ? categoryFont
        : l.kind === 'annotation' || l.kind === 'valueLine'
          ? { ...labelFont, weight: emphasisWeight(env.theme) }
          : labelFont), nodes,
  );
  for (const end of input.reserves.endpoint.endLabels) {
    if (!end.valueText || end.shared || end.text === end.s.label || !end.text.endsWith(` ${end.valueText}`)) continue;
    const node = labelNodes.find(n => n.id === `label:${end.id}`);
    if (node?.t !== 'text') continue;
    const endWeight = lineFocus && env.highlights.has(end.s.id) ? emphasisWeight(env.theme) : labelFont.weight;
    if (node.lines.length === 1) node.runs = [
      { text: node.lines[0]!.slice(0, -end.valueText.length), weight: endWeight }, { text: end.valueText, weight: endWeight },
    ];
    else {
      const nameLines = node.lines.slice(0, -1);
      labelNodes.push({ ...node, id: `${node.id}:value`, y: node.y + nameLines.length * text.labelH,
        lines: [end.valueText], font: { ...node.font, weight: endWeight }, role: 'value' });
      node.lines = nameLines;
    }
  }
  // An early endpoint's gutter leader must not read as a data continuation.
  if (!domain.isArea) {
    const earlyEndLeaders = new Set(input.reserves.endpoint.endLabels
      .filter(label => label.ci < cats.length - 1).map(label => `leader:${label.id}`));
    for (const node of labelNodes) {
      if (node.t !== 'path' || node.part !== 'leader' || !plan.endpointLeaderAnchors.has(node.id.slice('leader:'.length))) continue;
      node.stroke = { token: 'leader' };
      if (earlyEndLeaders.has(node.id)) { node.stroke = { token: 'inkMuted' }; node.dash = dashToken(env.theme, 'dotted'); node.lineCap = 'round'; }
    }
  }
  pushAll(nodes, labelNodes);
  // The event lane draws its own text (styled header runs), after the labels.
  if (lane) pushAll(nodes, lane.nodes);
  axes.unshift({
    axis: 'x',
    baselineNodeId: scene.rendered.baselineId,
    ticks: cats.map((c, i) => ({
      at: c.id,
      pos: xOf(i),
      // A continuous axis labels its scale ticks, not its readings.
      labelId: plan.catLabelsShown && !area.xTicks ? `category:${c.id}` : undefined,
    })),
  });
  const variantName = isBump
    ? chartString(domain.options, 'bumpVariant')
    : variant === 'line' ? chartString(domain.options, 'lineName') : variant === 'area' ? chartString(domain.options, 'areaName2') : variant === 'stacked-area' ? chartString(domain.options, 'stackedArea') : chartString(domain.options, 'percentArea');
  const localizedName = !isBump && (variant === 'line' || variant === 'area') ? `${variantName}diagramm` : variantName;
  const lineShown = lineShownTexts(domain, input.reserves, plan, allLabels, area.frame.legend);
  if (lineShown.shown.length > 0) marks.shown = lineShown.shown;
  if (lineShown.wouldShow) marks.wouldShow = lineShown.wouldShow;
  // A trend's key prints its slope and r², never its intercept. Without its key entry no text prints either.
  const keyed = new Set(area.frame.legend?.items.map((item) => item.id));
  return withUnprintedClaims({
    type: 'line',
    size: env.size,
    plot,
    // The floor counts data height only, for an area as for a line: a header
    // or an annotation band above the data does not shrink the plot.
    ...(area.forecastPlot !== plot ? { [PLOT_FLOOR_RECT]: area.forecastPlot } : {}),
    scene: nodes,
    labels: lane ? [...allLabels, ...lane.labels] : allLabels,
    axes,
    annotations: lane ? [...annResult.placed, ...lane.placed] : annResult.placed,
    legend: area.frame.legend,
    frame: area.frame.frame,
    marks,
    derived: lineDerived(domain, area, input.reserves, scene, input.ratioTierResult),
    a11y: a11yDescription(domain.options, [`${variantName} chart`, localizedName], [
      structureCount('series', domain.drawnSeries.length, undefined, domain.options),
      structureCount('periods', cats.length, undefined, domain.options),
    ], {
      counts: [...(domain.anomaly?.model?.counts ?? []), structureCount('series', domain.drawnSeries.length, undefined, domain.options), structureCount('categories', domain.cats.length, undefined, domain.options),
        ...(domain.refSeries.length ? [structureCount('reference-series', domain.refSeries.length, chartString(domain.options, 'referenceSeriesCount', { v1: domain.refSeries.length }))] : []),
        ...(marks.targets ? [structureCount('markers', marks.targets.length, chartString(domain.options, 'targetMarkersCount', { v1: marks.targets.length, v2: marks.targets.length === 1 ? '' : 's' }))] : []),
        ...(marks.phases ? [structureCount('phases', marks.phases.length, chartString(domain.options, 'lifecyclePhasesCount', { v1: marks.phases.length }))] : []),
        ...(domain.bumpDerived?.ties.length ? [structureCount('groups', domain.bumpDerived.ties.length, chartString(domain.options, 'tiedGroupsCount', { v1: domain.bumpDerived.ties.length, v2: domain.bumpDerived.ties.length === 1 ? '' : 's' }))] : [])],
      titleCounts: [structureCount('periods', cats.length, undefined, domain.options)],
      ...(domain.rebaseCompact ? { compactNotes: [rebaseNotes(domain.rebaseSuppressed, options).join(' ')] } : {}),
    }),
    warnings,
    paintWarningRules: scene.paintWarningRules,
    debug: {
      occupied: input.occupied.snapshot(),
      decisions: [...solved.decisions, ...annResult.decisions],
    },
  }, domain.trends.flatMap((fit) => [`line:trend:${fit.id}:intercept`, ...(keyed.has(`trend:${fit.id}`) ? [] : [`line:trend:${fit.id}:slope`, `line:trend:${fit.id}:r2`])]));
}

/**
 * When the engine labels the extremes and a series loses one
 * of those values to a collision, the series keeps its first and last point
 * value only, instead of a scatter of survivors. Returns the requests for a
 * second solve, or undefined when no series lost a value. Authored cell
 * labels stay: they are instructions. 'all' asked for every value, so it
 * keeps every value that fits, and each lost one carries its own warning.
 */
function firstLastFallback(domain: LineDomain, requests: LabelRequest[], solved: SolveResult, warnings: LintWarning[]): LabelRequest[] | undefined {
  // The pass that keeps room for the peak and the low drops a value without a seat alone.
  if (domain.labelModes.values !== 'extremes' || pointRoomOf(domain.options)?.inner) return undefined;
  const catIndex = new Map(domain.cats.map((category, index) => [category.id, index] as const));
  const series = new Map(domain.drawnSeries.map((s) => [s.id, s] as const));
  const endsOf = (id: Id): (number | undefined)[] => {
    const row = domain.pv[domain.rowOf.get(series.get(id)!)!]!;
    const drawn = row.flatMap((v, ci) => (v === null ? [] : [ci]));
    return [drawn[0], drawn[drawn.length - 1]];
  };
  // A value lost after ownership limited its seats, or a lost first or last value, goes to the note:
  // the series keeps the max and min the fallback would drop, because the fallback is for crowding.
  const lost = new Set(solved.placed.filter((label) => label.kind === 'point' && label.hidden === 'collision'
    && !solved.ownershipLimited?.has(label.id) && label.owner.seriesId !== undefined && series.has(label.owner.seriesId)
    && !endsOf(label.owner.seriesId).includes(catIndex.get(label.owner.categoryId ?? '')))
    .map((label) => label.owner.seriesId as Id));
  if (lost.size === 0) return undefined;
  const ends = new Map([...lost].map((id) => [id, endsOf(id)] as const));
  for (const id of lost) {
    warnings.push({
      code: 'line-labels-first-last', severity: 'info', owner: { seriesId: id },
      message: `series '${id}' labels its first and last point only: a point value collided with another label, a line or a mark`,
      suggest: 'widen the chart, or label fewer points',
    });
  }
  return requests.map((request) => {
    const id = request.owner.seriesId;
    if (request.kind !== 'point' || id === undefined || !lost.has(id)) return request;
    const ci = catIndex.get(request.owner.categoryId ?? '');
    if (ci === undefined || ends.get(id)!.includes(ci)) return request;
    if (typeof series.get(id)!.vals[ci]?.labelOverride === 'string') return request;
    return { ...request, redundant: true, suppressedAs: 'density' as const };
  });
}

/** The event lane's axis: category centres, or on a continuous axis the x of any value. */
const laneAxis = (area: LineArea, plot: Rect) =>
  area.xOfValue ? { x: area.xOfValue, step: area.step, plot, continuous: true } : { x: area.xOf, step: area.step, plot };

export function layoutLine(
  data: LineChartData,
  authoredOptions: import('../../types/options').LineOptions = {},
): LineGeometry {
  const check = (authoredOptions as LineOptions & { [GRID_LINE_KEY_TRIAL]?: GridLineKeyTrial })[GRID_LINE_KEY_TRIAL];
  if (!check) {
    const { times } = marginAir;
    const geometry = drawTexts(data, authoredOptions);
    return marginAir.times === times ? Object.assign(geometry, { [SAME_EDGE_AIR]: true }) : geometry;
  }
  const key: { geometry?: LineGeometry } = {};
  const geometry = drawTexts(data, authoredOptions, key);
  check.calls++;
  if (key.geometry !== geometry) check.same = false;
  return geometry;
}

/**
 * A computed mean names its series, and `valueLabels: 'all'` prints more than its thinned row, only where that
 * costs no annotation and no series its text. Where one finds no seat, the mean prints without the name,
 * and the values past the thinned row take the seats that the texts leave.
 */
function drawTexts(data: LineChartData, options: import('../../types/options').LineOptions, gridKey?: { geometry?: Geometry<LineMarks, LineDerived> }): Geometry<LineMarks, LineDerived> {
  let [now, at] = [drawNamed(data, options, gridKey), options];
  const plain = plainMean(data, options), last = VALUES_LAST in now;
  for (const change of plain ? last ? [plain, lastValues, { ...plain, ...lastValues }] : [plain] : last ? [lastValues] : []) {
    if (!now.labels.some((label) => label.hidden === 'collision' && (label.kind === 'series' || label.owner.annotationId !== undefined))) break;
    const nextOptions = { ...options, ...change } as typeof options;
    const next = drawNamed(data, nextOptions);
    if (gains(wholeLabels(now, true, true), wholeLabels(next, true, true))) [now, at] = [next, nextOptions];
  }
  return withoutAxisValues(withFirstUnits(data, at, now));
}

/** Internal: an area's first values by label id, and whether the value axis prints the same number at the same height (firstValues). */
const FIRST_VALUES = Symbol('firstValues');
const firstValuesOf = (geometry: LineGeometry) => (geometry as { [FIRST_VALUES]?: ReadonlyMap<Id, boolean> })[FIRST_VALUES] ?? new Map<Id, boolean>();

/** An area's first values. A value the author asks for (valueLabels, labels.point, its own label, a pin, a move or an annotation that prints in it) is never the axis's. */
function firstValues({ options, drawnSeries, cats, pv, rowOf, lastIdxOf }: LineDomain, { axes, labels }: LineGeometry): Map<Id, boolean> {
  const ticks = axes.flatMap((axis) => axis.axis === 'y' ? axis.ticks.filter((tick) => tick.labelId).map((tick) => Number(tick.at)) : []);
  const asked = options.valueLabels !== undefined || Boolean(options.labels && options.labels.point);
  return new Map(drawnSeries.flatMap((s) => {
    const row = pv[rowOf.get(s)!]!;
    const ci = row.findIndex((value) => value !== null);
    if (ci < 0 || ci === lastIdxOf.get(s.id)) return [];
    const [id, value] = [`point:${s.id}:${cats[ci]!.id}`, row[ci]!];
    return [[id, !asked && s.vals[ci]!.labelOverride === undefined && !options.labelPlacements?.[id] && !options.labelOffsets?.[id]
      && !labels.some((label) => label.printedIn === id) && ticks.some((tick) => Math.abs(tick - value) <= 1e-12 * Math.abs(value))] as const];
  }));
}

/** Each first value of an area prints the unit as its last value does, where that costs no other label its seat or its words and the chart no unit line. */
function withFirstUnits(data: LineChartData, options: import('../../types/options').LineOptions, now: LineGeometry): LineGeometry {
  const firsts = firstValuesOf(now);
  const bare = now.labels.flatMap((label) => !label.hidden && firsts.get(label.id) === false ? [label.id] : []);
  if (bare.length === 0 || !endUnitSuffix(options as LineOptions, false) || panelTypeClass(options) === undefined && unitMissing(options as Record<string, unknown>, now)) return now;
  const withUnit = (units: ReadonlyMap<Id, boolean>): LineGeometry | undefined => {
    const next = drawNamed(data, { ...options, [UNIT_FIRST]: units } as typeof options);
    const [prints, texts] = [wholeLabels(next, true), new Map(next.labels.map((label) => [label.id, label.text]))];
    return [...wholeLabels(now, true)].every((id) => prints.has(id)) && now.labels.every((label) => label.hidden || units.has(label.id) || texts.get(label.id) === label.text) ? next : undefined;
  };
  const all = withUnit(new Map(bare.map((id) => [id, false])));
  if (all) return all;
  // One value without room for its unit takes it from no other: each tries its seats at the point, then those a step off it.
  let [drawn, units] = [now, new Map<Id, boolean>()];
  for (const id of bare) for (const steps of bare.length > 1 ? [false, true] : [true]) {
    const tried = new Map(units).set(id, steps);
    const next = units.has(id) ? undefined : withUnit(tried);
    if (next) [drawn, units] = [next, tried];
  }
  return drawn;
}

/** Takes an area's first value off the chart where the value axis prints the same number at the same height; every other text keeps its seat. */
function withoutAxisValues(geometry: LineGeometry): LineGeometry {
  const firsts = firstValuesOf(geometry);
  const taken = geometry.labels.filter((label) => label.hidden !== 'redundant' && firsts.get(label.id));
  if (taken.length === 0) return geometry;
  for (const label of taken) {
    label.hidden = 'redundant';
    delete label.leader;
    delete label.nodeId;
    const decision = geometry.debug?.decisions.find((entry) => entry.labelId === label.id);
    if (decision) { decision.chose = 'hidden'; decision.reason = 'printed on the value axis'; }
  }
  const ids = new Set(taken.map((label) => label.id));
  geometry.warnings = geometry.warnings.filter((warning) => warning.code !== 'label-hidden' || !ids.has(String(warning.detail?.labelId)));
  const nodes = new Set(taken.flatMap(({ id }) => ['label', 'leader', 'plate', 'label-backing'].map((part) => `${part}:${id}`)));
  geometry.scene = geometry.scene.filter((node) => !nodes.has(node.id));
  return geometry;
}

type LineGeometry = Geometry<LineMarks, LineDerived>;
type GridKeyTrial = { geometry?: LineGeometry };

/** The passes of one drawing. */
interface LineDraw {
  data: LineChartData;
  /** LineArea.movedBy of every pass since the last top-level one. */
  moved: LineArea['movedBy'][];
  movedBy: Map<LineGeometry, LineArea['movedBy'][]>;
  initial?: { options: LineOptions; air: number };
  firstLoss?: { movedBy: LineArea['movedBy']; air: number };
  /** In some pass the seats that a name's own line crosses would move a label in their turn: only then is the drawing with them another one. */
  turned?: boolean;
  prepared?: { domain: LineDomain; warnings: LintWarning[] };
  /** The first pass found more values than fit, so the drawing started again with its value axis. */
  scaled?: boolean;
}

const withValueAxis = (options: LineOptions): LineOptions => ({ ...options, valueAxis: { ...options.valueAxis, show: true } });

/** Where the end names replace the key, the plot takes the key's row and an automatic height stays as it was with the key. */
function heldHeight(now: LineGeometry, next: typeof now): typeof now {
  const held = plotForFloor(now);
  return now.legend && held.h < plotForFloor(next).h ? Object.assign(next, { [PLOT_FLOOR_RECT]: held }) : next;
}

/** An inline name that keeps off its own line, or end names kept off the key, may not cost another label its seat. */
function drawNamed(data: LineChartData, options: import('../../types/options').LineOptions, gridKey?: GridKeyTrial): LineGeometry {
  const draw: LineDraw = { data, moved: [], movedBy: new Map() };
  const geometry = drawLine(draw, options, gridKey);
  if (KEY_FIRST in geometry) {
    const keyed = drawLine(draw, { ...options, [KEY_FIRST]: true } as typeof options, gridKey);
    const printed = wholeLabels(geometry, true);
    if ([...wholeLabels(keyed, true)].some((id) => !printed.has(id))) return keyed;
    return panelTypeClass(options) === undefined ? heldHeight(keyed, geometry) : geometry;
  }
  if (!draw.turned || !geometry.legend && !geometry.labels.some((label) => label.hidden && label.kind !== 'category')) return geometry;
  const inTurn = drawLine(draw, { ...options, [CROSSED_IN_TURN]: true } as typeof options);
  return missesLabel(inTurn.labels, geometry.labels) ? inTurn : geometry;
}

function drawLine(draw: LineDraw, authoredOptions: import('../../types/options').LineOptions, gridKey?: GridKeyTrial): LineGeometry {
  /** One drawing of the line, and what its passes say about more room for its values. */
  const layoutWith = (options: LineOptions, key?: GridKeyTrial): LineGeometry => {
    draw.moved = [];
    const geometry = layoutLinePass(draw, options, key);
    draw.movedBy.set(geometry, draw.moved);
    return geometry;
  };
  // The continuous-axis domain resolves numeric x anchors before the annotation pass reads category ids.
  let options = withLocaleStrings(authoredOptions as LineOptions);
  const { times: before } = marginAir;
  draw.scaled = false;
  draw.initial ??= { options, air: before };
  const miss = KEY_FIRST in options && draw.firstLoss;
  if (miss) marginAir.times += miss.air;
  let geometry = layoutWith(miss ? namedInKey(options) : options, gridKey);
  if (miss) draw.moved.unshift(miss.movedBy);
  if (draw.scaled) options = withValueAxis(options);
  const env = resolveLineEnv(options, []);
  const plain = shorterMeans(draw.data, options, geometry);
  if (plain) geometry = layoutWith(options = { ...options, ...plain });
  /** The line with its own air to the edge everywhere (OWN_EDGE_AIR), where it is one of the drawings below. */
  let own: { options: LineOptions; geometry: LineGeometry } | undefined;
  // Labels right of the plot end at the frame margin and narrow it. Where a point value or a callout has no seat beside its point then,
  // the end names, the anomaly values and the last value keep their own air to the canvas edge.
  if (!keepsRightMargin(options)) {
    // A label without a seat counts first, then one that moved off its point on a leader. One value at a line's end outweighs the inner
    // values that 'all' seats one by one.
    const lost = (of: typeof geometry) => of.labels.reduce((sum, label) => label.kind !== 'point' && label.kind !== 'annotation' ? sum
      : sum + (label.hidden === 'collision' ? 100 * (options.valueLabels === 'all' && label.priority >= PRIORITY.endpoint ? of.labels.length : 1)
        : label.hidden === undefined && label.leader ? 1 : 0), 0);
    const relaid = (change: object, keep: (next: typeof geometry) => boolean) => {
      const nextOptions = { ...options, ...change } as LineOptions, { times } = marginAir;
      const next = layoutWith(nextOptions);
      if (OWN_END_AIR in change && marginAir.times === times) own = { options: nextOptions, geometry: next };
      if (keep(next)) [options, geometry] = [nextOptions, next];
    };
    const besidePlot = options.anomaly !== undefined || (lineLabelModes(options, options.variant ?? 'line', geometry.marks.series.length).series === 'end'
      && geometry.labels.some((label) => label.kind === 'series' && label.hidden === undefined));
    if (besidePlot && !(ONE_FORM in options) && lost(geometry) > 0) {
      relaid({ [OWN_END_AIR]: true }, (next) => lost(next) < lost(geometry));
    }
    const { theme, size } = env;
    const right = canvasMargin(theme, size.width).right;
    let past = -Infinity;
    for (const label of geometry.labels) if (label.kind === 'point' && !label.hidden) past = Math.max(past, label.rect.x + label.rect.w - size.width + right);
    const { times } = marginAir;
    if (times === before) own = { options, geometry };
    if (past > 1) relaid({ [END_VALUE_ROOM]: Math.ceil(past) }, (next) => {
      const keep = lost(next) <= lost(geometry);
      marginAir.times = keep ? times + 1 : times;
      return keep;
    });
  }
  const drawn = withRooms(draw, env, options, geometry, layoutWith);
  // Where the line with its own air prints no label that this one misses, the frame margin costs nothing.
  // A search for the height asks for that line only at its end, so here it draws no pass.
  if (own && marginAir.times !== before && options.variant !== 'area' && !draw.turned && !(KEY_FIRST in own.geometry) && !(KEY_FIRST in drawn)
    && !own.geometry.labels.some(({ hidden, kind }) => hidden && kind !== 'point' && kind !== 'category')) {
    const { times } = marginAir;
    try {
      const bare = withRooms(draw, env, own.options, own.geometry, heightIsFixed(options) ? layoutWith : () => { throw own; });
      marginAir.times = marginAir.times === times && !missesLabel(bare.labels, drawn.labels, ({ hidden, kind }) => !hidden && kind !== 'category') ? before : times;
    } catch (error) {
      if (error !== own) throw error;
    }
  }
  return drawn;
}

const heightIsFixed = (options: LineOptions): boolean => (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height ?? !heightOmitted(options.size);

/** The passes that a drawing asks for: room for its brackets, reference lines and bands, a scale for hidden values, and room for more labels. */
function withRooms(draw: LineDraw, env: LineEnv, options: LineOptions, geometry: LineGeometry, layoutWith: (options: LineOptions) => LineGeometry): LineGeometry {
  const redraw = (change: object) => { geometry = layoutWith(options = { ...options, ...change } as LineOptions); };
  // A gap bracket stands right of the labels at the line ends: a pass that
  // found its column short of them is laid out once more with that much margin.
  const widenForBracket = () => {
    const bracketNeed = Math.ceil((geometry as { [GAP_BRACKET_RESERVE]?: number })[GAP_BRACKET_RESERVE] ?? 0);
    if (bracketNeed > 0) redraw({ [GAP_BRACKET_RESERVE]: bracketNeed });
  };
  widenForBracket();
  // A bracket whose number found no seat even so is refused: that pass draws
  // its label at the anchor (gap-bracket-unavailable) without the margin.
  const refused = (geometry as { [GAP_BRACKET_REFUSED]?: Id[] })[GAP_BRACKET_REFUSED];
  if (refused) {
    redraw({ [GAP_BRACKET_RESERVE]: 0, [GAP_BRACKET_REFUSED]: refused });
    widenForBracket();
  }
  // a right valueLine label with no seat gets the margin it needs.
  // Measured in the bold label font the valueLine text is drawn in.
  const plain = shorterMeans(draw.data, options, geometry);
  if (plain) redraw(plain);
  const labelFont = { family: env.theme.type.family, ...env.theme.type.label, weight: emphasisWeight(env.theme) };
  const valueLineReserve = !geometry.labels.some((label) => label.kind === 'valueLine') ? 0 : hiddenValueLineReserve(geometry.labels, (text) => env.measure(text, labelFont).width, env.size.width, labelEdgeAir(env.theme, options, env.size.width, 4));
  if (valueLineReserve > 0) redraw({ [VALUE_LINE_RESERVE]: valueLineReserve });
  let seated = (options as { [BAND_PAD]?: number })[BAND_PAD] ?? 0;
  for (let step = 0; step < 2; step++) {
    const bandNeed = Math.ceil((geometry as { [BAND_PAD]?: number })[BAND_PAD] ?? 0);
    if (bandNeed <= 0) break;
    redraw({ [BAND_PAD]: seated += bandNeed });
  }
  const [before, unpadded] = [geometry, options];
  geometry = withBracketRoom(geometry, (pad) => layoutWith(options = { ...unpadded, [BAND_PAD]: seated + pad } as LineOptions));
  if (geometry === before) options = unpadded;
  // a rank value with no free seat at a point its name stands at
  // reads in that name, "Name · 19%"; the wider name is laid out again.
  // A value the note line already names stays there.
  if (options.variant === 'bump') {
    const named = new Set(geometry.labels.filter((label) => label.kind === 'series').map((label) => `${label.owner.seriesId}:${label.owner.categoryId}`));
    // Since the solver thins a computed row as density, a crowded value drops as density too; 'minimal' asks for that thinning.
    const lost = (label: PlacedLabel) => label.hidden === 'collision' || (label.hidden === 'density' && options.labelDensity !== 'minimal');
    const folded = new Map(geometry.labels.filter((label) => label.kind === 'point' && lost(label) &&
      named.has(`${label.owner.seriesId}:${label.owner.categoryId}`)).map((label) => [label.id, label.text]));
    if (folded.size === 0) return geometry;
    const fold = (values: Map<Id, string>) => layoutWith({ ...options, [BUMP_FOLDED]: values } as LineOptions);
    const refolded = fold(folded);
    // At automatic height a fold only makes the chart taller. At a fixed height it may not turn
    // a drawing into a refusal: a name the value wraps gives that value back to the note line,
    // and if the floor still passes the height, no value folds.
    const floor = (g: LineGeometry) => Math.max(g.frame.minHeight ?? 0, plotFloorOf(g.frame));
    const height = geometry.size.height;
    if (!heightIsFixed(options) || floor(refolded) <= height || floor(geometry) > height) return refolded;
    const lines = new Map(geometry.labels.map((label) => [label.id, label.lines.length]));
    const before = folded.size;
    for (const label of refolded.labels) {
      if (label.kind === 'series' && label.lines.length > (lines.get(label.id) ?? 1)) folded.delete(`point:${label.owner.seriesId}:${label.owner.categoryId}`);
    }
    if (folded.size === before || folded.size === 0) return geometry;
    const partial = fold(folded);
    return floor(partial) <= height ? partial : geometry;
  }
  // A chart that hides some of its point values and draws no
  // scale of three ticks leaves those values unreadable, so it is laid out
  // again with its value axis. An authored valueAxis.show keeps its word.
  const ticks = geometry.axes.find((axis) => axis.axis === 'y')?.ticks.filter((tick) => tick.labelId).length ?? 0;
  // A value the note line names is taken off the chart after this pass (markNotedLabels): it counts as hidden.
  const hidden = geometry.labels.some((label) => label.kind === 'point' && label.hidden && label.owner.seriesId !== undefined);
  if (options.valueAxis?.show === undefined && ticks < 3 && hidden) redraw(withValueAxis(options));
  // A card that only lends its height shows no labels.
  if (ONE_FORM in options) return geometry;
  return withLabelRoom(options, geometry, layoutWith, (now, asked) => draw.movedBy.get(now)!.some((moves) => moves(asked)));
}

/** Each room stands only where it prints more and costs no label. */
function withLabelRoom(options: LineOptions, geometry: LineGeometry, layoutWith: (options: LineOptions) => LineGeometry, moves: (now: LineGeometry, asked: PointRoom) => boolean): LineGeometry {
  let [now, at] = [geometry, options];
  const more = (change: object, keyNames = false) => {
    const nextOptions = { ...at, ...change } as LineOptions;
    const next = printsMore(now, layoutWith(nextOptions), keyNames);
    if (next === now) return;
    if (panelTypeClass(options) === undefined) heldHeight(now, next);
    if (KEY_FIRST in now) Object.assign(next, { [KEY_FIRST]: true });
    [now, at] = [next, nextOptions];
  };
  const ids = () => new Set(now.labels.filter(label => label.kind === 'point' && label.hidden).map(label => label.id));
  let hidden = ids();
  if (hidden.size && (options.valueLabels === 'extremes' || options.valueLabels === 'all')) {
    const inner = now.marks.series.some(({ seriesId, points }) => {
      const ys = points.map(point => point.y), top = minOf(ys), bottom = maxOf(ys);
      return points.some(p => (p.y === top || p.y === bottom) && hidden.has(`point:${seriesId}:${p.categoryId}`));
    });
    if (inner && (options.valueLabels === 'extremes' || moves(now, { inner: true }))) more({ [POINT_ROOM]: { inner: true } });
    if (geometry !== now) hidden = ids();
  }
  if (hidden.size) {
    const ends = new Set(now.marks.series.flatMap(({ seriesId, points }) => points.length ? [points[0]!, points.at(-1)!]
      .map(p => `point:${seriesId}:${p.categoryId}`).filter(id => hidden.has(id)) : []));
    if (ends.size && moves(now, { ends })) more({ [POINT_ROOM]: { ...pointRoomOf(at), ends } }, true);
  }
  if (now.labels.some((label) => label.hidden && label.id.startsWith('target-label:'))) more({ [GOAL_SEATS]: true });
  return now;
}

/** The labels a drawing prints whole; `keyNames` counts a name in the key as the name at its line. */
function wholeLabels(of: LineGeometry, keyNames: boolean, textsOnly = false): Set<Id> {
  const ids = new Set<Id>();
  for (const label of of.labels) {
    if (!label.hidden && !label.title && label.kind !== 'tick' && !(textsOnly && /^(point|category):/.test(label.id))) ids.add(label.id);
  }
  if (keyNames && of.legend) for (const item of of.legend.items) ids.add('series:' + item.id);
  return ids;
}

const gains = (before: Set<Id>, after: Set<Id>) => after.size > before.size && [...before].every(id => after.has(id));

/** The next drawing where it prints more labels and costs none, else the one drawn now. */
function printsMore(now: LineGeometry, next: typeof now, keyNames: boolean): typeof now {
  const [printed, prints] = [wholeLabels(now, keyNames), wholeLabels(next, keyNames)];
  if (!gains(printed, prints)) return now;
  // The height searches count a new label as hidden, so an automatic height stays as it was.
  for (const label of next.labels) if (prints.has(label.id) && !printed.has(label.id)) Object.assign(label, { [DIGIT_SEAT]: { noted: label.id.startsWith('target-label:'), hidden: true, lineH: label.rect.h } } satisfies DigitSeated);
  return next;
}

function inlineFallbackApplies(options: LineOptions, domain: LineDomain, env: LineEnv): boolean {
  const legend = typeof options.legend === 'object' ? options.legend.position : options.legend;
  return domain.variant === 'line' && !env.isBump && !domain.fan
    && env.size.width <= INLINE_FALLBACK_MAX_WIDTH && domain.drawnSeries.length >= 2 && domain.drawnSeries.length <= 5
    && options.seriesLabels === undefined && options.labels !== false && options.labels?.series === undefined
    && legend === undefined
    && (options as { [INLINE_FALLBACK]?: boolean })[INLINE_FALLBACK] !== true && !usesEndLabelKey(options);
}

/** The end names did not fit: name the lines inline where that applies, else in the key. */
function endNameFallback(draw: LineDraw, options: LineOptions, domain: LineDomain, env: LineEnv, gridKey?: GridKeyTrial, economy?: EndpointLabelStrategy): LineGeometry {
  if (inlineFallbackApplies(options, domain, env)) {
    const geometry = layoutLinePass(draw, { ...options, seriesLabels: 'inline', [INLINE_FALLBACK]: true } as LineOptions);
    // Forcing the grid key takes the same inline path. If inline fails, the line selects its own key.
    if (gridKey && economy && domain.labelModes.series === 'end') gridKey.geometry = geometry;
    return geometry;
  }
  return layoutLinePass(draw, namedInKey(options));
}

/** The options of the pass whose key names the lines: inline names that failed are dropped. */
function namedInKey(options: LineOptions, how: true | 'inline' | 'range' = true): LineOptions {
  const keyed = { ...options, [INLINE_FALLBACK]: false, [END_LABEL_KEY]: how } as LineOptions;
  if (how === 'inline' || usesInlineFallback(options)) delete keyed.seriesLabels;
  return keyed;
}

/** Internal: a computed mean does not name the series it reads. */
const PLAIN_MEAN = Symbol('plainMean');

/** Internal: the values past the thinned row of 'all' take their seats after every other text. On a drawing: they took them first. */
const VALUES_LAST = Symbol('valuesLast');
const lastValues = { [VALUES_LAST]: true };
const plainMean = (data: LineChartData, options: import('../../types/options').LineOptions) => data.series.length > 1 && options.annotations?.some(a =>
  a.kind === 'valueLine' && a.label === undefined && typeof a.value !== 'number') && { [PLAIN_MEAN]: true };
/** A computed mean names its series only where that costs no annotation its seat; otherwise it prints as short as it can. */
const shorterMeans = (data: LineChartData, options: LineOptions, geometry: LineGeometry) => !(PLAIN_MEAN in options)
  && geometry.labels.some(label => label.hidden === 'collision' && label.owner.annotationId !== undefined) && plainMean(data, options);

/** Internal: solve the diff labels before the chart labels. */
const DIFF_FIRST = Symbol('diffFirst');

/** Stops the labels of a pass at the first name without a seat: another form then names the lines. */
const NAME_LOST = Symbol('nameLost');

/** A pass that stopped at its labels: these values at the line ends found no seat. */
interface LostEnds { lost: Id[]; movedBy: LineArea['movedBy'] }

function layoutLinePass(draw: LineDraw, options: LineOptions, gridKey?: GridKeyTrial): LineGeometry {
  return seatedPass(draw, options, drawLinePass(draw, options, gridKey));
}

const seatedPass = (draw: LineDraw, options: LineOptions, drawn: LineGeometry | LostEnds): LineGeometry =>
  'lost' in drawn ? seatLostEnds(draw, options, drawn) : drawn;

/** The names stay at the line ends where room inside the plot seats every lost value. Else the key names all lines, with their last values. */
function seatLostEnds(draw: LineDraw, options: LineOptions, at: LostEnds): LineGeometry {
  const keyed = (from: LineOptions) => layoutLinePass(draw, namedInKey(from));
  const room = pointRoomOf(options);
  if (KEY_FIRST in options || at.lost.every((id) => room?.ends?.has(id))) return keyed(options);
  const ends = new Set([...room?.ends ?? [], ...at.lost]);
  const roomy = { ...options, [POINT_ROOM]: { ...room, ends } } as LineOptions;
  const next = at.movedBy({ ends }) ? drawLinePass(draw, roomy) : at;
  let seated: LineGeometry;
  let named: LineGeometry | undefined;
  if (!('lost' in next)) seated = next;
  else if (next.lost.some((id) => !ends.has(id))) seated = seatLostEnds(draw, roomy, next);
  else {
    named = keyed(options);
    // A value the key prints has no seat of its own, whatever the room.
    if (at.lost.some((id) => named!.labels.every((label) => label.id !== id || label.hidden === 'redundant'))) return named;
    seated = keyed(roomy);
  }
  return at.lost.every((id) => seated.labels.some((label) => label.id === id && !label.hidden)) ? Object.assign(seated, { [KEY_FIRST]: true }) : named ?? keyed(options);
}

function drawLinePass(draw: LineDraw, options: LineOptions, gridKey?: GridKeyTrial): LineGeometry | LostEnds {
  const warnings: LintWarning[] = [];
  const legend = typeof options.legend === 'object' ? options.legend.position : options.legend;
  const legendNone = legend === 'none';
  // A key in place of the author's series names keeps the chart readable but warns; in place of the default names it informs.
  const replaced = (options as { [END_LABEL_KEY]?: true | 'inline' })[END_LABEL_KEY] === 'inline' ? 'inline'
    : options.seriesLabels === 'end' || options.seriesLabels === 'inline' ? options.seriesLabels : undefined;
  const rangeKey = (options as { [END_LABEL_KEY]?: true | 'inline' | 'range' })[END_LABEL_KEY] === 'range';
  if (rangeKey && !legendNone) warnings.push({ code: 'line-end-label-key', severity: 'info',
    message: 'The range continues the fan past its last reading, so the key carries the last values of the centre line and the outer band.' });
  else if (usesEndLabelKey(options) && !legendNone) warnings.push(replaced ? { code: 'line-end-label-key', severity: 'warn',
    message: `seriesLabels: '${replaced}' was overridden: the ${replaced === 'end' ? 'end' : 'inline'} names do not fit, so a key ordered by latest value names the lines`,
    suggest: "shorten the series labels or widen the chart so the names fit, or set seriesLabels: 'key'" } : { code: 'line-end-label-key', severity: 'info',
    message: 'End labels use a key ordered by latest value because they cannot fit within three label line heights of their endpoints.' });
  if (usesEndLabelKey(options) && legendNone) warnings.push({ code: 'legend-none-overridden', severity: 'warn',
    message: `legend: 'none'${replaced ? ` and seriesLabels: '${replaced}' were` : ' was'} overridden: the ${replaced === 'inline' ? 'inline' : 'end'} names do not fit beside the plot, so a key row names the lines`,
    suggest: "shorten the series labels or give the chart more room. To use a key, set seriesLabels: 'none' and legend: 'top'; point values can still need more room.",
    field: ['options', 'legend'] });
  const env = resolveLineEnv(options, warnings);
  // Within a drawing only the name mode and axis can change the domain.
  const held = draw.prepared, old = held?.domain.options;
  let domain: LineDomain;
  if (held && old!.seriesLabels === options.seriesLabels && old!.valueAxis === options.valueAxis) {
    domain = { ...held.domain, options };
    pushAll(warnings, held.warnings);
  } else {
    const start = warnings.length;
    domain = resolveLineDomain(draw.data, options, env, warnings);
    if (!held && env.measure === defaultMeasurer && domain.options === options && !domain.shareNotes.length) {
      draw.prepared = { domain: { ...domain }, warnings: warnings.slice(start) };
    }
  }
  // A reference does not add a data line, but every series id keeps its series meaning.
  if (domain.variant === 'line' && !env.isBump && !domain.fan && domain.dataSeries.length === 1) {
    const row = domain.pv[domain.rowOf.get(domain.dataSeries[0]!)!]!;
    domain.cats.forEach((category, ci) => {
      if (row[ci] !== null && env.highlights.has(category.id) && !domain.seriesNorm.some(series => series.id === category.id)) {
        env.pointHighlights.add(category.id);
      }
    });
  }
  // Only drawn data series can take emphasis; unsupported ids must not alter paints or label priority.
  for (const id of env.highlights) if (!domain.drawnSeries.some(series => series.id === id)) env.highlights.delete(id);
  env.anyHighlight = env.highlights.size > 0;
  const paints = linePaints(env, domain, warnings);
  const text = lineText(env, domain);
  // A fan cut at its right edge runs on past its last reading, over every seat beside it: the key carries the last values.
  if (domain.fan && domain.x?.range?.cut.hi && !env.isBump && !usesEndLabelKey(options) && domain.labelModes.values !== 'none') {
    return layoutLinePass(draw, namedInKey(options, 'range'));
  }
  let reserves = lineReserves(env, domain, paints, text, warnings);
  if (reserves.endpoint.endpointLegendFallback && inlineFallbackApplies(options, domain, env)) return endNameFallback(draw, options, domain, env, gridKey, reserves.endpoint.endpointLabelEconomy?.strategy);
  const { size, theme, measure } = env;
  // More values than single digits fit on the canvas: some stay hidden, and a chart that hides a value draws its value axis (drawLine). So this pass draws it at once.
  if (options.valueAxis?.show === undefined && domain.labelModes.values === 'all' && !env.isBump && !domain.anomaly && !options.labelPlacements
    && domain.drawnSeries.reduce((sum, series) => sum + series.vals.filter(({ v }) => v !== null).length, 0) * measure('0', text.labelFont).width * text.labelH > size.width * size.height) {
    Object.assign(draw, { scaled: true, prepared: undefined });
    return layoutLinePass(draw, withValueAxis(options));
  }
  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }, 'short-label-pass');
  // The event lane sizes itself and the key with the frame and plot passes.
  const settle = (held: LineReserves, sink: LintWarning[]) => settleEventLane({
    annotations: held.annList, categories: domain.cats, events: options.events, language: options.locale?.language,
    colorblindSafe: options.colorblindSafe, inline: true, options, footnotesOff: (options as InternalFootnoteOptions).footnotesOff,
    theme, measure, size, compact: options.mode === 'compact',
    solve: (key, w) => ({ ...solveLineFrame(env, domain, paints, text, held, w, key), key }),
    area: (framed, w) => {
      const count = w.length;
      const area = linePlotArea(env, domain, text, held, framed, w, paints.markerExtent);
      // Keep the 80 px compact plot floor; the invalid-base warning remains. The floor is measured on
      // the rect the sizing hold reads (PLOT_FLOOR_RECT in assembleLineGeometry), not on the full plot.
      if (options.mode !== 'compact' || !domain.rebaseSuppressed.length || domain.rebaseCompact || area.forecastPlot.h >= 80) return area;
      domain.rebaseCompact = true;
      w.length = count;
      const next = solveLineFrame(env, domain, paints, text, held, w, framed.key);
      Object.assign(framed, next);
      return linePlotArea(env, domain, text, held, framed, w, paints.markerExtent);
    },
    ...(domain.x ? { scale: laneScale(domain.x) } : {}),
    axis: (area) => laneAxis(area, area.plot),
    warnings: sink,
  });
  const firstWarnings: LintWarning[] = [];
  let settled = settle(reserves, firstWarnings);
  // The end names start just past the line ends, so the margin
  // holds only the part of the column the last category's inset does not.
  // A wider plot only widens that inset, so one more pass settles it.
  const endpoint = reserves.endpoint;
  const inset = settled.area.plot.x + settled.area.plot.w - settled.area.xOf(domain.cats.length - 1);
  if (!reserves.namesAtPlotEdge && endpoint.endLabels.length > 0 && inset > 0.5 && endpoint.endReserve >= settled.framed.margin.right - 0.5) {
    reserves = { ...reserves, endpoint: { ...endpoint, endReserve: Math.max(0, endpoint.endReserve - inset) } };
    settled = settle(reserves, warnings);
  } else pushAll(warnings, firstWarnings);
  // legend: 'none' bars the key row, but end names that squeeze the plot under its width floor
  // would leave a cramped exhibit: the key row names the lines after all (warned above).
  // A pinned end label is the author's seat: the key pass would drop it, so the names stay.
  if (legendNone && !env.isBump && !usesEndLabelKey(options) && reserves.endpoint.endLabels.length > 0
    && !reserves.endpoint.endLabels.some((label) => options.labelPlacements?.[label.id] !== undefined)
    && settled.area.plot.w / size.width < PLOT_W_FLOOR_DEMOTED) {
    return layoutLinePass(draw, namedInKey(options));
  }
  const framed = settled.framed;
  commitClaims(occupied, framed.claims, true);
  const area = settled.area;
  draw.moved.push(area.movedBy);
  // A plain line's last value reads its sampled stroke before any marks are drawn.
  if (reserves.centredEndRoom && domain.variant === 'line' && !env.isBump && !domain.fan && !domain.phases && !domain.targets.length
    && !area.axisTitle && !area.ratioTier && !area.forecast.length && !domain.x && !domain.anomaly && !reserves.annList.length
    && domain.drawnSeries.length === 1 && domain.labelModes.series === 'none' && domain.labelModes.values === 'last'
    && !reserves.endpoint.endLabels.length && !reserves.endpoint.inlineNamesEnabled && !reserves.startLabels.length
    && !usesEndLabelKey(options) && !options.labelOffsets && !options.labelPlacements && measure === defaultMeasurer) {
    const right = canvasMargin(theme, size.width).right, lastX = area.xOf(domain.cats.length - 1);
    const reach = lastX + reserves.categoryEndRoom.right - PLOT_END_AIR;
    const trial = draw.initial?.options === options && !gridKey && !area.sideEndRoom && !keepsRightMargin(options)
      && !domain.running.size && !options.events && !options.latestPoint && !env.pointHighlights.size && env.density !== 'minimal'
      && !domain.refSeries.length && !domain.trends.length && !reserves.referenceBands && !area.catPlan.title
      && !area.discloseNonzeroBaseline && !area.y.break && !area.catPlan.rotation && domain.labelPv === domain.pv;
    const probe = reach > size.width || trial && reach - size.width + right > 1 ? planLineLabels(env, domain, area, paints, text, reserves, undefined, []) : undefined;
    if (probe?.endpointFallback && reach > size.width) return layoutLinePass(draw, namedInKey(options));
    const end = probe?.labelRequests.length === 1 ? probe.labelRequests[0] : undefined, seat = end?.candidates[0];
    // The right seat clears the last marker. Above the baseline and ticks only the frame can block it.
    if (trial && end?.kind === 'point' && end.noLeader && !end.redundant && end.owner.categoryId === domain.cats.at(-1)?.id && seat?.slot === 'right' && !seat.leaderFrom) {
      const { rect } = seat, past = rect.x + rect.w - size.width + right;
      if (past > 1 && rect.x >= lastX + 7 && rect.y + rect.h + 3 <= area.plot.y + area.plot.h && (domain.dLo > 0 || rect.y + rect.h + 3 <= area.y(0))
        && rectContains({ x: 0, y: 0, w: size.width, h: size.height }, rect, 0) && !occupied.hits(rect, 2)) {
        const next = layoutLinePass(draw, { ...options, [END_VALUE_ROOM]: Math.ceil(past) } as LineOptions);
        if (next.labels.some(l => l.id === end.id && !l.hidden && !l.leader && l.rect.x + l.rect.w - size.width + right <= 1)) return next;
      }
    }
  }
  // The names beside plain line ends read only the ends of the marks, so a pass that starts again for them draws no marks.
  const names = !env.isBump && !domain.isArea && !domain.fan && reserves.endpoint.endLabels.length ? placeEndNames(env, domain, area, paints, text, reserves, lineEnds(domain, area)) : undefined;
  if (names?.bounded?.widen) return layoutLinePass(draw, { ...options, [END_LABEL_WIDE]: true } as LineOptions);
  if (names?.bounded?.fallback && !usesEndLabelKey(options)) return endNameFallback(draw, options, domain, env, gridKey, reserves.endpoint.endpointLabelEconomy?.strategy);
  // Retries need the original marks. Time ticks and targets query them without the frame.
  const separate = options.seriesLabels === 'inline' || domain.labelModes.values === 'extremes' || reserves.annList.length || domain.x || domain.targets.length;
  const scene = layoutLineMarks(env, domain, area, paints, text, reserves, warnings, separate ? undefined : occupied);
  // Every inline name must fit entirely inside the plot. When even one line of type is
  // taller, the fallback cannot name a drawn series and the key will carry the names.
  if (usesInlineFallback(options) && reserves.endpoint.inlineNamesEnabled && measure === defaultMeasurer
    && !options.labelPlacements && !options.labelOffsets && area.plot.h + 1e-8 < text.labelH
    && scene.marks.series.some(mark => mark.points.length > 0 && domain.drawnSeries.some(series => series.id === mark.seriesId))) {
    return layoutLinePass(draw, namedInKey(options));
  }
  const anomalyMarks = domain.anomaly ? lineAnomalyMarks(theme, domain, domain.anomaly, area, text, scene, measure) : undefined;
  if (separate) commitClaims(occupied, scene.claims, true);
  const plan = planLineLabels(env, domain, area, paints, text, reserves, scene, warnings, names);
  if (CROSSED_IN_TURN in options) plan.labelRequests = seatsInTurn(plan.labelRequests) ?? plan.labelRequests;
  if (anomalyMarks) seatFlaggedValues(plan.labelRequests, domain.anomaly!.seriesId, anomalyMarks);
  if (pointLabelsFollowShape(env, domain) && reserves.annList.some(ann => ann.kind === 'band' && ann.style === 'corridor')) {
    const input = { plot: area.forecastPlot, yScale: area.y, theme, resolveCategoryBand: lineCategoryBandResolver(domain, area) };
    const edges = reserves.annList.flatMap(ann => ann.kind === 'band' ? corridorEdgeRects(ann, input) : []);
    for (const request of plan.labelRequests) if (request.kind === 'point') {
      request.candidates = request.candidates.filter(candidate => candidate.overRules !== false
        || !edges.some(edge => rectsOverlap(candidate.rect, edge, 2)));
    }
  }
  const { labelRequests } = plan;
  // A rank name takes the value's printed texts only if its fitted lines still hold the value.
  const folded = (options as { [BUMP_FOLDED]?: ReadonlyMap<string, string> })[BUMP_FOLDED];
  const hosts = new Map<Id, Id>();
  if (folded) for (const name of [...reserves.endpoint.endLabels, ...reserves.startLabels]) {
    const id = `point:${name.s.id}:${domain.cats[name.ci]!.id}`;
    if (folded.has(id) && name.lines.join(' ').includes(`· ${folded.get(id)}`)) hosts.set(id, name.id);
  }
  if (hosts.size) for (const request of labelRequests) if (hosts.has(request.id)) {
    Object.assign(request, { redundant: true, suppressedAs: 'redundant' });
    const host = request.shows && labelRequests.find(name => name.id === hosts.get(request.id));
    if (host) host.shows = request.shows;
  }
  const rows = domain.labelModes.values === 'all' && !domain.isStacked;
  const rowsFill = rows && !env.isBump && !(VALUES_LAST in options);
  // When even the alternate row has an impossible seat, only the ends remain.
  // If the ends and categories go first, removing interiors cannot free any of their seats.
  const last = domain.cats.length - 1;
  const free = rowsFill && domain.drawnSeries.length === 1 && !domain.fan && !reserves.annList.length && !options.events
    && !options.labelPlacements && !options.labelOffsets && !options.focus && env.density !== 'minimal'
    && area.categoryOrder.size === domain.cats.length && labelRequests[last]?.kind === 'point'
    && labelRequests.some((r, i) => i <= last && (last - i) % 2 === 0 && !r.candidates.length)
    && labelRequests.every((r, i) => i > last ? r.kind === 'category' && r.priority >= PRIORITY.endpoint
      : r.kind === 'point' && !r.redundant && r.owner.categoryId === domain.cats[i]!.id && typeof domain.drawnSeries[0]!.vals[i]?.labelOverride !== 'string'
        && (i === 0 || i === last ? r.priority >= PRIORITY.endpoint : r.priority < PRIORITY.endpoint));
  const solveCtx = labelCtx(theme, size, domain.options, { density: env.density, measure, plot: area.plot, labelPad: 2, rowsFill });
  if (rows && !free) solveCtx.valueRows = domain.drawnSeries.map(series => ({
    ids: domain.cats.flatMap((category, ci) => typeof series.vals[ci]?.labelOverride === 'string' ? [] : [`point:${series.id}:${category.id}`]),
    alternate: true, keepEnds: !env.isBump,
  }));
  if (!domain.isStacked && (reserves.annList.length || labelRequests.some(r => r.kind === 'point'))) solveCtx.pointOwnership = {
    points: scene.marks.series.flatMap(s => s.points.map(p => ({ seriesId: s.seriesId, categoryId: p.categoryId, x: p.x, y: p.y }))),
    categoryX: new Map(domain.cats.map((c, ci) => [c.id, area.xOf(ci)])),
  };
  return seatLinePass(draw, options, { legend, env, domain, paints, text, reserves, framed, area, lane: settled.lane, scene, plan, hosts, solveCtx, warnings }, occupied, gridKey);
}

/** What a pass has when its labels take their seats. */
interface LinePassHead {
  legend: string | undefined;
  env: LineEnv;
  domain: LineDomain;
  paints: LinePaints;
  text: LineText;
  reserves: LineReserves;
  framed: ReturnType<typeof solveLineFrame>;
  area: LineArea;
  lane: ReturnType<typeof settleEventLane>['lane'];
  scene: LineMarkGeometry;
  plan: LineLabelPlan;
  hosts: ReadonlyMap<Id, Id>;
  solveCtx: SolveCtx;
  warnings: LintWarning[];
}

/** The rest of a pass, from its label seats on. */
function seatLinePass(draw: LineDraw, options: LineOptions, head: LinePassHead, claimed?: OccupiedIndex, gridKey?: GridKeyTrial): LineGeometry | LostEnds {
  const { legend, env, domain, paints, text, reserves, framed, area, hosts, solveCtx } = head;
  const { size, theme, measure } = env;
  // A pass adds to both, and the pass with the diff label first starts without them.
  const warnings = [...head.warnings];
  const scene = { ...head.scene, nodes: [...head.scene.nodes] };
  let { plan } = head;
  // A second solve starts from the frame and the marks again.
  const freshIndex = (): OccupiedIndex => {
    const index = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
    commitClaims(index, framed.claims, true);
    commitClaims(index, scene.claims, true);
    return index;
  };
  let occupied = claimed ?? freshIndex();
  // a diff label outranks end and point labels. They take their seats
  // first, as without a diff, so arms keep clear of them; only a pass that
  // leaves a diff label without a seat runs again with the diff label first.
  const joint = (options as { [DIFF_FIRST]?: boolean })[DIFF_FIRST] === true;
  let annResult: AnnotatePassResult | undefined;
  const solve = (requests: LabelRequest[], onHidden?: (label: PlacedLabel) => void): SolveResult => {
    if (!joint) return solveLabels(requests, occupied, solveCtx, onHidden, index => { occupied = index; });
    annResult = annotateLine(head, scene, occupied, requests);
    const ids = new Set(requests.map((request) => request.id));
    const placed = annResult.labels.filter((label) => ids.has(label.id));
    annResult.labels = annResult.labels.filter((label) => !ids.has(label.id));
    return { placed, decisions: [], warnings: [] };
  };
  // End names that find no seat fall back together. So do inline names, chosen by the engine or by the author, to the key row,
  // whose pass draws no inline names. A visible legend already names every line: it stays as set.
  const legendShown = ['top', 'right', 'left', 'bottom'].includes(legend ?? 'none');
  const canNameEnds = !env.isBump && (!domain.isArea || domain.x?.range) && !domain.fan && !usesEndLabelKey(options);
  const endNames = new Set(canNameEnds ? reserves.endpoint.endLabels.map((end) => end.id) : []);
  const inlineFalls = (options as { [INLINE_FALLBACK]?: boolean })[INLINE_FALLBACK] === true || (options.seriesLabels === 'inline' && !legendShown);
  const nameLost = (label: PlacedLabel) => endNames.has(label.id) && label.hidden === 'collision' || inlineFalls && label.kind === 'series' && label.hidden !== undefined;
  /** The labels, or undefined where a name is lost: the solve stops there. */
  const seat = (run: (onHidden?: (label: PlacedLabel) => void) => SolveResult): SolveResult | undefined => {
    if (!inlineFalls && !endNames.size) return run();
    try {
      const result = run((label) => { if (nameLost(label)) throw NAME_LOST; });
      return result.placed.some(nameLost) ? undefined : result;
    } catch (error) {
      if (error !== NAME_LOST) throw error;
      return undefined;
    }
  };
  const seated = seat((onHidden) => solve(plan.labelRequests, onHidden));
  // Before any series name has a seat, changing their seat order cannot free one for the first missing name.
  if (!draw.turned && options.seriesLabels === 'inline' && (seated || joint || solveCtx.labelOffsets || solveCtx.valueRows
    || occupied.snapshot(c => c.kind === 'label' && c.owner.seriesId !== undefined, true).length)) {
    // A name can cross its own line. No change of order clears another line or the fill between them.
    const requests = seatsInTurn(plan.labelRequests, seated?.placed, seated && !joint && !solveCtx.labelOffsets && !options.labelPlacements && !solveCtx.valueRows
      ? (seat, name) => scene.claims.some(seat.rect, solveCtx.labelPad! - 1e-6, c => c.kind === 'mark'
        && (c.part === undefined || c.part === 'gapFill') && c.owner.seriesId !== name.owner.seriesId) : undefined);
    const turned = requests && !joint ? seat((onHidden) => solveLabels(requests, freshIndex(), solveCtx, onHidden)) : seated;
    draw.turned = requests !== undefined && joint || turned?.placed.length !== seated?.placed.length
      || turned?.placed.some((label, i) => label.slot !== seated!.placed[i]!.slot || label.hidden !== seated!.placed[i]!.hidden);
  }
  if (!seated) {
    if (endNames.size > 0) return endNameFallback(draw, options, domain, env, gridKey, reserves.endpoint.endpointLabelEconomy?.strategy);
    return layoutLinePass(draw, namedInKey(options, usesInlineFallback(options) ? true : 'inline'));
  }
  let solved = seated;
  const fallback = firstLastFallback(domain, plan.labelRequests, solved, warnings);
  if (fallback) {
    occupied = freshIndex();
    plan = { ...plan, labelRequests: fallback };
    solved = solve(fallback);
  }
  // A running period keeps a cue: where a running value does not print the to-date words (checked after
  // the first/last fallback, which can drop it), or they are wider than the drawn category step (a line
  // has no column to bound them), the axis name carries them.
  const toDate = lineToDateIds(env, domain, text);
  if (toDate.size > 0 && options.strings?.toDate !== '') {
    const words = options.strings?.toDate ?? chartString(options, 'toDate');
    const missesValue = domain.cats.some((c, ci) => {
      const needsWords = toDate.has(c.id);
      // Keep the axis fallback when an earlier partial mark has no value label.
      if (!needsWords && (c.partial !== true || domain.running.has(c.id) || saysToDate(c.label ?? c.id, words))) return false;
      return domain.drawnSeries.some(s => (s.vals[ci]?.v ?? null) !== null && !solved.placed.some(l =>
        l.id === `point:${s.id}:${c.id}` && l.hidden === undefined && (!needsWords || l.lines.length > 1)));
    });
    if ((!domain.x && !toDateFits(words, env.theme, env.measure, area.step)) || missesValue) {
      return layoutLinePass(draw, { ...options, [PARTIAL_KEY]: true } as LineOptions);
    }
  }
  // Words under a running reading that the tick and day rows push out get a row of their own.
  const droppedWords = solved.placed.filter((l) => l.id.startsWith('xpartial:') && l.hidden !== undefined);
  if (domain.x && droppedWords.length && !(options as { [X_PARTIAL_ROW]?: true })[X_PARTIAL_ROW]) return layoutLinePass(draw, { ...options, [X_PARTIAL_ROW]: true } as LineOptions);
  // Words that find no seat in their own row either are named, so they never vanish without a trace.
  for (const label of droppedWords) {
    const names = plan.xPartialGroups[Number(label.id.slice('xpartial:'.length))] ?? [];
    warnings.push({
      code: 'x-partial-words-dropped', severity: 'warn',
      message: `"${label.text}" for the running reading${names.length === 1 ? '' : 's'} ${names.join(', ')} did not print: no seat under the axis is free. The hollow marker and the hover card still mark ${names.length === 1 ? 'it' : 'them'}`,
      suggest: 'give the chart more width, or mark fewer readings in data.partial',
    });
  }
  if (canNameEnds && domain.drawnSeries.length <= 5 && options.seriesLabels !== 'key' && options.seriesLabels !== 'none') {
    const lost = solved.placed.flatMap(label => label.kind === 'point' && label.hidden === 'collision' &&
      (label.owner.categoryId === domain.cats[domain.lastIdxOf.get(label.owner.seriesId ?? '') ?? -1]?.id
        || domain.x?.range && domain.isArea && label.owner.categoryId === domain.cats[0]?.id) ? [label.id] : []);
    if (lost.length) {
      // KEY_FIRST changes only leaders at tied ends before this point. Without a tie it repeats the same loss.
      if (draw.initial?.options === options && !gridKey && !joint && measure === defaultMeasurer) {
        const ends = [...plan.endpointLeaderAnchors.values()];
        if (!ends.some((a, i) => ends.some((b, k) => k < i && Math.abs(a.y - b.y) < 1e-6))) draw.firstLoss = { movedBy: area.movedBy, air: marginAir.times - draw.initial.air };
      }
      return { lost, movedBy: area.movedBy };
    }
  }
  keepEndValueOrder(solved.placed, plan.labelRequests, solveCtx.pins, solveCtx.labelOffsets);
  applyValueAxisTitleInk(solved.placed);
  if (hosts.size) for (const label of solved.placed) if (hosts.has(label.id)) label.printedIn = hosts.get(label.id)!;
  pushAll(warnings, solved.warnings);
  const drawn = { ...head, scene, plan, solved, occupied, warnings };
  const ratioTierResult = settleLineLabels(drawn);
  annResult ??= annotateLine(head, scene, occupied, undefined, solved.placed);
  const diffHidden = annResult.placed.some((ann) => ann.kind === 'diff' && annResult!.labels.some((label) => label.id === ann.labelId && label.hidden === 'collision'));
  if (!joint && diffHidden) {
    const diffFirst = { ...options, [DIFF_FIRST]: true } as LineOptions;
    return seatedPass(draw, diffFirst, seatLinePass(draw, diffFirst, head));
  }
  pushAll(warnings, annResult.warnings);
  const lane = head.lane
    ? emitEventLane(theme, {
        ...head.lane,
        axis: laneAxis(area, area.forecastPlot),
        mode: domain.isArea ? 'stop' : 'through', baseline: area.plot.y + area.plot.h, occupied, solveCtx,
      })
    : undefined;
  if (lane) pushAll(warnings, lane.warnings);
  const referenceEnds = scene.rendered.referenceEnds;
  if (referenceEnds?.size) {
    const requests = referenceNameRequests(env, domain, area, reserves, text, referenceEnds,
      [...solved.placed, ...annResult.labels, ...(lane?.labels ?? [])], [...scene.nodes, ...annResult.nodes, ...(lane?.behind ?? []), ...(lane?.nodes ?? [])]);
    if (requests.length) {
      const names = solveLabels(requests, occupied, labelCtx(theme, size, {}, { plot: area.plot, measure }));
      for (const label of names.placed) {
        if (label.hidden) continue;
        const series = domain.refSeries.find(s => label.id === `series:${s.id}`)!;
        label.owner.seriesId = series.id;
        label.ink = seriesTextPaint(paints.ref(series));
        label.align = label.slot === 'besideEnd' ? 'start' : 'end';
        solved.placed.push(label);
      }
      pushAll(solved.decisions, names.decisions.filter(decision => decision.chose !== 'hidden'));
    }
  }
  if (VALUES_LAST in options) {
    const missing = new Set(solved.placed.filter(label => label.kind === 'point' && label.hidden === 'density').map(label => label.id));
    const left = plan.labelRequests.filter(request => missing.has(request.id));
    const filled = solveLabels(left, occupied, { ...solveCtx, valueRows: undefined });
    const seated = new Map(filled.placed.flatMap((label) => label.hidden ? [] : [[label.id, Object.assign(label, { [LATE_SEAT]: 'density' })] as const]));
    solved.placed = solved.placed.map((label) => seated.get(label.id) ?? label);
    solved.decisions = [...solved.decisions.filter((decision) => !seated.has(decision.labelId)), ...filled.decisions.filter((decision) => seated.has(decision.labelId))];
  }
  if (!domain.x && area.catPlan.rotation === 0 && requestMemo(domain.cats, 'line-dated', () => calendarMonths(domain.cats.map((c) => c.date ?? String(c.id))) !== undefined)) {
    const sides = textSides(theme, options, size.width);
    centreEndNames({ placed: solved.placed, plan: area.catPlan, cats: domain.cats, xOf: area.xOf, sides: { left: sides.left, right: size.width - sides.right }, occupied, pad: solveCtx.labelPad! - 1e-6 });
  }
  const geometry = assembleLineGeometry({ ...drawn, annResult, ratioTierResult, lane });
  // The gaps change only the paint. Fit the labels and the frame before drawing the gaps.
  const strokes = scene.rendered.strokes;
  if (strokes && !domain.isStacked) {
    const casing = strokeToken(theme, 'casing'), over = domain.drawnSeries.some(paints.areaFilled);
    const cross = () => edgesAtCrossings(geometry.scene, strokes, casing, over);
    if (PLAN_ONLY in options) deferLayout(geometry, () => ({ ...geometry, scene: cross(), warnings: [] }), 0);
    else geometry.scene = cross();
  }
  // Read by layoutLine only; a symbol key stays out of the published geometry.
  if (domain.variant === 'area') Object.assign(geometry, { [FIRST_VALUES]: firstValues(domain, geometry) });
  if (annResult.gapBracketNeed > 0) Object.assign(geometry, { [GAP_BRACKET_RESERVE]: annResult.gapBracketNeed });
  if (annResult.gapBracketHidden.length > 0) Object.assign(geometry, { [GAP_BRACKET_REFUSED]: annResult.gapBracketHidden });
  if (annResult.bandNeed > 0) Object.assign(geometry, { [BAND_PAD]: annResult.bandNeed });
  Object.assign(geometry, lostBracketRoom(annResult, options.annotations, area.padFull));
  if (solveCtx.rowsFill) Object.assign(geometry, lastValues);
  // The tie key seat over a bump plot sits in the header gap.
  // When the word for the ring has no seat, the plot gives it half a line more
  // headroom (layoutLine adds the pad at most twice), instead of hiding it.
  if (options.variant === 'bump') {
    const tie = geometry.labels.find((label) => label.id.startsWith('tieLabel:') && label.hidden === 'collision');
    if (tie) {
      const need = Math.ceil((tie.rect?.h ?? text.labelH) / 2) + 2;
      Object.assign(geometry, { [BAND_PAD]: Math.max((geometry as { [BAND_PAD]?: number })[BAND_PAD] ?? 0, need) });
    }
  }
  // The names of lines that end on one point kept the line ends without leaders.
  if (!env.isBump && !(KEY_FIRST in options)) {
    const ends = scene.marks.series.flatMap(({ seriesId, points }) => points.length > 0 && geometry.labels.some((label) => label.id === `series:${seriesId}` && !label.hidden) ? [points[points.length - 1]!] : []);
    if (ends.some((end, i) => ends.some((other, k) => k < i && other.x === end.x && Math.abs(other.y - end.y) < 1e-6))) Object.assign(geometry, { [KEY_FIRST]: true });
  }
  // The open-side end room must not cost a label the centred room prints. A pass
  // that hides no label cannot; one that hides any is laid out once more on the
  // centred room and keeps the side room only if it prints every centred label.
  if (area.sideEndRoom) {
    const visible = (label: PlacedLabel) => label.hidden === undefined;
    if (geometry.labels.some(label => !visible(label))) {
      const centred = layoutLinePass(draw, { ...options, [POINT_LABEL_CENTERED_ROOM]: true } as LineOptions);
      const printed = new Map(geometry.labels.filter(visible).map(label => [label.id, label.text] as const));
      // A free reference name in the trial cannot change which data drawing wins.
      if (centred.labels.some(label => visible(label) && printed.get(label.id) !== label.text
        && !(label.kind === 'series' && domain.refSeries.some(s => label.owner.seriesId === s.id)))) return centred;
    }
  }
  return geometry;
}

/**
 * The values beside the line ends at one category read top to
 * bottom in the order of their ends (equal ends: authored order). The solver
 * seats them one by one, so a later value can take the step over an earlier
 * one; the seats it found are handed out again in that order.
 */
function keepEndValueOrder(placed: PlacedLabel[], requests: readonly LabelRequest[], pins: Readonly<Record<string, unknown>>, offsets: Readonly<Record<string, unknown>> | undefined): void {
  const rightValues = placed.filter(label => label.kind === 'point' && label.hidden === undefined
    && (label.slot === 'right' || label.slot.startsWith('rightStep')));
  if (rightValues.length < 2) return;
  const index = new Map(requests.map((request, i) => [request.id, i]));
  const anchorOf = (label: PlacedLabel) => requests[index.get(label.id)!]?.candidates.find((candidate) => candidate.slot === label.slot)?.leaderFrom
    ?? { x: label.rect.x - 7, y: label.rect.y + label.rect.h / 2 };
  const groups = new Map<Id | undefined, PlacedLabel[]>();
  for (const label of rightValues) {
    if (!index.has(label.id) || pins[label.id] !== undefined || offsets?.[label.id] !== undefined || requests[index.get(label.id)!]?.pinnedSlot !== undefined) continue;
    groups.set(label.owner.categoryId, [...(groups.get(label.owner.categoryId) ?? []), label]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const anchors = new Map(group.map((label) => [label, anchorOf(label)]));
    const seats = group.map((label) => ({ x: label.rect.x, y: label.rect.y, slot: label.slot })).sort((a, b) => a.y - b.y);
    const order = [...group].sort((a, b) => anchors.get(a)!.y - anchors.get(b)!.y || index.get(a.id)! - index.get(b.id)!);
    order.forEach((label, i) => {
      const seat = seats[i]!;
      if (seat.y === label.rect.y) return;
      label.rect = { ...label.rect, x: seat.x, y: seat.y };
      label.slot = seat.slot;
      const leader = seatLeader(label.rect, anchors.get(label)!);
      if (leader) label.leader = leader;
      else delete label.leader;
    });
  }
}

/** A placed label in a smaller font keeps its centre: its box shrinks around the same middle line. */
function shrinkPlacedLabel(label: PlacedLabel, old: FontSpec, font: FontSpec): void {
  label.typeRole = 'secondary';
  const dh = label.lines.length * (old.size - font.size) * (old.lineHeight ?? 1.2);
  label.font = font;
  if (dh > 0 && !label.rotate && label.capHeight === undefined) label.rect = { ...label.rect, y: label.rect.y + dh / 2, h: label.rect.h - dh };
}
