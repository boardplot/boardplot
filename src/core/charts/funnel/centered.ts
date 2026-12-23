import { a11yDescription } from '../../a11yDescription';
import { structureCount } from '../../structureCounts';
import { alignedLeft, authoredTrackWidth, columnOverrideWarnings, trackPlotFloor } from '../columnOverrides';
import { chartString } from '../../strings/funnel';
import type { AdjacentSeriesPaintSample, PaintWarningRule } from '../../types/scene';
/**
 * Classic centered funnel. Stage values own the widths at horizontal
 * boundaries; equal-height trapezoids only connect those measured widths.
 */

import type { AnchorResolution } from '../../annotate';
import { adjacentSeriesWarnings, retainAdjacentWarningRule, type AdjacentWarningCapture, type SeriesColorSample } from '../../adjacentSeries';
import { notApplicableGlyph } from '../../format';
import { numberMinus } from '../../numberMarks';
import { cellMeta, cellValue } from '../../types/cell';
import type { Rect } from '../../geometry';
import { clamp, rectContains } from '../../geometry';
import { labelsToNodes } from '../../label/emit';
import { isOthersFill, othersSeparation } from '../../markVisibility';
import { createOccupiedIndex } from '../../label/occupied';
import { labelCtx, PRIORITY, solveLabels, type LabelRequest, type SolveCtx } from '../../label/solver';
import { normalizeScenario } from '../../normalize/shared';
import { type FontSpec, type TextMeasurer } from '../../text';
import { rowSizing } from '../../sizing';
import {
  effectiveFill,
  paintColor,
  PLAN_MUTED_PAINT,
  solidMutedPlan,
  emphasisWeight,
  strokeToken,
  canvasMargin,
} from '../../theme';
import type { AnchorRef } from '../../types/annotations';
import type { Id } from '../../types/cell';
import type { ChartData, Series } from '../../types/data';
import type { FunnelOptions } from '../../types/options';
import type { Theme } from '../../types/theme';
import type {
  Geometry,
  LintWarning,
  Paint,
  PlacedLabel,
  SceneNode,
} from '../../types/scene';
import type { FunnelDerived, FunnelMarks } from './layout';
import { composedTextRole } from '../../textRole';
import { maxOf, pushAll } from '../../arrays';
import { emptyIdRecord } from '../../idRecords';
import { lineBox } from '../../label/fitText';
import { annotateFunnel, funnelFrame, funnelInput, warnHiddenLabels } from './shared';
import { claimId, withUnprintedClaims } from '../../claims/ids';

const STEP_HEADER = 'step-cvr:header';
const TOTAL_HEADER = 'total-cvr:header';
const SPAN_HEADER = 'cvr:span-header';

interface StageLabelInfo {
  text: string;
  lines: string[];
  w: number;
  h: number;
}

function stageLabelInfo(name: string, value: string, font: FontSpec, measure: TextMeasurer): StageLabelInfo {
  const lines = value ? [name, value] : [name];
  return { text: lines.join(' · '), lines,
    w: Math.max(...lines.map((line) => measure(line, font).width)),
    h: lineBox(font) * lines.length };
}

/** Space between the name and the value of a one-line stage label. */
const ONE_LINE_VALUE_GAP = 16;

/** The label nodes, with the value line of each stage label set against its name line. */
function centeredLabelNodes(theme: Theme, labels: PlacedLabel[], fontOf: (label: PlacedLabel) => FontSpec, marks: SceneNode[], oneLine: boolean): SceneNode[] {
  const emitted = labelsToNodes(theme, labels, fontOf, marks);
  // a stage label prints its name bold over its value in
  // the regular face (headLines), and the value line follows the name's
  // alignment: centred inside the band, flush right in the outside column.
  const byNode = new Map(labels.map((label) => [label.nodeId, label]));
  const raster = (v: number): number => Math.round(v * 100) / 100;
  for (const node of emitted) {
    if (node.t !== 'text' || !node.id.endsWith(':body')) continue;
    const label = byNode.get(node.id.slice(0, -':body'.length));
    if (!label?.align) continue;
    const head = emitted.find((item) => item.id === label.nodeId);
    // A one-line stage label is a row of a table: the name flush left in the
    // outside column, the value flush right on the same baseline.
    const row = oneLine && label.id.startsWith('stage:');
    node.x = !row && label.align === 'middle' ? label.rect.x + label.rect.w / 2 : label.rect.x + label.rect.w;
    node.align = row ? 'end' : label.align;
    // The value line under the name reads as a value.
    node.role = composedTextRole(node.lines.join(' '));
    if (head?.t !== 'text') continue;
    if (row) Object.assign(head, { x: label.rect.x, align: 'start' });
    // Both lines sit on the 0.01 px raster the SVG prints, one line apart, so
    // rounding never lets the two line boxes overlap.
    head.y = raster(head.y);
    node.y = row ? head.y : raster(head.y + lineBox(node.font));
  }
  return emitted;
}

/** Space between the outside stage-name column and the funnel's widest edge. */
const LABEL_COLUMN_GAP = 8;


function insideStagePaint(paint: Paint, pattern: 'outline' | undefined, theme: Theme) {
  return {
    insidePaint: paint,
    insidePattern: pattern,
    insideFill: effectiveFill(paintColor(theme, paint), pattern, theme),
  };
}

/** The widest boundary of a centred funnel is never narrower than this; the compact form takes 64. */
const MIN_FUNNEL_W = 96;
const MIN_FUNNEL_W_COMPACT = 64;

export function layoutCenteredFunnel(
  data: ChartData,
  options: FunnelOptions,
): Geometry<FunnelMarks, FunnelDerived> {
  const warnings: LintWarning[] = [];
  if (options.bandFraction !== undefined) {
    warnings.push({
      code: 'funnel-centered-band-fraction-ignored',
      severity: 'info',
      message: "variant:'centered' uses equal, contiguous stage heights — bandFraction is ignored",
    });
  }
  if (options.worstDropCallout) {
    warnings.push({ code: 'funnel-worst-drop-callout-rows-only', severity: 'warn', message: "funnel worstDropCallout requires variant:'rows' — ignored" });
  }

  const input = funnelInput(data, options, warnings);
  const { theme, size, measure, highlights, labelOn, fmtPct, stages, plotted, cells, valueText, totalTexts, stageTotals, conversions, worstDrop } = input;
  const na = notApplicableGlyph(options.strings);
  const labelsOff = options.labels === false;
  // Geometry draws a missing value as nothing (0 wide); its text and every
  // derived rate read the nullable numbers.
  const values = input.values.map((row) => row.map((value) => value ?? 0));
  // A stage narrows to the next stage's values. Where one of them is missing (or there is no next stage) the whole stage keeps
  // its own width: a point would read as a drop to zero, and one part that kept its width beside the others would draw past the chart.
  const lower = values.map((row) => row.map((value, ci) => input.values.every((next) => typeof next[ci + 1] === 'number') ? row[ci + 1]! : value));
  const lowerTotals = stages.map((_, ci) => lower.reduce((sum, row) => sum + row[ci]!, 0));
  if (plotted.length > 1 && cells.some(row => row.some(cell => cellMeta(cell)?.label !== undefined))) {
    warnings.push({
      code: 'funnel-cell-label-ignored', severity: 'warn',
      message: 'values[].label has no effect on a centered funnel with several series because each stage prints its total, not segment values.',
      suggest: "Set variant: 'rows' to show the cell labels, or remove values[].label.",
    });
  }

  const firstTotal = stageTotals[stages[0]!.id] ?? null;
  const cumulativeCvrs = stages.map((stage, ci) => {
    const total = stageTotals[stage.id] ?? null;
    // A stage drawn at zero for a negative value has no rate, and none is measured from it.
    const measurable = !input.clampedStages[0] && !input.clampedStages[ci];
    return { stageId: stage.id, rate: measurable && firstTotal !== null && firstTotal > 0 && total !== null ? total / firstTotal : null };
  });
  // A stage that grew has no share that moved on.
  const rateText = (rate: number | null | undefined): string => rate == null ? na : rate > 1 ? 'increased' : fmtPct(rate);
  /** The conversion into a stage. */
  const stepInto = (ci: number) => conversions.find(({ fromId, toId }) => fromId === stages[ci - 1]?.id && toId === stages[ci]!.id);

  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  // The sides follow the shared margin by width (16/24/28), not a literal 28.
  const sides = canvasMargin(theme, size.width);
  const margin = { top: 20, right: sides.right, bottom: 16, left: sides.left, ...options.margin };
  const frameResult = funnelFrame(input, options, margin, centeredPattern, occupied);
  const inner = frameResult.plot;
  const labelFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  const strongFont: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  const headerFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const stageLabelInfos = stages.map((stage, ci) => stageLabelInfo(stage.label ?? stage.id, totalTexts[ci]!, strongFont, measure));
  const showTotalCvr = options.totalCvr === 'column' && !labelsOff;
  // Compact form: the column heads wrap to one word per line and the
  // columns keep 10 px instead of 16, the funnel narrows to 64 px.
  const compactForm = options.mode === 'compact';
  const colPad = compactForm ? 10 : 16;
  // The heads split at spaces and after a hyphen. They also take one word per line when the stage
  // labels do not all fit inside their bands with one-line heads (see allInside).
  let splitHeads = compactForm;
  // With both rate columns, one spanning
  // head "Conversion rate" stands over the short heads "Step" and "Total".
  const spanForm = showTotalCvr && labelOn('annotation') && labelOn('point') && stages.length > 1;
  const spanText = chartString(options, 'cvrSpanHeader');
  const spanSize = measure(spanText, headerFont);
  const cvrOverride = options.columnOverrides?.totalCvr;
  const cvrHeaderText = cvrOverride?.label ?? chartString(options, spanForm ? 'totalCvrShort' : 'totalCvr');
  // An authored head under the spanning head has one row, so it stays one line.
  const wholeHead = spanForm && cvrOverride?.label !== undefined ? cvrHeaderText : undefined;
  const headOf = (text: string) => {
    const lines = splitHeads && text !== wholeHead ? text.split(/ |(?<=-)/) : [text];
    return { lines, width: maxOf(lines.map((line) => measure(line, headerFont).width)), height: lines.length * measure(lines[0]!, headerFont).height };
  };
  let cvrHead = headOf(cvrHeaderText);
  const cvrTexts = cumulativeCvrs.map((item) => rateText(item.rate));
  const cvrSizes = cvrTexts.map((text) => measure(text, strongFont));
  const cvrNatural = (): number => (showTotalCvr ? colPad + Math.max(cvrHead.width, maxOf(cvrSizes.map((item) => item.width))) : 0);
  // `reserve` is what the other columns take. Only the last call knows it, so only that call warns.
  const cvrBlock = (reserve = 0, sink: LintWarning[] = []): number => {
    const natural = cvrNatural();
    if (!showTotalCvr || cvrOverride?.width === undefined) return natural;
    return colPad + authoredTrackWidth('totalCvr', cvrOverride.width, natural - colPad, inner.w - colPad - reserve - trackPlotFloor(inner.w), sink);
  };
  let cvrBlockWidth = cvrBlock();
  // The conversion from the previous stage is a named column, "Step conversion",
  // in the style of "Total conversion", not an unnamed third line in each stage.
  const showStepCvr = !labelsOff && labelOn('point') && stages.length > 1;
  const stepHeaderText = chartString(options, spanForm ? 'stepCvrShort' : 'stepCvr');
  let stepHead = headOf(stepHeaderText);
  // The first stage has no previous one to convert from.
  const stepTexts = stages.map((_, ci) => ci === 0 ? '–' : rateText(stepInto(ci)?.rate));
  const stepSizes = stepTexts.map((text) => measure(text, labelFont));
  const stepBlock = () => (showStepCvr ? Math.max(stepHead.width, maxOf(stepSizes.map((item) => item.width))) + colPad : 0);
  let stepBlockWidth = stepBlock();
  // the table head keeps the height of its two-line form
  // whichever form prints, so the head form never changes the rows' height
  // and the natural height of the chart stays one number.
  const headerReserve = showTotalCvr || showStepCvr ? 2 * measure(stepHeaderText.split(' ')[0] ?? '', headerFont).height + 8 : 0;
  const rowsTop = inner.y + headerReserve;
  const rowsHeight = Math.max(stages.length, inner.y + inner.h - rowsTop);
  const bandHeight = rowsHeight / stages.length;
  const maxTotal = Math.max(0, maxOf(input.known));
  const scaleValue = (value: number, width = funnelWidth): number => (maxTotal > 0 ? (value / maxTotal) * width : 0);

  const fitsInside = (ci: number, width: number, label: StageLabelInfo): boolean => {
    if (label.h + 6 > bandHeight) return false;
    const topWidth = scaleValue(input.known[ci]!, width);
    const bottomWidth = scaleValue(lowerTotals[ci]!, width);
    const widthAt = (y: number) => topWidth + (bottomWidth - topWidth) * clamp(y / 2 / bandHeight, 0, 1);
    return Math.min(widthAt(bandHeight - label.h), widthAt(bandHeight + label.h)) >= label.w + 12;
  };

  const minFunnelW = compactForm ? MIN_FUNNEL_W_COMPACT : MIN_FUNNEL_W;
  const cagrReserve = (options.annotations ?? []).some(ann => ann.kind === 'cagr')
    ? measure(`${numberMinus(options.locale?.language)}100.0% p.a.`, strongFont).width + (compactForm ? 24 : 48) : 0;
  // One placement for every stage label.
  // All inside when every label fits its band; otherwise all in one column
  // left of the funnel, flush right towards it, without leaders, so the
  // funnel keeps the rest of the width.
  const fitAllInside = (): boolean => stageLabelInfos.every((label, categoryIndex) =>
    fitsInside(categoryIndex, Math.max(10, inner.w - stepBlockWidth - cvrBlockWidth - cagrReserve), label));
  let allInside = fitAllInside();
  // The narrower table also widens a funnel whose labels stand outside.
  if (!allInside && !splitHeads && labelOn('total')) {
    splitHeads = true;
    cvrHead = headOf(cvrHeaderText);
    cvrBlockWidth = cvrBlock();
    stepHead = headOf(stepHeaderText);
    stepBlockWidth = stepBlock();
    allInside = fitAllInside();
  }
  // Outside labels keep their two lines while each band holds them. In
  // shorter bands the name and the value share one line in the outside
  // column, so the rows need only one line height.
  const lineH = lineBox(strongFont);
  const twoLineH = Math.max(0, maxOf(stageLabelInfos.map((label) => label.h)));
  const hasValueLine = stageLabelInfos.some((label) => label.lines.length > 1);
  const labelOutside = labelOn('total') && !allInside;
  const oneLine = labelOutside && hasValueLine && bandHeight < twoLineH + 6;
  const nameColumnW = maxOf(stageLabelInfos.map((label) => measure(label.lines[0]!, strongFont).width));
  const valueColumnW = maxOf(stageLabelInfos.map((label) => label.lines[1] ? measure(label.lines[1], labelFont).width : 0));
  const stageNaturalW = oneLine ? nameColumnW + ONE_LINE_VALUE_GAP + valueColumnW : maxOf(stageLabelInfos.map((label) => label.w));
  columnOverrideWarnings('funnel', options.columnOverrides, [...(labelOutside ? ['label'] : []), ...(showTotalCvr ? ['totalCvr'] : [])], showTotalCvr && labelOn('annotation') ? ['totalCvr'] : [], warnings);
  if (cvrOverride?.width !== undefined) cvrBlockWidth = cvrBlock(stepBlockWidth + cagrReserve + (labelOutside ? stageNaturalW + LABEL_COLUMN_GAP : 0), warnings);
  const stageTrack = options.columnOverrides?.label?.width;
  // An authored label column keeps its width; the funnel gives way first, down to the plot floor.
  const stageColumnW = stageTrack === undefined || !labelOutside ? stageNaturalW
    : authoredTrackWidth('label', stageTrack, stageNaturalW, inner.w - stepBlockWidth - cvrBlockWidth - cagrReserve - LABEL_COLUMN_GAP - Math.max(minFunnelW, trackPlotFloor(inner.w)), warnings);
  const labelColumnW = labelOutside ? stageColumnW + LABEL_COLUMN_GAP : 0;
  const funnelWidth = Math.max(10, inner.w - stepBlockWidth - cvrBlockWidth - cagrReserve - labelColumnW);
  const funnelLeft = inner.x + labelColumnW;
  // A wider funnel can take its labels inside, so the measured floor is
  // the narrowest funnel-plus-outside-labels from the minimum funnel up.
  // shortcut: 4 px scan up to 640 px; a closed form when stage counts grow.
  let narrowestFunnel = Infinity;
  // The new placement: the narrowest funnel that holds every label inside, or
  // the minimum funnel with the label column beside it.
  // The natural columns: an authored width gives way, so it never raises the floor.
  const columnW = labelOn('total') ? stageNaturalW + LABEL_COLUMN_GAP : 0;
  for (let w = minFunnelW; w <= Math.max(minFunnelW, 640); w += 4) {
    const outside = stageLabelInfos.every((label, ci) => fitsInside(ci, w, label)) ? 0 : columnW;
    narrowestFunnel = Math.min(narrowestFunnel, w + outside);
    if (outside === 0) break;
  }
  narrowestFunnel = Math.min(narrowestFunnel, minFunnelW + columnW);
  const axisX = funnelLeft + funnelWidth / 2;
  // A CAGR bracket stands between the funnel and the conversion columns, so
  // its arrow ends beside its stage and not beside a column's figure.
  const stepX = funnelLeft + funnelWidth + cagrReserve + 8;
  const cvrX = stepX + stepBlockWidth;
  // figures and heads stand flush right in their columns.
  /** A head stands on the bottom of the head block. */
  const headY = (h: number): number => inner.y + Math.max(0, headerReserve - 8 - h);
  const flushRight = (x: number, block: number, w: number): number => x + Math.max(0, block - colPad) - w;
  const boundaryWidths: Record<Id, number> = emptyIdRecord();
  stages.forEach((stage, ci) => { boundaryWidths[stage.id] = scaleValue(input.known[ci]!); });
  const plot: Rect = { x: funnelLeft, y: rowsTop, w: funnelWidth, h: rowsHeight };

  const nodes: SceneNode[] = [...frameResult.nodes];
  const marks: FunnelMarks = { rows: [] };
  const labelRequests: LabelRequest[] = [];
  const rowLanes: Rect[] = [];

  stages.forEach((stage, categoryIndex) => {
    const yTop = rowsTop + categoryIndex * bandHeight;
    const yBottom = yTop + bandHeight;
    const topWidth = boundaryWidths[stage.id]!;
    const bottomWidth = scaleValue(lowerTotals[categoryIndex]!);
    const fullRect: Rect = {
      x: axisX - Math.max(topWidth, bottomWidth) / 2,
      y: yTop,
      w: Math.max(topWidth, bottomWidth),
      h: bandHeight,
    };
    const lane: Rect = { x: inner.x, y: yTop, w: inner.w, h: bandHeight };
    rowLanes.push(lane);
    const segmentRecords: FunnelMarks['rows'][number]['segments'] = [];
    let topCumulative = 0;
    let bottomCumulative = 0;

    plotted.forEach((series, seriesIndex) => {
      const topValue = values[seriesIndex]![categoryIndex]!;
      const bottomValue = lower[seriesIndex]![categoryIndex]!;
      const topLeft = axisX - topWidth / 2 + scaleValue(topCumulative);
      const topRight = topLeft + scaleValue(topValue);
      const bottomLeft = axisX - bottomWidth / 2 + scaleValue(bottomCumulative);
      const bottomRight = bottomLeft + scaleValue(bottomValue);
      topCumulative += topValue;
      bottomCumulative += bottomValue;
      if ((topValue <= 0 && bottomValue <= 0) || input.values[seriesIndex]![categoryIndex] === null) return;

      const rect: Rect = {
        x: Math.min(topLeft, bottomLeft),
        y: yTop,
        w: Math.max(topRight, bottomRight) - Math.min(topLeft, bottomLeft),
        h: bandHeight,
      };
      const nodeId = `mark:${stage.id}:${series.id}`;
      const pattern = centeredPattern(series);
      const paint = stagePaint(series, seriesIndex, categoryIndex);
      // A theme's solid, muted plan look draws the stage without its outline.
      const outlined = pattern === 'outline' && !solidMutedPlan(theme);
      // The Others family rule: a pale Rest stage takes the separation outline in place of the page-colour edge.
      const sep = pattern === undefined ? othersSeparation(paint, theme) : undefined;
      const pathNode: Extract<SceneNode, { t: 'path' }> = {
        t: 'path',
        id: nodeId,
        d: `M ${topLeft} ${yTop} L ${topRight} ${yTop} L ${bottomRight} ${yBottom} L ${bottomLeft} ${yBottom} Z`,
        fill: outlined ? { token: 'background' } : pattern === 'outline' ? PLAN_MUTED_PAINT : paint,
        stroke: outlined ? paint : sep?.stroke ?? { token: 'background' },
        width: outlined ? theme.pattern.outlineStrokeWidth : sep?.strokeWidth ?? strokeToken(theme, 'hair'),
        ...(pattern === undefined && isOthersFill(paint) ? { separation: { fill: paint, backing: { token: 'background' } as const, fallback: { stroke: { token: 'background' } as const, strokeWidth: strokeToken(theme, 'hair') } } } : {}),
        owner: { categoryId: stage.id, seriesId: series.id },
        part: 'segment',
        // The text the stage's value would print, where its own value is drawn (a clamped negative is not).
        ...(input.values[seriesIndex]![categoryIndex] === cellValue(cells[seriesIndex]![categoryIndex]!)
          ? { display: { shows: { value: valueText(seriesIndex, categoryIndex, input.values[seriesIndex]![categoryIndex]!) } } } : {}),
      };
      nodes.push(pathNode);
      occupied.claim(rect, 'mark', pathNode.owner, pathNode.part);
      segmentRecords.push({ id: series.id, rect, nodeId });
    });

    marks.rows.push({
      categoryId: stage.id,
      rect: fullRect,
      lane,
      segments: segmentRecords,
    });

    if (labelOn('total')) {
      const info = stageLabelInfos[categoryIndex]!;
      const rowCenterY = yTop + bandHeight / 2;
      // On one line the label takes the whole column, name left and value right.
      const w = !allInside && oneLine ? stageColumnW : info.w;
      const h = !allInside && oneLine ? lineH : info.h;
      const candidates = [{
        slot: allInside ? 'insideCenter' : 'outsideLeft',
        rect: { x: allInside ? axisX - w / 2 : funnelLeft - LABEL_COLUMN_GAP - w, y: rowCenterY - h / 2, w, h },
        penalty: 0,
        ...(!allInside ? {} : plotted.length === 1
          ? insideStagePaint(stagePaint(plotted[0]!, 0, categoryIndex), centeredPattern(plotted[0]!), theme)
          : { needsBacking: true }),
      }];
      labelRequests.push({
        id: `stage:${stage.id}`,
        kind: 'total',
        role: composedTextRole(info.text),
        owner: { categoryId: stage.id },
        text: info.text,
        lines: info.lines,
        font: strongFont,
        align: allInside ? 'middle' : oneLine ? 'start' : 'end',
        priority:
          PRIORITY.total +
          (highlights.has(stage.id) ? PRIORITY.highlightBonus : 0),
        candidates,
      });
    }

    // A named column's values are its content: the density gate keeps them with the head.
    const addRate = (id: string, claim: string | undefined, text: string, size: { width: number; height: number }, font: FontSpec, slot: string, x: number, block: number) => labelRequests.push({
      id: `${id}:${stage.id}`,
      ...(claim ? { claimIds: [claim] } : {}),
      kind: 'point',
      role: composedTextRole(text),
      owner: { categoryId: stage.id },
      text,
      lines: [text],
      font,
      priority: PRIORITY.extreme,
      keepWhenDense: true,
      candidates: [{ slot, rect: { x: flushRight(x, block, size.width), y: yTop + bandHeight / 2 - size.height / 2, w: size.width, h: size.height }, penalty: 0 }],
    });
    if (showStepCvr) {
      addRate('step-cvr', stepInto(categoryIndex) && claimId('funnel:conv', stages[categoryIndex - 1]!.id, stage.id),
        stepTexts[categoryIndex]!, stepSizes[categoryIndex]!, labelFont, 'stepCvrColumn', stepX, stepBlockWidth);
    }
    // The cumulative rate is the column's message and prints bold.
    if (showTotalCvr && labelOn('point')) {
      addRate('total-cvr', cumulativeCvrs[categoryIndex]!.rate === null ? undefined : `funnel:total-cvr:${stage.id}`,
        cvrTexts[categoryIndex]!, cvrSizes[categoryIndex]!, strongFont, 'cvrColumn', cvrX, cvrBlockWidth);
    }
  });

  const addHead = (id: string, text: string, head: { lines?: string[]; width: number; height: number }, x: number, y: number) => labelRequests.push({
    id,
    kind: 'annotation', role: 'caption',
    // The two head rows touch; their line height keeps the air between them.
    ...(spanForm ? { pad: 0 } : {}),
    owner: { annotationId: id.replace(':', '-') },
    text,
    lines: head.lines ?? [text],
    font: headerFont,
    priority: PRIORITY.total,
    align: 'end',
    candidates: [{ slot: 'cvrHeader', rect: { x, y, w: head.width, h: head.height }, penalty: 0 }],
  });
  if (labelOn('annotation')) {
    if (showStepCvr) addHead(STEP_HEADER, stepHeaderText, stepHead, flushRight(stepX, stepBlockWidth, stepHead.width), headY(stepHead.height));
    // Flush right over the total column; a longer head reaches left over the
    // empty head row above the funnel and never widens the columns.
    if (spanForm) addHead(SPAN_HEADER, spanText, spanSize, Math.max(inner.x, cvrX + cvrBlockWidth - colPad - spanSize.width), inner.y);
    if (showTotalCvr && cvrHeaderText) {
      addHead(TOTAL_HEADER, cvrHeaderText, cvrHead, alignedLeft(cvrX, Math.max(0, cvrBlockWidth - colPad), cvrHead.width, cvrOverride?.headAlign ?? 'right'), headY(cvrHead.height));
    }
  }

  for (const request of labelRequests) {
    const categoryId = request.owner.categoryId;
    if (categoryId === undefined) continue;
    const categoryIndex = stages.findIndex((stage) => stage.id === categoryId);
    request.candidates = request.candidates.filter((candidate) =>
      rectContains(rowLanes[categoryIndex]!, candidate.rect),
    );
  }
  stages.forEach((stage, categoryIndex) => {
    occupied.claim(
      rowLanes[categoryIndex]!,
      'mark',
      { categoryId: stage.id },
      'funnel-row-lane',
    );
  });

  const solveCtx: SolveCtx = labelCtx(theme, size, options, {
    measure,
    plot,
    labelPad: 2,
  });
  const solved = solveLabels(labelRequests, occupied, solveCtx);
  pushAll(warnings, solved.warnings);
  for (const label of solved.placed) {
    // Name bold over the value in the regular face.
    if (label.id.startsWith('stage:') && label.lines.length > 1) {
      label.font = labelFont;
      label.headLines = 1;
      label.headWeight = emphasisWeight(theme);
    }
    // The column heads are furniture, in the muted ink.
    if ([STEP_HEADER, TOTAL_HEADER, SPAN_HEADER].includes(label.id)) label.ink = { token: 'inkMuted' };
  }
  const columnHeads = solved.placed.filter((label) => label.id === STEP_HEADER || label.id === TOTAL_HEADER);
  // A column head never prints without its values, and the spanning head never without its two column heads.
  const hideWith = (head: PlacedLabel | undefined, rows: PlacedLabel[]) => {
    if (head && !head.hidden && rows.length > 0 && rows.every((label) => label.hidden)) head.hidden = rows[0]!.hidden;
  };
  for (const head of columnHeads) {
    const column = head.id.slice(0, head.id.indexOf(':') + 1);
    hideWith(head, solved.placed.filter((label) => label !== head && label.id.startsWith(column)));
  }
  hideWith(solved.placed.find((label) => label.id === SPAN_HEADER), columnHeads);
  warnHiddenLabels(warnings, solved.placed, 'stage');

  const resolve = (ref: AnchorRef): AnchorResolution | null => {
    const normalized = typeof ref === 'string' ? { categoryId: ref, edge: 'total' as const } : ref;
    if (!('categoryId' in normalized) || !normalized.categoryId) return null;
    const categoryIndex = stages.findIndex((stage) => stage.id === normalized.categoryId);
    if (categoryIndex < 0) return null;
    const stage = stages[categoryIndex]!;
    const topWidth = boundaryWidths[stage.id]!;
    const lowerWidth = scaleValue(lowerTotals[categoryIndex]!);
    let value = stageTotals[stage.id] ?? null;
    let boundaryX = axisX + (normalized.edge === 'start' ? -1 : 1) * topWidth / 2;
    let left = axisX - (topWidth + lowerWidth) / 4;
    let right = axisX + (topWidth + lowerWidth) / 4;
    if ('seriesId' in normalized && normalized.seriesId) {
      const seriesIndex = plotted.findIndex((series) => series.id === normalized.seriesId);
      if (seriesIndex < 0) return null;
      value = input.values[seriesIndex]![categoryIndex] ?? null;
      const before = (rows: number[][]) => scaleValue(rows.slice(0, seriesIndex).reduce((sum, row) => sum + row[categoryIndex]!, 0));
      const topLeft = axisX - topWidth / 2 + before(values);
      boundaryX = topLeft + (normalized.edge === 'start' ? 0 : scaleValue(value ?? 0));
      left = (topLeft + (axisX - lowerWidth / 2 + before(lower))) / 2;
      right = left + (scaleValue(values[seriesIndex]![categoryIndex]!) + scaleValue(lower[seriesIndex]![categoryIndex]!)) / 2;
    }
    if (value === null) return null;
    return {
      x: normalized.edge === 'start' ? left : right,
      y: rowsTop + (categoryIndex + 0.5) * bandHeight,
      comparisonPoint: { x: boundaryX, y: rowsTop + categoryIndex * bandHeight },
      row: { y: rowsTop + categoryIndex * bandHeight, h: bandHeight },
      value,
      date: stage.date, label: stage.label,
      owner: { categoryId: stage.id, ...(normalized.seriesId ? { seriesId: normalized.seriesId } : {}) },
    };
  };
  // The columns right of the bracket are not in its lane: a leg measured
  // past them would run out to the canvas edge and point at their figures.
  const columnRects = new Set(solved.placed
    .filter((label) => cagrReserve > 0 && /^(step|total)-cvr:/.test(label.id))
    .map((label) => JSON.stringify(label.rect)));
  const annotationResult = annotateFunnel(input, options, occupied, warnings, { plot, solveCtx, resolve },
    (claim) => claim.kind !== 'label' || !columnRects.has(JSON.stringify(claim.rect)));

  const allLabels: PlacedLabel[] = [...solved.placed, ...annotationResult.labels];
  pushAll(nodes, annotationResult.nodes);
  const fontOf = new Map(labelRequests.map((request) => [request.id, request.font]));
  pushAll(nodes, centeredLabelNodes(theme, allLabels, (label) => fontOf.get(label.id) ?? labelFont, nodes, oneLine));
  // a hairline under the column heads closes the table head.
  const heads = columnHeads.filter((label) => !label.hidden);
  if (heads.length > 0) {
    const ruleY = Math.round(Math.max(...heads.map((label) => label.rect.y + label.rect.h)) + 3) + 0.5;
    const left = showStepCvr ? stepX : cvrX;
    const right = Math.max(...heads.map((label) => label.rect.x + label.rect.w));
    if (ruleY < rowsTop) nodes.push({ t: 'line', id: 'cvr:header-rule', x1: left, y1: ruleY, x2: right, y2: ruleY, stroke: { token: 'grid' }, width: strokeToken(theme, 'hair'), owner: {}, part: 'gridline' });
  }

  const paintWarningRules: PaintWarningRule[] = [];
  pushAll(warnings, centeredAdjacentWarnings(marks, nodes, values, lower, plotted, theme, { rules: paintWarningRules, before: warnings.filter(warning => !['pie-ramp-crowded', 'likert-ramp-invisible', 'band-lightness-insufficient', 'series-adjacent-similar', 'highlight-reads-as-loss'].includes(warning.code)).length }));
  // Without the total conversion column no label prints a stage's conversion from the first stage, and without the step column none prints a step.
  const unprinted = [
    ...(showTotalCvr && labelOn('point') ? [] : cumulativeCvrs.flatMap((item) => item.rate === null ? [] : [`funnel:total-cvr:${item.stageId}`])),
    ...(showStepCvr ? [] : conversions.map((conv) => claimId('funnel:conv', conv.fromId, conv.toId))),
  ];
  return withUnprintedClaims({
    type: 'funnel',
    size,
    // Rows share one pitch, so the tallest stage label sizes them: a hidden value makes only its own label one line.
    sizing: rowSizing('funnel', size, {
      chromeH: size.height - rowsHeight,
      // The floor is one line per stage: shorter bands set name and value on one line.
      minimumRowsH: stages.length * Math.max(28, labelOn('total') ? (hasValueLine ? lineH : twoLineH) + 6 : 0),
      // A wide card gets air around each stage (pitch 56 at 960, 52 at 720, 40 at 480, 36 at 400): 0.05 px of air
      // per px of canvas over 400, up to 19 px.
      naturalRowsH: stages.length * (Math.max(28, labelOn('total') ? twoLineH + 6 : 0)
        + clamp((size.width - 400) * 0.05, 0, 19)),
      // The frame, the funnel at its narrowest readable width, the stage
      // labels it sends outside, and the CVR columns.
      // The funnel width plus the labels it sends outside, at the narrowest sum.
      minWidth: size.width - inner.w + cagrReserve + stepBlockWidth + cvrNatural() + narrowestFunnel,
    }),
    plot,
    scene: nodes,
    labels: allLabels,
    axes: [{
      axis: 'y',
      ticks: stages.map((stage, categoryIndex) => ({
        at: stage.id,
        pos: rowsTop + (categoryIndex + 0.5) * bandHeight,
        labelId: labelOn('total') ? `stage:${stage.id}` : undefined,
      })),
    }],
    annotations: annotationResult.placed,
    legend: frameResult.legend,
    frame: frameResult.frame,
    marks,
    derived: {
      stageTotals,
      conversions,
      ...(worstDrop ? { worstDrop } : {}),
      cumulativeCvrs,
      boundaryWidths,
    },
    a11y: a11yDescription(options, ['Funnel', 'Trichter'], [structureCount('stages', stages.length, undefined, options)]),
    warnings,
    paintWarningRules,
    debug: {
      occupied: occupied.snapshot(),
      decisions: [...solved.decisions, ...annotationResult.decisions],
    },
  }, unprinted);

  function stagePaint(series: Series, si: number, ci: number): Paint {
    return input.paletteRamp ? input.paintOf(series, si, ci) : input.shadedPaint(series, si, ci, options.stageShade);
  }

  function centeredPattern(series: Series): 'outline' | undefined {
    const scenario = normalizeScenario(series.scenario, `series[${series.id}].scenario`);
    if (scenario === 'FC') {
      if (!warnings.some((warning) => warning.code === 'funnel-centered-pattern-fallback')) {
        warnings.push({
          code: 'funnel-centered-pattern-fallback',
          severity: 'warn',
          message: "variant:'centered' renders FC stage faces with their existing solid paint because path hatching is unavailable",
        });
      }
      return undefined;
    }
    return scenario === 'PL' ? 'outline' : undefined;
  }
}

/** A trapezoid's midpoint width is the mean of its two declared boundaries. */
function centeredAdjacentWarnings(
  marks: FunnelMarks, nodes: readonly SceneNode[], values: readonly number[][], lower: readonly number[][],
  series: readonly Series[], theme: Theme, capture?: AdjacentWarningCapture,
): LintWarning[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const samples: (SeriesColorSample & AdjacentSeriesPaintSample)[] = [];
  marks.rows.forEach((row, categoryIndex) => {
    let end = 0;
    series.forEach((series, seriesIndex) => {
      const from = end;
      end += (values[seriesIndex]![categoryIndex]! + lower[seriesIndex]![categoryIndex]!) / 2;
      const segment = row.segments.find((segment) => segment.id === series.id);
      const node = segment ? byId.get(segment.nodeId) : undefined;
      if (node?.t !== 'path' || !node.fill) return;
      const paint = 'token' in node.fill && node.fill.token === 'background' && node.stroke ? node.stroke : node.fill;
      samples.push({ seriesId: series.id, categoryId: row.categoryId, from, to: end, paint, css: paintColor(theme, paint), highlighted: false });
    });
  });
  retainAdjacentWarningRule(samples, true, capture);
  return adjacentSeriesWarnings(samples, true, theme);
}
