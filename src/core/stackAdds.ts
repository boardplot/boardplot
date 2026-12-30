/**
 * Whether the parts of a stack add to a total. A module of
 * its own, with no imports, so the React hover records that read it link
 * nothing else of the data-gap rules.
 */

const NON_ADDITIVE = /%|\b(?:share|margin|rate)\b|\bper\s+/i;
const PERCENT = /%|\bpercent\b|^\s*pp\s*$/i;

/** A percent that names a group, not a unit: "10% off", "10 percent off" or "10%" alone, but not "Margin Q1 %". */
const PERCENT_GROUP = /\b\d+(?:[.,]\d+)?\s*(?:%|percent\b)(?=\s*[a-z])|^\s*\d+(?:[.,]\d+)?\s*(?:%|percent)\s*$/gi;

/** Whether a unit says percent, or a name does where no unit is known. */
export const saysPercent = (unit: string, name = ''): boolean => PERCENT.test(unit || name.replace(PERCENT_GROUP, ''));

/**
 * A series stated in percent (its name, its own or the chart's
 * unit, or `{ pct }` cells) is a share of its own whole, so it does not add
 * to another. A name like "Product margin" adds when its unit is money or a
 * count.
 */
export function statedInPercent(label: string, unit: string, pctCells = false): boolean {
  return pctCells || PERCENT.test(label) || PERCENT.test(unit) || (unit === '' && NON_ADDITIVE.test(label));
}

/**
 * The variant a chart draws: a percent value axis turns a column chart into a
 * 100% stack and a line chart into a 100% area. Other charts draw the variant
 * the author set.
 */
export function drawnVariant(type: string, options: { variant?: string; valueAxis?: { percent?: boolean } }): string | undefined {
  if (!options.valueAxis?.percent) return options.variant;
  return type === 'column' ? 'stacked100' : type === 'line' ? 'stacked100-area' : options.variant;
}

/** One stacked part as the additivity rule reads it. */
interface StackPart {
  label: string;
  unit?: string;
  /** Some cell of the series is a `{ pct }` cell. */
  pctCells?: boolean;
}

/**
 * a stack has a total only when its parts add: one part, no
 * part stated in percent, or parts the author declared shares of one whole.
 */
export function stackAdds(parts: readonly StackPart[], chartUnit: string | undefined, sharesOfOneWhole: boolean | undefined): boolean {
  return parts.length <= 1 || sharesOfOneWhole === true
    || !parts.some((part) => statedInPercent(part.label, part.unit ?? chartUnit ?? '', part.pctCells));
}

/**
 * Whether parts add to one whole of 100 in every sum: each sum within half a
 * point of rounding per part. A blank part (a null sum) leaves the sum unknown.
 */
export function addsTo100(sums: readonly (number | null)[], parts: number): boolean {
  return sums.length > 0 && sums.every((sum) => sum !== null && Math.abs(sum - 100) <= 0.5 * parts);
}

/** What an anchor on a stack whose parts do not add says instead of a total. */
export const NO_STACK_TOTAL = 'the stack has no total: its parts are percents of different wholes';

/**
 * What an anchor on a category without a known total says instead of one: a blank part is not 0. A growth rate or a
 * difference from the drawn parts alone would compare a full total with a partial one; the total label still prints them.
 */
export const NO_KNOWN_VALUE = 'the category has no known total: a part is blank, not 0';

/** The noValue an anchor on a category total carries: parts that do not add, or a blank part (`known` is false). */
export function noTotal(adds: boolean, known: boolean): { noValue?: string } {
  return !adds ? { noValue: NO_STACK_TOTAL } : known ? {} : { noValue: NO_KNOWN_VALUE };
}

/** What a mean over such a stack says instead of a number. */
export const NO_STACK_MEAN = 'the stack has no sums to average: its parts are percents of different wholes';

/** The fix a value-less anchor names: the category annotations and the attainment band. */
export const VALUELESS_ANCHOR_FIX = 'anchor it on one series ({ categoryId, seriesId }), or set sharesOfOneWhole when every series is a share of the same whole';

/** The fix both warnings name. */
export const SHARES_OF_ONE_WHOLE_FIX = 'set sharesOfOneWhole: true when every series is a share of the same whole, or scope it to one series';
