import { bracketsOverColumns, percentLevels } from '../../annotatePass';
import { bandedCategoryStyle, categoryHeightLimit, withCategoryTitle } from '../../label/categoryRow';
import { chartString } from '../../strings/combo';
import { planLineStyle } from '../../planLineStyle';
import { BAND_PAD, namedLineText, VALUE_LINE_RESERVE } from '../../annotateParts';
import { defaultSetSpec, differenceExample, exampleSpec, formatterFromExample, formatWithSpec, parseFormatExample, percentChangeSpec, RULE_SET, sameUnit, specUnitKind, statisticFormatter } from '../../formatSpec';
import { resolveSubtitle } from '../../normalize/shared';
/**
 * Combo phase 1, second half: the paints, the frame (the legend is a
 * layout participant), the axis titles, the end-label gutters, the category
 * band and row, and the plot rect with its scales. The frame is solved here,
 * before the scales, because the plot rect comes out of it.
 */

import { measureValueAxisWidth, planCategoryTitle } from '../../axis';
import { bandedCrossesBetween } from '../../intervalTicks';
import { authoredDateTicks, longDayMonths, type dateTickRow } from '../../calendarLabels';
import { cleanDiff, cleanSum, type Rect } from '../../geometry';
import { authoredNotes, frameTextOptions, normalizeLegendOption, plotHeightAfter, recordFreedChrome, solveFrame, textCarriesUnit, type FrameWidthMeasurements, type FrameBand, type FrameInput, type FrameResult, type LegendItemInput, authoredFootnoteCount, noRowUnderPlot } from '../../frame';
import { notePlotFloor, PLOT_FLOOR_PX, sameContent } from '../../sizing';
import { DEFAULT_TARGET } from '../../target';
import { layoutStepKey } from '../../theme';
import { staticFrame } from '../../footer';
import { requestMemo } from '../../layoutPlan';
import { COLLECT_IDENTITIES } from '../../seriesIdentity';
import { CATEGORY_ROW_FROM_END, CATEGORY_ROW_VERTICAL, categoryRowTop, hangingLabelReserve, planCategoryRow, yieldToRotatedName } from '../../label/categoryRow';
import { staircaseDirection, staircaseOn, staircaseRoom, staircaseState } from '../../label/staircase';
import { segmentSeparationStroke } from '../../markVisibility';
import { scenarioLegendKeys } from '../../label/legendFidelity';
import { referenceMarkerKey } from '../band/ticks';
import { keyLook } from '../band/keyLook';
import { createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import { calendarLike, isDateNumericTickSequence, MONTH_START } from '../../label/tickRow';
import { hasEarlierPartialHatch, partialAxisWords, partialFootnotes, partialKeyForced, partialLegendKeys, partialPattern, RUNNING_PERIOD_LEGEND_ID, saysToDate, toDateFits } from '../../partialPeriod';
import { bandScale, linearScale } from '../../scale';
import { scenarioFillPattern } from '../../scenarioPairs';
import { knownPartsNote } from '../band/stacks';
import { defaultMeasurer, wrapText, type FontSpec } from '../../text';
import { defaultAnnotationId } from '../../types/annotations';
import {
  canvasMargin,
  effectiveFill,
  labelsOffKeepsNames,
  colorRolePaints,
  highlightRoles,
  stackApartPaint,
  stepsAccent,
  markRoleToken,
  mutedMarkPaint,
  paintColor,
  panelTypeClass,
  hatchGroundPaint,
  seriesPaint as themeSeriesPaint,
  emphasisWeight,
  strokeToken,
  dashToken,
  recedingSeriesId,
  seriesTextPaint,
  secondaryFont,
  textSides,
} from '../../theme';
import type { Id } from '../../types/cell';
import type { MarkerShape } from '../../types/data';
import { MARKER_MAX_CATS } from '../line/shared';
import type { ComboOptions, LabelContent, LabelKind, LegendOptions } from '../../types/options';
import type { LintWarning, Paint, ShownTexts } from '../../types/scene';
import { planComboAxisTitles } from './axisTitles';
import { comboValueLabels, endpointGutters, drawsShares, INSIDE_ENDPOINT_IDS, insideEndpointGutters, prepareComboEndpointTexts, type EndpointGutters } from './endpoints';
import type { ForecastBoundary } from '../line/forecast';
import { MARKER_R, type ComboArea, type ComboDomain, type ComboEnv, type ComboPaints, type GrowthItem, type NormSer, type NormVal } from './model';
import { formatShare, PERCENTAGE_POINTS } from '../../format';
import { comboBandFraction, OWN_NETS, secondaryPrimaryRange } from './domain';
import { valueShareLines } from '../band/labels';
import { categoryLabelsAndMarks, withCategoryNoteNames } from '../../footnoteMark';
import { anomalyLegendItems, anomalyRuleLines, anomalyRuleReserve, columnCorridorPaint } from '../column/anomaly';
import { TICK_LABEL_RESERVE } from '../column/model';
import { engineNoteMeta, disclosureNote, disclosuresShown } from '../../notes';
import { maxOf, minOf, pushAll } from '../../arrays';
import { categoryGapsOf, categoryInsetOf, insetRange, sharedNamesOf } from '../../grid/categoryInset';
import { fixedHeightCanvas } from '../../rowCanvas';
import { triesSeat } from '../band/seatTrial';
import { saysPercent } from '../../stackAdds';
import { inLegendOrder } from '../../legendOrder';

/** Clear air between the plot's right edge and the right-hand tick column. */
const RIGHT_TICK_GAP = 8;
/** Air between the right tick labels and the growth statement. */
const GROWTH_GAP = 12;
/** Canvas width under which the growth statements leave the plot's side for a note line. */
const GROWTH_NOTE_BELOW = 600;
/** The widest share of the canvas a one-line growth statement ("+128% Units sold") may take; a longer one breaks the name under the figure. */
const GROWTH_ONE_LINE_SHARE = 0.2;
/** The widest share of the canvas the statements of percent columns may take beside the plot; wider ones go to the note line. */
const GROWTH_PARTS_SHARE = 1 / 3;
/** Internal, on a second run: the statements of percent columns are taller than the plot, so the note line takes them. */
export const GROWTH_IN_NOTE = Symbol('boardplot.growthInNote');

/**
 * Each series' growth from its first to its last value, the line's first, the columns' as their stack total, or each column's own where
 * the parts do not add (percents of different wholes). Percent levels change in
 * percentage points, unless `dualAxis.growth` asks for the percent change or both. A first value that is not positive states no rate. The growth runs between complete categories and names its span
 * where that does not reach both axis ends.
 */
export function growthItems(domain: ComboDomain): GrowthItem[] {
  const { cats, columns, lines, stackTotals, anyByCat, incompleteCats, options } = domain;
  if (!domain.anatomy || !options.dualAxis?.growth) return [];
  const items: GrowthItem[] = [];
  const label = (ci: number): string => cats[ci]!.label ?? cats[ci]!.id;
  const add = (values: (number | null)[], name: string, seriesId: Id, axis: GrowthItem['axis'], percent: boolean, format?: string, part?: number): void => {
    const points = percent && options.dualAxis?.growth !== 'relative';
    const at = values.flatMap((v, ci) => (v !== null && cats[ci]!.partial !== true ? [ci] : []));
    if (at.length < 2) return;
    const a = at[0]!;
    const b = at[at.length - 1]!;
    const first = values[a]!;
    const last = values[b]!;
    if (!points && !(first > 0)) return;
    const rate = (last / first - 1) * 100;
    const change = points ? cleanDiff(last, first) : rate;
    // An authored percent format states its precision for the points too, as on a KPI card.
    const example = points && format && specUnitKind(parseFormatExample(format)) === 'percent'
      ? { ...exampleSpec(differenceExample(format), options.locale?.language), signed: true } : undefined;
    const ref = (ci: number): string => axis === 'primary' && columns.length > 1 && part === undefined ? `stack:total:${cats[ci]!.id}` : `${cats[ci]!.id}:${seriesId}`;
    const span = a === 0 && b === cats.length - 1 ? '' : `${label(a)}–${label(b)}`;
    const head = name.split(',')[0]!.trim();
    items.push({ seriesId, text: example ? formatWithSpec(change, example) : '', name: [name, span].filter(Boolean).join(', '), short: [head, span].filter(Boolean).join(', '),
      first, last, from: ref(a), to: ref(b), change, points, ...(points && first > 0 && options.dualAxis?.growth === 'both' ? { rate } : {}),
      // A part's statement is level with the middle of that part.
      ...(part === undefined ? {} : { level: columns.slice(0, part).reduce((sum, s) => sum + (s.vals[b]!.v ?? 0), last / 2) }), axis, ink: axis === 'secondary' ? 'ink' : 'inkMuted' });
  };
  const line = lines.find((s) => s.axis === 'secondary' && s.kind === 'line');
  // options.unit and options.format are those of the primary axis.
  if (line) add(line.vals.map((val) => val.v), line.label, line.id, 'secondary', percentLevels([line]), line.format);
  // Columns that print percents by their format alone do not add either. A column without a unit takes the percent of the others on its axis.
  // A name says percent only where no column has a unit: "Discount, % of sales" in $m is an amount, and "10% off" beside orders counts orders.
  const unitKnown = Boolean(options.unit) || columns.some((s) => s.unit);
  const percentColumns = columns.length > 1 && columns.some((s) => s.vals.some((val) => val.isPct) || saysPercent(s.unit || options.unit || '', unitKnown ? '' : s.label)
    || percentLevels([{ ...s, unit: s.unit || undefined }], options.format, options.unit || undefined));
  if (!domain.columnsAdd || percentColumns) columns.forEach((s, part) => add(s.vals.map((val) => val.v), s.label, s.id, 'primary', percentColumns, s.format ?? options.format, part));
  else if (columns.length > 0) add(cats.map((c, ci) => (anyByCat[ci] && !incompleteCats.has(c.id) ? stackTotals[c.id]! : null)), columns.length === 1 ? columns[0]!.label : '',
    columns[0]!.id, 'primary', percentLevels(columns, options.format, options.unit), (columns.length === 1 ? columns[0]!.format : undefined) ?? options.format);
  // The growth rates are changes in percent: one signed set. The changes in points are another.
  const rateSpec = percentChangeSpec(items.flatMap((item) => (item.points ? item.rate ?? [] : item.change)), options.locale?.language, '%');
  const pointSpec = percentChangeSpec(items.flatMap((item) => (item.points ? item.change : [])), options.locale?.language, PERCENTAGE_POINTS);
  for (const item of items) {
    item.text ||= formatWithSpec(item.change, item.points ? pointSpec : rateSpec);
    if (item.rate !== undefined) item.text += ` (${formatWithSpec(item.rate, rateSpec)})`;
  }
  return items;
}

/** The anatomy's growth statements: a column right of the line end, or one note line on a card narrower than GROWTH_NOTE_BELOW. */
function growthStatements(env: ComboEnv, domain: ComboDomain): {
  items: GrowthItem[]; font: FontSpec; reserve: number; inNote: boolean; oneLine: boolean; note?: string;
} {
  const { theme, measure, size } = env;
  const font: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  const items = growthItems(domain);
  const oneLineW = items.length > 0 ? GROWTH_GAP + maxOf(items.map((item) => measure(growthLine(item), font).width)) : 0;
  const oneLine = items.length > 0 && oneLineW <= size.width * GROWTH_ONE_LINE_SHARE;
  const reserve = items.length === 0 ? 0 : oneLine ? oneLineW
    : GROWTH_GAP + maxOf(items.flatMap((item) => [item.text, item.short].map((text) => (text ? measure(text, font).width : 0))));
  const inNote = items.length > 0 && (size.width < GROWTH_NOTE_BELOW || GROWTH_IN_NOTE in domain.options
    || (items.some((item) => item.level !== undefined) && reserve > size.width * GROWTH_PARTS_SHARE));
  if (!inNote) return { items, font, reserve, inNote, oneLine };
  const { cats } = domain;
  const spans = items.every((item) => !item.name.includes('–'));
  const period = spans && cats.length > 1 ? `, ${cats[0]!.label ?? cats[0]!.id}–${cats[cats.length - 1]!.label ?? cats[cats.length - 1]!.id}` : '';
  const note = `${items.map((item) => `${item.name} ${item.text}`.trim()).join(', ')}${period}.`;
  return { items, font, reserve, inNote, oneLine, note };
}

/** The one-line growth statement beside the plot: "+128% Units sold". */
export function growthLine(item: GrowthItem): string {
  return item.short ? `${item.text} ${item.short}` : item.text;
}

/**
 * The focus of each band down a stack relative to the top one: the stacked
 * area's ink ramp, 26 / 45 / 70 / 100 %, read from its light end.
 */
const STACK_RAMP = [1, 45 / 26, 70 / 26, 100 / 26];

/**
 * The tint of one stacked column series under `marks.comboColumnTint`: the lightest band is on top, so the line over the stack stays the
 * story, and the bands below step down the stacked-area ramp, capped at the full focus.
 */
function stackTint(tint: number, count: number, index: number): number {
  const fromTop = count - 1 - Math.max(0, index);
  if (fromTop <= 0) return tint;
  const alpha = Math.min(1, (1 - tint) * STACK_RAMP[Math.min(fromTop, STACK_RAMP.length - 1)]!);
  return Math.round((1 - alpha) * 100) / 100;
}

/** The lead line a theme draws in the ink (`marks.comboLine: 'ink'`): the first line series, with no authored paint, highlight, palette or PY. */
export function inkLeadLine(env: ComboEnv, s: NormSer, li: number): boolean {
  return env.theme.marks?.comboLine === 'ink' && li === 0 && s.kind === 'line' && !s.fill && !s.colorRole &&
    !env.highlights.has(s.id) && !env.palette && s.scenario !== 'PY';
}

/**
 * The marker a combo line draws, at every point (`full`, which the key shows) or only at a partial period (hollow), as a theme without
 * default markers and a line denser than line's cutoff do. An authored marker wins.
 */
export function comboLineMarkers(env: ComboEnv, domain: ComboDomain, s: NormSer): { shape: MarkerShape; anatomyDots: boolean; full: boolean } {
  const shape: MarkerShape = s.marker ?? (s.kind === 'line' ? 'circle' : 'none');
  const anatomyDots = domain.anatomy && s.marker === undefined && s.kind === 'line' && s.axis === 'secondary';
  const themeDrops = !anatomyDots && s.marker === undefined && (env.theme.marks?.lineMarkers === 'none' || domain.cats.length > MARKER_MAX_CATS);
  return { shape, anatomyDots, full: shape !== 'none' && !themeDrops };
}

export function comboPaints(env: ComboEnv, domain: ComboDomain): ComboPaints {
  const { theme, palette, highlights } = env;
  const { columns, cats } = domain;
  const css = (p: Paint): string => paintColor(theme, p);
  const columnTint = theme.marks?.comboColumnTint;
  /**
   * A theme's column series with no authored fill, colorRole or palette. A plan outline and a forecast hatch draw in the full focus: a pale
   * tint would lose them. A prior year keeps its own scenario colour.
   */
  const tinted = (s: NormSer, scenario: string | undefined): Paint | undefined => {
    if (columnTint === undefined || palette || s.fill || s.colorRole || scenario === 'PY') return undefined;
    if (scenario === 'PL' || scenario === 'FC') return { token: 'focus' };
    if (columns.length === 1) return { token: 'focus', tint: columnTint };
    const amount = stackTint(columnTint, columns.length, columns.indexOf(s));
    return amount > 0 ? { token: 'focus', tint: amount } : { token: 'focus' };
  };
  const receding = recedingSeriesId([...columns, ...domain.lines], highlights);
  // Series that share a colour role, columns and lines together, take distinct
  // steps of one ladder: the fill colour for columns alone, the stroke colour once a line shares it.
  const lineIds = new Set(domain.lines.map((s) => s.id));
  const roles = colorRolePaints([...columns, ...domain.lines], (id) => !lineIds.has(id));
  // Two or more highlighted column series take steps of the accent, and a plain one keeps apart from them.
  const accents = stepsAccent(columns, highlights) ? colorRolePaints(highlightRoles(columns, highlights)) : undefined;
  const column = (s: NormSer, colIdx: number): Paint => {
    if (s.fill) return { css: s.fill };
    if (s.colorRole) return roles.get(s.id)!;
    if (s.id === receding) return mutedMarkPaint();
    const themed = tinted(s, s.scenario);
    if (themed) return themed;
    if (columns.length === 1) return themeSeriesPaint(colIdx, palette, s.scenario);
    if (accents) return stackApartPaint(columns.map((x) => x.fill ? { css: x.fill } : accents.get(x.id) ?? roles.get(x.id)), colIdx, colIdx, palette);
    return themeSeriesPaint(colIdx, palette);
  };
  // A derived highlight (pareto's vital few, HIGHLIGHT_KEY) is no authored
  // focus: its columns lead in series 1 and the rest recede.
  const derived = (domain.options as { [HIGHLIGHT_KEY]?: HighlightKey })[HIGHLIGHT_KEY] !== undefined;
  const cell: ComboPaints['cell'] = (s, val, cat, colIdx) => {
    if (val.fill) return { css: val.fill };
    if (highlights.has(cat.id) || highlights.has(s.id)) return derived ? themeSeriesPaint(0, palette) : (highlights.has(s.id) && accents?.get(s.id)) || { token: 'focus' };
    if (derived && !val.scenario && !s.fill && !s.colorRole) return { token: 'rest' };
    if (val.scenario) {
      const themed = tinted(s, val.scenario);
      if (themed) return themed;
      return columns.length === 1 ? themeSeriesPaint(colIdx, palette, val.scenario) : column(s, colIdx);
    }
    return column(s, colIdx);
  };
  const key: ComboPaints['key'] = (s, colIdx) => {
    const own = column(s, colIdx);
    return keyLook(cats.flatMap((cat, ci) => s.vals[ci]!.v ? [{ paint: cell(s, s.vals[ci]!, cat, colIdx) }] : []), css, own).paint ?? own;
  };
  const pattern: ComboPaints['pattern'] = (s, val, cat) => partialPattern(cat, scenarioPattern(s, val));
  const inside: ComboPaints['inside'] = (s, val, cat, colIdx) =>
    effectiveFill(css(cell(s, val, cat, colIdx)), pattern(s, val, cat), theme);
  const top: ComboPaints['top'] = (ci, above) => {
    for (let k = columns.length - 1; k >= 0; k--) {
      const s = columns[k]!;
      const val = s.vals[ci]!;
      if (val.v === null) continue;
      if (above ? val.v > 0 : val.v < 0) return { insideFill: inside(s, val, cats[ci]!, k), insidePaint: cell(s, val, cats[ci]!, k), insidePattern: pattern(s, val, cats[ci]!) };
    }
    return { insideFill: paintColor(theme, { token: 'neutralMark' }), insidePaint: { token: 'neutralMark' } };
  };
  /** Line conventions: the ranks after the columns, the focus only for an
   *  authored highlight; scenario PY light. Dash carries the
   *  FC scenario; PL lines use the shared hollow outline. */
  const tickHighlight = (domain.options.referenceStyle ?? 'tick') === 'tick' && domain.options.referenceTick?.color === 'highlight';
  const planStyle = (s: NormSer) => s.kind === 'line' ? planLineStyle(s.scenario, theme) : undefined;
  const lineHollow = (s: NormSer): boolean => planStyle(s) !== undefined;
  const lineWidth = (s: NormSer): number => highlights.has(s.id) ? strokeToken(theme, 'focus')
    : planStyle(s)?.width ?? strokeToken(theme, 'data');
  const line = (s: NormSer, li: number): Paint => {
    if (s.fill) return { css: s.fill };
    if (s.colorRole) return roles.get(s.id)!;
    if (highlights.has(s.id)) return { token: 'focus' };
    if (s.id === receding) return mutedMarkPaint();
    const plan = planStyle(s);
    if (plan) return { token: plan.ink };
    // A prior year recedes, and still reaches 3:1 on the page.
    if (s.scenario === 'PY') return mutedMarkPaint();
    if (inkLeadLine(env, s, li)) return { token: 'markInk' };
    // The lines take the ranks after the columns, so the lead line stands apart from the series-1 columns.
    if (!palette) return themeSeriesPaint(columns.length + li);
    return themeSeriesPaint(li, palette);
  };
  const dash = (s: NormSer): number[] | undefined => {
    if (s.scenario === 'FC' || s.lineStyle === 'dashed') return dashToken(theme, 'reference');
    if (s.lineStyle === 'dotted') return dashToken(theme, 'dotted');
    if (s.scenario === 'PL' && !lineHollow(s)) return dashToken(theme, 'reference');
    return undefined;
  };
  const ref = (s: NormSer): Paint => (tickHighlight ? { token: 'highlight' } : s.fill ? { css: s.fill } : s.colorRole ? { token: markRoleToken(s.colorRole) } : { token: 'ink' });
  const edge: ComboPaints['edge'] = (fill, pattern) => {
    if (pattern || ('tint' in fill && fill.tint !== undefined)) return {};
    const outline = segmentSeparationStroke(fill, theme.color.background, theme);
    return { ...(outline ? { stroke: outline.stroke, width: outline.strokeWidth } : {}),
      separation: { fillStep: true, fill, backing: { token: 'background' } } };
  };
  return { edge, css, column, key, cell, pattern, inside, top, line, lineHollow, lineWidth, dash, ref };
}

function scenarioPattern(s: NormSer, val: Pick<NormVal, 'scenario'>): 'hatch45' | 'outline' | undefined {
  return scenarioFillPattern(val.scenario ?? s.scenario);
}

/** Internal option: what a highlight on categories means to pareto, and its key, drawn whatever `legend` says. Authored JSON cannot set it. */
export const HIGHLIGHT_KEY = Symbol('highlightKey');
export interface HighlightKey {
  highlighted: string; rest: string; legend: LegendOptions;
  /** The pareto curve's own line item after the two column colours. */
  line?: string;
}

/** The legend. A per-cell scenario paints a pattern that no series key carries, so the scenario key reads the cells the marks draw. */
function comboLegend(env: ComboEnv, domain: ComboDomain, paints: ComboPaints): FrameInput['legend'] {
  const { theme } = env;
  const { options, columns, lines, refs, cats } = domain;
  const highlightKey = (options as { [HIGHLIGHT_KEY]?: HighlightKey })[HIGHLIGHT_KEY];
  // A line that draws markers at its points keys one at its centre.
  const keyMarker = (s: NormSer): Pick<LegendItemInput, 'marker'> => {
    const { shape, full } = comboLineMarkers(env, domain, s);
    return s.kind === 'line' && full && shape !== 'none' ? { marker: { shape, ...(paints.lineHollow(s) ? { hollow: true } : {}) } } : {};
  };
  if (highlightKey && columns.length > 0) {
    return {
      options: highlightKey.legend,
      items: [
        ...columns.flatMap((s, i) => cats.flatMap((cat, ci) => s.vals[ci]!.v === null ? [] : [{
          id: `key:${s.id}:${cat.id}`, label: (Array.isArray(options.highlight) ? options.highlight : [options.highlight]).includes(cat.id) ? highlightKey.highlighted : highlightKey.rest,
          paint: paints.cell(s, s.vals[ci]!, cat, i),
          ...paints.edge(paints.cell(s, s.vals[ci]!, cat, i), paints.pattern(s, s.vals[ci]!, cat)),
        }])),
        ...(highlightKey.line === undefined ? [] : lines.flatMap((s, i) => s.kind !== 'line' || s.vals.every((val) => val.v === null) ? [] : [{
          id: s.id, label: highlightKey.line!, paint: paints.line(s, i), key: 'line' as const, width: paints.lineWidth(s, i), ...keyMarker(s),
          ...(paints.dash(s) ? { dash: paints.dash(s) } : {}),
        }])),
      ],
    };
  }
  // The anomaly marker and corridor are encodings with no other key, as on column.
  const anomalyKeys = domain.anomaly
    ? anomalyLegendItems(theme, domain.anomaly.model, domain.anomaly.corridorShown, domain.anomaly.statFmt, columnCorridorPaint(options.colorblindSafe), options.strings, options.locale?.language)
    : [];
  // A drawn reference or anomaly mark is an encoding, so it brings its key.
  // A grid panel leaves its key to the grid legend, which collects it.
  const referenceDrawn = panelTypeClass(options) === undefined && refs.some((s) => s.vals.some((val) => val.v !== null));
  const position = (anomalyKeys.length > 0 || referenceDrawn) && options.legend === undefined ? 'top' : options.legend;
  const partialHatch = cats.filter((cat, ci) => cat.partial && columns.some((s) => {
    const val = s.vals[ci]!;
    return val.v !== null && val.v !== 0 && paints.pattern(s, val, cat) !== scenarioPattern(s, val);
  }));
  const earlierHatch = panelTypeClass(options) === undefined && hasEarlierPartialHatch(partialHatch, domain.running);
  const onlyEncodings = earlierHatch && (position === undefined || position === 'auto');
  const l = onlyEncodings ? 'top' : position;
  if (!l || l === 'none' || l === 'auto') return undefined;
  const legendOpts: LegendOptions = normalizeLegendOption(l);
  const columnItems: LegendItemInput[] = onlyEncodings ? [] : columns.map((s, i) => ({
    id: s.id,
    label: s.label,
    paint: paints.key(s, i),
    pattern: s.scenario === 'FC' ? 'hatch45' : s.scenario === 'PL' ? 'outline' : undefined,
    ...(s.scenario === 'FC' ? { hatchGround: hatchGroundPaint(paints.column(s, i)) } : {}),
    ...paints.edge(paints.key(s, i), scenarioPattern(s, {})),
  }));
  const painted = columns.flatMap((s) => s.vals.flatMap((val) => (val.v === null || val.v === 0 ? [] : [scenarioPattern(s, val)])));
  // The dual-axis key rule: a series its axis title keys with a swatch leaves the key row.
  const axisKeyed = keyedAxisTitles(domain).keyed;
  const undrawn = new Set([...columns, ...lines, ...refs].filter(s => s.vals.every(val => val.v === null)).map(s => s.id));
  let items: LegendItemInput[] = [
    ...columnItems,
    ...(onlyEncodings ? [] : lines.map((s, i) => ({
      id: s.id,
      label: s.label,
      paint: paints.line(s, i),
      key: s.kind === 'line' ? ('line' as const) : ('box' as const),
      ...(s.kind === 'line' ? { width: paints.lineWidth(s, i) } : {}),
      ...keyMarker(s),
      ...(paints.lineHollow(s) ? { hollow: true, width: paints.lineWidth(s, i) } : {}),
      ...(s.kind === 'line' && paints.dash(s) ? { dash: paints.dash(s), lineCap: paints.dash(s)?.join(',') === dashToken(theme, 'dotted').join(',') ? 'round' as const : 'butt' as const } : {}),
    }))),
    ...refs.map((s) => ({
      id: s.id,
      label: s.label,
      paint: paints.ref(s),
      key: 'line' as const,
      ...(options.referenceStyle === 'line' ? { dash: dashToken(theme, 'dotted'), lineCap: 'round' as const, width: strokeToken(theme, 'rule') } : { width: options.referenceTick?.width ?? strokeToken(theme, 'rule') }),
      ...(options.referenceStyle === 'marker' ? referenceMarkerKey(theme, paints.ref(s)) : {}),
    })),
    ...scenarioLegendKeys({ markPatterns: painted, keyPatterns: columnItems.map((item) => item.pattern), paint: { token: 'neutralMark' }, strings: options.strings }),
    ...partialLegendKeys(partialHatch, options.strings, domain.running, partialNamedOnTotals(env, domain), cats),
    // A line that turns dashed at its forecast cells keys that dash, 5 on 3 as marks.ts draws it.
    ...(lines.some((s) => s.scenario !== 'FC' && s.vals.some((val) => val.v !== null && val.scenario === 'FC'))
      ? [{ id: '__scenarioFCLine', label: options.strings!.forecast!, paint: { token: 'neutralMark' } as const, key: 'line' as const, width: strokeToken(theme, 'data'), dash: dashToken(theme, 'reference') }]
      : []),
    ...anomalyKeys,
  ].filter((item) => !axisKeyed.has(item.id) && !undrawn.has(item.id));
  // A hatched forecast column and a dashed forecast line are
  // one notation, keyed once: the hatch box with the dash beside it.
  const fcLine = items.find((item) => item.id === '__scenarioFCLine');
  const fcBox = items.find((item) => item.id === '__scenarioFC');
  if (fcLine && fcBox) items = items.flatMap((item) => item === fcLine ? [] : item === fcBox ? [{ ...fcBox, withLine: { paint: fcLine.paint, dash: fcLine.dash, width: fcLine.width, lineCap: fcLine.lineCap } }] : [item]);
  if (items.length === 0) return undefined;
  items = inLegendOrder(items, legendOpts.order);
  return { options: legendOpts, items };
}

/**
 * The axis titles with their units, and the series they key. On a second value scale a title over exactly one series carries its swatch, and
 * the key row leaves that series out. Where the anatomy has a key, an axis title the author left out names its one series beside the unit
 * ("Revenue, $m"), so the unit makes no second key.
 */
function keyedAxisTitles(domain: ComboDomain): { titles: NonNullable<ComboOptions['axisTitles']>; keyed: Set<Id> } {
  const { options, columns } = domain;
  const titles = { ...options.axisTitles };
  const keyed = new Set<Id>();
  if (!domain.secondaryActive) return { titles, keyed };
  // Pareto's highlight key paints its columns in two colours: no single swatch names them.
  const highlightKeyed = (options as { [HIGHLIGHT_KEY]?: HighlightKey })[HIGHLIGHT_KEY] !== undefined;
  const titled = kindSetting(domain, 'axisTitle') !== false;
  const sides = (['primary', 'secondary'] as const).map((side) => {
    const group = domain.data.filter((s) => s.axis === side);
    const units = new Set(group.map((s) => s.unit).filter(Boolean));
    const active = side === 'primary' ? domain.showPrimaryAxis || domain.ticksFromLabels === true : domain.rightTicks.length > 0 || domain.secondaryTicksHidden;
    return { side, only: titled && active && group.length === 1 && !(highlightKeyed && group[0]!.kind === 'column') ? group[0] : undefined,
      // Under unitShown the host prints options.unit, so the primary title leaves it out.
      unit: side === 'primary' && options.unit ? (options.unitShown ? undefined : options.unit) : units.size === 1 ? [...units][0] : undefined };
  });
  // A title swatch has no pattern, so a plan or forecast column keeps its entry in the key row.
  const named = domain.anatomy && options.legend !== undefined && options.legend !== 'none' && options.legend !== 'auto'
    && columns.every((s) => !scenarioPattern(s, {})) && sides.some(({ side, only, unit }) => only && unit && !titles[side]);
  for (const { side, only, unit } of sides) {
    // One key: beside an axis that names its series, the one series of the other axis leaves the key row too.
    if (named && only && (unit || sides.every((other) => other.only))) titles[side] ??= only.label;
    if (only && titles[side]) keyed.add(only.id);
    if (unit && !textCarriesUnit(titles[side] ?? '', unit)) titles[side] = titles[side] ? `${titles[side]}, ${unit}` : unit;
  }
  return { titles, keyed };
}

/** The scale-dependent frame inputs. Plot reserves do not change the frame. */
function comboFrameMargins(env: ComboEnv, domain: ComboDomain) {
  const { theme, size, measure } = env;
  const { options, dLo, dHi, fmt, secondaryActive } = domain;
  const leftAxisReserve = domain.showPrimaryAxis
    ? measureValueAxisWidth([dLo, dHi], fmt, theme, measure, 5, domain.valueSpec, domain.stepTicks)
    : 0;
  const margin = { ...canvasMargin(theme, size.width), ...options.margin };
  // Try a narrower unused canvas gutter before the category row rotates.
  const axisFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const categoryWidth = Math.max(0, maxOf(domain.cats.map(c => measure(c.label ?? c.id, axisFont).width))) + 4;
  if (domain.cats.length > 0 && categoryWidth > (size.width - margin.left - margin.right - leftAxisReserve) / domain.cats.length) {
    const gutter = measure('0', axisFont).height;
    if (options.margin?.left === undefined) margin.left = Math.min(margin.left, gutter);
    if (options.margin?.right === undefined) margin.right = Math.min(margin.right, gutter);
  }

  // A left valueLine label needs its width on top of the margin in force, or the clamp in annotate.ts prints it flush to the canvas edge.
  // Only the lines that annotate.ts draws count: a reserve for a rejected one is a blank gutter. A mean's text is not known yet.
  const leftLineLabelW = Math.max(
    0,
    maxOf((options.annotations ?? []).flatMap((a) =>
      a.kind === 'valueLine' &&
      a.side === 'left' &&
      typeof a.label === 'string' &&
      a.label &&
      (a.axis !== 'secondary' || (secondaryActive && a.value !== 'mean' && a.value !== undefined))
        ? [measure(a.label, { family: theme.type.family, ...theme.type.label }).width]
        : [],
    )),
  );
  // Beside a drawn axis the label sits inside the plot, over its line (annotate.ts), and needs no room here.
  if (!domain.showPrimaryAxis && leftLineLabelW > 0) margin.left += leftLineLabelW + 4;
  return { margin, leftAxisReserve };
}

/** Refit only the axis gutter when a new scale pair leaves the frame inputs unchanged. */
export function refitComboFrame(
  env: ComboEnv, before: ComboDomain, domain: ComboDomain, framed: ReturnType<typeof solveComboFrame>,
): ReturnType<typeof solveComboFrame> | undefined {
  const next = comboFrameMargins(env, domain);
  if ((['left', 'right', 'top', 'bottom'] as const).some(side => next.margin[side] !== framed.margin[side])
    || before.anomaly?.corridorNote !== domain.anomaly?.corridorNote
    || before.anomaly?.corridorShown.low !== domain.anomaly?.corridorShown.low
    || before.anomaly?.corridorShown.high !== domain.anomaly?.corridorShown.high
    || (before.rightTicks.length > 0) !== (domain.rightTicks.length > 0)) return undefined;
  return { ...framed, ...next };
}

/** The frame, with the legend as a layout participant; it claims into an index of its own. */
export function solveComboFrame(
  env: ComboEnv,
  domain: ComboDomain,
  paints: ComboPaints,
  warnings: LintWarning[],
  eventKey?: FrameBand,
): { frame: FrameResult; claims: OccupiedIndex; leftAxisReserve: number; margin: ReturnType<typeof comboFrameMargins>['margin'] } {
  return drawComboFrame(prepareComboFrame(env, domain, paints, warnings), eventKey);
}

/** The event lane tries different keys against one title, footer, margin and series legend. */
export function prepareComboFrame(env: ComboEnv, domain: ComboDomain, paints: ComboPaints, warnings: LintWarning[]) {
  const { theme, size, measure } = env;
  const { options } = domain;
  if (domain.anomaly && options.legend === 'none') {
    warnings.push({
      code: 'legend-suppressed-encoding',
      severity: 'warn',
      message: "legend: 'none' suppressed the only key naming this exhibit's encodings (the anomaly corridor and flag marker) — the reader is left to infer them",
      suggest: "drop legend: 'none', or drop anomaly",
    });
  }
  const { margin, leftAxisReserve } = comboFrameMargins(env, domain);
  const legend = comboLegend(env, domain, paints);
  const growthNote = growthStatements(env, domain).note;
  const frameOptions = (options as { [CATEGORY_ROW_FROM_END]?: boolean })[CATEGORY_ROW_FROM_END] === false ? options : withCategoryNoteNames(options, domain.cats);
  const input: FrameInput = {
    size,
    margin,
    textSides: textSides(theme, options, size.width),
    ...frameTextOptions(frameOptions),
    // The subtitle names the unit only when every plotted series is in it ("in $m" beside a series in k).
    ...(options.unit && domain.data.some((s) => s.unit !== undefined && !sameUnit(s.unit, options.unit!))
      ? { subtitle: resolveSubtitle(options.subtitle), unit: undefined } : {}),
    footnotes: [
      ...partialFootnotes(domain.cats, options.strings, domain.running, legend?.items.some(item => item.id === RUNNING_PERIOD_LEGEND_ID) || partialNamedOnTotals(env, domain)), ...authoredNotes(frameOptions),
      ...(domain.columnsAdd && contentOf(domain, 'grandTotal', ['absolute']) !== null
        ? knownPartsNote(domain.cats, domain.incompleteCats, domain.columns, (s, ci) => s.vals[ci]!.v, options) : []),
      // The anomaly rule, stated on the exhibit (column prints it over the plot).
      ...(options.anomaly?.label ? [disclosureNote(options.anomaly.label)] : []),
      // The growth statements on a card, where the column beside the plot would cost it the width.
      ...(growthNote === undefined ? [] : [growthNote]),
      // Two scales without tick columns: the note says each series reads on its own.
      ...(domain.secondaryActive && domain.ticksFromLabels === true ? [disclosureNote(chartString(options, 'comboOwnScale'))] : []),
      // Moved shares matter only where the segments print them.
      ...(contentOf(domain, 'segment', ['absolute'])?.includes('percent') ? domain.shareNotes : []),
    ],
    legend,
    bareBottom: noRowUnderPlot(options, domain.dLo >= 0 && domain.cats.length > 1 && staircaseOn(options.categoryLabels, options)),
    theme,
    measure,
  };
  return { input, leftAxisReserve, margin };
}

/** Rejected event keys report a single height. Keep that measurement for this exact
 * frame, including note classifications that can change within the same request. */
export function eventFrameHeights(input: FrameInput): Map<FrameBand, number> | undefined {
  if (input[COLLECT_IDENTITIES]) return undefined;
  const state = `${layoutStepKey()}:${staticFrame.pinned}:${staticFrame.live}:${input.size.width}:${input.size.height}`;
  const entries = requestMemo<{ input: FrameInput; notes: unknown; heights: Map<FrameBand, number> }[]>(input.measure, `combo-event-heights:${state}`, () => []);
  const notes = input.footnotes?.map(text => {
    const meta = engineNoteMeta(text);
    return meta && { ...meta };
  });
  const saved = entries.find(entry => sameContent(entry.input, input) && sameContent(entry.notes, notes));
  if (saved) return saved.heights;
  const heights = new Map<FrameBand, number>();
  entries.push({ input, notes, heights });
  return heights;
}

export function drawComboFrame(prepared: ReturnType<typeof prepareComboFrame>, eventKey?: FrameBand, rows?: FrameWidthMeasurements) {
  const { input, margin, leftAxisReserve } = prepared;
  const claims = createOccupiedIndex({ x: 0, y: 0, w: input.size.width, h: input.size.height });
  // The event key can supply different legend entries, including at the top of the frame.
  if (rows) rows.topKey = undefined;
  const frame = solveFrame(eventKey ? { ...input, eventKey } : input, claims, rows);
  return { frame, claims, leftAxisReserve, margin };
}

/** Whether a label kind is on, and with which content. */
export function contentOf(domain: ComboDomain, kind: LabelKind, dflt: LabelContent): LabelContent | null {
  const s = kindSetting(domain, kind);
  if (s === false) return null;
  return Array.isArray(s) ? s : dflt;
}

/** Whether a category's total is a net that falls inside its own stack: a complete stack of positive and negative parts, as on column. */
export function netInsideStack(domain: ComboDomain, ci: number): boolean {
  return domain.columnsAdd && domain.posTop[ci]! > 0 && domain.negBot[ci]! < 0 && !domain.incompleteCats.has(domain.cats[ci]!.id)
    && contentOf(domain, 'grandTotal', ['absolute']) !== null;
}

/**
 * A line on the primary axis that carries the stack's net at every point it has, and the categories where it prints that net in the
 * chart's place. An authored text, a mode that leaves line values out, or a net that prints more than its value keeps the chart's own net.
 */
export function lineOfNets(domain: ComboDomain): { id: Id; at: Set<number> } | undefined {
  const { options, posTop, negBot } = domain;
  if (OWN_NETS in options || (options.valueLabels ?? 'all') !== 'all' || !contentOf(domain, 'point', ['absolute'])?.includes('absolute')
    || contentOf(domain, 'grandTotal', ['absolute'])?.join() !== 'absolute') return undefined;
  const nets = domain.cats.flatMap((_, ci) => netInsideStack(domain, ci) ? [ci] : []);
  const line = nets.length === 0 ? undefined : domain.lines.find((s) => s.kind === 'line' && s.axis === 'primary'
    && s.vals.every(({ v }, ci) => v === null || cleanSum([posTop[ci]!, negBot[ci]!, -v]) === 0));
  return line && { id: line.id, at: new Set(nets.filter((ci) => line.vals[ci]!.v !== null && line.vals[ci]!.labelOverride === undefined)) };
}

/** The partial categories whose column total prints the to-date words under it, so that the value itself says the period runs. */
export function toDateOnTotals(env: ComboEnv, domain: ComboDomain): Set<Id> {
  const ids = new Set<Id>();
  if (partialKeyForced(domain.options) || domain.running.size === 0) return ids;
  const toDateWords = domain.options.strings?.toDate ?? chartString(domain.options, 'toDate');
  if (!toDateFits(toDateWords, env.theme, env.measure, env.size.width / Math.max(1, domain.cats.length))) return ids;
  const segments = domain.columns.length > 1 && contentOf(domain, 'segment', ['absolute']) !== null;
  // Only a total that prints its value carries the words ('series' or [] content prints none).
  if (domain.columns.length === 0 || !domain.columnsAdd || segments || domain.anatomy || !contentOf(domain, 'grandTotal', ['absolute'])?.includes('absolute')) return ids;
  domain.cats.forEach((c, ci) => {
    if (!domain.running.has(c.id) || !domain.anyByCat[ci] || saysToDate(c.label ?? c.id, toDateWords)) return;
    const populated = domain.columns.filter(column => column.vals[ci]!.v !== null);
    const override = populated.length === 1 ? populated[0]!.vals[ci]!.labelOverride : undefined;
    if (override === false || (typeof override === 'string' && override.trim() === '')) return;
    ids.add(c.id);
  });
  return ids;
}

/** Every drawn running category carries the to-date words on its total. */
export function partialNamedOnTotals(env: ComboEnv, domain: ComboDomain): boolean {
  const named = toDateOnTotals(env, domain);
  // A running category with only a line value draws a hollow marker and no total: it keeps the shared cue.
  const drawn = (ci: number) => domain.anyByCat[ci] || domain.lines.some(s => s.vals[ci]!.v !== null);
  return named.size > 0 && domain.cats.every((c, ci) => !domain.running.has(c.id) || !drawn(ci) || named.has(c.id));
}

export function kindSetting(domain: ComboDomain, kind: LabelKind): boolean | LabelContent {
  const l = domain.options.labels;
  // `labels: false` turns the data labels off; an axis title names its scale and stays, and so do the category names.
  if (l === false) return kind === 'axisTitle' || (kind === 'category' && labelsOffKeepsNames(domain.options));
  const v = l?.[kind];
  return v === undefined ? true : v;
}

/** The label's parts, each with its text and the record values it prints: the value and its share of the stack. */
export function composeParts(
  domain: ComboDomain,
  content: LabelContent,
  value: { abs: number | null; isPct: boolean; share?: number | null; shareText?: string },
  catLabel: string,
  serLabel: string,
  valueFmt: (v: number) => string,
): { parts: [LabelContent[number], string][]; shows: ShownTexts | undefined } {
  const { abs, isPct, share } = value;
  const parts: [LabelContent[number], string][] = [];
  const shows: Record<string, string> = {};
  for (const c of content) {
    if ((c === 'absolute' || (c === 'percent' && isPct)) && abs !== null) {
      const text = valueFmt(abs);
      parts.push([c, text]);
      shows.value ??= text;
    } else if (c === 'percent' && share !== undefined && share !== null) {
      const text = value.shareText ?? formatShare(share, domain.options.locale?.language);
      parts.push([c, text]);
      shows['share.percent'] ??= text;
    } else if (c === 'category' && catLabel) parts.push([c, catLabel]);
    else if (c === 'series' && serLabel) parts.push([c, serLabel]);
  }
  return { parts, shows: Object.keys(shows).length > 0 ? shows : undefined };
}

/** A label's composed text and the record values it prints: an authored text prints them where it says `${value}`, `label: false` none. */
export function composeWithShows(override: string | false | undefined, ...args: Parameters<typeof composeParts>): { text: string; shows: ShownTexts | undefined } {
  const { parts, shows } = composeParts(...args);
  return {
    text: valueShareLines(parts).join(' '),
    shows: override === false || (typeof override === 'string' && !override.includes('${value}')) ? undefined : shows,
  };
}

/** Axis titles, end-label texts and the band layout that needs them, then the plot rect and scales. */
export function comboPlotArea(
  env: ComboEnv,
  domain: ComboDomain,
  paints: ComboPaints,
  framed: { frame: FrameResult; leftAxisReserve: number },
  gutterOverride: EndpointGutters | undefined,
  warnings: LintWarning[],
  keylessLimit = false,
): ComboArea {
  const { theme, measure, highlights, size } = env;
  const { frame, leftAxisReserve } = framed;
  const { options, cats, columns, lines, showPrimaryAxis, rightTicks } = domain;
  const rightAxisActive = rightTicks.length > 0;
  const tickFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const labelFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  const strongFont: FontSpec = { family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) };
  const gtH = measure('0', strongFont).height;
  const gtContent = columns.length > 0 && domain.columnsAdd ? contentOf(domain, 'grandTotal', ['absolute']) : null;
  // The row over the plot for the column totals. The anatomy seats a single column's value inside its top, so it needs none. It also goes
  // back to the plot where the scale already leaves its height of air over the tallest column (pareto).
  const tallest = Math.max(0, maxOf(domain.posTop));
  const estPlotH = frame.plot.h - 8 - 4 * gtH;
  const totalsAirInScale = domain.dHi > domain.dLo && tallest > 0
    && (domain.dHi - tallest) / (domain.dHi - domain.dLo) * estPlotH >= gtH + 6 + 4
    // A total seats inside its column only where the column holds it; a narrow column puts it over
    // the top, where a line through the column top (a Pareto's first share point) takes the seat.
    && frame.plot.w / Math.max(1, cats.length) * 0.6 >= Math.max(0, maxOf(cats.map((c, ci) => measure(composeWithShows(undefined, domain, gtContent ?? ['absolute'],
      { abs: domain.stackTotals[c.id] ?? 0, isPct: domain.totalColumns[ci]?.vals[ci]?.isPct ?? false }, c.label ?? c.id, '', domain.totalFmtOf(ci)).text, strongFont).width))) + 8;
  const totalsRow = gtContent && !(domain.anatomy && columns.length === 1) && (keylessLimit || !totalsAirInScale) ? gtH + 6 : 0;
  // A tinted column fill is no text colour: its axis title takes the ink.
  const columnTitlePaint = (paint: Paint): Paint => ('tint' in paint && paint.tint !== undefined ? { token: 'ink' } : paint);
  const { titles, keyed } = keyedAxisTitles(domain);
  const axisTitles = planComboAxisTitles({
    series: domain.data, titles,
    active: { primary: (showPrimaryAxis || domain.ticksFromLabels === true) && kindSetting(domain, 'axisTitle') !== false,
      secondary: (rightAxisActive || domain.secondaryTicksHidden) && kindSetting(domain, 'axisTitle') !== false },
    // The anatomy titles its axes in the axis face at 500, as line,
    // column and bar do; the plain dual axis keeps the label face.
    frame: frame.plot, font: domain.anatomy ? secondaryFont(theme) : labelFont, ...(domain.anatomy ? { typeRole: 'secondary' as const } : {}), measure,
    below: totalsRow, tickHalf: domain.ticksFromLabels ? 0 : measure('0', tickFont).height / 2,
    // With no tick column to stand over, the titles key their series in one row from the left.
    ...(domain.ticksFromLabels ? { row: true } : {}),
    paintOf: (s) => s.kind === 'column'
      ? highlights.has(s.id) ? { token: 'focus' } : columnTitlePaint(paints.key(s, columns.indexOf(s)))
      : paints.line(s, lines.indexOf(s)),
    ...(domain.anatomy || keyed.size > 0 ? {
      swatchOf: (s: NormSer) => !domain.anatomy && !keyed.has(s.id) ? undefined : s.kind === 'line'
        ? { kind: 'line' as const, paint: paints.line(s, lines.indexOf(s)), width: paints.lineWidth(s, lines.indexOf(s)), dash: paints.dash(s),
          lineCap: paints.dash(s)?.join(',') === dashToken(theme, 'dotted').join(',') ? 'round' as const : 'butt' as const,
          ...(paints.lineHollow(s) ? { hollow: true } : {}) }
        : { kind: 'box' as const, paint: s.kind === 'column' ? paints.key(s, columns.indexOf(s)) : paints.line(s, lines.indexOf(s)) },
    } : {}),
  });
  pushAll(warnings, axisTitles.warnings);
  // A growth bracket seats its label on its run: 16 px over the plot, not 30 (column's CAGR_ON_ARM_ROOM).
  const hasCagr = (domain.options.annotations ?? []).some((a) => a.kind === 'cagr' || columns.length > 0 && bracketsOverColumns(a, { cats, dataSeries: columns }));
  // A row for the "FC" that names where per-cell forecasts start, as line has.
  const forecast = comboForecastBoundaries(domain);
  const forecastRow = forecast.length > 0 ? measure(options.strings!.forecastHeader!, secondaryFont(theme)).height + 8 : 0;
  // Staircase names replace the category row (options.categoryLabels); they take the room they ask for over the plot.
  const stair = staircaseOn(options.categoryLabels, options) && columns.length > 0 && kindSetting(domain, 'category') !== false && cats.length > 1;
  // The on-run growth label keeps 39 px of air under the subtitle (column's CAGR_ON_ARM_ROOM), less the rows over the plot.
  const cagrRoom = Math.max(16, 39 - axisTitles.height);
  let topPad = 8 + axisTitles.height + forecastRow + totalsRow + (hasCagr ? cagrRoom : 0) + (stair ? staircaseState(options).pad : 0);
  // Room the on-run growth label leaves free under its 30 px goes to the plot at an engine-chosen height.
  if (hasCagr && cagrRoom < 30) recordFreedChrome(frame.frame, 'cagr-headroom', 30 - cagrRoom);
  // End-label text is measured before the plot is final, so a gutter can be reserved beside it. The series name is the author's to add.
  const pointContent = contentOf(domain, 'point', ['absolute']);
  const valueLabels = comboValueLabels(options, domain.anatomy, domain.cats.length, domain.lineFloat !== undefined);
  const netLine = lineOfNets(domain);
  const texts = prepareComboEndpointTexts(
    lines,
    (series, ci) => {
      const value = series.vals[ci]!;
      // One composeParts call gives the text and the values it prints. The shown values do not depend on the names.
      return composeWithShows(undefined, domain, pointContent ?? ['absolute'], { abs: value.v, isPct: value.isPct }, cats[ci]!.label ?? cats[ci]!.id,
        series.label, domain.valueFmtOf(series, value));
    },
    { first: (s, ci) => pointContent !== null && (['ends', 'extremes', 'all'].includes(valueLabels) || (netLine?.id === s.id && netLine.at.has(ci))
      || (options.valueLabels === undefined && domain.secondaryActive && s.axis === 'secondary')),
      last: pointContent !== null && valueLabels !== 'none' },
  );
  // The tick-band reserve must equal what the measured labels need,
  // and the wrap needs the band step, which depends only on the final x-extent.
  const rightAxisReserve = rightAxisActive
    ? Math.max(maxOf(rightTicks.map((tick) => measure(tick.text, secondaryFont(theme)).width)), 1) + 10
    : 0;
  const growthPlan = growthStatements(env, domain);
  const growthList = growthPlan.inNote ? [] : growthPlan.items;
  const growthReserve = growthList.length > 0 ? growthPlan.reserve : 0;
  // A gutter only for a label placed beside the plot, only as wide as
  // it overflows; a second run drops a gutter the solver left empty.
  const axisW = showPrimaryAxis ? Math.max(10, frame.plot.w - leftAxisReserve) : frame.plot.w;
  const sharesOnColumns = drawsShares(domain.options);
  // A combo line end stays inside the plot; Pareto's share curve keeps its gutter.
  const outside = (ends: typeof texts.first) => new Map([...ends].filter(([id]) => sharesOnColumns || lines.find(s => s.id === id)?.kind !== 'line'));
  const gutters = gutterOverride ?? endpointGutters({
    first: outside(texts.first), last: outside(texts.last), count: cats.length, font: labelFont, measure, markerR: MARKER_R,
    width: axisW - rightAxisReserve - growthReserve,
    adjacent: { first: showPrimaryAxis, last: rightAxisActive },
  });
  // The anomaly rules carry their numbers right of everything else, as on column.
  const anomalyReserve = domain.anomaly
    ? anomalyRuleReserve(anomalyRuleLines(theme, domain.anomaly.model, domain.anomaly.corridorShown, domain.anomaly, { token: 'warn' }, options.strings), labelFont, measure)
    : 0;
  // A right valueLine label reads on its line inside the plot (annotate.ts,
  // rightLineSeats); a gutter comes only from a pass that had to hide it.
  const valueLineFont = { ...labelFont, weight: emphasisWeight(theme) };
  const rightLineLabels = (domain.options.annotations ?? []).filter(a => a.kind !== 'event').flatMap((annotation, index) => {
    if (annotation.kind !== 'valueLine' || annotation.label === false || (annotation.side ?? 'right') !== 'right') return [];
    const value = typeof annotation.value === 'number' ? annotation.value : domain.mean;
    if (value === undefined) return [];
    const example = annotation.format ?? domain.options.format;
    // Without a format the label prints what the annotation pass prints: a typed value as a late
    // value of the levels, a mean as a statistic set of its own.
    const level = domain.valueSpec[RULE_SET] ? { ...domain.valueSpec, prefix: '', suffix: '', signed: false } : defaultSetSpec([value], domain.options.locale?.language, domain.options.unit);
    const fmt = example ? formatterFromExample(example, domain.options.locale?.language)
      : typeof annotation.value === 'number' ? (v: number) => formatWithSpec(v, level) : statisticFormatter([value], level);
    const span = domain.meanSpan({ from: annotation.from, to: annotation.to });
    const text = typeof annotation.label === 'string' ? namedLineText(annotation.label, fmt(value), value, annotation.id ?? '') : `${options.strings!.average} ${fmt(value)}${span ? ` (${span})` : ''}`;
    return [{ id: defaultAnnotationId(annotation, index), text, width: measure(text, valueLineFont).width + 8,
      mean: annotation.value === 'mean' || annotation.value === undefined || annotation.id === domain.averageMarkerId }];
  });
  // Keep a mean at its line unless its label would be wider than the remaining plot.
  const lineBudget = Math.max(0, axisW - rightAxisReserve - growthReserve - anomalyReserve - gutters.first - gutters.last) / 2;
  const valueLineRows = new Map<Id, Rect>();
  let rowY = frame.plot.y + axisTitles.height + forecastRow + 8;
  for (const line of rightLineLabels.filter(line => line.mean && line.width > lineBudget)) {
    const lines = wrapText(line.text, valueLineFont, frame.plot.w, Math.max(1, line.text.length), measure).lines;
    const h = measure('0', valueLineFont).height * lines.length;
    valueLineRows.set(line.id, { x: frame.plot.x, y: rowY, w: frame.plot.w, h });
    rowY += h + 8;
    topPad += h + 8;
  }
  const lineLabelReserve = (options as { [VALUE_LINE_RESERVE]?: number })[VALUE_LINE_RESERVE] ?? 0;
  const rightReserve = rightAxisReserve + Math.max(gutters.last + growthReserve + anomalyReserve, lineLabelReserve)
    + ((options as { [TICK_LABEL_RESERVE]?: number })[TICK_LABEL_RESERVE] ?? 0);
  let plotX0 = frame.plot.x + (showPrimaryAxis ? leftAxisReserve : 0) + gutters.first;
  const plotWidth = Math.max(10, axisW - rightReserve - gutters.first);
  let plotW0 = plotWidth;
  // A grid panel can place its categories inside the plot; the plot keeps its edges.
  ({ x: plotX0, w: plotW0 } = insetRange(plotX0, plotW0, categoryInsetOf(options)));
  const endpointWidth = plotW0;
  const insideIds = (options as { [INSIDE_ENDPOINT_IDS]?: Set<Id> })[INSIDE_ENDPOINT_IDS];
  const inside = insideEndpointGutters({ ids: insideIds, first: texts.first, last: texts.last,
    cats, width: endpointWidth, font: labelFont, measure, markerR: MARKER_R });
  const bandFraction = comboBandFraction(domain.options, cats.length);
  const bandFor = (x0: number, w: number) =>
    bandScale(cats.length, [x0 + inside.first, x0 + w - inside.last], { paddingInner: 1 - bandFraction, paddingOuter: (1 - bandFraction) / 2 + 0.05, gapAfter: categoryGapsOf(options) });
  const categoryNames = cats.map(category => category.label ?? category.id);
  // Staircase names run past the last column on the falling side; the band gives that room.
  if (stair) {
    const direction = staircaseDirection(domain.posTop);
    const room = staircaseRoom({
      names: categoryNames, font: tickFont, measure, direction,
      edge: direction === 'right' ? plotX0 + plotW0 : plotX0, width: plotW0,
      centers: (r) => { const b = bandFor(direction === 'right' ? plotX0 : plotX0 + r, plotW0 - r); return cats.map((_, ci) => b.center(ci)); },
    });
    if (direction === 'left') plotX0 += room;
    plotW0 -= room;
  }
  let band = bandFor(plotX0, plotW0);
  const dateNames = isDateNumericTickSequence(categoryNames);
  const periodRow = cats.some(category => (category as { calendar?: unknown }).calendar) || dateNames
    || calendarLike(categoryNames) || categoryNames.every(label => /^[MWT]\d+$/i.test(label));
  const authored = authoredDateTicks(cats, options, warnings);
  bandedCrossesBetween(options, warnings);
  const chronological = (options as { [CATEGORY_ROW_FROM_END]?: boolean })[CATEGORY_ROW_FROM_END] !== false;
  const planRow = (b: typeof band, ticked?: ReturnType<typeof dateTickRow>, rotate?: false) => {
    const toDate = partialAxisWords(options.strings, options, frame.legend?.items.some(item => item.id === RUNNING_PERIOD_LEGEND_ID) || partialNamedOnTotals(env, domain));
    const row = categoryLabelsAndMarks(cats, { count: authoredFootnoteCount(options), warnings }, toDate, domain.running);
    ticked?.name(row);
    return planCategoryRow({
      rotate: !categoryNames.every(name => MONTH_START.exec(name.trim())?.[0] === name.trim()),
      ...bandedCategoryStyle(options, theme, tickFont),
      ...sharedNamesOf(options),
      ...row,
      // A ranked row (pareto) is not a timeline: its dates are not a calendar tick row.
      ...(chronological ? { reference: { x: frame.plot.x, width: frame.plot.w } } : { dates: undefined }),
      strideFromEnd: periodRow && chronological,
      ...((options as { [CATEGORY_ROW_VERTICAL]?: boolean })[CATEGORY_ROW_VERTICAL] === true
        ? { rotate90: true, verticalRoom: frame.plot.h - topPad - 8 - PLOT_FLOOR_PX[options.target ?? DEFAULT_TARGET] } : {}),
      centers: cats.map((_, ci) => b.center(ci)),
      step: b.step,
      periods: periodRow,
      measure,
      // A complete calendar row is always upright. Only rotated names use plot height.
      plotHeight: measure === defaultMeasurer && row.calendar?.length === row.labels.length && row.calendar.every(Boolean) ? undefined : frame.plot.h,
      // A name the rotated row cuts takes the next note number after the author's, and only where its note prints.
      ...(disclosuresShown(options) ? { cutMarkFrom: authoredFootnoteCount(options) + 1 } : { everyName: true }),
      ...ticked?.plan,
      // An authored interval counts back from the latest period, as on a line.
      ...(ticked !== undefined && ticked === authored ? { ordered: true, strideFromEnd: true } : {}),
      ...(rotate === false ? { rotate } : {}),
    });
  };
  // categoryAxis.dateTicks sets the interval; without it a long day row names its months.
  let catPlan = planRow(band, authored);
  // A ranked row (pareto) is not a timeline, so it keeps its day names.
  const ticked = authored ?? (chronological ? longDayMonths(cats, catPlan.stride, options.locale?.language) : undefined);
  if (ticked && ticked !== authored) catPlan = planRow(band, ticked);
  if (!stair) ({ plan: catPlan, band } = yieldToRotatedName(catPlan, band, cats.length, plotX0, plotW0, bandFor, (b, rotate) => planRow(b, ticked, rotate)));
  const showCatTickRow = kindSetting(domain, 'category') !== false && cats.length > 0 && !stair;
  const categoryTitle = planCategoryTitle(options, tickFont, measure, plotWidth, warnings);
  if (categoryTitle) catPlan = withCategoryTitle(catPlan, categoryTitle, showCatTickRow);
  if (showCatTickRow) pushAll(warnings, catPlan.warnings);
  const rowHeight = showCatTickRow && keylessLimit
    ? categoryHeightLimit(cats, theme, measure) + (categoryTitle?.bandHeight ?? 0)
    : undefined;
  const catBandH = showCatTickRow || categoryTitle ? (rowHeight ?? catPlan.rowHeight) + 8 : 0;
  // The category row reads under the lowest column and the value or
  // total hanging under it; the plot makes that room.
  const hangingRoom = showCatTickRow && domain.options.labels !== false ? Math.max(measure('0', labelFont).height, gtH) + 4 : 0;
  const lowest = Math.min(0, minOf(domain.negBot));
  const { dLo, dHi, pticks, secondaryDomain } = domain;
  const secondaryRange = secondaryDomain ? domain.lineFloat?.range ?? secondaryPrimaryRange(options, secondaryDomain, pticks) : undefined;
  // Where a value of this series stands on the primary scale.
  const onPrimary = (series: NormSer, value: number): number => series.axis === 'secondary' && secondaryDomain && secondaryDomain[1] > secondaryDomain[0]
    ? secondaryRange![0] + (value - secondaryDomain[0]) / (secondaryDomain[1] - secondaryDomain[0]) * (secondaryRange![1] - secondaryRange![0]) : value;
  const lowestOf = (series: readonly NormSer[]): number => Math.min(0, ...series.map((s) => minOf(s.vals.map((val) => (val.v === null ? 0 : onPrimary(s, val.v))))));
  const lowestLine = lowestOf(lines);
  // A stack's total hangs under it when nothing of the stack is above zero, and a line's value under its lowest point.
  // A fixed height takes the line's room from the plot: the line gets it only where it costs no label, and the size checks leave it out.
  const stackEnd = Math.min(0, minOf(domain.negBot.map((bottom, ci) => (domain.posTop[ci]! <= 0 ? bottom : 0))));
  const pinned = fixedHeightCanvas(options);
  const underLine = lowestLine < lowest && (!pinned || triesSeat(options));
  const hangingEnd = underLine ? Math.min(lowestLine, stackEnd) : stackEnd;
  const rawBandPad = (options as { [BAND_PAD]?: number })[BAND_PAD] ?? 0;
  const baseTopPad = topPad;
  const heightAt = (pad: number) => frame.plot.h - catBandH - (baseTopPad + pad);
  const hangingAt = (height: number, end = hangingEnd) => hangingLabelReserve(height, [dLo, dHi], end, hangingRoom);
  const plotH0NoBand = heightAt(0);
  const hangingReserveNoBand = hangingAt(plotH0NoBand);
  const minRawH = Math.max(10, options.mode === 'compact' ? 80 : 0);
  const maxBandPad = Math.floor(plotH0NoBand - hangingReserveNoBand - minRawH);
  let bandPad = rawBandPad > 0 ? Math.max(0, Math.min(rawBandPad, maxBandPad)) : 0;
  while (bandPad > 0 && heightAt(bandPad) - hangingAt(heightAt(bandPad)) < minRawH) bandPad--;
  topPad = baseTopPad + bandPad;
  const plotH0 = heightAt(bandPad);
  const hangingReserve = hangingAt(plotH0);
  // Shrink the plot to the pre-measured reserves, in this order.
  const plot = {
    x: frame.plot.x + gutters.first,
    y: frame.plot.y + topPad,
    w: Math.max(10, frame.plot.w - gutters.first),
    h: plotHeightAfter(frame, size.height, plotH0 - hangingReserve),
  };
  // keep room for the value labels and for separated anomaly labels.
  notePlotFloor(frame.frame, options, (rows) => size.height + (frame.deficit ?? 0) + (rows * measure('0', labelFont).height + 8)
    - (plotH0NoBand - (pinned ? hangingAt(plotH0NoBand, stackEnd) : hangingReserveNoBand)));
  if (showPrimaryAxis) {
    plot.x += leftAxisReserve;
    plot.w = Math.max(10, plot.w - leftAxisReserve);
  }
  plot.w = Math.max(10, plot.w - rightReserve);
  // A line end needs a free text row above its point and any column there.
  // Reserve only the missing room inside the scale. Frame height is unchanged.
  const endpointAir = columns.length === 0 || !(dHi > dLo) || sharesOnColumns ? 0 : Math.max(0,
    maxOf([...texts.first, ...texts.last].flatMap(([id, end]) => {
      const series = lines.find(s => s.id === id);
      if (series?.kind !== 'line' || end.suppressed) return [];
      const raw = series.vals[end.ci]!.v;
      const value = Math.max(raw === null ? dLo : onPrimary(series, raw), domain.posTop[end.ci]!);
      const share = Math.max(0, Math.min(1, (dHi - value) / (dHi - dLo)));
      const room = measure(end.text, labelFont).height + MARKER_R + 4;
      return share < 1 ? [Math.ceil((room - share * plot.h) / (1 - share))] : [];
    })));
  const y = linearScale([dLo, dHi], [plot.y + plot.h, plot.y + Math.min(endpointAir, plot.h / 3)]);
  const y2 = secondaryDomain ? linearScale(secondaryDomain, [y(secondaryRange![0]), y(secondaryRange![1])]) : y;
  const plotBottom = plot.y + plot.h + hangingReserve;
  // A line or a reference that runs under the lowest column would cross the names there: they stand under the last tick, or under that mark and its value.
  const lowestMark = Math.min(lowestLine, lowestOf(domain.refs));
  // The engine's own date labels make a date row whatever their words (catPlan.dateNumeric).
  const dateNumericTicks = catPlan.dateNumeric || dateNames;
  return {
    frame, leftAxisReserve, rightAxisReserve, axisTitles, topPad, padFull: rawBandPad > bandPad || rawBandPad >= maxBandPad, tickFont, labelFont, strongFont, gtH, valueLineRows,
    first: texts.first, last: texts.last, gutters, endpointWidth, band, catPlan,
    ...(authored?.ticks ? { intervalTicks: authored.ticks } : {}),
    dateNumericTicks,
    // A date row stays at the plot's bottom band; prose reads under the
    // lowest column and the value or total hanging under it.
    catRowY: dateNumericTicks ? plotBottom : y(lowestMark) <= y(lowest) + 0.5 || lowestLine < lowest && !underLine ? categoryRowTop(y, lowest, hangingEnd, hangingRoom)
      : showPrimaryAxis || rightAxisActive ? plotBottom : Math.min(plotBottom, y(lowestMark) + hangingRoom),
    showCatTickRow, catBandH, plot,
    ...(pinned && underLine ? { floorPlot: { ...plot, h: plot.h + hangingReserve - hangingAt(plotH0, stackEnd) } } : {}),
    // The names may rise to the frame top, under the axis titles.
    ...(stair ? { stairTop: frame.plot.y + axisTitles.height } : {}),
    rightTickX: plot.x + plot.w + RIGHT_TICK_GAP,
    anomalyLabelX: plot.x + plot.w + rightAxisReserve + gutters.last + growthReserve + 4,
    y,
    y0: y(0),
    y2,
    ...(growthList.length > 0 ? {
      growth: {
        x: plot.x + plot.w + rightAxisReserve + GROWTH_GAP - 2, font: growthPlan.font, oneLine: growthPlan.oneLine,
        // Each statement takes its series' text twin: the line's ink, or that of the one column it states.
        items: growthList.map((item) => {
          const line = lines.find((s) => s.id === item.seriesId);
          const column = columns.length === 1 || item.level !== undefined ? columns.findIndex((s) => s.id === item.seriesId) : -1;
          const paint = line ? paints.line(line, lines.indexOf(line)) : column >= 0 ? paints.column(columns[column]!, column) : undefined;
          return paint ? { ...item, textPaint: seriesTextPaint(paint) } : item;
        }),
      },
    } : {}),
    forecast,
    forecastHeaderY: plot.y - totalsRow - forecastRow,
  };
}

/** Where a series turns from actual cells to per-cell forecast ones; a whole-series FC is keyed by its own dash or hatch. */
function comboForecastBoundaries(domain: ComboDomain): ForecastBoundary[] {
  const starts = new Map<string, { categoryIndex: number; lastActualIndex: number }>();
  for (const s of domain.data) {
    if (s.scenario === 'FC') continue;
    const start = s.vals.findIndex((val) => val.v !== null && val.scenario === 'FC');
    if (start > 0 && s.vals.slice(0, start).some((val) => val.v !== null)) {
      let actual = start - 1;
      if (s.kind === 'line' || s.kind === 'area') while (actual > 0 && s.vals[actual]!.v === null) actual--;
      starts.set(`${actual}:${start}`, { categoryIndex: start, lastActualIndex: actual });
    }
  }
  const transitions = [...starts.values()].sort((a, b) => a.categoryIndex + a.lastActualIndex - b.categoryIndex - b.lastActualIndex);
  const usedIds = new Set(domain.cats.map(category => category.id));
  return transitions.map(({ categoryIndex, lastActualIndex }) => {
    const categoryId = domain.cats[categoryIndex]!.id;
    let id = categoryId;
    if (transitions.filter(item => item.categoryIndex === categoryIndex).length > 1) {
      id = `${categoryId}:from:${lastActualIndex}`;
      while (usedIds.has(id)) id += ':2';
      usedIds.add(id);
    }
    return { categoryIndex, categoryId, id, lastActualIndex, labelled: false, divided: false };
  });
}
