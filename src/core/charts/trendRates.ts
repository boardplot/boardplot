/** The printed slopes of the trend fits of a line or scatter chart. */

import { AUTO_MAX_DECIMALS, MAX_FORMAT_DECIMALS, roundHalfUp, scientificParts, scientificText } from '../formatPrecision';
import { defaultSetSpec, exampleSpec, formatWithSpec, MAGNITUDE_DIVISOR, MAGNITUDE_NEXT, type NumberFormatSpec } from '../formatSpec';
import { isPercentUnit } from '../numberSets';
import type { Id } from '../types/cell';
import { withUnit } from '../unitJoin';

/**
 * Trend rates choose their own magnitude and precision; they never use the small-value bound policy.
 * Without an example a rate is a statistic set of one value: a rate of a
 * percent or points measure prints in points, another unit follows the number.
 */
function trendRateFormatter(example: string | undefined, locale?: string, unit?: string, signed = false): (rate: number) => string {
  if (!example) {
    const points = isPercentUnit(unit);
    return (rate) => withUnit(formatWithSpec(rate, { ...defaultSetSpec([rate], locale, points ? undefined : unit, points ? { kind: 'percent' } : {}), suffix: points ? 'pp' : '', signed }),
      points ? undefined : unit, false, locale);
  }
  const spec = exampleSpec(example, locale);
  // Unsigned scatter rates keep their minus style under a parentheses example.
  // Points take the spacing the chart's % takes: "+0.40pp" beside "12.5%", "+0,40 pp" beside "12,5 %".
  const face = { ...spec, automatic: false, signed, negative: signed ? spec.negative : 'minus' as const,
    suffix: spec.suffix.includes('%') ? spec.suffix.replace(/%/g, 'pp') : unit?.includes('%') ? 'pp' : spec.suffix };
  const missingUnit = spec.prefix || face.suffix || spec.magnitude !== 'none' ? undefined : unit;
  const precision = (scaled: number): number => scaled === 0 || scaled >= 100 ? 0 : scaled >= 1 ? 1 : 1 - Math.floor(Math.log10(scaled));
  if (spec.magnitudeInAffix || spec.exponent) return rate => withUnit(formatWithSpec(rate, face), missingUnit, false, locale);
  return rate => {
    const abs = Math.abs(rate);
    let magnitude: NumberFormatSpec['magnitude'] = spec.magnitude === 'none' ? 'none' : abs >= 1e9 ? 'bn' : abs >= 1e6 ? 'm' : abs >= 1e3 ? 'k' : 'none';
    let decimals = 0;
    let authored = false;
    // The magnitude and the band are chosen after rounding: 999,960 prints "+1.0M", not "+1,000.0k"; 0.00099996 prints "+0.0010".
    for (;;) {
      const scaled = abs / MAGNITUDE_DIVISOR[magnitude];
      const order = scaled === 0 ? 0 : Math.floor(Math.log10(scaled));
      authored = example !== undefined && (scaled === 0 || order + spec.decimals >= 1);
      decimals = authored ? spec.decimals : precision(scaled);
      // A rounded boundary belongs to its new band: 99.96 → 100, 0.996 → 1.0.
      if (!authored && decimals <= MAX_FORMAT_DECIMALS) decimals = precision(Number(roundHalfUp(scaled, decimals)));
      const next: NumberFormatSpec['magnitude'] | null = MAGNITUDE_NEXT[magnitude];
      if (spec.magnitude === 'none' || (next === null && magnitude !== 'none') || Number(roundHalfUp(scaled, Math.min(decimals, MAX_FORMAT_DECIMALS))) < 1000) break;
      magnitude = next ?? 'k';
    }
    // Two significant digits past AUTO_MAX_DECIMALS print in scientific form, as automatic values do: "1.0 × 10⁻¹³", not 14 decimals.
    const scientific = !authored && decimals > AUTO_MAX_DECIMALS;
    const rateSpec = { ...face, magnitude, decimals: Math.min(MAX_FORMAT_DECIMALS, decimals), rollMagnitude: false as const };
    if (scientific) {
      const { digits } = scientificParts(Math.abs(rate));
      return withUnit(formatWithSpec(Math.sign(rate) * digits, { ...rateSpec, decimals: 1, suffix: `${scientificText(Math.abs(rate), () => '')}${face.suffix}` }), missingUnit, false, locale);
    }
    return withUnit(formatWithSpec(rate, rateSpec), missingUnit, false, locale);
  };
}

/** How one trend's slope prints: the authored example and the unit of its values (a percent unit prints points). */
export interface TrendRateFace {
  example?: string;
  unit?: string;
}

/**
 * The slope text of each trend fit of one chart, by fit id. A slope under an
 * authored example prints as trendRateFormatter says. The slopes without one
 * that share a unit form one statistic set under the default rule:
 * 0.4 beside 0.04 prints 0.40. `levelWords` is the scale-word decision of the
 * chart's level set, which the slope set takes. Built once in the domain step.
 */
export function trendRateTexts(fits: readonly { id: Id; slope: number }[], faceOf: (fit: { id: Id; slope: number }) => TrendRateFace, locale: string | undefined, signed: boolean, levelWords?: boolean): Map<Id, string> {
  const texts = new Map<Id, string>();
  const sets = new Map<string, { unit: string | undefined; fits: { id: Id; slope: number }[] }>();
  for (const fit of fits) {
    const face = faceOf(fit);
    if (face.example !== undefined) {
      texts.set(fit.id, trendRateFormatter(face.example, locale, face.unit, signed)(fit.slope));
      continue;
    }
    const key = face.unit ?? '';
    let set = sets.get(key);
    if (!set) sets.set(key, set = { unit: face.unit, fits: [] });
    set.fits.push(fit);
  }
  for (const { unit, fits: members } of sets.values()) {
    // A rate of percent levels is in percentage points.
    const points = isPercentUnit(unit);
    const textUnit = points ? undefined : unit;
    // The slopes take the scale-word decision of the chart's level set: "+2.70k per period" beside labels "59.1k".
    const spec = { ...defaultSetSpec(members.map((fit) => fit.slope), locale, textUnit, points ? { kind: 'percent' } : levelWords === undefined ? {} : { words: levelWords }), suffix: points ? 'pp' : '', signed };
    for (const fit of members) texts.set(fit.id, withUnit(formatWithSpec(fit.slope, spec), textUnit, false, locale));
  }
  return texts;
}
