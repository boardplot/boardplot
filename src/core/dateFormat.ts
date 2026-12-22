/**
 * Date format codes (a subset of common date-format codes):
 *   d, dd          day of month (1, 01)
 *   ddd, dddd      weekday (Mon, Monday)
 *   M, MM, MMM, MMMM, MMMMM   month (1, 01, Jan, January, J)
 *   Q, QQ, QQQ     quarter (1, Q1, Quarter 1)
 *   w, ww          ISO week (5, 05)
 *   yy, yyyy       year (26, 2026)
 *   'literal'      quoted literals pass through
 */

import { dateNames } from './dateNames';
import { readDateFormat } from './dateFormatRead';
import { parseISODate, utcDate } from './isoDate';

// parseISODate lives in its own module so that a chart whose layout only
// parses dates does not pull the display formatter into its React bundle.
// The name tables do too: the tick grammar reads them on every category axis.
export { parseISODate };

function isoWeek(date: Date): number {
  const d = utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = utcDate(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function quarterOf(date: Date): number {
  return Math.floor(date.getUTCMonth() / 3) + 1;
}

const TOKEN_RE = /('[^']*')|dddd|ddd|dd|d|MMMMM|MMMM|MMM|MM|M|QQQ|QQ|Q|ww|w|yyyy|yy/g;

export function formatDate(date: Date, pattern: string, language?: string): string {
  const names = dateNames(language);
  return pattern.replace(TOKEN_RE, (tok) => {
    if (tok.startsWith("'")) return tok.slice(1, -1);
    switch (tok) {
      case 'd': return String(date.getUTCDate());
      case 'dd': return String(date.getUTCDate()).padStart(2, '0');
      case 'ddd': return names.daysShort[date.getUTCDay()]!;
      case 'dddd': return names.days[date.getUTCDay()]!;
      case 'M': return String(date.getUTCMonth() + 1);
      case 'MM': return String(date.getUTCMonth() + 1).padStart(2, '0');
      case 'MMM': return names.monthsShort[date.getUTCMonth()]!;
      case 'MMMM': return names.months[date.getUTCMonth()]!;
      case 'MMMMM': return names.months[date.getUTCMonth()]![0]!;
      case 'Q': return String(quarterOf(date));
      case 'QQ': return `Q${quarterOf(date)}`;
      case 'QQQ': return `Quarter ${quarterOf(date)}`;
      case 'w': return String(isoWeek(date));
      case 'ww': return String(isoWeek(date)).padStart(2, '0');
      case 'yy': return String(date.getUTCFullYear() % 100).padStart(2, '0');
      case 'yyyy': return String(date.getUTCFullYear()).padStart(4, '0');
      default: return tok;
    }
  });
}

/** Date format-by-example → formatDate pattern (tokens in this file). */
export function datePatternFromExample(example?: string, language?: string): string {
  return readDateFormat(example, 'table', language).pattern!;
}
