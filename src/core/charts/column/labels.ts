import { hasLabelPosition, positionBarLabel } from '../band/labelPosition';
/**
 * Column phase 3, label planning: the phase 2 geometry in, label requests
 * for the solver out. The value labels come first (their font step reports
 * before the adjacency lint runs over the marks), then the totals, the
 * anomaly rule, the reference ticks, the net line and the category row.
 */

import { chosenValueIndices } from '../band/valueSelection';
import { namesOnly } from '../../markVisibility';
import type { Rect } from '../../geometry';
import { notApplicableGlyph, numberRange } from '../../format';
import { categoryLineAlign, placeCategoryTitle, rotatedNameRect, verticalNameRect, yearRowRequests } from '../../label/categoryRow';
import type { OccupiedIndex } from '../../label/occupied';
import { ownReferenceFirst, REFERENCE_MARKER_R } from '../band/ticks';
import { leaderFor, PRIORITY, sameOwner, SERIES_VALUE_GAP, solveLabels, type LabelRequest, type SlotCandidate, type SolveCtx, type SolveResult } from '../../label/solver';
import type { DataRange } from '../../rangeRules';
import { hasCompleteTextWidths } from '../../fontMetrics/injected';
import type { FontSpec } from '../../text';
import type { LabelContent } from '../../types/options';
import type { LintWarning, PlacedLabel, ShownTexts } from '../../types/scene';
import { breakParts, compactValueLabelFont, fitsInside, groupedValueLabelPolicy, linesSize, digitSeat, acrossValueLines, digitSeatEdge, segmentLabelCandidates, segmentTooShort, shownParts, valueRowCrowded, valueShareLines, warnGroupedShare, warnShareParts, warnSliverLabels } from '../band/labels';
import { STACK_ROOM } from '../band/insideMin';
import { stepDownFont } from '../../label/rowFit';
import { lineBox } from '../../label/fitText';
import { groupedOffsets } from '../band/groups';
import { netTotalCandidates } from '../band/netTotals';
import { triesSeat } from '../band/seatTrial';
import { totalLabelCandidates } from '../band/totals';
import { rankValueLabels } from '../band/valueDensity';
import { canTryRowPeak, lateTotals, planCrowdedRow, triesLateTotals } from '../band/crowdedRow';
import { netLineName, onePartDrawn, printsValue } from '../band/stacks';
import { restValueHiding, restValuesHidden } from '../../restLabels';
import { emphasisWeight } from '../../theme';
import { netInsideStack, outsideTickReach } from './marks';
import { NET_TICK_REACH } from './netTick';
import type { IntegratedVariancePoint } from './layout';
import { kindContent as contentOf, kindSetting } from '../labelOn';
import { edgeNameFont, integratedTick, pyTickKeyed, rightEdgeSeriesLabels, RIGHT_EDGE_GAP, cellValueFmt, shareTextOf, toDateOnValues } from './domain';
import { toDateLabel } from '../../partialPeriod';
import {
  ANOMALY_FLAG_GAP,
  ANOMALY_FLAG_H,
  type BarPlace,
  type ColumnArea,
  type ColumnDomain,
  type ColumnMarkGeometry,
  type ColumnPaints,
  PY_TICK_LEAD,
  PLAN_TICK_REACH,
  EDGE_IN_MARGIN,
  TALLER_FIRST,
  tickKeyed,
} from './model';
import { composedTextRole } from '../../textRole';
import { textScaleOf } from '../../typeFloors';
import { noteName } from '../../calendarData';
import { chartString } from '../../strings';
import { maxOf, minOf, pushAll } from '../../arrays';

export const COLUMN_LABEL_PAD = 2;

/** The label's parts, each with its text: the value, its share, the category and series names. */
function composeParts(
  domain: ColumnDomain,
  content: LabelContent,
  abs: number | null,
  pct: number | null,
  catLabel: string,
  serLabel: string,
  authoredPct: boolean,
  valueFmt: (v: number) => string,
  /** The segment's ids, for its sum-consistent share text. */
  ids?: { categoryId: string; seriesId: string },
): [LabelContent[number], string][] {
  const parts: [LabelContent[number], string][] = [];
  for (const c of content) {
    if (c === 'absolute' && abs !== null) parts.push([c, valueFmt(abs)]);
    else if (c === 'percent' && pct !== null) parts.push([c, ids ? shareTextOf(domain, ids.categoryId, ids.seriesId, pct, authoredPct) : authoredPct ? domain.authoredPctFmt(pct) : domain.pctFmt(pct)]);
    else if (c === 'category' && catLabel) parts.push([c, catLabel]);
    else if (c === 'series' && serLabel) parts.push([c, serLabel]);
  }
  return parts;
}

/** The label's parts as lines: the value and its share one over the other, the rest on one line. */
function composeLines(...args: Parameters<typeof composeParts>): string[] {
  return valueShareLines(composeParts(...args));
}

function composeText(...args: Parameters<typeof composeLines>): string {
  return composeLines(...args).join(' ');
}

/** The solver's default label pad. */
const LABEL_PAD = 2;

/**
 * How far a plan tick behind its column reaches past each side, or undefined
 * where it draws in front: under referenceTick.position 'front', and where the
 * columns stand under 7 px apart, which would hide the tick's ends too.
 * It reaches 4 px, less where the gap is narrow (3 px stay between two
 * ticks). It keeps the 2 px of a tick in front where the 2 px more would push
 * a plan value beside its tick, named or as a number, into the next column or
 * the end of its tick: the label starts 3 px past its tick's end and keeps
 * the label pad.
 */
export function planTickEnds(domain: ColumnDomain, area: ColumnArea): number | undefined {
  const { band, tickFont, y } = area;
  const gap = band.step - band.bandwidth;
  if (!domain.tickBehind || gap < MIN_BEHIND_GAP) return undefined;
  const ends = Math.max(2, Math.min(PLAN_TICK_REACH, (gap - 3) / 2));
  const content = contentOf(domain.options, 'tick', ['absolute', 'series']);
  if (ends <= 2 || !content || domain.variant === 'stacked100') return ends;
  const pushed = domain.refSeries.some((s) => domain.cats.some((c, ci) => {
    const v = domain.plottedOf(s, ci);
    if (v === null || ci === domain.cats.length - 1) return false;
    const next = domain.plottedOf(s, ci + 1);
    return [content, content.filter((part) => part !== 'series')].some((parts) => {
      const size = domain.measure(composeText(domain, parts, v, null, c.label ?? c.id, s.label, false, domain.valueSpec.forSeries(s)), tickFont);
      const top = y(v) - size.height / 2 - LABEL_PAD;
      const bottom = y(v) + size.height / 2 + LABEL_PAD;
      // What the label meets at its height: the next column, and the end of the next tick.
      const column = top < y(domain.negBotP[ci + 1]!) && bottom > y(domain.posTopP[ci + 1]!);
      const tick = next !== null && top < y(next) && bottom > y(next);
      const fits = (lead: number, nextEnds: number) => lead + size.width + LABEL_PAD <= Math.min(column ? gap : Infinity, tick ? gap - nextEnds : Infinity);
      return fits(5, 2) && !fits(ends + 3, ends);
    });
  }));
  return pushed ? 2 : ends;
}

/** The least gap between two columns that shows a plan tick behind them. */
const MIN_BEHIND_GAP = 7;

/**
 * An empty category prints one "n/a" on the baseline; on a 100% stack its
 * n/a glyph is drawn already. A missing part of a drawn stack prints
 * nothing: the column shows the parts it has, and the notes list names the gap.
 */
function emptyCategoryMarkers(domain: ColumnDomain, area: ColumnArea, requests: LabelRequest[]): void {
  if (domain.variant === 'grouped') return;
  const { band, tickFont } = area;
  const na = notApplicableGlyph(domain.options.strings);
  domain.cats.forEach((c, ci) => {
    if (!domain.emptyCats.has(c.id) || domain.naCats100.has(c.id)) return;
    const size = domain.measure(na, tickFont);
    requests.push({
      id: `na:${c.id}`, kind: 'segment', role: 'value',
      owner: { categoryId: c.id },
      text: na, lines: [na], typeRole: 'label', font: tickFont,
      priority: PRIORITY.endpoint,
      candidates: [{ slot: 'aboveBaseline', rect: { x: band.center(ci) - size.width / 2, y: area.y0 - size.height - 6, w: size.width, h: size.height }, penalty: 0 }],
    });
  });
}

/** The slivers' digit seats, filled by planColumnValueLabels and seated by the layout after every other label. */
export interface DigitSeats {
  requests: LabelRequest[];
  /** Every sliver of the chart in its warning order: label id and the name the warning prints. */
  slivers: (readonly [string, string])[];
  /** Where the sliver warning stands among the warnings. */
  warningAt: number;
  /** Values too thin for any layout at this size: their digits do not fit even where the plot takes the whole canvas. */
  tooThin: Set<string>;
}

/**
 * A suppressed value with no seat inside its segment keeps its box there: the
 * solver never places it, and the box tells the grid's growth search how
 * much segment the value needs.
 */
function seatsOrBox(seats: SlotCandidate[], rect: Rect, tsize: { width: number; height: number }, suppressed: boolean): SlotCandidate[] {
  if (seats.length > 0 || !suppressed) return seats;
  return [{ slot: 'insideCenter', rect: { x: rect.x + rect.w / 2 - tsize.width / 2, y: rect.y + rect.h / 2 - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 0 }];
}

/** The composed label lines with the cell's `${value}` override applied, and the values they print; null when there is none to show. */
function valueLines(domain: ColumnDomain, place: BarPlace, content: LabelContent, pct: number | null): { text: string; lines: string[]; shows?: ShownTexts } | null {
  const { s, c, ci } = place;
  const val = s.vals[ci]!;
  // An authored percent cell keeps its '%' on the value.
  const valueFmt = cellValueFmt(domain, s, ci);
  const parts = composeParts(domain, content, domain.absOf(s, ci), pct, c.label ?? c.id, s.label, pct !== null && val.isPct, valueFmt, { categoryId: c.id, seriesId: s.id });
  let lines = valueShareLines(parts);
  let text = lines.join(' ');
  if (typeof val.labelOverride === 'string') {
    text = val.labelOverride.replace(/\$\{value\}/g, text);
    lines = [text];
  }
  const shows = shownParts(parts, val.labelOverride);
  return !text && val.labelOverride !== false ? null : { text, lines, ...(shows ? { shows } : {}) };
}

/** A single ordinary segment can prove the entire value row too wide before the marks draw. */
export function firstSegmentHidesRow(domain: ColumnDomain, area: ColumnArea, place: BarPlace): boolean {
  const { options, measure } = domain;
  const content = contentOf(options, 'segment', ['absolute']);
  if (!content || content.join() !== 'absolute' || options.shareLabels || domain.density !== 'smart' || domain.highlights.size
    || place.c.role === 'total' || restValuesHidden(options, place.s.colorRole)) return false;
  // The row can still fit at a smaller font. Leave that trial to the ordinary planner.
  if (stepDownFont(domain.theme, area.labelFont, 'label', options.target, textScaleOf(options))) return false;
  const label = valueLines(domain, place, content, null);
  if (!label) return false;
  const ink = linesSize(label.lines, area.labelFont, measure);
  return !segmentTooShort(domain.density, place.rect.h, ink.height, undefined, STACK_ROOM)
    && !fitsInside({ ...place.rect, h: Infinity }, ink, 0);
}

/** A cell's value as its label prints it: the cell or series format, an authored percent cell's '%' and the `${value}` override. */
export function cellValueText(domain: ColumnDomain, s: ColumnDomain['dataSeries'][number], ci: number): string | null {
  const val = s.vals[ci]!;
  const abs = domain.absOf(s, ci);
  if (abs === null) return null;
  const text = cellValueFmt(domain, s, ci)(abs);
  return typeof val.labelOverride === 'string' ? val.labelOverride.replace(/\$\{value\}/g, text) : text;
}

/** Grouped value labels: one font for all, stepped down when any label is wider than its column. */
function pointRequests(
  domain: ColumnDomain,
  paints: ColumnPaints,
  area: ColumnArea,
  scene: ColumnMarkGeometry,
  requests: LabelRequest[],
  warnings: LintWarning[],
): FontSpec {
  const { options, measure, highlights, cats, dataSeries, anomaly, rangeOf } = domain;
  const { labelFont, band, y } = area;
  const content = contentOf(options, 'point', ['absolute']);
  if (content?.includes('percent')) warnGroupedShare(warnings, 'column');
  const pendingPoints: { place: BarPlace; text: string; shows?: ShownTexts; priority: number; protect: boolean; hl: boolean }[] = [];
  // valueLabels picks each series' values (band/valueSelection.ts). A value it
  // does not pick gets no request, so the note does not name it. An authored cell label and a
  // flagged period print in every mode, as on line.
  const mode = options.valueLabels;
  const chosen = mode === undefined ? undefined
    : new Map(dataSeries.map((s) => [s.id, chosenValueIndices(mode, cats.map((_, ci) => s.vals[ci]?.v ?? null))]));
  for (const place of content ? scene.bars : []) {
    const { s, c, ci, v } = place;
    if (chosen && !chosen.get(s.id)?.has(ci) && typeof s.vals[ci]?.labelOverride !== 'string' && anomaly?.flagByCategory.has(c.id) !== true) continue;
    const composed = valueLines(domain, place, content!, null);
    const text = composed?.text ?? null;
    if (text === null) continue;
    const endpoint = ci === 0 || ci === cats.length - 1;
    const hl = highlights.has(c.id) || highlights.has(s.id);
    // A flagged period is the one label the exhibit cannot afford to drop:
    // the marker above it is meaningless without the number it flags.
    const flagged = anomaly?.flagByCategory.has(c.id) === true;
    const priority =
      s.vals[ci]!.priority ??
      (flagged
        ? PRIORITY.extreme + PRIORITY.highlightBonus
        : (endpoint ? PRIORITY.endpoint : PRIORITY.interior + Math.min(99, Math.abs(v))) +
          (hl ? PRIORITY.highlightBonus : 0));
    pendingPoints.push({ place, text, ...(composed?.shows ? { shows: composed.shows } : {}), priority, protect: hl || flagged, hl });
  }
  // One font for every value label of a grouped chart; it steps
  // down one role when any label is wider than its sub-column.
  const compactLabelFont = compactValueLabelFont(labelFont, domain.theme.type.footnote, domain.options.target, textScaleOf(domain.options));
  const groupSlots = groupedOffsets(band.bandwidth, dataSeries.length);
  const normalSizes = pendingPoints.map((point) => measure(point.text || '0', labelFont));
  const groupedPolicy = groupedValueLabelPolicy(
    'vertical',
    groupSlots[0]?.size ?? band.bandwidth,
    dataSeries.length,
    normalSizes,
    labelFont.size,
    compactLabelFont.size,
  );
  // Neighbours closer than the gap at their natural seats step the row down too.
  const crowded = valueRowCrowded(pendingPoints.map(({ place }, i) => {
    const size = normalSizes[i]!;
    const above = place.v >= 0;
    return { x: place.rect.x + place.rect.w / 2 - size.width / 2, y: above ? place.rect.y - size.height - 4 : place.rect.y + place.rect.h + 4, w: size.width, h: size.height };
  }), domain.size.width, labelFont.size);
  const steppedForGap = !groupedPolicy.compact && crowded && compactLabelFont.size < labelFont.size;
  const pointFont = groupedPolicy.compact || steppedForGap ? compactLabelFont : labelFont;
  if (groupedPolicy.compact || steppedForGap) {
    warnings.push({
      code: 'value-labels-font-stepped',
      severity: 'info',
      message: steppedForGap
        ? `value labels use the ${pointFont.size}px step: at ${labelFont.size}px neighbouring values stand closer than 6px`
        : `value labels use the ${pointFont.size}px step: at ${labelFont.size}px some are wider than their ${Math.round(pendingPoints[0]?.place.rect.w ?? 0)}px columns`,
    });
  }
  if (groupedPolicy.firstSeriesOnly && content) {
    warnings.push({
      code: 'value-labels-first-series-only',
      severity: 'info',
      message: `columns are ${(groupSlots[0]?.size ?? 0).toFixed(1)}px thick, thinner than a value label; only '${dataSeries[0]!.label ?? dataSeries[0]!.id}' carries value labels${highlights.size > 0 ? ', plus the highlighted values where they fit' : ''}`,
      suggest: 'give the chart more width, or fewer categories, to label every series',
    });
  }
  // The last interval prints its bounds beside its upper cap, once.
  const lastRanged = [...pendingPoints].reverse().find(({ place }) => rangeOf(place.s, place.ci) !== undefined);
  if (lastRanged) {
    const { s, c, ci, rect } = lastRanged.place;
    const range = rangeOf(s, ci)!;
    const fmt = domain.valueSpec.forSeries(s);
    const [lowText, highText] = [fmt(range.low), fmt(range.high)];
    const text = numberRange(range.low <= range.high ? lowText : highText, range.low <= range.high ? highText : lowText);
    const size = measure(text, labelFont);
    const cx = rect.x + rect.w / 2;
    const capY = y(Math.max(range.low, range.high));
    requests.push({
      id: `range:${s.id}:${c.id}`,
      kind: 'annotation', role: 'value',
      owner: { seriesId: s.id, categoryId: c.id },
      text, lines: [text], typeRole: 'label', font: labelFont,
      shows: { 'field:low': lowText, 'field:high': highText },
      priority: PRIORITY.valueLine,
      candidates: [
        { slot: 'rightOfCap', rect: { x: cx + 8, y: capY - size.height / 2, w: size.width, h: size.height }, penalty: 0 },
        { slot: 'leftOfCap', rect: { x: cx - 8 - size.width, y: capY - size.height / 2, w: size.width, h: size.height }, penalty: 1 },
        { slot: 'aboveCap', rect: { x: cx - size.width / 2, y: capY - size.height - 3, w: size.width, h: size.height }, penalty: 2 },
      ],
    });
  }
  // A running category's value says so under it, in the secondary step and the muted ink.
  const toDateIds = toDateOnValues(domain);
  const toDate = options.strings?.toDate ?? chartString(options, 'toDate');
  const edgeSeat = (options as { [EDGE_IN_MARGIN]?: 'after' | 'first' })[EDGE_IN_MARGIN];
  const clampX = (r: Rect, own: Rect): Rect => {
    const held = { ...r, x: Math.max(area.plot.x, Math.min(r.x, area.plot.x + area.plot.w - r.w)) };
    if (!edgeSeat || !coversTaller(held, own, scene.bars)) return held;
    const margin = { ...r, x: Math.min(r.x, domain.size.width - 4 - r.w) };
    // A value too wide for the margin stays where it was: a seat halfway names no column.
    return own.x <= margin.x + margin.w / 2 ? margin : held;
  };
  // A highlighted value draws in the emphasis weight (label emit), so its seat is measured at it.
  const boldFont = { ...pointFont, weight: emphasisWeight(domain.theme) };
  const seated = pendingPoints.map((point) => {
    const { s, c, ci, v, rect } = point.place;
    const words = toDateIds.has(c.id) ? toDateLabel(point.text, point.hl ? boldFont : pointFont, toDate, domain.theme, measure) : undefined;
    const tsize = words?.size ?? measure(point.text || '0', point.hl ? boldFont : pointFont);
    const flag = scene.flagMarkers.get(c.id);
    const outset = flag && flag.outside ? ANOMALY_FLAG_GAP + ANOMALY_FLAG_H : 0;
    const natural = rangeOf(s, ci) ? undefined : pointCandidates(rect, tsize, v < 0, '', y, undefined, outset)[0]!.rect;
    return { ...point, words, tsize, outset, natural: natural && clampX(natural, rect) };
  });
  const rows = valueSeatRows(seated.map(({ natural, place }) => natural && { rect: natural, negative: place.v < 0 }), scene.bars.map(({ rect }) => rect));
  for (const [index, { place, text, shows, priority, protect, hl, words, tsize, outset, natural }] of seated.entries()) {
    const { s, si, c, ci, v, rect } = place;
    // Too thin for every series: the first carries the values. A highlighted
    // value is still offered, and the solver drops it last.
    if (groupedPolicy.firstSeriesOnly && si !== 0 && !protect) continue;
    const val = s.vals[ci]!;
    const insidePaint = paints.cell(s, val, c, si);
    const insidePattern = paints.pattern(s, val, c);
    const after = edgeSeat === 'after' && !protect && ci === cats.length - 1 && natural !== undefined
      && scene.bars.some((bar) => bar.rect.h > rect.h && overlapsAcross(bar.rect, natural));
    requests.push({
      id: `point:${s.id}:${c.id}`,
      kind: 'point',
      owner: { seriesId: s.id, categoryId: c.id },
      text,
      ...(shows ? { shows } : {}),
      lines: words?.lines ?? [text],
      ...words?.request,
      typeRole: 'label', font: pointFont,
      priority: after ? PRIORITY.interior : priority,
      // Equal priorities seat left to right, not in id order ('s10' before 's9'), so a stagger alternates rows.
      order: TALLER_FIRST in options ? ci + dataSeries.filter((x) => Math.abs(x.vals[ci]?.v ?? 0) > Math.abs(v)).length / dataSeries.length : ci,
      ...(protect ? { protect } : {}),
      ...(hl ? { emphasis: true } : {}),
      // Columns that touch (a histogram's bins) leave no air between them: a
      // count as wide as its column sits edge to edge over it.
      ...((options.bandFraction ?? 0) >= 1 ? { pad: 0 } : {}),
      redundant: val.labelOverride === false,
      ...(typeof val.labelOverride === 'string' ? { keepWhenDense: true as const } : {}),
      // A point label prints no percent part (label-part-unavailable).
      ...namesOnly(content!.filter((part) => part !== 'percent'), val.labelOverride),
      candidates: pointCandidates(rect, tsize, v < 0, paints.inside(s, val, c, si), y, rangeOf(s, ci), outset, rows[index], scene.refTickYs.get(c.id), scene.behindTickYs.get(c.id), options, hl)
        .map(candidate => ({ ...candidate, rect: clampX(candidate.rect, rect), insidePaint, insidePattern }))
        // A raised value that the plot edge moves off its own column would read as the neighbour's, one below the plot as a category name.
        .filter(candidate => !candidate.leaderFrom || (Math.abs(candidate.rect.x + candidate.rect.w / 2 - candidate.leaderFrom.x) <= rect.w
          && candidate.rect.y + candidate.rect.h <= area.plot.y + area.plot.h)),
    });
  }
  return pointFont;
}

/** Phase 3, first half: the value labels, appended to the ratio tier's requests; returns their font. */
export function planColumnValueLabels(
  domain: ColumnDomain,
  paints: ColumnPaints,
  area: ColumnArea,
  scene: ColumnMarkGeometry,
  requests: LabelRequest[],
  warnings: LintWarning[],
  /** Filled with the digit seats of slivers (digitSeat), when the caller seats them after every other label. */
  digits?: DigitSeats,
  onHiddenRow?: () => void,
): FontSpec {
  if (domain.variant === 'grouped') return pointRequests(domain, paints, area, scene, requests, warnings);
  // Stacked segment labels, with the sliver gate: a segment shorter
  // than its label hides the value; totals always render.
  const { options, measure, highlights } = domain;
  const { labelFont } = area;
  const stacked100 = domain.variant === 'stacked100';
  const segment = contentOf(options, 'segment', stacked100 ? ['percent'] : ['absolute']);
  // shareLabels prints the value everywhere, adds the share in the columns it
  // names and takes it out of the others. A 100% chart's default content is
  // the share alone, so the value comes first.
  const shares = options.shareLabels;
  const only = shares?.only === undefined ? undefined : new Set(shares.only);
  const base = segment && shares && !segment.includes('absolute') ? ['absolute' as const, ...segment] : segment;
  const contentAt = (categoryId: string): LabelContent | null =>
    !base || !shares ? base
      : !only || only.has(categoryId) ? (base.includes('percent') ? base : [...base, 'percent'])
        : base.filter((part) => part !== 'percent');
  const tallest = domain.size.height / Math.abs(area.y(domain.dLo) - area.y(domain.dHi));
  let least: number | undefined;
  const leastHeight = () => {
    if (least !== undefined) return least;
    let font = labelFont;
    for (let next: FontSpec | undefined = font; next; next = stepDownFont(domain.theme, font, 'label', options.target, textScaleOf(options))) font = next;
    return least = measure.capHeight?.(font) ?? 0;
  };
  // One pass over the segments at one font. Where a value is wider than its
  // column, the whole row steps down a size and tries again, to the floor.
  const pass = (stepped?: FontSpec) => {
    const slivers: string[] = [];
    const tooWide: string[] = [];
    const pending: { id: string; owed: boolean; authored: boolean }[] = [];
    const sliverOrder: string[] = [];
    const seats: LabelRequest[] = [];
    const noShare = new Set<string>();
    const out: LabelRequest[] = [];
    let anyShare = false;
    const canStep = hasCompleteTextWidths(measure) && segment
      && stepDownFont(domain.theme, stepped ?? labelFont, 'label', options.target, textScaleOf(options)) !== undefined;
    for (const place of segment ? scene.bars : []) {

      const { s, si, c, ci, v, rect } = place;
      const val = s.vals[ci]!;
      const content = contentAt(c.id)!;
      const shareAsked = content.includes('percent');
      anyShare ||= shareAsked;
      // A share of a stack with a missing part is a share of the known parts
      // only; it is not printed. An authored total100 is a known whole.
      // Nor has a stack with a negative part a share.
      const share = shareAsked ? domain.shareOf(s, ci) : null;
      if (shareAsked && share === null && !stacked100 && !domain.mixedSignCats.has(c.id) && val.v !== null) noShare.add(c.label ?? c.id);
      const composed = valueLines(domain, place, content, share);
      if (composed === null) continue;
      const { text, lines, shows } = composed;
      // A total column prints its values bold (categories[].role 'total').
      const font = c.role === 'total' ? { ...labelFont, weight: emphasisWeight(domain.theme) } : (stepped ?? labelFont);
      const tsize = linesSize(lines, font, measure);
      // An authored label on a zero cell has no segment to fit; it prints outside on a leader.
      const sliver = !(v === 0 && typeof val.labelOverride === 'string')
        && segmentTooShort(domain.density, rect.h, tsize.height, options.labelPlacements?.[`segment:${s.id}:${c.id}`], STACK_ROOM);
      const hl = highlights.has(c.id) || highlights.has(s.id);
      if (sliver && !hl && !domain.activeBreak && rect.h * tallest + 1 < leastHeight()) digits?.tooThin.add(`segment:${s.id}:${c.id}`);
      // A Rest series prints no value by default on the dashboard target (labels.restSeries); the note line owes it.
      const restHidden = val.labelOverride === undefined && !hl && restValuesHidden(options, s.colorRole);
      const owedHere = val.labelOverride !== false && !restHidden;
      // A withheld share does not print: only what prints counts.
      const printed = share === null ? content.filter((part) => part !== 'percent') : content;
      // A stack of one drawn part prints its number once, as the total, where the total prints.
      // A label that prints more than the value (a name, a share) keeps its seat.
      // An authored text with the value prints once too, where the total prints the value alone: the total carries that text.
      // A zero cell beside the part is not it.
      const onePart = !stacked100 && (printsValue(val.labelOverride) ? domain.gtContent?.join() === 'absolute'
        : typeof val.labelOverride !== 'string' && printed.length === 1 && printed[0] === 'absolute')
        && v !== 0 && onePartDrawn(domain.dataSeries.map((x) => x.vals[ci]!.v));
      // Its value prints in the total, so the warnings below do not name it as lost or too wide.
      const inTotal = onePart && domain.gtContent != null;
      if (sliver && !hl && owedHere && !inTotal) { slivers.push(`${s.label} in ${c.label ?? c.id}`); sliverOrder.push(`segment:${s.id}:${c.id}`); }
      const note = `${s.label} ${text} (${noteName(c)})`;
      const priority =
        val.priority ??
        PRIORITY.interior + Math.min(99, Math.abs(v)) + (hl ? PRIORITY.highlightBonus : 0);
      // A value prints inside its segment or not at all: beside the column it
      // stands over the neighbour and reads as its value. 'full' and an
      // authored label on a zero cell keep the seat outside on a leader.
      const leader = domain.density === 'full' || (v === 0 && typeof val.labelOverride === 'string');
      // A column whose content the author set alone (shareLabels.only) is not held to the others' fit.
      if (!leader && !inTotal && !only?.has(c.id) && typeof val.labelOverride !== 'string' && val.labelOverride !== false && !restHidden && !(sliver && !hl)
        && !fitsInside({ ...rect, h: Infinity }, tsize, 0)) {
        tooWide.push(c.label ?? c.id);
        // A wider value makes the whole row try the next font. Only the last font supplies labels or warnings.
        if (canStep) break;
        if (tooWide.length === 1) onHiddenRow?.();
      }
      pending.push({ id: `segment:${s.id}:${c.id}`, owed: owedHere && domain.density !== 'minimal', authored: typeof val.labelOverride === 'string' });
      const request: LabelRequest = {
        id: `segment:${s.id}:${c.id}`,
        kind: 'segment',
        owner: { seriesId: s.id, categoryId: c.id },
        ...(onePart ? { printedIn: `grandTotal:${c.id}` } : {}),
        ...namesOnly(printed, val.labelOverride),
        text,
        ...(shows ? { shows } : {}),
        lines,
        ...(lines.length > 1 ? { align: 'middle' as const } : {}),
        typeRole: 'label', font,
        ...(stepped && c.role !== 'total' ? { fontStep: stepped } : {}),
        priority,
        ...(hl ? { protect: hl } : {}),
        // The sliver gate passes the highlighted value, which the solver drops last.
        redundant: val.labelOverride === false || (sliver && !hl),
        ...(sliver && !hl && owedHere && domain.density !== 'minimal' ? { owed: true } : {}),
        ...(restHidden ? restValueHiding(note) : {}),
        candidates: seatsOrBox(acrossValueLines(segmentLabelCandidates(
          'vertical',
          rect,
          tsize,
          paints.inside(s, val, c, si),
          { baseline: area.y0, leaderObstacles: scene.refTickYs.get(c.id), insidePaint: paints.cell(s, val, c, si), insidePattern: paints.pattern(s, val, c), insideOnly: !leader,
            parts: breakParts('vertical', rect, tsize, area.y.break?.position, () => scene.bars.filter((bar) => bar.s === s && bar.v !== 0 && bar.v < 0 === v < 0).map((bar) => bar.rect), v < 0) },
        )), rect, tsize, val.labelOverride === false || (sliver && !hl)),
      };
      // A sliver the note would name keeps its value when the digits fit the segment.
      // 'minimal' drops it by the author's choice. A pin to the seat asks for it directly.
      const pinnedDigits = options.labelPlacements?.[request.id] === 'insideDigits';
      const seat = (pinnedDigits || (digits && sliver && !hl && owedHere && !inTotal && domain.density !== 'minimal')) && lines.length === 1
        ? digitSeat(rect, text, tsize, measure.capHeight?.(font), font.size, digitSeatEdge(domain.theme, paints.pattern(s, val, c))) : undefined;
      const seatCandidate: SlotCandidate | undefined = seat && {
        slot: 'insideDigits', rect: seat, penalty: 0, pad: 0,
        insideFill: paints.inside(s, val, c, si), insidePaint: paints.cell(s, val, c, si), insidePattern: paints.pattern(s, val, c),
      };
      if (pinnedDigits) out.push(seatCandidate ? { ...request, candidates: [...request.candidates, seatCandidate] } : request);
      else {
        out.push(request);
        if (seatCandidate) seats.push({ ...request, redundant: false, candidates: [seatCandidate] });
      }

    }
    return { slivers, sliverOrder, seats, tooWide, pending, noShare, out, anyShare };
  };
  let stepped: FontSpec | undefined;
  let done = pass();
  while (done.tooWide.length > 0) {
    const next = stepDownFont(domain.theme, stepped ?? labelFont, 'label', options.target, textScaleOf(options));
    if (!next) break;
    stepped = next;
    done = pass(stepped);
  }
  const { slivers, tooWide, pending, noShare, anyShare } = done;
  pushAll(requests, done.out);
  // Keep the segment label row consistent when a value is wider than its column.
  if (tooWide.length > 0) {
    const hidden = new Map(pending.filter(entry => !entry.authored).map(entry => [entry.id, entry.owed]));
    for (const request of requests) {
      const owed = hidden.get(request.id);
      if (owed === undefined) continue;
      request.redundant = true;
      if (owed) request.owed = true;
    }
    warnings.push({
      code: 'segment-labels-hidden',
      severity: 'info',
      message: `segment values are not printed: some are wider than their column (${[...new Set(tooWide)].slice(0, 5).join(', ')})`,
      suggest: 'widen the chart, use a shorter number format, or set labelDensity \'full\' to print them outside on leaders',
    });
  }
  // A sliver whose digit seat holds its value is not lost: the caller warns once those seats are known.
  if (digits && tooWide.length === 0 && done.seats.length > 0) {
    digits.requests.push(...done.seats);
    digits.slivers = done.sliverOrder.map((id, i) => [id, slivers[i]!] as const);
    digits.warningAt = warnings.length;
  } else warnSliverLabels(warnings, slivers);
  warnShareParts(warnings, anyShare && !stacked100 ? domain.cats.filter((c) => domain.mixedSignCats.has(c.id) && contentAt(c.id)?.includes('percent')).map((c) => c.label ?? c.id) : [], [...noShare]);
  return labelFont;
}

/** The rule sentence: it tells the reader why a column is flagged. */
function anomalyRuleRequest(domain: ColumnDomain, area: ColumnArea, requests: LabelRequest[], warnings: LintWarning[]): void {
  const { anomaly } = domain;
  const { tickFont, frame, plot } = area;
  if (!anomaly || !area.ruleText) return;
  if (!area.ruleOn) {
    warnings.push({
      code: 'label-hidden',
      severity: 'warn',
      message:
        "label 'anomaly:rule' was suppressed by labels.valueLine while its corridor and flag markers still render — the reader is shown a threshold with no stated rule",
      owner: { annotationId: 'anomaly:rule' },
      detail: { labelId: 'anomaly:rule' },
      suggest: 'enable labels.valueLine so the corridor explains itself, or drop options.anomaly',
    });
    return;
  }
  const wrapped = area.ruleWrap!;
  const ruleLines = wrapped.lines;
  if (wrapped.title !== undefined) {
    // A half-printed rule is worse than none: the reader would take the
    // visible fragment for the whole test.
    warnings.push({
      code: 'anomaly-rule-truncated',
      severity: 'warn',
      message: `the anomaly rule sentence does not fit the plot width and was cut: "${area.ruleText}"`,
      owner: { annotationId: 'anomaly:rule' },
      suggest: "use a wider size, or shorten it with anomaly.label",
    });
  }
  const width = Math.max(...ruleLines.map((line) => domain.measure(line, tickFont).width));
  const height = ruleLines.length * tickFont.size * 1.2;
  // Anchored on the FRAME's left edge, not the plot's: the value axis eats
  // into plot.x, and a sentence wrapped to the frame width but placed at
  // plot.x runs off the canvas and every candidate is rejected — which would
  // make the rule go missing.
  const at = (yy: number): Rect => ({ x: frame.plot.x + 2, y: yy, w: width, h: height });
  requests.push({
    id: 'anomaly:rule',
    kind: 'tick',
    // Same annotation id as the reserve claim, so the solver treats that
    // claim as this label's own instead of as a collision.
    owner: { annotationId: 'anomaly:rule' },
    text: area.ruleText,
    lines: ruleLines,
    ...(wrapped.title !== undefined ? { title: wrapped.title } : {}),
    typeRole: 'footnote', font: tickFont,
    priority: PRIORITY.valueLine,
    candidates: [
      // The band reserved for it above the plot. Everything after this is a
      // fallback for the case where authored furniture took the band.
      { slot: 'ruleBand', rect: at(frame.plot.y + 2), penalty: 0 },
      { slot: 'plotTop', rect: at(plot.y + 2), penalty: 1 },
      { slot: 'plotBottom', rect: at(plot.y + plot.h - height - 2), penalty: 2 },
    ],
  });
}

/** Category labels: words wrap to two lines, dates and numbers keep one row. */
function categoryRequests(domain: ColumnDomain, area: ColumnArea, requests: LabelRequest[]): void {
  const { cats, anomaly } = domain;
  const { band } = area;
  const catPlan = area.catPlan();
  // Date/numeric ticks are one line on one row; prose wraps to two.
  const dateTicks = catPlan.dateNumeric;
  // Anomaly corridor rules share the lane under the plot with shallow
  // category labels. Keep the solver's 2px clearance from the bar while
  // using the otherwise spare 2px to keep the category in that lane.
  const categoryLabelGap = anomaly ? 4 : 6;
  const catX = catPlan.x;
  const keep = catPlan.keep;
  const namesLost = !dateTicks && catPlan.warnings.some((w) => w.code === 'category-stride' && w.severity === 'warn');
  const rotated = catPlan.rotation !== 0;
  // One row under the lowest column and the value hanging under it.
  // A negative column's name stays in that row, as every other name does,
  // and never hops above the baseline beside a positive column's value.
  const rowY = area.catRowY + categoryLabelGap;
  cats.forEach((c, ci) => {
    const info = catPlan.infos[ci]!;
    // A total head and a highlighted name print bold (layout.ts): the seat takes the bold width, still centred on its column.
    const bold = !rotated && (c.role === 'total' || domain.highlights.has(c.id));
    const boldFont = { ...catPlan.font, weight: emphasisWeight(domain.theme) };
    const w = bold ? Math.max(info.w, ...info.lines.map((line) => domain.measure(line, boldFont).width)) : info.w;
    const at = (yy: number): Rect => ({ x: catX(ci) - (w - info.w) / 2, y: yy, w, h: info.h });
    const below = { slot: 'below', rect: at(rowY), penalty: 0 };
    const belowShifted = { slot: 'belowShifted', rect: at(rowY + area.gtH + 4), penalty: 1 };
    requests.push({
      id: `category:${c.id}`,
      kind: 'category',
      owner: { categoryId: c.id },
      text: c.label ?? c.id,
      lines: info.lines,
      ...categoryLineAlign(catPlan, ci),
      ...(info.title !== undefined ? { title: info.title } : {}),
      typeRole: catPlan.typeRole, font: c.role === 'total' ? boldFont : catPlan.font,
      priority: PRIORITY.endpoint,
      // A stride-hidden date label is the row's decision (one info lint), not a loss.
      // A name a nominal row leaves out did not fit: the reader lost it.
      ...(keep[ci] ? {} : namesLost && (c.label ?? c.id).trim() !== '' ? { redundant: true, suppressedAs: 'density' as const } : { redundant: true }),
      ...(rotated ? { rotate: catPlan.rotation === 90 ? -90 : -45 } : {}),
      candidates: catPlan.rotation === 90
        ? [{ slot: 'below', rect: verticalNameRect(band.center(ci), area.catRowY, info.w, catPlan.font), penalty: 0 }]
        : rotated
        ? [{ slot: 'below', rect: rotatedNameRect(band.center(ci), area.catRowY, info.h), penalty: 0 }]
        : dateTicks ? [below] : [below, belowShifted],
    });
  });
  pushAll(requests, yearRowRequests(catPlan, rowY));
}

/**
 * The total a stack prints: the sum of its drawn parts, which is what the
 * column shows. A missing part adds no marker; the notes list names it (plot.ts).
 * None for a suppressed 100% category or a 100% stack with a missing part.
 */
export function stackTotalText(domain: ColumnDomain, ci: number, format = domain.totalFmt): { text: string; net: boolean } | null {
  const c = domain.cats[ci]!;
  if (!domain.gtContent || !domain.stacks[ci]!.hasValue) return null;
  const stacked100 = domain.variant === 'stacked100';
  if (domain.nmCats100.has(c.id) || domain.naCats100.has(c.id) || (stacked100 && domain.incompleteCats.has(c.id))) return null;
  const text = composeText(domain, domain.gtContent, domain.stackTotals[c.id]!, stacked100 ? domain.posTopP[ci]! : null, c.label ?? c.id, '', false, format);
  if (!text) return null;
  // A net inside its stack is named, and stands by the tick that marks it.
  const net = !domain.netLineOn && netInsideStack(domain, ci);
  return { text: net ? `${domain.options.strings!.net} ${text}` : text, net };
}

const box = (x: number, yy: number, size: { width: number; height: number }): Rect => ({ x, y: yy, w: size.width, h: size.height });

/** Append the stack totals and their integrated growth values at the current scale. */
export function planColumnTotals(
  domain: ColumnDomain,
  area: ColumnArea,
  scene: Pick<ColumnMarkGeometry, 'bars'>,
  requests: LabelRequest[],
  onOmittedTotal?: () => void,
) {
  const { measure, highlights, cats, gtContent, stackTotals, variant, posTopP, negBotP, pyGrowth, totalFmt } = domain;
  const { strongFont, band, y } = area;
  const growthPoints: IntegratedVariancePoint[] = [];
  const growthOn = kindSetting(domain.options, 'growth') !== false;
  const totalAt = (ci: number) => stackTotalText(domain, ci, totalFmt);
  // Totals that would stand closer than the neighbour gap over their
  // stacks take one font step down, as a row.
  // A total prints its full text at every size. One with no room goes to the note with that text.
  const fullTotals = cats.map((_, ci) => totalAt(ci));
  // A one-part stack's segment names its total (printedIn). A total that prints the value alone
  // names the segment back, so a pinned segment placed first takes the value whatever its format.
  const linked = new Map(requests.flatMap((req) => req.printedIn ? [[req.printedIn, req.id] as const] : []));
  // A linked part with an authored text that prints the value: its total carries that text, so it prints once.
  const authoredPart = (ci: number) => {
    const id = linked.get(`grandTotal:${cats[ci]!.id}`);
    const series = id && domain.dataSeries.find((s) => id === `segment:${s.id}:${cats[ci]!.id}`);
    return series && printsValue(series.vals[ci]!.labelOverride) ? requests.find((req) => req.id === id)?.text : undefined;
  };
  const totals = fullTotals
    .map((total, ci) => { const text = total && !total.net ? authoredPart(ci) : undefined; return text ? { ...total!, text } : total; });
  // A running category's total says "to date" under the value.
  const toDateIds = toDateOnValues(domain);
  const toDate = domain.options.strings?.toDate ?? chartString(domain.options, 'toDate');
  const wordsAt = (ci: number, text: string, font: FontSpec) => toDate && toDateIds.has(cats[ci]!.id)
    ? toDateLabel(text, font, toDate, domain.theme, measure) : undefined;
  const seats = (font: FontSpec) => totals.map((total, ci) => {
    if (!total || total.net) return null;
    const size = wordsAt(ci, total.text, font)?.size ?? measure(total.text, font);
    const above = posTopP[ci]! > 0 || negBotP[ci]! === 0;
    const edgeY = above ? y(posTopP[ci]!) : y(negBotP[ci]!);
    return { x: band.center(ci) - size.width / 2, y: above ? edgeY - size.height - 4 : edgeY + 4, w: size.width, h: size.height };
  });
  const rowFont = valueRowCrowded(seats(strongFont), domain.size.width, strongFont.size) ? stepDownFont(domain.theme, strongFont, 'label', domain.options.target, textScaleOf(domain.options)) : undefined;
  const totalFont = rowFont ?? strongFont;
  // A stack still crowded at the step: every second total prints, counted back from
  // the latest column; the notes list names the others.
  const thinned = domain.dataSeries.length > 1 && valueRowCrowded(seats(totalFont), domain.size.width, totalFont.size);
  const skips = (ci: number) => thinned && !totals[ci]?.net && ci % 2 !== (cats.length - 1) % 2 && !highlights.has(cats[ci]!.id);
  const idAt = (ci: number) => `grandTotal:${cats[ci]!.id}`;
  const latest = thinned ? totals.reduce((last, total, ci) => total === null ? last : ci, -1) : -1;
  const protectedAt = (ci: number) => {
    const c = cats[ci]!;
    return ci === latest || highlights.has(c.id) || domain.options.focus?.owner.categoryId === c.id
      || c.partial === true || toDateIds.has(c.id) || !totals[ci] || totals[ci]!.net || negBotP[ci]! < 0
      || domain.options.labelPlacements?.[idAt(ci)] !== undefined
      || onePartDrawn(domain.dataSeries.map(series => series.vals[ci]!.v))
      || domain.dataSeries.some(series => typeof series.vals[ci]!.labelOverride === 'string');
  };
  // A row that omits only one total can use that omission to choose its automatic axis.
  const peak = thinned && variant !== 'stacked100' && canTryRowPeak(domain.options)
    // Column value-line captions are seated after the value labels.
    && !domain.annList.some(annotation => annotation.kind === 'valueLine')
    && totals.filter((total, ci) => total && skips(ci)).length > 1
    ? planCrowdedRow(totals.map((total, ci) => total ? posTopP[ci] : null), area.plot,
      ci => !skips(ci), protectedAt, idAt, domain.options.labelDensity) : undefined;
  const late = thinned && variant !== 'stacked100' && triesLateTotals(domain.options, domain.annList.some(annotation => annotation.kind === 'valueLine'))
    ? lateTotals(totals.map((total, ci) => total && !total.net ? posTopP[ci] : null), posTopP, band, idAt) : undefined;
  const valueAlone = gtContent?.join() === 'absolute';
  const row = totals.some((total) => total?.net) ? seats(totalFont) : [];
  const besideNet = (ci: number): Rect[] => cats.flatMap((_, n) => n === ci ? [] : [
    { x: band.position(n), y: y(posTopP[n]!), w: band.bandwidth, h: y(negBotP[n]!) - y(posTopP[n]!) },
    ...(row[n] && !skips(n) ? [{ ...row[n]!, x: row[n]!.x - 4, w: row[n]!.w + 8 }] : []),
  ]);
  // Below this line a net beside its column would take the seats of the next names (6 px down, 2 px of air).
  const namesFrom = domain.connectorsOn && area.showCatRow ? area.catRowY + 4 : 0;
  cats.forEach((c, ci) => {
    const total = totals[ci];
    if (!total) return;
    const { text, net } = total;
    const words = net ? undefined : wordsAt(ci, text, totalFont);
    const tsize = words?.size ?? measure(text, net ? strongFont : totalFont);
    const above = posTopP[ci]! > 0 || negBotP[ci]! === 0;
    const cx = band.center(ci);
    // A total stands at its column's top, no higher and never inside the
    // column, where it would read as a part.
    const totalCandidates = net
      ? netTotalCandidates(domain.options, tsize, band.position(ci) + band.bandwidth + NET_TICK_REACH + 3, y(stackTotals[c.id]!), { center: cx, top: y(posTopP[ci]!) },
        ci + 1 < cats.length ? band.position(ci + 1) : undefined, besideNet(ci)).filter(({ rect }) => !namesFrom || rect.y + rect.h <= namesFrom)
      : totalLabelCandidates('vertical', { x: cx, y: above ? y(posTopP[ci]!) : y(negBotP[ci]!) }, tsize, above ? 'positive' : 'negative').slice(0, 1)
        // An edge column's total stays on the plot, as a grouped value does. A
        // reference line across the seat does not move it: it crosses the line on a halo.
        .map(candidate => ({ ...candidate, overRules: true, rect: { ...candidate.rect, x: Math.max(area.plot.x, Math.min(candidate.rect.x, area.plot.x + area.plot.w - candidate.rect.w)) } }))
        // In a thinned row the neighbours print no total: a total wider than its
        // column that would cut into a taller neighbour rises just clear of it,
        // still centred on its own column. On a leader it would read as the neighbour's total: only a
        // total that the plot edge moves beside its column takes one, up to four lines of its font and two seat gaps.
        .flatMap(candidate => {
          if (!thinned || !above) return [candidate];
          const { x, w } = candidate.rect;
          const clear = Math.min(...[ci - 1, ci + 1]
            .filter(n => n >= 0 && n < cats.length && band.position(n) < x + w + 2 && band.position(n) + band.bandwidth > x - 2)
            .map(n => y(posTopP[n]!) - tsize.height - 4));
          const lifted = { ...candidate, slot: 'aboveNeighbours', rect: { ...candidate.rect, y: clear }, penalty: candidate.penalty + 1, reach: 4 * lineBox(totalFont) + 2 * 4 };
          return clear < candidate.rect.y - 0.5 && (domain.options.labelPlacements?.[idAt(ci)] || Math.abs(x + w / 2 - cx) > band.bandwidth / 2
            || !leaderFor({ ...lifted, leaderFrom: { x: cx, y: candidate.rect.y + tsize.height + 4 }, leaderVertical: true })) ? [candidate, lifted] : [candidate];
        });
    const skipped = skips(ci);
    if (skipped && onOmittedTotal && !linked.has(`grandTotal:${c.id}`) && scene.bars.some(bar => bar.c.id === c.id)) onOmittedTotal();
    requests.push({
      id: `grandTotal:${c.id}`,
      kind: 'grandTotal',
      // The total prints the stack's sum, so its request names that claim (claims/browser.ts stackTotalClaims).
      claimIds: [`stack:total:${c.id}`],
      ...namesOnly(variant === 'stacked100' ? gtContent : gtContent?.filter((part) => part !== 'percent'), undefined),
      ...(net ? { role: 'category' as const } : {}),
      ...(skipped ? { redundant: true, suppressedAs: 'density' as const, owed: true as const } : {}),
      ...(peak?.index === ci ? { rowPeak: peak.seat } : {}),
      ...(!net && above && late?.(ci, totalCandidates[0]!, 4 * lineBox(totalFont) + 2 * 4)),
      ...(!net && !words && valueAlone && linked.has(`grandTotal:${c.id}`) ? { printedIn: linked.get(`grandTotal:${c.id}`) } : {}),
      owner: { categoryId: c.id },
      text,
      lines: words?.lines ?? [text],
      ...words?.request,
      // the note names a total by its one series, else as the stack's total ("Total 60 (Jan)"); a Net names itself.
      ...(net ? {} : { noteText: `${domain.dataSeries.length === 1 ? noteName(domain.dataSeries[0]!) : chartString(domain.options, 'total')} ${text}${words ? ` ${words.lines[1]}` : ''} (${noteName(c)})` }),
      typeRole: 'label', font: net ? strongFont : totalFont,
      ...(rowFont && !net ? { fontStep: rowFont } : {}),
      priority: PRIORITY.grandTotal + (highlights.has(c.id) ? PRIORITY.highlightBonus : 0),
      // A highlighted stack's total keeps the full ink under labels.ink 'muted'.
      ...(highlights.has(c.id) ? { emphasis: true } : {}),
      candidates: totalCandidates,
    });
    const integrated = growthOn ? pyGrowth.get(c.id) : undefined;
    if (!integrated) return;
    const annotationId = `integratedVariance:${integrated.referenceSeriesId}:${c.id}`;
    const growthLabelId = `annotation:${annotationId}`;
    const growthSize = measure(integrated.text, strongFont);
    const yy = totalCandidates[0]!.rect.y;
    const growthAt = box(cx - growthSize.width / 2, above ? yy - growthSize.height - 4 : yy + tsize.height + 4, growthSize);
    requests.push({
      id: growthLabelId,
      kind: 'annotation', role: composedTextRole(integrated.text, 'note'),
      owner: { annotationId, categoryId: c.id },
      text: integrated.text,
      lines: [integrated.text],
      typeRole: 'label', font: strongFont,
      priority: PRIORITY.total,
      candidates: [{ slot: above ? 'aboveTotal' : 'belowTotal', rect: growthAt, penalty: 0 }],
    });
    growthPoints.push({
      ...integrated,
      x: cx,
      tickY: y(integrated.reference),
      totalLabelId: `grandTotal:${c.id}`,
      growthLabelId,
      referenceLabelId: `tick:${integrated.referenceSeriesId}:${c.id}`,
      tickNodeId: `ref:${integrated.referenceSeriesId}:${c.id}`,
    });
  });
  return growthPoints;
}

/**
 * Phase 3, second half, appended to the value labels: the grand totals
 * (signed: above the positive top, below the negative bottom), each with its
 * PY growth when integrated; the anomaly rule; the integrated PY tick's own
 * label (right of the tick, with fallbacks above, below and left); the net
 * line's label; the category row.
 */
export function planColumnLabels(
  domain: ColumnDomain,
  area: ColumnArea,
  scene: Pick<ColumnMarkGeometry, 'bars' | 'planEnds' | 'netLineEnd'> & { marks?: Pick<ColumnMarkGeometry['marks'], 'referenceTicks'> },
  requests: LabelRequest[],
  warnings: LintWarning[],
  onOmittedTotal?: () => void,
) {
  const { measure, cats, stackTotals, variant } = domain;
  const { strongFont, tickFont, band, y } = area;
  emptyCategoryMarkers(domain, area, requests);
  const growthPoints = planColumnTotals(domain, area, scene, requests, onOmittedTotal);
  anomalyRuleRequest(domain, area, requests, warnings);
  const tickContent = contentOf(domain.options, 'tick', ['absolute', 'series']);
  const pyKeyed = pyTickKeyed(domain, area.frame.legend);
  // Every reference prints its value beside its mark; the
  // integrated PY tick, which reaches further out, leads its label out 12 px.
  // The label starts 3 px past a tick that reaches out beside the column.
  const leadOf = (ci: number, integrated: boolean) => {
    const reach = outsideTickReach(domain, band, ci);
    return integrated ? PY_TICK_LEAD : reach !== undefined && reach >= 4 ? reach + 3 : (scene.planEnds ?? 2) + 3;
  };
  for (const s of tickContent && domain.variant !== 'stacked100' ? domain.refSeries : []) {
    const partsOf = (ci: number, content: LabelContent) =>
      composeParts(domain, content, domain.plottedOf(s, ci)!, null, cats[ci]!.label ?? cats[ci]!.id, s.label, false, domain.valueSpec.forSeries(s));
    const textOf = (ci: number, content: LabelContent) => valueShareLines(partsOf(ci, content)).join(' ');
    // Where the key names the only reference series and a named value ("400 Plan") is too wide for the gap
    // beside its column, every value of the series drops the name ("400"). Authored tick content keeps it,
    // and so do two or more references, whose ticks look alike.
    const nameless = domain.refStyle !== 'marker' && domain.refSeries.length === 1 && tickContent!.includes('series') && tickKeyed(domain.options, area.frame.legend, s.id) &&
      cats.some((_, ci) => ci < cats.length - 1 && domain.plottedOf(s, ci) !== null && s.vals[ci]!.labelOverride === undefined &&
        leadOf(ci, integratedTick(domain, s, ci)) + measure(textOf(ci, tickContent!), tickFont).width > band.step - band.bandwidth);
    cats.forEach((c, ci) => {
      const v = domain.plottedOf(s, ci);
      if (v === null) return;
      const integrated = integratedTick(domain, s, ci);
      const ry = y(v);
      const bx = band.position(ci);
      // Where the key names the integrated PY tick, its label is the value alone ("82").
      const valueOnly = (integrated && pyKeyed) || nameless;
      // A cell's authored text prints as written, its `${value}` as the plain value; `label: false` prints none.
      const override = s.vals[ci]!.labelOverride;
      const parts = partsOf(ci, typeof override === 'string' ? ['absolute'] : valueOnly ? tickContent!.filter((part) => part !== 'series') : tickContent!);
      const composed = valueShareLines(parts).join(' ');
      const text = typeof override === 'string' ? override.replace(/\$\{value\}/g, composed) : composed;
      if (!text) return;
      const size = measure(text, tickFont);
      const primaryX = bx + band.bandwidth + leadOf(ci, integrated);
      requests.push({
        id: `tick:${s.id}:${c.id}`,
        kind: 'tick',
        owner: { seriesId: s.id, categoryId: c.id },
        text,
        // The value part's text is the shown text: one formatter call.
        ...(tickContent!.includes('absolute') && (override === undefined || printsValue(override)) ? { shows: { value: parts.find(([part]) => part === 'absolute')![1] } } : {}),
        redundant: override === false,
        lines: [text],
        typeRole: 'label', font: tickFont,
        // A plain reference value takes the seat the column values leave.
        priority: integrated ? PRIORITY.valueLine : PRIORITY.interior - 1,
        candidates: ownReferenceFirst([
          // A dot sits mid-column: its value goes beside the dot first, clear of its ring.
          ...(domain.refStyle === 'marker' ? [
            { slot: 'rightOfMarker', rect: box(band.center(ci) + REFERENCE_MARKER_R + 4, ry - size.height / 2, size), penalty: 0 },
            { slot: 'leftOfMarker', rect: box(band.center(ci) - REFERENCE_MARKER_R - 4 - size.width, ry - size.height / 2, size), penalty: 0.5 },
          ] : []),
          { slot: 'rightOfTick', rect: box(primaryX, ry - size.height / 2, size), penalty: 1 },
          { slot: 'rightOfTickAbove', rect: box(primaryX, ry - size.height - 4, size), penalty: 2 },
          { slot: 'rightOfTickBelow', rect: box(primaryX, ry + 4, size), penalty: 3 },
          // Left of its tick, between two ticks of its series, a value reads as the left neighbour's.
          // First just past the tick's end, if the page edge leaves it air, then further out, clear of the column's own value.
          ...(ci > 0 && domain.plottedOf(s, ci - 1) !== null ? [] : [bx - leadOf(ci, integrated) - size.width, bx - 12 - size.width]
            .flatMap((x, i) => (i === 0 && x < 4 ? [] : [{ slot: 'leftOfTick', rect: box(x, ry - size.height / 2, size), penalty: 4 + i }]))),
        // A side seat keeps its centre in the gaps beside its column: centred over a neighbour's column (above
        // its top, where the seat is free) the value reads as that column's plan.
        ].filter((candidate) => {
          const mid = candidate.rect.x + candidate.rect.w / 2;
          return (ci === 0 || mid >= bx - band.step + band.bandwidth) && (ci === cats.length - 1 || mid <= bx + band.step);
        }), { seriesId: s.id, categoryId: c.id }, scene.marks?.referenceTicks ?? []),
      });
    });
  }
  const end = scene.netLineEnd;
  if (end) {
    const text = netLineName(domain.dataSeries, domain.netLineSeries, domain.stacks, domain.options.strings);
    const size = measure(text, strongFont);
    requests.push({
      id: 'netLine',
      kind: 'valueLine', role: 'category',
      owner: { annotationId: 'netLine' },
      text,
      lines: [text],
      typeRole: 'label', font: strongFont,
      priority: PRIORITY.valueLine,
      candidates: [
        { slot: 'right', rect: box(end.x + 4, end.y - size.height / 2, size), penalty: 0 },
        { slot: 'above', rect: box(end.x - size.width, end.y - size.height - 4, size), penalty: 1 },
      ],
    });
  }
  rightEdgeSeriesRequests(domain, area, requests);
  const named = area.showCatRow ? namedColumns(domain, area, scene, requests) : [];
  if (area.showCatRow) categoryRequests(domain, area, requests);
  if (area.groupRow) {
    const names = area.catPlan();
    const bottom = area.catRowY + (domain.anomaly ? 4 : 6) + names.rowHeight - (names.title?.bandHeight ?? 0);
    pushAll(requests, area.groupRow.requests(bottom));
  }
  if (domain.options.categoryAxis?.title) {
    placeCategoryTitle(area.catPlan(), area.plot.x + area.plot.w, area.catRowY + (domain.anomaly ? 4 : 6) + (area.groupRow?.height ?? 0), requests);
  }
  rankValueLabels(requests, request => {
    const ci = cats.findIndex(c => c.id === request.owner.categoryId);
    if (ci < 0) return undefined;
    return request.kind === 'grandTotal' ? stackTotals[cats[ci]!.id]
      : domain.dataSeries.find(s => s.id === request.owner.seriesId)?.vals[ci]?.v;
  }, domain.density, domain.options.labelPlacements, {
    categories: cats.length, last: domain.options.mode === 'compact' ? cats.at(-1)?.id : undefined, pitch: band.step / (variant === 'grouped' ? domain.dataSeries.length : 1), orientation: 'vertical', measure,
  });
  return { growthPoints, named };
}

/**
 * The values of one reference series print as a set: one of twelve beside the first column reads as a number of
 * the axis. Where one finds no seat the others go too, except a value the author pins, moves or words.
 */
export function dropPartReferences(domain: ColumnDomain, placed: readonly PlacedLabel[], occupied: OccupiedIndex): Set<PlacedLabel> {
  const { labelPlacements, labelOffsets } = domain.options;
  return new Set(domain.refSeries.flatMap((s) => {
    const row = placed.filter((label) => label.kind === 'tick' && label.owner.seriesId === s.id);
    if (!row.some((label) => label.hidden !== undefined && label.hidden !== 'redundant')) return [];
    const dropped = row.filter((label) => label.hidden === undefined && !labelPlacements?.[label.id] && !labelOffsets?.[label.id]
      && typeof s.vals[domain.cats.findIndex((c) => c.id === label.owner.categoryId)]?.labelOverride !== 'string');
    for (const label of dropped) {
      label.hidden = 'collision';
      for (const claim of occupied.hitsWhich(label.rect, 0)) if (claim.kind === 'label' && sameOwner(claim.owner, label.owner)) occupied.release!(claim);
    }
    return dropped;
  }));
}

/** A column whose name the category row leaves out, with the labels that print its name and its value. */
interface NamedColumn { place: BarPlace; nameId: string; valueId: string }

/**
 * Where the category row thins its names, the most extreme column
 * still says which period it is and what it holds, beside its end ("P36
 * -241"), so the outlier the reader's eye goes to is named. On a stack that
 * column is the one with the largest total. A highlighted column says its name too.
 */
function namedColumns(domain: ColumnDomain, area: ColumnArea, scene: Pick<ColumnMarkGeometry, 'bars'>, requests: LabelRequest[]): NamedColumn[] {
  // A date row thins its ticks by rhythm, and the period reads off it. Every 100% stack is equally high.
  const { keep, dateNumeric } = area.catPlan();
  if (domain.options.labels === false || domain.variant === 'stacked100' || dateNumeric || keep.every(Boolean)) return [];
  const grouped = domain.variant === 'grouped';
  const places = grouped ? scene.bars : stackPlaces(domain, area, scene.bars);
  const extreme = places.reduce<BarPlace | undefined>((best, place) => (!best || Math.abs(place.v) > Math.abs(best.v) ? place : best), undefined);
  if (!extreme) return [];
  const named = grouped && domain.dataSeries.length === 1
    ? places.filter((place) => place !== extreme && !keep[place.ci] && domain.highlights.has(place.c.id))
      .map((place) => ({ place, nameId: `highlightName:${place.c.id}`, valueId: `point:${place.s.id}:${place.c.id}` })) : [];
  const { c, s, ci, v } = extreme;
  if (keep[ci]) return named;
  const name = c.label ?? c.id;
  const nameId = grouped ? `extreme:${s.id}:${c.id}` : `extreme:${c.id}`;
  const label = endLabel(domain, area, extreme, nameId, [!grouped || contentOf(domain.options, 'point', ['absolute']) ? name : `${name} ${domain.valueSpec.forSeries(s)(v)}`]);
  // The seat over a stack is its total's, and the room right of the last one belongs to its reference and part values.
  requests.push(grouped ? label : { ...label, owner: { categoryId: c.id }, candidates: label.candidates.filter(({ slot }) =>
    slot === 'atEnd' ? !domain.gtContent : slot === 'atEndLeft' || ci < domain.cats.length - 1) });
  return [{ place: extreme, nameId, valueId: grouped ? `point:${s.id}:${c.id}` : `grandTotal:${c.id}` }, ...named];
}

/** Each stack as one place: its total, and its box from the baseline to the end on the total's side. */
function stackPlaces(domain: ColumnDomain, area: ColumnArea, bars: readonly BarPlace[]): BarPlace[] {
  return domain.cats.flatMap((c, ci) => {
    const part = bars.find((bar) => bar.ci === ci);
    if (!part) return [];
    const v = domain.stackTotals[c.id]!;
    const end = area.y(v < 0 ? domain.negBotP[ci]! : domain.posTopP[ci]!);
    return [{ ...part, v, rect: { ...part.rect, y: Math.min(end, area.y0), h: Math.abs(area.y0 - end) } }];
  });
}

/** A bold label over a column's end, or beside it. */
function endLabel(domain: ColumnDomain, area: ColumnArea, { c, s, v, rect }: BarPlace, id: string, lines: string[]): LabelRequest {
  // Measured in the face it is drawn in: the layout draws an annotation in the emphasis weight.
  const font = { ...area.labelFont, weight: emphasisWeight(domain.theme) };
  const size = linesSize(lines, font, domain.measure);
  const cx = rect.x + rect.w / 2;
  const endY = v < 0 ? rect.y + rect.h + 4 : rect.y - size.height - 4;
  const box = (x: number, y: number): Rect => ({ x, y, w: size.width, h: size.height });
  const text = lines.join(' ');
  return {
    id,
    kind: 'annotation', role: composedTextRole(text, 'note'),
    owner: { seriesId: s.id, categoryId: c.id },
    text, lines, ...(lines.length > 1 ? { align: 'middle' as const } : {}), typeRole: 'label', font,
    priority: PRIORITY.valueLine,
    candidates: [
      { slot: 'atEnd', rect: box(cx - size.width / 2, endY), penalty: 0 },
      { slot: 'atEndRight', rect: box(rect.x + rect.w + 4, v < 0 ? rect.y + rect.h - size.height : rect.y), penalty: 1 },
      { slot: 'atEndLeft', rect: box(rect.x - 4 - size.width, v < 0 ? rect.y + rect.h - size.height : rect.y), penalty: 2 },
    ],
  };
}

/**
 * Where a named column prints its name or its value alone, print both on one label at its end: on
 * one line ("W22 125"), else on two. Where the pair has no seat,
 * the drawn label stays, but a value `valueLabels` asks for takes the seat of the name.
 */
export function seatNamedColumns(
  domain: ColumnDomain, area: ColumnArea, named: readonly NamedColumn[], requests: readonly LabelRequest[],
  solved: SolveResult, occupied: OccupiedIndex, ctx: SolveCtx,
): void {
  if (!occupied.release || (domain.density === 'minimal' && !domain.options.valueLabels)) return;
  for (const { place, nameId, valueId } of named) {
    const find = (id: string) => solved.placed.find((label) => label.id === id);
    const request = requests.find((entry) => entry.id === valueId);
    const [nameLabel, value] = [find(nameId), find(valueId)];
    const nameShown = nameLabel && !nameLabel.hidden;
    const shown = nameShown ? nameLabel : value;
    if (!request || !value || !shown || shown.hidden || (nameShown && !value.hidden) || value.hidden === 'redundant' || value.pinned || ctx.labelOffsets?.[valueId] || shown.leader) continue;
    const claim = occupied.hitsWhich(shown.rect, LABEL_PAD).find((entry) => entry.kind === 'label' && entry.owner === shown.owner);
    if (!claim) continue;
    occupied.release(claim);

    const name = place.c.label ?? place.c.id;
    const { x, w } = area.plot;
    const { rect } = place;
    const seat = (lines: string[], sides: boolean) => {
      const label = endLabel(domain, area, place, nameId, lines);
      const [over, ...beside] = label.candidates;
      // Over its column: centred, else flush with the column's right or left edge, else clear of a taller neighbour.
      const flush = [rect.x + rect.w - over!.rect.w, rect.x].map((x, i) => ({ ...over!, slot: i ? 'atEndFromLeft' : 'atEndFromRight', rect: { ...over!.rect, x }, penalty: 0.25 * (i + 1) }));
      const line = over!.rect.h / lines.length;
      const raised = [line / 2, line].map((lift, i) => ({ ...over!, slot: 'atEndRaised', rect: { ...over!.rect, y: over!.rect.y + (place.v < 0 ? lift : -lift) }, penalty: 0.75 + i / 10 }));
      return solveLabels([{ ...label, owner: request.owner, ...(request.shows ? { shows: request.shows } : {}),
        candidates: (sides ? beside : [over!, ...flush, ...raised]).filter((seat) => seat.rect.x >= x && seat.rect.x + seat.rect.w <= x + w) }], occupied, ctx);
    };
    const pairs = request.text.includes(name) ? [[request.text]]
      : [[`${name} ${request.text}`], place.v < 0 ? [request.text, name] : [name, request.text]];
    let next: SolveResult | undefined;
    for (const sides of [false, true]) for (const lines of pairs) {
      if (next) break;
      const trial = seat(lines, sides);
      if (!trial.placed[0]!.hidden) next = trial;
    }
    if (!next && nameShown && domain.options.valueLabels) {
      next = [false, true].map((sides) => seat([request.text], sides)).find((trial) => !trial.placed[0]!.hidden);
    }
    if (!next) {
      occupied.claim(shown.rect, 'label', shown.owner);
      continue;
    }
    const put = <T,>(list: T[], at: number, entry: T) => { if (at < 0) list.push(entry); else list[at] = entry; };
    put(solved.placed, solved.placed.findIndex((label) => label.id === nameId), next.placed[0]!);
    put(solved.decisions, solved.decisions.findIndex((entry) => entry.labelId === nameId), next.decisions[0]!);
    value.hidden = 'redundant';
    value.printedIn = nameId;
    delete value.owed;
    const previous = solved.decisions.find((entry) => entry.labelId === valueId);
    if (previous) previous.reason = `printed in label '${nameId}'`;
    solved.warnings = solved.warnings.filter((warning) => warning.code !== 'label-hidden' || (warning.detail?.labelId !== valueId && warning.detail?.labelId !== nameId));
  }
}

/**
 * The stacked series named once, at the right edge of the last column
 * or the left edge of the first. Each name sits on the middle of its
 * own segment there, so the chart carries no legend and the reader matches
 * name to layer by position.
 */
function rightEdgeSeriesRequests(domain: ColumnDomain, area: ColumnArea, requests: LabelRequest[]): void {
  const named = rightEdgeSeriesLabels(domain);
  if (named.length === 0) return;
  const { measure, cats, stacks, dataSeries } = domain;
  const { band, y } = area;
  const labelFont = edgeNameFont(area.labelFont, domain);
  const left = domain.options.seriesLabels?.at === 'left-edge';
  const edge = left ? 0 : cats.length - 1;
  const stack = stacks[edge];
  if (stack === undefined || !stack.hasValue) return;
  for (const series of named) {
    const seriesIndex = dataSeries.findIndex((candidate) => candidate.id === series.id);
    const segment = seriesIndex < 0 ? null : stack.segments[seriesIndex];
    if (!segment) continue;
    const size = measure(series.label, labelFont);
    const middle = y((segment.start + segment.end) / 2);
    const x = left ? band.position(edge) - RIGHT_EDGE_GAP - size.width : band.position(edge) + band.bandwidth + RIGHT_EDGE_GAP;
    requests.push({
      id: `seriesEdge:${series.id}`,
      kind: 'series',
      owner: { seriesId: series.id, categoryId: cats[edge]!.id },
      text: series.label,
      lines: [series.label],
      typeRole: 'label', font: labelFont,
      priority: PRIORITY.endpoint,
      candidates: [
        { slot: left ? 'leftOfStack' : 'rightOfStack', rect: { x, y: middle - size.height / 2, w: size.width, h: size.height }, penalty: 0, overValueLines: true },
      ],
    });
  }
}

/** The pad the column solver keeps between a label and another owner's mark or label. */
const SEAT_PAD = 2;

/**
 * Where a value wider than its column may sit when its natural seat is taken.
 * `lifted`: the natural seat moved off its mark only as far as the other
 * columns under it need (a taller neighbour of a sorted row), at most one line
 * step. `stagger`: a second row over the first seats of the neighbours it
 * spans, so dense sorted columns keep every other value one row up on a short
 * leader instead of dropping it. Both are label tops (bottoms for negative
 * values); the seat itself is the natural seat moved to that edge. `clear`:
 * where taller neighbours push the stagger more than one line step away, the
 * edges for a highlighted value: clear of the columns and of the neighbours'
 * first seats, then clear of the columns alone.
 */
interface SeatRows { lifted?: number; stagger: number; clear?: number[] }

/** The boxes, in x order, that can come within `gap` of a box's x span: dense groups hold thousands of columns. */
function nearInX<T extends { x: number; w: number }>(boxes: readonly T[], gap: number): (box: { x: number; w: number }) => T[] {
  const sorted = [...boxes].sort((a, b) => a.x - b.x);
  // One pixel more than the caller's own span test, so that rounding here never decides it.
  const reach = gap + 1, widest = maxOf(boxes.map(({ w }) => w));
  const from = (x: number): number => {
    let low = 0, high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid]!.x < x) low = mid + 1; else high = mid;
    }
    return low;
  };
  return ({ x, w }) => sorted.slice(from(x - widest - reach), from(x + w + reach));
}

function valueSeatRows(naturals: readonly ({ rect: Rect; negative: boolean } | undefined)[], bars: readonly Rect[]): (SeatRows | undefined)[] {
  const spans = (a: Rect, b: Rect, gap = SEAT_PAD) => b.x < a.x + a.w + gap && a.x < b.x + b.w + gap;
  const step = (rect: Rect) => rect.h + 4;
  const barsNear = nearInX(bars, SEAT_PAD);
  const first = naturals.map((seat) => {
    if (!seat) return undefined;
    const { rect, negative } = seat;
    // Other columns under the label's span that reach past its near edge.
    const across = barsNear(rect);
    const edge = negative
      ? Math.max(rect.y, maxOf(across.filter((bar) => spans(rect, bar) && bar.y + bar.h + SEAT_PAD > rect.y && bar.y < rect.y).map((bar) => bar.y + bar.h + SEAT_PAD + 0.5)))
      : Math.min(rect.y + rect.h, minOf(across.filter((bar) => spans(rect, bar) && bar.y - SEAT_PAD < rect.y + rect.h && bar.y + bar.h > rect.y + rect.h).map((bar) => bar.y - SEAT_PAD - 0.5))) - rect.h;
    const lift = Math.abs(edge - rect.y);
    return { ...rect, y: edge, lifted: lift > 1e-6 && lift <= step(rect) ? edge : undefined };
  });
  const seatsNear = nearInX(first.flatMap((seat, j) => (seat ? [{ ...seat, j }] : [])), SERIES_VALUE_GAP);
  return naturals.map((seat, i) => {
    const row1 = first[i];
    if (!seat || !row1) return undefined;
    let stagger = seat.negative ? row1.y + step(row1) : row1.y - step(row1);
    let clear = row1.y;
    for (const other of seatsNear(row1)) {
      // The stagger never takes the row a neighbour's first seat needs, whatever order the solver seats them in.
      if (other.j === i || naturals[other.j]!.negative !== seat.negative || !spans(row1, other, SERIES_VALUE_GAP)) continue;
      const past = seat.negative ? other.y + other.h + SEAT_PAD + 0.5 : other.y - SEAT_PAD - 0.5 - row1.h;
      stagger = seat.negative ? Math.max(stagger, past) : Math.min(stagger, past);
      clear = seat.negative ? Math.max(clear, past) : Math.min(clear, past);
    }
    return { ...(row1.lifted === undefined ? {} : { lifted: row1.lifted }), stagger, ...(Math.abs(stagger - seat.rect.y) > step(row1) + 1e-6 ? { clear: [clear, row1.y] } : {}) };
  });
}

/** Whether a value pushed left of the centre of its own column stands over a neighbour that reaches further. */
export function coversTaller(label: Rect, own: Rect, bars: readonly { rect: Rect }[]): boolean {
  return own.x + own.w / 2 - label.x - label.w / 2 > 1 && bars.some(({ rect }) => rect.h > own.h && overlapsAcross(rect, label));
}

const overlapsAcross = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && a.x + a.w > b.x;

/** Grouped bars: one consistent reading line — above the top (below for
 *  negatives), lifted clear of taller neighbours, a second staggered row,
 *  then inside the bar end as last resort. */
function pointCandidates(
  rect: Rect,
  tsize: { width: number; height: number },
  negative: boolean,
  insideFill: string,
  y: (value: number) => number,
  range?: DataRange,
  /** Extra clearance outside the column end (anomaly flag marker). */
  outset = 0,
  rows?: SeatRows,
  /** The y of each reference tick across this category (a plan tick). */
  tickYs: readonly number[] = [],
  /** The y of each plan tick drawn behind this category's columns. */
  behindYs: readonly number[] = [],
  options: ColumnDomain['options'] = {},
  highlighted = false,
): SlotCandidate[] {
  const cx = rect.x + rect.w / 2;
  const markTop = rect.y;
  const markBot = rect.y + rect.h;
  // A column with an interval keeps its value at its own top,
  // beside the whisker (its claim reaches 6 px out), before the seats past the caps.
  const beside: SlotCandidate[] = range
    ? [
      { slot: 'besideWhiskerRight', rect: { x: cx + 9, y: negative ? markBot + 3 : markTop - tsize.height - 3, w: tsize.width, h: tsize.height }, penalty: 0 },
      { slot: 'besideWhiskerLeft', rect: { x: cx - 9 - tsize.width, y: negative ? markBot + 3 : markTop - tsize.height - 3, w: tsize.width, h: tsize.height }, penalty: 0.5 },
    ]
    : [];
  const yTop = (range ? Math.min(markTop, y(range.low), y(range.high)) : markTop) - outset;
  const yBot = (range ? Math.max(markBot, y(range.low), y(range.high)) : markBot) + outset;
  const w = tsize.width;
  const h = tsize.height;
  // The inside end, the last resort, is offered only where the glyphs lie
  // on the column: the measured advance may pass each edge by its
  // side bearing (1 px), and the box stays clear of the column end. The
  // 28 px floor is for a label along a bar; a column value reads across.
  const inside = tsize.width <= rect.w && tsize.height + 4 <= rect.h;
  // A reference tick over the column's end, too close for the value to stand between them, keeps the
  // value on its own column: inside the end comes before the rows above the tick, where it would read as the tick's.
  const tickBlocks = (from: number, to: number) => tickYs.some((ty) => ty > from && ty < to);
  const underTick = (penalty: number, slotY: number): SlotCandidate[] => inside ? [{ slot: 'insideEnd', rect: { x: cx - w / 2, y: slotY, w, h }, penalty, insideFill }] : [];
  // A column short of a plan tick drawn behind it prints its value inside its end, whatever the
  // distance to the tick: every column short of plan keeps one seat, at every width. The other
  // seats follow, so a pin (labelPlacements) still finds them.
  const shortOfPlan = inside && !range && behindYs.some((ty) => (negative ? ty > yBot + 0.5 : ty < yTop - 0.5));
  // A highlighted value beside a much taller column rises clear of it on a leader, as far as a total may: four lines and two seat gaps.
  const clear = (slot: string): SlotCandidate[] => highlighted && rows?.clear !== undefined && triesSeat(options)
    ? rows.clear.map((edge) => ({ slot, rect: { x: cx - w / 2, y: edge, w, h }, penalty: 0.5, reach: 4 * h + 2 * 4, leaderFrom: { x: cx, y: negative ? yBot : yTop }, leaderVertical: true as const })) : [];
  const insideFirst = (seats: SlotCandidate[]): SlotCandidate[] => !shortOfPlan ? seats : [
    // A tick just past the end claims 2 px on each side of its line, behind the column. The 2 px from the end already keep the value clear of it.
    { slot: 'insideEnd', rect: { x: cx - w / 2, y: negative ? markBot - h - 2 : markTop + 2, w, h }, penalty: 0, ...(behindYs.some((ty) => Math.abs(ty - (negative ? markBot : markTop)) < 2 + LABEL_PAD) && triesSeat(options) ? { pad: 0 } : {}), insideFill },
    ...seats.filter((seat) => seat.slot !== 'insideEnd').map((seat) => ({ ...seat, penalty: seat.penalty + 1 })),
  ];
  if (!negative) {
    const blocked = !range && tickBlocks(yTop - h - 6, yTop - 0.5);
    return insideFirst([
      ...beside,
      // A reference line across this seat (an average marker) does not move
      // the value: it crosses the line on a halo, level with its neighbours.
      { slot: 'outsideTop', rect: { x: cx - w / 2, y: yTop - h - 4, w, h }, penalty: 0, overRules: true },
      ...(blocked ? underTick(0.25, markTop + 2) : []),
      ...(rows?.lifted === undefined ? [] : [{ slot: 'outsideTopLifted', rect: { x: cx - w / 2, y: rows.lifted, w, h }, penalty: 0.5 }]),
      ...clear('outsideTopLifted'),
      {
        slot: 'outsideTopShifted',
        rect: { x: cx - w / 2, y: rows?.stagger ?? yTop - 2 * h - 8, w, h },
        penalty: 1,
      },
      ...(inside && !blocked ? [{ slot: 'insideEnd', rect: { x: cx - w / 2, y: markTop + 2, w, h }, penalty: 2, insideFill }] : []),
    ]);
  }
  const blocked = !range && tickBlocks(yBot + 0.5, yBot + h + 6);
  return insideFirst([
    ...beside,
    { slot: 'outsideBottom', rect: { x: cx - w / 2, y: yBot + 4, w, h }, penalty: 0, overRules: true },
    ...(blocked ? underTick(0.25, markBot - h - 2) : []),
    ...(rows?.lifted === undefined ? [] : [{ slot: 'outsideBottomLifted', rect: { x: cx - w / 2, y: rows.lifted, w, h }, penalty: 0.5 }]),
    ...clear('outsideBottomLifted'),
    {
      slot: 'outsideBottomShifted',
      rect: { x: cx - w / 2, y: rows?.stagger ?? yBot + h + 8, w, h },
      penalty: 1,
    },
    ...(inside && !blocked ? [{ slot: 'insideEnd', rect: { x: cx - w / 2, y: markBot - h - 2, w, h }, penalty: 2, insideFill }] : []),
  ]);
}

/** Position only bar values; multi-part totals and all other labels keep their seats. */
export function positionColumnLabels(domain: ColumnDomain, paints: ColumnPaints, scene: ColumnMarkGeometry, requests: LabelRequest[]): void {
  if (!hasLabelPosition(domain.options)) return;
  for (let i = 0; i < requests.length; i++) {
    const request = requests[i]!;
    if (!/^(point|segment|grandTotal):/.test(request.id)) continue;
    const candidates = scene.bars.filter(bar => bar.c.id === request.owner.categoryId);
    const drawn = candidates.filter(bar => bar.v !== 0);
    const total = request.id.startsWith('grandTotal:');
    const place = total
      ? domain.variant === 'stacked' && drawn.length === 1 ? drawn[0] : undefined
      : candidates.find(bar => bar.s.id === request.owner.seriesId);
    const first = request.candidates[0];
    if (!place || !first) continue;
    const { s, c, ci, si, v, rect } = place;
    const val = s.vals[ci]!;
    requests[i] = positionBarLabel(request, domain.options, {
      rect, size: { width: first.rect.w, height: first.rect.h }, orientation: 'vertical', endPositive: v >= 0, zero: v === 0,
      edgeGap: 2, fallback: total || domain.variant === 'grouped' ? undefined : 'stack', muted: request.bodyInk !== undefined,
      insideFill: paints.inside(s, val, c, si), insidePaint: paints.cell(s, val, c, si), insidePattern: paints.pattern(s, val, c),
    });
  }
}
