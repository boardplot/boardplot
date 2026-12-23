/** The key ids and the to-date words of a partial period, for the shared label and legend code that draws no period itself. */

export const RUNNING_PERIOD_LEGEND_ID = '__partial';
export const EARLIER_PARTIAL_LEGEND_ID = '__earlierPartial';

/** The English words for a running period ("to date", "MTD"), which a label may carry under any locale. */
const TO_DATE_EN = /\bto[\s-]date\b|\b[WMQY]TD\b/i;

/** Whether a running period's own words already say "to date" (any case, the locale's or the English words), so no mark repeats it. */
export function saysToDate(words: string, toDate: string): boolean {
  return (toDate !== '' && words.toLowerCase().includes(toDate.toLowerCase())) || TO_DATE_EN.test(words);
}
