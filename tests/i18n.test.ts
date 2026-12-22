/**
 * Internationalisation: locale-driven numbers and dates through the shared
 * helpers, the built-in wording block (Others, Total, Source, legend count) with
 * caller overrides, and the documented meaning of categoryAxis.dateTicks plus
 * locale.weekStartsOn.
 */
import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { getFixtures } from '../src/fixtures';
import { getChartDefinition } from '../src/core/registry';
import { requireGeometry } from '../src/core/sizing';
import { formatDate } from '../src/core/dateFormat';
import { dateTickKeep } from '../src/core/dateTicks';
import { COMPACT_SOURCE_LINES } from '../src/core/frame';
import { INTERACTIVE_LAYOUT } from '../src/core/footer';
import { resolveChartRequest } from '../src/core/request';
import { resolveTable } from '../src/core/charts/table/resolve';
import { tableFrame } from '../src/react/tablePresentation';
import type { LocaleSpec } from '../src/core/types/options';
import type { TableData, TableOptions } from '../src/core/types/table';

const pieFixture = () => getFixtures('pie').find((fixture) => fixture.id === 'streaming-genre-share')!;

function layout(type: string, fixture: { data: unknown; options?: unknown }, extra: Record<string, unknown> = {}) {
  const def = getChartDefinition(type)!;
  return requireGeometry(def.layout(def.normalize(fixture.data) as never, {
    ...def.defaults,
    ...(fixture.options ?? {}),
    ...extra,
  } as never));
}

function texts(geo: { scene: readonly unknown[] }): string {
  return geo.scene
    .filter((node): node is { t: string; lines: string[] } => (node as { t?: string }).t === 'text')
    .map((node) => node.lines.join(' '))
    .join(' | ');
}

describe('locale numbers and dates', () => {

  // A chart can silently print a decimal point where readers expect a decimal comma.
  it('suggests explicit number marks for languages that use a decimal comma', () => {
    const data = { categories: ['A', 'B'], series: [{ id: 'sales', label: 'Sales', values: [1345.6, 1000] }] };
    const warnings = (locale: LocaleSpec | string) => resolveChartRequest({ type: 'column', data, options: { locale, format: '0.0' } })
      .inputWarnings?.filter(warning => warning.code === 'locale-marks-unset') ?? [];

    for (const [language, thousands] of [['de-DE', '.'], ['de-AT', '.'], ['fr-BE', ' '], ['fr-CH', ' ']] as const) {
      expect(warnings(language), language).toMatchObject([{
        severity: 'info', field: ['options', 'locale'],
        message: expect.stringContaining(`options.locale to { language: '${language}', decimal: ',', thousands: '${thousands}' }`),
      }]);
    }
    for (const locale of ['de-CH', 'de-LI', 'es-MX', 'es-419', 'en-US',
      { language: 'de-DE', decimal: ',', thousands: '.' }, { language: 'de-DE', decimal: '.' }] as const) {
      expect(warnings(locale), JSON.stringify(locale)).toEqual([]);
    }
  });

  it('formats month names and numeric dates for de and en', () => {
    const date = new Date(Date.UTC(2026, 4, 15));
    expect(formatDate(date, 'd MMMM yyyy')).toBe('15 May 2026');
    expect(formatDate(date, 'd MMMM yyyy', 'de')).toBe('15 Mai 2026');
    expect(formatDate(date, 'dd.MM.yyyy')).toBe('15.05.2026');
    expect(formatDate(date, 'dd.MM.yyyy', 'de-DE')).toBe('15.05.2026');
  });

  // A German Gantt chart printed 'Heute, 7 Dez. 2026' and an event '22 Juni' beside the axis date '22. Juni'.
  it.each([['de-DE', '7. Dez.', '7. Dez. 2026'], ['en-US', 'Dec 7', 'Dec 7, 2026'], ['en-GB', '7 Dec', '7 Dec 2026']])('writes the dates of %s in the order of its axis', (language, short, full) => {
    const locale = { language };
    const gantt = texts(layout('gantt', { data: { rows: [{ id: 'a', label: 'Plan', items: [
      { id: 'build', kind: 'bar', label: 'Build', start: '2026-11-02', end: '2027-02-26' }, { id: 'go', kind: 'milestone', label: 'Go', start: '2026-12-07' }] }] } }, { locale, today: '2026-12-07' }));
    expect(gantt).toContain(`Go · ${short}`);
    expect(gantt).toContain(full);
    // A date column without a format, and one with its own, which stays exact.
    const table = texts(layout('table', { data: { columns: [{ id: 'n', kind: 'rowLabel', label: 'Invoice' }, { id: 'd', label: 'Due', kind: 'date' }, { id: 'e', label: 'Paid', kind: 'date', format: 'd MMM yy' }],
      rows: [{ id: 'r', label: 'Rent', cells: { d: '2026-12-07', e: '2026-12-07' } }] } }, { locale }));
    expect(table).toContain(full);
    expect(table).toMatch(/7 De[cz]\.? 26/);
    const days = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    const line = { categories: days.map((id) => ({ id, date: id })), series: [{ id: 'v', label: 'Visits', values: days.map((_, i) => 10 + i) }] };
    const names = layout('line', { data: line }, { locale, annotations: [{ kind: 'event', id: 'e', date: '2026-12-07', label: 'Launch' }] });
    expect(names.scene.flatMap((node) => node.t === 'text' && /event/.test(node.id) ? node.lines : []).join(' ')).toContain(short);
  });

  // A German Gantt that starts mid-week printed an empty first cell before 'KW 46', because 'KW 45' missed the clipped cell.
  it.each([[520, 'W45 | W46'], [960, 'KW 45 | KW 46']])('names the clipped first week of a German Gantt at %i px', (width, weeks) => {
    const data = { rows: [{ id: 'a', label: 'Plan', items: [{ id: 'build', kind: 'bar', label: 'Build', start: '2026-11-04', end: '2026-12-28' },
      { id: 'live', kind: 'milestone', label: 'Go live', start: '2026-11-19' }] }] };
    expect(texts(layout('gantt', { data }, { size: { width }, locale: { language: 'de-DE' }, calendar: { span: 'data' } }))).toContain(weeks);
  });

  // Where 'W52' missed its cell and 'W1' fitted, a Gantt from November to January named only its last three weeks.
  it('names weeks over the whole span of a Gantt where only the short names fit their cells', () => {
    const data = { rows: [{ id: 'a', label: 'Plan', items: [{ id: 'build', kind: 'bar', start: '2026-11-04', end: '2027-01-20' }] }] };
    expect(texts(layout('gantt', { data }, { size: { width: 440 } }))).toContain('W46 | W48 | W50 | W52 | W1 | W2 | W3');
  });

  // A weekly table printed W01 2025 between W52 2025 and W02 2026 for the week that starts on 29 December 2025.
  it('writes the year of the ISO week beside a week number, and the calendar year beside a day or month', () => {
    const start = new Date(Date.UTC(2025, 11, 29));
    expect(formatDate(start, "'W'ww yyyy")).toBe('W01 2026');
    expect(formatDate(start, "ddd 'Mon' w/yy")).toBe('Mon Mon 1/26');
    expect(formatDate(new Date(Date.UTC(2027, 0, 1)), "'W'ww yyyy")).toBe('W53 2026');
    expect(formatDate(start, "d MMM yyyy, 'W'ww")).toBe('29 Dec 2025, W01');
  });
});

describe('built-in wording block', () => {
  it('inherits provider strings and lets an explicit chart option win per key', () => {
    const fixture = pieFixture();
    const inherited = resolveChartRequest(
      { type: 'pie', data: fixture.data, options: {} },
      { strings: { others: 'Andere', total: 'Summe' } },
    );
    expect(inherited.options.strings).toEqual({ others: 'Andere', total: 'Summe' });
    const overridden = resolveChartRequest(
      { type: 'pie', data: fixture.data, options: { strings: { others: 'Sonstige' } } },
      { strings: { others: 'Andere', partial: 'laufend' } },
    );
    expect(overridden.options.strings).toEqual({ others: 'Sonstige', partial: 'laufend' });
  });

  it('names the Others bucket from strings and still lets topN.restLabel win', () => {
    const fixture = pieFixture();
    const fromStrings = texts(layout('pie', fixture, { topN: { n: 3 }, strings: { others: 'Sonstige' } }));
    expect(fromStrings).toContain('Sonstige');
    expect(fromStrings).not.toContain('Others');
    const fromOption = texts(layout('pie', fixture, {
      topN: { n: 3, restLabel: 'Uebrige' },
      strings: { others: 'Sonstige' },
    }));
    expect(fromOption).toContain('Uebrige');
    expect(fromOption).not.toContain('Sonstige');
  });

  it('writes the source line with the requested word', () => {
    const fixture = pieFixture();
    expect(texts(layout('pie', fixture))).toContain('Source: Brevinth label analytics, FY25');
    expect(texts(layout('pie', fixture, { strings: { source: 'Quelle' } })))
      .toContain('Quelle: Brevinth label analytics, FY25');
  });

  // A French chart can print a built-in English source prefix, while the author's wording and hidden prefixes should stay quiet.
  it('reports only the built-in source prefix visible in the scene', () => {
    const fixture = pieFixture();
    const warnings = (options: Record<string, unknown>) => layout('pie', fixture, options).warnings.filter(warning => warning.code === 'mixed-language');
    const french = { locale: { language: 'fr-FR' } };
    expect(warnings(french)).toMatchObject([{
      severity: 'warn', message: "Chart text for 'fr-FR' includes built-in English wording (Source:).",
      suggest: expect.stringContaining('options.strings.source'),
    }]);
    for (const source of ['Provenance', '', 'Source']) {
      expect(warnings({ ...french, strings: { source } })).toEqual([]);
    }
    expect(warnings({ ...french, source: 'Sources: internal' })).toEqual([]);
    const hidden = layout('pie', fixture, { ...french, target: 'dashboard', [INTERACTIVE_LAYOUT]: true, [COMPACT_SOURCE_LINES]: 0 });
    expect(texts(hidden)).not.toContain('Source:');
    expect(hidden.warnings.some(warning => warning.code === 'mixed-language')).toBe(false);
    for (const language of [undefined, 'en-GB', 'de-DE']) {
      expect(warnings({ locale: { language } })).toEqual([]);
    }
  });
});

describe('categoryAxis.dateTicks', () => {
  // Thinned day ticks must keep their month and the year of each surviving tick.
  it('keeps the month in every day tick on a narrow date axis', () => {
    const days = Array.from({ length: 200 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i * 2)).toISOString().slice(0, 10));
    const geo = layout('line', { data: {
      categories: days.map((id) => ({ id, date: id })),
      series: [{ id: 'v', label: 'Visits', values: days.map((_, i) => 1000 + i) }],
    } }, { size: { width: 360, height: 320 } });
    const ticks = geo.scene.filter(node => node.t === 'text' && node.id.startsWith('label:category:'));
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) if (tick.t === 'text') expect(tick.lines.join(' ')).toMatch(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/);
    const dates = Array.from({ length: 20 }, (_, i) => `${2000 + i}-07-04`);
    for (const type of ['column', 'line']) {
      const sparse = layout(type, { data: {
        categories: dates.map(id => ({ id, date: id })),
        series: [{ id: 'v', label: 'Count', values: dates.map((_, i) => 10 + i) }],
      } }, { size: { width: 360, height: 320 } });
      const days = sparse.scene.flatMap(node => node.t === 'text' && node.id.startsWith('label:category:')
        ? [node.owner.categoryId!.slice(0, 4)] : []);
      const years = sparse.scene.flatMap(node => node.t === 'text' && node.id.startsWith('label:category-year:') ? node.lines : []);
      expect(years, type).toEqual(days);
      expect(years, type).toContain('2019');
    }
  });

  const data = {
    categories: [
      { id: 'q1-24', label: 'Q1 24', date: '2024-03-31' },
      { id: 'q2-24', label: 'Q2 24', date: '2024-06-30' },
      { id: 'q3-24', label: 'Q3 24', date: '2024-09-30' },
      { id: 'q4-24', label: 'Q4 24', date: '2024-12-31' },
      { id: 'q1-25', label: 'Q1 25', date: '2025-03-31' },
      { id: 'q2-25', label: 'Q2 25', date: '2025-06-30' },
    ],
    series: [{ id: 'revenue', label: 'Revenue', values: [10, 12, 14, 16, 18, 20] }],
  };

  it('labels the first category of each calendar interval, then the latest period', () => {
    const yearly = texts(layout('line', { data, options: {} }, { categoryAxis: { dateTicks: 'years' } }));
    expect(yearly).toContain('Q1 24');
    expect(yearly).toContain('Q1 25');
    expect(yearly).toContain('Q2 25');
    expect(yearly).not.toContain('Q2 24');
    const monthly = texts(layout('line', { data, options: {} }, { categoryAxis: { dateTicks: 'months' } }));
    expect(monthly).toContain('Q2 24');
    expect(monthly).toContain('Q2 25');
  });

  // A default two-year daily row printed day numbers that drift from month to month ("3 2 1 31 30").
  it.each(['line', 'column', 'combo'])('names months on a default %s day row that steps past four weeks', (type) => {
    const days = Array.from({ length: 730 }, (_, i) => new Date(Date.UTC(2024, 9, 25 + i)).toISOString().slice(0, 10));
    const daily = { categories: days.map((date) => ({ id: date, date })), series: [{ id: 'sessions', label: 'Sessions', values: days.map((_, i) => 1000 + (i % 7) * 100) }] };
    const row = `| ${texts(layout(type, { data: daily, options: {} }))} |`;
    expect(row).toContain('| Jan 2025 |');
    expect(row).not.toMatch(/\| ([1-9]|[12]\d|3[01]) \|/);
    // Days named by their ISO ids alone take the same month row, with no warning about an option nobody set.
    const byId = layout(type, { data: { ...daily, categories: days.map((id) => ({ id })) }, options: {} });
    expect(`| ${texts(byId)} |`).toContain('| Jan 2025 |');
    expect(byId.warnings.map((warning) => warning.code)).not.toContain('date-ticks-unsupported');
  });

  // Days labelled by the author ('2 Feb') printed 'Jan Feb Feb Mar Mar' under a column chart, at days that start no month.
  it.each(['column', 'combo'])('prints each month once, at its first day, under a year of labelled %s days', (type) => {
    const days = Array.from({ length: 350 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)));
    const categories = days.map((date) => ({ id: formatDate(date, 'yyyy-MM-dd'), date: formatDate(date, 'yyyy-MM-dd'), label: formatDate(date, 'd MMM') }));
    const geo = layout(type, { data: { categories, series: [{ id: 'v', label: 'Orders', values: days.map((_, i) => 100 + (i * 37) % 50) }] } });
    const names = geo.scene.flatMap((node) => node.t === 'text' && node.id.startsWith('label:category:') ? [{ text: node.lines.join(' '), day: node.owner.categoryId!.slice(8) }] : []);
    const months = names.filter(({ text }) => /^[A-Z]/.test(text));
    expect(months.length).toBeGreaterThan(3);
    expect(months.map(({ day }) => day)).toEqual(months.map(() => '01'));
  });

  // At some heights the row under the days ('bis heute', the year) hid the day name above it, so a running week lost its date.
  it.each([['de', 480, 300, true], ['en', 420, 282, false]])('keeps the day name over the row under it (%s, %i x %i)', (language, width, height, partial) => {
    const days = Array.from({ length: 8 }, (_, i) => new Date(Date.UTC(2026, 7, 3 + 7 * i)).toISOString().slice(0, 10));
    const geo = layout('line', { data: { categories: days.map((id, i) => ({ id, date: id, ...(partial && i === 7 ? { partial } : {}) })),
      series: [{ id: 'v', label: 'Orders', values: [30, 50, 52, 55, 53, 58, 60, 20] }] } }, { locale: { language }, size: { width, height } });
    expect(geo.labels.filter((label) => label.id.startsWith('category') && label.hidden === 'collision')).toEqual([]);
  });

  // Weekly dates that end on 8 November dropped every second month name, because 'Nov' touched '8 Nov'.
  it.each(['line', 'column', 'combo'])('drops only the month beside the last date on a %s row with room for the others', (type) => {
    const weeks = Array.from({ length: 33 }, (_, i) => new Date(Date.UTC(2026, 2, 29 + 7 * i)).toISOString().slice(0, 10)).map((day, i) => (i ? day : '2026-04-01'));
    const row = texts(layout(type, { data: { categories: weeks.map((id) => ({ id, date: id })), series: [{ id: 'v', label: 'Orders', values: weeks.map((_, i) => 100 + i) }] } },
      { categoryAxis: { dateTicks: 'months' }, size: { width: 900, height: 400 } }));
    expect(row).toContain('Apr 2026 | May | Jun | Jul | Aug | Sep | Oct | 8 Nov');
  });

  // Daily dates from 1 January named only every second month, because 'Jan 2026' touched 'Feb'.
  it.each(['line', 'column', 'combo'])('drops only the month beside the year on a %s row of one year of days', (type) => {
    const days = Array.from({ length: 350 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const row = texts(layout(type, { data: { categories: days.map((id) => ({ id })), series: [{ id: 'v', label: 'Orders', values: days.map((_, i) => 100 + i) }] } }, { size: { width: 720 } }));
    expect(row).toContain('Jan 2026 | Mar | Apr | May | Jun | Jul | Aug | Sep | Oct | Nov | 16 Dec');
  });

  // Passes reuse the last month row; ids that hold spaces and newlines must not make two lists share it.
  it('keeps the month rows of two category lists apart', () => {
    const days = Array.from({ length: 730 }, (_, i) => new Date(Date.UTC(2024, 9, 25 + i)).toISOString().slice(0, 10));
    const a = days.map((date, i) => ({ id: `c${i}`, date }));
    const b = [{ id: `c0 ${days[0]}\nc1`, date: days[1]! }, ...a.slice(2)];
    const data = (categories: typeof a) => ({ categories, series: [{ id: 'v', label: 'Value', values: categories.map((_, i) => 1000 + (i % 7) * 100) }] });
    const alone = texts(layout('column', { data: data(b) }));
    layout('column', { data: data(a) });
    expect(texts(layout('column', { data: data(b) }))).toBe(alone);
  });

  // Column and combo refused categoryAxis, so quarter ticks under 24 monthly columns were impossible.
  it.each(['column', 'combo'])('ticks a %s row at each calendar quarter, and says when crossesBetween is ignored', (type) => {
    const months = Array.from({ length: 24 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-01`);
    const monthly = { categories: months.map((date) => ({ id: date, date })), series: [{ id: 'orders', label: 'Orders', values: months.map((_, i) => 100 + i) }] };
    const ticks = (extra: Record<string, unknown>) => layout(type, { data: monthly }, extra).scene.filter((node) => node.id.startsWith('axis:x:tick:'));
    expect(ticks({ categoryAxis: { dateTicks: 'quarters' } })).toHaveLength(8);
    expect(ticks({})).toHaveLength(0);
    const geo = layout(type, { data: monthly }, { categoryAxis: { crossesBetween: false } });
    expect(geo.warnings.map((warning) => warning.code)).toContain('cross-between-ignored');
  });

  // On a daily line the first name started at its tick, and the last date stood under the tick of the month before it.
  it('centres the first and last name of a daily line on their points and ticks the last date', () => {
    const days = Array.from({ length: 151 }, (_, i) => new Date(Date.UTC(2025, 3, 1 + i)).toISOString().slice(0, 10));
    const geo = layout('line', { data: { categories: days, series: ['Stores', 'Online'].map((id, s) => ({ id, label: id, values: days.map((_, i) => 100 + i * (s + 1)) })) } }, { size: { width: 340 } });
    for (const id of [days[0], days.at(-1)]) {
      const tick = geo.scene.find((node) => node.id === `axis:x:tick:${id}`) as { x1: number } | undefined;
      const { rect } = geo.labels.find((label) => label.id === `category:${id}` && !label.hidden)!;
      expect(rect.x + rect.w / 2).toBeCloseTo(tick!.x1, 1);
    }
  });

  // 'to date' moved under the last point while its long name stayed, and a short name moved while 'to date' stayed.
  it.each([[12, 0, 320, { month: 'long', year: 'numeric' }], [60, 1, 340, undefined]] as const)('centres the last date and its to-date words together or not at all (%i dates)', (count, months, width, words) => {
    const dates = Array.from({ length: count }, (_, i) => new Date(Date.UTC(2020, 3 + i * months, months ? 1 : 1 + i)));
    const categories = dates.map((date, i) => ({ id: `c${i}`, date: date.toISOString().slice(0, 10), ...(words ? { label: date.toLocaleDateString('en', { ...words, timeZone: 'UTC' }) } : {}), ...(i === count - 1 ? { partial: true } : {}) }));
    const geo = layout('line', { data: { categories, series: [{ id: 'v', label: 'Stores', values: categories.map((_, i) => 50 + 2 * i) }] } }, { size: { width } });
    const middle = (id: string) => { const { rect } = geo.labels.find((label) => label.id === id && !label.hidden)!; return rect.x + rect.w / 2; };
    const point = geo.axes.find(({ axis }) => axis === 'x')!.ticks.at(-1)!.pos;
    expect(Math.abs(middle(`category-under:${count - 1}`) - point) < 0.1).toBe(Math.abs(middle(`category:c${count - 1}`) - point) < 0.1);
  });

  // The first name moved back to its point, onto the next name, which then did not print.
  it('keeps every name of a weekly row that moved its names apart', () => {
    const weeks = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 0, 6 + 7 * i)));
    const categories = weeks.map((date) => ({ id: date.toISOString().slice(0, 10), label: date.toLocaleDateString('en', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' }) }));
    const geo = layout('line', { data: { categories, series: ['Stores', 'Online'].map((id, s) => ({ id, label: id, values: weeks.map((_, i) => 50 + i * (s + 4)) })) } }, { legend: 'top', size: { width: 600 }, categoryAxis: { crossesBetween: false } });
    expect(geo.labels.filter((label) => label.id.startsWith('category:') && !label.hidden)).toHaveLength(12);
  });

  // On lines that fall to the axis the centred last name took the seat of the line names, and a key row replaced them.
  it('keeps the names at the ends of lines that fall to the date row', () => {
    const days = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 3, 1 + i)));
    const categories = days.map((date, i) => ({ id: date.toISOString().slice(0, 10), label: date.toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }), ...(i === 11 ? { partial: true } : {}) }));
    const geo = layout('line', { data: { categories, series: ['Stores', 'Online', 'Partners'].map((id, s) => ({ id, label: id, values: days.map((_, i) => (11 - i) * (3 + s)) })) } }, { title: 'Sales', size: { width: 400 } });
    expect(geo.warnings.map(({ code }) => code)).not.toContain('line-end-label-key');
  });

  // A value-sorted row drew a quarter tick under almost every column and dropped a column name, with no warning.
  it('ignores dateTicks and warns on a column row that is not in date order', () => {
    const months = Array.from({ length: 24 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-01`);
    const monthly = { categories: months.map((date) => ({ id: date, date })), series: [{ id: 'orders', label: 'Orders', values: months.map((_, i) => (i * 7) % 24) }] };
    const geo = layout('column', { data: monthly }, { categoryAxis: { dateTicks: 'quarters' }, sort: { categories: 'desc' } });
    expect(geo.scene.filter((node) => node.id.startsWith('axis:x:tick:'))).toHaveLength(0);
    expect(geo.warnings.map((warning) => warning.code)).toContain('date-ticks-unsupported');
  });

  it('refuses the combination when a category carries no ISO date', () => {
    const undated = { ...data, categories: data.categories.map((category, index) => index === 1
      ? { id: category.id, label: category.label }
      : category) };
    const geo = layout('line', { data: undated, options: {} }, { categoryAxis: { dateTicks: 'years' } });
    expect(geo.warnings.some((warning) => warning.code === 'date-ticks-unsupported')).toBe(true);
    expect(texts(geo)).toContain('Q2 24');
  });

  it('reports weekStartsOn when the interval cannot use it', () => {
    const geo = layout('line', { data, options: {} }, {
      categoryAxis: { dateTicks: 'quarters' },
      locale: { weekStartsOn: 0 },
    });
    expect(geo.warnings.some((warning) => warning.code === 'week-start-ignored')).toBe(true);
  });

  it('moves the week boundary with weekStartsOn', () => {
    const dates = ['2024-03-02', '2024-03-03', '2024-03-04'];
    expect(dateTickKeep(dates, 'weeks', 1)).toEqual([true, false, true]);
    expect(dateTickKeep(dates, 'weeks', 0)).toEqual([true, true, false]);
    expect(dateTickKeep(dates, 'months')).toEqual([true, false, false]);
    expect(dateTickKeep(dates, 'quarters')).toEqual([true, false, false]);
    expect(dateTickKeep(['2024-03-02', undefined], 'years')).toBeNull();
  });
});

describe('provider locale reaches chart layout', () => {
  const data = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    series: [{ id: 'value', label: 'Value', values: [12.5, 1234.5] }] };
  // The language changes words only: an inherited German language must not switch the marks, and the inherited marks reach authored examples too.
  it.each(['column', 'bar', 'line', 'dot'])('%s keeps the default marks under an inherited language and takes inherited marks', (type) => {
    const request = resolveChartRequest({ type, data, options: { size: { width: 1000, height: 550 } } }, { locale: 'de-DE' });
    const geo = requireGeometry(getChartDefinition(type)!.layout(request.data as never, request.options as never));
    // Default number rule (three digits of the largest value): before "1,234.5" and not "1.234,5".
    expect(texts(geo)).toContain('1,235');
    expect(texts(geo)).not.toContain('1.235');
    const explicit = resolveChartRequest({ type, data, options: { format: '1,234.5', size: { width: 1000, height: 550 } } }, { locale: { language: 'de-DE', decimal: ',' } });
    expect(texts(requireGeometry(getChartDefinition(type)!.layout(explicit.data as never, explicit.options as never))))
      .toContain('1.234,5');
  });
  // Explicit marks reach charts outside the table family: an axis tick or value label from an English example must not keep its point.
  it('prints axis ticks and value labels with explicit locale marks', () => {
    const geo = layout('line', { data: { ...data, series: [{ ...data.series[0]!, values: [1.5, 2.25] }] }, options: { format: '1.25', locale: { decimal: ',' } } });
    expect(texts(geo)).toMatch(/\d,\d/);
    expect(texts(geo)).not.toMatch(/\d\.\d/);
  });
  it('keeps the default marks for unauthored table numbers under a language', () => {
    const request = resolveChartRequest({ type: 'table', data: {
      columns: [{ id: 'name', kind: 'rowLabel', label: 'Name' }, { id: 'value', kind: 'value', label: 'Value' }],
      rows: [{ id: 'a', label: 'A', cells: { value: 12.5 } }],
    }, options: {} }, { locale: 'de-DE' });
    const table = getChartDefinition('table')!.layout(request.data as never, request.options as never) as any;
    expect(JSON.stringify(table)).toContain('12.5');
    expect(JSON.stringify(table)).not.toContain('12,5');
  });
});

// Cohort defaults must use German words without changing authored labels or number separators.
it('uses German wording in cohort heatmaps and exhibit tables', () => {
  const data = { cohorts: [
    { id: 'a', label: 'Authored Alpha', active: [1000, 600, 400] },
    { id: 'b', label: 'Authored Beta', active: [800, 400] },
    { id: 'c', label: 'Authored Gamma', active: [500] },
  ] };
  for (const variant of ['heatmap', 'pure', 'stepped']) {
    const geo = layout('cohort', { data }, { variant, locale: { language: 'de' },
      size: { width: 1000, height: 800 }, averages: 'weighted', total: 'weighted', methodNote: true,
      notes: { show: ['note', 'method', 'disclosure'], placement: 'frame' } });
    const words = texts(geo);
    expect(words).toContain('Authored Alpha');
    expect(words).toContain('Periode 0');
    expect(words).not.toMatch(/Retention|Cohort size|Weighted average|Period [0-9]|Low|High|blank|cohorts/);
    expect(words).not.toContain('1.000');
    expect(geo.a11y.desc).not.toMatch(/Cohort |cohorts|Weighted average|not reached/);
  }
});

// A table's accessible summary and the React frame were English under a German locale.
it('words the table summary and React source line in the table language', () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel', label: 'Unit' }, { id: 'a', kind: 'value', label: 'Sales', format: '1,234' }],
    rows: [{ id: 'all', label: 'All', role: 'total', totalPolicy: 'derive', children: [
      { id: 'north', label: 'North', cells: { a: 1.4 } }, { id: 'south', label: 'South', cells: { a: 1.4 } }] }] };
  const options = { locale: { language: 'de' }, source: 'Internal data' };
  const frame = tableFrame(resolveTable(data as TableData, options as TableOptions).table, options as never);
  expect(frame.source).toBe('Quelle: Internal data');
  expect(frame.summary).toBe('Tabelle mit 3 Zeilen und 2 Spalten');
});
