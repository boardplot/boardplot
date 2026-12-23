import { a11yDescription } from '../../a11yDescription';
import { chartString } from '../../strings/funnel';
import { structureCount } from '../../structureCounts';
import type { PaintWarningRule } from '../../types/scene';
/**
 * Funnel — stage-flow lead funnel (type 'funnel').
 *
 * Categories are the funnel stages (top→down rows); series are the outcome
 * segments (colorRole 'status-*'). Each stage row is a horizontal stacked bar
 * of its outcome segments, all sharing ONE x scale anchored at 0 (left-
 * aligned; total row width = stage total).
 *
 * The library DERIVES stage totals and stage→stage conversion rates — never
 * trusted from the caller. Conversion is always next stage total ÷ current
 * stage total. Conversion capsules belong to the source row and occupy its
 * outbound lane immediately below the row; their wording names both stages.
 * The worst stage→stage drop-off gets an automatic 'note' annotation unless
 * the caller already supplies one.
 */

import type { AnchorResolution } from '../../annotate';
import { rectSeriesAdjacentWarnings } from '../../adjacentSeries';
import { formatAutomaticNumber } from '../../format';
import { numberMinus } from '../../numberMarks';
import { cellMeta } from '../../types/cell';
import type { Rect } from '../../geometry';
import { clamp, rectContains, rectsOverlap } from '../../geometry';
import { createOccupiedIndex } from '../../label/occupied';
import { labelsToNodes, SWATCH_RESERVE } from '../../label/emit';
import { lineBox } from '../../label/fitText';
import { isOthersFill, othersSeparation, withSegmentSeams } from '../../markVisibility';
import {
  labelCtx,
  PRIORITY,
  solveLabels,
  type LabelRequest,
  type SlotCandidate,
  type SolveCtx,
} from '../../label/solver';
import { normalizeScenario } from '../../normalize/shared';
import { linearScale } from '../../scale';
import { authoredFootnoteCount } from '../../frame';
import { rowSizing } from '../../sizing';
import { type FontSpec } from '../../text';
import {
  canvasMargin,
  paintColor,
  emphasisWeight,
} from '../../theme';
import type { AnchorRef, Annotation } from '../../types/annotations';
import type { Id } from '../../types/cell';
import type { ChartData, Series } from '../../types/data';
import type { FunnelOptions } from '../../types/options';
import type { SlotId } from '../../types/cell';
import type {
  Geometry,
  LintWarning,
  Paint,
  PlacedAnnotation,
  PlacedLabel,
  SceneNode,
  ShownTexts,
} from '../../types/scene';
import { authoredTrackWidth, columnOverrideWarnings, trackPlotFloor } from '../columnOverrides';
import { layoutCenteredFunnel } from './centered';
import { funnelComparisonLayout } from './comparisons';
import { annotateFunnel, funnelFrame, funnelInput, warnHiddenLabels } from './shared';
import { belowCalloutCandidates, dropCallout, fitText, type FittedText, LABEL_PAD, laneY, LANE_PAD, rowGapFraction, type DropCallout } from './rowsText';
import { composedTextRole } from '../../textRole';
import { footnoteSuffix } from '../../footnoteMark';
import { maxOf, pushAll } from '../../arrays';
import { claimId, withUnprintedClaims } from '../../claims/ids';

export interface FunnelMarks {
  rows: {
    categoryId: Id;
    rect: Rect;
    lane: Rect;
    segments: { id: Id; rect: Rect; nodeId: Id }[];
  }[];
}

export interface FunnelDerived {
  /** Null where a series misses the stage: the total is not known. */
  stageTotals: Record<Id, number | null>;
  conversions: { fromId: Id; toId: Id; rate: number }[];
  worstDrop?: { fromId: Id; toId: Id; rate: number };
  cumulativeCvrs?: { stageId: Id; rate: number | null }[];
  boundaryWidths?: Record<Id, number>;
}

const CAT_LABEL_LINES = 2;
/** The longest bar is never shorter than this; the stage widths read against it. */
const MIN_LONGEST_BAR = 96;
/** Space between the widest bar end (or its total) and the conversion column. */
const CONVERSION_GAP = 12;
/** How far inside the bar end a callout's leader lands. */
const CALLOUT_INSET = 10;
/** Space between a row's last printed value and the drop callout beside it. */
const CALLOUT_GUTTER = 12;
/** Chip values: space between two chip columns. */
const CHIP_GAP = 14;
/** Space between the bar and the chip line under it. */
const CHIP_BAR_GAP = 6;
/** Space between the longest bar's total and the chip block right of the bars. */
const CHIP_BLOCK_GAP = 16;
/** The chip block goes right of the bars only while the bars keep this share of their room. */
const CHIP_RIGHT_SHARE = 0.6;
/** Bar thickness of chip rows: wide frames, and card plots narrower than CARD_PLOT_W. */
const CHIP_BAR = 26;
const CHIP_BAR_CARD = 24;
const CARD_PLOT_W = 440;
/** Space above and below a step caption in the natural row step. */
const CHIP_CAPTION_PAD = 12;
/** How far the highlight band reaches above the bar, and past the plot edges. */
const CHIP_TINT_PAD = 8;
const CHIP_TINT_OUTSET = 6;

function rowOptionWarnings(options: FunnelOptions): LintWarning[] {
  const warnings: LintWarning[] = [];
  if (options.totalCvr === 'column') {
    warnings.push({
      code: 'funnel-total-cvr-centered-only',
      severity: 'warn',
      message: "funnel totalCvr:'column' requires variant:'centered' — ignored",
    });
  }
  if (options.stageShade !== undefined) {
    warnings.push({
      code: 'funnel-stage-shade-centered-only',
      severity: 'warn',
      message: "funnel stageShade requires variant:'centered'; row paints remain unchanged",
    });
  }
  return warnings;
}

/** A smaller |value| ranks lower, so a crowded row drops its smallest value first. */
function segmentLabelPriority(value: number, maxAbs: number, highlighted: boolean): number {
  return PRIORITY.interior + (maxAbs > 0 ? Math.round((99 * Math.abs(value)) / maxAbs) : 0) +
    (highlighted ? PRIORITY.highlightBonus : 0);
}

export function layoutFunnel(
  data: ChartData,
  options: FunnelOptions = {},
): Geometry<FunnelMarks, FunnelDerived> {
  if (options.variant === 'centered') return layoutCenteredFunnel(data, options);
  const warnings = rowOptionWarnings(options);
  const input = funnelInput(data, options, warnings);
  const { theme, size, highlights, measure, labelOn, fmtPct, stages, plotted, cells, valueText, cellText, totalTexts, paintOf } = input;
  const annotations: Annotation[] = options.annotations ?? [];
  const annotates = (...kinds: Annotation['kind'][]) => annotations.some((ann) => kinds.includes(ann.kind));
  const { values, known, stageTotals, conversions, worstDrop } = input;
  /** The value text a cell's label prints (ShownTexts); none where an authored label leaves the value out. */
  const cellShows = (si: number, ci: number, text: string): ShownTexts | undefined => {
    const label = cellMeta(cells[si]![ci]!)?.label;
    return label === false || (typeof label === 'string' && !label.includes('${value}')) ? undefined : { value: text };
  };

  // ---- frame ----
  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const margin = { ...canvasMargin(theme, size.width), ...options.margin };
  // Emphasis is never a key entry. A highlighted stage changes its
  // row (bold name, tint band, bold outgoing caption), and `legend: 'none'`
  // draws no key at all.
  const frameResult = funnelFrame(input, options, margin, seriesPattern, occupied);
  const inner = frameResult.plot;
  const innerRight = inner.x + inner.w;

  const tickFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const labelFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  const strongFont: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  // A step caption is derived text, set one text step under the values in
  // the caption size the theme gives its notes.
  const captionFont: FontSpec = { family: theme.type.family, ...theme.type.footnote };
  const captionStrong: FontSpec = { ...captionFont, weight: emphasisWeight(theme) };
  const tickStrong: FontSpec = { ...tickFont, weight: emphasisWeight(theme) };

  // ---- reserved bands: stage labels LEFT (measured), stage totals RIGHT ----
  // The compact form (a card narrower than the full chart measures)
  // narrows the label column, so stage names wrap sooner.
  const compactForm = options.mode === 'compact';
  // An authored name or value column keeps its width; the bars give way first, down to the plot floor.
  const overrides = options.columnOverrides;
  const barsKeep = Math.max(MIN_LONGEST_BAR, trackPlotFloor(inner.w));
  columnOverrideWarnings('funnel', overrides, [...(labelOn('category') ? ['label'] : []), ...(labelOn('total') ? ['value'] : [])], [], warnings);
  const nameTrack = overrides?.label?.width === undefined || !labelOn('category') ? undefined
    : authoredTrackWidth('label', overrides.label.width, 40, inner.w - barsKeep - 28, warnings);
  const naturalCatCap = compactForm ? Math.max(40, inner.w * 0.18) : Math.max(50, inner.w * 0.24);
  // The stage name is fitted to its band MINUS the footnote mark, and the
  // mark goes on after: an ellipsis takes the tail of the name and never
  // the reference the reader follows.
  const catMarkOf = (c: (typeof stages)[number]): string =>
    footnoteSuffix(c.footnote, c.id, { count: authoredFootnoteCount(options), warnings });
  // The highlighted stage's name is set bold.
  const catFont = (c: (typeof stages)[number]): FontSpec => (highlights.has(c.id) ? tickStrong : tickFont);
  const fitCatName = (c: (typeof stages)[number], maxWidth: number, maxLines: number): FittedText => {
    const font = catFont(c);
    const mark = catMarkOf(c);
    const markW = mark ? measure(mark, font).width : 0;
    const fitted = fitText(c.label ?? c.id, font, Math.max(1, maxWidth - markW), maxLines, measure, { target: options.target, typeRole: 'axis' });
    return { ...fitted, lines: [...fitted.lines.slice(0, -1), `${fitted.lines.at(-1)}${mark}`], w: fitted.w + markW };
  };
  const catInfo = stages.map((c) => fitCatName(c, nameTrack ?? naturalCatCap, CAT_LABEL_LINES));
  const bandW = labelOn('category') ? (nameTrack ?? maxOf(catInfo.map((c) => c.w))) + 14 : 0;
  const totalSizes = totalTexts.map((t) => measure(t, strongFont));
  const totalNaturalW = maxOf(totalSizes.map((t) => t.width));
  // The floor counts the columns as they fit unset: an authored width gives way, so it never raises the floor.
  const naturalBandW = nameTrack === undefined ? bandW : maxOf(stages.map((c) => fitCatName(c, naturalCatCap, CAT_LABEL_LINES).w)) + 14;
  const totalReserve = labelOn('total')
    ? (overrides?.value?.width === undefined ? totalNaturalW : authoredTrackWidth('value', overrides.value.width, totalNaturalW, inner.w - bandW - barsKeep - 14, warnings)) + 14
    : 8;

  // "Biggest drop" callout, opt-in through worstDropCallout: the
  // engine renders authored text and composes none, and the step caption
  // already prints the rate. Its own column, reserved BEFORE the bars are
  // sized, and never the slot a value label sits in. It wraps to a narrower
  // column rather than cutting a stage name, and only a column it cannot
  // afford at all sends it under the bar.
  let callout: DropCallout | null = null;
  if (worstDrop && options.worstDropCallout === true && options.labels !== false && !annotates('note')) {
    callout = dropCallout(
      formatAutomaticNumber((1 - worstDrop.rate) * 100, { locale: options.locale?.language, decimals: 0 }),
      stages.find((c) => c.id === worstDrop!.fromId)?.label ?? worstDrop.fromId,
      stages.find((c) => c.id === worstDrop!.toId)?.label ?? worstDrop.toId,
      labelFont,
      measure,
      // Captions live right of the baseline: their width is the row right of the label band.
      { innerW: inner.w, avail: inner.w - bandW - totalReserve, captionW: inner.w - bandW - 8, besideCaption: labelOn('point') },
      options,
    );
  }
  // A CAGR bracket stands in its own column right of the stage totals, as on the
  // centered funnel, so its label sits beside the arm and not on a row's value line.
  // Only when the longest bar keeps its shortest readable length: a narrower
  // frame draws as before, with the label hidden, and the minimum width stays.
  const cagrColumn = annotates('cagr')
    ? measure(`${numberMinus(options.locale?.language)}100.0% p.a.`, strongFont).width + (compactForm ? 24 : 48) : 0;
  const cagrReserve = inner.w - bandW - totalReserve - (callout?.reserve ?? 0) - cagrColumn >= MIN_LONGEST_BAR
    ? cagrColumn : 0;
  const noteReserve = (callout?.reserve ?? 0) + cagrReserve;

  // The step conversion stands in the gap between its two rows, just
  // right of the baseline, so "44% advance" sits between the bars it links
  // instead of a column hundreds of pixels away. It names the share that
  // moves on, since a bare "↓ 44%" reads as a 44 % drop. The rows keep a gap
  // tall enough for it (rowGapFraction below).
  const steps = conversions.map((conv) => ({ ...conv, text: conv.rate > 1
    ? chartString(options, 'stageIncreased')
    : chartString(options, 'stageAdvance', { v1: fmtPct(conv.rate) }) }));
  const captions = new Map(labelOn('point') ? steps.map(({ fromId, text }) => {
    const font = highlights.has(fromId) ? captionStrong : captionFont;
    const caption: FittedText = { lines: [text], w: measure(text, font).width, h: lineBox(font) };
    return [fromId, caption] as const;
  }) : []);
  const convColW = Math.max(0, maxOf([...captions.values()].map((c) => c.w)));
  const convRight = innerRight - noteReserve - 2;

  const x0 = inner.x + bandW;
  const rowsTop = inner.y + 4;
  // The gaps between rows belong to the step captions, so an authored diff
  // gets a band under the last row for its arrow, and a delta or abs on the
  // last stage a line under its bar end. Without the band they would cross
  // the captions or be hidden at the natural height.
  const arrowBandH = annotates('diff') ? Math.ceil(lineBox(labelFont) + 14) : 0;
  const annotationBandH = arrowBandH +
    (annotates('delta', 'abs') ? Math.ceil(lineBox(labelFont) + 10) : 0);
  // A short pinned frame with an annotation band leaves the rows no room.
  // They keep a 10 px strip and the sizing below asks for the height they
  // need, so the gate refuses or grows the canvas instead of a layout error.
  const rowsSpace = inner.y + Math.max(14, inner.h) - 4 - annotationBandH - rowsTop;
  const rowsH = Math.max(10, rowsSpace);
  const rowsBottom = rowsTop + rowsH;

  // Row bands: widen the inter-row gap enough for the conversion caption
  // level with it when the default band fraction would squeeze it out;
  // capped so bars stay readable.
  const bf = options.bandFraction ?? 0.68;
  const piBase = 1 - bf;
  const stepApprox = rowsH / stages.length;
  const maxTotal = Math.max(0, maxOf(known));
  const maxAbsValue = Math.max(0, maxOf(values.flat().map((v) => Math.abs(v ?? 0))));
  // Without a column the callout stands under its step caption: the gap then
  // holds both, and the natural height makes room for them.
  const worstCaption = callout && !callout.column && labelOn('point') ? captions.get(worstDrop!.fromId) : undefined;
  const calloutStackH = worstCaption ? callout!.below.h + LABEL_PAD : 0;
  const shownCaptions = [...captions.values()].map((c) => ({ ...c, h: c.h + (c === worstCaption ? calloutStackH : 0) }));
  const captionOnlyBandH = Math.max(measure(chartString(options, 'advanceProbe'), captionFont).height, maxOf(shownCaptions.map((c) => c.h)));
  // a total annotation hangs below its bar and must fit in the lower half of the row gap.
  const totalAnnotationGap = annotations.some(ann =>
    (ann.kind === 'delta' || ann.kind === 'abs') && totalAnchorStage(ann.at) >= 0)
    ? 2 * (measure('0', labelFont).height + 6) : 0;
  // The gap widens only for captions that print; without them the
  // band fraction is the authored one.
  const captionBandH = captions.size > 0 || totalAnnotationGap > 0 ? Math.max(captionOnlyBandH, totalAnnotationGap) : 0;
  const pi = captionBandH > 0 ? rowGapFraction(stages.length, stepApprox, captionBandH, piBase) : piBase;
  // An authored bandFraction acts: the natural height makes the step tall
  // enough for the captions at that fraction (see naturalRowsH). Where a
  // pinned height cannot, the gap the captions need wins and the warning says so.
  const authoredFraction = options.bandFraction !== undefined;
  if (authoredFraction && pi > piBase + 1e-6) {
    warnings.push({
      code: 'funnel-band-fraction-overridden', severity: 'warn',
      message: `bandFraction ${bf} leaves the step captions no room at this height; the bars take ${Math.round((1 - pi) * 100)}% of each row. Give the chart more height, or drop bandFraction`,
    });
  }
  // a stage split into several outcomes prints every
  // segment value as a keyed chip in fixed columns, one column per series,
  // the same on every row. Wide frames keep the chips in a block right of the
  // bars, narrow frames on a line under each bar, so the bars keep most of
  // the width.
  const chipMode = plotted.length > 1 && labelOn('segment');
  const chips = chipMode ? chipColumns() : undefined;
  // Every rows funnel, single series included, draws thin bars at the top of
  // their steps, so a wide or tall frame never turns the bars into a poster.
  const barRoom = Math.max(10, inner.w - bandW - totalReserve - noteReserve);
  const chipsRight = chips !== undefined && barRoom - chips.blockW - CHIP_BLOCK_GAP >= CHIP_RIGHT_SHARE * barRoom;
  let chipPerLine = 1;
  let chipLines = 0;
  let chipUnderH = 0;
  /** Chip lines under the bars when `reserve` px at the right are taken. */
  const setChipLines = (reserve: number): void => {
    chipPerLine = chips === undefined ? 1 : chipsRight ? plotted.length
      : Math.max(1, Math.floor((innerRight - noteReserve - reserve - 2 - x0 + CHIP_GAP) / chips.pitch));
    chipLines = chips === undefined || chipsRight ? 0 : Math.ceil(plotted.length / chipPerLine);
    chipUnderH = chipLines > 0 ? CHIP_BAR_GAP + chipLines * chips!.lineH : 0;
  };
  setChipLines(0);
  const chipIsRedundant = (ci: number, drawn: number, text: string): boolean =>
    drawn === 1 && labelOn('total') && stageTotals[stages[ci]!.id] != null && text === totalTexts[ci];
  // A one-segment row still needs chip space when its text differs from the total.
  const chipsOnRow = (ci: number): boolean => {
    if (chipLines === 0) return false;
    const drawn = plotted.filter((_s, si) => (values[si]![ci] ?? 0) > 0).length;
    if (drawn !== 1) return drawn > 1;
    return plotted.some((_s, si) => {
      const value = values[si]![ci];
      if (value == null || value <= 0) return false;
      const text = cellText(si, ci, value);
      return !!text && !chipIsRedundant(ci, drawn, text);
    });
  };
  const labelH = Math.max(maxOf(catInfo.map((c) => c.h)), maxOf(totalSizes.map((t) => t.height)));
  const barCap = inner.w < CARD_PLOT_W ? CHIP_BAR_CARD : CHIP_BAR;
  let band = chipRowBand();
  /** Height under a bar the chip line takes on that row. */
  const underH = (ci: number): number => (chipsOnRow(ci) ? chipUnderH : 0);
  // A gap too short for a caption and its label padding (a squeezed, pinned
  // frame) keeps the conversion column at the right, reserved before the bars are
  // sized.
  const inGap = band.step - band.bandwidth - chipUnderH >= captionBandH + 2 * LABEL_PAD;
  const convReserve = !inGap && convColW > 0 ? convColW + CONVERSION_GAP : 0;
  // The chip line under the bars stays left of that column.
  if (chipMode && chipLines > 0 && convReserve > 0) {
    setChipLines(convReserve);
    band = chipRowBand();
  }
  const barW0 = Math.max(10, inner.w - bandW - totalReserve - noteReserve - convReserve);
  const chipLimit = innerRight - noteReserve - convReserve - 2;
  const chipX0 = chips === undefined ? x0 : chipsRight ? chipLimit - chips.blockW : x0;

  const barW = chips && chipsRight ? Math.max(10, barW0 - chips.blockW - CHIP_BLOCK_GAP) : barW0;
  const xScale = linearScale([0, maxTotal || 1], [x0, x0 + barW]);
  const plot: Rect = { x: x0, y: rowsTop, w: barW, h: rowsH };
  const rowLanes = stages.map((_stage, ci): Rect => {
    const y = ci === 0 ? rowsTop : band.position(ci);
    const bottom = ci + 1 < stages.length ? band.position(ci + 1) : rowsBottom;
    return { x: inner.x, y, w: inner.w, h: Math.max(bottom - y, band.bandwidth) };
  });

  // ---- marks ----
  const nodes: SceneNode[] = [...frameResult.nodes];
  const marks: FunnelMarks = { rows: [] };
  const labelRequests: LabelRequest[] = [];

  // A highlighted stage keeps its fills and stands on a light tint band
  // across the row, behind every mark (as the dot chart tints a row). Decorative, not claimed.
  stages.forEach((cat, ci) => {
    if (!highlights.has(cat.id)) return;
    // Chip rows: the band holds the whole stage, its bar, chips and outgoing
    // caption, and reaches a little past the plot edges.
    const chipPad = Math.max(0, Math.min(CHIP_TINT_PAD, (band.step - band.bandwidth - chipUnderH - captionOnlyBandH) / 2 - LABEL_PAD));
    const tintTop = band.position(ci) - chipPad;
    const tintBottom = ci + 1 < stages.length ? band.position(ci + 1) - chipPad - LABEL_PAD : band.position(ci) + band.bandwidth + underH(ci) + chipPad;
    const outset = Math.min(CHIP_TINT_OUTSET, inner.x / 2);
    nodes.push({
      t: 'rect', id: `rowTint:${cat.id}`,
      rect: { x: inner.x - outset, y: tintTop, w: inner.w + 2 * outset, h: tintBottom - tintTop },
      fill: { token: 'others' }, owner: { categoryId: cat.id }, part: 'rowTint',
    });
  });

  const rowEnds: number[] = [];
  /** Where each row's printed values end: the total, then any values outside the bar. */
  const rowValueEnd = new Map<Id, number>();
  // cumEnd[ci][si] — pixel x of the right edge of segment si in stage ci
  const cumEnd: number[][] = stages.map(() => plotted.map(() => x0));

  interface Chip { si: number; sid: Id; text: string; shows?: ShownTexts; paint: Paint; value: number }

  /**
   * Chip values of one row: each value with its segment's
   * swatch, in its series' column, in ink and bold on a highlighted stage.
   * The numbers of a column end on one line, each beside its swatch.
   * The block right of the bars stands level with the bar; the line under
   * the bar starts at the bar's left edge.
   */
  function pushChips(cat: { id: Id }, ci: number, rowChips: Chip[], drawn: number): void {
    if (!chips || rowChips.length === 0) return;
    const lane = rowLanes[ci]!;
    const top = band.position(ci);
    const font = highlights.has(cat.id) ? strongFont : labelFont;
    let hasPrintedChip = false;
    for (const chip of rowChips) {
      const redundant = chipIsRedundant(ci, drawn, chip.text);
      hasPrintedChip ||= !redundant;
      const t = measure(chip.text, font);
      const line = chipsRight ? 0 : Math.floor(chip.si / chipPerLine);
      const col = chipsRight ? chip.si : chip.si % chipPerLine;
      const colW = Math.max(...chips.textW.filter((_, si) => (chipsRight ? si : si % chipPerLine) === col));
      const cy = chipsRight
        ? top + band.bandwidth / 2
        : top + band.bandwidth + CHIP_BAR_GAP + (line + 0.5) * chips.lineH;
      const y = laneY(lane, cy, t.height, 0);
      // The solver allows a label on its own mark. Reject a chip clamped
      // onto its bar so the existing omission warning reports the shortage.
      const fits = chipsRight || y >= top + band.bandwidth;
      labelRequests.push({
        id: `segment:${cat.id}:${chip.sid}`,
        kind: 'segment',
        owner: { categoryId: cat.id, seriesId: chip.sid },
        text: chip.text,
        ...(chip.shows ? { shows: chip.shows } : {}),
        lines: [chip.text],
        font,
        priority: segmentLabelPriority(chip.value, maxAbsValue, highlights.has(chip.sid) || highlights.has(cat.id)),
        // A highlighted value passes the minimal density gate.
        ...(highlights.has(chip.sid) || highlights.has(cat.id) ? { keepWhenDense: true as const } : {}),
        ...(redundant ? { redundant: true, suppressedAs: 'redundant' as const } : {}),
        candidates: fits ? [{
          slot: chipsRight ? 'chipColumn' : 'chipLine',
          rect: { x: chipX0 + col * chips.pitch + colW - t.width, y, w: t.width + SWATCH_RESERVE, h: t.height },
          penalty: 0,
          swatch: chip.paint,
        }] : [],
      });
    }
    // The row's printed values end after its chips: a drop callout beside the
    // row starts past them.
    if (hasPrintedChip) {
      const end = chipX0 + Math.min(plotted.length, chipPerLine) * chips.pitch - CHIP_GAP;
      rowValueEnd.set(cat.id, Math.max(rowValueEnd.get(cat.id) ?? end, end));
    }
  }

  stages.forEach((cat, ci) => {
    const ry = band.position(ci);
    const bw = band.bandwidth;
    const rowCy = ry + bw / 2;
    let cum = 0;
    const segRecs: FunnelMarks['rows'][number]['segments'] = [];
    const rowChips: Chip[] = [];

    plotted.forEach((s, si) => {
      const v = values[si]![ci] ?? null;
      if (v === null) {
        cumEnd[ci]![si] = xScale(cum);
        return; // a missing value: no mark, no label
      }
      const sx = xScale(cum);
      const ex = xScale(cum + v);
      cum += v;
      cumEnd[ci]![si] = ex;
      const w = ex - sx;
      // A zero segment has no mark and no label. A positive segment thinner
      // than a pixel keeps its mark, so its label is placed or its omission reported.
      if (v === 0) return;
      const rect: Rect = { x: sx, y: ry, w, h: bw };
      const nodeId = `mark:${cat.id}:${s.id}`;
      const vText = valueText(si, ci, v);
      // A single series whose ramp has fewer steps than stages shades its one paint, as the centred layout does.
      const segmentPaint = theme.marks?.funnelFill === 'ramp' ? input.shadedPaint(s, si, ci) : paintOf(s, si, ci);
      const sep = othersSeparation(segmentPaint, theme);
      nodes.push({
        t: 'rect',
        id: nodeId,
        rect,
        fill: segmentPaint,
        pattern: seriesPattern(s),
        ...(sep ? { stroke: sep.stroke, strokeWidth: sep.strokeWidth } : {}),
        ...(isOthersFill(segmentPaint) ? { separation: { fill: segmentPaint, backing: { token: 'background' } as const } } : {}),
        owner: { categoryId: cat.id, seriesId: s.id },
        part: 'segment',
        display: { value: vText, shows: { value: vText } },
      });
      occupied.claim(rect, 'mark', { categoryId: cat.id, seriesId: s.id });
      segRecs.push({ id: s.id, rect, nodeId });

      const text = cellText(si, ci, v, vText);
      if (!chipMode || !text) return;
      const shows = cellShows(si, ci, vText);
      rowChips.push({ si, sid: s.id, text, ...(shows ? { shows } : {}), paint: segmentPaint, value: v });
    });

    const rowEndX = xScale(known[ci]!);
    rowEnds.push(rowEndX);
    rowValueEnd.set(cat.id, labelOn('total') ? rowEndX + 6 + totalSizes[ci]!.width : rowEndX);
    marks.rows.push({
      categoryId: cat.id,
      rect: { x: x0, y: ry, w: Math.max(rowEndX - x0, 0), h: bw },
      lane: rowLanes[ci]!,
      segments: segRecs,
    });

    // ---- stage total at the right end of the bar, in bold ----
    const totText = totalTexts[ci]!;
    const totSize = totalSizes[ci]!;
    const lane = rowLanes[ci]!;
    if (labelOn('total') && totText) {
      const slotAt = (desiredCy: number, slot: SlotId, penalty: number): SlotCandidate => ({
        slot,
        rect: {
          x: rowEndX + 6,
          y: laneY(lane, desiredCy, totSize.height),
          w: totSize.width,
          h: totSize.height,
        },
        penalty,
      });
      labelRequests.push({
        id: `total:${cat.id}`,
        kind: 'total',
        owner: { categoryId: cat.id },
        text: totText,
        lines: [totText],
        font: strongFont,
        priority: PRIORITY.total + (highlights.has(cat.id) ? PRIORITY.highlightBonus : 0),
        candidates: [
          slotAt(rowCy, 'outsideEnd', 0),
          slotAt(rowCy - totSize.height - 2, 'outsideEndUp', 1),
          slotAt(rowCy + totSize.height + 2, 'outsideEndDown', 2),
        ],
      });
    }

    // ---- stage (category) label in the reserved LEFT band ----
    // Every row carries its name. The box is fitted to the lane height and
    // then pushed inside the lane, because a box that merely touches the
    // neighbouring lane is refused as that row's territory and the stage
    // would go unnamed.
    if (labelOn('category')) {
      const lanes = Math.max(1, Math.floor(lane.h / lineBox(catFont(cat))));
      const info = lanes >= catInfo[ci]!.lines.length ? catInfo[ci]! : fitCatName(cat, bandW - 14, lanes);
      labelRequests.push({
        id: `category:${cat.id}`,
        kind: 'category',
        owner: { categoryId: cat.id },
        text: `${cat.label ?? cat.id}${catMarkOf(cat)}`,
        lines: info.lines,
        ...(info.title ? { title: info.title } : {}),
        font: catFont(cat),
        priority: PRIORITY.grandTotal,
        candidates: [
          {
            slot: 'left',
            // names stand left-aligned at the plot edge.
            rect: { x: inner.x, y: laneY(lane, rowCy, info.h), w: info.w, h: info.h },
            penalty: 0,
          },
        ],
      });
    }

    pushChips(cat, ci, rowChips, segRecs.length);
  });

  // ---- DERIVED conversion capsules between consecutive rows ----
  let worstCaptionRect: Rect | undefined;
  const captionRects: Rect[] = [];
  if (labelOn('point')) {
    steps.forEach((conv) => {
      const ci = stages.findIndex((c) => c.id === conv.fromId);
      if (ci < 0 || ci + 1 >= stages.length) return;
      // A caption in the right-hand column stands level with the gap between the bars.
      const gapTop = band.position(ci) + band.bandwidth + (inGap ? underH(ci) : 0);
      const gapBot = band.position(ci + 1);
      const gapCy = (gapTop + gapBot) / 2;
      // Fitted up front to the width right of the baseline: it wraps before it
      // truncates, and only cuts a stage name when no width is left.
      const caption = captions.get(conv.fromId)!;
      const text = caption.lines.join(' ');
      const t = { width: caption.w, height: caption.h };
      // In the gap, from the baseline; status segments never influence
      // conversion arithmetic or placement.
      const centred = { x: inGap ? x0 : convRight - t.width, y: gapCy - t.height / 2, w: t.width, h: t.height };
      // The callout under the caption: the pair moves up as one block.
      const stacked = caption === worstCaption && calloutStackH > 0
        ? { ...centred, y: gapCy - (t.height + calloutStackH) / 2 }
        : undefined;
      if (caption === worstCaption) worstCaptionRect = stacked ?? centred;
      captionRects.push(stacked ?? centred);
      labelRequests.push({
        id: `conv:${conv.fromId}:${conv.toId}`,
        claimIds: [claimId('funnel:conv', conv.fromId, conv.toId)],
        kind: 'point',
        role: composedTextRole(text),
        owner: { categoryId: conv.fromId },
        text,
        lines: caption.lines,
        ...(caption.title ? { title: caption.title } : {}),
        font: highlights.has(conv.fromId) ? captionStrong : captionFont,
        typeRole: 'footnote',
        priority:
          PRIORITY.extreme + (highlights.has(conv.fromId) ? PRIORITY.highlightBonus : 0),
        candidates: [
          ...(stacked ? [{ slot: 'conversionColumnStacked', rect: stacked, penalty: 0 }] : []),
          { slot: 'conversionColumn', rect: centred, penalty: 0 },
        ],
      });
    });
  }

  // The automatic drop-off callout is a source-row-owned label in the same
  // solve batch as totals, segment values and captions, so its geometry stays
  // honest without annotation-specific exceptions in the shared solver. Its
  // home is the reserved right column, level with its own row; without a
  // column it goes under the bar. No leader: the column already reads as one
  // row, and a rule through the value column reads as a minus sign.
  if (callout && worstDrop) {
    const ci = stages.findIndex((c) => c.id === worstDrop!.fromId);
    const lane = rowLanes[ci]!;
    const rowCy = band.position(ci) + band.bandwidth / 2;
    const shown = callout.column ?? callout.below;
    const candidates: SlotCandidate[] = [];
    if (callout.column) {
      const column = callout.column;
      const far = Math.max(inner.x + 2, innerRight - column.w - 2);
      // By its own bar, past the row's printed values; the far edge of the
      // reserved column only when that place is taken.
      // It never takes a step caption's place: the near slot is offered only clear of them.
      const near = clamp(rowValueEnd.get(worstDrop.fromId)! + CALLOUT_GUTTER, inner.x + 2, far);
      const rect = (x: number) => ({ x, y: laneY(lane, rowCy, column.h), w: column.w, h: column.h });
      const nearClear = far - near > 1 && !captionRects.some((r) => rectsOverlap(r, rect(near), 2));
      if (nearClear) candidates.push({ slot: 'sourceOuter', rect: rect(near), penalty: 0 });
      candidates.push({ slot: nearClear ? 'sourceOuterFar' : 'sourceOuter', rect: rect(far), penalty: nearClear ? 1 : 0 });
    } else {
      candidates.push(...belowCalloutCandidates(callout.below, worstCaptionRect, {
        x: clamp(rowEnds[ci]! + 8, x0 + 4, Math.max(x0 + 4, innerRight - callout.below.w - 2)),
        y: Math.max(lane.y, lane.y + lane.h - callout.below.h - 3),
      }, lineBox(captionFont)));
    }
    labelRequests.push({
      id: 'annotation:note-worst-drop',
      kind: 'annotation',
      owner: { categoryId: worstDrop.fromId, annotationId: 'note-worst-drop' },
      text: shown.lines.join(' '),
      lines: shown.lines,
      ...(shown.title ? { title: shown.title } : {}),
      font: labelFont,
      priority: PRIORITY.extreme,
      candidates,
    });
  }

  // Pins bypass collision checks in the shared solver. Remove every
  // row-owned candidate that leaves its declared lane before the solver sees
  // it, so even a forced slot cannot trespass into another row.
  // A step caption in the right-hand column stands level with the gap between
  // its two rows, so its lane is both rows: the step from one stage to the next.
  const convColumn = !inGap && convReserve > 0;
  const laneOf = (request: LabelRequest, ci: number): Rect => {
    const lane = rowLanes[ci]!;
    const next = rowLanes[ci + 1];
    if (!convColumn || !request.id.startsWith('conv:') || next === undefined) return lane;
    return { x: lane.x, y: lane.y, w: lane.w, h: next.y + next.h - lane.y };
  };
  for (const request of labelRequests) {
    const categoryId = request.owner.categoryId;
    if (categoryId === undefined) continue;
    const ci = stages.findIndex((stage) => stage.id === categoryId);
    if (ci < 0) continue;
    const lane = laneOf(request, ci);
    request.candidates = request.candidates.filter((candidate) => rectContains(lane, candidate.rect));
  }

  // Full-width row lanes are synthetic marks: the solver treats a lane as
  // available to its own category and foreign-occupied to every other row.
  // The CLAIM is inset by LANE_PAD while the lane itself stays whole: lanes
  // tile without a gap, so a claim on the full rect would put a two-pixel moat
  // at every row boundary and refuse any label that fills its own row.
  // Containment is still judged against the whole lane below.
  // The step captions' column is no row's lane: the row lanes end left of it.
  const laneRight = convColumn ? convRight - convColW - LANE_PAD : innerRight;
  stages.forEach((stage, ci) => {
    const lane = rowLanes[ci]!;
    occupied.claim(
      { x: lane.x, y: lane.y + LANE_PAD, w: Math.max(1, Math.min(lane.w, laneRight - lane.x)), h: Math.max(1, lane.h - 2 * LANE_PAD) },
      'mark',
      { categoryId: stage.id },
      'funnel-row-lane',
    );
  });

  // ---- solve labels ----
  const solveCtx: SolveCtx = labelCtx(theme, size, options, {
    measure,
    plot,
    labelPad: LABEL_PAD,
  });
  const solved = solveLabels(labelRequests, occupied, solveCtx);
  pushAll(warnings, solved.warnings);
  warnHiddenLabels(warnings, solved.placed, 'row');

  // ---- caller-authored annotations ----
  const resolve = (ref: AnchorRef): AnchorResolution | null => {
    const norm = typeof ref === 'string' ? { categoryId: ref, edge: 'total' as const } : ref;
    if (!('categoryId' in norm) || !norm.categoryId) return null;
    const ci = stages.findIndex((c) => c.id === norm.categoryId);
    if (ci < 0) return null;
    const cat = stages[ci]!;
    const rowCy = band.position(ci) + band.bandwidth / 2;
    let value = stageTotals[cat.id] ?? null;
    let xEnd = xScale(known[ci]!);
    if ('seriesId' in norm && norm.seriesId) {
      const si = plotted.findIndex((s) => s.id === norm.seriesId);
      if (si < 0) return null;
      value = values[si]![ci] ?? null;
      xEnd = cumEnd[ci]![si]!;
    }
    if (value === null) return null;
    const edge = norm.edge ?? 'total';
    // A delta or abs on a stage total hangs under the bar end: level with the
    // row, its only free slot was right of the bold total, and a leader there
    // reads as a minus sign. Comparisons keep the row's centre line.
    const underBar = totalAnchorStage(ref) === ci;
    return {
      x: edge === 'start' ? x0 : xEnd,
      y: underBar ? band.position(ci) + band.bandwidth : rowCy,
      ...(underBar ? { comparisonPoint: { x: xEnd, y: rowCy } } : {}),
      // A callout leads onto its own bar, inside the bar end, so it cannot
      // read as pointing at the row above.
      calloutPoint: {
        x: edge === 'start' ? x0 : Math.max(x0 + 1, xEnd - Math.min(CALLOUT_INSET, (xEnd - x0) / 2)),
        y: band.position(ci) + Math.min(CALLOUT_INSET, band.bandwidth / 4),
      },
      value,
      date: cat.date, label: cat.label,
      owner: { categoryId: cat.id, ...(norm.seriesId ? { seriesId: norm.seriesId } : {}) },
    };
  };

  const annResult = annotateFunnel(input, options, occupied, warnings, {
    calloutLeaderWidths: 3,
    comparisonLayout: funnelComparisonLayout(arrowBandH > 0 ? rowsBottom + annotationBandH - 5 : undefined),
    resolve,
    plot: { ...plot, h: plot.h + annotationBandH },
    solveCtx,
  }, undefined, (index) => {
    // A delta or abs on a stage total belongs under its bar end. The row's
    // value column right of the bar is kept from it, where it could only hang
    // on a stub leader that reads as a minus sign.
    for (const ann of annotations) {
      const ci = ann.kind === 'delta' || ann.kind === 'abs' ? totalAnchorStage(ann.at) : -1;
      if (ci < 0) continue;
      const endX = xScale(known[ci]!);
      index.claim({ x: endX, y: band.position(ci), w: innerRight - endX, h: band.bandwidth }, 'mark', { categoryId: stages[ci]!.id }, 'funnel-value-column');
    }
  });
  const autoNoteAnnotations: PlacedAnnotation[] = callout && worstDrop
    ? [{
        id: 'note-worst-drop',
        kind: 'note',
        computedText: (callout.column ?? callout.below).lines.join(' '),
        nodeIds: [],
        labelId: 'annotation:note-worst-drop',
      }]
    : [];

  // ---- emit ----
  const allLabels: PlacedLabel[] = [...solved.placed, ...annResult.labels];
  // The highlighted stage's outgoing caption keeps the ink colour.
  for (const label of allLabels) {
    if (label.id.startsWith('conv:') && !highlights.has(label.owner.categoryId ?? '')) label.ink = { token: 'inkMuted' };
  }
  pushAll(nodes, annResult.nodes);
  const fontOf = new Map(labelRequests.map((request) => [request.id, request.font]));
  pushAll(nodes, labelsToNodes(theme, allLabels, (label) => fontOf.get(label.id) ?? labelFont, nodes));

  // Chip rows: a thin bar, its chip line and a caption gap per step, and the
  // last row only its bar and chips.
  const chipLastH = (barH: number): number => Math.max(barH + (totalAnnotationGap > 0 ? totalAnnotationGap / 2 + 2 * LANE_PAD : 0), labelH + 2 * LANE_PAD) + (chipsOnRow(stages.length - 1) ? chipUnderH : 0);
  const chipCaptionGap = (captions.size > 0 ? maxOf(shownCaptions.map((c) => c.h)) : 0) + 2 * CHIP_CAPTION_PAD;
  const naturalRowsH = (stages.length - 1) * Math.max(barCap + chipUnderH + chipCaptionGap, labelH + 2 * LABEL_PAD) + chipLastH(barCap);
  // At the minimum the step captions move to their right-hand column.
  const chipMinBar = Math.min(barCap, Math.max(10, labelH));
  const chipMinimumRowsH = (stages.length - 1) * Math.max(chipMinBar + chipUnderH + LABEL_PAD, labelH + 2 * LABEL_PAD) + chipLastH(chipMinBar);
  const paintWarningRules: PaintWarningRule[] = [];
  pushAll(warnings, rectSeriesAdjacentWarnings(nodes, (paint) => paintColor(theme, paint), 'horizontal', highlights, theme, { rules: paintWarningRules, before: warnings.filter(warning => !['pie-ramp-crowded', 'likert-ramp-invisible', 'band-lightness-insufficient', 'series-adjacent-similar', 'highlight-reads-as-loss'].includes(warning.code)).length }));
  // The step conversions print only as point labels: with those off, no text prints them.
  return withUnprintedClaims({
    type: 'funnel',
    size,
    sizing: rowSizing('funnel', size, {
      chromeH: size.height - rowsSpace,
      minimumRowsH: chipMinimumRowsH,
      naturalRowsH,
      // The frame around the rows, the stage-name column, the longest bar
      // at its shortest readable length, and the stage totals after it.
      minWidth: size.width - inner.w + naturalBandW + MIN_LONGEST_BAR + (labelOn('total') ? totalNaturalW + 14 : 8),
    }),
    plot,
    scene: withSegmentSeams(nodes, theme),
    labels: allLabels,
    axes: [
      {
        axis: 'y',
        ticks: stages.map((c, ci) => ({
          at: c.id,
          pos: band.position(ci) + band.bandwidth / 2,
          labelId: labelOn('category') ? `category:${c.id}` : undefined,
        })),
      },
    ],
    annotations: [...annResult.placed, ...autoNoteAnnotations],
    legend: frameResult.legend,
    frame: frameResult.frame,
    marks,
    derived: { stageTotals, conversions, ...(worstDrop ? { worstDrop } : {}) },
    a11y: a11yDescription(options, ['Funnel', 'Trichter'], [structureCount('stages', stages.length, undefined, options)], {
      counts: [structureCount('stages', stages.length, chartString(options, 'stagesCount', { v1: stages.length, v2: stages.length === 1 ? '' : 's' }))],
    }),
    warnings,
    paintWarningRules,
    debug: {
      occupied: occupied.snapshot(),
      decisions: [...solved.decisions, ...annResult.decisions],
    },
  }, labelOn('point') ? [] : conversions.map((conv) => claimId('funnel:conv', conv.fromId, conv.toId)));

  // ---- helpers ----

  /** Fixed chip columns: one per series, as wide as the widest chip of the chart; `textW` is the widest number of each series. */
  function chipColumns(): { textW: number[]; pitch: number; blockW: number; lineH: number } {
    const textW = plotted.map(() => 0);
    stages.forEach((c, ci) => plotted.forEach((_s, si) => {
      const v = values[si]![ci];
      if (v == null || v <= 0) return;
      const text = cellText(si, ci, v);
      if (text) textW[si] = Math.max(textW[si]!, measure(text, highlights.has(c.id) ? strongFont : labelFont).width);
    }));
    const pitch = Math.max(...textW) + SWATCH_RESERVE + CHIP_GAP;
    return { textW, pitch, blockW: plotted.length * pitch - CHIP_GAP, lineH: lineBox(labelFont) };
  }

  /**
   * Chip rows: each bar at the top of its step, a thin bar, the
   * chip line under it on narrow frames, and the step caption centred in the
   * rest of the gap. The last row keeps only its bar and chips, so the space
   * goes between the rows and not under the last one.
   */
  function chipRowBand(): { position: (i: number) => number; bandwidth: number; step: number } {
    const n = stages.length;
    const lastExtra = chipsOnRow(n - 1) ? chipUnderH : 0;
    const minGap = captions.size > 0 ? captionOnlyBandH + 2 * LABEL_PAD : 4;
    // The last row keeps the height of a wrapped name, so the name never cuts.
    // A delta or abs on a stage total hangs under the bar end, inside its row.
    const lastFloor = Math.max(labelH + 2 * LANE_PAD,
      totalAnnotationGap > 0 ? Math.min(barCap, rowsH / n) + totalAnnotationGap / 2 + 2 * LANE_PAD : 0);
    const fitBw = n > 1 ? (rowsH - lastExtra - lastFloor - (n - 1) * (chipUnderH + minGap)) / (n - 1) : rowsH - lastExtra;
    // A bar never gets thinner than its name and total, so they never hang
    // into the chip line under it.
    // An authored bandFraction sets the bar's share of the row step instead
    // of the thin default, as far as the chips and captions leave room.
    const want = options.bandFraction !== undefined ? options.bandFraction * (rowsH / n) : barCap;
    const floor = Math.min(want, Math.max(10, labelH));
    const bandwidth = Math.max(floor, Math.min(want, fitBw));
    const lastH = Math.max(bandwidth, lastFloor) + lastExtra;
    const step = n > 1 ? Math.max(bandwidth, (rowsH - lastH) / (n - 1)) : rowsH;
    return { position: (i) => rowsTop + i * step, bandwidth, step };
  }

  /** The stage whose total an anchor names, or -1. */
  function totalAnchorStage(ref: AnchorRef): number {
    const norm = typeof ref === 'string' ? { categoryId: ref } : ref;
    if (!('categoryId' in norm) || norm.seriesId || (norm.edge ?? 'total') !== 'total') return -1;
    return stages.findIndex((stage) => stage.id === norm.categoryId);
  }

}

function seriesPattern(s: Series): 'hatch45' | 'outline' | undefined {
  // Accept scenario aliases (ACT/BUD/FCST) here too
  const sc = normalizeScenario(s.scenario, `series[${s.id}].scenario`);
  return sc === 'FC' ? 'hatch45' : sc === 'PL' ? 'outline' : undefined;
}
