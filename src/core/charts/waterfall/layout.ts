import { a11yDescription } from '../../a11yDescription';
import { hasLabelPosition, positionBarLabel } from '../band/labelPosition';
import { generatedIdWarnings } from '../../schema/generatedColumns';
import { chartString } from '../../strings/waterfall';
import { chartPalette, chartTheme } from '../chartEnv';
import { categoryAnchors } from '../band/categoryAnchor';
import { breakStyleRefusal } from '../band/breakOrder';
import { localeStrings } from '../../strings/waterfall';
import { structureCount } from '../../structureCounts';
import { distinguishSeries } from '../../seriesIdentity';
/**
 * Waterfall / bridge — the flagship. Vertical build-up/-down.
 * The library computes ALL running levels and subtotal/total heights;
 * caller-supplied check values are verified, never trusted.
 */

import { highlightPaintWarnings } from '../../paintWarnings';
import type { PaintWarningRule } from '../../types/scene';
import type { BracketSpanError } from '../../annotate';
import { runAnnotatePass, spliceAnnotationNodes } from '../../annotatePass';
import { categoryBandFromCenters } from '../../annotateFields';
import { BRACKET_GAP, BRACKET_TICK } from '../../annotateParts';
import { formatWithSpec, levelFormatSpec, levelFormatterFromExample, percentChangeSpec, RULE_SET, seriesRasterFormatter, signedFormatterFromExample } from '../../formatSpec';
import { boxGap, cleanFloat, rectsOverlap, type Rect } from '../../geometry';
import { createOccupiedIndex } from '../../label/occupied';
import { labelsToNodes } from '../../label/emit';
import { missesLabel } from '../../label/lost';
import {
  isDateNumericTickSequence,
  type TickBandDerived,
} from '../../label/tickRow';
import { haloOverpaintedInsideLabels, withSegmentSeams } from '../../markVisibility';
import {
  isOwnMark,
  labelCtx,
  PRIORITY,
  SERIES_VALUE_GAP,
  solveLabels,
  type LabelRequest,
  type SlotCandidate,
  type SolveCtx,
  valueLabelGap,
} from '../../label/solver';
import { NormalizeError, normalizeCell, normalizeScenario, resolveHighlight, resolveSize } from '../../normalize/shared';
import {
  bandScale,
  brokenLinearScale,
  crossesLinearBreak,
  invalidLinearBreakReason,
  linearScale,
  niceDomain,
  type LinearBreak,
} from '../../scale';
import { applyValueAxisTitleInk, axisTitleAllowed, planValueAxisTitle, valueAxisTitleBand, valueAxisTitleRequest, barBreakCut, straightBreakGlyph } from '../../axis';
import { axisBreakInvalid } from '../../axisBreakInvalid';
import { axisBreakHeightOrderWarning, breakReversesOrder, type BreakBar } from '../../axisBreakOrder';
import { valueLineExtent } from '../../valueLineDomain';
import { formatAutomaticNumber as plainNumber } from '../../format';
import { authoredDecimals, currentSmallValues, formatScopeKey } from '../../formatPrecision';
import { requestMemo } from '../../layoutPlan';
import { copyFrame } from '../../footer';
import { authoredNotes, collectFrameClaims, type FrameResult, type FrameWidthMeasurements, frameTextOptions, legendRequired, normalizeLegendOption, solveFrame, fixedPlotChrome, type LegendItemInput, MIN_PLOT_H, plotHeightAfter } from '../../frame';
import { defaultMeasurer, isCachedTextMeasurer, type FontSpec } from '../../text';
import { CROWDED_NAMES } from '../../label/categoryWarnings';
import { type CategoryRowPlan, categoryLineAlign, categoryRowTop, hangingLabelReserve, planCategoryRow, rotatedNameRect, yieldToRotatedName } from '../../label/categoryRow';
import {
  canvasMargin,
  layoutStepKey,
  colorblindPaint,
  effectiveFill,
  colorRolePaints,
  markRolePaint,
  paintColor,
  panelTypeClass,
  seriesPaint as themeSeriesPaint,
  signedFillPaint,
  emphasisLabelTheme,
  emphasisWeight,
  dashToken,
  strokeToken,
  secondaryType,
} from '../../theme';
import type { Annotation } from '../../types/annotations';
import { cellMeta, cellValue, isPctCell, type Direction, type Id } from '../../types/cell';
import type { WaterfallData, WaterfallItem } from '../../types/data';
import type { WaterfallOptions } from '../../types/options';
import { HEIGHT_STRUCTURE } from '../../types/sizing';
import { widthsThatFit } from '../../generatedWidths';
import type { Theme } from '../../types/theme';
import type {
  Geometry,
  LintWarning,
  Paint,
  PlacedLabel,
  SceneNode,
  ShownMark,
  ShownTexts,
} from '../../types/scene';
import { stackSegmentCandidates } from '../../label/slots';
import { breakParts, digitSeat, digitSeatEdge, segmentTooShort, warnSliverLabels } from '../band/labels';
import { STACK_ROOM } from '../band/insideMin';
import { fitText, lineBox } from '../../label/fitText';
import { fitColumn, GUTTER_MAX_SHARE, stepDownFont } from '../../label/rowFit';
import { composedTextRole } from '../../textRole';
import { scenarioLegendKeys } from '../../label/legendFidelity';
import { textScaleOf } from '../../typeFloors';
import { disclosureNote } from '../../notes';
import { bandSizing, sameContent, MIN_COMPACT_PLOT, NARROW_FORM, NATURAL_BAND_STEP, PLOT_FLOOR_RECT, SIZE_TOLERANCE } from '../../sizing';
import { typeClassCap } from '../../target';
import { floorValueLabel, printedValueLabel, valueLabelPlotFloor } from './bandFloor';
import { maxOf, minOf, pushAll } from '../../arrays';
import { emptyIdRecord } from '../../idRecords';
import type { OccupiedClaim } from '../../label/occupied';
import { requestClaims, withUnprintedClaims, type ClaimedRequest } from '../../claims/ids';
import { changePercentText } from '../../changePercent';

export interface WaterfallMarks {
  bars: { id: Id; rect: Rect; segments: { id: Id; rect: Rect; nodeId: Id }[] }[];
  connectors: { from: Id; to: Id; nodeId: Id }[];
  /**
   * Value texts no label of the value's own owner carries: a value whose label
   * the options withhold, and a one-segment step whose step value prints its
   * segment's value (ShownMark).
   */
  shown?: ShownMark[];
}

/**
 * Where each total came from. The OPENING total of a build-up is an AUTHORED
 * input (`items[0].value`); every later total is the running sum of the deltas
 * since the last anchor. Before this existed both shapes were emitted as
 * `kind:'derived', op:'waterfall-total@1', inputs: []` — byte-for-byte
 * identical records for a number someone typed and a number the engine summed,
 * on the flagship type. That is the authored-versus-derived distinction the
 * annotation records already make; the waterfall total had no way to make it
 * because the layout never told it which was which.
 */
export type TotalBasis =
  | { authored: true; ref: string }
  | { authored: false; inputs: { ref: Id; value: number }[] };

export interface WaterfallDerived {
  /** `balance` is set on a subtotal drawn from the baseline (`toBaseline`): the running level that carries on past its block sum. */
  levels: Record<Id, { start: number; end: number; min?: number; max?: number; balance?: number }>;
  totals: Record<Id, number>;
  /** One entry per key of `totals` — the operands the receipt has to carry. */
  totalBasis: Record<Id, TotalBasis>;
  /**
   * The tick band receipt. Vertical only: the horizontal transpose turns
   * category labels into a left label column, so it strips this.
   */
  tickBand?: TickBandDerived;
}

interface NormItem {
  id: Id;
  label: string;
  type: 'delta' | 'subtotal' | 'total';
  date?: string;
  toBaseline: boolean;
  checkValue: number | null;
  segments: ({ id: Id; label?: string; value: number; colorRole?: string; scenario?: string; fill?: string } & ValueCellText)[];
  authoredSegments: boolean;
  /** A total's or subtotal's authored segments: its breakdown, drawn stacked when it adds up to the level. */
  totalSegments?: NormItem['segments'];
  scenario?: string;
  direction?: Direction;
  /** The item value cell's own format, label and priority, for the value printed over the step or on the total. */
  valueMeta?: ValueCellText;
}

/** A value cell's format, label override ("${value}" or false) and label priority, which the waterfall honours. */
interface ValueCellText { format?: string; valueLabel?: string | false; priority?: number }

function cellText(meta: { format?: string; label?: string | false; priority?: number } | null | undefined): ValueCellText {
  return {
    ...(meta?.format !== undefined ? { format: meta.format } : {}),
    ...(meta?.label !== undefined ? { valueLabel: meta.label } : {}),
    ...(meta?.priority !== undefined ? { priority: meta.priority } : {}),
  };
}

/**
 * How far a bridge connector stops short of each bar corner, in DEVICE units.
 * A flush connector reads as part of the bar outline.
 */
const BRIDGE_END_GAP = 1;

/**
 * Pull both ends of every bridge connector `BRIDGE_END_GAP` along its own
 * direction.
 *
 * This is a separate pass, applied to FINAL coordinates, and that placement is
 * the whole point. A gap baked into the endpoints where they are built would
 * land before `variant: 'horizontal'` transposes the scene. The transpose maps
 * y to x with a flip and an anisotropic scale, so such a gap delivers well
 * under 1 device unit (about 0.4) on a horizontal waterfall instead of 1px.
 * An offset expressed in device units is applied per orientation AFTER
 * transposition.
 *
 * The vertical path is bit-identical, not merely close: a vertical bridge is
 * axis-aligned with dx > 0, so len === dx exactly, ux === 1 and uy === 0 in
 * IEEE-754, and `(bx + bw) + 1 * 1` equals `bx + bw + 1` bit for bit.
 */
function insetBridgeEnds(scene: readonly SceneNode[]): SceneNode[] {
  return scene.map((node) => {
    if (node.t !== 'line' || node.part !== 'connector') return node;
    const dx = node.x2 - node.x1;
    const dy = node.y2 - node.y1;
    const length = Math.hypot(dx, dy);
    // A band gap narrower than the two air gaps together would invert the
    // segment. Not reachable in the shipped population (the smallest gap
    // anywhere is 15.21 units) but it is reachable at roughly 46 rows.
    if (length <= 2 * BRIDGE_END_GAP + 1e-9) return node;
    const ux = (dx / length) * BRIDGE_END_GAP;
    const uy = (dy / length) * BRIDGE_END_GAP;
    return { ...node, x1: node.x1 + ux, y1: node.y1 + uy, x2: node.x2 - ux, y2: node.y2 - uy };
  });
}

/**
 * A sliver of a mixed-sign step that cannot hold its value
 * prints outside the column, on the side away from its sibling sub-bars:
 * level with the sliver, then just over it, then just under it, each with a
 * hairline leader from the sliver's outer edge that the solver draws once the
 * seat is off level. A middle sub-bar has siblings on both sides and takes
 * the right, then the left.
 */
function mixedSliverSeats(rect: Rect, tsize: { width: number; height: number }, k: number, n: number,
  sides: ('right' | 'left')[] = k === n - 1 ? ['right'] : k === 0 ? ['left'] : ['right', 'left'],
  extraRows = false,
): SlotCandidate[] {
  // An off-level seat stands a leader's run out from the column, so the leader has room to show.
  const levels = [
    { name: 'Level', top: rect.y + rect.h / 2 - tsize.height / 2, gap: SLIVER_SEAT_GAP },
    { name: 'Over', top: rect.y - tsize.height - SLIVER_SEAT_GAP, gap: SLIVER_LEADER_GAP },
    { name: 'Under', top: rect.y + rect.h + SLIVER_SEAT_GAP, gap: SLIVER_LEADER_GAP },
    ...(extraRows ? [2, 3].flatMap(row => [
      { name: `Over${row}`, top: rect.y - row * (tsize.height + SLIVER_SEAT_GAP), gap: SLIVER_LEADER_GAP },
      { name: `Under${row}`, top: rect.y + rect.h + (row - 1) * (tsize.height + SLIVER_SEAT_GAP) + SLIVER_SEAT_GAP, gap: SLIVER_LEADER_GAP },
    ]) : []),
  ];
  return sides.flatMap((side, s) => levels.map((level, l): SlotCandidate => {
    const edge = side === 'right' ? rect.x + rect.w : rect.x;
    return {
      slot: `sliver${side === 'right' ? 'Right' : 'Left'}${level.name}`,
      rect: { x: side === 'right' ? edge + level.gap : edge - level.gap - tsize.width, y: level.top, w: tsize.width, h: tsize.height },
      penalty: s * levels.length + l,
      leaderFrom: { x: edge, y: rect.y + rect.h / 2 },
    };
  }));
}

/**
 * The seats beside a stacked segment whose value does not fit inside: level with the segment on
 * either side first, then over and under it on a leader, right before left at each level.
 */
function besideSegmentSeats(rect: Rect, tsize: { width: number; height: number }): SlotCandidate[] {
  const right = mixedSliverSeats(rect, tsize, 0, 2, ['right'], true);
  const left = mixedSliverSeats(rect, tsize, 0, 2, ['left'], true);
  return right.flatMap((seat, i) => [seat, { ...left[i]!, penalty: seat.penalty + 0.5 }]);
}

/**
 * The seats of a value that is wider than its own column of a mixed total: beside the column, in the middle of
 * the height that the next column leaves free, then out from there, then under and over the column. Each touches
 * its segment, so none needs a leader.
 */
function besideColumnSeats(rect: Rect, tsize: { width: number; height: number }, others: readonly Rect[]): SlotCandidate[] {
  const seat = (x: number, y: number, penalty: number): SlotCandidate => ({ slot: 'besideColumn', penalty, rect: { x, y, w: tsize.width, h: tsize.height } });
  const beside = (['right', 'left'] as const).flatMap((side) => {
    const x = side === 'right' ? rect.x + rect.w + SLIVER_SEAT_GAP : rect.x - SLIVER_SEAT_GAP - tsize.width;
    const near = others.filter((other) => other.x < x + tsize.width && x < other.x + other.w);
    const top = Math.min(rect.y + rect.h, ...near.map((other) => other.y));
    const bottom = Math.max(rect.y, ...near.map((other) => other.y + other.h));
    const [from, to] = near.length === 0 ? [rect.y, rect.y + rect.h]
      : top - rect.y > rect.y + rect.h - bottom ? [rect.y, top] : [bottom, rect.y + rect.h];
    const seats: SlotCandidate[] = [];
    for (let off = 0; off <= Math.max(tsize.height, to - from - tsize.height) / 2; off += tsize.height / 4) {
      for (const sign of off === 0 ? [1] : [1, -1]) {
        seats.push(seat(x, (from + to - tsize.height) / 2 + sign * off, 1 + off / 1000));
      }
    }
    return seats;
  });
  const ends = [rect.y + rect.h + SLIVER_SEAT_GAP, rect.y - tsize.height - SLIVER_SEAT_GAP];
  return [...beside, ...[rect.x + rect.w / 2 - tsize.width / 2, rect.x, rect.x + rect.w - tsize.width].flatMap((x) => ends.map((y) => seat(x, y, 2)))];
}

/** The air a label keeps from every claim. */
const VALUE_PAD = 2;

/** Internal option: no room for a value beside the closing total. */
const NO_CLOSING_ROOM = Symbol('noClosingRoom');

/** Air between a sliver and its value outside the column. */
const SLIVER_SEAT_GAP = 4;
/** An off-level value's distance from the column: past the leader gutter, so the hairline shows. */
const SLIVER_LEADER_GAP = 10;

/** The horizontal bars keep this much of the plot, as the band sum's floor. */
const HORIZONTAL_BAR_FLOOR = 80;

/** The record value a label prints, with its text (ShownTexts); none where an authored text without `${value}` replaces it. */
function shownValue(text: string, override: string | false | undefined): ShownTexts | undefined {
  return typeof override === 'string' && !override.includes('${value}') ? undefined : { value: text };
}

/**
 * A one-segment step prints its value once, on the step or on the segment
 * (printedIn). The record is the segment's, so a drawn step value states the
 * segment's value where the segment's own label is not drawn. A bridge with
 * cases owns its values by step and case, as its labels do.
 */
function oneSegmentShown(bars: WaterfallMarks['bars'], labels: readonly PlacedLabel[], cases: boolean): ShownMark[] {
  if (cases) return [];
  const byId = new Map(labels.map((label) => [label.id, label]));
  return bars.flatMap((bar) => {
    const segment = bar.segments.length === 1 ? bar.segments[0]! : undefined;
    if (!segment || segment.id === '__value' || segment.id === '__total') return [];
    const value = byId.get(`sum:${bar.id}`) ?? byId.get(`total:${bar.id}`);
    const own = byId.get(`segment:${bar.id}:${segment.id}`);
    if (!value?.shows || value.hidden !== undefined || (own && own.hidden === undefined)) return [];
    return [{ owner: { categoryId: bar.id, segmentId: segment.id }, shows: value.shows, drawn: true as const }];
  });
}

type Labelled = { labels: readonly PlacedLabel[] };
const lost = ({ hidden }: PlacedLabel) => hidden !== undefined && hidden !== 'redundant';
const hiddenCount = ({ labels }: Labelled) => labels.filter(lost).length;
const isStepValue = ({ id }: { id: Id }) => id.startsWith('sum:');

/** A host's `labels.point: false` (pvm): the bars stop printing their values, and the marks, hover and records keep them. */
function pointValuesOff(options: WaterfallOptions): boolean {
  return (options as { labels?: { point?: false } }).labels?.point === false;
}

/**
 * Without an authored variant the bridge draws vertical and turns it horizontal when its
 * names would rotate, shorten or drop, a horizontal bridge draws every name upright and
 * whole, and it adds no finding and hides no label of its own. Cases, annotations, a value axis
 * title and a host's net change stay vertical: a horizontal bridge draws none of them and stacks
 * case bars in a row. An authored `vertical` never turns.
 */
export function layoutWaterfall(
  data: WaterfallData,
  options: WaterfallOptions = {},
): Geometry<WaterfallMarks, WaterfallDerived> {
  const withBands = () => widthsThatFit(options, (next) => layoutHorizontalWaterfall(data, next), (options.size as { height?: number } | undefined)?.height !== undefined, { hidden: (geometry) => hiddenCount(geometry) })!;
  if (options.variant === 'horizontal') return options.columnOverrides === undefined ? layoutHorizontalWaterfall(data, options) : withBands();
  if (options.columnOverrides === undefined) return automaticWaterfall(data, options).geometry;
  // The bands never choose the variant: the choice runs without them, and only a horizontal result reads them.
  const { columnOverrides: _bands, ...plain } = options;
  const chosen = automaticWaterfall(data, plain);
  if (chosen.horizontal) return withBands();
  return { ...chosen.geometry, warnings: [...chosen.geometry.warnings, {
    code: 'option-ignored', severity: 'warn', field: ['options', 'columnOverrides'],
    message: 'columnOverrides sets the bands of a horizontal bridge, and this one draws vertical, so it changed nothing',
    suggest: 'Remove columnOverrides, or use a horizontal bridge where the type takes variant.',
  }] };
}

function automaticWaterfall(
  data: WaterfallData,
  options: WaterfallOptions,
): { geometry: Geometry<WaterfallMarks, WaterfallDerived>; horizontal: boolean } {
  const vertical = layoutVerticalWaterfall(data, options);
  const dropsOnHorizontal = (data.cases?.length ?? 0) > 0 || (options.annotations?.length ?? 0) > 0
    || options.axisTitles?.primary !== undefined || (options as { closingChange?: unknown }).closingChange !== undefined;
  const staysVertical = { geometry: vertical, horizontal: false };
  if (options.variant === 'vertical' || dropsOnHorizontal) return staysVertical;
  if (!vertical.warnings.some((warning) => CROWDED_NAMES.has(warning.code))) return staysVertical;
  const horizontal = layoutHorizontalWaterfall(data, options);
  // A finding is the same one when code, severity and owner match; a code alone lets a new omission
  // hide behind an old finding of that code. The label-hidden finding is added after layout, so the
  // hidden labels themselves are compared.
  const finding = (warning: { code: string; severity: string; owner?: unknown }) => `${warning.code}|${warning.severity}|${JSON.stringify(warning.owner ?? null)}`;
  const known = new Set(vertical.warnings.map(finding));
  const hidden = new Set(vertical.labels.filter((label) => label.hidden !== undefined).map((label) => label.id));
  // Upright, a stacked total can refuse the break, and the parts of the short steps then take the seats of the step values.
  // The step values come first.
  const stepsFirst = options.valueAxis?.break
    && horizontal.labels.some((label) => isStepValue(label) && label.hidden === undefined && hidden.has(label.id));
  const added = horizontal.warnings.some((warning) => warning.severity !== 'info' && !known.has(finding(warning)))
    || horizontal.labels.some((label) => label.hidden !== undefined && !hidden.has(label.id) && !(stepsFirst && label.id.startsWith('segment:')));
  if (added || horizontal.refused) return staysVertical;
  // Fits: the width is never repaired, the height only when the caller pinned it. A bridge that the size
  // refuses as a horizontal one would turn a drawn chart into a refusal.
  const need = horizontal.sizing;
  const pinned = (options.size as { height?: number } | undefined)?.height !== undefined;
  const fits = need === undefined || (horizontal.size.width + SIZE_TOLERANCE >= need.minWidth
    && (!pinned || horizontal.size.height + SIZE_TOLERANCE >= need.minHeight));
  return fits ? { geometry: horizontal, horizontal: true } : staysVertical;
}

/**
 * The total change of a bridge, a difference between its first and its last total, runs as the
 * growth bracket, as a far column difference does (`bracketsOverColumns`): a leg up from each
 * total and a run over the steps. A difference between other totals keeps its arrow.
 */
function totalChangeBracket(annotation: Annotation, data: WaterfallData): boolean {
  if ((annotation.kind !== 'diff' && annotation.kind !== 'delta') || annotation.placement === 'label' || data.cases?.length) return false;
  const [from, to] = annotation.kind === 'diff' ? [annotation.from, annotation.to] : [annotation.vs, annotation.at];
  const id = (ref: unknown) => typeof ref === 'string' ? ref
    : ref !== null && typeof ref === 'object' && 'categoryId' in ref && !('seriesId' in ref) && ((ref as { edge?: string }).edge ?? 'total') === 'total' ? (ref as { categoryId: Id }).categoryId : undefined;
  const totals = data.items.filter((item) => item.type === 'total' || item.type === 'subtotal');
  const ends = [totals[0]?.id, totals[totals.length - 1]?.id];
  const pair = [id(from), id(to)];
  return totals.length >= 2 && data.items.indexOf(totals[totals.length - 1]!) - data.items.indexOf(totals[0]!) > 1
    && pair.every((x) => x !== undefined && ends.includes(x)) && pair[0] !== pair[1];
}

/** The annotations whose arms need the growth band over the bars. */
function growthArms(options: WaterfallOptions, data: WaterfallData): boolean {
  return (options.annotations ?? []).some((a) => a.kind === 'cagr' || totalChangeBracket(a, data));
}

/**
 * Whether the net change on one line can print a label more. The solver places the net change last, so without an
 * annotation, a focus or an authored priority a printed one keeps no other label out. A hidden one can gain only itself,
 * and only by the one seat it lacks: centred on its bar, past the plot.
 */
function oneLineNetHelps({ labels, marks, plot, size }: Geometry<WaterfallMarks, WaterfallDerived>, options: WaterfallOptions): boolean {
  const net = labels.find((label) => label.id.startsWith('net:'));
  if (!net || options.annotations?.length || options.labelPlacements) return net !== undefined;
  if (!net.hidden) return options.focus !== undefined || labels.some((label) => lost(label) && label.priority <= net.priority);
  const theme = chartTheme(options);
  const { width } = (options.measure ?? defaultMeasurer)(net.text, { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) });
  const { rect } = marks.bars[marks.bars.length - 1]!;
  const right = rect.x + (rect.w + width) / 2;
  return right > plot.x + plot.w && right <= size.width;
}

/**
 * Whether a layout can print a label that `pass` hides and lose none, read before its labels are solved: the label, the
 * values its row prints with it and every printed label need seats clear of the claims and of each other. Two stands, with
 * the least and the most room over the bars, answer for every room between: bars, lines and seats move in straight
 * lines, so what covers a seat at both ends covers it all the way.
 */
function canGain(pass: BridgePass, options: WaterfallOptions, stands: BridgeStand[], seek?: Id[]): boolean {
  // An annotation takes its seat after the values. A pinned or a moved label has its own rules.
  if (options.labelPlacements || options.labelOffsets || !seek && pass.labels.some((label) => label.id.startsWith('annotation:') && lost(label))) return true;
  if (seek && !seek.length) return false;
  const { requests, claims, width, breakTo } = stands[0]!;
  const range = stands.length > 1;
  if (range && !stands.every((stand) => stand.straight && stand.breakTo === breakTo && stand.claims.length === claims.length && stand.requests.length === requests.length)) return true;
  type OpenSeat = { request: LabelRequest; inside: boolean; pad: number; rects: Rect[] };
  /** The solver's air between side-by-side values, asked of the one it places later: from another total for a total, from every step's label for a step value. */
  const crowds = (later: OpenSeat, first: OpenSeat, k: number): boolean => {
    const a = later.rects[k]!, b = first.rects[k]!, total = later.request.kind === 'total';
    return (total ? first.request.kind === 'total' && later.request.owner.seriesId === first.request.owner.seriesId : later.request.kind === 'segment' && !later.inside)
      && later.request.owner.categoryId !== first.request.owner.categoryId && rectsOverlap(a, b, valueLabelGap(width, later.request.font.size))
      && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > (total ? a.h / 2 : 0) + (range ? 1 : 0);
  };
  const placedLater = (a: LabelRequest, b: LabelRequest) => a.priority < b.priority || (a.priority === b.priority && a.id > b.id);
  /** Whether two labels can both print in these seats. A focus changes the order, so there each must crowd the other. */
  const apart = (a: OpenSeat, b: OpenSeat): boolean => !a.rects.every((rect, k) => rectsOverlap(rect, b.rects[k]!, Math.min(a.pad, b.pad))
    || (rectsOverlap(rect, b.rects[k]!, SERIES_VALUE_GAP) && (options.focus ? crowds(a, b, k) && crowds(b, a, k) : placedLater(a.request, b.request) ? crowds(a, b, k) : crowds(b, a, k))));
  /** The seats of a label that no claim covers, each with its place in every stand. Undefined where the stands offer different seats. */
  const openSeats = (id: Id): OpenSeat[] | undefined => {
    const asked = stands.map((stand) => stand.requests.find((request) => request.id === id));
    const slots = asked.map((request) => request?.candidates.map(({ slot }) => slot).join());
    if (slots[0] === undefined || slots.some((list) => list !== slots[0])) return undefined;
    if (asked.every((request) => request!.redundant && request!.suppressedAs !== 'density')) return [];
    return asked[0]!.candidates.flatMap((seat, i) => {
      // Within a range, a bar's least height can put its edge a pixel off the line.
      const pad = (seat.pad ?? asked[0]!.pad ?? VALUE_PAD) - (range ? 1 : 0);
      const rects = asked.map((request) => request!.candidates[i]!.rect);
      const covered = (c: number) => stands.every((stand, k) => {
        const { kind, owner, part, rect } = stand.claims[c]!, request = asked[k]!;
        return rectsOverlap(rect, rects[k]!, pad) && !(kind === 'mark' && isOwnMark(owner, request.owner, request.kind, part));
      });
      return seat.rect.x < 0 || seat.rect.x + seat.rect.w > width || claims.some((_, c) => covered(c)) ? [] : [{ request: asked[0]!, inside: seat.insideFill !== undefined, pad, rects }];
    });
  };
  const open = new Map(requests.map(({ id }) => [id, openSeats(id)]));
  const hidden = new Map(pass.labels.map((label) => [label.id, label.hidden]));
  const printed = pass.labels.flatMap((label) => label.hidden === undefined ? [label.id] : []);
  return requests.some(({ id }) => {
    if (printed.includes(id) || seek && !seek.includes(id)) return false;
    // A thinned row prints every second value from its end. Where it does already, only the full row prints more.
    const row = hidden.get(id) === 'density' ? pass.valueRows.find((ids) => ids.includes(id))?.filter((value) => hidden.get(value) !== 'redundant') ?? [] : [];
    const second = row.filter((_, i) => (row.length - i) % 2 === 1);
    const gained = [id, ...(second.every((value) => printed.includes(value)) ? row : second)];
    const needed = [...printed, ...gained];
    return gained.every((value) => open.get(value)?.some((seat) => needed.every((other) => other === value
      || (open.get(other)?.some((otherSeat) => apart(seat, otherSeat)) ?? true))) ?? true);
  });
}

function layoutVerticalWaterfall(
  data: WaterfallData,
  options: WaterfallOptions,
): Geometry<WaterfallMarks, WaterfallDerived> {
  let geometry = layoutVerticalSeats(data, options, false);
  // The room beside a closing mixed total narrows the steps. Where that costs step values, the chart keeps its width.
  const stepValues = ({ labels }: Labelled) => labels.filter((label) => isStepValue(label) && label.hidden === undefined).length;
  // Only a closing total in two columns took that room.
  const closing = geometry.marks.bars[geometry.marks.bars.length - 1];
  const last = data.items[data.items.length - 1];
  if (last?.segments?.length && (last.type ?? 'delta') !== 'delta' && closing?.segments.some(({ rect }) => rect.x !== closing.segments[0]!.rect.x)
    && geometry.labels.some((label) => isStepValue(label) && label.hidden === 'density')) {
    const wide = layoutVerticalSeats(data, { ...options, [NO_CLOSING_ROOM]: true } as WaterfallOptions, false);
    if (stepValues(wide) > stepValues(geometry)) geometry = wide;
  }
  // A net change on two lines needs a line more over the closing bar. Where that costs a label, it keeps to one line.
  if (hiddenCount(geometry) > 0 && oneLineNetHelps(geometry, options)) {
    const oneLine = layoutVerticalSeats(data, options, true);
    if (missesLabel(oneLine.labels, geometry.labels)) return oneLine;
  }
  return geometry;
}

function layoutVerticalSeats(
  data: WaterfallData,
  options: WaterfallOptions,
  oneLineNet: boolean,
): Geometry<WaterfallMarks, WaterfallDerived> {
  // The annotate pass reports how much vertical headroom was missing to give
  // every CAGR drop leg its minimum length (without it the end leg turns into
  // a stub on closing-heavy bridges). One deterministic
  // re-run with the annotation band widened by exactly that deficit; charts
  // without a deficit return their first pass byte-identically.
  // withBridgeGap sits HERE and not inside prepareWaterfall on purpose:
  // the horizontal path calls that helper too, and applying the gap there would
  // bake it in before the transpose — the exact defect this pass exists to fix,
  // and it would then be applied twice.
  const withBridgeGap = (
    geometry: Geometry<WaterfallMarks, WaterfallDerived>,
  ): Geometry<WaterfallMarks, WaterfallDerived> => ({
    ...geometry,
    scene: insetBridgeEnds(geometry.scene),
  });
  // The cagr band starts at 12 px and grows in 6 px steps while an
  // annotation label finds no seat (up to 60 px: a broken axis keeps less
  // headroom over the top bar) or a leg is short (up to 30 px). A band that
  // grew takes 4 px more, so the label does not touch the key. A label
  // nothing seats gets the 30 px band. A leg still short widens by its
  // deficit.
  let pad = 0;
  let cut = 0;
  const prepare = () => prepareWaterfall(data, options);
  // The bars and their running levels do not depend on the annotation band.
  // A custom measurer can change its inputs between calls.
  const prepared = isCachedTextMeasurer(options.measure ?? defaultMeasurer) ? prepare() : undefined;
  const stand = (band: number, enforceBreakOrder: boolean) => (prepared ?? prepare())(band, enforceBreakOrder, cut, oneLineNet);
  const lay = (band: number, enforceBreakOrder: boolean) => stand(band, enforceBreakOrder).solve();
  let pass = lay(pad, !options.annotations?.length);
  // Two wide bracket labels can meet on the shared row, and the top row seats only one of them. Where
  // the brackets' own seats hide fewer labels, the bridge keeps those seats, as under bracketRow 'span'.
  if (options.bracketRow !== 'span' && options.annotations?.some((a) => a.kind === 'bracket')
    && pass.labels.some((label) => label.id.startsWith('annotation:') && lost(label))) {
    const own = prepareWaterfall(data, { ...options, bracketRow: 'span' })(pad, !options.annotations.length).solve();
    if (hiddenCount(own) < hiddenCount(pass)) return layoutVerticalSeats(data, { ...options, bracketRow: 'span' }, oneLineNet);
  }
  // The brackets' row can stand lower than the top row the bracket room holds. The empty part goes
  // back to the plot in one round: the taller plot lifts the bars, so a cut of the whole gap is
  // always safe. The round is kept only while every bracket stays on its row and no label is newly
  // hidden or warned about.
  if ((pass.bracketSlack ?? 0) >= 1) {
    cut = Math.floor(pass.bracketSlack!);
    const next = lay(pad, !options.annotations?.length);
    if ((next.bracketSlack ?? -1) < 0 || hiddenCount(next) > hiddenCount(pass) || (next.warnings?.length ?? 0) > (pass.warnings?.length ?? 0)) cut = 0;
    else pass = next;
  }
  const cagr = growthArms(options, data);
  const unseated = ({ labels }: Labelled) => labels.some((label) => label.id.startsWith('annotation:') && label.hidden === 'collision');
  while (cagr && pad < 48 && (unseated(pass) || (pad < 18 && pass.annotationLegDeficit > 0))) {
    pad += 6;
    pass = lay(pad, false);
  }
  if (pad > 0) {
    pad = unseated(pass) ? 18 : pad + 4;
    pass = lay(pad, false);
  }
  // A leg short by half a pixel or less reads as full length (as on column); another round
  // would add 3 px of band and could push a fixed card under its plot floor.
  for (let i = 0; i < 3 && pass.annotationLegDeficit > 0.5; i++) {
    pad += Math.ceil(pass.annotationLegDeficit) + 2;
    pass = lay(pad, false);
  }
  // A note or callout the seat cascade could not seat falls to the free-space scan, which
  // draws no leader when it lands over its step. On a broken axis the bars stand 12 px
  // under the key, too close for the far seats that lead back to the step. The band
  // grows in 6 px steps until they open; a chart that gains no seat keeps its first pass.
  const freeSeated = ({ labels }: Labelled) => labels.some((label) => label.id.startsWith('annotation:') && label.slot === 'freeSpot');
  // A grown pass is kept only if every note stays drawn and it raises no new warning: the
  // shorter plot can hide a note that the first pass drew.
  const noteHidden = ({ labels }: Labelled) => labels.some((label) => label.id.startsWith('annotation:') && label.hidden);
  if (!cagr && freeSeated(pass)) {
    const warned = pass.warnings?.length ?? 0;
    for (let grown = 6; grown <= 48; grown += 6) {
      const next = lay(grown, false);
      if (!freeSeated(next) && !noteHidden(next) && (next.warnings?.length ?? 0) <= warned) { pass = next; break; }
    }
  }
  // First settle the annotation band with the original break. A moved break
  // must not change the band search and falsely raise a fixed card's floor.
  if (pass.unsafeBreak) {
    pass = pass.repairBreak!();
    // The repaired break can lift the bars into the band the growth label had, which would
    // send the label to the note at 320 px. The band grows again for
    // the repaired bridge, by the same 6 px steps, before the label gives up its seat.
    if (cagr && unseated(pass)) {
      let repairPad = pad;
      let repaired = pass;
      while (repairPad < 48 && unseated(repaired)) {
        repairPad += 6;
        repaired = lay(repairPad, true);
      }
      if (!unseated(repaired)) {
        const settled = lay(repairPad + 4, true);
        pass = unseated(settled) ? repaired : settled;
      }
    }
  }
  // The growth bracket takes the band over the bridge. Where that hides a label, and the arrow at
  // the bars hides fewer, the total change keeps its arrow (placement 'label').
  if (hiddenCount(pass) > 0 && options.annotations?.some((a) => totalChangeBracket(a, data))) {
    const arrow = layoutVerticalSeats(data, { ...options, annotations: options.annotations.map((a) => (a.kind === 'diff' || a.kind === 'delta') && totalChangeBracket(a, data) ? { ...a, placement: 'label' as const } : a) }, oneLineNet);
    if (hiddenCount(arrow) < hiddenCount(pass) && (unseated(pass) || !unseated(arrow))) return arrow;
  }
  // One step value without a seat takes the row of step values with it. Two things give it one, and each is kept only
  // where it prints more labels and loses none:
  // - A broken axis keeps little headroom over the top bar: the bars stand lower by the few pixels the value lacks.
  // - A value too close to its neighbour's stands just clear of it, further out from its own bar (clearNeighbourValues).
  if (pass.labels.some((label) => isStepValue(label) && (label.hidden === 'collision' || label.hidden === 'density'))) {
    // Visit the smaller rooms first. The first gain ends the search before the other intervals need their bars.
    function* roomsIn(least: number, most: number, left: BridgeStand, right: BridgeStand): Generator<[number, BridgeStand]> {
      if (!canGain(pass, options, [left, right])) return;
      if (most - least <= 2) return yield [most, right];
      const mid = (least + most) / 2, middle = stand(pad + mid, true);
      yield* roomsIn(least, mid, left, middle);
      yield* roomsIn(mid, most, middle, right);
    }
    function* rooms(): Generator<[number, BridgeStand]> {
      const base = stand(pad, true);
      if (options.valueAxis?.break) yield* roomsIn(0, 16, base, stand(pad + 16, true));
      yield [0, base];
    }
    // A caller's measurer still sees every stand before the first label solve.
    for (const [room, trial] of (options.measure ?? defaultMeasurer) === defaultMeasurer ? rooms() : [...rooms()]) {
      const moved = room === 0 ? clearNeighbourValues(trial.requests) : [];
      // The bars stand as they do in `pass`: only a moved value that prints makes a difference.
      const seek = room === 0 && pass.pad === pad && !pass.labels.some((label) => label.hidden === undefined && moved.includes(label.id)) ? moved : undefined;
      if (!canGain(pass, options, [trial], seek)) continue;
      const next = trial.solve();
      if (next.minPlotW > Math.max(next.plotW, pass.minPlotW) || !missesLabel(next.labels, pass.labels) || missesLabel(pass.labels, next.labels)) continue;
      const geometry = withBridgeGap(next.finish());
      // The size floor reads the plot without this room: it never makes the chart taller or refuses it.
      const { plot } = geometry;
      return { ...geometry, [PLOT_FLOOR_RECT]: { ...plot, y: plot.y - room, h: plot.h + room } } as typeof geometry;
    }
  }
  return withBridgeGap(pass.finish());
}

function layoutHorizontalWaterfall(
  data: WaterfallData,
  options: WaterfallOptions,
): Geometry<WaterfallMarks, WaterfallDerived> {
  const authoredAnnotations = options.annotations ?? [];
  const verticalOptions: WaterfallOptions = {
    ...options,
    variant: 'vertical',
    labelPosition: undefined,
    // Offsets are screen pixels, so only the final horizontal solve applies them.
    labelOffsets: undefined,
    annotations: [],
  };
  // No annotations in this pass, so no leg deficit and no second pass.
  const source = prepareWaterfall(data, verticalOptions, false)(0).solve().finish();
  const plot = source.plot;
  const theme = chartTheme(options);
  const measure = options.measure ?? defaultMeasurer;
  // The names read in a left column, so each takes up to 40% of the
  // plot's width at the axis font, then a second line, instead of carrying the
  // vertical row's 45° cut.
  const nameFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const bands = options.columnOverrides;
  const wantedName = bands?.label?.width;
  const wantedValue = bands?.value?.width;
  // The longest word of a name is the name band's floor, so an authored width never cuts one.
  const wordFloor = wantedName === undefined ? 0 : Math.max(48, 20 + Math.ceil(Math.max(0, ...data.items.flatMap((item) => (item.label ?? item.id).split(/\s+/).map((word) => measure(word, nameFont).width)))));
  const valueLabelWidth = Math.max(
    0,
    maxOf(source.labels
      .filter(
        (label) =>
          (label.kind === 'segment' || label.kind === 'total') &&
          !label.hidden,
      )
      .map((label) => label.rect.w)),
  );
  const valuesOff = pointValuesOff(options);
  const automaticRight = valuesOff ? 8 : Math.min(plot.w * 0.18, Math.max(32, valueLabelWidth + 20));
  const valueFloor = valuesOff ? 8 : 32;
  const barRoom = plot.w - HORIZONTAL_BAR_FLOOR;
  const nameBand = wantedName === undefined ? undefined : Math.max(wordFloor, Math.min(wantedName, barRoom - automaticRight));
  const nameBudget = nameBand === undefined ? plot.w * 0.4 - 20 : nameBand - 20;
  const categoryLabels = source.labels.filter((label) => label.kind === 'category');
  // under a render target a name wraps only where its row has the
  // height of two lines, may widen the column to the gutter share, and the
  // column takes its one type step as a whole.
  const barCenters = source.marks.bars.map((bar) => bar.rect.x + bar.rect.w / 2).sort((a, b) => a - b);
  // A name's row is the whole step, so under cases its pitch spans the step's bars.
  const cases = data.cases ?? [];
  const stepBars = Math.max(1, cases.length);
  const stepPitch = barCenters.length > stepBars ? barCenters[stepBars]! - barCenters[0]! : undefined;
  const rowPitch = stepPitch !== undefined ? (stepPitch * plot.h) / plot.w : plot.h;
  const nameLines = rowPitch >= 2 * lineBox(nameFont) + 2 ? 2 : 1;
  const nameColumn = fitColumn(categoryLabels.map((label) => ({
    text: label.title ?? label.text, font: nameFont, maxWidth: nameBudget, maxLines: nameLines,
    wider: nameBand === undefined ? plot.w * GUTTER_MAX_SHARE - 20 : nameBudget, shrink: stepDownFont(theme, nameFont, 'axis', options.target, textScaleOf(options)), target: options.target, textScale: textScaleOf(options), typeRole: 'axis' as const,
  })), measure);
  const names = new Map(categoryLabels.map((label, index) => [label.id, nameColumn[index]!] as const));
  // The vertical row thins its names where the columns crowd (catPlan.keep); a row form gives each
  // name its own row, so every name prints.
  const categoryLabelWidth = Math.max(
    0,
    // Every name the column prints, including one the vertical row lost to its rotation.
    maxOf(source.labels
      .filter((label) => label.kind === 'category')
      .map((label) => names.get(label.id)!.w)),
  );
  const automaticLeft = Math.min(plot.w * GUTTER_MAX_SHARE, Math.max(48, categoryLabelWidth + 20));
  // The value band's unset width is its floor while a name band grows, and an authored value band takes only what the names leave.
  const leftReserve = nameBand ?? automaticLeft;
  const rightReserve = wantedValue === undefined ? automaticRight : Math.max(valueFloor, Math.min(wantedValue, Math.max(automaticRight, barRoom - leftReserve)));
  const bandsCapped = (wantedName !== undefined && leftReserve < wantedName && wantedName > wordFloor) || (wantedValue !== undefined && rightReserve < wantedValue && wantedValue > valueFloor);
  const horizontalPlot: Rect = {
    x: plot.x + leftReserve,
    y: plot.y,
    w: Math.max(80, plot.w - leftReserve - rightReserve),
    h: plot.h,
  };
  const transformPoint = (x: number, y: number) => ({
    x:
      horizontalPlot.x +
      ((plot.y + plot.h - y) / plot.h) * horizontalPlot.w,
    y:
      horizontalPlot.y +
      ((x - plot.x) / plot.w) * horizontalPlot.h,
  });
  const transformRect = (rect: Rect): Rect => {
    const a = transformPoint(rect.x, rect.y);
    const b = transformPoint(rect.x + rect.w, rect.y + rect.h);
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(b.x - a.x),
      h: Math.abs(b.y - a.y),
    };
  };
  const transformRectKeepSize = (rect: Rect): Rect => {
    const center = transformPoint(rect.x + rect.w / 2, rect.y + rect.h / 2);
    return { x: center.x - rect.w / 2, y: center.y - rect.h / 2, w: rect.w, h: rect.h };
  };
  const slotMap: Record<string, string> = {
    outsideTop: 'outsideRight',
    outsideTopShifted: 'outsideRightShifted',
    outsideBottom: 'outsideLeft',
    outsideBottomShifted: 'outsideLeftShifted',
    below: 'left',
    belowShifted: 'leftShifted',
    outsideRight: 'below',
    outsideLeft: 'above',
  };
  const mapSlot = (slot: string): string => slotMap[slot] ?? slot;
  const protectedNodeIds = new Set<Id>();
  Object.values(source.frame).forEach((value) => {
    if (typeof value === 'string') protectedNodeIds.add(value);
    else if (Array.isArray(value)) value.forEach((id) => protectedNodeIds.add(id));
  });
  source.legend?.items.forEach((item) => {
    protectedNodeIds.add(item.swatchNodeId);
    protectedNodeIds.add(item.labelId);
  });
  // Vertical labels are solved again below; only transform the retained marks and frame.
  const generatedLabelNodeIds = new Set(
    source.labels.flatMap((label) => [
      `label:${label.id}`,
      `leader:${label.id}`,
      `swatch:${label.id}`,
    ]),
  );
  const scene = source.scene.filter((node) => !generatedLabelNodeIds.has(node.id)).map((node): SceneNode => {
    // Every frame node (a wrapped subtitle's second line included) stays where the frame put it.
    if (protectedNodeIds.has(node.id) || node.id.startsWith('frame:')) return node;
    if (node.t === 'rect') return { ...node, rect: transformRect(node.rect) };
    if (node.t === 'line') {
      const from = transformPoint(node.x1, node.y1);
      const to = transformPoint(node.x2, node.y2);
      return { ...node, x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    }
    // Annotations are suppressed above, generated labels are removed, and
    // frame/legend nodes are protected. Waterfall marks and break glyphs
    // contain only rectangles and lines. Fail if a future mark changes that.
    throw new Error(`horizontal waterfall cannot transpose unexpected '${node.t}' node '${node.id}'`);
  });
  const marks: WaterfallMarks = {
    bars: source.marks.bars.map((bar) => ({
      ...bar,
      rect: transformRect(bar.rect),
      segments: bar.segments.map((segment) => ({
        ...segment,
        rect: transformRect(segment.rect),
      })),
    })),
    connectors: source.marks.connectors.map((connector) => ({ ...connector })),
  };
  const axes = source.axes.map((axis) => ({
    ...axis,
    axis: axis.axis === 'x' ? ('y' as const) : ('x' as const),
    ticks: axis.ticks.map((tick) => ({
      ...tick,
      pos:
        axis.axis === 'x'
          ? transformPoint(tick.pos, plot.y).y
          : transformPoint(plot.x, tick.pos).x,
    })),
  }));
  const nonLabelOccupied = source.debug.occupied
    .filter((entry) => entry.kind !== 'label')
    .map((entry) =>
      entry.kind === 'frame' || entry.kind === 'legend'
        ? entry
        : { ...entry, rect: transformRect(entry.rect) },
    );
  const occupied = createOccupiedIndex(horizontalPlot);
  nonLabelOccupied.forEach((entry) =>
    occupied.claim(entry.rect, entry.kind, entry.owner, entry.part),
  );
  const barById = new Map(marks.bars.map((bar) => [bar.id, bar]));
  const highlights = new Set(resolveHighlight(options.highlight));
  const fontForLabel = (label: PlacedLabel): FontSpec => label.kind === 'category'
    ? names.get(label.id)?.font ?? nameFont
    : { family: theme.type.family, ...theme.type.label,
      // A highlighted step's value is bold at the label size, as the totals are (the vertical bridge's strongFont).
      ...(label.kind === 'total' || (label.id.startsWith('sum:') && highlights.has(label.owner.categoryId ?? '')) ? { weight: emphasisWeight(theme) } : { size: Math.min(theme.type.label.size, secondaryType(theme).size) }) };
  const slivers = new Set<string>();
  const labelRequests: LabelRequest[] = source.labels.map((label) => {
    const name = label.kind === 'category' ? names.get(label.id)! : undefined;
    const textSize = measure(label.text, fontForLabel(label));
    const transformed = { ...transformRectKeepSize(label.rect), w: name?.w ?? textSize.width, h: name?.h ?? textSize.height };
    // A case's bar is '<item>:<case>'; a step's name centres on all the step's bars.
    const { categoryId, seriesId } = label.owner;
    const bar = categoryId
      ? barById.get(seriesId === undefined ? categoryId : `${categoryId}:${seriesId}`)
      : undefined;
    const firstCase = categoryId !== undefined && cases.length > 0 ? barById.get(`${categoryId}:${cases[0]!.id}`) : undefined;
    const lastCase = categoryId !== undefined && cases.length > 0 ? barById.get(`${categoryId}:${cases.at(-1)!.id}`) : undefined;
    // A value of one segment sits on that segment's rect, not on the whole bar's.
    const segment = label.kind === 'segment' && label.owner.segmentId !== undefined
      ? bar?.segments.find((candidate) => candidate.id === label.owner.segmentId)
      : undefined;
    const box = segment?.rect ?? bar?.rect;
    const rowCenter = box
      ? box.y + box.h / 2
      : firstCase && lastCase
        ? (firstCase.rect.y + lastCase.rect.y + lastCase.rect.h) / 2
        : transformed.y + transformed.h / 2;
    const onRow = (x: number): Rect => ({ x, y: rowCenter - transformed.h / 2, w: transformed.w, h: transformed.h });
    const outsideRight = onRow((box ? box.x + box.w : transformed.x + transformed.w) + 8);
    const insideCenter = onRow(box ? box.x + box.w / 2 - transformed.w / 2 : transformed.x);
    const outsideLeft = onRow((box ? box.x : transformed.x) - transformed.w - 8);
    // A segment of a stack has no outside seat: beside the bar it would read as the step's value or as
    // another segment's. Sub-rows of a mixed-sign step keep the seats that clear their siblings.
    const siblings = segment ? bar!.segments.filter((other) => other !== segment) : [];
    const stackedRow = siblings.every((other) => Math.abs(other.rect.y - segment!.rect.y) < 0.5);
    const segmentNode = segment ? source.scene.find((node) => node.id === `mark:${label.owner.categoryId}:${segment.id}`) : undefined;
    const segmentInside: Partial<SlotCandidate> = segmentNode?.t === 'rect' && segmentNode.fill && segmentNode.pattern !== 'hollow'
      ? { insideFill: effectiveFill(paintColor(theme, segmentNode.fill), segmentNode.pattern, theme), insidePaint: segmentNode.fill, insidePattern: segmentNode.pattern }
      : { needsBacking: true };
    const cut = segment && scene.find((node) => node.t === 'line' && node.part === 'barBreak' && node.owner.categoryId === categoryId && node.y1 < rowCenter && rowCenter < node.y2);
    const parts = cut?.t === 'line' ? breakParts('horizontal', segment!.rect, { width: transformed.w, height: transformed.h }, (cut.x1 + cut.x2) / 2, () => [segment!.rect], false) ?? [] : [];
    if (segment && stackedRow && siblings.length > 0 && label.hidden !== 'redundant'
      && segmentTooShort(options.labelDensity ?? 'smart', box!.w, transformed.w, options.labelPlacements?.[label.id], 8)) slivers.add(label.id);
    const mixedTotal = segment !== undefined && !stackedRow && /total$/.test(data.items.find((item) => item.id === categoryId)?.type ?? '');
    const upper = mixedTotal && siblings.every((other) => other.rect.y >= box!.y - 0.5);
    const columnDigits = mixedTotal && transformed.h > box!.h ? digitSeat(box!, label.text, textSize, measure.capHeight?.(fontForLabel(label)), fontForLabel(label).size, 2) : undefined;
    const candidates: SlotCandidate[] =
      label.kind === 'category'
        ? [{ slot: 'left', rect: onRow(horizontalPlot.x - transformed.w - 8), penalty: 0 }]
        : [
            // Case rows stand 1-2 px apart, so a value beside a shorter bar sits within the context pad of the longer one.
            { slot: 'outsideRight', rect: outsideRight, penalty: 0, ...(seriesId === undefined ? {} : { pad: 0 }) },
            ...parts.map((part, index) => ({ slot: `insidePart${index}`, rect: { ...insideCenter, x: part.x + part.w / 2 - transformed.w / 2 }, penalty: index / 2, ...segmentInside })),
            // A value sits inside only with 4 px per side; wider, it would cross the bar's edge.
            ...(!box || transformed.w + 8 <= box.w ? [{ slot: 'insideCenter' as const, rect: insideCenter, penalty: 1, ...(segment ? segmentInside : { needsBacking: true }), ...(stackedRow || transformed.h > box!.h ? {} : { pad: 0 }) }] : []),
            { slot: 'outsideLeft', rect: outsideLeft, penalty: 2 },
            // A row under its text's height holds the digits; else the value stands beside its sub-row, turned away from the sibling's.
            ...(columnDigits ? [{ slot: 'insideDigits' as const, rect: columnDigits, penalty: 1.5, pad: 0, ...segmentInside }] : []),
            ...(mixedTotal ? [outsideLeft, outsideRight].map((seat, k) => ({ slot: k === 0 ? 'outsideLeft' as const : 'outsideRight' as const, penalty: 2 + k, pad: 0,
              rect: { ...seat, y: upper ? box!.y + box!.h - transformed.h : box!.y } })) : []),
            ...(upper ? [{ slot: 'above' as const, rect: { ...insideCenter, y: box!.y - transformed.h - 2 }, penalty: 4, pad: 0 }] : []),
          ].filter((candidate) => !segment || candidate.slot.startsWith('inside')
            || (!stackedRow && !siblings.some((other) => rectsOverlap(candidate.rect, other.rect))));
    const authoredPin = options.labelPlacements?.[label.id];
    const request: LabelRequest = {
      id: label.id,
      kind: label.kind,
      owner: label.owner,
      text: name ? label.title ?? label.text : label.text,
      ...(label.shows ? { shows: label.shows } : {}),
      lines: name ? name.lines : label.lines,
      // The names stand flush right at the axis, so the lines of a wrapped name do too.
      ...(label.kind === 'category' && (name ? name.lines : label.lines).length > 1 ? { align: 'end' as const } : {}),
      ...(name?.title !== undefined ? { title: name.title } : !name && label.title !== undefined ? { title: label.title } : {}),
      font: fontForLabel(label),
      priority: label.priority,
      ...(authoredPin ? { pinnedSlot: mapSlot(authoredPin) } : {}),
      candidates,
      ...((label.hidden === 'redundant' || slivers.has(label.id)) && label.kind !== 'category' ? { redundant: true } : {}),
      ...(label.swatch ? { swatch: label.swatch } : {}),
      ...(label.claimIds ? { claimIds: label.claimIds } : {}),
    };
    if (!hasLabelPosition(options) || !bar || !/^(sum|total):/.test(label.id) || authoredPin) return request;
    const item = data.items.find(item => item.id === categoryId);
    const segmented = (item?.segments?.length ?? 0) > 0 || bar.segments.length > 1;
    if (segmented) return request;
    const mark = scene.find(node => node.id === bar.segments[0]?.nodeId);
    const level = source.derived.levels[bar.id]!;
    const pattern = mark?.t === 'rect' && mark.pattern !== 'hollow' ? mark.pattern : undefined;
    const paint = mark?.t === 'rect' ? mark.fill : undefined;
    const positioned = positionBarLabel(request, options, {
      rect: bar.rect, size: { width: transformed.w, height: transformed.h }, orientation: 'horizontal',
      endPositive: Math.abs(Math.max(level.start, level.end)) >= Math.abs(Math.min(level.start, level.end)),
      zero: level.start === level.end, edgeGap: 4, outsideGap: 8,
      fallback: label.id.startsWith('sum:') ? 'bridge' : undefined,
      insidePaint: paint, insidePattern: pattern,
      insideFill: paint ? effectiveFill(paintColor(theme, paint), pattern, theme) : theme.color.background,
    });
    // A seat the option adds left of the plot would take its row's name and refuse the chart.
    return { ...positioned, candidates: positioned.candidates.filter(candidate => candidate.slot !== 'outsideBarLeft' || candidate.rect.x >= horizontalPlot.x) };
  });
  const horizontalPins = Object.fromEntries(
    Object.entries(options.labelPlacements ?? {}).map(([id, slot]) => [id, mapSlot(slot)]),
  );
  const solved = solveLabels(labelRequests, occupied, labelCtx(theme, source.size, options, {
    focus: undefined,
    pins: horizontalPins,
    measure,
    plot: horizontalPlot,
    labelPad: VALUE_PAD,
  }));
  const labels = solved.placed;
  // The withheld values keep their texts; a one-segment step's drawn value is the one this solve drew.
  marks.shown = [...(source.marks.shown ?? []).filter((mark) => !mark.drawn), ...oneSegmentShown(marks.bars, labels, cases.length > 0)];
  // The sign bridge's value ink outside the bar, as vertically.
  if (isSignBridge(theme, options)) {
    for (const label of labels) {
      const id = label.id.startsWith('sum:') ? label.id.slice('sum:'.length) : undefined;
      const level = id === undefined ? undefined : source.derived.levels[id];
      const tone = level ? stepTone(level.end - level.start, data.items.find((it) => it.id === label.owner.categoryId)?.direction) : 'neutral';
      if (tone !== 'neutral' && !label.slot?.startsWith('inside')) label.ink = options.colorblindSafe === true ? colorblindPaint(tone) : { token: tone };
    }
  }
  pushAll(scene, labelsToNodes(theme, labels, fontForLabel, scene));
  const bandWarnings: LintWarning[] = [
    ...generatedIdWarnings('waterfall', 'columnOverrides', bands, ['label', 'value']),
    ...((wantedName !== undefined && wantedName < wordFloor) || (wantedValue !== undefined && wantedValue < valueFloor) ? [{ code: 'generated-column-width-floored', severity: 'warn' as const, field: ['options', 'columnOverrides'],
      message: 'an authored band is narrower than its text needs, so it was raised', suggest: 'Use a larger width, or leave the width out.' }] : []),
    ...(bandsCapped ? [{ code: 'generated-column-width-capped', severity: 'warn' as const, field: ['options', 'columnOverrides'],
      message: `the authored bands leave the bars under ${HORIZONTAL_BAR_FLOOR} px of the ${Math.round(plot.w)} px plot, so they were reduced`, suggest: 'Use smaller widths, or give the chart more width.' }] : []),
  ];
  const segmentNames = new Map(data.items.flatMap((item) => (item.segments ?? []).map((seg) => [seg.id, seg.label ?? seg.id] as const)));
  const sliverWarning: LintWarning[] = [];
  warnSliverLabels(sliverWarning, labels.filter((label) => slivers.has(label.id)).map((label) => `${segmentNames.get(label.owner.segmentId!)} in ${data.items.find((item) => item.id === label.owner.categoryId)?.label}`),
    'widen the chart, or shorten the values with a coarser format');
  const annotationWarning: LintWarning[] =
    authoredAnnotations.length === 0
      ? []
      : [
          {
            code: 'horizontal-annotations-unsupported',
            severity: 'warn',
            message: `horizontal waterfall does not support ${[...new Set(authoredAnnotations.map((annotation) => `'${annotation.kind}'`))].join(', ')}; annotations suppressed`,
            suggest: 'remove the annotation or use variant:vertical',
          },
        ];
  // The vertical helper's tick-band receipt does not survive the transpose:
  // its category labels become the left label column. A receipt describing
  // a band this orientation never draws would be a false claim, so it is
  // stripped, not forwarded.
  const { tickBand: _verticalTickBand, ...horizontalDerived } = source.derived;
  // A horizontal bridge is a row form. Its narrowest canvas holds the name column, a bar
  // run of 80 px (the plot floor above) and the value reserve, beside the chrome around the plot.
  // The column counts each name uncut (a cut name is a defect), and it may take at most
  // GUTTER_MAX_SHARE of the plot. A name too wide for one line takes two, and its row the height
  // of two lines: each row needs its name lines and the solver's pad, so the automatic height
  // grows until no name collides with its neighbour.
  const uncutWidth = (label: PlacedLabel, lines: number): number => {
    const font = names.get(label.id)!.font;
    const cut = (width: number) => fitText(label.title ?? label.text, font, width, lines, measure, { target: options.target, textScale: textScaleOf(options), typeRole: 'axis' }).title !== undefined;
    let [lo, hi] = [0, 600];
    if (cut(hi)) return hi;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (cut(mid)) lo = mid;
      else hi = mid;
    }
    return hi;
  };
  const oneLine = Math.max(0, maxOf(categoryLabels.map((label) => uncutWidth(label, 1))));
  const twoLines = oneLine + 20 > plot.w * GUTTER_MAX_SHARE;
  // The narrowest canvas sets its names on two lines; a wider one may keep them on one.
  const nameNeed = Math.max(0, maxOf(categoryLabels.map((label) => uncutWidth(label, 2))));
  const minPlotW = Math.max(Math.max(48, nameNeed + 20) + MIN_COMPACT_PLOT + Math.max(32, valueLabelWidth + 20), (nameNeed + 20) / GUTTER_MAX_SHARE);
  // The row pitch is the band step turned on its side (rowPitch above), so the plot height scales with it.
  const rowsNeed = Math.max(
    ((twoLines ? 2 : 1) * lineBox(nameFont) + 2) * (stepPitch !== undefined ? plot.w / stepPitch : 1),
    // Each case bar is a row of its own for its value.
    cases.length > 0 && barCenters.length > 1 ? (lineBox(nameFont) + 2) * (plot.w / (barCenters[1]! - barCenters[0]!)) : 0,
  ) + 1;
  const measured = bandSizing('waterfall', source.size, plot.w, NATURAL_BAND_STEP, minPlotW);
  if (source.sizing?.[HEIGHT_STRUCTURE]) measured[HEIGHT_STRUCTURE] = true;
  return {
    ...source,
    sizing: { ...measured, minHeight: Math.max(measured.minHeight, Math.ceil(source.size.height - plot.h + rowsNeed)) },
    derived: horizontalDerived,
    plot: horizontalPlot,
    // Applied here, after transformPoint has produced final device coordinates
    // and after the label solve has pushed its nodes, so the gap is 1 device
    // unit measured on screen in this orientation too.
    scene: insetBridgeEnds(scene),
    labels,
    axes,
    annotations: [],
    marks,
    a11y: a11yDescription(options, chartString(options, 'horizontalWaterfall'), source.a11y.counts),
    warnings: [
      ...source.warnings.filter((warning) => warning.code !== 'label-hidden'),
      ...solved.warnings,
      ...sliverWarning,
      ...annotationWarning,
      ...bandWarnings,
    ],
    debug: {
      occupied: occupied.snapshot(),
      decisions: solved.decisions,
    },
  };
}

/** Cap height of lining digits as a share of the font size (Helvetica, Inter: 0.72). */
const DIGIT_CAP = 0.72;

/** Two significant digits, rounded down: 1,284.6 -> 1,200. */
function floorTwoDigits(value: number): number {
  const unit = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.floor(value / unit + 1e-9) * unit;
}

/**
 * A step under this share of the axis top draws as a sliver on a whole axis.
 * Set from the fixture bridges: the bridges that read better broken have a
 * median step of at most 0.125 of the top (pvm 0.065-0.087, two-case 0.051,
 * sign-bridge 0.125); the ones that read well whole have 0.161 or more
 * (repeated-segment-key 0.161, cost-bridge 0.167, single-delta 0.200).
 */
const SLIVER_STEP = 0.15;

/**
 * The break requested by `valueAxis.break: 'auto'` when its smallest total is at
 * least twice the span of the running level, every level is positive and the
 * median step would be a sliver on a whole axis (SLIVER_STEP).
 * `to` sits a quarter span under the lowest level; `from` keeps the stub under
 * the break at most 0.4 of the visible span, so the steps get over half the plot.
 */
function automaticBreak(
  allItems: readonly NormItem[],
  levels: WaterfallDerived['levels'],
  totals: WaterfallDerived['totals'],
  line: { lo: number; hi: number } | null,
): LinearBreak | undefined {
  const deltas = allItems.filter((it) => it.type === 'delta');
  const totalValues = allItems.filter((it) => it.type !== 'delta').map((it) => totals[it.id]!);
  if (deltas.length === 0 || totalValues.length === 0) return undefined;
  const deltaLevels = deltas.flatMap((it) => {
    const level = levels[it.id]!;
    return [level.start, level.end, level.min ?? level.start, level.max ?? level.end];
  });
  const running = [...deltaLevels, ...totalValues];
  const runLo = minOf(running);
  const runHi = maxOf(running);
  const span = runHi - runLo;
  const totalMin = minOf(totalValues);
  const steps = deltas.map((it) => Math.abs(levels[it.id]!.end - levels[it.id]!.start)).sort((a, b) => a - b);
  const medianStep = steps[Math.floor(steps.length / 2)]!;
  if (!(runLo > 0) || !(span > 0) || !(totalMin >= 2 * span) || !(medianStep < SLIVER_STEP * runHi)) return undefined;
  const to = floorTwoDigits(runLo - span / 4);
  const from = floorTwoDigits(Math.min(totalMin * 0.05, (runHi - to) * 0.4));
  const axisBreak = { from, to };
  const drawn = [...deltaLevels, ...(line ? [line.lo, line.hi] : [])];
  return invalidLinearBreakReason([0, runHi], axisBreak, drawn) ? undefined : axisBreak;
}

/**
 * Gives a step value that stands beside a neighbour's value on nearly the same height a first seat just clear of
 * it, further out from its own bar. The value nearest its bars settles first, so a staircase of values keeps its order.
 * Returns the values that got one.
 */
function clearNeighbourValues(requests: LabelRequest[]): Id[] {
  const moved: Id[] = [];
  for (const slot of ['outsideTop', 'outsideBottom']) {
    const out = slot === 'outsideTop' ? -1 : 1;
    const settled: Rect[] = [];
    const values = requests.filter((request) => /^(sum|total):/.test(request.id) && request.candidates[0]?.slot === slot)
      .sort((a, b) => out * (a.candidates[0]!.rect.y - b.candidates[0]!.rect.y));
    for (const request of values) {
      const natural = request.candidates[0]!;
      let { rect } = natural;
      for (const other of settled) {
        if (rect.x < other.x + other.w + SERIES_VALUE_GAP && other.x < rect.x + rect.w + SERIES_VALUE_GAP && rect.y < other.y + other.h + 2 && other.y < rect.y + rect.h + 2) {
          rect = { ...rect, y: out < 0 ? other.y - rect.h - 2 : other.y + other.h + 2 };
        }
      }
      if (rect !== natural.rect && isStepValue(request)) {
        request.candidates = [{ ...natural, rect }, ...request.candidates];
        moved.push(request.id);
      }
      settled.push(isStepValue(request) ? rect : natural.rect);
    }
  }
  return moved;
}

type BracketSteps = { i: number; j: number; sum: number; steps: { id: Id; value: number }[] };
type BracketSpan = BracketSteps | BracketSpanError;

function waterfallBracketSteps(items: NormItem[], hasCases: boolean, fromId: Id, toId: Id): BracketSpan {
  if (hasCases) return { code: 'bracket-cases', error: 'a bridge with cases has no one sum to print' };
  const i = items.findIndex(item => item.id === fromId);
  const j = items.findIndex(item => item.id === toId);
  if (i < 0 || j < 0) return { code: 'bad-anchor', error: `unknown step '${i < 0 ? fromId : toId}'; valid step ids: ${items.map(item => item.id).join(', ')}` };
  if (i > j) return { code: 'bracket-span-order', error: `'${fromId}' comes after '${toId}'; give the earlier step as from` };
  const span = items.slice(i, j + 1);
  const total = span.find(item => item.type !== 'delta');
  if (total) return { code: 'bracket-span-total', error: `step '${total.id}' is a total, so the span has no one sum; bracket only delta steps` };
  // At a large running balance, level differences can lose a small step.
  const steps = span.map(item => ({ id: item.id, value: compensatedSum(item.segments.map(segment => segment.value)) }));
  return { i, j, sum: compensatedSum(steps.map(step => step.value)), steps };
}

interface BridgePass {
  labels: PlacedLabel[];
  warnings: LintWarning[];
  finish(): Geometry<WaterfallMarks, WaterfallDerived>;
  annotationLegDeficit: number;
  /** The annotation band it was laid out with. */
  pad: number;
  /** The plot width, and the narrowest one in which the printed values still read. */
  plotW: number;
  minPlotW: number;
  /** The rows of step values and totals that thin together. */
  valueRows: Id[][];
  unsafeBreak?: boolean;
  bracketSlack?: number;
  repairBreak?: () => BridgePass;
}

/** A bridge with its bars drawn and its labels not yet solved. */
interface BridgeStand {
  requests: LabelRequest[];
  /** What the bars, lines and frame claim. */
  claims: OccupiedClaim[];
  /** The canvas width. */
  width: number;
  /** Where the drawn axis break ends. The height can move it. */
  breakTo?: number;
  /** Whether more room over the bars moves every bar, line and seat in a straight line. */
  straight: boolean;
  solve(): BridgePass;
}

/** `oneLineNet`: the net change stands on one line first, even where that is too wide. */
type WaterfallBandDraw = (extraAnnPad: number, enforceBreakOrder?: boolean, bracketCut?: number, oneLineNet?: boolean) => BridgeStand;

function prepareWaterfall(data: WaterfallData, options: WaterfallOptions, categoryRow = true): WaterfallBandDraw {
  const build = () => prepareWaterfallData(data, options, categoryRow);
  if (!categoryRow || !isCachedTextMeasurer(options.measure ?? defaultMeasurer) || !growthArms(options, data)) return build()(options);

  // The host tries several canvas heights with the same data and format.
  // Each height still owns its frames, claims and annotation-band trials.
  const size = resolveSize(options.size);
  const key = JSON.stringify(['waterfall-data', size.width, layoutStepKey(), currentSmallValues(), formatScopeKey(options)]);
  type Entry = { settings: WaterfallOptions; atHeight: ReturnType<typeof build> };
  const entries = requestMemo(data, key, (): Entry[] => []);
  const { size: _canvas, ...settings } = options;
  let saved = entries.find(entry => sameContent(entry.settings, settings));
  if (!saved) {
    saved = { settings, atHeight: build() };
    entries.push(saved);
  }
  return saved.atHeight(options);
}

function prepareWaterfallData(data: WaterfallData, options: WaterfallOptions, categoryRow: boolean) {
  const fmtPlain = (value: number, settings: Parameters<typeof plainNumber>[1] = {}) => plainNumber(value, { locale: options.locale?.language, ...settings });
  const warnings: LintWarning[] = [];
  const theme = chartTheme(options);
  const paletteRamp = chartPalette(theme, options.palette, warnings);
  const measure = options.measure ?? defaultMeasurer;
  const highlights = new Set(resolveHighlight(options.highlight));
  // Sign colouring: totals in color.total, each step in its
  // sign's fill with its signed label in the sign's ink, on dotted meta
  // connectors. A theme names it once for every bridge, the pvm included.
  const signBridge = isSignBridge(theme, options);
  const signSteps = stepsBySign(theme, options);
  const connectorStroke: Paint = { token: signBridge ? 'inkMeta' : 'leader' };
  const connectorDash = dashToken(theme, signBridge ? 'dotted' : 'reference');
  // A warm red or orange accent on a bridge step reads as a loss, whatever
  // the sign of the step.
  const paintWarningRules: PaintWarningRule[] = highlights.size > 0 ? [{ kind: 'highlight-reads-as-loss', chart: 'waterfall', before: warnings.length }] : [];
  if (paintWarningRules.length) warnings.push(...highlightPaintWarnings(theme, 'waterfall'));

  // ---- normalize ----
  if (!data || !Array.isArray(data.items) || data.items.length === 0) {
    throw new NormalizeError('empty-data', 'items', 'waterfall requires at least one item', undefined, undefined, ['data', 'items']);
  }
  // A multi-case bridge normalises each case's values as items '<item>:<case>'
  // whose one segment is the case; `items` keeps one per step for the band,
  // the names and the ids.
  const cases = data.cases ?? [];
  // A case bar's id is '<item>:<case>'. With no colon in a case id the case
  // is what follows the last colon, so no two bars share an id: item 'a' in
  // case 'b:c' and item 'a:b' in case 'c' would both be 'a:b:c'.
  const colonCase = cases.findIndex((c) => c.id.includes(':'));
  if (colonCase >= 0) {
    throw new NormalizeError('waterfall-case-id-colon', `cases[${colonCase}].id`, `case id '${cases[colonCase]!.id}' holds ':', which joins an item id to its case id in the bars, levels and claims ('<item>:<case>'), so two bars could share one id`, 'give the case an id without a colon', undefined, ['data', 'cases', colonCase, 'id']);
  }
  const caseItems = cases.map((c, k) => data.items.map((raw, i) => caseItem(raw, i, c.id, k)));
  const items = cases.length > 0 ? data.items.map((raw, i) => ({ ...caseItems[0]![i]!, id: raw.id })) : data.items.map(normalizeItem);
  const allItems = cases.length > 0 ? caseItems.flat() : items;
  // Emphasis matches item ids only; pvm lands here with its bridge items.
  for (const id of highlights) {
    if (items.some((it) => it.id === id)) continue;
    warnings.push({
      code: 'highlight-unknown-id',
      severity: 'warn',
      message: `highlight '${id}' names no bar of this bridge and emphasises nothing`,
      suggest: `highlight one of the bar ids: ${items.map((it) => it.id).join(', ')}`,
      field: ['options', 'highlight'],
    });
  }
  // An authored example controls precision. Otherwise the bridge shares
  // one precision across its values and segments.
  const authoredValues = allItems.flatMap((it) => [it.checkValue, ...[...it.segments, ...it.totalSegments ?? []].map((seg) => seg.value)]);
  const raster = seriesRasterFormatter(options.format, authoredValues, options.locale?.language, options.unit);
  const { fmtSigned } = raster;
  // A signed example marks the steps; a total is a level and prints without a plus or direction glyph.
  const fmt = raster.spec.signed ? (value: number) => formatWithSpec(value, levelFormatSpec(raster.spec)) : raster.fmt;
  // A check value is an authored number the bridge does not draw: the bar
  // draws the sum. Off by more than the summed numbers' own rounding allows
  // (half a unit of the finest decimal place THEY are written to, once per
  // summand) it is a mismatch. Off by less it is still a second number, and an
  // integer input can be an exact count, so it is disclosed: an info message
  // and a reading note name both. Only the numbers this check adds up count, so
  // a precise step elsewhere does not tighten it. Both print at that precision
  // (or the check value's own, when finer), so they never read alike, and a
  // mismatch never reads "10.254231 ≠ 10.25". Returns undefined when they agree.
  const checkValueNotes: string[] = [];
  const checkAgainstSum = (supplied: number, computed: number, summed: number[]) => {
    const gap = Math.abs(supplied - computed);
    // Safe integers compare exactly, but only when every summand and every partial sum is one:
    // a fraction added to an integer near 1e15 rounds away in the float sum. Otherwise allow the summands' binary rounding.
    let partial = 0;
    const exact = Number.isSafeInteger(supplied) && summed.every((value) => Number.isSafeInteger(value) && Number.isSafeInteger(partial += value));
    const noise = exact ? 0 : sumRoundoff(summed);
    if (gap <= noise) return undefined;
    const decimals = Math.max(0, maxOf(summed.map(authoredDecimals)));
    // A diagnostic prints at its inputs' own precision, past the four-decimal cap, so two different numbers never read alike.
    const shown = Math.max(decimals, authoredDecimals(supplied));
    const printed: [string, string] = [fmtPlain(supplied, { decimals: shown, automatic: false }), fmtPlain(computed, { decimals: shown, automatic: false })];
    return { printed, withinRounding: gap <= summed.length * 0.5 * 10 ** -decimals + noise };
  };
  const discloseRoundedCheck = (it: NormItem, k: number | undefined, printed: [string, string], what: 'checkTotalNote' | 'checkSegmentsNote') => {
    const name = k === undefined ? it.label : `${it.label} (${cases[k]!.label ?? cases[k]!.id})`;
    warnings.push({
      code: 'check-value-rounded',
      severity: 'info',
      message: `${it.type} '${it.id}': supplied ${printed[0]} differs from the computed ${printed[1]} by less than its inputs' rounding; the computed ${printed[1]} is drawn and a note names both`,
      owner: { categoryId: it.id },
    });
    checkValueNotes.push(chartString(options, what, { v1: name, v2: printed[1], v3: printed[0] }));
  };

  // Segment ids are series identities: one canonical label/color assignment
  // is reused by every item and by the legend.
  const segmentCatalog = new Map<
    string,
    { id: Id; label?: string; colorRole?: string; fill?: string; scenario?: string; slot: number }
  >();
  // A segment id keeps one fill: the first authored one paints its bars, its key swatch and a derived total's part.
  const fillConflicts = new Set<Id>();
  for (const it of items) {
    for (const seg of it.authoredSegments ? it.segments : it.totalSegments ?? []) {
      const known = segmentCatalog.get(seg.id);
      if (!known) {
        segmentCatalog.set(seg.id, {
          id: seg.id,
          label: seg.label,
          colorRole: seg.colorRole,
          fill: seg.fill,
          scenario: seg.scenario,
          slot: segmentCatalog.size,
        });
        continue;
      }
      const conflicts = [
        known.label && seg.label && known.label !== seg.label ? `label '${seg.label}'` : null,
        known.colorRole && seg.colorRole && known.colorRole !== seg.colorRole
          ? `colorRole '${seg.colorRole}'`
          : null,
        known.fill && seg.fill && known.fill !== seg.fill && !fillConflicts.has(seg.id)
          ? `fill '${seg.fill}'`
          : null,
      ].filter((v): v is string => v !== null);
      if (known.fill && seg.fill && known.fill !== seg.fill) fillConflicts.add(seg.id);
      if (conflicts.length > 0) {
        warnings.push({
          code: 'segment-identity-mismatch',
          severity: 'warn',
          message: `segment '${seg.id}' reuses ${conflicts.join(' and ')}; first authored identity wins`,
          owner: { categoryId: it.id, segmentId: seg.id },
        });
      }
      if (!known.label && seg.label) known.label = seg.label;
      if (!known.colorRole && seg.colorRole) known.colorRole = seg.colorRole;
      if (!known.fill && seg.fill) known.fill = seg.fill;
      if (!known.scenario && seg.scenario) known.scenario = seg.scenario;
    }
  }

  // Segment identities that share a colour role take distinct steps of it. Identities with
  // one label and one role are one segment to the reader: they share a step and one key.
  const roleKey = (identity: { id: Id; label?: string; colorRole?: string }) => `${identity.label ?? identity.id}\u0000${identity.colorRole}`;
  const roleSteps = colorRolePaints([...new Map([...segmentCatalog.values()].map((identity) => [roleKey(identity), { id: roleKey(identity), colorRole: identity.colorRole, fill: identity.fill }])).values()]);
  const segmentRoles = new Map([...segmentCatalog.values()].flatMap((identity) => roleSteps.has(roleKey(identity)) ? [[identity.id, roleSteps.get(roleKey(identity))!]] : []));
  const fixedKeys: LegendItemInput[] = [];
  if (items.some(it => it.type !== 'delta' && !it.authoredSegments)) fixedKeys.push({ id: '__keyTotal', label: chartString(options, 'total'), paint: { token: 'total' } });
  const segmentPaints = new Map(distinguishSeries([
    ...fixedKeys,
    ...[...segmentCatalog.values()].map(identity => ({
      id: identity.id, label: identity.label ?? identity.id, paint: rawIdentityPaint(identity), pattern: scenarioPattern(identity.scenario),
    })),
  ], new Set([...fixedKeys.map(key => key.id), ...[...segmentCatalog.values()].filter(identity => identity.colorRole || identity.fill).map(identity => identity.id)]),
  Array.from({ length: theme.color.series.length }, (_, i) => themeSeriesPaint(i, paletteRamp ? options.palette : undefined)), theme)
    .map(identity => [identity.id, identity.paint]));
  // A segment colour within 2:1 of the total's reads as a small total. On a vertical bridge it
  // takes a light tint of the first segment colour that stands apart from the total instead (B2B #5E99C5, B2C its 60% tint).
  // The choice reads the theme, so each plain segment keeps it as a segment-apart recipe that a repaint resolves again.
  if (categoryRow) {
    const plainIds = [...segmentCatalog.values()].filter((identity) => !identity.colorRole && !identity.fill && segmentPaints.has(identity.id)).map((identity) => identity.id);
    const plain = plainIds.map((id) => segmentPaints.get(id)!);
    const others = [...segmentPaints].filter(([id]) => !plainIds.includes(id)).map(([, paint]) => paint);
    plainIds.forEach((id, index) => {
      const own = plain[index]!;
      const paint: Paint = { token: 'token' in own ? own.token : 'neutral', theme: { kind: 'segment-apart', plain, others, index } };
      paintColor(theme, paint);
      segmentPaints.set(id, paint);
    });
  }

  // ---- derive: running levels ----
  const connectors = data.connectors ?? [];
  const hiddenAfter = new Set(connectors.filter((c) => c.hidden).map((c) => c.from));
  const connectorInto = new Map(connectors.filter((c) => !c.hidden).map((c) => [c.to, c]));
  // Two or more cases (data.cases) run one bridge each over the same steps;
  // their levels key by '<item>:<case>'.
  const bridges = cases.length > 0 ? caseItems.map(deriveBridge) : [deriveBridge(items)];
  const levels: WaterfallDerived['levels'] = bridges.reduce<WaterfallDerived['levels']>((all, bridge) => Object.assign(all, bridge.levels), emptyIdRecord());
  const totals: WaterfallDerived['totals'] = bridges.reduce<WaterfallDerived['totals']>((all, bridge) => Object.assign(all, bridge.totals), emptyIdRecord());
  const valuesOff = pointValuesOff(options);
  // A host (pvm) can ask for the closing total's change over the opening total, printed over the closing column.
  const closingChange = (options as { closingChange?: { delta: number; base: number } }).closingChange;
  const closingNet = (() => {
    const open = items[0]!;
    const close = items[items.length - 1]!;
    if (!categoryRow || cases.length > 0 || options.labels === false || items.length < 2 || open.type === 'delta' || close.type === 'delta') return undefined;
    // The host passes the change computed from its data: the accumulated closing level carries rounding residue.
    if (closingChange === undefined) return undefined;
    const { delta, base } = closingChange;
    if (!Number.isFinite(delta) || delta === 0) return undefined;
    const change = fmtSigned(delta);
    // The change in percent is a change set of one: two digits.
    const pct = (delta / base) * 100;
    const percent = base > 0 ? `(${changePercentText(pct, percentChangeSpec([pct], options.locale?.language, '%')[RULE_SET]!.groupOf(pct).decimals, options.locale?.language)})` : '';
    return { text: percent ? `${change} ${percent}` : change, lines: percent ? [change, percent] : [change], tone: stepTone(delta) };
  })();
  const totalBasis: WaterfallDerived['totalBasis'] = bridges.reduce<WaterfallDerived['totalBasis']>((all, bridge, k) =>
    Object.assign(all, Object.fromEntries(Object.entries(bridge.totalBasis).map(([id, basis]) => [id, basis.authored && cases.length > 0
      ? { authored: true as const, ref: `${data.items[caseItems[k]!.findIndex((it) => it.id === id)]!.id}.values.${k}` }
      : basis]))), emptyIdRecord());
  const derivedTotalSegments = new Map(bridges.flatMap((bridge) => [...bridge.derivedTotalSegments]));
  const anchorLevel = bridges[0]!.anchorLevel;

  /** The running levels of one bridge: an item's start and end, totals, their receipts. `k` is the case. */
  function deriveBridge(items: NormItem[], k?: number) {
    const levels: WaterfallDerived['levels'] = emptyIdRecord();
    const totals: WaterfallDerived['totals'] = emptyIdRecord();
    const totalBasis: WaterfallDerived['totalBasis'] = emptyIdRecord();
    /** The segments each stacked total draws: its authored ones when they add up to its level, else the ones a closing total derives from segmented steps. */
    const derivedTotalSegments = new Map<Id, NormItem['segments']>();

    /** Exit level of an item through an anchor ('sum' | segmentId). */
    const anchorLevel = (itemId: Id, anchor?: 'sum' | Id): number | null => {
      const it = items.find((x) => x.id === itemId);
      const lvl = levels[itemId];
      if (!it || !lvl) return null;
      if (!anchor || anchor === 'sum') return it.type === 'delta' ? lvl.end : lvl.balance ?? totals[itemId]!;
      let cum = lvl.start;
      for (const seg of it.segments) {
        cum += seg.value;
        if (seg.id === anchor) return cum;
      }
      warnings.push({
        code: 'unknown-anchor',
        severity: 'warn',
        message: `connector anchor '${anchor}' is not a segment of '${itemId}' — using sum`,
        owner: { categoryId: itemId },
      });
      return it.type === 'delta' ? lvl.end : lvl.balance ?? totals[itemId]!;
    };

    /** Where an item's authored value sits: `value`, or a case's slot in `values`. */
    const valueRef = (index: number) => (k === undefined ? `${data.items[index]!.id}.value` : `${data.items[index]!.id}.values.${k}`);
    /**
     * An opening total without a value, solved backward: the next total that has
     * a value, minus the plain deltas between them. Null when anything in
     * between moves the running sum another way (a connector, a hidden
     * connector, a delta to the baseline) or no later total has a value.
     */
    const backwardOpenings = new Map<Id, { value: number; inputs: { ref: Id; value: number }[] }>();
    function backwardOpening(open: NormItem): number | null {
      const deltas: number[] = [];
      const inputs: { ref: Id; value: number }[] = [];
      if (hiddenAfter.has(open.id)) return null;
      for (const next of items.slice(items.indexOf(open) + 1)) {
        if (connectorInto.has(next.id)) return null;
        // A subtotal drawn from the baseline leaves the running sum alone, and its check value is only its block sum.
        if (next.type === 'subtotal' && next.toBaseline) {
          if (hiddenAfter.has(next.id)) return null;
          continue;
        }
        if (next.type !== 'delta') {
          if (next.checkValue === null) return null;
          const value = compensatedSum([next.checkValue, ...deltas.map((delta) => -delta)]);
          backwardOpenings.set(open.id, { value, inputs: [{ ref: valueRef(items.indexOf(next)), value: next.checkValue }, ...inputs] });
          return value;
        }
        if (next.toBaseline || hiddenAfter.has(next.id)) return null;
        const sum = compensatedSum(next.segments.map((seg) => seg.value));
        pushAll(deltas, next.segments.map((seg) => seg.value));
        inputs.push({ ref: next.id, value: -sum });
      }
      return null;
    }

    let running = 0;
    /** The operands of `running` since its last anchor: the level is their compensated sum, so it draws the exact sum. */
    let operands: number[] = [];
    /** The authored numbers `running` adds up, for the rounding a check value is allowed. */
    let summed: number[] = [];
    const summedAt: Record<Id, number[]> = emptyIdRecord();
    let started = false;
    /**
     * The operand list whose sum IS `running`, maintained under the same four
     * events that move `running` (re-anchor, total, delta, hidden connector), so
     * a total's receipt can name what the engine actually added up. Invariant:
     * `sum(contributions.map(c => c.value)) === running`, asserted below.
     */
    let contributions: { ref: Id; value: number }[] = [];
    /** The deltas since the last baseline: what a subtotal drawn `toBaseline` adds up. */
    let block: { ref: Id; value: number; segments: number[] }[] = [];
    let compositionEligible = true;
    let hasSegmentedDelta = false;
    // Each series keeps its raw steps, so its total and the segment sum use the
    // same compensated sum as the running level.
    let composition = new Map<Id, number[]>();
    for (const it of items) {
      // Re-anchored connector into this item: continue from the anchor level
      // instead of the previous running sum, so everything
      // after the anchor is recomputed.
      const inbound = connectorInto.get(it.id);
      if (inbound && levels[inbound.from]) {
        const lvl = anchorLevel(inbound.from, inbound.anchor);
        if (lvl !== null) {
          running = lvl;
          operands = [lvl];
          summed = summedAt[inbound.from] ?? summed;
          contributions = [
            { ref: `level:${inbound.from}${inbound.anchor ? `:${inbound.anchor}` : ''}`, value: lvl },
          ];
        }
        // A scalar connector anchor cannot recover the series composition of
        // its new starting level truthfully.
        compositionEligible = false;
        hasSegmentedDelta = false;
        composition = new Map();
        block = [];
      }
      if (it.type === 'total' || it.type === 'subtotal') {
        // A leading total opens the bridge at its authored value. Without one it
        // is derived backward from the next total that has a value, when only
        // plain deltas lie between them; otherwise the chart is refused, since
        // an opening of zero would draw every level after it wrong.
        const wasStarted = started;
        // An opening total with segments opens at their sum; its own value is then a check value, as on a step.
        const parts = it.totalSegments?.map((seg) => seg.value);
        const opening = wasStarted ? null : parts ? compensatedSum(parts) : it.checkValue ?? backwardOpening(it);
        if (!wasStarted && opening === null) {
          const index = items.indexOf(it);
          warnings.push({
            code: 'waterfall-opening-missing',
            severity: 'error',
            message: `${it.type} '${it.id}' opens the bridge without a value and cannot be derived backward: no later total with a value follows across plain deltas only`,
            suggest: `Give '${it.id}' its value, or give the closing total its value so the opening is derived backward.`,
            field: k === undefined ? ['data', 'items', index, 'value'] : ['data', 'items', index, 'values', k],
            owner: { categoryId: it.id },
          });
        }
        // A subtotal with toBaseline prints the deltas since the last baseline; the running balance carries on.
        const blockSum = it.type === 'subtotal' && it.toBaseline && wasStarted;
        const value = blockSum ? compensatedSum(block.map((c) => c.value)) : wasStarted ? running : (opening ?? 0);
        if (!started) {
          running = value;
          // A backward opening is the next total's authored value less plain deltas.
          summed = parts ?? [it.checkValue ?? backwardOpenings.get(it.id)?.inputs[0]!.value ?? 0];
        }
        levels[it.id] = blockSum ? { start: 0, end: value, balance: running } : { start: 0, end: value };
        totals[it.id] = value;
        // An opening total anchors the chart at a number the DOCUMENT supplied.
        // Nothing was summed, so nothing can be re-summed, and calling it derived
        // would be a claim the engine cannot support.
        const derivedOpening = wasStarted ? undefined : backwardOpenings.get(it.id);
        totalBasis[it.id] = blockSum
          ? { authored: false, inputs: block.map(({ ref, value }) => ({ ref, value })) }
          : wasStarted
          ? { authored: false, inputs: contributions.map((c) => ({ ...c })) }
          : derivedOpening
            ? { authored: false, inputs: derivedOpening.inputs }
            : it.totalSegments
              ? { authored: false, inputs: it.totalSegments.map((seg) => ({ ref: `${it.id}:${seg.id}`, value: seg.value })) }
              : { authored: true, ref: `${it.id}.value` };
        // Collapse the span: the next total's receipt reads "this total, plus the
        // deltas since" rather than replaying the whole chart.
        if (!blockSum) {
          contributions = [{ ref: it.id, value }];
          operands = [value];
        }
        const levelSummed = blockSum ? block.flatMap((c) => c.segments) : summed;
        const totalCheck = it.checkValue === null ? undefined
          : started ? checkAgainstSum(it.checkValue, value, levelSummed) : parts ? checkAgainstSum(it.checkValue, value, parts) : undefined;
        if (totalCheck?.withinRounding) discloseRoundedCheck(it, k, totalCheck.printed, started ? 'checkTotalNote' : 'checkSegmentsNote');
        const totalMismatch = totalCheck && !totalCheck.withinRounding ? totalCheck.printed : undefined;
        if (totalMismatch) {
          warnings.push({
            code: 'derived-mismatch',
            severity: 'warn',
            message: `${it.type} '${it.id}': supplied ${totalMismatch[0]} ≠ ${started ? 'computed' : 'segment sum'} ${totalMismatch[1]} — computed wins`,
            owner: { categoryId: it.id },
          });
        }
        // Authored segments stack only when they add up to the level the bar draws; otherwise the level draws as one bar.
        const partsOff = parts && started ? checkAgainstSum(compensatedSum(parts), value, [...levelSummed, ...parts]) : undefined;
        if (partsOff) {
          warnings.push({
            code: 'derived-mismatch',
            severity: 'warn',
            message: `${it.type} '${it.id}': its segments add up to ${partsOff.printed[0]} ≠ computed ${partsOff.printed[1]} — computed wins and draws as one bar`,
            suggest: `make the segments of '${it.id}' add up to ${partsOff.printed[1]}`,
            owner: { categoryId: it.id },
          });
        }
        if (it.type === 'total' || blockSum) block = [];
        if (!wasStarted && Math.abs(value) > 1e-9) compositionEligible = false;
        if (it.totalSegments && !partsOff) {
          derivedTotalSegments.set(it.id, it.totalSegments);
        } else if (it.type === 'total' && wasStarted && compositionEligible && hasSegmentedDelta) {
          const seriesTotals = [...segmentCatalog.values()].map((identity) => ({
            id: identity.id,
            label: identity.label,
            value: compensatedSum(composition.get(identity.id) ?? []),
            colorRole: identity.colorRole,
            scenario: identity.scenario,
          }));
          // The segments add up the drawn series totals, so the check does not depend on the step
          // order; the total itself sums in step order, so they may differ by the float rounding of
          // the summands (0.25 at 2e15), never by an absolute 1e-9.
          const segmentSum = compensatedSum(seriesTotals.map((seg) => seg.value));
          if (Math.abs(segmentSum - value) <= sumRoundoff([...composition.values()].flat())) {
            const totalSegments = seriesTotals.filter((seg) => Math.abs(seg.value) > 1e-9);
            if (totalSegments.length > 0) derivedTotalSegments.set(it.id, totalSegments);
          }
        }
      } else {
        const segmentValues = it.segments.map((seg) => seg.value);
        const sum = compensatedSum(segmentValues);
        const sumCheck = it.authoredSegments && it.checkValue !== null ? checkAgainstSum(it.checkValue, sum, segmentValues) : undefined;
        if (sumCheck?.withinRounding) discloseRoundedCheck(it, k, sumCheck.printed, 'checkSegmentsNote');
        const sumMismatch = sumCheck && !sumCheck.withinRounding ? sumCheck.printed : undefined;
        if (sumMismatch) {
          warnings.push({
            code: 'derived-mismatch',
            severity: 'warn',
            message: `delta '${it.id}': supplied ${sumMismatch[0]} != segment sum ${sumMismatch[1]}; computed wins`,
            owner: { categoryId: it.id },
          });
        }
        if (it.toBaseline) {
          compositionEligible = true;
          hasSegmentedDelta = false;
          composition = new Map();
        }
        const start = it.toBaseline ? 0 : running;
        operands = [...(it.toBaseline ? [] : operands), ...segmentValues];
        const end = compensatedSum(operands);
        levels[it.id] = { start, end };
        running = end;
        summed = [...(it.toBaseline ? [] : summed), ...segmentValues];
        if (it.toBaseline) {
          contributions = [];
          block = [];
        }
        contributions.push({ ref: it.id, value: sum });
        block.push({ ref: it.id, value: sum, segments: segmentValues });
        if (it.authoredSegments && compositionEligible) {
          hasSegmentedDelta = true;
          for (const seg of it.segments) {
            composition.set(seg.id, [...(composition.get(seg.id) ?? []), seg.value]);
          }
        } else {
          compositionEligible = false;
        }
      }
      started = true;
      summedAt[it.id] = summed;
      if (hiddenAfter.has(it.id)) {
        running = 0;
        operands = [];
        summed = [];
        started = false;
        contributions = [];
        block = [];
        compositionEligible = true;
        hasSegmentedDelta = false;
        composition = new Map();
      }
    }
    return { levels, totals, totalBasis, derivedTotalSegments, anchorLevel };
  }

  // The running level only exposes an item's start and mathematical sum.
  // Preserve the complete segment traversal separately: mixed signs can pass
  // beyond both endpoints, and that painted truth must drive the domain.
  const traversalExtrema: Record<Id, { min: number; max: number }> = emptyIdRecord();
  const markPatterns = new Set<LegendItemInput['pattern']>();
  const segmentsFor = (it: NormItem): NormItem['segments'] => derivedTotalSegments.get(it.id) ??
    (it.type === 'delta' ? it.segments : [{ ...it.segments[0]!, value: totals[it.id]! }]);
  type SegmentSpan = { seg: NormItem['segments'][number]; sStart: number; sEnd: number };
  const stepSegments = new Map<NormItem, { drawSegments: NormItem['segments']; segSpans: SegmentSpan[]; mixed: boolean; columns: number[] }>();
  for (const it of allItems) {
    let cursor = levels[it.id]!.start;
    let min = cursor;
    let max = cursor;
    const turned = (seg: NormItem['segments'][number]) => Number(it.type !== 'delta' && seg.value !== 0 && seg.value < 0 !== totals[it.id]! < 0);
    const drawSegments = [...segmentsFor(it)].sort((a, b) => turned(a) - turned(b));
    const segSpans = drawSegments.map(seg => {
      const sStart = cursor;
      markPatterns.add(scenarioPattern(seg.scenario ?? it.scenario));
      cursor += seg.value;
      min = Math.min(min, cursor);
      max = Math.max(max, cursor);
      return { seg, sStart, sEnd: cursor };
    });
    const mixed = drawSegments.some(seg => seg.value > 0) && drawSegments.some(seg => seg.value < 0);
    // A mixed step draws each segment in its own column. A mixed total stands its larger side up as one stack
    // and takes the other side off it in a second column, down to the level it states.
    const columns = drawSegments.map((seg, k) => !mixed ? 0 : it.type === 'delta' ? k : turned(seg));
    stepSegments.set(it, { drawSegments, segSpans, mixed, columns });
    traversalExtrema[it.id] = { min, max };
    const level = levels[it.id]!;
    if (min < Math.min(level.start, level.end) || max > Math.max(level.start, level.end)) {
      level.min = min;
      level.max = max;
    }
  }

  // Inside a stacked total one segment takes the whole cut: no segment may start or end in the omitted span, and
  // the cut one must stay longer than every smaller segment of its total and of the steps. A horizontal bridge keeps
  // the break, because its rows have no seat for the values of parts that are short on a whole axis: it cuts the total.
  const stackedTotals = allItems.filter(it => it.type !== 'delta' && derivedTotalSegments.has(it.id)).map(it => stepSegments.get(it)!.segSpans);
  const breaksStack = (cut: LinearBreak): boolean => {
    const size = ({ seg }: SegmentSpan) => Math.abs(seg.value);
    const stepSpans = allItems.filter(it => it.type === 'delta').flatMap(it => stepSegments.get(it)!.segSpans);
    return categoryRow && stackedTotals.some(parts => parts.some(part => (part.sEnd > cut.from && part.sEnd < cut.to)
      || (crossesLinearBreak(part.sStart, part.sEnd, cut) && [...parts, ...stepSpans].some(other => other !== part
        && size(other) <= size(part) && size(other) >= size(part) - (cut.to - cut.from)))));
  };

  const preparedWarnings = warnings.slice();
  // Preserve the author's request when a safety repair rebuilds without a break.
  const recommendBreak = options.valueAxis?.break === undefined || options.valueAxis.break === false;
  const growthBand = growthArms(options, data);
  // A span names the same steps at every padding and canvas height. Its
  // position still comes from the labels and marks drawn in each trial.
  const spans = options.annotations?.some(a => a.kind === 'bracket') && isCachedTextMeasurer(measure)
    ? requestMemo(data, 'waterfall-bracket-steps', () => new Map<Id, Map<Id, BracketSpan>>()) : undefined;
  const spanFor = (from: Id, to: Id): BracketSpan => {
    if (!spans) return waterfallBracketSteps(items, cases.length > 0, from, to);
    let ends = spans.get(from);
    if (!ends) spans.set(from, ends = new Map());
    let span = ends.get(to);
    if (!span) ends.set(to, span = waterfallBracketSteps(items, cases.length > 0, from, to));
    return span;
  };
  const validSpans = (annotations: Annotation[]) => annotations.flatMap(a => {
    // Only step ids can reserve a bracket row. The annotation pass reports invalid anchors.
    if (a.kind !== 'bracket' || typeof a.from !== 'string' || typeof a.to !== 'string') return [];
    const span = spanFor(a.from, a.to);
    return 'error' in span ? [] : [span];
  });
  const preparedSpans = spans ? validSpans(options.annotations!) : undefined;

  // The chart size and options stay fixed across band trials. Only a different
  // axis break can change the frame, through its disclosure. The chart's
  // height floor is recorded separately on each copy of the frame.
  const measuredBands: { x: number; width: number; height: number; row: ReturnType<typeof measureCategoryBand> }[] = [];
  const tickFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const itemNames = items.map(it => it.label);
  const dateNumericTicks = isDateNumericTickSequence(itemNames);
  const frameRows: FrameWidthMeasurements | undefined = isCachedTextMeasurer(measure) ? {} : undefined;
  return function atHeight(options: WaterfallOptions): WaterfallBandDraw {
  const size = resolveSize(options.size);
  const stepTones = new Map<Id, 'good' | 'bad' | 'neutral'>();
  for (const note of checkValueNotes) disclosureNote(note);
  const frames = frameRows
    ? new Map<string | undefined, { result: FrameResult; claims: OccupiedClaim[] }>() : undefined;
  return (pad, enforceBreakOrder = true, cut = 0, oneLineNet = false) => drawBridge(options, pad, cut, undefined, enforceBreakOrder, oneLineNet);

  // Break repairs reuse the normalized items, running levels, segments and paints.
  function drawBridge(options: WaterfallOptions, extraAnnPad: number, bracketCut: number, automaticOverride?: LinearBreak, enforceBreakOrder = true, oneLineNet = false): BridgeStand {
  const warnings = preparedWarnings.slice();
  // ---- scales & frame ----
  let occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const margin = { ...canvasMargin(theme, size.width), ...options.margin };
  const legendItems: LegendItemInput[] = [...segmentCatalog.values()].map((identity) => ({
    id: identity.id,
    label: identity.label ?? identity.id,
    paint: identityPaint(identity),
    pattern: scenarioPattern(identity.scenario),
  }));
  // Each case keys its own colour: the bars of a step stand side by side, and only the key says which is which.
  pushAll(legendItems, cases.map((c, k) => ({ id: c.id, label: c.label ?? c.id, paint: casePaint(k) })));
  // A key that names segment colours also names the plain step colour where
  // steps draw in it. Totals and highlighted steps get no entry: the category
  // row names a total and emphasis is never a key entry.
  const plain = (it: NormItem) => !derivedTotalSegments.has(it.id) && !it.authoredSegments && !it.segments.some((seg) => seg.fill || seg.colorRole || segmentCatalog.has(seg.id));
  const keyed = legendItems.length > 0;
  // a lower-is-better step paints a rise bad, which its signed label
  // does not say, so the bridge names its tones as a sign-coloured column
  // does; legend 'none' drops that key and warns.
  const inverted = cases.length === 0 && (signBridge || signSteps) &&
    items.some((it) => plain(it) && it.type === 'delta' && it.direction === 'lowerIsBetter' && Boolean(it.checkValue) && !highlights.has(it.id));
  if ((keyed || inverted) && cases.length === 0) {
    const steps = items.filter((it) => plain(it) && it.type === 'delta' && !highlights.has(it.id));
    if (signBridge || signSteps) {
      // sign-coloured steps keep column's words, "Increase (better)".
      const words = localeStrings(options.locale?.language);
      const keys = new Map<string, LegendItemInput>();
      for (const increase of [true, false]) {
        const word = increase ? 'Increase' : 'Decrease';
        for (const it of steps) {
          const value = it.segments.reduce((sum, seg) => sum + seg.value, 0);
          const tone = stepTone(value, it.direction);
          if (tone === 'neutral' || (value > 0) !== increase) continue;
          const meaning = tone === 'good' ? options.strings?.better ?? words.better : options.strings?.worse ?? words.worse;
          keys.set(`${word}:${tone}`, { id: `__key${word}:${tone}`, label: `${chartString(options, increase ? 'increase' : 'decrease')} (${meaning})`, paint: tonePaint(tone, options.colorblindSafe === true) });
        }
      }
      legendItems.push(...keys.values());
    } else if (steps.length > 0) {
      legendItems.push({ id: '__keyStep', label: chartString(options, 'change'), paint: paletteRamp ? themeSeriesPaint(0, options.palette) : { token: 'neutralMark' } });
    }
  }
  const scenarioKeys = scenarioLegendKeys({
    markPatterns,
    keyPatterns: legendItems.map((item) => item.pattern),
    paint: { token: 'neutralMark' },
    strings: options.strings,
  });
  legendItems.push(...scenarioKeys);
  // Every item names a segment colour or a scenario hatch that no bar label
  // names, so a waterfall that paints one keeps its key. A grid panel leaves
  // the key to the grid legend, which collects it.
  const required = keyed || scenarioKeys.length > 0;
  if (inverted && !required && options.legend === 'none') {
    warnings.push({ code: 'legend-suppressed-encoding', severity: 'warn', message: "legend: 'none' hides the key naming the inverted lower-is-better colours", suggest: "drop legend: 'none'" });
  }
  const legendOpts = required && panelTypeClass(options) === undefined
    ? legendRequired(options.legend, warnings, 'waterfall', theme, cases.length > 0 ? 'its case colours are named nowhere else' : 'its segment colours and scenario hatches are named nowhere else')
    : normalizeLegendOption(options.legend, inverted && panelTypeClass(options) === undefined ? { position: 'top' } : undefined);
  if (legendOpts?.order) {
    const rank = new Map(legendOpts.order.map((id, i) => [id, i]));
    legendItems.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  }
  // every bridge keeps the whole axis unless a break is requested.
  const breakOption = options.valueAxis?.break;
  const requestedBreak = typeof breakOption === 'object' ? breakOption : undefined;
  const autoBreak = breakOption === 'auto'
    ? automaticOverride ?? automaticBreak(allItems, levels, totals, valueLineExtent(options.annotations))
    : undefined;
  const axisBreak = requestedBreak ?? autoBreak;
  // A broken value axis is disclosed on the exhibit itself. The
  // note is decided from the request; an invalid break refuses the chart
  // below, so the note never ships without the break.
  const breakNote = axisBreak
    ? disclosureNote(chartString(options, 'axisBreakNote', { v1: fmtPlain(axisBreak.from), v2: fmtPlain(axisBreak.to) }))
    : undefined;
  const frameForBand = (claims: Parameters<typeof solveFrame>[1]) => solveFrame(
    {
      size,
      margin,
      ...frameTextOptions(options),
      footnotes: [...authoredNotes(options), ...checkValueNotes, ...(breakNote ? [breakNote] : [])],
      ...(legendOpts && legendItems.length > 0
        ? { legend: { options: legendOpts, items: legendItems } }
        : {}),
      theme,
      measure,
    },
    claims,
    frameRows,
  );
  let frameResult: FrameResult;
  if (frames) {
    let saved = frames.get(breakNote);
    if (!saved) {
      const claims: OccupiedClaim[] = [];
      saved = { result: frameForBand(collectFrameClaims(claims)), claims };
      frames.set(breakNote, saved);
    }
    for (const claim of saved.claims) occupied.claim(claim.rect, claim.kind, claim.owner);
    frameResult = { ...saved.result, frame: copyFrame(saved.result.frame) };
  } else {
    frameResult = frameForBand(occupied);
  }

  const frame = frameResult.plot;
  let row = frameRows && measuredBands.find(entry => entry.x === frame.x && entry.width === frame.w
    && (entry.height === frame.h || entry.row.widthOnly))?.row;
  if (!row) {
    row = measureCategoryBand(frame);
    if (frameRows) measuredBands.push({ x: frame.x, width: frame.w, height: frame.h, row });
  }
  const { catPlan, band, plotWidth, plotLeft, catOverhang } = row;
  const catInfos = catPlan.infos;
  const catFont = catPlan.font;
  const catRowH = catPlan.rowHeight;
  const catTickMaxLines = catPlan.maxLines;
  const CAT_TIER_GAP = 4;
  const catStaggerExtra = catPlan.rowHeight - catTickMaxLines * catFont.size * (catFont.lineHeight ?? 1.2);
  // A horizontal bridge reads its names in a left column: no row under the plot.
  const catBandH = categoryRow ? catPlan.rowHeight + 8 : 0;
  // The row's findings (a rotation, a font step) describe a row a horizontal bridge never draws.
  if (categoryRow) pushAll(warnings, catPlan.warnings);
  // spanning annotations (cagr) need arm headroom above the tallest bar
  // 12 px for the arms; the second pass adds what the arms still lack.
  // A bracket over steps stands on the brackets' shared row, or at the top where that seat is taken. This
  // room holds the top seat above the highest value label: its label, its ticks, and the room a
  // value label needs over the tallest bar. `bracketCut` gives back what the shared row leaves empty.
  const bracketLabelH = measure('X', { family: theme.type.family, ...theme.type.label }).height;
  const bracketRoom = (options.annotations ?? []).some((a) => a.kind === 'bracket') ? Math.max(0, Math.ceil(2 * bracketLabelH + 8) - bracketCut) : 0;
  const annPad = (growthBand ? 12 + extraAnnPad : extraAnnPad) + bracketRoom;
  const axisTitle = categoryRow && axisTitleAllowed(options.labels) ? planValueAxisTitle(options.axisTitles?.primary, theme, measure, plotWidth) : undefined;
  const axisTitleBand = valueAxisTitleBand(axisTitle, theme, measure, annPad);
  const plot: Rect = {
    x: plotLeft,
    y: frameResult.plot.y + 8 + annPad + axisTitleBand,
    w: plotWidth,
    h: plotHeightAfter(frameResult, size.height, frameResult.plot.h - catBandH - 8 - annPad - axisTitleBand),
  };

  const lineExtent = valueLineExtent(options.annotations); // a drawn value line is part of the stated range
  let lo = Math.min(0, lineExtent?.lo ?? 0), hi = Math.max(0, lineExtent?.hi ?? 0);
  for (const it of allItems) {
    const traversal = traversalExtrema[it.id]!;
    lo = Math.min(lo, traversal.min);
    hi = Math.max(hi, traversal.max);
  }
  // Headroom is RELATIVE on both sides (pure-negative: 8% of |lo|); `|| -lo`
  // catches denormal underflow, Math.min keeps the span representable, `|| 1`
  // is only the all-zero convention.
  const negativeHeadroom = -lo * 0.08 || -lo;
  // A horizontal bridge prints its values in a reserve right of the plot, so
  // the plot keeps no headroom for them.
  const headroomHi =
    hi > 0 ? hi * (categoryRow ? 1.08 : 1) : lo < 0 ? Math.min(negativeHeadroom, Number.MAX_VALUE + lo) : 0;
  // Mixed-sign domains snap BOTH edges, so the raw-mark envelope can drop to
  // 0.70 while each side clears the 0.15 cap. The ink-envelope gate measures
  // marks PLUS value labels, and the label band over the extreme bars is what
  // carries the shapes the snap leaves wide. Capping the SUM here instead
  // would crush the label air over small-magnitude extremes and lose top
  // value labels, which trades a label for geometry.
  let [dLo, dHi] = niceDomain(lo, headroomHi || 1, 5, {
    dataExtent: [lo, hi],
    maxWasteFraction: 0.15,
  });
  // An opt-in straight break on the value axis. Only total bars
  // may cross the omitted span; every delta must lie fully on one side of it,
  // or the chart would show a step at a scale its neighbours do not share.
  let activeBreak: LinearBreak | undefined;
  if (autoBreak) {
    activeBreak = autoBreak;
    // Headroom over the visible span, not over the whole base.
    dHi = hi + (hi - autoBreak.to) * 0.08;
  } else if (requestedBreak) {
    const deltaItems = allItems.filter((it) => it.type === 'delta');
    const deltaLevels = deltaItems.flatMap((it) => [traversalExtrema[it.id]!.min, traversalExtrema[it.id]!.max]);
    const straddling = deltaItems.find((it) =>
      crossesLinearBreak(traversalExtrema[it.id]!.min, traversalExtrema[it.id]!.max, requestedBreak),
    );
    const reason = breakStyleRefusal(requestedBreak)
      ?? (straddling
          ? `delta '${straddling.label}' spans the omitted range ${requestedBreak.from} to ${requestedBreak.to}`
          : invalidLinearBreakReason([dLo, dHi], requestedBreak, deltaLevels));
    if (reason) {
      warnings.push(axisBreakInvalid('waterfall', reason));
    } else {
      activeBreak = { from: requestedBreak.from, to: requestedBreak.to };
      // The break exists to show the steps at a readable scale; a rounded
      // top past the last level would spend that scale on empty air, and the
      // bridge prints no value ticks to round for.
      // The tighter top applies only over a break below the top level: above it, it would cut the data.
      if (hi > 0 && headroomHi > requestedBreak.to) dHi = hi > requestedBreak.to ? Math.min(headroomHi, hi + (hi - requestedBreak.to) * 0.08) : headroomHi;
    }
  } else if (recommendBreak) {
    // Boardplot advisory rule: every step occupies less than 10% of the smallest
    // total. Use the largest step, so a rounding adjustment cannot trigger it.
    // A mixed-sign step uses its full drawn span rather than its cancelling net.
    const deltaItems = allItems.filter((it) => it.type === 'delta');
    const deltaMax = Math.max(0, maxOf(deltaItems.map((it) => traversalExtrema[it.id]!.max - traversalExtrema[it.id]!.min)));
    const totalMin = minOf(allItems.filter((it) => it.type !== 'delta').map((it) => totals[it.id]!));
    const deltaLevelMin = minOf(deltaItems.map((it) => traversalExtrema[it.id]!.min));
    const ratio = totalMin / deltaMax;
    const advised = stackedTotals.length > 0 ? automaticBreak(allItems, levels, totals, lineExtent) : undefined;
    if (Number.isFinite(ratio) && totalMin > 0 && deltaMax > 0 && deltaLevelMin > 0 && ratio > 10 && !(advised && breaksStack(advised))) {
      warnings.push({
        code: 'waterfall-base-dominates',
        severity: 'info',
        message: `the smallest total is ${fmtPlain(ratio, { decimals: 2 })} times the largest step (above 10); consider a value-axis break to make the steps easier to compare`,
        suggest: "set valueAxis: { break: 'auto' } to request a break where the running levels and total lengths allow it",
      });
    }
  }
  const labelFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  // Type steps: a value inside a stacked segment takes the secondary step (12 px from 720 px, 11 px below).
  const segmentFont: FontSpec = { ...labelFont, size: Math.min(labelFont.size, secondaryType(theme).size) };
  const strongFont: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  // The category row reads under the lowest bar and the value hanging
  // under it (a falling step or a negative total), so the plot makes that
  // room; a bar's name never hops above the baseline.
  const hangingEnd = Math.min(0, minOf(allItems.map((it) =>
    (it.type === 'delta' ? levels[it.id]!.end - levels[it.id]!.start : totals[it.id]!) < 0 ? traversalExtrema[it.id]!.min : 0)));
  const hangingRoom = options.labels === false || !categoryRow ? 0 : measure('0', strongFont).height + 4;
  const hangingReserve = hangingLabelReserve(plot.h, [dLo, dHi], hangingEnd, hangingRoom);
  // These category steps finish before the height-dependent rotation step.
  if (categoryRow && !growthBand
    && ['fit', 'wrap', 'font-down'].includes(catPlan.step)) {
    fixedPlotChrome(frameResult, catBandH + 8 + axisTitleBand, frames?.get(breakNote)?.result.frame);
  }
  plot.h = plotHeightAfter(frameResult, size.height, plot.h - hangingReserve);
  const y = activeBreak
    ? brokenLinearScale([dLo, dHi], [plot.y + plot.h, plot.y], activeBreak)
    : linearScale([dLo, dHi], [plot.y + plot.h, plot.y]);
  // The author asked for a break to read the small steps. A bridge whose stacked totals take none keeps the
  // values of their parts beside them.
  const breakDropped = categoryRow && !recommendBreak && breakOption === false && stackedTotals.length > 0;
  let unsafeBreak = false;
  if (activeBreak) {
    const steps: BreakBar[] = allItems.filter(it => it.type === 'delta').flatMap(it => {
      const level = levels[it.id]!;
      const traversal = traversalExtrema[it.id]!;
      let start = level.start;
      const segments = segmentsFor(it).map(segment => {
        const end = start + segment.value;
        const span = { value: Math.abs(segment.value), start, end };
        start = end;
        return span;
      });
      const mixed = segments.some(s => s.end > s.start) && segments.some(s => s.end < s.start);
      // A mixed step's full height belongs to its gross segment span, not its net change.
      const value = mixed ? traversal.max - traversal.min : Math.abs(level.end - level.start);
      return [{ value, start: traversal.min, end: traversal.max }, ...segments];
    });
    const totalBars = allItems.filter(it => it.type !== 'delta').map(it => {
      const traversal = traversalExtrema[it.id]!;
      const value = Math.abs(totals[it.id]!);
      return { value, start: traversal.min, end: traversal.max };
    });
    unsafeBreak = breakReversesOrder(y, totalBars, steps) || breaksStack(activeBreak);
    if (enforceBreakOrder && unsafeBreak) {
      if (autoBreak) {
        const maxStepInk = maxOf(steps.map(step => Math.abs(step.end - step.start)));
        const totalMin = minOf(totalBars.map(total => total.value));
        const pixelsPerUnit = Math.abs(y(dHi) - y(autoBreak.to)) / (dHi - autoBreak.to);
        const margin = Math.max(1 / pixelsPerUnit, maxStepInk * 0.01);
        const moved = { from: autoBreak.from, to: floorTwoDigits(totalMin + autoBreak.from - maxStepInk - margin) };
        const drawn = [...allItems.flatMap(it => [traversalExtrema[it.id]!.min, traversalExtrema[it.id]!.max]),
          ...(() => { const line = valueLineExtent(options.annotations); return line ? [line.lo, line.hi] : []; })()];
        if (!automaticOverride && !invalidLinearBreakReason([dLo, dHi], moved, drawn)) {
          return drawBridge(options, extraAnnPad, bracketCut, moved, true, oneLineNet);
        }
      }
      // Rebuild the whole frame so the rejected break leaves no disclosure.
      const plain = drawBridge({ ...options, valueAxis: { ...options.valueAxis, break: false } }, extraAnnPad, bracketCut, undefined, true, oneLineNet);
      return {
        ...plain,
        // At another height the break can be safe. One that cuts a stack never is.
        straight: plain.straight && breaksStack(activeBreak),
        solve: () => {
          const pass = plain.solve();
          if (requestedBreak) pass.warnings.push(axisBreakHeightOrderWarning());
          return pass;
        },
      };
    }
  }
  const y0 = y(0);
  // A date row stays at the plot's bottom band; prose reads under the
  // lowest bar and the value hanging under the lowest falling one.
  const catRowY = (dateNumericTicks
    ? plot.y + plot.h + hangingReserve
    : categoryRowTop(y, minOf(allItems.map((it) => traversalExtrema[it.id]!.min)), hangingEnd, hangingRoom)) + 6;

  // ---- marks ----
  const nodes: SceneNode[] = [...frameResult.nodes];
  const marks: WaterfallMarks = { bars: [], connectors: [] };
  const labelRequests: LabelRequest[] = axisTitle
    ? [valueAxisTitleRequest(axisTitle, { x: plot.x, y: frameResult.plot.y + 4 }, 'start', 'axis:y:title')]
    : [];
  // Value labels the options turn off: the reading states their claims as not printed.
  const withheld: ClaimedRequest[] = [];
  // The texts of values without a label request of their own owner (WaterfallMarks.shown).
  const undrawnShown: ShownMark[] = [];
  const wouldBeTexts = new Map<Id, string>();
  const sliverNames: string[] = [];

  // baseline (thin solid, always)
  const baselineId = 'axis:baseline';
  nodes.push({
    t: 'line',
    id: baselineId,
    x1: plot.x,
    y1: y0,
    x2: plot.x + plot.w,
    y2: y0,
    stroke: { token: 'axis' },
    width: strokeToken(theme, 'rule'),
    owner: {},
    part: 'baseline',
  });
  occupied.claim({ x: plot.x, y: y0 - 1, w: plot.w, h: 2 }, 'axis', {});

  // The largest segment the bridge labels: segment priorities scale to it.
  const segMaxAbs = Math.max(1e-9, maxOf(allItems.filter((it) => it.authoredSegments || derivedTotalSegments.has(it.id))
    .flatMap((it) => segmentsFor(it).map((seg) => Math.abs(seg.value)))));
  // A multi-case bridge splits each step's band among its cases, 2 px apart.
  const CASE_GAP = 2;
  const CASE_LABEL_SHIFT = (SERIES_VALUE_GAP - CASE_GAP) / 2;
  /** Each step's case values in case order, for the seat check after the bars are drawn. */
  const caseValues: LabelRequest[][] = items.map(() => []);
  const boldValueIds = new Set<string>();
  // Values with an authored label string: no value row thins them as density.
  const authoredValueIds = new Set<string>();
  /**
   * The span of a step on the band. The two columns of a mixed total each hold a value: they widen for it, up to most
   * of the total's own step, so the values read inside. A turned bridge needs the height of a line there.
   */
  function barAt(i: number): { x: number; w: number } {
    const parts = stepSegments.get(items[i]!);
    const own = { x: band.position(i), w: band.bandwidth };
    if (!parts?.mixed || items[i]!.type === 'delta' || cases.length > 0 || options.bandFraction !== undefined || valuesOff) return own;
    const room = categoryRow ? Math.max(...parts.drawSegments.map((seg) => measure(fmt(seg.value), segmentFont).width)) + 8
      : (lineBox(labelFont) + 2) * plot.w / plot.h;
    const w = Math.max(own.w, Math.min(0.92 * band.step, 2 * room + 2));
    return { x: band.center(i) - w / 2, w };
  }
  const caseW = cases.length > 0 ? (band.bandwidth - CASE_GAP * (cases.length - 1)) / cases.length : 0;
  if (cases.length === 0) items.forEach((it, i) => drawStep(it, i, barAt(i).x, barAt(i).w));
  else items.forEach((_, i) => cases.forEach((__, k) => drawStep(caseItems[k]![i]!, i, band.position(i) + k * (caseW + CASE_GAP), caseW, k)));
  // A case's value centres on its bar. Two centred values on one height nearer than the series
  // value gap read as one number, and a value wider than its bar that hangs over its neighbour's
  // seat blocks it, so the outer of them give that seat up for their inner-edge seats.
  for (const row of caseValues) {
    const crowded = row.map((request, k) => [row[k - 1], row[k + 1]].some((other) => {
      if (!other) return false;
      const [a, b] = [request.candidates[0]!.rect, other.candidates[0]!.rect];
      return a.y - 2 < b.y + b.h && b.y - 2 < a.y + a.h && Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w) < SERIES_VALUE_GAP;
    }));
    row.forEach((request, k) => {
      if (crowded[k] && (k === 0 || k === row.length - 1)) request.candidates.shift();
    });
  }

  /** The dashed line between two bars at one level, with its claim. */
  function drawConnector(from: Id, to: Id, xa: number, xb: number, cy: number): void {
    const nodeId = `connector:${from}:${to}`;
    nodes.push({
      t: 'line',
      id: nodeId,
      // TRUE corners. The air gap is applied by insetBridgeEnds() on final
      // coordinates, once per orientation — see its doc comment.
      x1: xa,
      y1: cy,
      x2: xb,
      y2: cy,
      stroke: connectorStroke,
      width: strokeToken(theme, 'rule'),
      dash: connectorDash,
      lineCap: signBridge ? 'round' : 'butt',
      owner: { categoryId: from },
      part: 'connector',
    });
    // Claimed with an EMPTY owner: no label may sit on a dashed rule, not even
    // one of the connector's own category; its labels belong on the bar.
    occupied.claim(connectorClaim(xa, xb, cy), 'mark', {}, 'connector');
    marks.connectors.push({ from, to, nodeId });
  }

  /** One bar of the bridge: a step, or one case's bar within it, with its labels and connector. */
  function drawStep(it: NormItem, i: number, bx: number, bw: number, caseIndex?: number): void {
    const lvl = levels[it.id]!;
    const isTotal = it.type !== 'delta';
    // The step this bar stands in; under cases `it` is the case's own '<item>:<case>'.
    const cat = items[i]!;
    const caseId = caseIndex === undefined ? undefined : cases[caseIndex]!.id;
    const stepOwner = caseId === undefined ? { categoryId: it.id } : { categoryId: cat.id, seriesId: caseId };
    const paintOf = (seg: NormItem['segments'][number]): Paint =>
      caseIndex === undefined ? segmentPaint(it, seg) : seg.fill ? { css: seg.fill } : casePaint(caseIndex);

    // Composition-complete final totals retain the segment identities; all
    // other totals stay single because their breakdown is not derivable.
    const stackedTotal = derivedTotalSegments.get(it.id);
    const { drawSegments, segSpans, mixed, columns } = stepSegments.get(it)!;
    // A mixed step's sub-bar holds one segment, a column of a mixed total a stack of them.
    const stacks = !mixed || isTotal;
    const segmentedMark = it.authoredSegments || stackedTotal !== undefined;
    const traversal = traversalExtrema[it.id]!;
    const yTop = y(traversal.max);
    const yBot = y(traversal.min);
    const barRect: Rect = { x: bx, y: yTop, w: bw, h: Math.max(yBot - yTop, 0.5) };

    const segRects: WaterfallMarks['bars'][number]['segments'] = [];
    // A bar whose segments change sign draws them in sequence, side by side
    // across the band, each from where the one before it ended. Stacked in one
    // column, the up block would overpaint the down block, and the part still
    // showing would print a number no input has.
    // The 2 px gap shrinks on a narrow band so every segment keeps at least
    // 1 px (or an equal share of the band when even that does not fit).
    const n = columns[columns.length - 1]! + 1;
    const gap = mixed && n > 1 ? Math.min(2, Math.max(0, (bw - n) / (n - 1))) : 0;
    const subW = mixed ? (bw - gap * (n - 1)) / n : bw;
    // Draw larger pixel extents first so every traversal stays visible when
    // same-sign segments stack (the later, smaller rect paints on top).
    const drawOrder = segSpans
      .map((s, k) => ({ ...s, k, extent: Math.abs(y(s.sStart) - y(s.sEnd)) }))
      .sort((a, b) => b.extent - a.extent || a.k - b.k);
    const segRect = (k: number): Rect => {
      const { sStart, sEnd } = segSpans[k]!;
      return { x: bx + columns[k]! * (subW + gap), y: y(Math.max(sStart, sEnd)), w: subW, h: Math.max(Math.abs(y(sStart) - y(sEnd)), 0.5) };
    };
    drawOrder.forEach(({ seg, sStart, sEnd, k }) => {
      const rect = segRect(k);
      const sh = rect.h;
      const nodeId = `mark:${cat.id}:${seg.id}`;
      const paint = paintOf(seg);
      const pattern = scenarioPattern(seg.scenario ?? it.scenario);
      const segOwner = caseId === undefined ? { categoryId: it.id, segmentId: segmentedMark ? seg.id : undefined } : stepOwner;
      // A segment cell's own format and label override are honoured.
      const segFmt = seg.format ? { fmt: levelFormatterFromExample(seg.format, options.locale?.language), fmtSigned: signedFormatterFromExample(seg.format, options.locale?.language) } : { fmt, fmtSigned };
      const segBase = isTotal || stackedTotal ? segFmt.fmt(seg.value) : segFmt.fmtSigned(seg.value);
      const segText = typeof seg.valueLabel === 'string' ? seg.valueLabel.replace(/\$\{value\}/g, segBase) : segBase;
      const segShows = shownValue(segBase, seg.valueLabel);
      // A segment with no label that prints its value: the text its label would print.
      if (segmentedMark && (valuesOff || !segShows)) undrawnShown.push({ owner: { categoryId: it.id, segmentId: seg.id }, shows: { value: segBase } });
      const segDisplay = { value: segText };
      const breakMeta = activeBreak ? y.break : undefined;
      if (activeBreak && breakMeta && crossesLinearBreak(sStart, sEnd, activeBreak)) {
        // A total crossing the omitted span (deltas were refused above) is one
        // rect with the page-colour break cut across it, so its edge stays
        // whole in every theme. An outlined total is hollow and would not show
        // the cut: it is drawn in two pieces with the two-stroke glyph between.
        const topPx = y(Math.max(sStart, sEnd));
        const bottomPx = y(Math.min(sStart, sEnd));
        let glyph;
        if (pattern === 'outline') {
          const lower: Rect = { x: rect.x, y: breakMeta.position + 2, w: subW, h: Math.max(bottomPx - breakMeta.position - 2, 0.5) };
          const upper: Rect = { x: rect.x, y: topPx, w: subW, h: Math.max(breakMeta.position - 2 - topPx, 0.5) };
          nodes.push(
            { t: 'rect', id: nodeId, rect: lower, fill: paint, pattern, owner: segOwner, part: 'segment', display: segDisplay },
            { t: 'rect', id: `${nodeId}:beyondBreak`, rect: upper, fill: paint, pattern, owner: segOwner, part: 'segmentBeyondBreak' },
          );
          glyph = straightBreakGlyph(theme, { x: rect.x + subW / 2, y: breakMeta.position }, `${nodeId}:break`, segOwner, { token: 'axis' }, 'barBreak');
        } else {
          const whole: Rect = { x: rect.x, y: topPx, w: subW, h: bottomPx - topPx };
          nodes.push({ t: 'rect', id: nodeId, rect: whole, fill: paint, pattern, owner: segOwner, part: 'segment', display: segDisplay });
          glyph = barBreakCut(whole, 'y', breakMeta.position, `${nodeId}:break`, segOwner);
        }
        nodes.push(...glyph.nodes);
        occupied.claim(glyph.rect, 'axis', segOwner, 'barBreak');
      } else {
        nodes.push({
          t: 'rect',
          id: nodeId,
          rect,
          fill: paint,
          pattern,
          owner: segOwner,
          part: 'segment',
          display: segDisplay,
        });
      }
      segRects.push({ id: seg.id, rect, nodeId });
      // A mixed step's sub-bars stand side by side, so each
      // is claimed as its own segment's mark; a sibling then blocks the label.
      if (mixed && caseId === undefined) occupied.claim(rect, 'mark', { categoryId: it.id, segmentId: seg.id });

      // Segment labels share the standard sliver gate; the total label stays.
      if (segmentedMark) {
        const text = segText;
        const tsize = measure(text, segmentFont);
        // Inside with 4 px per side, else beside the segment on the side away from the
        // step before (the connector arrives on the left), else dropped.
        const fits = tsize.height + 2 <= sh && tsize.width + 8 <= subW;
        // An outside value reads as its own segment's only when it sits nearer that segment than
        // the next mark to the right: the next case's bar or the next step's column. Else it drops
        // to the note, smallest first. The gap is measured in both directions: a value below the
        // next column's floating bar still reads as its own. The last column has no mark to its right.
        const nextCase = caseIndex !== undefined && caseIndex < cases.length - 1;
        const nextItem = nextCase ? caseItems[caseIndex + 1]![i] : i < items.length - 1 ? (caseIndex !== undefined ? caseItems[0]![i + 1] : items[i + 1]) : undefined;
        const nextSpan = nextItem && traversalExtrema[nextItem.id];
        const nextRect = nextSpan && { x: nextCase ? bx + bw + CASE_GAP : cases.length > 0 ? band.position(i + 1) : barAt(i + 1).x, y: y(nextSpan.max), w: bw, h: y(nextSpan.min) - y(nextSpan.max) };
        const onSegment = { insideFill: effectiveFill(paintColor(theme, paint), pattern, theme), insidePaint: paint, insidePattern: pattern };
        const stacked = stackSegmentCandidates(rect, tsize, fits, onSegment.insideFill, { tightLast: true, insidePaint: paint, insidePattern: pattern,
          parts: breakParts('vertical', rect, tsize, activeBreak ? y.break?.position : undefined, () => [rect], seg.value < 0) })
          .filter((candidate) => !candidate.slot.startsWith('outside')
            || (candidate.slot.startsWith('outsideRight') && (!nextRect || boxGap(candidate.rect, rect) < boxGap(candidate.rect, nextRect))));
        // On a vertical bridge a value whose line box
        // is taller than its segment still reads inside when its digits do: the segment holds the
        // digits' cap height with 1 px air above and below, and the text with 2 px each side. The line box's
        // leading then reaches past the segment edge, which carries no ink.
        const glyphFits = categoryRow && stacks && !fits && !stacked.some((candidate) => candidate.slot.startsWith('inside'))
          && segmentFont.size * DIGIT_CAP + 2 <= sh && tsize.width + 4 <= subW
          // The seat centres the digits, so a comma's tail needs its height again on the other side.
          && digitSeat(rect, text, tsize, segmentFont.size * DIGIT_CAP, segmentFont.size,
            Math.max(2, digitSeatEdge(theme, pattern)) + (text.includes(',') ? segmentFont.size * 0.2 : 0)) !== undefined;
        const glyphSeat: SlotCandidate[] = glyphFits
          ? [{
            slot: 'insideTight', penalty: 1, pad: 0,
            rect: { x: rect.x + rect.w / 2 - tsize.width / 2, y: rect.y + rect.h / 2 - tsize.height / 2, w: tsize.width, h: tsize.height },
            ...onSegment,
          }]
          : [];
        // A whole-axis stack can hold the digits while their line boxes overlap.
        // Use the measured cap height for this numeric seat. labelsToNodes centres
        // the same ink bounds. Keep 1 px air above and below the digits, past the seam, and retain every other seat
        // when the digits themselves do not fit. Font size and scale stay intact.
        // Where every line box fits, the seat is the last inside one: a value whose
        // line box touches the baseline or a neighbour still prints its digits.
        const digits = categoryRow && !activeBreak && stacks
          ? digitSeat(rect, text, tsize, measure.capHeight?.(segmentFont), segmentFont.size, Math.max(2, digitSeatEdge(theme, pattern))) : undefined;
        const inkFits = digits !== undefined;
        const wholeAxisInkFits = inkFits && drawOrder.at(-1)!.extent < tsize.height + 2;
        const inkSeat: SlotCandidate[] = digits ? [{
          slot: wholeAxisInkFits ? 'insideTight' : 'insideDigits', penalty: wholeAxisInkFits ? 0 : 1.5, pad: 0, rect: digits,
          ...onSegment,
        }] : [];
        // The sliver gate drops a value only when no inside seat above holds it: a segment
        // shorter than the line box plus the stack room still holds its digits.
        // A segment of a turned bridge has its length only after the turn, which gates it.
        const sliver = (categoryRow || mixed) && !(fits || glyphFits || inkFits || breakDropped || (mixed && isTotal))
          && segmentTooShort(options.labelDensity ?? 'smart', sh, tsize.height, options.labelPlacements?.[`segment:${it.id}:${seg.id}`], STACK_ROOM);
        // An unbroken bridge keeps its small segment values on the chart. A leader
        // ties an outside value to the segment even when a total stands beside it.
        const wholeAxisSliver = categoryRow && !activeBreak && !mixed && !fits;
        if (sliver && seg.valueLabel !== false && drawSegments.length > 1) sliverNames.push(`${segmentCatalog.get(seg.id)?.label ?? seg.id} in ${it.label}`);
        // Values off: no request at all, so no hidden label owes a place in the note.
        if (!valuesOff) labelRequests.push({
          id: `segment:${it.id}:${seg.id}`,
          kind: 'segment',
          ...(drawSegments.length === 1 && typeof seg.valueLabel !== 'string' ? { printedIn: `${isTotal ? 'total' : 'sum'}:${it.id}` } : {}),
          owner: { categoryId: it.id, segmentId: seg.id },
          text,
          ...(segShows ? { shows: segShows } : {}),
          lines: [text],
          font: segmentFont,
          typeRole: 'secondary' as const,
          // The smallest |value| drops first, across the chart; the priority scales |value| to the
          // chart's largest, so large values do not tie.
          priority: seg.priority ?? PRIORITY.interior + (99 * Math.abs(seg.value)) / segMaxAbs,
          redundant: sliver || seg.valueLabel === false,
          // A value too short for its segment on an unbroken bridge takes a seat beside it on a leader.
          ...(typeof seg.valueLabel !== 'string' && !wholeAxisSliver ? { noLeader: true } : {}),
          // The value reads as its own sub-bar's; a seat nearer another mark takes a leader.
          ...(mixed || wholeAxisSliver ? { anchor: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } } : {}),
          ...(wholeAxisSliver ? { leaderClear: 'includingPins' as const } : {}),
          candidates: typeof seg.valueLabel !== 'string'
            ? [...[...inkSeat, ...glyphSeat, ...stacked].filter(candidate => candidate.insideFill !== undefined),
              ...(mixed && isTotal && !fits ? besideColumnSeats(rect, tsize, segSpans.flatMap((_, other) => columns[other] === columns[k] ? [] : [segRect(other)])) : []),
              ...(wholeAxisSliver ? besideSegmentSeats(rect, tsize) : [])]
            : mixed && !fits ? [...mixedSliverSeats(rect, tsize, columns[k]!, n), ...stacked]
              : [...inkSeat, ...glyphSeat, ...stacked, ...(wholeAxisSliver ? mixedSliverSeats(rect, tsize, k, n, ['left', 'right'], true) : [])],
        });
      }
    });
    // A total whose segments meet inside the omitted span has no segment that spans the cut: its whole column is cut.
    if (activeBreak && y.break && stackedTotal) for (let c = 0; c < n; c++) {
      const parts = segSpans.filter((_, k) => columns[k] === c);
      const [lo, hi] = [Math.min(...parts.flatMap((part) => [part.sStart, part.sEnd])), Math.max(...parts.flatMap((part) => [part.sStart, part.sEnd]))];
      if (!crossesLinearBreak(lo, hi, activeBreak) || parts.some((part) => crossesLinearBreak(part.sStart, part.sEnd, activeBreak))) continue;
      const glyph = barBreakCut({ x: bx + c * (subW + gap), y: y(hi), w: subW, h: y(lo) - y(hi) }, 'y', y.break.position, `mark:${cat.id}:${c}:break`, stepOwner);
      nodes.push(...glyph.nodes);
      occupied.claim(glyph.rect, 'axis', stepOwner, 'barBreak');
    }
    // marks index keeps input order regardless of draw order
    if (segRects.length > 1) {
      const inputIndex = new Map(segmentsFor(it).map((s, k) => [s.id, k]));
      segRects.sort((a, b) => (inputIndex.get(a.id) ?? 0) - (inputIndex.get(b.id) ?? 0));
    }
    // A mixed step claims its sub-bars one by one above; the gap between them is air.
    if (!(mixed && caseId === undefined)) occupied.claim(barRect, 'mark', stepOwner, 'bar');
    marks.bars.push({ id: it.id, rect: barRect, segments: segRects });

    // connector to next item (explicit connectors handled after the loop)
    // A case's line to its next bar would cross the other case's bar: case bars draw none.
    // A subtotal drawn from the baseline stands apart from the balance: the line skips over it.
    const apart = (item: NormItem) => levels[item.id]?.balance !== undefined;
    // A hidden break on such a subtotal starts a new sum after it, so no line reaches past it.
    let nextIndex = i + 1;
    while (nextIndex < items.length && apart(items[nextIndex]!) && !hiddenAfter.has(items[nextIndex]!.id)) nextIndex++;
    if (nextIndex >= items.length || apart(items[nextIndex]!)) nextIndex = -1;
    if (caseIndex === undefined && !apart(it) && nextIndex > 0 && !hiddenAfter.has(it.id) && !connectorInto.has(items[nextIndex]!.id)) {
      const next = items[nextIndex]!;
      const level = it.type === 'delta' ? lvl.end : totals[it.id]!;
      drawConnector(it.id, next.id, bx + bw, barAt(nextIndex).x, y(level));
    }

    // ---- item value label ----
    const itemValue = isTotal ? totals[it.id]! : lvl.end - lvl.start;
    // A mixed-sign step's own value is the net of its parts, and says so.
    // The item value cell's own format and label override are honoured.
    const valueMeta = { ...(drawSegments.length === 1 ? drawSegments[0] : {}), ...it.valueMeta };
    const own = valueMeta?.format ? { fmt: levelFormatterFromExample(valueMeta.format, options.locale?.language), fmtSigned: signedFormatterFromExample(valueMeta.format, options.locale?.language) } : { fmt, fmtSigned };
    const valueBase = isTotal ? own.fmt(itemValue) : own.fmtSigned(itemValue);
    const net = mixed && !isTotal;
    const builtInNet = localeStrings(options.locale?.language).net;
    const netWord = options.strings?.net ?? builtInNet;
    const itemBase = net ? `${netWord === builtInNet ? netWord.toLowerCase() : netWord} ${valueBase}` : valueBase;
    const text = typeof valueMeta?.valueLabel === 'string' ? valueMeta.valueLabel.replace(/\$\{value\}/g, itemBase) : itemBase;
    const valueShows = shownValue(valueBase, valueMeta?.valueLabel);
    if (valuesOff || !valueShows) undrawnShown.push({ owner: stepOwner, shows: { value: valueBase } });
    if (valuesOff && (options.format !== undefined || valueMeta?.format !== undefined)) wouldBeTexts.set(isTotal ? `total:${it.id}` : `sum:${it.id}`, text);
    if (!isTotal) stepTones.set(it.id, stepTone(itemValue, it.direction));
    // A highlighted step's value is bold, as the totals are.
    const boldStep = !isTotal && categoryRow && highlights.has(cat.id);
    if (boldStep) boldValueIds.add(`sum:${it.id}`);
    if (typeof valueMeta?.valueLabel === 'string') authoredValueIds.add(isTotal ? `total:${it.id}` : `sum:${it.id}`);
    const font = isTotal || boldStep ? strongFont : labelFont;
    const tsize = measure(text, font);
    // Mirror below the bar for negative values — totals included.
    const negative = itemValue < 0;
    const outsideY = negative ? yBot + 4 : yTop - tsize.height - 4;
    const endpoint = i === 0 || i === items.length - 1;
    // The paint the label would sit on is the bar's own (a total's color.total,
    // a highlighted total's focus), so its contrast ink matches it.
    const insidePaint: Paint = stackedTotal
      ? paintOf(drawSegments[drawSegments.length - 1]!)
      : paintOf(it.segments[0]!);
    const insidePattern = scenarioPattern(stackedTotal
      ? drawSegments[drawSegments.length - 1]!.scenario ?? it.scenario
      : it.scenario ?? (it.segments.length === 1 ? it.segments[0]!.scenario : undefined));
    const centredX = bx + bw / 2 - tsize.width / 2;
    const outerCase = caseIndex === 0 || (caseIndex !== undefined && caseIndex === cases.length - 1);
    const outsideSlot = negative ? 'outsideBottom' as const : 'outsideTop' as const;
    const seat = (slot: SlotCandidate['slot'], x: number, y: number, penalty: number) => ({ slot, rect: { x, y, w: tsize.width, h: tsize.height }, penalty });
    // A step that ends on the baseline (a balance falling to zero) keeps its inside value clear of the baseline's claim,
    // or its only free seat collides with the line and the whole row of step values goes to the note.
    const baselineClear = Math.abs((negative ? yBot : yTop) - y0) < 1 ? 1 : 0;
    let valueRequest: LabelRequest = {
      id: isTotal ? `total:${it.id}` : `sum:${it.id}`,
      kind: isTotal ? 'total' : 'segment',
      ...(isTotal ? { claimIds: [`wf:total:${it.id}`] } : {}),
      // A one-part value names its segment back, so a pinned segment placed first takes the value; an authored text keeps its seat.
      ...(drawSegments.length === 1 && typeof drawSegments[0]!.valueLabel !== 'string' && typeof valueMeta?.valueLabel !== 'string'
        ? { printedIn: `segment:${it.id}:${drawSegments[0]!.id}` } : {}),
      owner: stepOwner,
      ...(net ? { role: composedTextRole(text) } : {}),
      text,
      ...(valueShows ? { shows: valueShows } : {}),
      lines: [text],
      font,
      priority: valueMeta?.priority ??
        (isTotal ? PRIORITY.total : endpoint ? PRIORITY.endpoint : PRIORITY.extreme) +
        (highlights.has(cat.id) ? PRIORITY.highlightBonus : 0),
      ...(valueMeta?.valueLabel === false ? { redundant: true } : {}),
      // An authored or a highlighted value passes the density gate, as on column and bar.
      ...(typeof valueMeta?.valueLabel === 'string' || highlights.has(cat.id) ? { keepWhenDense: true as const } : {}),
      candidates: [
        seat(outsideSlot, centredX, outsideY, 0),
        // Crowded, the outer cases' totals stand the series value gap apart over the 2 px case gap, or two equal totals read as one number.
        ...(outerCase && isTotal ? [seat(outsideSlot, caseIndex === 0 ? bx + bw - tsize.width - CASE_LABEL_SHIFT : bx + CASE_LABEL_SHIFT, outsideY, 0)] : []),
        // Where that seat is blocked too, an outer case's value keeps the seat at its bar's inner edge.
        ...(outerCase ? [seat(outsideSlot, caseIndex === 0 ? bx + bw - tsize.width : bx, outsideY, isTotal ? 1 : 0)] : []),
        ...(tsize.height + 4 + baselineClear <= barRect.h && tsize.width + 4 <= bw ? [{
          ...seat('insideEnd', centredX, negative ? yBot - tsize.height - 2 - baselineClear : yTop + 2 + baselineClear, 2),
          insidePaint,
          insidePattern,
          insideFill: effectiveFill(paintColor(theme, insidePaint), insidePattern, theme),
        }] : []),
        // A step that ends on the baseline with no room inside has its outside seat among the category names, and one that
        // ends close to a zero line inside the plot has its seat on that line: its value stands at its other end, the bridge seat an explicit labelPosition gives it.
        ...(!isTotal && (baselineClear > 0 || (y0 < plot.y + plot.h - 1 && outsideY - 3 < y0 && outsideY + tsize.height + 3 > y0))
          ? [seat(negative ? 'outsideTop' : 'outsideBottom', centredX, negative ? yTop - tsize.height - 4 : yBot + 4, 3)] : []),
        // Full mode prints the start and end totals. When the centred seats collide with
        // the neighbouring bar, the end total hangs outward from its bar's outer edge.
        ...(isTotal && endpoint && caseIndex === undefined && items.length > 1 ? [seat(outsideSlot, i === 0 ? bx + bw - tsize.width : bx, outsideY, 3)] : []),
      ],
    };
    // A bar of several segments keeps today's seats for its value, which would otherwise read as the value of one part.
    // A bar of one segment prints that segment's value, so labelPosition places it as on a plain bar.
    if (!segmentedMark || drawSegments.length === 1) valueRequest = positionBarLabel(valueRequest, options, {
      rect: barRect, size: tsize, orientation: 'vertical',
      endPositive: Math.abs(Math.max(lvl.start, lvl.end)) >= Math.abs(Math.min(lvl.start, lvl.end)),
      zero: itemValue === 0, edgeGap: 2, fallback: isTotal ? undefined : 'bridge',
      insidePaint, insidePattern, insideFill: effectiveFill(paintColor(theme, insidePaint), insidePattern, theme),
    });
    (valuesOff ? withheld : labelRequests).push(valueRequest);
    if (caseIndex !== undefined) caseValues[i]!.push(valueRequest);
    // The closing total's net change over the opening total: a second bold value above the total's own.
    if (closingNet !== undefined && isTotal && caseIndex === undefined && i === items.length - 1) {
      const netId = `net:${it.id}`;
      const netText = closingNet.text;
      const netSize = measure(netText, strongFont);
      // With the values off the change takes the total's own seat, so no gap stays under it.
      const netAtBar = valuesOff;
      const netY = netAtBar ? (negative ? outsideY : yTop - netSize.height - 4) : negative ? outsideY + tsize.height + 2 : outsideY - netSize.height - 2;
      boldValueIds.add(netId);
      const oneLine = { slot: outsideSlot, rect: { x: Math.min(bx + bw / 2 - netSize.width / 2, oneLineNet ? Infinity : plot.x + plot.w - netSize.width), y: netY, w: netSize.width, h: netSize.height } };
      // Too wide for its own column: the change and its percent stand on two lines over the bar.
      const twoLines = closingNet.lines.length === 2 ? [(() => {
        const w = Math.max(...closingNet.lines.map((line) => measure(line, strongFont).width));
        const h = netSize.height * 2;
        return { slot: outsideSlot, rect: { x: bx + bw / 2 - w / 2, y: netAtBar ? (negative ? outsideY : yTop - h - 4) : negative ? outsideY + tsize.height + 2 : outsideY - h - 2, w, h }, lines: closingNet.lines };
      })()] : [];
      // One line ends at the plot's edge at the latest. It comes first where it stays beside the column of the bar before it.
      const oneLineClear = oneLine.rect.x >= bx - (band.step - bw) + 2;
      const netRequest: LabelRequest = {
        id: netId,
        kind: 'total',
        owner: stepOwner,
        // A derived difference with its percent: a composed text, not one of the source values.
        role: composedTextRole(netText),
        text: netText,
        lines: [netText],
        font: strongFont,
        // A step's own value outranks the difference of the totals, which a note can carry.
        priority: PRIORITY.interior,
        candidates: [
          ...(oneLineClear || oneLineNet ? [oneLine] : [...twoLines, oneLine]),
          // It hangs inward from the bar's outer edge.
          { slot: outsideSlot, rect: { x: bx + bw - netSize.width, y: netY, w: netSize.width, h: netSize.height } },
          ...(oneLineClear || oneLineNet ? twoLines : []),
        ].map((candidate, penalty) => ({ ...candidate, penalty })),
      };
      if (hasLabelPosition(options) && !segmentedMark && !valuesOff && !options.labelPlacements?.[netId]) {
        // The net shares the total's anchor; a leader to the bar would cross the total's value.
        netRequest.noLeader = true;
        netRequest.candidates = [
          ...netRequest.candidates.map(candidate => ({ ...candidate,
            rect: { ...candidate.rect, y: negative ? outsideY : yTop - candidate.rect.h - 4 } })),
          ...netRequest.candidates.map(candidate => ({ ...candidate, penalty: candidate.penalty + 3, outsidePlot: true })),
        ];
      }
      labelRequests.push(netRequest);
    } else if (closingChange !== undefined && caseIndex === undefined && i === items.length - 1) {
      // A host's net change that this bridge does not draw.
      withheld.push({ id: `net:${it.id}`, kind: 'total', owner: stepOwner });
    }

    // ---- category label: once per step ----
    if (caseIndex !== undefined && caseIndex > 0) return;
    const catInfo = catInfos[i]!;
    // Every label centres on its bar; a date row is ONE
    // row at the axis band, never per-bar depths and never the stagger tier.
    const catX = catPlan.x(i);
    const catY = catRowY;
    const rotated = catPlan.rotation !== 0;
    labelRequests.push({
      id: `category:${cat.id}`,
      kind: 'category',
      owner: { categoryId: cat.id },
      text: cat.label,
      lines: catInfo.lines,
      ...categoryLineAlign(catPlan, i),
      ...(catInfo.title !== undefined ? { title: catInfo.title } : {}),
      font: catFont,
      priority: PRIORITY.endpoint,
      // A stride-hidden date label is the row's decision (one info lint), not a loss.
      redundant: !catPlan.keep[i],
      ...(rotated ? { rotate: -45 } : {}),
      candidates: rotated
        ? [
            {
              slot: 'below',
              rect: rotatedNameRect(caseIndex === undefined ? bx + bw / 2 : band.center(i), catY - 6, catInfo.h),
              penalty: 0,
            },
          ]
        : [
            {
              slot: 'below',
              rect: { x: catX, y: catY, w: catInfo.w, h: catInfo.h },
              penalty: 0,
            },
            // Second tier: lets a name yield to a value label that still
            // reaches the row. Prose only.
            ...(dateNumericTicks
              ? []
              : [
                  {
                    slot: 'belowShifted',
                    rect: { x: catX, y: catY + catRowH + CAT_TIER_GAP, w: catInfo.w, h: catInfo.h },
                    penalty: 1,
                  },
                ]),
          ],
    });
  }

  // ---- explicit connectors (anchored / non-adjacent pairs) ----
  for (const c of connectors) {
    if (c.hidden) continue;
    const fromIdx = items.findIndex((x) => x.id === c.from);
    const toIdx = items.findIndex((x) => x.id === c.to);
    if (fromIdx < 0 || toIdx < 0) {
      warnings.push({
        code: 'unknown-connector-endpoint',
        severity: 'warn',
        message: `connector ${c.from}→${c.to}: unknown item id — skipped`,
      });
      continue;
    }
    const level = anchorLevel(c.from, c.anchor);
    if (level === null) continue;
    if (nodes.some((n) => n.id === `connector:${c.from}:${c.to}`)) continue; // already drawn as default
    const ends = [barAt(fromIdx).x + barAt(fromIdx).w, barAt(toIdx).x];
    drawConnector(c.from, c.to, Math.min(...ends), Math.max(...ends), y(level));
  }

  return {
    requests: labelRequests,
    claims: occupied.snapshot(),
    width: size.width,
    breakTo: activeBreak?.to,
    straight: !axisTitle && plot.h > MIN_PLOT_H && y0 >= plot.y + plot.h - 1 && !labelRequests.some(({ id }) => id.startsWith('segment:')),
    solve,
  };

  // ---- solve labels ----
  function solve(): BridgePass {
  const solveCtx: SolveCtx = labelCtx(theme, size, options, {
    measure,
    plot,
    labelPad: VALUE_PAD,
  });
  const rowValues = labelRequests.filter(request => /^(sum|total):/.test(request.id) && !authoredValueIds.has(request.id));
  const valueRows = [...new Set(rowValues.map(request => `${request.kind}:${request.owner.seriesId ?? ''}`))].map(role => ({
      ids: rowValues.filter(request => `${request.kind}:${request.owner.seriesId ?? ''}` === role).map(request => request.id),
      alternate: true,
    }));
  // The narrowest plot in which the printed step values still read (bandFloor.ts).
  // Category names do not set it: they wrap, step down and rotate (the row cascade), so the room a
  // rotated first name takes left of the plot is not chrome either: it comes and goes with the
  // rotation, and counting it would make the floor jump between widths.
  // In full mode a step value hidden for a collision goes to the note and sets no floor.
  // A total counts unless its blocked value is owed to the note. A hidden name is the
  // registry's check on the finished chart (namesMustPrint): a probe at a short first height
  // hides names that the grown chart prints.
  const full = options.mode !== 'compact';
  const plotFloor = (placed: readonly PlacedLabel[]) => {
    const valueLabels = new Map(placed.map((label) => [label.id, label]));
    return valueLabelPlotFloor(plot.w, marks.bars.map((bar, k) => ({
      bar: bar.rect,
      group: String(cases.length > 0 ? Math.floor(k / cases.length) : k),
      labels: [valueLabels.has(`sum:${bar.id}`) ? floorValueLabel(valueLabels.get(`sum:${bar.id}`), full) : printedValueLabel(valueLabels.get(`total:${bar.id}`))].flatMap((rect) => rect ?? []),
    })), !full);
  };
  const narrowForm = (options as { [NARROW_FORM]?: true })[NARROW_FORM] === true;
  const unlabelled = narrowForm ? occupied.snapshot() : [];
  // Only the chart values thin by row. An annotation never belongs to a sum or total row.
  const takeRowIndex = isCachedTextMeasurer(measure) ? (index: typeof occupied) => { occupied = index; } : undefined;
  let solved = solveLabels(labelRequests, occupied, { ...solveCtx, valueRows }, undefined, takeRowIndex);
  let minPlotW = plotFloor(solved.placed);
  // Step values the solver seats closer than the floor's air refuse the width: the narrower form (NARROW_FORM)
  // thins them as a narrower width does (every second value, then none), so a chart that draws at a width draws wider.
  if (narrowForm && minPlotW > plot.w + SIZE_TOLERANCE) for (const from of ['alternate', 'none'] as const) {
    const index = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
    index.tickColumns = occupied.tickColumns;
    for (const claim of unlabelled) index.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
    const thinned = solveLabels(labelRequests, index, { ...solveCtx, valueRows: valueRows.map(row => row.ids[0]?.startsWith('sum:') ? { ...row, from } : row) });
    const floor = plotFloor(thinned.placed);
    if (floor > plot.w + SIZE_TOLERANCE) continue;
    occupied = index;
    solved = thinned;
    minPlotW = floor;
    break;
  }
  applyValueAxisTitleInk(solved.placed);
  pushAll(warnings, solved.warnings);
  marks.shown = [...undrawnShown, ...oneSegmentShown(marks.bars, solved.placed, cases.length > 0)];
  // A step's value beside its bar reads in its sign's ink; one inside a fill
  // keeps the contrast ink the solver chose for it.
  if (signBridge) {
    for (const label of solved.placed) {
      const tone = label.id.startsWith('sum:') ? stepTones.get(label.id.slice('sum:'.length)) : undefined;
      if (tone && tone !== 'neutral' && !label.slot?.startsWith('inside')) label.ink = options.colorblindSafe === true ? colorblindPaint(tone) : { token: tone };
    }
    if (closingNet !== undefined) {
      const net = solved.placed.find((label) => label.id.startsWith('net:'));
      if (net && closingNet.tone !== 'neutral') net.ink = options.colorblindSafe === true ? colorblindPaint(closingNet.tone) : { token: closingNet.tone };
      // The two lines have one centre, the bar's. One line fills its box and needs no alignment.
      if (net && net.lines.length > 1) net.align = 'middle';
    }
  }

  // ---- annotations ----
  const totalsOrder = items.filter((it) => it.type !== 'delta');
  const resolve = categoryAnchors(items, (norm, i, step) => {
    // Under cases an anchor names its case: { categoryId, seriesId: '<case>' }.
    const k = cases.findIndex((c) => c.id === norm.seriesId);
    if (cases.length > 0 && k < 0) return null;
    const it = k < 0 ? step : caseItems[k]![i]!;
    const lvl = levels[it.id]!;
    const edge = norm.edge ?? 'total';
    const comparisonValue = edge === 'start' ? lvl.start : it.type === 'delta' ? lvl.end : totals[it.id]!;
    const value = edge === 'total' && it.type === 'delta' ? lvl.end - lvl.start : comparisonValue;
    const anchorLevel =
      edge === 'start' ? lvl.start : edge === 'end' ? lvl.end : Math.max(lvl.start, lvl.end);
    return {
      x: k < 0 ? band.center(i) : band.position(i) + k * (caseW + CASE_GAP) + caseW / 2,
      y: y(anchorLevel),
      value,
      comparisonValue,
      date: it.date,
      label: it.label,
      owner: k < 0 ? { categoryId: it.id } : { categoryId: step.id, seriesId: cases[k]!.id },
    };
  });
  const annotations = options.annotations ?? [];
  const annPlot: Rect = {
    x: plot.x,
    y: plot.y - annPad,
    w: plot.w,
    h: plot.h + annPad,
  };
  // A bracket falls back to the top row where its seat is taken.
  const bracketTopRow = annPlot.y + bracketLabelH + 3;
  const bracketSpans = preparedSpans ?? validSpans(annotations);
  // The shared row clears every step and value label covered by a valid bracket.
  let tops: Map<Id, number> | undefined;
  const spanSeat = (span: BracketSteps) => {
    if (!tops) {
      tops = new Map();
      for (const bar of marks.bars) tops.set(bar.id, Math.min(tops.get(bar.id) ?? Infinity, bar.rect.y));
      for (const label of solved.placed) {
        const id = label.owner.categoryId;
        if (id !== undefined && !label.hidden && label.kind !== 'category') tops.set(id, Math.min(tops.get(id) ?? Infinity, label.rect.y));
      }
    }
    let top = Infinity;
    for (const step of span.steps) top = Math.min(top, tops.get(step.id) ?? Infinity);
    return top - BRACKET_GAP - BRACKET_TICK;
  };
  const bracketRowFree = bracketSpans.length ? Math.min(...bracketSpans.map(spanSeat)) : undefined;
  const bracketRow = bracketRowFree === undefined ? undefined : Math.max(bracketTopRow, bracketRowFree);
  const sourceValues = annotations.some(annotation => annotation.kind === 'valueLine')
    ? data.items.flatMap(item => item.values ?? (item.segments?.length ? item.segments.map(segment => segment.value) : [item.value ?? null]))
      .filter(value => value !== null) : [];
  const annResult = runAnnotatePass({
    annotations,
    resolve,
    spanBracket: (annotation) => totalChangeBracket(annotation, data),
    // A box given by category wraps the step's whole band.
    drawingCategoryBand: categoryBandFromCenters(items.map((it) => it.id), plot, (i) => band.center(i), 'x'),
    defaultSpan:
      totalsOrder.length >= 2
        ? { from: totalsOrder[0]!.id, to: totalsOrder[totalsOrder.length - 1]!.id }
        : items.length >= 2
          ? { from: items[0]!.id, to: items[items.length - 1]!.id }
          : undefined,
    occupied,
    plot: annPlot,
    // Annotation labels draw bold (see labelsToNodes below), so the pass measures them bold.
    theme: emphasisLabelTheme(theme),
    plainLabelWeight: theme.type.label.weight,
    measure,
    format: options.format,
    locale: options.locale?.language,
    levelSpec: raster.spec,
    strings: options.strings,
    valueLinePercentLevels: options.unit === '%' || sourceValues.length > 0 && sourceValues.every(isPctCell),
    solveCtx,
    yScale: y,
    annotationBandReserved: true,
    resolveSpan: (fromId, toId) => {
      const span = spanFor(fromId, toId);
      if ('error' in span) return span;
      const { i, j, sum, steps } = span;
      return {
        left: band.position(i),
        right: band.position(j) + band.bandwidth,
        y: bracketTopRow,
        // Each bracket stands on the shared row; `bracketRow: 'span'` keeps it right above its own steps.
        spanY: options.bracketRow === 'span' ? Math.max(bracketTopRow, spanSeat(span)) : bracketRow!,
        sum, steps,
      };
    },
  });
  pushAll(warnings, annResult.warnings);

  // ---- emit ----
  const allLabels: PlacedLabel[] = [...solved.placed, ...annResult.labels];
  // Band selection reads label visibility, seats and warnings. Only the chosen
  // pass needs its scene, accessibility text and occupied rectangles.
  const finish = (): Geometry<WaterfallMarks, WaterfallDerived> => {
    // Reported here, so that no pass is chosen for its count of warnings.
    if (!valuesOff) warnSliverLabels(warnings, sliverNames, categoryRow && !activeBreak ? undefined : 'widen or heighten the chart, or shorten the values with a coarser format');
    // On a mixed-sign segment stack the up and down segments share a top edge
    // and the later one paints over the earlier: the `−33` label's ink was
    // decided against sky (8.45:1) and lands on navy (2.40:1 standard, below AA
    // in 6/6 presets). Halo it against the page instead — the same device its
    // sibling label already gets for carrying a leader — and re-decide the ink
    // against the page, because `inkInverse === background` in all six presets
    // and a halo alone is a no-op on the two dark ones (see markVisibility.ts).
    haloOverpaintedInsideLabels(nodes, allLabels, theme);
    spliceAnnotationNodes(nodes, annResult.nodes);
    pushAll(
      nodes,
      labelsToNodes(theme, allLabels, (l) =>
        // A category label is drawn at the font its row was measured at.
        l.kind === 'total' || boldValueIds.has(l.id) ? strongFont : l.kind === 'segment' ? segmentFont : l.kind === 'category' ? catFont : l.kind === 'annotation' || l.kind === 'valueLine' ? { ...labelFont, weight: emphasisWeight(theme) } : labelFont, nodes,
      ),
    );


    return withUnprintedClaims({
      type: 'waterfall',
      size,
      sizing: {
        ...bandSizing('waterfall', size, plot.w + catOverhang, band.step, typeClassCap() === 'XS' ? Math.max(MIN_COMPACT_PLOT + catOverhang, minPlotW) : minPlotW),
        ...(nodes.some(node => node.part === 'barBreak') ? { [HEIGHT_STRUCTURE]: true } : {}),
      },
      plot,
      scene: withSegmentSeams(nodes, theme),
      labels: allLabels,
      axes: [
        {
          axis: 'x',
          baselineNodeId: baselineId,
          ticks: items.map((it, i) => ({
            at: it.id,
            pos: band.center(i),
            labelId: `category:${it.id}`,
          })),
        },
      ],
      annotations: annResult.placed,
      legend: frameResult.legend,
      frame: frameResult.frame,
      marks,
      derived: {
        levels,
        totals,
        totalBasis,
        tickBand: {
          reserved: catBandH,
          measuredLines: catTickMaxLines,
          lineHeight: catFont.size * 1.2,
          extra: catStaggerExtra,
          dateNumeric: dateNumericTicks,
          position: 'below' as const,
        },
      },
      a11y: a11yDescription(options, chartString(options, 'waterfallChart'), cases.length ? [structureCount('cases', cases.length, undefined, options)] : []),
      ...(paintWarningRules.length ? { paintWarningRules } : {}),
      warnings,
      debug: { occupied: occupied.snapshot(), decisions: [...solved.decisions, ...annResult.decisions] },
    }, withheld.flatMap((request) => requestClaims(request, options) ?? []));
  };
  // Each drawn bracket label stands on the shared row (labelOffsets come later), so the room over it is empty.
  const bracketLabels = new Set(annResult.placed.filter((placed) => placed.kind === 'bracket').map((placed) => `annotation:${placed.id}`));
  const onRow = bracketRowFree !== undefined && options.bracketRow !== 'span' && annResult.labels
    .filter((label) => bracketLabels.has(label.id) && label.hidden === undefined)
    .every((label) => label.rect.y + label.rect.h + 3 >= bracketRow! - 0.5);
  return { labels: allLabels, warnings, finish, annotationLegDeficit: annResult.legDeficit, pad: extraAnnPad, plotW: plot.w, minPlotW, valueRows: valueRows.map(({ ids }) => ids), unsafeBreak, ...(onRow ? { bracketSlack: Math.min(bracketRowFree! - bracketTopRow, bracketRoom) } : {}),
    ...(unsafeBreak && !enforceBreakOrder ? { repairBreak: () => drawBridge(options, extraAnnPad, bracketCut, undefined, true, oneLineNet).solve() } : {}) };
  }
  }

  };

  // ---- helpers ----

  function measureCategoryBand(frame: Rect) {
    // The band only depends on the frame's x-extent, so it can be built before
    // the plot: category labels are wrapped and measured up front, and when
    // adjacent wrapped labels are wider than the band step the axis reserves a
    // second tier row that the belowShifted candidates stagger into.
    // On a vertical bridge a bar that is too narrow for
    // its widest segment value (with 2 px each side) widens, up to 74% of its column, so the value
    // reads inside its segment instead of in the note. Only an unset bandFraction moves.
    const segmentValueWidth = categoryRow && options.bandFraction === undefined && options.labels !== false && cases.length === 0
      ? Math.max(0, maxOf(items.filter((it) => it.totalSegments ? derivedTotalSegments.has(it.id) : it.authoredSegments && !(it.segments.some((seg) => seg.value > 0) && it.segments.some((seg) => seg.value < 0)))
        .flatMap((it) => segmentsFor(it).map((seg) => measure(it.type === 'delta' ? fmtSigned(seg.value) : fmt(seg.value), { family: theme.type.family, ...theme.type.label }).width + 4))))
      : 0;
    const fractionFor = (w: number) => {
      const base = options.bandFraction ?? 0.62;
      if (segmentValueWidth === 0) return base;
      // The step does not depend on the fraction: inner and outer padding trade off one for one.
      const step = w / (items.length + 0.1);
      return Math.min(0.74, Math.max(base, segmentValueWidth / step));
    };
    // An end total whose two columns are too narrow for their values keeps the room of one value beside its outer column.
    const closing = items[items.length - 1]!;
    const pair = stepSegments.get(closing);
    const closingValue = !(NO_CLOSING_ROOM in options) && pair?.mixed && closing.type !== 'delta' && categoryRow && options.labels !== false && cases.length === 0 && options.bandFraction === undefined
      ? Math.max(...pair.drawSegments.map((seg) => measure(fmt(seg.value), { family: theme.type.family, ...theme.type.label, size: Math.min(theme.type.label.size, secondaryType(theme).size) }).width)) : 0;
    const closingRoom = (w: number) => 2 * closingValue + 10 > 0.92 * w / (items.length + 0.1) ? closingValue + 6 : 0;
    const bandFor = (x0: number, w: number) =>
      bandScale(items.length, [x0, x0 + w - closingRoom(w)], {
        paddingInner: 1 - fractionFor(w),
        paddingOuter: (1 - fractionFor(w)) / 2 + 0.05,
      });
    let plotLeft = frame.x;
    let plotWidth = frame.w;
    let band = bandFor(plotLeft, plotWidth);
    // One cascade decides the whole row (wrap, font step, uniform
    // stride for dates, 45° for prose); no name is hidden by a local sweep.
    let singleLine: CategoryRowPlan['infos'] | undefined;
    const planRow = (b: typeof band, rotate?: false) =>
      planCategoryRow({
        labels: itemNames,
        ...(frameRows ? { onSingleLineFit: (infos: CategoryRowPlan['infos']) => { singleLine = infos; } } : {}),
        centers: items.map((_, i) => b.center(i)),
        step: b.step,
        fonts: [tickFont, { family: theme.type.family, ...theme.type.footnote }],
        measure,
        plotHeight: frame.h,
        target: options.target, textScale: textScaleOf(options),
        range: b.range, spreadBeforeRotate: categoryRow,
        ...(rotate === false ? { rotate } : {}),
      });
    let catPlan = planRow(band);
    // A rotated first name hangs left of its bar; the plot yields that much.
    const widthBeforeRow = plotWidth;
    if (categoryRow) ({ plan: catPlan, band, x0: plotLeft, width: plotWidth } = yieldToRotatedName(catPlan, band, items.length, plotLeft, plotWidth, bandFor, planRow));
    const catOverhang = widthBeforeRow - plotWidth;
    return { catPlan, band, plotWidth, plotLeft, catOverhang, widthOnly: catOverhang === 0 && singleLine === catPlan.infos };
  }

  function normalizeItem(raw: WaterfallItem, i: number): NormItem {
    if (!raw?.id) throw new NormalizeError('missing-id', `items[${i}]`, 'item requires an id', undefined, undefined, ['data', 'items', i, 'id']);
    const type = raw.type ?? 'delta';
    const path = `items[${raw.id}]`;
    const checkCell = raw.value !== undefined ? normalizeCell(raw.value, `${path}.value`) : null;
    const checkValue = checkCell === null ? null : cellValue(checkCell);
    let segments: NormItem['segments'];
    const authored = raw.segments && raw.segments.length > 0
      ? raw.segments.map((s, k) => {
        const cell = normalizeCell(s.value, `${path}.segments[${k}].value`);
        const v = cellValue(cell);
        if (v === null) throw new NormalizeError('missing-value', `${path}.segments[${k}]`, 'segment needs a numeric value', undefined, undefined, ['data', 'items', i, 'segments', k]);
        const meta = cellMeta(cell);
        return {
          id: s.id ?? `s${k}`,
          label: s.label,
          value: v,
          colorRole: s.colorRole,
          scenario: normalizeScenario(s.scenario ?? meta?.scenario, `${path}.segments[${k}].scenario`),
          fill: meta?.fill,
          ...cellText(meta),
        };
      })
      : undefined;
    if (type !== 'delta') {
      // The rect is computed from the level. An authored value fill paints it, as on a step.
      const fill = checkCell === null ? undefined : cellMeta(checkCell)?.fill;
      segments = [{ id: '__total', value: 0, ...(fill ? { fill } : {}) }];
    } else if (authored) {
      segments = authored;
    } else {
      if (checkValue === null) {
        throw new NormalizeError('missing-value', path, `delta item needs a value or segments`);
      }
      const meta = checkCell === null ? null : cellMeta(checkCell);
      segments = [
        {
          id: '__value',
          value: checkValue,
          ...(raw.colorRole ? { colorRole: raw.colorRole } : {}),
          scenario: normalizeScenario(raw.scenario ?? meta?.scenario, `${path}.scenario`),
          fill: meta?.fill,
          ...cellText(meta),
        },
      ];
    }
    return {
      id: raw.id,
      label: raw.label ?? raw.id,
      type,
      date: raw.date,
      toBaseline: raw.toBaseline ?? false,
      checkValue,
      ...(checkCell === null ? {} : { valueMeta: cellText(cellMeta(checkCell)) }),
      segments,
      authoredSegments: type === 'delta' && authored !== undefined,
      ...(type !== 'delta' && authored ? { totalSegments: authored } : {}),
      scenario: normalizeScenario(raw.scenario, `${path}.scenario`),
      direction: raw.direction,
    };
  }

  function caseItem(raw: WaterfallItem, i: number, caseId: Id, k: number): NormItem {
    const norm = normalizeItem({ ...raw, id: `${raw.id}:${caseId}`, value: raw.values?.[k], values: undefined }, i);
    return { ...norm, label: raw.label ?? raw.id, segments: norm.segments.map((seg) => ({ ...seg, id: caseId })) };
  }

  /** A case's bars take its series colour, as grouped columns do; sign reads from the step and its signed label. */
  function casePaint(k: number): Paint {
    return themeSeriesPaint(k, paletteRamp ? options.palette : undefined);
  }

  function segmentPaint(it: NormItem, seg: NormItem['segments'][number]): Paint {
    // A catalogued segment takes its id's one paint below, so differing fills of one id do not split it.
    if (seg.fill && !segmentCatalog.has(seg.id)) return { css: seg.fill };
    const identity = segmentCatalog.get(seg.id);
    if (identity) return identityPaint(identity);
    // A plain step's own colour role, such as a grey step: neutralLight.
    if (seg.colorRole) return markRolePaint(seg.colorRole, true);
    if (signBridge && it.type === 'delta') return tonePaint(stepTone(seg.value, it.direction), options.colorblindSafe === true);
    if (highlights.has(it.id)) return { token: 'focus' };
    // Totals keep color.total under 'sign' too: a dark theme caps its large
    // fills there, and ink is its light text colour. The token falls
    // back to ink when a theme leaves total unset.
    if (it.type !== 'delta') return { token: 'total' };
    if (signSteps) return tonePaint(stepTone(seg.value, it.direction), options.colorblindSafe === true);
    return paletteRamp ? themeSeriesPaint(0, options.palette) : { token: 'neutralMark' };
  }

  function identityPaint(identity: { id: Id; colorRole?: string; fill?: string; slot: number }): Paint {
    return segmentPaints.get(identity.id) ?? rawIdentityPaint(identity);
  }

  function rawIdentityPaint(identity: { id: Id; colorRole?: string; fill?: string; slot: number }): Paint {
    if (identity.fill) return { css: identity.fill };
    return identity.colorRole
      ? segmentRoles.get(identity.id)!
      : themeSeriesPaint(identity.slot, paletteRamp ? options.palette : undefined);
  }

  function scenarioPattern(scenario?: string): 'hatch45' | 'outline' | undefined {
    return scenario === 'FC' ? 'hatch45' : scenario === 'PL' ? 'outline' : undefined;
  }
}

/**
 * Whether steps take their sign's colour (theme `marks.bridge`). A host that
 * adapts this layout may ask for 'sign' where the theme leaves the field
 * unset: the pvm bridge does, since its effects have no colour of their own
 * and a gain drawn grey beside a total in the accent reads as nothing.
 */
function isSignBridge(theme: Theme, options: WaterfallOptions): boolean {
  const bridge = theme.marks?.bridge ?? (options as { bridgeDefault?: 'sign' }).bridgeDefault;
  return bridge === 'sign' && options.signColor !== false;
}

/**
 * whether a plain step takes its verdict's fill. `signColor` decides;
 * unset, a theme's `marks.bridge` does, and without one every step does
 * unless the spec names a palette, which identifies the bridge (as on pvm).
 */
function stepsBySign(theme: Theme, options: WaterfallOptions): boolean {
  const bridge = theme.marks?.bridge ?? (options as { bridgeDefault?: 'sign' }).bridgeDefault;
  return options.signColor ?? (bridge === undefined ? options.palette === undefined : bridge === 'sign');
}

/** A step's verdict, as column's signColor: its sign times the item's direction; zero judges nothing. */
function stepTone(value: number, direction?: Direction): 'good' | 'bad' | 'neutral' {
  return value === 0 ? 'neutral' : (value > 0) === (direction !== 'lowerIsBetter') ? 'good' : 'bad';
}

function tonePaint(tone: 'good' | 'bad' | 'neutral', colorblind: boolean): Paint {
  return tone === 'neutral' ? { token: 'neutralMark' } : colorblind ? colorblindPaint(tone, true) : signedFillPaint(tone);
}

/** The thin strip a bridge connector's ink occupies, for label dodging.
 *  Ends inset by `BRIDGE_END_GAP` to match insetBridgeEnds(): the claim must
 *  not assert ink in the air gap the renderer guarantees at each bar corner. */
function connectorClaim(xa: number, xb: number, cy: number): Rect {
  const x1 = Math.min(xa, xb) + BRIDGE_END_GAP;
  const x2 = Math.max(xa, xb) - BRIDGE_END_GAP;
  return {
    x: x1,
    y: cy - 1,
    w: Math.max(x2 - x1, 1),
    h: 2,
  };
}

/** Bound on the binary rounding of adding `values`: at most two additions per summand (segment and running sum). */
function sumRoundoff(values: readonly number[]): number {
  const roundoff = values.length * Number.EPSILON;
  return roundoff / (1 - roundoff) * values.reduce((sum, value) => sum + Math.abs(value), 0);
}

/**
 * Neumaier's compensated sum: the sum of `values` without the rounding a plain
 * running sum collects (999999999999990 plus forty 0.025 steps is 999999999999991).
 * A sum of terms that cancel is 0, not the float residue of its terms: 10.1 + 3.3 − 13.4 closes at 0.
 */
function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let carry = 0;
  for (const value of values) {
    const next = sum + value;
    carry += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return cleanFloat(sum + carry, values.reduce((scale, value) => scale + Math.abs(value), 0));
}
