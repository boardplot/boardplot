import { localeStrings } from '../../strings';
import type { StringsSpec } from '../../types/options';
/**
 * Column phase 1, paints: one paint decision per series and cell, shared by
 * the legend, the marks and the labels.
 */

import { pushAll } from '../../arrays';
import { DEFAULT_OTHERS_SHADE } from '../../othersShade';
import { othersShadeUnavailableWarnings } from '../../paintWarnings';
import { ranksCategories } from '../../normalize/shared';
import { colorRolePaints, drawsStackRamp, effectiveFill, highlightRoles, markRolePaint, markRoleToken, mutedMarkPaint, neutralRampPaint, orderedRampPaint, paintColor, rampSlots, recedingRampIds, stackApartPaint, stackRampPaint, stepsAccent, recedingSeriesId, seriesPaint as themeSeriesPaint } from '../../theme';
import { signColorOverrides, signPaint } from '../band/sign';
import { partialPattern } from '../../partialPeriod';
import type { Category } from '../../types/data';
import type { Scenario } from '../../types/cell';
import type { LintWarning, Paint } from '../../types/scene';
import type { ColumnDomain, ColumnPaints, NormSer, NormVal } from './model';
import { columnCorridorPaint } from './anomaly';
import { scenarioFillPattern, scenarioPartners, scenarioSlotPaint, seriesScenarioRole } from '../../scenarioPairs';

/**
 * The legend's view of the paints: the series swatches, and the scenario
 * patterns the cells actually paint.
 */
export interface ColumnLegendPaints extends ColumnPaints {
  identity(s: NormSer): Paint;
  base(s: NormSer, dataIdx: number): Paint;
  /** Every scenario pattern the cells paint (partial-period hatch excluded). */
  cellPatterns: ('hatch45' | 'outline' | undefined)[];
  /** Categories whose cells paint the partial-period hatch. */
  partialHatch: Category[];
}

/**
 * Names the polarity a sign-coloured column carries. Under
 * `direction: 'lowerIsBetter'` the whole encoding inverts — positives paint
 * red, negatives green — and a reader applying the universal red = negative
 * reading gets every judgement backwards. Sign semantics are DECLARED, never
 * inferred, so the word travels with the swatch.
 */
export function signWord(s: NormSer, positive: boolean, strings?: StringsSpec): string {
  return positive === (s.direction !== 'lowerIsBetter') ? strings?.better ?? localeStrings().better : strings?.worse ?? localeStrings().worse;
}

export function seriesPattern(s: NormSer): 'hatch45' | 'outline' | undefined {
  return scenarioFillPattern(s.scenario);
}

/** The paints of one prepared domain. Its copies share the highlight set, which each preparation makes anew. */
const madePaints = new WeakMap<ColumnDomain['highlights'], { paints: ColumnLegendPaints; warnings: LintWarning[] }>();

/** Phase 1, paints: the paint closures, and the sign-colour override disclosures. */
export function columnPaints(domain: ColumnDomain, warnings: LintWarning[]): ColumnLegendPaints {
  let made = madePaints.get(domain.highlights);
  if (!made) {
    const own: LintWarning[] = [];
    madePaints.set(domain.highlights, made = { paints: makePaints(domain, own), warnings: own });
  }
  pushAll(warnings, made.warnings);
  return made.paints;
}

function makePaints(domain: ColumnDomain, warnings: LintWarning[]): ColumnLegendPaints {
  // Every paint decision reads every plotted series, so a series a reader hides leaves each other its colour.
  // The cells and the indexes the marks pass read the drawn series.
  const { options, theme, palette, highlights, cats, dataSeries: drawn, keySeries: dataSeries, variant, plottedOf, othersId, signColor, uniformScenario } = domain;
  // One pass resolves the same few paints once per cell, legend entry and adjacency check, and a
  // visible-tint paint walks contrast steps each time. Paints are plain data and the theme is fixed
  // for this call, so the colour is cached per paint value.
  const resolved = new Map<string, string>();
  const paintCss = (paint: Paint): string => {
    const key = JSON.stringify(paint);
    let css = resolved.get(key);
    if (css === undefined) resolved.set(key, css = paintColor(theme, paint));
    return css;
  };
  // A series with its own paint keeps it; the ramp series skip a step that
  // paints the same colour, so no two series of one chart look alike.
  // Colour follows the series, not its sorted place, so sorting
  // the segments never recolours one. Slots are dealt in authored order.
  const authored = domain.seriesNorm.filter(ranksCategories);
  // A scenario series takes the colour of its actual (scenarioPairs). A series whose cells all
  // carry one scenario counts as that scenario.
  const seriesRoles = new Map(dataSeries.map(s => [s, seriesScenarioRole(s.scenario,
    s.vals.filter(val => val.v !== null).map(val => val.scenario))]));
  const roleOf = (s: NormSer): Scenario | undefined => seriesRoles.get(s);
  // A stack keeps its stack colours: there only a plan pairs, as it always did, and keeps its step.
  const stackLike = variant === 'stacked' || variant === 'stacked100';
  const ownPaint = (x: NormSer): boolean => !!x.fill || !!x.colorRole || highlights.has(x.id);
  const scenarioPartner = stackLike
    ? scenarioPartners(dataSeries, (x) => x.scenario, ownPaint, true)
    : scenarioPartners(authored, roleOf, ownPaint, false);
  const roles = colorRolePaints(highlightRoles(authored, highlights));
  const ownPaints = authored.map((s): Paint | undefined =>
    s.fill ? { css: s.fill } : roles.get(s.id));
  // A paired scenario series of grouped columns takes no ramp step of its own. One with its own
  // paint keeps it, so it stays in the deal and the plain series step past its colour.
  const dealt = stackLike ? authored : authored.filter((s) => ownPaint(s) || !scenarioPartner.has(s.id));
  const receding = recedingSeriesId(dataSeries, highlights);
  // Two or more plain series of a stack beside a highlight recede on the neutral ramp, strongest
  // to quietest in authored order. A plan paired with its actual keeps the actual's step.
  const rampIds = stackLike && !options.seriesRamp ? recedingRampIds(authored.filter((s) => !scenarioPartner.has(s.id)), highlights) : [];
  // The plain series of a stack take the theme's stack ramp, dark to light in authored order.
  // An authored fill or palette keeps its colour. A highlight, a colour role or a receding
  // series keeps every series in its usual colour.
  const marked = authored.some((s) => s.colorRole !== undefined || highlights.has(s.id) || s.id === receding);
  const stackPlain = stackLike && palette === undefined && !marked
    ? authored.filter((s) => !s.fill) : [];
  // A stack on another ramp draws no step of the series ramp, so none repeats.
  const offSeries = options.seriesRamp || rampIds.length > 0 || (stackPlain.length > 1 && drawsStackRamp(theme));
  const authoredSlots = rampSlots(theme, dealt.map((s) => ownPaints[authored.indexOf(s)]), palette, offSeries ? undefined : { labels: dealt.map((s) => s.label), warnings });
  // A plain series of a stack beside authored colours, or beside two accent steps, keeps apart from them in the active theme.
  const stackOwn = (stackLike && ownPaints.some(Boolean)) || stepsAccent(authored, highlights) ? ownPaints : undefined;
  // A Rest series (colorRole 'others') beside the ordered ramp is the quietest part (othersShade).
  const quietRest = !!options.seriesRamp && (options.othersShade ?? DEFAULT_OTHERS_SHADE) === 'quietest' &&
    authored.some((s) => s.colorRole === 'others' && !s.fill);
  if (quietRest) warnings.push(...othersShadeUnavailableWarnings(theme, { token: 'markInk' }));
  const slotOf = new Map(dealt.map((s, i) => [s.id, authoredSlots[i] ?? i]));
  const seriesIdentityPaint = (
    s: NormSer,
    scenario = roleOf(s),
  ): Paint => {
    if (s.fill) return { css: s.fill };
    if (s.colorRole) return roles.get(s.id) ?? markRolePaint(s.colorRole, true);
    // A highlighted series is drawn in focus (cellPaint), so its legend key is too.
    if (highlights.has(s.id)) return roles.get(s.id) ?? markRolePaint('focus', true);
    // Series whose order is the encoding take the ordered ramp, in authored order.
    if (options.seriesRamp) return orderedRampPaint(authored.length - 1 - authored.indexOf(s), authored.length, quietRest);
    if (s.id === receding) return mutedMarkPaint();
    const step = rampIds.indexOf(s.id);
    if (step >= 0) return neutralRampPaint(step, rampIds.length, scenario === 'FC');
    const partner = scenarioPartner.get(s.id);
    if (partner) return seriesIdentityPaint(partner, scenario);
    const slot = slotOf.get(s.id) ?? dataSeries.indexOf(s);
    if (dataSeries.length === 1) return themeSeriesPaint(slot, palette, scenario, true);
    if (stackPlain.length > 1 && stackPlain.includes(s)) return stackRampPaint(stackPlain.indexOf(s), stackPlain.length, slot);
    if (stackOwn && authored.includes(s) && (stackLike || !scenario)) return stackApartPaint(stackOwn, authored.indexOf(s), slot, palette);
    if (stackLike) return themeSeriesPaint(slot, palette);
    return scenarioSlotPaint(slot, palette, scenario);
  };
  /**
   * The bar rule: a category highlight on one series makes the named
   * columns the subject, so every other column steps back to `neutralLight`
   * (the legend swatch too). With several series the colours carry series
   * identity and stay. Only a highlighted column with a body counts: null, a
   * zero (stacked skips it, grouped draws a 0.5px hairline) or a suppressed
   * stacked100 row plots as null or 0, and would leave no subject.
   */
  const restRecedes =
    dataSeries.length === 1 && cats.some((c, ci) => highlights.has(c.id) && (plottedOf(dataSeries[0]!, ci) ?? 0) !== 0);
  const basePaints = drawn.map((s): Paint => {
    // The rest role, which falls back to neutralLight.
    if (restRecedes && !s.fill && !s.colorRole && !s.scenario) return { token: 'rest' };
    return seriesIdentityPaint(s);
  });
  const baseColors: (string | undefined)[] = [];
  const seriesBasePaint = (_s: NormSer, dataIdx: number): Paint => basePaints[dataIdx]!;
  const cellPaint = (s: NormSer, val: NormVal, cat: Category, dataIdx: number): Paint => {
    if (val.fill) return { css: val.fill };
    if (othersId !== null && cat.id === othersId) return { token: 'othersMark' };
    // A series fill or colorRole outranks the highlight, as in bar and dot.
    // With several series a highlighted category keeps each
    // series' fill, so every column matches its key; the columns take a
    // focus outline instead (marks.ts).
    if (highlights.has(s.id) || (highlights.has(cat.id) && dataSeries.length === 1)) return s.fill ? { css: s.fill } : roles.get(s.id) ?? markRolePaint(s.colorRole ?? 'focus', true);
    // Sign colour outranks every identity/scenario fill but loses to the three
    // authored overrides above (see signColorOverrides).
    if (signColor) return signPaint(s, val.v, options.colorblindSafe);
    if (uniformScenario.has(cat.id)) {
      return seriesIdentityPaint(s, val.scenario ?? s.scenario);
    }
    if (val.scenario) {
      return seriesIdentityPaint(s, val.scenario);
    }
    return seriesBasePaint(s, dataIdx);
  };
  const scenarioPattern = (
    s: NormSer,
    val: NormVal,
    cat: Category,
  ): 'hatch45' | 'outline' | undefined => {
    if (uniformScenario.get(cat.id) === 'PL') return undefined;
    return scenarioFillPattern(val.scenario ?? s.scenario);
  };
  const cellOutline = (cat: Category): boolean =>
    uniformScenario.get(cat.id) === 'PL';
  // A partial category hatches too, but it is no scenario: the legend's
  // scenario keys read `scenarioPattern` and the footnote names the period.
  const cellPattern = (s: NormSer, val: NormVal, cat: Category): 'hatch45' | 'outline' | undefined =>
    partialPattern(cat, scenarioPattern(s, val, cat), cellOutline(cat));
  if (signColor) signColorOverrides(cats, drawn, highlights, othersId, (s, ci) => s.vals[ci]!, warnings);
  /**
   * Every scenario pattern the CELLS will actually paint, walked over exactly
   * the cells the emit guards admit: grouped draws every non-null value (a
   * zero still paints a 0.5u stub), stacked and stacked100 skip zeros.
   * Scenario is a cell property, so a series that is AC in three categories
   * and FC in the fourth paints a hatch that `seriesPattern` cannot see; this
   * is what gives the legend its scenario key.
   */
  const paintedCells: { s: NormSer; val: NormVal; c: Category }[] = [];
  for (const s of drawn) {
    cats.forEach((c, ci) => {
      const v = plottedOf(s, ci);
      if (v === null) return;
      if (variant !== 'grouped' && v === 0) return;
      paintedCells.push({ s, val: s.vals[ci]!, c });
    });
  }
  const refPaintOf = (s: NormSer): Paint => {
    if (s.fill) return { css: s.fill };
    if (s.colorRole) return { token: markRoleToken(s.colorRole) };
    return { token: 'ink' };
  };
  return {
    css: paintCss,
    cell: cellPaint,
    pattern: cellPattern,
    outline: cellOutline,
    // what the viewer SEES: outline reads as background, hatch as a
    // mostly-background blend — auto-ink must contrast against that
    inside: (s, val, cat, dataIdx) => {
      const paint = cellPaint(s, val, cat, dataIdx);
      const css = paint === basePaints[dataIdx] ? baseColors[dataIdx] ??= paintCss(paint) : paintCss(paint);
      return effectiveFill(css, cellPattern(s, val, cat), theme);
    },
    corridor: columnCorridorPaint(options.colorblindSafe),
    ref: refPaintOf,
    refStroke: (s) => (domain.refStyle === 'tick' && !s.fill && !s.colorRole ? { token: 'axis' } : refPaintOf(s)),
    identity: seriesIdentityPaint,
    base: seriesBasePaint,
    cellPatterns: paintedCells.map(({ s, val, c }) => scenarioPattern(s, val, c)),
    partialHatch: paintedCells.flatMap(({ s, val, c }) => c.partial && cellPattern(s, val, c) !== scenarioPattern(s, val, c) ? [c] : []),
  };
}

