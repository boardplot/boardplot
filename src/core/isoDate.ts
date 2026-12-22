/** A UTC date. setUTCFullYear, not Date.UTC, which reads years 0–99 as 1900–1999. */
export function utcDate(year: number, month: number, day = 1): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

/** Parse ISO dates (yyyy-mm-dd) without timezone surprises. */
export function parseISODate(s: string): Date | null {
  // A month past 12 would reach the engine's own date parser, which reads it as another date.
  if (typeof s !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])-\d{2}$/.test(s)) return null;
  const date = new Date(s);
  // A day past the month's end rolls into the next month or gives no date.
  return date.getUTCDate() === Number(s.slice(8)) ? date : null;
}

/** ISO 8601 week and week-year: the week holding the year's first Thursday is week 1. */
export function isoWeek(date: Date): { week: number; weekYear: number } {
  const thursday = utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  const weekYear = thursday.getUTCFullYear();
  return { week: 1 + Math.floor((thursday.getTime() - utcDate(weekYear, 0, 1).getTime()) / 604800000), weekYear };
}
