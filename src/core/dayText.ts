import { dateNames, dayStyle } from './dateNames';

/** A day date the engine writes itself, in the order of the chart language: '7. Dez. 2026', 'Dec 7, 2026', '7 Dec 2026'. */
export function dayText(date: Date, language?: string, year = true): string {
  const month = dateNames(language).monthsShort[date.getUTCMonth()]!;
  const day = date.getUTCDate();
  const style = dayStyle(language);
  const text = style === 'de' ? `${day}. ${month}` : style === 'us' ? `${month} ${day}` : `${day} ${month}`;
  return year ? `${text}${style === 'us' ? ',' : ''} ${String(date.getUTCFullYear()).padStart(4, '0')}` : text;
}
