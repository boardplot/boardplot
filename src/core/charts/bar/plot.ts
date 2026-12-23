import { authoredStrings, stringFields } from '../../strings';
/**
 * Standard bar phase 1, frame and scale: the legend and the frame, then the
 * category band, the plot rect, the value scale with its break, the row band
 * and the value-label policy.
 */

import { BAND_PAD } from '../../annotateParts';
import { valueLineHasTargetExtras } from '../../annotateFields';
import { drawnToleranceBands, toleranceLegendKeys } from '../../valueLineDomain';
import { triesSeat } from '../band/seatTrial';
import { axisTitleAllowed, planCategoryTitle, planValueAxisTitle, tickRowTitleEnd, valueAxisTitleText, valueAxisUnit } from '../../axis';
import { authoredNotes, cappedItems, frameTextOptions, normalizeLegendOption, plotHeightAfter, shareUnitOptions, solveFrame, type FrameInput, type FrameResult, type LegendItemInput, authoredFootnoteCount } from '../../frame';
import type { Rect } from '../../geometry';
import { dedupeLegendKeys, scenarioLegendKeys } from '../../label/legendFidelity';
import { createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import { gutterBudget, stepDownFont } from '../../label/rowFit';
import { rowLabelBand } from '../../label/rowLabels';
import { barGroupColumn, categoryGapAfter } from '../../label/categoryGroups';
import { categoryCutLint } from '../../label/categoryWarnings';
import { hasEarlierPartialHatch, partialAxisWords, partialFootnotes, partialLegendKeys, partialPattern, RUNNING_PERIOD_LEGEND_ID, saysToDate } from '../../partialPeriod';
import { axisBreakInvalid } from '../../axisBreakInvalid';
import { axisBreakHeightOrderWarning } from '../../axisBreakOrder';
import { breakStyleRefusal, stackBreakReversesOrder } from '../band/breakOrder';
import { applyAxisBounds, applyTickStep, shownTickStep, bandScale, brokenAxisEnds, brokenLinearScale, invalidLinearBreakReason, linearScale, niceDomain, type LinearBreak } from '../../scale';
import { resolveSize } from '../../normalize/shared';
import { COLLECT_IDENTITIES } from '../../seriesIdentity';
import { hiddenKey } from '../../hiddenSeries';
import { breakWhileHidden, drawnWithoutBreak } from '../../columnBarChecks';
import { defaultMeasurer, type FontSpec } from '../../text';
import { canvasMargin, labelEdgeAir, panelTypeClass, emphasisWeight, resolveTheme, strokeToken, dashToken, themeForWidth } from '../../theme';
import type { BarOptions, LegendOptions } from '../../types/options';
import type { LintWarning } from '../../types/scene';
import { groupedOffsets } from '../band/groups';
import { knownPartsNote, knownPartsSharesNote, netLineName } from '../band/stacks';
import { breakAxisScale, referenceMarkerKey, stepFitsAxisBreak } from '../band/ticks';
import { compactValueLabelFont, compactValueTextSize, groupedValueLabelPolicy, INSIDE_MIN_H, segmentTooShort } from '../band/labels';
import { partialNamedOnValues, textFor } from './domain';
import { labelOn } from '../labelOn';
import type { BarRowFeatures } from './rows';
import { valueFitOf } from '../../grid/valueFit';
import { bandSteps, type BarArea, type BarDomain, CAGR_INSET_ROOM, CAGR_ROOM, cagrInset, CAT_BAND_GAP, CAT_MAX_LINES, COMPACT_MIN_BAR, COMPACT_NAME_GAP, compactBand, CUT_NOTES, EXACT_DOMAIN, fixedBarRow, isNarrowLiveBar, LABEL_GAP, LEFT_ROOM, LIVE_NAME_ROW_GAP, NAME_TRACK, NO_NAME_COLUMN, PLAIN_FORM, RIGHT_ROOM, rowNameSeats, TOTAL_TRACK } from './model';
import type { BarLegendPaints } from './paints';
import { signPaint } from '../band/sign';
import { keyLook } from '../band/keyLook';
import { referenceLabelTexts, SHARE_ROW_SWATCH, stackTotalText } from './labels';
import { textScaleOf } from '../../typeFloors';
import { caveatNote, disclosureNote, disclosuresShown } from '../../notes';
import { HARD_MINIMUM, NARROW_FORM } from '../../sizing';
import { maxOf, pushAll } from '../../arrays';

/** Whether a drawn range brings its key, as on column. A grid panel leaves it to the grid. */
export function rangeKeyed({ options, cats, dataSeries, plotRange }: BarDomain): boolean {
  return options.legend !== 'none' && !(PLAIN_FORM in options) && panelTypeClass(options) === undefined &&
    dataSeries.some((s, si) => cats.some((_, ci) => s.cells[ci]!.v !== null && plotRange(ci, si) !== undefined));
}

function buildLegend(domain: BarDomain, paints: BarLegendPaints, warnings: LintWarning[]): FrameInput['legend'] {
  const { options, cats, dataSeries, refSeries, referenceStyle, uniformScenario } = domain;
  // The sign colour is an encoding, so it brings its own legend, and dropping
  // that legend is disclosed, as on column.
  const signColor = options.signColor === true;
  // A drawn reference (a PY tick, a plan dot) is an encoding too: it brings its key, in its shape.
  // A grid panel leaves its key to the grid legend, which collects it.
  const referenceDrawn = domain.variant !== 'stacked100' && panelTypeClass(options) === undefined &&
    refSeries.some((s) => s.cells.some((cell) => cell.v !== null));
  if ((signColor || referenceDrawn) && options.legend === 'none') {
    warnings.push({
      code: 'legend-suppressed-encoding',
      severity: 'warn',
      message: `legend: 'none' suppressed the only key naming this exhibit's encodings (${signColor ? 'sign colour' : 'the reference mark'}), so the reader is left to infer them`,
      suggest: `drop legend: 'none', or drop ${signColor ? 'signColor' : 'the reference series'}`,
    });
  }
  // The net line's ticks stand one per row with no line to label at an end: the key names them.
  const netLineKeyed = domain.netLineOn && panelTypeClass(options) === undefined;
  // A tolerance band says nothing about itself: the key names it and prints its bounds. A grid panel keeps the bounds in the band.
  const toleranceKeys = panelTypeClass(options) === undefined ? toleranceLegendKeys(domain.passAnns, domain.meanValue, cats.map((c) => c.id), barPassText(domain)) : [];
  const partialHatch = cats.filter((cat, ci) => cat.partial && dataSeries.some((s) => {
    const cell = s.cells[ci]!;
    if (cell.v === null) return false;
    const { pattern, outline } = paints.scenario(s, cat.id, cell.meta);
    return partialPattern(cat, pattern, outline) !== pattern;
  }));
  const earlierHatch = panelTypeClass(options) === undefined && hasEarlierPartialHatch(partialHatch, domain.running);
  const rangeKey = rangeKeyed(domain);
  const position = options.legend ?? (signColor || referenceDrawn || netLineKeyed || rangeKey || toleranceKeys.length > 0 ? 'top' : undefined);
  const l = earlierHatch && (position === undefined || position === 'auto') ? 'top' : position;
  if (!l || l === 'none' || l === 'auto') return undefined;
  const legendOptions: LegendOptions = normalizeLegendOption(l);
  // A sign-coloured series gets the two keys it paints, each naming its polarity in words.
  const seriesItems: LegendItemInput[] = signColor
    ? dataSeries.flatMap((s) => [true, false].map((above) => ({
        id: `${s.id}:${above ? 'above' : 'below'}`,
        label: stringFields(above ? options.strings!.aboveZero! : options.strings!.belowZero!, { series: s.label, meaning: above === (s.direction !== 'lowerIsBetter') ? options.strings!.better! : options.strings!.worse! }),
        paint: signPaint(s, above ? 1 : -1, options.colorblindSafe),
      })))
    : domain.keySeries.map((s, place) => {
        // A series a reader hid keeps its entry, as a hollow box.
        if (dataSeries[s.lastVisibleIndex ?? place] !== s) return hiddenKey(s.id, s.label, place);
        const own: ReturnType<BarLegendPaints['scenario']> = uniformScenario.size > 0 ? { paint: paints.identity(s) } : paints.scenario(s, '', null);
        // A running period has its own key, so its hatch is left out.
        const looks = s.cells.flatMap((cell, ci) => (cell.v === null ? [] : [paints.cell(s, { ...cats[ci]!, partial: undefined }, cell.meta, cell.v)]));
        return { id: s.id, label: s.label, paint: own.paint, pattern: own.pattern, ...keyLook(looks, (paint) => paints.css(paint), own.paint) };
      });
  /**
   * Every pattern the CELLS will paint. The series keys above call
   * `barPaint(s, '', null)` — no category, no cell meta — so a per-cell
   * `scenario: 'FC'` is invisible to them, and `uniformScenario`
   * drops the pattern outright because the series identity is what the key
   * must carry. Both are right for the SERIES key and both leave the hatch
   * unnamed, so the scenario gets a key of its own, from the same predicate
   * the marks use over the same cells the emit guards admit (non-null, in
   * both the grouped and the stacked branch).
   */
  const paintedCellPatterns = dataSeries.flatMap((s) =>
    s.cells.flatMap((cell, ci) =>
      cell.v === null ? [] : [paints.scenario(s, cats[ci]?.id ?? '', cell.meta).pattern],
    ),
  );
  // A plan row drawn in its series fills with a heavy ink outline (a
  // uniform PL row) is the plan notation too, keyed in that treatment.
  const planOutlined = dataSeries.some((s) => s.cells.some((cell, ci) =>
    cell.v !== null && paints.scenario(s, cats[ci]?.id ?? '', cell.meta).outline === true));
  // A key row that only a band or a range brought does not repeat the name of the one series.
  const seriesKeyed = (options.legend !== undefined && options.legend !== 'auto') || signColor || referenceDrawn || netLineKeyed || domain.keySeries.length > 1;
  let items: LegendItemInput[] = [
    ...(seriesKeyed ? seriesItems : []),
    // In the subtitle's order, AC PY PL FC: the plan row before the forecast hatch.
    ...(domain.variant !== 'stacked100'
      ? refSeries.map((s) => ({
          id: s.id,
          label: s.label,
          paint: paints.reference(),
          // The key draws the reference as the bar crosses it: a vertical tick, a dashed rule, a ringed dot.
          key: referenceStyle === 'tick' ? ('tick' as const) : ('line' as const),
          ...(referenceStyle === 'line' ? { dash: dashToken(domain.theme, 'dotted'), lineCap: 'round' as const, width: strokeToken(domain.theme, 'rule') } : {}),
          ...(referenceStyle === 'tick' ? { width: domain.referenceTick.width } : {}),
          ...(referenceStyle === 'marker' ? referenceMarkerKey(domain.theme, paints.reference()) : {}),
        }))
      : []),
    ...(domain.netLineOn ? [{
      id: '__netLine',
      label: netLineName(dataSeries, domain.netLineSeries, domain.stacks, options.strings),
      paint: { token: 'markInk' } as const,
      key: 'tick' as const,
      width: strokeToken(domain.theme, 'data'),
    }] : []),
    ...(planOutlined ? [{ id: '__scenarioPLRow', label: options.strings!.plan!, paint: { token: 'background' } as const, stroke: { token: 'ink' } as const, width: domain.theme.pattern.outlineStrokeWidth }] : []),
    ...scenarioLegendKeys({
      markPatterns: paintedCellPatterns,
      keyPatterns: seriesKeyed ? seriesItems.map((item) => item.pattern) : [],
      paint: { token: 'neutralMark' }, strings: domain.options.strings,
    }),
    ...partialLegendKeys(partialHatch, options.strings, domain.running, partialNamedOnValues(domain), cats),
    ...toleranceKeys,
    // An interval whisker is keyed in its shape.
    ...(rangeKey ? [{ id: '__range', label: options.strings!.range!, paint: { token: 'ink' } as const, key: 'whisker' as const, width: strokeToken(domain.theme, 'rule') }] : []),
  ];
  /**
   * Two keys a reader cannot tell apart are one key that wasted the width of
   * two. `likert` reaches this legend through `layoutBar` with its split
   * neutral emitted as TWO series — one response option, two segments
   * meeting at the centre line — so a five-point scale printed six keys, two
   * of them the same grey under the same name. Collapsing on rendered
   * appearance AND label leaves palette-exhausted same-colour series (which
   * carry different names) untouched.
   */
  const deduped = dedupeLegendKeys(items, (item) => paints.css(item.paint, item.pattern));
  items = deduped.items;
  if (legendOptions.order) {
    const rank = new Map(legendOptions.order.map((id, i) => [id, i]));
    items = [...items].sort(
      (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  return { options: legendOptions, items };
}

/** The number format and the words of the annotation pass. A tolerance band's key prints its bounds in them. */
export function barPassText(domain: Pick<BarDomain, 'options' | 'valueSpec'>) {
  return { format: domain.options.format, locale: domain.options.locale?.language, levelSpec: domain.valueSpec.spec, strings: domain.options.strings };
}

/** A printed total that misses a part names it under the chart, as on column. Without totals the note stays in the notes list. */
function incompleteStacksNote({ options, variant, cats, incompleteRows, dataSeries, grandTotalsOn }: BarDomain): string[] {
  if (variant !== 'stacked' || incompleteRows.size === 0) return [];
  if (grandTotalsOn && authoredStrings(options)?.incompleteStacks === undefined) return knownPartsNote(cats, incompleteRows, dataSeries, (s, ci) => s.cells[ci]!.v, options);
  return [(grandTotalsOn ? caveatNote : disclosureNote)(stringFields(options.strings!.incompleteStacks!, {
    categories: cappedItems(cats.filter(c => incompleteRows.has(c.id)).map(c => c.label ?? c.id), options).join(', '),
  }))];
}

/** The frame (title, subtitle, legend, source measured FIRST); claims into its own index. */
export function solveBarFrame(domain: BarDomain, paints: BarLegendPaints, warnings: LintWarning[]): { frame: FrameResult; claims: OccupiedIndex } {
  const { options, theme, size, measure, cats } = domain;
  const claims = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }, 'short-label-pass');
  const legend = buildLegend(domain, paints, warnings);
  const frame = solveFrame(
    {
      size,
      margin: { ...canvasMargin(theme, size.width), ...options.margin },
      ...frameTextOptions(shareUnitOptions('bar', options)),
      footnotes: [...partialFootnotes(cats, options.strings, domain.running, legend?.items.some(item => item.id === RUNNING_PERIOD_LEGEND_ID) || partialNamedOnValues(domain)),
        ...incompleteStacksNote(domain),
        ...(domain.variant === 'stacked100' ? knownPartsSharesNote(cats, domain.incompleteRows, options) : []),
        ...authoredNotes(options), ...((options as { [CUT_NOTES]?: string[] })[CUT_NOTES] ?? []), ...domain.shareNotes],
      legend,
      theme,
      measure,
    },
    claims,
  );
  return { frame, claims };
}

/** The least a standard bar reserves above its value-axis row in the plot band: its top annotation strip (barPlotArea). */
const MIN_ANNOTATION_STRIP = 8;
/** The smallest plot the frame hands a chart (plotHeightAfter). */
const MIN_PLOT_BAND = 10;

/**
 * A lower bound on the height a standard bar takes above and below its rows, from the frame alone: the
 * title, subtitle, source and authored notes, with no key and none of the bar's own notes. Those can
 * only add height, so the bar's real chrome is never below this. It costs one frame, not a bar layout.
 */
export function barChromeFloor(options: BarOptions): number {
  const size = resolveSize(options.size);
  const theme = themeForWidth(resolveTheme(options.theme), size.width);
  const frame = solveFrame({
    size,
    margin: { ...canvasMargin(theme, size.width), ...options.margin },
    ...frameTextOptions(shareUnitOptions('bar', options)),
    [COLLECT_IDENTITIES]: undefined,
    footnotes: authoredNotes(options),
    theme,
    measure: options.measure ?? defaultMeasurer,
  }, createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }));
  return size.height - Math.max(MIN_PLOT_BAND, frame.plot.h - MIN_ANNOTATION_STRIP);
}

/** The widest outside-end label on each side, measured BEFORE the scale so the headroom fits them. */
function outsideLabelWidths(domain: BarDomain, labelFont: FontSpec, strongFont: FontSpec): { maxPosW: number; maxNegW: number } {
  const { options, measure, variant, cats, dataSeries } = domain;
  let maxPosW = 0;
  let maxNegW = 0;
  if (variant === 'grouped' && labelOn(options, 'point')) {
    // Measured as drawn (pointFont, bar/labels.ts): the label face, in the emphasis weight when several series share a row or the value is highlighted.
    const boldFont: FontSpec = { ...labelFont, weight: strongFont.weight };
    cats.forEach((cat, ci) => {
      dataSeries.forEach((s) => {
        const cell = s.cells[ci]!;
        if (cell.v === null) return;
        const text = textFor(domain, cell.v, cell, undefined, s, cat);
        if (!text) return;
        const w = measure(text, dataSeries.length > 1 || domain.highlights.has(cats[ci]!.id) || domain.highlights.has(s.id) ? boldFont : labelFont).width;
        if (cell.v >= 0) maxPosW = Math.max(maxPosW, w);
        else maxNegW = Math.max(maxNegW, w);
      });
    });
  }
  // A total the caller seats in a track of its own takes no room past the bars.
  if (domain.grandTotalsOn && (options as { [TOTAL_TRACK]?: boolean })[TOTAL_TRACK] !== true) {
    cats.forEach((_, ci) => {
      maxPosW = Math.max(maxPosW, measure(stackTotalText(domain, ci), strongFont).width);
    });
  }

  // A 100 % bar's share row (bar/labels.ts) takes the room past the
  // bar's end; shares under 8 % are the ones that land there.
  if (variant === 'stacked100' && labelOn(options, 'segment')) {
    const rowW = cats.map((_, ci) => dataSeries.reduce((w, s, si) => {
      const cell = s.cells[ci]!;
      const share = cell.v === null ? null : domain.shares[ci]?.[si];
      if (share == null || share <= 0 || share >= 8) return w;
      const text = textFor(domain, cell.v!, cell, share, s, cats[ci]!);
      return text ? w + measure(text, labelFont).width + SHARE_ROW_SWATCH + 6 : w;
    }, 0));
    maxPosW = Math.max(maxPosW, maxOf(rowW));
  }
  // A reference value prints after the bar's own value on its row (bar/labels.ts referenceLabels).
  if (variant !== 'stacked100' && labelOn(options, 'tick')) {
    const tickFont: FontSpec = { family: domain.theme.type.family, ...domain.theme.type.axis };
    const refW = Math.max(0, maxOf(domain.refSeries.flatMap((s) => s.cells.map((cell, ci) => {
      const { text, named } = cell.v === null ? { text: null } : referenceLabelTexts(domain, s, cell.v, ci);
      return text && named ? Math.max(measure(text, tickFont).width, measure(named, tickFont).width) : 0;
    }))));
    if (refW > 0) maxPosW += 10 + refW;
  }
  return { maxPosW, maxNegW };
}

/** The value-axis break, validated against every value the exhibit renders. */
function barAxisBreak(domain: BarDomain, dLo: number, dHi: number, warnings: LintWarning[]): LinearBreak | undefined {
  const requestedBreak = domain.options.valueAxis?.break;
  if (!requestedBreak) return undefined;
  const reason = breakStyleRefusal(requestedBreak) ?? invalidLinearBreakReason([dLo, dHi], requestedBreak, domain.rendered);
  if (reason) {
    const invalid = axisBreakInvalid('bar', reason);
    warnings.push(domain.keySeries === domain.dataSeries ? invalid : breakWhileHidden(invalid, requestedBreak));
    return undefined;
  }
  return { from: requestedBreak.from, to: requestedBreak.to };
}

/**
 * The plot rect (top annotation strip, left category band, bottom value
 * axis), the value scale with headroom so outside-end labels live inside the
 * plot, the row band, and the value-label policy.
 */
export function barPlotArea(domain: BarDomain, frame: FrameResult, warnings: LintWarning[], features: BarRowFeatures): BarArea {
  // The value-axis title takes the tick row where it fits there, and its own
  // row only when it does not. The row changes the plot's height, not its x.
  const shared: LintWarning[] = [];
  const area = barPlotAreaWith(domain, frame, shared, false, features);
  if (area) {
    pushAll(warnings, shared);
    return area;
  }
  return barPlotAreaWith(domain, frame, warnings, true, features)!;
}

function barPlotAreaWith(domain: BarDomain, frame: FrameResult, warnings: LintWarning[], titleRow: boolean, features: BarRowFeatures): BarArea | undefined {
  const { options, theme, size, measure, variant, cats, dataSeries } = domain;
  // The value extent. A tolerance band the axis would cut widens it below (axisOf).
  let { lo, hi } = domain;
  const plot0 = frame.plot;
  const tickFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const normalLabelFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  const compactRows = domain.incompleteRows.size > 0 && options.mode === 'compact' && (options as { [HARD_MINIMUM]?: boolean })[HARD_MINIMUM];
  const labelFont = compactRows ? compactValueLabelFont(normalLabelFont, theme.type.footnote, options.target, textScaleOf(options)) : normalLabelFont;
  const strongFont: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  const { maxPosW, maxNegW } = outsideLabelWidths(domain, labelFont, strongFont);
  const noNameColumn = (options as { [NO_NAME_COLUMN]?: boolean })[NO_NAME_COLUMN] === true;
  const nameColumn = !noNameColumn && labelOn(options, 'category');
  const namesAbove = nameColumn && features.intervals !== undefined && isNarrowLiveBar(options, size.width, theme) &&
    !frame.legend?.items.length && domain.passAnns.length === 0 && cats.every(cat => cat.group === undefined);
  const nameTrack = options.columnOverrides !== undefined && features.nameTrack
    ? features.nameTrack(options, nameColumn, plot0.w, warnings) : (options as { [NAME_TRACK]?: number })[NAME_TRACK];
  const capW = nameTrack ?? (namesAbove ? plot0.w : Math.max(24, plot0.w * 0.28));
  const categoryTitle = planCategoryTitle(options, tickFont, measure, plot0.w, warnings);
  // A target line or band from the shared pass seats its name and bounds above the plot as a local line does.
  // Before a height refusal (NARROW_FORM) a band gives that row up.
  const bandRow = !(options as { [NARROW_FORM]?: true })[NARROW_FORM];
  const annPad = (domain.localAnns.length > 0 || domain.passAnns.some((ann) => valueLineHasTargetExtras(ann) || (bandRow && ann.kind === 'band' && (ann.style === 'corridor' || ann.style === 'tolerance'))) ? 26 : 8)
    + (categoryTitle?.bandHeight ?? 0);
  // The title of a drawn value axis sits in its tick row, or under it (barPlotArea).
  const axisTitle = options.valueAxis?.show && axisTitleAllowed(options.labels)
    ? planValueAxisTitle(valueAxisTitleText(theme, options.axisTitles?.primary, options,
      valueAxisUnit(options.unit, dataSeries, variant === 'stacked100')), theme, measure, plot0.w)
    : undefined;
  const tickRowH = measure('0', tickFont).height;
  const axisH = options.valueAxis?.show ? tickRowH + 8 + (axisTitle && titleRow ? axisTitle.height + 2 : 0) : 0;
  const availH = plotHeightAfter(frame, size.height, plot0.h - annPad - axisH);
  const lineH = tickFont.size * 1.2;
  // A fixed bar row sizes the names to its pitch, not to the canvas.
  const gapAfter = cats.map((cat, i) => categoryGapAfter(cat, cats[i + 1]));
  const steps = bandSteps(cats.length, gapAfter);
  const stepEst = theme.space.barRow?.pitch ?? availH / cats.length;
  // The step the sizing keeps per row: the authored gaps take steps of their own, so an extra name line must fit what is left to a row.
  const rowStep = theme.space.barRow?.pitch ?? availH / steps;
  // As many name lines as the row step holds, up to CAT_MAX_LINES, so a long name wraps before it is cut.
  const catMaxLines = namesAbove ? 1 : Math.max(1, Math.min(CAT_MAX_LINES, Math.floor((stepEst - 4) / lineH)));
  const authored = authoredFootnoteCount(options);
  // A 100% bar that misses a part says so on its name where the note naming it does not print: its shares are of the known parts.
  const incompleteWord = options.strings!.incomplete!;
  const partialName = !disclosuresShown(options) && domain.incompleteRows.size > 0;
  // A running period no key names says "to date" on its name, as on a column chart's axis.
  const toDate = partialAxisWords(options.strings, options, frame.legend?.items.some(item => item.id === RUNNING_PERIOD_LEGEND_ID) || partialNamedOnValues(domain));
  const named = (rows: typeof cats) => rows.map((cat) => {
    const label = namesAbove ? cat.label.replace(/\s*\r?\n\s*/g, ' ') : cat.label;
    if (partialName && domain.incompleteRows.has(cat.id) && variant === 'stacked100' && cat.total100 === undefined) return { ...cat, label: `${label} ${incompleteWord}`, suffix: incompleteWord };
    if (toDate !== undefined && domain.running.has(cat.id) && !saysToDate(label ?? cat.id, toDate)) return { ...cat, label: `${label ?? cat.id} ${toDate}`, suffix: toDate };
    return label === cat.label ? cat : { ...cat, label };
  });
  const band0 = (rows: typeof cats, refs: { count: number; warnings: LintWarning[] }) => rowLabelBand(named(rows), tickFont, capW, catMaxLines, lineH, measure, {
    wider: nameTrack ?? (namesAbove ? undefined : gutterBudget(24, plot0.w)), tightLines: namesAbove ? 1 : Math.floor((rowStep - 4) / lineH),
    target: options.target, textScale: textScaleOf(options), typeRole: 'axis',
    shrink: stepDownFont(theme, tickFont, 'axis', options.target, textScaleOf(options)),
    footnoteRefs: refs,
  });
  // The caller draws the names elsewhere: nothing fits them here, unless a reference mark on a name would warn.
  const unfitted = noNameColumn && cats.every((cat) => cat.footnote === undefined);
  let { labels: catLines, width: catBandW } = unfitted
    ? { labels: cats.map((): ReturnType<typeof band0>['labels'][number] => ({ lines: [], w: 0, h: 0, font: tickFont })), width: 0 }
    : band0(cats, { count: authored, warnings });
  // The caller draws the names elsewhere: no column, no gap, no cut and no row height for them.
  if (noNameColumn) {
    catLines = catLines.map((label) => ({ ...label, h: 0 }));
    catBandW = 0;
  }
  // A name the band cuts takes the next note number after the author's
  // and prints whole in the notes (a grid panel leaves that to its grid).
  const cut = panelTypeClass(options) === undefined && !noNameColumn
    ? cats.flatMap((cat, i) => (catLines[i]!.title !== undefined && cat.footnote === undefined ? [i] : []))
    : [];
  // A cut name carries the mark only where its note prints (notes.show lists 'disclosure');
  // else it keeps its ellipsis and the full name stays in the notes list.
  const marked = disclosuresShown(options);
  const cutNotes = cut.map((i, k) => disclosureNote(`${marked ? `${authored + k + 1}) ` : ''}${cats[i]!.label ?? cats[i]!.id}.`));
  if (cut.length > 0) {
    if (marked) {
      ({ labels: catLines, width: catBandW } = band0(cats.map((cat, i) => (cut.includes(i) ? { ...cat, footnote: authored + cut.indexOf(i) + 1 } : cat)), { count: authored + cut.length, warnings: [] }));
    }
    warnings.push(categoryCutLint(cut.map((i) => cats[i]!.label ?? cats[i]!.id), true, namesAbove ? 'above the bars' : 'in the row-name column'));
  }
  if (nameTrack !== undefined) catBandW = nameTrack;
  // A horizontal segment has no seat for its value outside it (band/labels.ts),
  // so a bar that carries segment labels is at least their line box thick,
  // over the 14 px inside floor: a fixed row grows to it, and the natural row step
  // (segmentStep, read by the sizing) grows until the band's share of it does.
  // On a target the bar's natural thickness is the label's font size plus
  // 8 px, 4 px of air above and below. A pinned height keeps the line box as its floor.
  const segmentFloor = variant !== 'grouped' && labelOn(options, 'segment')
    ? Math.ceil(Math.max(INSIDE_MIN_H, measure('0', labelFont).height))
    : 0;
  const segmentBar = segmentFloor > 0 ? Math.max(segmentFloor, labelFont.size + 8) : segmentFloor;
  // An authored row (space.barRow) keeps the line box as its floor, as before.
  const heights = catLines.map((label) => label.h);
  const seats = namesAbove ? heights : rowNameSeats(options, catLines, availH / steps);
  const fixedRow = theme.space.barRow && options.bandFraction !== undefined && features.fixedRow
    ? features.fixedRow(theme.space.barRow.pitch, seats, segmentFloor, options.bandFraction) : fixedBarRow(theme, seats, segmentFloor);
  const nameBlock = namesAbove ? Math.max(0, maxOf(heights)) : 0;
  const nameSpace = namesAbove ? nameBlock + COMPACT_NAME_GAP + LIVE_NAME_ROW_GAP : 0;
  const fixedRowsH = fixedRow ? (fixedRow.step + nameSpace) * steps : undefined;
  const inset = cagrInset(domain) && domain.passAnns.some((a) => a.kind === 'cagr');
  const nameWidth = namesAbove ? 0 : catBandW;
  const nameGap = noNameColumn || namesAbove ? 0 : CAT_BAND_GAP;
  const leftRoom = (options as { [LEFT_ROOM]?: number })[LEFT_ROOM] ?? 0;
  const fit = valueFitOf(options);
  const fitLeft = fit?.left ?? 0;
  const trim = fitLeft + (fit?.right ?? 0);
  const plotW = plot0.w - nameWidth - nameGap - leftRoom - trim - ((options as { [RIGHT_ROOM]?: number })[RIGHT_ROOM] ?? (domain.passAnns.some((a) => a.kind === 'cagr') ? (inset ? CAGR_INSET_ROOM : CAGR_ROOM) : 0));
  const rawBandPad = (options as { [BAND_PAD]?: number })[BAND_PAD] ?? 0;
  const bandPad = rawBandPad > 0 ? Math.max(0, Math.min(rawBandPad, Math.floor(availH - 10))) : 0;
  const plot: Rect = {
    x: plot0.x + nameWidth + nameGap + leftRoom + fitLeft,
    y: plot0.y + annPad + bandPad,
    w: Math.max(10, plotW),
    // Fixed rows never stretch; a shorter canvas (a grid panel) packs them.
    h: fixedRowsH === undefined ? availH - bandPad : Math.min(availH - bandPad, fixedRowsH),
  };
  const groupedH = variant === 'grouped' && labelOn(options, 'point')
    ? dataSeries.length * measure('0', labelFont).height + Math.max(0, dataSeries.length - 1) * 4 : 0;
  const share = options.bandFraction ?? fixedRow?.fraction ?? 0.7;
  // Before a height refusal (NARROW_FORM) the gap between the rows closes, as little as the labelled bars need, to a tenth of the row.
  const tightest = (options as { [NARROW_FORM]?: true })[NARROW_FORM] && options.bandFraction === undefined && !fixedRow && !namesAbove ? 0.9 : share;
  const bandFraction = Math.min(tightest, Math.max(share, Math.max(segmentFloor, groupedH) * steps / plot.h));
  const band = namesAbove ? compactBand(cats.length, plot, nameBlock, (fixedRow?.step ?? plot.h / steps) * bandFraction, LIVE_NAME_ROW_GAP, gapAfter, true)
    : bandScale(cats.length, [plot.y, plot.y + plot.h], {
    paddingInner: 1 - bandFraction, paddingOuter: (1 - bandFraction) / 2, gapAfter,
  });
  const groups = nameColumn && cats.some(cat => cat.group !== undefined)
    && catLines.every(label => label.title === undefined) && plotW - 10 >= CAT_BAND_GAP + measure('…', tickFont).width
    ? barGroupColumn(cats, band, catLines[0]?.font ?? tickFont, measure, {
      cap: capW, wider: nameTrack ?? gutterBudget(24, plot0.w), spare: plotW - 10, gap: CAT_BAND_GAP, x: plot0.x,
    }) : undefined;
  const categoryX = plot0.x + (groups?.width ?? 0);
  if (groups) {
    plot.x += groups.width;
    plot.w -= groups.width;
  }
  // A theme's outside labels on grouped bars that cross zero
  // put the negative values right of the zero line, so the negative side
  // reserves room for its bars only. With no value axis drawn, the domain is
  // the extent plus the label room, not snapped to round ticks nobody sees.
  const outsideOnly = theme.marks?.barLabels === 'outside' && variant === 'grouped';
  const negativeLabelsAcross = outsideOnly && lo < 0 && hi > 0 && domain.localAnns.length === 0;
  // A 100 % bar with no axis and nothing printed past its end runs exactly to
  // 100 %, so the bars fill the plot.
  const fullBars = variant === 'stacked100' && maxPosW === 0 && lo >= 0 && !options.valueAxis?.show &&
    // The 100% mark ends with the bars, unless its text is set past them or a share too wide for its part prints there.
    domain.localAnns.every((ann) => ann.kind === 'indicator100' && ann.side !== 'right') && domain.passAnns.length === 0 &&
    !(domain.localAnns.length > 0 && labelOn(options, 'segment') && cats.some((cat, ci) => dataSeries.some((s, si) => {
      const cell = s.cells[ci]!;
      const share = domain.shares[ci]?.[si] ?? 0;
      const text = share > 0 ? textFor(domain, cell.v!, cell, share, s, cat) : null;
      return text && segmentTooShort('smart', plot.w * share / 100, measure(text, labelFont).width, undefined);
    }))) &&
    // An authored label on a zero part prints in the share row past the bar's end.
    !dataSeries.some((s) => s.cells.some((cell) => cell.v === 0 && typeof cell.meta?.label === 'string'));
  const callerExact = (options as { [EXACT_DOMAIN]?: boolean })[EXACT_DOMAIN] === true && !options.valueAxis?.show;
  const exactDomain = (outsideOnly && !options.valueAxis?.show) || callerExact;
  const fP = Math.min(0.35, (Math.max(maxPosW, negativeLabelsAcross ? maxNegW : 0) + LABEL_GAP + 8) / plot.w);
  const axisOf = (lo: number, hi: number) => {
    // The panels of a shared scale span one domain, so their label rooms are one too.
    if (fit?.domain) {
      const said: LintWarning[] = [];
      return { nice: fit.domain, stepped: applyTickStep(fit.domain, shownTickStep(options.valueAxis?.tickStep, options.valueAxis?.show === true, said), said, true), said };
    }
    // An exact domain keeps no room left of the bars for labels that are not there.
    const fN = lo < 0 && !negativeLabelsAcross && !(callerExact && maxNegW === 0) ? Math.min(0.35, (maxNegW + LABEL_GAP + 8) / plot.w) : 0;
    const span = hi - lo || 1;
    const denom = Math.max(0.3, 1 - fP - fN);
    const hiExt = hi + (span * fP) / denom;
    const loExt = lo < 0 ? lo - (span * fN) / denom : 0;
    // The fP/fN reserves are occupied by outside-end labels, so the waste bound
    // measures snap overshoot beyond that intent, not beyond the raw data
    // (the domain-economy invariant).
    const nice: [number, number] = fullBars ? [0, hi || 100] : exactDomain ? [loExt, hiExt || 1] : niceDomain(loExt, hiExt || 1, 5, {
      dataExtent: [loExt, hiExt || 1],
      maxWasteFraction: 0.15,
    });
    const said: LintWarning[] = [];
    const stepped = applyTickStep(nice, shownTickStep(options.valueAxis?.tickStep, options.valueAxis?.show === true, said), said);
    return { nice, stepped, said, fN };
  };
  let axis = axisOf(lo, hi);
  const dataAxis = axis;
  // A tolerance band the axis shows in part is shown whole, as on dot: the axis grows to the band's
  // far bound. A band wholly off the axis stays off, and the pass says so (band-bounds-offscale).
  // A 100% axis ends at 100.
  const bands = variant === 'stacked100' ? [] : drawnToleranceBands(domain.passAnns, domain.meanValue, cats.map((c) => c.id));
  for (let round = 0; round < bands.length; round++) {
    const inside = (d: [number, number], band: { lo: number; hi: number }) => band.lo >= d[0] && band.hi <= d[1];
    const shown = axis.stepped.domain;
    const cut = bands.filter((band) => band.hi > shown[0] && band.lo < shown[1] && !(inside(axis.nice, band) && inside(shown, band)));
    if (cut.length === 0) break;
    lo = Math.min(lo, ...cut.map((band) => band.lo));
    hi = Math.max(hi, ...cut.map((band) => band.hi));
    axis = axisOf(lo, hi);
  }
  // An authored bound that held the data and cannot hold the band is reported, as for data.
  if (lo < domain.lo || hi > domain.hi) {
    const va = options.valueAxis;
    applyAxisBounds([lo, hi], [lo, hi], {
      ...(lo < domain.lo && va?.min === domain.lo ? { min: va.min } : {}),
      ...(hi > domain.hi && va?.max === domain.hi ? { max: va.max } : {}),
    }, warnings);
  }
  warnings.push(...axis.said);
  const { nice, stepped } = axis;
  let [dLo, dHi] = stepped.domain;
  let stepTicks = stepped.ticks;
  // A band that widened the axis does not make a break valid: the break must fit the axis of the bars and the targets.
  let activeBreak = axis !== dataAxis && !barAxisBreak(domain, dataAxis.stepped.domain[0], dataAxis.stepped.domain[1], warnings)
    ? undefined
    : barAxisBreak(domain, dLo, dHi, warnings);
  if (!stepFitsAxisBreak(stepTicks, activeBreak, options.valueAxis?.tickStep, warnings)) {
    [dLo, dHi] = nice;
    stepTicks = undefined;
    const checks: LintWarning[] = [];
    activeBreak = barAxisBreak(domain, dLo, dHi, checks);
    warnings.push(...checks.map(drawnWithoutBreak));
  }
  if (activeBreak && variant !== 'grouped' && stackBreakReversesOrder(brokenLinearScale([dLo, dHi], [plot.x, plot.x + plot.w], activeBreak), domain.stacks)) {
    warnings.push(axisBreakHeightOrderWarning());
    activeBreak = undefined;
  }
  const { fN } = axis;
  // The panels of a shared scale keep the end of that scale.
  if (activeBreak && !stepTicks && fN !== undefined && triesSeat(options)) {
    // The label room is a share of the whole plot, so of the drawn values it is a larger one.
    const room = [fN, fP].map((share) => share / Math.max(0.3, 1 - fP - fN)) as [number, number];
    [dLo, dHi] = brokenAxisEnds([dLo, dHi], [lo, hi, ...domain.rendered], activeBreak, room, options.valueAxis?.show === true, options.valueAxis, options.annotations ?? []);
  }
  const x = activeBreak
    ? brokenLinearScale([dLo, dHi], [plot.x, plot.x + plot.w], activeBreak)
    : linearScale([dLo, dHi], [plot.x, plot.x + plot.w]);
  const titleEnd = axisTitle && options.valueAxis?.show && !titleRow
    ? tickRowTitleEnd(axisTitle, { scale: stepTicks ? breakAxisScale(x, stepTicks) : x, ...(activeBreak ? {} : { ticks: stepTicks }), plot, orient: 'x', gridlines: false, ...domain.axisFmt, theme, measure, canvasWidth: size.width, labelEnd: size.width - labelEdgeAir(theme, options, size.width, 0) }, plot0.x)
    : undefined;
  if (axisTitle && options.valueAxis?.show && !titleRow && titleEnd === undefined) return undefined;
  // Value labels on bars thinner than a label line step down one
  // role for the whole chart, so neighbouring rows do not fight over slots.
  // When grouped bars are thinner than even a compact label, only the first
  // series carries value labels; the rest read from the axis. One decision
  // for the chart, announced once, instead of a scatter of survivors.
  const compactLabelFont = compactValueLabelFont(labelFont, theme.type.footnote, options.target, textScaleOf(options));
  const groupSlots = groupedOffsets(band.bandwidth, dataSeries.length);
  const policy = groupedValueLabelPolicy('horizontal', groupSlots[0]?.size ?? band.bandwidth, dataSeries.length, [], labelFont.size, compactLabelFont.size);
  const thinBars = variant === 'grouped' && policy.firstSeriesOnly;
  const compact = variant === 'grouped' && policy.compact;
  if (thinBars && labelOn(options, 'point')) {
    warnings.push({
      code: 'value-labels-first-series-only',
      severity: 'info',
      message: `bars are ${(groupSlots[0]?.size ?? 0).toFixed(1)}px thick, thinner than a value label; only '${dataSeries[0]!.label ?? dataSeries[0]!.id}' carries value labels${domain.highlights.size > 0 ? ', plus the highlighted values where they fit' : ''}`,
      suggest: 'give the chart more height, or fewer categories, to label every series',
    });
  }
  // An inset CAGR arm stands just right of the longest bar. When no axis is
  // drawn and every value prints inside its bar, nothing needs room past the
  // bar ends, so the domain stops at the longest value and the bars fill the
  // width up to the arm.
  let scale = x;
  if (inset && !fit?.domain && !options.valueAxis?.show && !activeBreak && lo >= 0 && hi > 0 && domain.refSeries.length === 0 && bands.every((b) => b.hi <= hi)) {
    const exact = linearScale([0, hi], [plot.x, plot.x + plot.w]);
    const thick = groupSlots[0]?.size ?? band.bandwidth;
    const valueFont: FontSpec = { ...(compact ? compactLabelFont : labelFont), weight: emphasisWeight(theme) };
    const inside = !labelOn(options, 'point') || dataSeries.every((s) => s.cells.every((cell, ci) => {
      if (cell.v === null) return true;
      const text = textFor(domain, cell.v, cell, undefined, s, cats[ci]);
      if (!text) return true;
      const measured = measure(text, valueFont);
      const size = compact ? compactValueTextSize('horizontal', measured, valueFont.size) : measured;
      return size.width + 10 <= exact(cell.v) - exact(0) && size.height + 2 <= thick;
    }));
      if (inside) scale = exact;
  }
  return {
    frame, tickFont, labelFont, strongFont,
    // Grouped value labels print in the emphasis weight, so a value inside a
    // bar end reads at a glance.
    pointFont: { ...(compact ? compactLabelFont : labelFont), ...(variant === 'grouped' && dataSeries.length > 1 ? { weight: emphasisWeight(theme) } : {}) }, compact, thinBars,
    availH, minWidth: size.width - plotW - trim + 10, capW, catLines, cutNotes, namesAbove, catBandW, categoryX, plot, axisTitle, activeBreak, stepTicks, x: scale, x0: scale(0), band, negativeLabelsAcross,
    ...(groups ? { groupLabels: groups.labels } : {}),
    ...(categoryTitle ? { categoryTitle: categoryTitle.request(plot0.x, plot0.y, 'start', groups?.width) } : {}),
    ...(axisTitle ? { axisTitleAt: { x: titleEnd ?? plot.x + plot.w, y: plot.y + plot.h + 6 + (titleRow ? tickRowH + 2 : 0) } } : {}),
    ...(fixedRowsH === undefined ? {} : { fixedRowsH }),
    segmentStep: Math.ceil(nameSpace + Math.max(segmentBar, groupedH) / share),
    segmentMinStep: namesAbove ? Math.ceil(nameSpace + Math.max(COMPACT_MIN_BAR, segmentFloor)) : Math.ceil(Math.max(segmentFloor, groupedH) / tightest),
  };
}
