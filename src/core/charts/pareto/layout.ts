import { a11yDescription } from '../../a11yDescription';
import { chartString } from '../../strings/pareto';
import { chartWording } from '../../strings';
import { structureCount } from '../../structureCounts';
/**
 * Pareto (registry type 'pareto') — sorted columns plus a
 * cumulative curve whose 100% point is the grand total.
 *
 * This module derives; it draws nothing. Every pixel comes from `layoutCombo`,
 * called with constructed input: one column series in the derived order, one
 * line series carrying the cumulative SHARES on an acknowledged secondary axis
 * pinned to 0-100%, a valueLine at the threshold and `highlight`
 * naming the vital few. There is no geometry arithmetic below.
 *
 * Three things this type refuses on purpose:
 *   - a supplied cumulative series or share cell (`PctCell`): the curve is the
 *     one claim the reader cannot check by eye, so it is always recomputed;
 *   - a sort option: descending IS the analysis;
 *   - an implied 80% rule: the threshold is a CONVENTION, drawn as a stated
 *     reference and never presented as a property of the data. When the data
 *     is not concentrated the exhibit says so instead of letting the shape
 *     imply it.
 */

import { formatAutomaticPercent } from '../../format';
import { engineFormatterFromExample } from '../../formatSpec';
import { authoredDecimals } from '../../formatPrecision';
import { NormalizeError, resolveSize } from '../../normalize/shared';
import { CARD_CLASS_WIDTH } from '../../sizing';
import { paintTokenColor, resolveTheme } from '../../theme';
import { valueAxisTitleText } from '../../axis';
import { isPctCell, type Cell, type Id } from '../../types/cell';
import type { Annotation } from '../../types/annotations';
import type { ChartData } from '../../types/data';
import type { ComboOptions, ParetoOptions } from '../../types/options';
import type { Geometry, LintWarning, Paint } from '../../types/scene';
import { layoutCombo, type ComboMarks } from '../combo/layout';
import { hostedLayout } from '../../normalize/innerRefusal';
import { FIRST_END_BELOW_TOTALS } from '../combo/endpoints';
import { CATEGORY_ROW_FROM_END, CATEGORY_ROW_VERTICAL } from '../../label/categoryRow';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { SECONDARY_FULL_DOMAIN } from '../combo/domain';
import { HIGHLIGHT_KEY, type HighlightKey } from '../combo/plot';
import { authoredNotes, legendRequired, withAuthoredFootnotes, type InternalFootnoteOptions } from '../../frame';
import { keepShownNotes } from '../../notes';
import { crowdedTailCut, TAIL_SHARE_PCT } from '../../paretoTail';
import { emptyIdRecord } from '../../idRecords';
import { HOST_CLAIMS, withUnprintedClaims, type HostClaims } from '../../claims/ids';

interface ParetoItem {
  id: Id;
  label?: string;
  /** Optional period for CAGR anchors; ranking still follows value. */
  date?: string;
  /** Counts or amounts. Shares are DERIVED and may not be authored. */
  value: number | null;
  rest?: boolean;
  fill?: string;
}

export interface ParetoData {
  items: ParetoItem[];
}

interface ParetoRestBucket {
  label: string;
  memberIds: Id[];
  value: number;
}

export interface ParetoDerived {
  /** Plotted order: descending by value, rest bucket last. */
  order: Id[];
  /** Sum of the PLOTTED values (after bucketing) — the cumulative curve's 100%. */
  total: number;
  values: Record<Id, number>;
  cumulative: Record<Id, number>;
  /** cum_i / total, in percent, on raw values — display rounding never feeds back. */
  cumulativeShare: Record<Id, number>;
  /** Every observed cause, descending: the population of the verdict. Equal to `order` unless a tail was collapsed into a rest column. */
  populationOrder: Id[];
  /** cum_i / total over the POPULATION, in percent — one entry per observed cause. */
  populationShare: Record<Id, number>;
  /** Each observed cause's own value, so the vital-few receipt names the numbers it added up; their count alone would always agree. */
  populationValue: Record<Id, number>;
  /** Smallest prefix of the population that reaches the threshold, the crossing cause included. Cause ids, never the rest column's. */
  vitalFew: Id[];
  /** The cause whose cumulative share first reaches the threshold; absent under `threshold: false`. */
  crossingId?: Id;
  /** The key's text node, where the key prints the crossing cause's share in place of the curve. */
  keyShareNodeId?: Id;
  /** `false` when the author drew no reference: no vital few, no highlight, no verdict. */
  threshold: number | false;
  /** false ⇒ the vital few is a majority of the OBSERVED CAUSES (no concentration), or there is no threshold. */
  concentrated: boolean;
  /** Columns actually painted as the vital few; never a rest column, never a subset lie. */
  highlighted: Id[];
  /** Vital-few causes with no column of their own because the tail was collapsed. */
  vitalFewInRest: number;
  /** true ⇒ the authored item order was not the plotted order. */
  reordered: boolean;
  restBucket?: ParetoRestBucket;
}

export type ParetoMarks = ComboMarks;

const VALUE_SERIES_ID = 'pareto:value';
const CUMULATIVE_SERIES_ID = 'pareto:cumulative';
const THRESHOLD_ANNOTATION_ID = 'pareto:threshold';
/** Vital few above this share of the observed causes show no concentration. Never a share of the drawn columns: topN would then change the verdict. */
const CONCENTRATION_MAX_SHARE = 0.5;

/** Narrowest column pitch at which a card drops its value axes: below it values crowd one another and the curve's labels lose their seats. */
const BARE_MIN_PITCH = 30;
/** The card's side gutter, as the frame draws it at card widths. */
const CARD_GUTTER = 16;

/** Rounding is for READING; the crossing test compares raw shares. */
const SHARE_EPS = 1e-9;


/** Whether the curve prints its share at index `i` (curveCells' marking; combo prints both ends). */
function curvePrints(curve: readonly Cell[], i: number, labels: ParetoOptions['labels']): boolean {
  if (i < 0 || labels === false || (typeof labels === 'object' && labels.point === false)) return false;
  const cell = curve[i];
  return i === 0 || i === curve.length - 1 ? typeof cell === 'number' : typeof cell === 'object' && cell !== null && 'label' in cell && cell.label === '${value}';
}

/** The curve's shares in whole points, the one format of the curve, the key, the description and the method note. */
const CURVE_SHARE_FORMAT = '48%';
const curveShareText = engineFormatterFromExample(CURVE_SHARE_FORMAT, undefined);

/**
 * The curve's cells with the labels it prints: its first share, the share
 * where it crosses the threshold, and its last unless a drawn right axis
 * already prints it; a label within two points of the one before it is
 * skipped, so a flat run near 100 % prints once.
 */
function curveCells(ids: readonly Id[], share: Record<Id, number>, crossingId: Id | undefined, axisShowsEnd = false): Cell[] {
  const last = ids.length - 1;
  // The end is 100% by construction; a drawn right axis already prints it.
  const endWanted = !axisShowsEnd || last === 0;
  const wanted = new Set([0, ids.findIndex((id) => id === crossingId), ...(endWanted ? [last] : [])].filter((i) => i >= 0));
  const printed = new Set<number>();
  let previous: number | undefined;
  for (const i of [...wanted].sort((a, b) => a - b)) {
    const value = share[ids[i]!]!;
    if (previous !== undefined && Math.abs(value - previous) < 2) continue;
    printed.add(i);
    previous = value;
  }
  return ids.map((id, i) => {
    const value = share[id]!;
    // The ends print by default; between them only a label the curve asks for.
    if (i === 0 || i === last) return printed.has(i) ? value : { number: value, label: false };
    return printed.has(i) ? { number: value, label: '${value}' } : value;
  });
}

const COUNT_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** A count as the key reads it: in words up to ten, as a figure above. */
function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n);
}

export function layoutPareto(
  data: ParetoData,
  options: ParetoOptions = {},
): Geometry<ParetoMarks, ParetoDerived> {
  const warnings: LintWarning[] = [];

  if (!data || !Array.isArray(data.items) || data.items.length === 0) {
    throw new NormalizeError('empty-data', 'items', 'pareto requires at least one item', undefined, undefined, ['data', 'items']);
  }

  // ---- fail closed on anything that would poison every derived number ----
  const seen = new Set<Id>();
  data.items.forEach((item, i) => {
    const path = `items[${i}]`;
    if (!item || typeof item !== 'object' || !item.id) {
      throw new NormalizeError('missing-id', path, 'each pareto item requires an id', undefined, undefined, ['data', 'items', i]);
    }
    if (seen.has(item.id)) {
      throw new NormalizeError('duplicate-id', path, `duplicate item id '${item.id}'`, undefined, undefined, ['data', 'items', i]);
    }
    seen.add(item.id);
    const raw = item.value as unknown as Cell;
    if (isPctCell(raw)) {
      throw new NormalizeError(
        'pareto-percent-input',
        `${path}.value`,
        `item '${item.id}' supplies a share; a Pareto derives every share from the plotted values`,
        'supply counts or amounts — cumulative shares are computed, never authored',
        undefined, ['data', 'items', i, 'value'],
      );
    }
    if (raw === null || raw === undefined) {
      throw new NormalizeError(
        'pareto-missing-value',
        `${path}.value`,
        `item '${item.id}' has no value; a missing cause cannot be part of a total`,
        "drop the item, or state 0 if the cause was measured and did not occur",
        undefined, ['data', 'items', i, 'value'],
      );
    }
    if (typeof raw !== 'number' || Number.isNaN(raw) || !Number.isFinite(raw)) {
      throw new NormalizeError(
        'pareto-nonfinite-value',
        `${path}.value`,
        `item '${item.id}' has a non-finite value (${String(raw)})`,
        'supply a finite number',
        undefined, ['data', 'items', i, 'value'],
      );
    }
    if (raw < 0) {
      throw new NormalizeError(
        'pareto-negative-value',
        `${path}.value`,
        `item '${item.id}' is negative (${raw}); cumulative share stops being monotone, so the curve would descend`,
        'use a waterfall or a variance chart for signed contributions',
        undefined, ['data', 'items', i, 'value'],
      );
    }
  });

  const threshold = options.threshold ?? 80;
  if (threshold !== false && (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 100)) {
    throw new NormalizeError(
      'pareto-threshold-range',
      'options.threshold',
      `threshold must be strictly between 0 and 100 (got ${String(threshold)})`,
      'the Pareto convention is 80',
    );
  }

  // ---- order: descending by value, ties by input order (stable) ----
  const authored = data.items.map((item, i) => ({
    ...item,
    label: item.label ?? item.id,
    value: item.value as number,
    i,
  }));
  const authoredRest = authored.filter(item => item.rest);
  const hasAuthoredRest = authoredRest.length > 0;
  const ranked = authored.filter(item => !item.rest).sort((a, b) => b.value - a.value || a.i - b.i);

  // ---- topN: keep the n largest, then the folded tail and authored rest ----
  let plotted = [...ranked, ...authoredRest];
  let restBucket: ParetoRestBucket | undefined;
  let foldedRestId: Id | undefined;
  // A long tail of near-zero causes folds by default: it decides nothing about the vital few, and its names crowd the axis.
  const autoFold = options.topN === undefined ? crowdedTailCut(ranked) : undefined;
  if (autoFold !== undefined) {
    warnings.push({
      code: 'pareto-tail-folded',
      severity: 'info',
      message: `${ranked.length - autoFold} of ${ranked.length} causes are under ${TAIL_SHARE_PCT}% of the total each — they are folded into 'Rest' so the remaining ${autoFold} columns keep their names`,
      suggest: `set topN: { n: ${ranked.length} } to keep every cause as its own column, or another topN.n to cut the tail elsewhere`,
    });
  }
  const topN = options.topN ?? (autoFold === undefined ? undefined : { n: autoFold, rest: true as const, restLabel: 'Rest' });
  if (topN?.threshold !== undefined) {
    warnings.push({
      code: 'pareto-topn-threshold-unsupported',
      severity: 'info',
      message: 'topN.threshold is not applied on a Pareto — the rank cut is topN.n',
      suggest: 'set topN.n to the number of causes to show individually',
    });
  }
  if (topN && topN.n > 0 && ranked.length > topN.n) {
    const kept = ranked.slice(0, topN.n);
    const dropped = ranked.slice(topN.n);
    let restId = 'rest';
    while (seen.has(restId)) restId = `_${restId}`;
    const value = dropped.reduce((sum, d) => sum + d.value, 0);
    const name = topN.restLabel ?? 'Rest';
    // The member count is the denominator of the verdict, and `methodNote: false` would take the footnote away, so the column says it.
    // A tail of one cause keeps that cause's own name and no count.
    const single = dropped.length === 1 && topN.restLabel === undefined;
    const columnLabel = single ? dropped[0]!.label : `${name} (${dropped.length})`;
    if (topN.showRestCount === false && !hasAuthoredRest && !single) {
      warnings.push({
        code: 'pareto-rest-count-forced',
        severity: 'info',
        message: `topN.showRestCount: false is not honoured on a Pareto — the ${dropped.length} causes inside '${name}' are the difference between the plotted columns and the population the concentration verdict is computed on`,
      });
    }
    // An authored rest is already the remainder column: the folded tail joins
    // it, so one column holds everything outside the named causes. It keeps the
    // authored label and gets no member count, because its own members are unknown.
    const joined = authoredRest[0];
    restBucket = { label: joined?.label ?? (single ? columnLabel : name), memberIds: dropped.map((d) => d.id), value };
    plotted = [
      ...kept,
      joined
        ? { ...joined, value: joined.value + value }
        : { id: restId, label: columnLabel, date: undefined, value, fill: undefined, i: Number.MAX_SAFE_INTEGER },
    ];
    if (!joined) foldedRestId = restId;
  }
  // The one remainder column: the authored rest, or the folded tail without one.
  const restColumnId = authoredRest[0]?.id ?? foldedRestId;

  // ---- total and shares: computed on raw values, in plotted order ----
  const total = plotted.reduce((sum, p) => sum + p.value, 0);
  if (!(total > 0)) {
    throw new NormalizeError(
      'pareto-zero-total',
      'items',
      `the plotted values sum to ${total}; every cumulative share would be 0/0`,
      'a Pareto needs at least one positive value',
      undefined, ['data', 'items'],
    );
  }

  const order: Id[] = plotted.map((p) => p.id);
  const values: Record<Id, number> = emptyIdRecord();
  const cumulative: Record<Id, number> = emptyIdRecord();
  const cumulativeShare: Record<Id, number> = emptyIdRecord();
  let running = 0;
  for (const p of plotted) {
    running += p.value;
    values[p.id] = p.value;
    cumulative[p.id] = running;
    cumulativeShare[p.id] = (running / total) * 100;
  }

  // Of the population, not of the drawn columns: collapsing a tail changes what is drawn, never what is concluded.
  // The cause that crosses the threshold counts.
  const populationOrder: Id[] = ranked.map((r) => r.id);
  const populationShare: Record<Id, number> = emptyIdRecord();
  const populationValue: Record<Id, number> = emptyIdRecord();
  let popRunning = 0;
  for (const r of ranked) {
    popRunning += r.value;
    populationShare[r.id] = (popRunning / total) * 100;
    populationValue[r.id] = r.value;
  }
  // `threshold: false`: the curve without a reference, so no cause crosses
  // anything and there is no vital few to count or paint.
  let crossIdx = -1;
  for (let k = 0; threshold !== false && k < ranked.length; k++) {
    if (populationShare[ranked[k]!.id]! >= threshold - SHARE_EPS) {
      crossIdx = k;
      break;
    }
  }
  const vitalFew = populationOrder.slice(0, crossIdx + 1);
  const crossingId = crossIdx < 0 ? undefined : populationOrder[crossIdx]!;
  const populationCount = ranked.length;
  const concentrated = threshold !== false && crossIdx >= 0 && vitalFew.length <= populationCount * CONCENTRATION_MAX_SHARE;
  const reordered = ranked.some((r, k) => r.i !== k);

  // A vital-few cause inside the rest column has no column to paint, so the shortfall is counted and disclosed.
  const plottedIds = new Set<Id>(order);
  const highlightable = vitalFew.filter((id) => plottedIds.has(id));
  const vitalFewInRest = vitalFew.length - highlightable.length;
  const highlighted = concentrated ? highlightable : [];
  if (concentrated && vitalFewInRest > 0) {
    warnings.push({
      code: 'pareto-vital-few-in-rest',
      severity: 'warn',
      message: `${vitalFewInRest} of the ${vitalFew.length} vital-few causes have no column of their own — they are inside '${restBucket?.label ?? 'the rest column'}', so the highlight names only ${highlightable.length} of them`,
      suggest: `raise topN.n to at least ${vitalFew.length} so every vital-few cause gets its own column`,
    });
  }

  // ---- lints ----
  if (hasAuthoredRest) warnings.push({ code: 'pareto-rest-unranked', severity: 'info', message: 'The authored rest counts in the total and is excluded from ranking. Concentration is computed over the named causes.' });
  if (threshold !== false && !concentrated) {
    warnings.push({
      code: 'pareto-no-concentration',
      severity: 'info',
      message: crossIdx < 0 ? `The named causes do not reach ${thresholdText(threshold, options.locale?.language)} of the total — no vital few is highlighted` : `${vitalFew.length} of ${populationCount} observed causes are needed to reach ${thresholdText(threshold, options.locale?.language)} — this distribution has no vital few`,
      suggest: 'a sorted column or bar chart states the same ranking without implying concentration',
    });
  }
  if (threshold !== false && threshold !== 80) {
    warnings.push({
      code: 'pareto-threshold-nonstandard',
      severity: 'info',
      message: `threshold is ${thresholdText(threshold, options.locale?.language)}, not the conventional 80% — the vital-few set and the reference rule follow the stated threshold`,
    });
  }
  if (plotted.length > 15 && !restBucket) {
    warnings.push({
      code: 'pareto-tail-crowded',
      severity: 'advice',
      message: `${plotted.length} columns: the tail is too narrow to read and adds nothing to the vital-few answer`,
      suggest: 'set topN: { n: 10, rest: true } to keep the total intact while showing the tail as one bucket',
    });
  }
  if (plotted.length === 1) {
    warnings.push({
      code: 'pareto-single-item',
      severity: 'info',
      message: 'one item is always 100% of itself; a Pareto over a single cause answers nothing',
      suggest: 'supply the other causes, or state the single value as a KPI',
    });
  }
  if (options.highlight !== undefined) {
    warnings.push({
      code: 'pareto-highlight-derived',
      severity: 'info',
      message: 'options.highlight is ignored on a Pareto — the highlight encodes the derived vital few',
    });
  }
  if ((options as { sort?: unknown }).sort !== undefined) {
    warnings.push({
      code: 'pareto-sort-ignored',
      severity: 'info',
      message: 'options.sort is ignored — a Pareto is descending by definition',
    });
  }

  // ---- constructed combo input: derived numbers only, no geometry ----
  const drawCumulative = options.cumulative !== false;
  // A zero prints as 0, not in the shared decimals ("0.0" reads as a rounded value).
  const hideRestColumn = topN?.rest === false && restColumnId !== undefined;
  const columnCells: Cell[] = plotted.map(p => hideRestColumn && p.id === restColumnId ? null : (p.fill || p.value === 0
    ? { number: p.value, ...(p.fill ? { fill: p.fill } : {}), ...(p.value === 0 ? { label: '0' } : {}) }
    : p.value));
  const series: NonNullable<ChartData['series']> = [
    {
      id: VALUE_SERIES_ID,
      label: options.unit ?? chartString(options, 'valueName'),
      kind: 'column',
      values: columnCells,
    },
  ];
  // On a card (480 px and narrower) both value axes give way to the plot: the marks print what the ticks say, and the cause names need
  // the width. An authored valueAxis.show or labels setting keeps the axes, and so do columns too narrow for their values to stand apart.
  const cardWidth = resolveSize(options.size, options.target).width;
  const bareAxes = drawCumulative && options.labels === undefined && options.valueAxis?.show === undefined
    && cardWidth <= CARD_CLASS_WIDTH && (cardWidth - 2 * CARD_GUTTER) / plotted.length >= BARE_MIN_PITCH;
  // With the right axis drawn its top tick reads 100%, so the curve's end
  // label would print the same figure twice; it prints only on a bare card.
  const curve = drawCumulative ? curveCells(plotted.map((p) => p.id), cumulativeShare, crossingId, !bareAxes) : [];
  if (drawCumulative) {
    series.push({
      id: CUMULATIVE_SERIES_ID,
      label: chartString(options, 'cumulative'),
      kind: 'line',
      // On an axis of its own, or the bars would shrink to some 30% of the plot against the running total.
      axis: 'secondary',
      // One decimal count for the whole curve column (percent, whole points).
      format: CURVE_SHARE_FORMAT,
      // Neither the token of the vital-few columns, which the curve would seem to belong to, nor a series rank. `ColorRole` has no 'ink'.
      fill: paintTokenColor(resolveTheme(options.theme), 'markInk'),
      // The end label is the share at its point ("100%"). The engine
      // adds no name to it; the last share is exactly 100 (same order, same sum).
      values: curve,
    });
  }

  const annotations: Annotation[] = [...(options.annotations ?? [])];
  let thresholdLine: Extract<Annotation, { kind: 'valueLine' }> | undefined;
  if (drawCumulative && threshold !== false) {
    annotations.push(thresholdLine = {
      kind: 'valueLine',
      id: THRESHOLD_ANNOTATION_ID,
      // Under a drawn left axis the label sits over the rule at its start, where the curve has not yet climbed, so the right margin goes
      // to the plot. On a bare card it shares the right gutter that the curve's 100% end label takes.
      axis: 'secondary',
      value: threshold,
      label: thresholdText(threshold, options.locale?.language),
      side: (options.valueAxis?.show ?? !bareAxes) ? 'left' : 'right',
    });
  } else if (!drawCumulative) {
    warnings.push({
      code: 'pareto-cumulative-off',
      severity: 'info',
      message: threshold === false
        ? 'cumulative: false — the curve is withheld'
        : `cumulative: false — the curve and the ${thresholdText(threshold, options.locale?.language)} reference rule are both withheld; a rule drawn across bare columns would read as a comparison against each column`,
      suggest: 'leave cumulative on to answer "how many causes reach the threshold"',
    });
  }

  const footnotes = authoredNotes(options);

  // The left axis title, as line, column and bar draw it: the authored one,
  // or 'Measure, unit' where the theme derives value-axis titles.
  const primaryTitle = valueAxisTitleText(resolveTheme(options.theme), options.axisTitles?.primary, options, options.unit);

  const curveTitled = drawCumulative && highlighted.length === 0;
  const topCount = /^de(?:[-_]|$)/i.test(options.locale?.language ?? '') ? chartString(options, 'numberCount', { v1: highlighted.length }) : countWord(highlighted.length);
  // The highlight's key item; it carries the vital few's share where the curve does not print it.
  const topKey = (curveShows: boolean) => chartString(options, 'paretoTop', { v1: topCount, v2: curveShows
    ? '' : `: ${curveShareText(populationShare[highlighted.at(-1)!]!)}` });
  // A concentrated Pareto reads columns and curve as one measure, so 100 % sits level with the total. A flat distribution keeps the
  // column-capped axis, where its equal columns would otherwise shrink to a sliver.
  const totalScaled = drawCumulative && (options.totalScale ?? (concentrated && options.valueAxis?.min === undefined && options.valueAxis?.max === undefined));
  // A cause's cumulative share, and at the crossing cause the share the vital few reach, print as one text.
  const shareClaims = (id: Id) => [`pareto:cumshare:${id}`, ...(id === crossingId ? ['pareto:vitalFew'] : [])];
  const plottedAt = new Map(plotted.map((p, i) => [p.id, i] as const));
  const curvePrinted = (id: Id) => curvePrints(curve, plottedAt.get(id) ?? -1, options.labels);
  // The causes whose share the threshold rule's label prints in place of the curve's (set below).
  const ruleCarries = new Set<Id>();
  // A curve point names its share where the curve prints it there; the threshold rule's label names the shares it carries.
  const claimsOf: HostClaims = (request) => {
    const id = request.owner.categoryId;
    if (request.kind === 'point' && request.owner.seriesId === CUMULATIVE_SERIES_ID && id !== undefined) return curvePrinted(id) ? shareClaims(id) : undefined;
    if (request.id === `valueLine:${THRESHOLD_ANNOTATION_ID}` && ruleCarries.size > 0) return [...ruleCarries].flatMap(shareClaims);
    return undefined;
  };
  const comboOptions: ComboOptions & { [HOST_CLAIMS]?: HostClaims; defaultFormat?: string; [FIRST_END_BELOW_TOTALS]?: boolean; [CATEGORY_ROW_FROM_END]?: boolean; [CATEGORY_ROW_VERTICAL]?: boolean; [SECONDARY_FULL_DOMAIN]?: readonly [number, number] } = {
    [SECONDARY_FULL_DOMAIN]: totalScaled ? [0, total] : undefined,
    ...stripParetoOnly(options),
    [HOST_CLAIMS]: claimsOf,
    [CATEGORY_ROW_FROM_END]: false,
    // Cause names that must rotate stand vertical, whole, each in its column.
    // Only on a pinned height: with the height left to the chart, the taller vertical row moves the
    // automatic height search and costs totals their seats (revenue-concentration at 320 and 400).
    ...((options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === true ? { [CATEGORY_ROW_VERTICAL]: true } : {}),
    // The curve reads at its start, its threshold crossing and its end, whatever combo's line default is.
    valueLabels: 'ends',
    // The first point repeats the first bar's share: it ranks below the bar totals.
    [FIRST_END_BELOW_TOTALS]: true,
    footnotes,
    annotations,
    // Empty where a majority of the causes would light up: that paints a concentration the distribution does not have.
    highlight: highlighted,
    // The colour is all that says which causes reach the threshold, so its key stays whatever `legend` says.
    ...(highlighted.length > 0
      ? {
          [HIGHLIGHT_KEY]: {
            // The share the vital few reach prints once, on the curve where it
            // prints there, else in the key.
            highlighted: topKey(curvePrinted(highlighted.at(-1)!)),
            // The rest group is every column outside the top ones, not the pooled "Others" column.
            rest: chartWording(options, 'others', chartString(options, 'outsideTop', { v1: topCount })),
            legend: legendRequired(options.legend, warnings, 'pareto', resolveTheme(options.theme), 'the column colours mark the causes that reach the threshold'),
            // the key names the curve too, in place of the right axis title.
            ...(drawCumulative ? { line: chartString(options, 'cumulativeKey') } : {}),
          } satisfies HighlightKey,
        }
      : {}),
    // The cumulative curve rides an acknowledged secondary axis pinned
    // to [0, 100]. Without the curve there is no second scale at all.
    ...(drawCumulative
      ? { secondaryAxis: { acknowledge: true as const, domain: [0, 100] as [number, number], ...(bareAxes ? { show: false } : {}) } }
      : { secondaryAxis: undefined }),
    // Scaled to the total, the left axis tops out where the curve reaches 100 %.
    valueAxis: { ...options.valueAxis, show: options.valueAxis?.show ?? !bareAxes, ...(totalScaled ? { min: 0, max: total } : {}) },
    // The right axis says what the curve is; its title carries the curve's swatch.
    // with the highlight key, the curve's line item there names it instead.
    ...(primaryTitle || curveTitled
      ? { axisTitles: { ...(primaryTitle ? { primary: primaryTitle } : {}), ...(curveTitled ? { secondary: chartString(options, 'cumulativeAxis') } : {}) } }
      : {}),
  };

  const comboData = {
    categories: plotted.map((p) => ({ id: p.id, label: p.label, date: p.date })),
    series,
  } as ChartData;
  const render = () => {
    // A registered note pass can add engine notes. Only the original authored subset keeps a number.
    const inner = withAuthoredFootnotes(comboOptions, footnotes, (options as InternalFootnoteOptions).authoredFootnotes ?? options.footnotes);
    // The columns and the curve are derived data: a combo refusal names a pareto option it was handed, or nothing.
    // The curve's cells and the key change between two runs: each run hands over its own data, so none reads the scales of another.
    return hostedLayout(options, inner, () => layoutCombo({ ...comboData }, inner));
  };

  // A curve point on the threshold rule that prints the rule's own share says the rule's label twice, side by side: the rule's label
  // carries it. The key keeps the wording it was given above.
  if (thresholdLine && threshold !== false) {
    curve.forEach((cell, i) => {
      const value = typeof cell === 'number' ? cell : cell !== null && typeof cell === 'object' && 'number' in cell ? cell.number : undefined;
      const prints = typeof cell === 'number' || (cell !== null && typeof cell === 'object' && 'label' in cell && cell.label === '${value}');
      if (prints && value !== undefined && curveShareText(value) === thresholdText(threshold)) {
        curve[i] = { number: value, label: false };
        ruleCarries.add(plotted[i]!.id);
      }
    });
  }
  let geo = render();
  // Where a tall first column takes the seat at the rule's start, the left label would fall back to the left margin, beside count ticks
  // it is not read against; it then returns to the right of the plot.
  if (thresholdLine?.side === 'left') {
    const seat = geo.labels.find((l) => l.id === `valueLine:${THRESHOLD_ANNOTATION_ID}`);
    if (!seat || seat.hidden !== undefined || !/^(insideEnd|lineEndShifted|lineEndLow|insideEndLow)/.test(seat.slot)) {
      thresholdLine.side = 'right';
      geo = render();
    }
  }
  // Vertical names take plot height from the columns: where they cost a value its seat, the row turns 45° or carries ranks.
  if (comboOptions[CATEGORY_ROW_VERTICAL] && geo.warnings.some((w) => w.code === 'category-labels-rotated' && w.message.includes('-90°'))) {
    const hiddenValues = (g: typeof geo) => g.labels.filter((l) => l.hidden && (l.kind === 'grandTotal' || l.kind === 'point')).length;
    comboOptions[CATEGORY_ROW_VERTICAL] = false;
    const flat = render();
    if (hiddenValues(flat) < hiddenValues(geo)) geo = flat;
    else comboOptions[CATEGORY_ROW_VERTICAL] = true;
  }
  // The share the vital few reach prints once. Where the curve's label there lost its seat (a
  // total-scaled curve that starts on a crowded first column), the key carries it.
  const key = (comboOptions as { [HIGHLIGHT_KEY]?: HighlightKey })[HIGHLIGHT_KEY];
  if (key && key.highlighted === topKey(true)
    && geo.labels.some((l) => l.id === `point:${CUMULATIVE_SERIES_ID}:${highlighted.at(-1)}` && l.hidden !== undefined && l.hidden !== 'redundant')) {
    key.highlighted = topKey(false);
    curve[plottedAt.get(highlighted.at(-1)!)!] = { number: cumulativeShare[highlighted.at(-1)!]!, label: false };
    geo = render();
  }
  const unnamed = unnamedColumns(geo, plotted);
  if (unnamed.length > 0) {
    // Read off the page, as the frame's line cap can cut a note: a name still printed somewhere is info, a nameless column is a warning.
    const printed = pageText(geo);
    const lost = unnamed.filter((u) => !printed.includes(u.label));
    warnings.push({
      code: 'pareto-category-label-omitted',
      severity: lost.length > 0 ? 'warn' : 'info',
      message:
        `${unnamed.length} of ${plotted.length} columns have no room for their axis label: ` +
        unnamed.map((u) => `'${u.label}'`).join(', ') +
        (lost.length > 0 ? ` — ${lost.length} of them are NOT named anywhere on the exhibit` : ''),
      suggest: 'shorten the labels, widen the canvas, or aggregate the tail with topN',
    });
  }

  // The cumulative ink crosses combo as a document colour; its nodes get their token back here.
  geo.scene = geo.scene.map((node) => {
    if (node.owner.seriesId !== CUMULATIVE_SERIES_ID) return node;
    const paints = node as Partial<Record<'fill' | 'stroke' | 'ink', Paint>>;
    const inked = (['fill', 'stroke', 'ink'] as const).filter((key) => paints[key] && 'css' in paints[key]).map((key) => [key, { token: 'markInk' }]);
    // The curve starts inside the tallest column: without its casing over the columns it reads about 2.2:1 there.
    return { ...node, ...Object.fromEntries(inked), ...(node.t === 'path' && node.part === 'lineCasing' ? { overFills: true as const } : {}) };
  });

  // Where the curve does not print the share the vital few reach, the key does. Its share is the
  // last highlighted cause's, so the key carries the crossing cause's share only when that is the crossing cause.
  const keyShareNodeId = key && key.highlighted === topKey(false) && crossingId !== undefined && highlighted.at(-1) === crossingId
    ? geo.legend?.items.find((item) => highlighted.some((id) => item.id === `key:${VALUE_SERIES_ID}:${id}`))?.labelId
    : undefined;
  // The curve prints its start, crossing and end shares; the others are computed and not printed.
  const printed = (id: Id) => curvePrinted(id) || ruleCarries.has(id) || (keyShareNodeId !== undefined && id === crossingId);
  const unprinted = [
    ...order.filter((id) => !printed(id)).map((id) => `pareto:cumshare:${id}`),
    ...(crossingId !== undefined && !printed(crossingId) ? ['pareto:vitalFew'] : []),
  ];

  return withUnprintedClaims({
    ...geo,
    type: 'pareto',
    // No value-label floor: a narrow card staggers its values and lists the rest in a note, so a floor refused charts that read.
    derived: {
      order,
      total,
      values,
      cumulative,
      cumulativeShare,
      populationOrder,
      populationShare,
      populationValue,
      vitalFew,
      ...(crossingId === undefined ? {} : { crossingId }),
      ...(keyShareNodeId === undefined ? {} : { keyShareNodeId }),
      threshold,
      concentrated,
      highlighted,
      vitalFewInRest,
      reordered,
      ...(restBucket ? { restBucket } : {}),
      // In Pareto's own words: combo's secondaryDomain and stackTotals stay out of the record.
      ...((geo.derived as { secondaryDomain?: [number, number] }).secondaryDomain
        ? { shareAxisDomain: (geo.derived as { secondaryDomain?: [number, number] }).secondaryDomain }
        : {}),
    },
    a11y: a11yDescription(options, ['Pareto chart', 'Pareto-Diagramm'], [structureCount('causes', populationCount, undefined, options)], {
      counts: [structureCount('causes', populationCount, chartString(options, 'sortedCauses', { v1: populationCount })),
        ...(threshold !== false && crossingId !== undefined ? [
          structureCount('causes', vitalFew.length, concentrated ? chartString(options, 'firstCount', { v1: vitalFew.length }) : chartString(options, 'causesOfCount', { v1: vitalFew.length, v2: populationCount })),
        ] : []),
        ...(restBucket ? [structureCount('columns', plotted.length - (hideRestColumn ? 1 : 0), undefined, options), structureCount('causes', restBucket.memberIds.length, chartString(options, 'smallerCauses', { v1: restBucket.memberIds.length }))] : [])],
    }),
    // Columns and cumulative share are one measure in two forms, and Pareto acknowledged the axis, so combo's caution is dropped.
    warnings: [...geo.warnings.filter((w) => w.code !== 'dual-axis'), ...warnings],
  }, unprinted);
}

/** Every string the reader can actually see on the finished exhibit. */
function pageText(geo: { scene: { t: string; lines?: string[] }[] }): string {
  return geo.scene
    .filter((n) => n.t === 'text')
    .flatMap((n) => n.lines ?? [])
    .join(' ');
}

interface PlottedItem {
  id: Id;
  label: string;
  value: number;
}

/** Columns whose category label the solver could not place. */
function unnamedColumns(
  geo: { labels: { kind: string; hidden?: string; owner: { categoryId?: Id } }[] },
  plotted: PlottedItem[],
): PlottedItem[] {
  const hidden = new Set(
    geo.labels
      .filter((l) => l.kind === 'category' && l.hidden !== undefined)
      .map((l) => l.owner.categoryId),
  );
  return plotted.filter((p) => hidden.has(p.id));
}

/** The threshold as applied: rounded (80.04 as "80.0%"), a reader would derive another vital few than the one highlighted. */
function thresholdText(v: number, locale?: string): string {
  return formatAutomaticPercent(v, authoredDecimals(v), false, locale);
}

/** Pareto-only keys never reach combo; `sort` and `highlight` are decided here. */
function stripParetoOnly(options: ParetoOptions): ComboOptions {
  const {
    threshold: _threshold,
    cumulative: _cumulative,
    topN: _topN,
    highlight: _highlight,
    footnotes: _footnotes,
    annotations: _annotations,
    ...rest
  } = options as ParetoOptions & { sort?: unknown };
  const out = keepShownNotes(options, { ...rest }) as ComboOptions & { sort?: unknown };
  delete out.sort;
  delete (out as { secondaryAxis?: unknown }).secondaryAxis;
  return out as ComboOptions;
}
