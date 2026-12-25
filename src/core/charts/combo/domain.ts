import type { StringsSpec } from '../../types/options';
/**
 * Combo phase 1: options and data in, the series by role, the
 * formats per scale group, the column stacks and both value domains out.
 * Nothing here knows a pixel.
 */

import { cellFields, hasActualCategoryValue, normalizeCategorySeries } from '../categorySeries';
import { breakUnsupported, chartPalette, chartTheme } from '../chartEnv';
import { defaultMeasurer } from '../../text';
import { requestMemo } from '../../layoutPlan';
import { DENSE_CATEGORY_COUNT } from '../../denseCharts';
import { tickFormatter } from '../../axis';
import { cleanSum } from '../../geometry';
import { formatAutomaticPercent, formatShare } from '../../format';
import { roundingUnavailable, shareRoundingNotes, sumConsistentShares, type RoundingAdjustment } from '../../shareRounding';
import { comboValueLabels, drawsShares } from './endpoints';
import { unitConflict, unitConflictRefusal } from '../../schema/units';
import { defaultSetSpec, engineFormatterFromExample, formatStatWithSpec, formatWithSpec, parseFormatExample, ruleStatistics, percentRasterFormatter, roundedNumber, seriesRasterFormatter } from '../../formatSpec';
import { averageMarkerLine, averageMarkerMean, averageMarkerSpan, averageMarkerScope, averageOfUnaddedSums, plottedMean, warnIncompleteStacks } from '../band/stacks';
import { anomalyCorridor, anomalyModel, refuseAnomalySpec } from '../column/anomaly';
import type { LineAnomaly } from '../line/model';
import {
  NormalizeError,
  normalizeScenario,
  resolveHighlight,
  resolveSize,
} from '../../normalize/shared';
import { applyAxisBounds, applyTickStep, linearScale, niceDomain } from '../../scale';
import type { Annotation } from '../../types/annotations';
import { type Id } from '../../types/cell';
import { stackAdds } from '../../stackAdds';
import { runningPeriodIds } from '../../partialPeriod';
import type { Category, ChartData } from '../../types/data';
import type { AxisRuler, ComboOptions, LineInterpolation } from '../../types/options';
import type { LintWarning } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { valueLineExtent, type ValueLineExtent } from '../../valueLineDomain';
import { applyCategoryViewport, liveWindowOptions, viewportMeanSpan } from '../../viewport';
import type { ComboDomain, ComboEnv, NormSer, NormVal } from './model';
import { maxOf } from '../../arrays';
import { emptyIdRecord } from '../../idRecords';
import { checkPointBudget, COMBO_LIMIT } from '../../itemBudget';

/** Resolve the options once: theme, palette, size, measurer and highlights. */
export function resolveComboEnv(options: ComboOptions, warnings: LintWarning[]): ComboEnv {
  breakUnsupported('combo', options, warnings);
  const theme = chartTheme(options);
  const paletteRamp = chartPalette(theme, options.palette, warnings);
  return {
    theme,
    palette: paletteRamp ? options.palette : undefined,
    size: resolveSize(options.size),
    measure: options.measure ?? defaultMeasurer,
    highlights: new Set(resolveHighlight(options.highlight)),
    density: options.labelDensity ?? 'smart',
  };
}

/** A null breaks a line by default, as on line. */
function normalizeComboData(data: ChartData): { cats: Category[]; seriesNorm: NormSer[] } {
  const { cats, series } = normalizeCategorySeries('combo', data, (s, cells): NormSer => ({
    id: s.id,
    label: s.label ?? s.id,
    role: s.role ?? 'data',
    kind: s.kind ?? 'column',
    axis: s.axis ?? 'primary',
    scenario: normalizeScenario(s.scenario as string | undefined, `series[${s.id}].scenario`),
    colorRole: s.colorRole,
    fill: s.fill,
    format: s.format,
    unit: s.unit,
    lineStyle: s.lineStyle,
    marker: s.marker,
    smooth: s.smooth,
    interpolateGaps: s.interpolateGaps ?? false,
    vals: cells.map((cell, ci) => cellFields(cell, `series[${s.id}].values[${ci}]`)),
  }));
  return { cats, seriesNorm: series };
}

/** A percent ruler relabels the primary scale. Otherwise, a line or area can request its own scale. */
function comboAxisGate(options: ComboOptions, seriesNorm: readonly NormSer[], columns: NormSer[], lines: NormSer[], warnings: LintWarning[]) {
  const secOpt = options.secondaryAxis as
    | { ruler?: AxisRuler; domain?: [number, number]; format?: string; show?: boolean }
    | undefined;
  const rulerRequested = secOpt?.ruler;
  let ruler: { total: number; intervals: number } | undefined;
  if (rulerRequested) {
    if (!Number.isFinite(rulerRequested.total) || rulerRequested.total <= 0) {
      warnings.push({
        code: 'combo-ruler-total-invalid',
        severity: 'error',
        message: `secondaryAxis.ruler.total must be positive and finite (got ${String(rulerRequested.total)}) — ruler not drawn`,
        suggest: 'pass the grand total the percentages refer to',
      });
    } else {
      ruler = { total: rulerRequested.total, intervals: Math.max(1, Math.round(rulerRequested.ticks ?? 5)) };
    }
  }
  if (ruler) {
    const demoted = seriesNorm.filter(s => s.axis === 'secondary');
    if (demoted.length > 0) {
      for (const s of demoted) s.axis = 'primary';
      const ids = demoted.map(s => `'${s.id}'`).join(', ');
      warnings.push({
        code: 'secondary-axis-ignored',
        severity: 'warn',
        message: `secondaryAxis.ruler takes precedence and keeps ${ids} on the primary scale.`,
        suggest: `Remove axis: 'secondary' from ${ids} to make the primary scale explicit.`,
        field: ['data', 'series', seriesNorm.indexOf(demoted[0]!), 'axis'],
      });
    }
  }
  for (const s of [...columns, ...seriesNorm.filter((s) => s.role === 'reference' && s.kind === 'column')]) {
    if (s.axis === 'secondary') {
      s.axis = 'primary';
      warnings.push({
        code: 'dual-axis',
        severity: 'warn',
        message: `${s.role === 'reference' ? 'reference' : 'column'} series '${s.id}' ${s.role === 'reference' ? "needs kind: 'line' to" : 'cannot'} use the secondary axis — treated as primary`,
        owner: { seriesId: s.id },
      });
    }
  }
  const secondaryRequested = lines.filter((s) => s.axis === 'secondary');
  const secondaryActive = secondaryRequested.length > 0;
  // A reference reads against the right scale of a line or area; it draws no scale of its own.
  if (!secondaryActive) for (const s of seriesNorm) {
    if (s.role !== 'reference' || s.axis !== 'secondary') continue;
    s.axis = 'primary';
    warnings.push({
      code: 'secondary-axis-ignored',
      severity: 'warn',
      message: `reference series '${s.id}' stays on the primary scale: no line or area series draws a secondary scale`,
      suggest: `set axis: 'secondary' on the line series '${s.id}' refers to, or remove axis from '${s.id}'`,
      field: ['data', 'series', seriesNorm.indexOf(s), 'axis'],
    });
  }
  if (secondaryActive) {
    warnings.push({
      code: 'dual-axis',
      severity: 'warn',
      message: `secondary axis in use — dual-axis charts invite misreading; ${secOpt?.domain ? 'the secondary scale follows its authored domain' : 'tick rows are synced to the primary axis'}`,
    });
  }
  return { secOpt, ruler, secondaryRequested, secondaryActive };
}

/** Whether a combo draws a second value scale (the chart ID combo.dual-axis): the axis gate's own decision. */
export function comboDrawsSecondaryAxis(data: ChartData, options: ComboOptions): boolean {
  const series = (data.series ?? []).filter((s) => (s.role ?? 'data') !== 'reference')
    .map((s) => ({ ...s, kind: s.kind ?? 'column' }) as unknown as NormSer);
  return comboAxisGate(options, series, series.filter((s) => s.kind === 'column'), series.filter((s) => s.kind !== 'column'), []).secondaryActive;
}

/** A line or area on the primary scale that does not print every value (valueLabels short of 'all', or point labels off). */
function primaryLinesUnlabelled(options: ComboOptions, lines: readonly NormSer[], secondaryActive: boolean): boolean {
  const onPrimary = lines.some((s) => !(secondaryActive && s.axis === 'secondary'));
  const pointsOff = typeof options.labels === 'object' && options.labels?.point === false;
  return onPrimary && (pointsOff || comboValueLabels(options) !== 'all');
}

/**
 * The series drawn against one scale declare one unit. The
 * primary scale carries options.unit, else the first unit a series on it
 * declares; the secondary scale carries its own unit. The first series that
 * declares another is refused with its path and the fix combo supports.
 */
function comboUnitConflicts(options: ComboOptions, seriesNorm: NormSer[], dataSeries: NormSer[], secondaryActive: boolean, warnings: LintWarning[]): void {
  const scales = [
    { series: dataSeries.filter((s) => !secondaryActive || s.axis !== 'secondary'), unit: options.unit, name: 'the primary axis', secondary: false },
    { series: secondaryActive ? dataSeries.filter((s) => s.axis === 'secondary') : [], unit: undefined, name: 'the secondary axis', secondary: true },
  ];
  for (const scale of scales) {
    const conflict = unitConflict(scale.series, scale.unit);
    if (!conflict) continue;
    const s = scale.series[conflict.index]!;
    warnings.push(unitConflictRefusal(conflict, s.id, seriesNorm.indexOf(s), scale.name, s.kind === 'column' || scale.secondary
      ? `give the ${scale.secondary ? 'secondary' : 'column'} series one unit, or show the measure in its own chart`
      : `set axis: 'secondary' on series '${s.id}' and title its scale in axisTitles.secondary`, scale.unit));
  }
}

/** 1/2/2.5/3/5/10 ladder step, local to the
 *  secondary-axis tick sync — core niceStep lacks the 2.5 mantissa. */
function ladderStepUp(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const base = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 3, 5, 10]) {
    if (m * base >= raw - base * 1e-9) return m * base;
  }
  return 10 * base;
}

/** Snap synced secondary ticks to the grid (no 0.30000000000000004 labels). */
function roundTick(v: number): number {
  return Number(v.toFixed(10));
}

/** Mean over all primary-axis line values (valueLine default for line-only combos). */
function primaryLineMean(
  series: { axis: string; vals: { v: number | null }[] }[],
  secondaryActive: boolean,
): number | undefined {
  let sum = 0;
  let n = 0;
  for (const s of series) {
    if (secondaryActive && s.axis === 'secondary') continue;
    for (const val of s.vals) {
      if (val.v === null) continue;
      sum += val.v;
      n++;
    }
  }
  return n > 0 ? sum / n : undefined;
}

function comboStacks(cats: Category[], columnSeries: NormSer[]) {
  const stackTotals: Record<Id, number> = emptyIdRecord();
  const posTop: number[] = [];
  const negBot: number[] = [];
  const anyByCat: boolean[] = [];
  const totalColumns: (NormSer | undefined)[] = [];
  let lo = 0;
  let hi = 0;
  cats.forEach((c, ci) => {
    let p = 0;
    let n = 0;
    let populated = 0;
    let drawn = 0;
    let lastPopulated: NormSer | undefined;
    let lastDrawn: NormSer | undefined;
    for (const s of columnSeries) {
      const v = s.vals[ci]!.v;
      if (v === null) continue;
      populated++;
      lastPopulated = s;
      if (v !== 0) { drawn++; lastDrawn = s; }
      if (v >= 0) p += v;
      else n += v;
    }
    posTop[ci] = p;
    negBot[ci] = n;
    anyByCat[ci] = populated > 0;
    totalColumns[ci] = populated === 1 ? lastPopulated : drawn === 1 ? lastDrawn : undefined;
    // Exact: the total label and the description round once, at print time.
    if (columnSeries.length > 0) stackTotals[c.id] = cleanSum([p, n]);
    lo = Math.min(lo, n);
    hi = Math.max(hi, p);
  });
  return { stackTotals, posTop, negBot, anyByCat, totalColumns, lo, hi };
}

/**
 * The value lines a combo draws on one axis, as an extent. The chart has two
 * value axes and a line names the one it sits on (default primary). A
 * secondary line counts only when the chart draws a second value scale.
 */
function axisValueLines(
  annotations: readonly Annotation[] | undefined,
  axis: 'primary' | 'secondary',
): ValueLineExtent | null {
  return valueLineExtent(annotations, axis);
}

type Gate = ReturnType<typeof comboAxisGate>;

/**
 * The primary domain (zero always included; label headroom) and its ticks.
 * Bounding the primary snap can change the primary tick COUNT; the secondary
 * lattice re-derives from that count by design (count sync), staying
 * step-minimal on its 1/2/2.5/5/10 ladder — the secondary domain itself is
 * deliberately NOT waste-bounded (count sync makes 15% unachievable in
 * general).
 * Mixed-sign domains snap BOTH edges, so the raw-mark envelope can drop to
 * 0.70 while each side clears the 0.15 cap. The ink-envelope gate measures
 * marks PLUS value labels, and the label band over the extreme bars is what
 * carries the shapes the snap leaves wide. Capping the SUM here would crush
 * the label air over small-magnitude extremes and lose a top value label to
 * all-candidates-collide: a label traded for geometry. That the defaults plus
 * labels satisfy the 0.80 floor is measured, not assumed.
 */
function primaryDomain(options: ComboOptions, gate: Gate, extent: { lo: number; hi: number; dataHi: number }, fmt: (v: number) => string, warnings: LintWarning[]): Pick<ComboDomain, 'dLo' | 'dHi' | 'pticks' | 'stepTicks'> {
  const { lo, hi, dataHi } = extent;
  const { ruler } = gate;
  const va = options.valueAxis ?? {};
  const lo2 = lo < 0 ? lo * 1.08 : 0;
  let hi2 = hi > 0 ? hi * 1.08 : 0;
  if (lo2 === 0 && hi2 === 0) hi2 = 1;
  let [dLo, dHi] = niceDomain(lo2, hi2, 5, { dataExtent: [lo, hi], maxWasteFraction: 0.15 });
  // user min/max may never clip data
  [dLo, dHi] = applyAxisBounds([dLo, dHi], [Math.min(lo, 0), Math.max(hi, 0)], va, warnings);
  // The ruler's whole point is that the top tick row IS 100% of ruler.total,
  // so the domain is pinned to it rather than niced. Data still may never be
  // clipped: if it exceeds the declared total the ladder simply continues past
  // 100% and says so, instead of the top row quietly meaning something else.
  if (ruler) {
    dLo = Math.min(0, lo);
    dHi = Math.max(ruler.total, hi);
    if (dataHi > ruler.total) {
      warnings.push({
        code: 'combo-ruler-total-exceeded',
        severity: 'warn',
        message: `plotted values reach ${fmt(dataHi)}, above the declared ruler total ${fmt(ruler.total)} — the percent ladder continues past 100%`,
        suggest: 'pass the true grand total as secondaryAxis.ruler.total',
      });
    }
  }
  // Ticks depend only on the domain, so sync before any pixel work.
  const stepped = applyTickStep([dLo, dHi], va.tickStep, warnings);
  [dLo, dHi] = stepped.domain;
  let pticks = stepped.ticks ?? linearScale([dLo, dHi], [0, 1]).ticks(5);
  if (pticks.length < 2) pticks = [dLo, dHi];
  // With a ruler the percent ladder drives the rows, not the count values:
  // the reader's ladder is 0/20/…/100%, and the left-hand count ticks land
  // wherever that puts them (generally not round — truthful, and the reason
  // the primary axis stays off by default).
  if (!stepped.ticks && ruler) {
    pticks = Array.from({ length: ruler.intervals + 1 }, (_, i) =>
      roundTick(dLo + ((dHi - dLo) * i) / ruler.intervals),
    );
  } else if (!stepped.ticks && gate.secondaryActive && (va.min !== undefined || va.max !== undefined) && !(options as { [SECONDARY_FULL_DOMAIN]?: unknown })[SECONDARY_FULL_DOMAIN]
    && (pticks[0] !== dLo || pticks[pticks.length - 1] !== dHi)) {
    // A second scale reads off the same rows, so they run the whole scale: an authored
    // bound between two ticks moves the rows, it is not left above them. A Pareto total
    // is not a bound the reader asked to see; its round ticks stay.
    const step = pinnedStep(dLo, dHi, pticks.length - 1);
    pticks = Array.from({ length: Math.round((dHi - dLo) / step) + 1 }, (_, i) => Number((dLo + step * i).toPrecision(12)));
  }
  return { dLo, dHi, pticks, stepTicks: stepped.ticks };
}

/**
 * A dual-axis combo without the value-axis bounds that its data passes. Such a bound pins nothing, and a scale that ends
 * at the data maximum has no round ticks and no shared zero row, so the axis draws as without the bound.
 */
function withoutPassedBounds(options: ComboOptions, gate: Gate, extent: { lo: number; hi: number }, warnings: LintWarning[]): ComboOptions {
  if (!gate.secondaryActive || BOUNDS_AS_GIVEN in options || (options as { [SECONDARY_FULL_DOMAIN]?: unknown })[SECONDARY_FULL_DOMAIN]) return options;
  const axis = { ...options.valueAxis };
  let kept = options;
  for (const [bound, end] of [['min', Math.min(extent.lo, 0)], ['max', Math.max(extent.hi, 0)]] as const) {
    if (axis[bound] === undefined || (bound === 'min' ? axis[bound] <= end : axis[bound] >= end)) continue;
    warnings.push({
      code: `value-axis-${bound}-ignored`, severity: 'warn',
      message: `valueAxis.${bound} ${axis[bound]} cannot contain the plotted values; the axis ignores it`,
      suggest: `Remove valueAxis.${bound}, or set it to ${end} or ${bound === 'min' ? 'less' : 'more'}.`,
      field: ['options', 'valueAxis', bound],
      fix: [{ op: 'remove', path: `/options/valueAxis/${bound}` }],
    });
    delete axis[bound];
    kept = { ...options, valueAxis: axis };
  }
  return kept;
}

/** The step of a pinned range: a ladder step that divides it, in the count nearest `rows`, more rows on a tie; else an even division. */
function pinnedStep(lo: number, hi: number, rows: number): number {
  return dividingStep(lo, hi, rows) ?? ((hi - lo) / rows || 1);
}

/** A ladder step that divides the range, in the count nearest `rows`, more rows on a tie. */
function dividingStep(lo: number, hi: number, rows: number): number | undefined {
  const even = (hi - lo) / rows || 1;
  const steps = ladderSteps(even / 2, even * 2, PRIMARY_MANTISSAS)
    .filter((step) => Math.abs((hi - lo) / step - Math.round((hi - lo) / step)) < 1e-9);
  return steps.reduce<number | undefined>((best, step) => {
    if (best === undefined) return step;
    const off = Math.abs((hi - lo) / step - rows);
    const bestOff = Math.abs((hi - lo) / best - rows);
    return off < bestOff - 1e-9 || (Math.abs(off - bestOff) <= 1e-9 && step < best) ? step : best;
  }, undefined);
}

/**
 * Ticks for a pinned range no ladder step divides: the multiples of a ladder step inside it,
 * in the count nearest `rows`. An even division (1.0, 1.55, 2.1 over 1.0–3.2) puts ticks
 * on values the axis format rounds unevenly ("1.6", "2.7").
 */
function latticeTicks(lo: number, hi: number, rows: number): { step: number; from: number; to: number } | undefined {
  const even = (hi - lo) / rows || 1;
  let best: { step: number; from: number; to: number; off: number } | undefined;
  for (const step of ladderSteps(even / 2, even * 2, PRIMARY_MANTISSAS)) {
    const from = roundTick(Math.ceil(lo / step - 1e-9) * step);
    const to = roundTick(Math.floor(hi / step + 1e-9) * step);
    const intervals = Math.round((to - from) / step);
    if (intervals < 1) continue;
    const off = Math.abs(intervals - rows);
    if (!best || off < best.off) best = { step, from, to, off };
  }
  return best && { step: best.step, from: best.from, to: best.to };
}

/**
 * The secondary domain, its tick COUNT synced to the primary, and the
 * right-hand ticks: one descriptor for both the independent secondary scale
 * and the ruler, so both reserve and claim through the same emit.
 */
function rightAxis(
  options: ComboOptions,
  gate: Gate,
  raw: { lo: number; hi: number },
  primary: { dLo: number; dHi: number; pticks: number[] },
  secondarySpec: ReturnType<typeof seriesRasterFormatter>,
  /** A secondary lattice chosen beside the primary (dual-axis anatomy, zero alignment), taken as is. */
  fixed?: { step: number; start: number },
) {
  const { secOpt, ruler, secondaryActive, secondaryRequested } = gate;
  const { pticks } = primary;
  const nTicks = pticks.length;
  const lang = options.locale?.language;
  let secondaryDomain: [number, number] | undefined;
  let secStep = 1;
  // Where the ticks run when they do not start and end at the domain's ends.
  let secTickRange: [number, number] | undefined;
  if (secondaryActive && secOpt?.domain) {
    // Pinned secondary domain: the author declares the
    // scale's meaning (0–100% of a total) and data may only WIDEN it. The
    // rows divide the pin at a ladder step, the one whose count is nearest
    // the primary's, more rows on a tie: 0/25/50/75/100, never 0/33/67/100.
    const lo = Math.min(secOpt.domain[0], raw.lo);
    const hi = Math.max(secOpt.domain[1], raw.hi);
    secStep = pinnedStep(lo, hi, nTicks - 1);
    // An even division whose ticks the authored tick format rounds ("1.6" for 1.55) moves the ticks onto a ladder step's multiples.
    const example = secOpt.format ?? secondaryRequested.find((s) => s.format)?.format;
    const spec = example === undefined ? undefined : parseFormatExample(example);
    const rounds = spec !== undefined && dividingStep(lo, hi, nTicks - 1) === undefined
      && Array.from({ length: nTicks }, (_, i) => roundTick(lo + secStep * i)).some((tick) => roundedNumber(tick, spec) !== tick);
    const lattice = rounds ? latticeTicks(lo, hi, nTicks - 1) : undefined;
    if (lattice) secStep = lattice.step;
    secondaryDomain = [roundTick(lo), roundTick(hi)];
    if (lattice) secTickRange = [lattice.from, lattice.to];
  } else if (secondaryActive && fixed !== undefined) {
    secStep = fixed.step;
    secondaryDomain = [roundTick(fixed.start), roundTick(fixed.start + fixed.step * (nTicks - 1))];
  } else if (secondaryActive) {
    let step2 = ladderStepUp((raw.hi - raw.lo) / (nTicks - 1) || 1);
    let s0 = Math.floor(raw.lo / step2 + 1e-9) * step2;
    for (let i = 0; i < 12 && s0 + step2 * (nTicks - 1) < raw.hi - step2 * 1e-9; i++) {
      step2 = ladderStepUp(step2 * 1.2);
      s0 = Math.floor(raw.lo / step2 + 1e-9) * step2;
    }
    secStep = step2;
    secondaryDomain = [roundTick(s0), roundTick(s0 + step2 * (nTicks - 1))];
  }
  const secFmtSrc = secondaryRequested.find((s) => s.format)?.format;
  // The right axis can carry its own format-by-example (ticks only — data labels keep series
  // and scale formats). Without any explicit format, an all-percent secondary
  // group ('%' unit or pct cells) prints percent ticks instead of naked counts
  // — a reader cannot know "0 / 1 / 2" means percent otherwise.
  const secAxisFmtSrc = secondaryActive ? secOpt?.format : undefined;
  const secondaryAllPct =
    !secAxisFmtSrc &&
    !secFmtSrc &&
    secondaryRequested.length > 0 &&
    secondaryRequested.every((s) => s.unit === '%' || s.vals.every((val) => val.v === null || val.isPct)) &&
    secondaryRequested.some((s) => s.unit === '%' || s.vals.some((val) => val.isPct));
  if (secondaryDomain) {
    const [tickFrom, tickTo] = secTickRange ?? secondaryDomain;
    const rows = Math.round((tickTo - tickFrom) / secStep);
    const secTickValues = Array.from({ length: rows + 1 }, (_, i) => roundTick(tickFrom + secStep * i));
    // Tick precision rasters over the TICK SET (see axis.ts tickFormatter):
    // an integer secondary ladder reads "20", not "20.0", even when the
    // secondary DATA labels carry a decimal. One decimal count for the whole
    // percent ladder, like the ruler: "0% / 1.5% / 3%" never mixes "0%" with
    // "1.5%" and "3.0%" at different precisions.
    const pctDecimals = secondaryAllPct
      ? Math.max(0, ...secTickValues.map((tv) => {
          for (let d = 0; d <= 3; d++) {
            if (Math.abs(tv - Number(tv.toFixed(d))) < 1e-9) return d;
          }
          return 3;
        }))
      : 0;
    // Ticks are the engine's numbers: an authored example keeps its earlier rule on them.
    const secTickFmt = secAxisFmtSrc
      ? engineFormatterFromExample(secAxisFmtSrc, options.locale?.language)
      : secFmtSrc
        ? engineFormatterFromExample(secFmtSrc, options.locale?.language)
        : secondaryAllPct
          ? (tv: number) => formatAutomaticPercent(tv, pctDecimals, false, lang)
          : tickFormatter(secondarySpec.spec, secTickValues);
    // `secondaryAxis.show: false` keeps the scale and draws no tick column.
    if (secOpt?.show === false) return { secFmtSrc, secondaryDomain, rightTicks: [] };
    return { secFmtSrc, secondaryDomain, rightTicks: secTickValues.map((tv) => ({ at: tv, text: secTickFmt(tv) })) };
  }
  if (ruler) {
    const pct = pticks.map((t) => roundTick((t / ruler.total) * 100));
    // One decimal count for the whole column — a ladder that prints "0%",
    // "33.3%", "100%" mixes precisions inside a single column of numbers.
    const decimals = pct.some((p) => Math.abs(p - Math.round(p)) > 1e-9) ? 1 : 0;
    return { secFmtSrc, secondaryDomain, rightTicks: pct.map((p) => ({ at: p, text: formatAutomaticPercent(p, decimals, false, lang) })) };
  }
  return { secFmtSrc, secondaryDomain, rightTicks: [] };
}

/** Steps a scale may take, per decade: the primary keeps the plain ladder, the secondary adds 1.5, 3, 4, 6 and 8. */
const PRIMARY_MANTISSAS = [1, 2, 2.5, 5];
const SECONDARY_MANTISSAS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
/** Air, as a share of the plot height, the line keeps above every column it passes. */
const LINE_CLEARANCE = 0.03;

function ladderSteps(lo: number, hi: number, mantissas: readonly number[]): number[] {
  const out: number[] = [];
  for (let exp = Math.floor(Math.log10(lo)) - 1; exp <= Math.ceil(Math.log10(hi)) + 1; exp++) {
    for (const m of mantissas) {
      const step = roundTick(m * Math.pow(10, exp));
      if (step >= lo - 1e-9 && step <= hi + 1e-9) out.push(step);
    }
  }
  return out;
}

/**
 * The scales of the dual-axis anatomy. Both start at zero and
 * share one interval count, so every gridline is shared, and the maxima are
 * chosen so the line runs above the columns: at each of its points and where
 * it crosses a column edge, it keeps LINE_CLEARANCE of the plot over the
 * column top. Among the pairs that do, the one whose columns fill most of
 * the plot wins, then the one whose line does, then fewer intervals. The
 * search keeps columns at least a third of the plot. Only when no such pair
 * keeps the line above, it lets the columns shrink to a quarter and reports
 * `squeezed`. The line keeps at least five eighths. Undefined when a value
 * is negative or no pair keeps the line above; the synced default scales
 * stay then.
 */
function dualAxisScales(input: {
  columnTops: readonly number[];
  columnBottoms: readonly number[];
  primaryHi: number;
  lines: readonly (number | null)[][];
  secondaryHi: number;
  bandFraction: number;
  clearance?: number;
}): { pticks: number[]; secondaryStep: number; squeezed: boolean } | undefined {
  const { columnTops, primaryHi, lines, secondaryHi } = input;
  if (input.columnBottoms.some((v) => v < 0) || lines.some((row) => row.some((v) => v !== null && v < 0))) return undefined;
  if (!(primaryHi > 0) || !(secondaryHi > 0)) return undefined;
  const half = input.bandFraction / 2;
  type Pair = { n: number; p: number; s: number; fill: number; lineFill: number };
  // `span` bounds the primary step: columns fill at least 1/span of the plot.
  const search = (span: number): Pair | undefined => {
    let best: Pair | undefined;
    for (const n of [3, 4, 5, 6]) {
      for (const p of ladderSteps(primaryHi / n, (primaryHi * span) / n, PRIMARY_MANTISSAS)) {
        for (const s of ladderSteps((secondaryHi * 1.01) / n, (secondaryHi * 1.6) / n, SECONDARY_MANTISSAS)) {
          const colAt = (ci: number): number => (columnTops[ci] ?? 0) / (n * p);
          const lineAt = (v: number): number => v / (n * s);
          const clears = lines.every((row) => row.every((v, ci) => {
            if (v === null) return true;
            if (lineAt(v) - colAt(ci) < (input.clearance ?? LINE_CLEARANCE)) return false;
            // Where the segment to a neighbour crosses this column's edge.
            for (const next of [ci - 1, ci + 1]) {
              const w = row[next];
              if (w === undefined || w === null) continue;
              const atEdge = lineAt(v) + (lineAt(w) - lineAt(v)) * half;
              if (atEdge - colAt(ci) < (input.clearance ?? LINE_CLEARANCE)) return false;
            }
            return true;
          }));
          if (!clears) continue;
          const fill = maxOf(columnTops) / (n * p);
          const lineFill = secondaryHi / (n * s);
          if (!best || fill > best.fill + 1e-9 || (Math.abs(fill - best.fill) <= 1e-9 && (lineFill > best.lineFill + 1e-9
            || (Math.abs(lineFill - best.lineFill) <= 1e-9 && n < best.n)))) {
            best = { n, p, s, fill, lineFill };
          }
        }
      }
    }
    return best;
  };
  const roomy = search(3);
  const best = roomy ?? search(4);
  if (!best) return undefined;
  const { n, p, s } = best;
  return { pticks: Array.from({ length: n + 1 }, (_, i) => roundTick(i * p)), secondaryStep: s, squeezed: roomy === undefined };
}

/** The share of the plot height the columns keep under a floated line. */
const FLOAT_COLUMN_SHARE = 0.55;
/** The share of the plot height, from the bottom, where a floated line's low sits; its high sits at the top. */
const FLOAT_LINE_LOW = 0.6;

/**
 * The fallback of the line band when no zero-based pair keeps the line above
 * the columns: a line whose low is far under its high cannot clear them on a
 * scale from zero. The primary ticks stop at the first tick that covers the
 * columns, and that tick sits at FLOAT_COLUMN_SHARE of the plot. The line
 * takes the band from FLOAT_LINE_LOW (higher when the measured label
 * clearance over the tallest column needs it) to the top on its own scale
 * from its low to its high, which does not start at zero, so the line values print in
 * place of the right ticks. Undefined when a secondary area fills to zero or
 * no line value is drawn.
 */
function floatedLineScales(
  columnTop: number,
  lines: readonly NormSer[],
  valueLine: ValueLineExtent | null,
  clearance: number,
): { primary: { dLo: number; dHi: number; pticks: number[] }; secondaryDomain: [number, number]; range: [number, number] } | undefined {
  const secondary = lines.filter((s) => s.axis === 'secondary');
  if (secondary.some((s) => s.kind === 'area' && s.role !== 'reference')) return undefined;
  const values = secondary.flatMap((s) => s.vals.flatMap((val) => (val.v === null ? [] : [val.v])));
  if (valueLine) values.push(valueLine.lo, valueLine.hi);
  if (values.length === 0) return undefined;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (!(columnTop > 0)) return undefined;
  // The column band is a little over half the plot, so it takes two to four
  // intervals: the step whose top tick covers the columns with least to spare, then the finer one.
  let best: { step: number; top: number; n: number } | undefined;
  for (const step of ladderSteps(columnTop / 4, columnTop, PRIMARY_MANTISSAS)) {
    const n = Math.ceil(columnTop / step - 1e-9);
    if (n < 2 || n > 4) continue;
    const top = roundTick(n * step);
    if (!best || top < best.top - 1e-9 || (Math.abs(top - best.top) <= 1e-9 && step < best.step)) best = { step, top, n };
  }
  if (!best) return undefined;
  const { step, n } = best;
  const pticks = Array.from({ length: n + 1 }, (_, i) => roundTick(i * step));
  const topTick = pticks[pticks.length - 1]!;
  const dHi = topTick / FLOAT_COLUMN_SHARE;
  // The low keeps the measured label clearance over the tallest column, so a
  // value under the low clears the column values; the line keeps at least a quarter.
  const low = Math.min(0.75, Math.max(FLOAT_LINE_LOW, columnTop / dHi + clearance));
  // A line without spread sits in the middle of its band.
  const pad = hi > lo ? 0 : Math.abs(hi) * 0.1 || 1;
  return { primary: { dLo: 0, dHi, pticks }, secondaryDomain: [lo - pad, hi + pad], range: [dHi * low, dHi] };
}

/**
 * A line on the primary scale whose values span under this share of the
 * scale draws flat on it: its moves are not visible.
 */
const FLAT_LINE_SHARE = 0.02;

/**
 * Warn about each primary line that lies flat on the scale it shares with
 * larger series. A line without any move (a target or plan rule) is meant
 * flat and stays quiet. The fix puts the line on its own value scale.
 */
function warnFlatLines(data: ChartData, dataSeries: readonly NormSer[], primary: { dLo: number; dHi: number },
  secondaryActive: boolean, warnings: LintWarning[]): void {
  const span = primary.dHi - primary.dLo;
  if (!(span > 0) || dataSeries.length < 2) return;
  for (const s of dataSeries) {
    if (s.kind === 'column' || (s.axis === 'secondary' && secondaryActive)) continue;
    const values = s.vals.flatMap((val) => (val.v === null ? [] : [val.v]));
    if (values.length < 2) continue;
    const range = Math.max(...values) - Math.min(...values);
    if (!(range > 0) || range / span >= FLAT_LINE_SHARE) continue;
    const index = data.series.findIndex((series) => series.id === s.id);
    if (index < 0) continue;
    const share = Math.round((range / span) * 1000) / 10;
    warnings.push({
      code: 'line-flat-on-scale', severity: 'warn',
      message: `line '${s.id}' spans ${share}% of the value scale it shares with larger series, so it draws flat and its moves are not visible`,
      suggest: `Set axis: 'secondary' on '${s.id}' to draw it on its own value scale.`,
      field: ['data', 'series', index],
      fix: [{ op: 'add', path: `/data/series/${index}/axis`, value: 'secondary' }],
    });
  }
}

/**
 * A dual axis with a negative value shares its zero row: the secondary step
 * comes off the ladder so both zeros sit on one gridline, and the primary
 * gains rows below or above zero when the secondary needs them. Among the
 * steps, the fewest rows win, then the smaller step. Undefined when the
 * primary has no zero tick or an even step to extend.
 */
function zeroAlignedAxes(
  primary: { dLo: number; dHi: number; pticks: number[] },
  secondary: { lo: number; hi: number },
): { primary: { dLo: number; dHi: number; pticks: number[] }; secondary: { step: number; start: number } } | undefined {
  const { pticks } = primary;
  const n = pticks.length;
  const zero = pticks.findIndex((t) => Math.abs(t) < 1e-9);
  const p = n > 1 ? pticks[1]! - pticks[0]! : 0;
  if (zero < 0 || !(p > 0) || pticks.some((t, i) => Math.abs(t - pticks[0]! - i * p) > p * 1e-6)) return undefined;
  const range = secondary.hi - secondary.lo;
  if (!(range > 0)) return undefined;
  let best: { below: number; above: number; step: number } | undefined;
  for (const step of ladderSteps(range / (n + 1), (range * 4) / Math.max(1, n - 1), [1, 2, 2.5, 5])) {
    const below = Math.max(zero, Math.ceil(-secondary.lo / step - 1e-9));
    const above = Math.max(n - 1 - zero, Math.ceil(secondary.hi / step - 1e-9));
    if (!best || below + above < best.below + best.above) best = { below, above, step };
  }
  if (!best) return undefined;
  const { below, above, step } = best;
  const ticks = Array.from({ length: below + above + 1 }, (_, i) => roundTick((i - below) * p));
  return {
    primary: { dLo: Math.min(primary.dLo, ticks[0]!), dHi: Math.max(primary.dHi, ticks[ticks.length - 1]!), pticks: ticks },
    secondary: { step, start: roundTick(-below * step) },
  };
}

/**
 * Whether a combo draws the dual-axis anatomy: an active
 * secondary scale the author did not pin, and the option or, without it,
 * the theme switch. A pinned secondary domain (pareto's 0-100 %) keeps the
 * plain dual axis.
 */
export function dualAxisAnatomy(options: ComboOptions, secondaryActive: boolean, theme: Theme | undefined): boolean {
  const pinned = (options.secondaryAxis as { domain?: unknown } | undefined)?.domain !== undefined;
  if (!secondaryActive || pinned) return false;
  return options.dualAxis?.anatomy ?? theme?.valueAxis?.dualAxis === true;
}

/**
 * The average marker, as on column: the mean of the column stacks over every
 * source category, each stack the sum of the columns in scope, drawn as a
 * dashed Ø rule on the primary axis. A line in the scope is left out and
 * named: its values sit on their own scale more often than not.
 */
function comboAverageRun(
  options: ComboOptions, cats: Category[], columns: NormSer[], lines: NormSer[], warnings: LintWarning[],
  adds: (columns: NormSer[]) => boolean,
): ReturnType<typeof averageMarkerMean> | undefined {
  const scope = averageMarkerScope(options.averageMarker);
  if (scope === undefined) return undefined;
  const lineIds = scope === 'all' ? [] : scope.filter((id) => lines.some((s) => s.id === id));
  if (lineIds.length > 0) {
    warnings.push({
      code: 'average-marker-scope',
      severity: 'warn',
      message: `averageMarker on a combo averages its column stacks; the line${lineIds.length === 1 ? '' : 's'} ${lineIds.map((id) => `'${id}'`).join(', ')} ${lineIds.length === 1 ? 'is' : 'are'} left out`,
      suggest: 'scope the marker to column series; a valueLine annotation draws a line at any value',
    });
  }
  const selected = columns.filter((s) => scope === 'all' || scope.includes(s.id));
  if (averageOfUnaddedSums(adds(selected), warnings)) return undefined;
  const run = averageMarkerMean(options.averageMarker, 'all', cats, true, selected, (s, _, ci) => s.vals[ci]?.v ?? null);
  if (run.mean === undefined) {
    warnings.push({ code: 'average-marker-empty', severity: 'warn', message: 'averageMarker scope has no plotted values; marker omitted' });
    return undefined;
  }
  return run;
}

/**
 * options.anomaly on a combo: column's rule over its one line series, on that
 * line's own scale and format.
 */
function comboAnomalyModel(
  spec: NonNullable<ComboOptions['anomaly']>, cats: Category[], lines: NormSer[],
  secondary: ReturnType<typeof seriesRasterFormatter>, primary: ReturnType<typeof seriesRasterFormatter>,
  pctFmt: (v: number) => string, locale: string | undefined, warnings: LintWarning[], strings?: StringsSpec,
) {
  const lineSeries = lines.filter((s) => s.kind === 'line');
  if (lineSeries.length !== 1) {
    throw new NormalizeError(
      'anomaly-single-series',
      'options.anomaly',
      `anomaly on a combo judges its one line series; got ${lineSeries.length} — a robust score across two different measures is meaningless`,
      "give exactly one series kind 'line', or chart the measure on its own line chart", undefined, ['options', 'anomaly'],
    );
  }
  refuseAnomalySpec(spec);
  const series = lineSeries[0]!;
  const onSecondary = series.axis === 'secondary' && secondary !== primary;
  const raster = onSecondary ? secondary : primary;
  const isPct = series.vals.some((val) => val.isPct);
  const fmt = isPct ? pctFmt : raster.fmt;
  // Under the default rule a statistic is a set of its own, from the percent set where the line is in percent.
  const statSpec = isPct ? raster.percentSpec : raster.spec;
  const rule = ruleStatistics(statSpec, fmt);
  // An authored format: rule statistics keep two decimals of a percent; the raster could round a MAD of 0.1% to nothing.
  const statFmt = rule ? (v: number) => formatStatWithSpec(v, statSpec)
    : isPct ? (v: number) => formatAutomaticPercent(v, 2, false, locale) : (v: number) => formatStatWithSpec(v, raster.spec);
  const present = cats.flatMap((c, ci) => {
    const value = series.vals[ci]?.v;
    return value === null || value === undefined || !Number.isFinite(value) ? [] : [{ categoryId: c.id, value }];
  });
  return { anomaly: anomalyModel(spec, present, fmt, statFmt, locale, warnings, strings, rule), seriesId: series.id, statFmt, rule, onSecondary };
}

/** Internal: the second run of a combo whose default-hidden value axis left a column total without a seat. */
export const TOTALS_AXIS = Symbol('boardplot.comboTotalsAxis');
/** Internal: the second run of a combo where a line that carries the nets (lineOfNets) had no room to print each of them. */
export const OWN_NETS = Symbol('boardplot.comboOwnNets');
/** Internal: how the reference values take their seats where the default ones cost another label its seat (layoutCombo). */
export type ReferenceSeats = 'yield' | 'named';
export const REFERENCE_SEATS = Symbol('boardplot.comboReferenceSeats');
/** Internal: the ids of the reference values that rank after the column values in the second run. */
export const REFERENCE_YIELDS = Symbol('boardplot.comboReferenceYields');
/** Internal: the axis runs from a bound that the data passes to the data (layoutCombo). */
export const BOUNDS_AS_GIVEN = Symbol('boardplot.comboBoundsAsGiven');
/** Pareto's 100% maps to the grand total, including a non-tick domain end. */
export const SECONDARY_FULL_DOMAIN = Symbol('boardplot.secondaryFullDomain');
/** Measured column-label clearance, as a share of the drawn scale height. */
export const LINE_BAND_CLEARANCE = Symbol('boardplot.lineBandClearance');
/** Measured clearance a floated line keeps over the tallest column, as a share of the drawn scale height. */
export const FLOAT_BAND_CLEARANCE = Symbol('boardplot.floatBandClearance');

/** The authored secondary range maps to these primary values, even when a reference widens either scale. */
export function secondaryPrimaryRange(options: ComboOptions, secondary: readonly [number, number], fallback: readonly number[]): [number, number] {
  const mapped = (options as { [SECONDARY_FULL_DOMAIN]?: readonly [number, number] })[SECONDARY_FULL_DOMAIN];
  const authored = (options.secondaryAxis as { domain?: [number, number] } | undefined)?.domain;
  if (!mapped || !authored) return [fallback[0]!, fallback[fallback.length - 1]!];
  const scale = linearScale(authored, [mapped[0], mapped[1]]);
  return [scale(secondary[0]), scale(secondary[1])];
}

/** Phase 1: data in, the series by role, their formats, the stacks and both domains out. */
/** Below this band step (px) the columns keep 0.7 of their band: thin columns crowd their values. */
const OPEN_BAND_MIN_STEP = 40;

/**
 * The share of a category band its columns take. A combo's columns take 0.55 of their band
 * (76.8 of 138.7 px at 960, 26.6 of 48 at 320), so the line reads over the gaps. Where the band
 * is narrower than 40 px (twelve months at 320 px) the columns keep 0.7: at 0.55 a line value
 * loses its seat. A Pareto keeps 0.7. The step is estimated from the canvas width.
 */
export function comboBandFraction(options: ComboOptions, count: number): number {
  if (options.bandFraction !== undefined) return options.bandFraction;
  const pareto = drawsShares(options);
  if (pareto) return 0.7;
  const width = resolveSize(options.size, options.target).width;
  return (width - 64) / Math.max(1, count) >= OPEN_BAND_MIN_STEP ? 0.55 : 0.7;
}

export function resolveComboDomain(data: ChartData, options: ComboOptions, warnings: LintWarning[], theme?: Theme): ComboDomain {
  // The axis gate can demote a secondary series in place. Only a primary-only
  // data model stays identical across the axis, key and height trials.
  const share = (options.measure ?? defaultMeasurer) === defaultMeasurer
    && !options.window && !options.viewDomain
    && Array.isArray(data?.categories) && data.categories.length > DENSE_CATEGORY_COUNT
    && Array.isArray(data.series) && data.series.every(series => series && series.axis !== 'secondary');
  const { cats, seriesNorm } = share
    ? requestMemo(data, 'combo-primary-series', () => normalizeComboData(data))
    : normalizeComboData(data);
  const dataSeries = seriesNorm.filter((s) => s.role !== 'reference');
  const running = runningPeriodIds(cats, ci => hasActualCategoryValue(dataSeries, ci));
  const refs = seriesNorm.filter((s) => s.role === 'reference');
  if (dataSeries.length === 0) {
    throw new NormalizeError('empty-data', 'series', 'combo requires at least one data-role series', undefined, undefined, ['data', 'series']);
  }
  const columns = dataSeries.filter((s) => s.kind === 'column');
  const lines = dataSeries.filter((s) => s.kind !== 'column');
  // A reference draws one mark per category, never a stroke of its own pattern.
  if ((options.referenceStyle ?? 'tick') !== 'line') for (const s of refs) {
    if (s.lineStyle !== 'dashed' && s.lineStyle !== 'dotted') continue;
    const index = seriesNorm.indexOf(s);
    warnings.push({
      code: 'option-ignored',
      severity: 'warn',
      message: `lineStyle '${s.lineStyle}' has no effect on the reference series '${s.id}': a combo draws a reference as one mark per category, in options.referenceStyle`,
      suggest: "Set options.referenceStyle 'line' for dashed reference marks, or remove lineStyle.",
      field: ['data', 'series', index, 'lineStyle'],
      fix: [{ op: 'remove', path: `/data/series/${index}/lineStyle` }],
    });
  }
  const chartInterpolation = options.interpolate ?? 'linear';
  const gate = comboAxisGate(options, seriesNorm, columns, lines, warnings);
  const { secondaryActive } = gate;
  comboUnitConflicts(options, seriesNorm, dataSeries, secondaryActive, warnings);
  // Exhibit-wide format raster, one raster PER SCALE GROUP and
  // computed after choosing the axes: an active secondary axis is a
  // different scale in a different unit, and its precision must not leak
  // into the primary labels (units sold at 48.3 do not turn revenue columns
  // into "323.0"). Demoted secondary series share the primary scale claim
  // and therefore its raster.
  // Percent cells are excluded: they carry a different unit, format through
  // pctFmt, and must not push decimals onto the numeric labels sharing the
  // scale (a 36.2% margin line does not turn €m columns into "55.0").
  // The unit rule reads each group's unit, as column reads options.unit:
  // the primary group options.unit, else the unit its series share; the
  // secondary group the unit its series share.
  const rasterFor = (axis: 'primary' | 'secondary') => {
    const group = seriesNorm.filter((s) => (s.axis ?? 'primary') === axis);
    // A series that names no unit reads in the unit its group names, as the unit check reads it ("24M" beside "$m" revenue).
    const units = new Set(group.flatMap((s) => (s.unit === undefined || s.unit === '%' || s.vals.every((val) => val.isPct) ? [] : [s.unit])));
    // An authored format holds both axes' labels to one scale and one decimal count (exampleSpec).
    const printed = axis === 'primary' && options.format ? seriesNorm.filter((s) => !s.format) : group;
    const shared = units.size === 1 ? [...units][0] : undefined;
    // A secondary group that names no unit reads in the chart unit the subtitle prints: a unit text
    // ("$m") gives it no scale word ("12M" under "in $m").
    const unnamed = units.size === 0 ? options.unit : undefined;
    return seriesRasterFormatter(axis === 'primary' ? options.format : undefined, printed.flatMap((s) => s.vals.filter((val) => !val.isPct).map((val) => val.v)),
      options.locale?.language, axis === 'primary' ? (options.unit ?? shared) : shared ?? unnamed);
  };
  const valueSpec = rasterFor('primary');
  const fmt = valueSpec.fmt;
  const secondarySpec = secondaryActive ? rasterFor('secondary') : valueSpec;
  // Percent cells are their own scale group and raster over their own values:
  // an authored 36.2 prints "36.2%", never a flat "36%" beside a title that
  // states 36.2, as the numeric groups above work.
  const pctValues = seriesNorm.flatMap((s) => s.vals.filter((val) => val.isPct).map((val) => val.v));
  // Without a format the percent cells are one percent set under the default rule.
  const pctSpec = options.format ? undefined : { ...defaultSetSpec(pctValues, options.locale?.language, undefined, { kind: 'percent' }), suffix: '%' };
  const pctFmt = pctSpec ? (value: number) => formatWithSpec(value, pctSpec) : percentRasterFormatter(pctValues, options.locale?.language);
  // the column stack has a total, and a mean, only when its parts add.
  const addsOver = (series: NormSer[]) => stackAdds(series.map((s) => ({ label: s.label, unit: s.unit, pctCells: s.vals.some((val) => val.isPct) })), options.unit, undefined);
  const columnsAdd = addsOver(columns);
  // Read before a window or zoom, so it keeps every source category; one without a column value is a gap, never a stack of 0.
  const mean = !columnsAdd ? undefined
    : columns.length > 0 ? plottedMean('all', true, cats.length, columns, (s, _si, ci) => s.vals[ci]!.v)
      : primaryLineMean(lines, secondaryActive);
  const averageRun = comboAverageRun(options, cats, columns, lines, warnings, addsOver);
  // The anomaly rule reads every source period of the one line, before a window or zoom.
  const anomalyRun = options.anomaly
    ? comboAnomalyModel(options.anomaly, cats, lines, secondarySpec, valueSpec, pctFmt, options.locale?.language, warnings, options.strings)
    : undefined;
  const population = applyCategoryViewport({ domain: options.viewDomain, window: options.window, categories: cats, series: seriesNorm,
    plotted: [], basis: [], targets: [], annotations: options.annotations });
  checkPointBudget(cats.length, seriesNorm.length, COMBO_LIMIT, 'a combo chart');
  // A mean keeps every source period, and its label names them where the plot draws fewer.
  const meanSpan = viewportMeanSpan(population);
  const shown = population ? population.annotations : options.annotations;
  const marker = averageRun === undefined
    ? undefined
    : { ...averageMarkerLine(shown ?? [], averageRun.mean!, (v) => formatStatWithSpec(v, valueSpec.spec), averageMarkerSpan(averageRun, meanSpan), options.strings?.average), side: 'right' as const };
  const averageMarkerId = marker?.id;
  const annotations = marker ? [...(shown ?? []), marker] : shown;
  let effective = population
    ? liveWindowOptions({ ...options, annotations }, population.sampling)
    : marker ? { ...options, annotations } : options;

  // Stack totals (column part), then the primary and secondary extents.
  const { stackTotals, posTop, negBot, anyByCat, totalColumns, lo: stackLo, hi: stackHi } = share
    ? requestMemo(data, 'combo-primary-stacks', () => comboStacks(cats, columns))
    : comboStacks(cats, columns);
  const incompleteCats = new Set(cats.filter((_, ci) => anyByCat[ci] && columns.some(s => s.vals[ci]!.v === null)).map(c => c.id));
  if (columnsAdd) warnIncompleteStacks('stacked', cats, incompleteCats,
    options.labels !== false && options.labels?.grandTotal !== false, false, 'columns', warnings);
  // rounding 'sum-consistent': the segment shares of each whole stack (no negative
  // or missing part, an authored percent nowhere) print so they add up to 100%.
  const shareTexts = new Map<string, string>();
  const roundingAdjustments: RoundingAdjustment[] = [];
  if (options.rounding === 'sum-consistent' && columns.length > 1) cats.forEach((c, ci) => {
    if (!anyByCat[ci] || negBot[ci]! < 0 || !(posTop[ci]! > 0) || incompleteCats.has(c.id) || columns.some((s) => s.vals[ci]!.isPct)) return;
    const shares = columns.map((s) => (s.vals[ci]!.v! / posTop[ci]!) * 100);
    const rounded = sumConsistentShares(shares, options.locale?.language);
    if (rounded?.warning) warnings.push(roundingUnavailable(c.label ?? c.id, rounded.warning));
    else if (rounded) columns.forEach((s, si) => {
      shareTexts.set(`${c.id}\0${s.id}`, rounded.texts[si]!);
      if (rounded.moved[si]) roundingAdjustments.push({ whole: c.label ?? c.id, part: s.label, share: Math.round(shares[si]! * 1e4) / 1e4,
        nearest: formatShare(shares[si]!, options.locale?.language), printed: rounded.texts[si]! });
    });
  });
  let lo = stackLo, hi = stackHi;
  // A pinned secondary domain is the start and data only widen it (rightAxis), so a pinned minimum above zero stays.
  // A secondary area fills down to zero, so it keeps zero in the domain.
  const pinnedSecondary = secondaryActive && !lines.some((s) => s.axis === 'secondary' && s.kind === 'area') ? gate.secOpt?.domain : undefined;
  let sLoRaw = pinnedSecondary?.[0] ?? 0;
  let sHiRaw = pinnedSecondary?.[1] ?? 0;
  for (const s of [...lines, ...refs]) {
    const secondary = s.axis === 'secondary' && secondaryActive;
    for (const val of s.vals) {
      if (val.v === null) continue;
      if (secondary) {
        sLoRaw = Math.min(sLoRaw, val.v);
        sHiRaw = Math.max(sHiRaw, val.v);
      } else {
        lo = Math.min(lo, val.v);
        hi = Math.max(hi, val.v);
      }
    }
  }
  if (secondaryActive && sLoRaw === 0 && sHiRaw === 0) sHiRaw = 1;
  // A drawn value line is part of the stated range (valueLineDomain.ts), so it
  // seeds the axis it names. Both axes only ever WIDEN with an authored bound
  // (primaryDomain above, secOpt.domain and the ladder in rightAxis), so the
  // line is always visible rather than refused.
  const dataHi = hi; // the ruler warning speaks about plotted values, not value lines
  const primaryLine = axisValueLines(effective.annotations, 'primary');
  if (primaryLine) {
    lo = Math.min(lo, primaryLine.lo);
    hi = Math.max(hi, primaryLine.hi);
  }
  const secondaryLine = secondaryActive ? axisValueLines(effective.annotations, 'secondary') : null;
  if (secondaryLine) {
    sLoRaw = Math.min(sLoRaw, secondaryLine.lo);
    sHiRaw = Math.max(sHiRaw, secondaryLine.hi);
  }
  if ((options as { [SECONDARY_FULL_DOMAIN]?: readonly [number, number] })[SECONDARY_FULL_DOMAIN]) {
    const mapped = secondaryPrimaryRange(options, [sLoRaw, sHiRaw], [lo, hi]);
    lo = Math.min(lo, mapped[0]);
    hi = Math.max(hi, mapped[1]);
  }
  const free = withoutPassedBounds(effective, gate, { lo, hi }, warnings);
  const { min, max, ...unbounded } = free.valueAxis ?? {};
  // The scale ends at zero without a bound there, so beside a passed bound it keeps its round ticks.
  let primary = primaryDomain(free !== effective && (min ?? max) === 0 ? { ...free, valueAxis: unbounded } : free, gate, { lo, hi, dataHi }, fmt, warnings);
  effective = free;
  // the anatomy is drawn whole or not at all. Authored primary
  // bounds pin the scale its solver would choose, and a negative value keeps
  // a scale from starting at zero; either way the plain dual axis stays and
  // an info lint says why.
  const anatomyRequested = dualAxisAnatomy(options, secondaryActive, theme);
  const pinnedBy = [min !== undefined ? 'valueAxis.min' : '', max !== undefined ? 'valueAxis.max' : '', primary.stepTicks ? 'valueAxis.tickStep' : ''].filter(Boolean);
  const negative = lo < 0 || sLoRaw < 0;
  const anatomy = anatomyRequested && pinnedBy.length === 0 && !negative;
  if (anatomyRequested && !anatomy) {
    warnings.push({
      code: 'dual-axis-anatomy-off', severity: 'info',
      message: pinnedBy.length > 0
        ? `dual-axis anatomy not drawn: ${pinnedBy.join(' and ')} pin the primary scale the anatomy chooses`
        : 'dual-axis anatomy not drawn: a negative value keeps a scale from starting at zero',
      suggest: pinnedBy.length > 0 ? `drop ${pinnedBy.join(' and ')} to let the anatomy choose both scales` : 'the plain dual axis is drawn',
    });
  }
  const bandEligible = secondaryActive && columns.length > 0 && !gate.secOpt?.domain && pinnedBy.length === 0 && !negative
    && options.dualAxis?.anatomy !== false;
  const defaultPrimary = primary;
  const lineBandScaleInput = bandEligible
    ? {
      columnTops: posTop, columnBottoms: negBot, primaryHi: hi,
      lines: lines.filter((s) => s.axis === 'secondary').map((s) => s.vals.map((val) => val.v)),
      secondaryHi: sHiRaw, bandFraction: comboBandFraction(options, cats.length),
      clearance: (options as { [LINE_BAND_CLEARANCE]?: number })[LINE_BAND_CLEARANCE],
    }
    : undefined;
  const shared = lineBandScaleInput ? dualAxisScales(lineBandScaleInput) : undefined;
  if (shared) primary = { dLo: 0, dHi: shared.pticks[shared.pticks.length - 1]!, pticks: shared.pticks };
  // Only columns may share the lower band: a primary line or value line above them needs the whole scale.
  // A floated line has no right ticks: its printed low and high, or the flagged values and
  // corridor bounds of an anomaly on it, state its scale. It floats only when those print;
  // otherwise the plain dual axis keeps the right ticks.
  const floatValuesPrint = anomalyRun?.onSecondary === true
    || ['all', 'extremes'].includes(comboValueLabels(options, anatomy, cats.length, true))
      && options.labels !== false && options.labels?.point !== false;
  const floatOver = (clearance: number) => floatValuesPrint && hi <= maxOf(posTop) ? floatedLineScales(maxOf(posTop), [...lines, ...refs], secondaryLine, clearance) : undefined;
  const floated = lineBandScaleInput && !shared
    ? floatOver((options as { [FLOAT_BAND_CLEARANCE]?: number })[FLOAT_BAND_CLEARANCE] ?? lineBandScaleInput.clearance ?? LINE_CLEARANCE) : undefined;
  if (floated) primary = floated.primary;
  // The flat-line fix needs a second scale, which a percentage ruler overrides.
  if (!gate.ruler) warnFlatLines(data, dataSeries, primary, secondaryActive, warnings);
  // A negative value on either scale: the zeros share a gridline.
  const aligned = secondaryActive && !shared && !gate.secOpt?.domain && pinnedBy.length === 0 && negative
    ? zeroAlignedAxes(primary, { lo: sLoRaw, hi: sHiRaw })
    : undefined;
  if (aligned) primary = aligned.primary;
  const right = floated ? { secondaryDomain: floated.secondaryDomain, rightTicks: [] }
    : rightAxis(effective, gate, { lo: sLoRaw, hi: sHiRaw }, primary, secondarySpec,
      shared ? { step: shared.secondaryStep, start: 0 } : aligned?.secondary);
  const fmtSecondary = secondarySpec.fmt;
  // A secondary '%' series prints its '%' like the right axis does.
  const scaleFmtOf = (s: NormSer) => (s.axis === 'secondary' && secondaryActive
    ? (s.unit === '%' ? secondarySpec.fmtPercent : fmtSecondary) : fmt);
  const valueFmtOf = (s: NormSer, value?: NormVal): ((v: number) => string) => {
    const onSecondary = s.axis === 'secondary' && secondaryActive;
    if (value?.format || s.format) return (onSecondary ? secondarySpec : valueSpec).forSeries(s, value?.format);
    if (!onSecondary && options.format) return fmt;
    return value?.isPct ? pctFmt : scaleFmtOf(s);
  };
  const totalFmtOf = (ci: number): ((v: number) => string) => {
    const single = totalColumns[ci];
    return single ? valueFmtOf(single, single.vals[ci]) : fmt;
  };
  const beforeCorridor = warnings.slice();
  const squeezeWarning = (): LintWarning => ({
    code: 'dual-axis-columns-squeezed', severity: 'info',
    message: 'the line runs over the columns on every pair of scales that keeps them a third of the plot high, so the columns shrink below a third of the plot to leave the line a clear band',
    suggest: 'split the chart in two, or pin secondaryAxis.domain to choose the secondary scale yourself',
  });
  if (shared?.squeezed) warnings.push(squeezeWarning());
  const floatWarning = (): LintWarning => ({
    code: 'dual-axis-line-floated', severity: 'info',
    message: 'the line runs over the columns on every pair of scales that starts at zero, so it takes the upper part of the plot on its own scale from its low to its high, and its values print in place of the right ticks',
    suggest: 'set dualAxis.anatomy: false for the shared scales, or pin secondaryAxis.domain to choose the secondary scale yourself',
  });
  if (floated) warnings.push(floatWarning());
  const anomalyFor = (left: typeof primary, rightDomain: [number, number] | undefined, out: LintWarning[]): LineAnomaly | undefined => {
    const extent: [number, number] | undefined = anomalyRun?.onSecondary ? rightDomain : [left.dLo, left.dHi];
    return anomalyRun && extent && {
      model: anomalyRun.anomaly, seriesId: anomalyRun.seriesId, statFmt: anomalyRun.statFmt,
      ...anomalyCorridor(anomalyRun.anomaly, extent[0], extent[1], anomalyRun.statFmt, out, options.strings, anomalyRun.rule),
    };
  };
  // The anatomy with every value labelled (each column value and each line
  // point) reads from its labels: neither tick column is drawn unless the
  // author asks for the axes, and a value without a seat brings both back
  // (TOTALS_AXIS).
  const everyValueLabelled = anatomy && shared !== undefined && columns.length > 0 && anomalyRun === undefined
    && comboValueLabels(options, true, cats.length) === 'all'
    && options.labels !== false && (options.labels === undefined || options.labels.grandTotal !== false)
    && (options as { [TOTALS_AXIS]?: true })[TOTALS_AXIS] !== true;
  const ticksFromLabels = everyValueLabelled && options.valueAxis?.show === undefined
    && (options.secondaryAxis as { show?: boolean } | undefined)?.show === undefined;
  const resolved: ComboDomain = {
    anomaly: anomalyFor(primary, right.secondaryDomain, warnings),
    options: effective,
    cats,
    running,
    data: dataSeries,
    columns,
    lines,
    refs,
    secondaryActive,
    secondaryTicksHidden: secondaryActive && ((options.secondaryAxis as { show?: boolean } | undefined)?.show === false || ticksFromLabels || floated !== undefined),
    ticksFromLabels,
    anatomy,
    lineBand: shared !== undefined || floated !== undefined,
    ...(floated ? { lineFloat: { range: floated.range } } : {}),
    // Column totals already state the scale. An explicit axis still wins, and the axis comes
    // back when a total found no seat (TOTALS_AXIS): then the totals no longer state it.
    showPrimaryAxis: options.valueAxis?.show ?? (ticksFromLabels ? false : secondaryActive || options.labels === false
      || (options as { [TOTALS_AXIS]?: true })[TOTALS_AXIS] === true ||
      (columns.length > 0 && columnsAdd && (options.labels === undefined || options.labels.grandTotal !== false)
        ? false : primaryLinesUnlabelled(options, lines, secondaryActive))),
    interpolationFor: (series: NormSer): LineInterpolation =>
      series.smooth === true ? 'monotone' : series.smooth === false ? 'linear' : chartInterpolation,
    fmt,
    valueSpec: valueSpec.spec,
    pctFmt,
    valueFmtOf,
    totalFmtOf,
    mean,
    meanSpan,
    averageMarkerId,
    stackTotals,
    shareTexts,
    roundingAdjustments,
    shareNotes: shareRoundingNotes(options, roundingAdjustments),
    incompleteCats,
    columnsAdd,
    posTop,
    negBot,
    anyByCat,
    totalColumns,
    ...primary,
    secondaryDomain: right.secondaryDomain,
    rightTicks: ticksFromLabels ? [] : right.rightTicks,
  };
  if (lineBandScaleInput) resolved.withLineBandClearance = (clearance, floatClearance = clearance) => {
    const next = dualAxisScales({ ...lineBandScaleInput, clearance });
    // Without a pair that keeps the line above, the line floats over the columns.
    const nextFloat = next ? undefined : floatOver(floatClearance);
    if (shared?.secondaryStep === next?.secondaryStep && shared?.pticks.length === next?.pticks.length
      && !shared?.pticks.some((tick, i) => tick !== next!.pticks[i])
      && floated?.range[0] === nextFloat?.range[0]) return undefined;
    const left = next ? { dLo: 0, dHi: next.pticks[next.pticks.length - 1]!, pticks: next.pticks } : nextFloat?.primary ?? defaultPrimary;
    const right = nextFloat ? { secondaryDomain: nextFloat.secondaryDomain, rightTicks: [] }
      : rightAxis(effective, gate, { lo: sLoRaw, hi: sHiRaw }, left, secondarySpec, next ? { step: next.secondaryStep, start: 0 } : undefined);
    const nextWarnings = [...beforeCorridor];
    if (next?.squeezed) nextWarnings.push(squeezeWarning());
    if (nextFloat) nextWarnings.push(floatWarning());
    // Without a pair that keeps the line above, the labels no longer stand in for the ticks.
    const axes = next || !resolved.ticksFromLabels ? {} : {
      ticksFromLabels: false, showPrimaryAxis: true,
      secondaryTicksHidden: (options.secondaryAxis as { show?: boolean } | undefined)?.show === false || nextFloat !== undefined,
    };
    const { lineFloat: _drop, ...base } = resolved;
    return { domain: { ...base, ...left, ...axes, lineBand: next !== undefined || nextFloat !== undefined,
      ...(nextFloat ? { lineFloat: { range: nextFloat.range }, secondaryTicksHidden: true } : {}),
      secondaryDomain: right.secondaryDomain, rightTicks: next && resolved.ticksFromLabels ? [] : right.rightTicks,
      anomaly: anomalyFor(left, right.secondaryDomain, nextWarnings),
    }, warnings: nextWarnings };
  };
  return resolved;
}
