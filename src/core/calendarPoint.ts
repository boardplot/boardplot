import { isoWeek, parseISODate, utcDate } from './isoDate';

export type CalendarUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

interface CalendarPoint { unit: CalendarUnit; date: Date; week?: number; weekYear?: number }

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const WEEK = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;
const QUARTER = /^(\d{4})-Q([1-4])$/;

/** The calendar period a category's date or id names: a day, week, month or quarter, and a plain year where `includeYear` allows it. */
export function calendarPoint(text: string, includeYear = false): CalendarPoint | undefined {
  if (includeYear && /^\d{4}$/.test(text)) return { unit: 'year', date: utcDate(+text, 0) };
  const day = parseISODate(text);
  if (day) return { unit: 'day', date: day };
  const month = MONTH.exec(text);
  if (month) return { unit: 'month', date: utcDate(+month[1]!, +month[2]! - 1) };
  const quarter = QUARTER.exec(text);
  if (quarter) return { unit: 'quarter', date: utcDate(+quarter[1]!, (+quarter[2]! - 1) * 3) };
  const week = WEEK.exec(text);
  if (!week) return undefined;
  // Monday of the week: week 1 holds 4 January.
  const jan4 = utcDate(+week[1]!, 0, 4);
  const date = utcDate(+week[1]!, 0, 4 - ((jan4.getUTCDay() + 6) % 7) + (+week[2]! - 1) * 7);
  const iso = isoWeek(date);
  return iso.weekYear === +week[1]! && iso.week === +week[2]! ? { unit: 'week', date, ...iso } : undefined;
}

export const monthIndex = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
export const isMonthEnd = (date: Date) => utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 0).getUTCDate() === date.getUTCDate();

/** Day dates that all sit on month starts (or all on month ends) at whole-month steps read as months, quarters or years. */
export function dayUnit(dates: readonly Date[]): CalendarUnit {
  if (dates.length < 2) return 'day';
  const ends = dates.every(isMonthEnd);
  if (!ends && !dates.every((date) => date.getUTCDate() === 1)) return 'day';
  const months = dates.map(monthIndex);
  const steps = months.slice(1).map((m, i) => m - months[i]!);
  if (steps.some((step) => step <= 0)) return 'day';
  // A quarter ends in March, June, September or December; it starts a month after the one before.
  const phase = ends ? 2 : 0;
  if (months.every((m) => m % 12 === (ends ? 11 : 0)) && steps.every((step) => step % 12 === 0)) return 'year';
  if (months.every((m) => m % 3 === phase) && steps.every((step) => step % 3 === 0)) return 'quarter';
  return 'month';
}
