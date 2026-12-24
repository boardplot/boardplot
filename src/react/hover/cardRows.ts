/**
 * What the hover card says about the hovered category beyond the record's own
 * facts: the period it names, with its grain and year ("Week of 14 Sep 2026",
 * "January 2027", "W38 to date"), and the order its series take (the key's).
 * The records keep their own wording for the data table; only the card reads
 * these.
 */

import { chartString } from '../../core/strings/hover';
import { calendarPoint, dayUnit } from '../../core/calendarPoint';
import { DATE_NAME_LANGUAGES, dateNames } from '../../core/dateNames';
import { runningPeriodIds, saysToDate } from '../../core/partialPeriod';
import { scenarioFillPattern } from '../../core/scenarioPairs';
import type { ResolvedChartRequest } from '../../core/request';
import type { InteractionRecord } from '../../core/a11y/types';
import type { StringsSpec } from '../../core/types/options';
import type { Category } from '../../core/types/data';
import { dayText } from '../../core/dayText';

interface SourceCategory { id: string; label?: string; date?: string; partial?: boolean; role?: string; group?: string }
interface SourceSeries { id?: unknown; label?: unknown; role?: unknown; scenario?: unknown; values?: unknown }
interface SourceChart { type?: string; data?: { categories?: unknown[]; series?: unknown[]; panels?: unknown[] };
  options?: { strings?: StringsSpec; subtitle?: unknown; title?: unknown; legend?: { order?: unknown } } }

const DAY = 86400000;

/** The panel a record's `target.panel` path names inside a grid's data, else the chart itself. */
function sourceChart(request: ResolvedChartRequest, panel: string | undefined): SourceChart {
  let chart = request as unknown as SourceChart;
  for (const id of panel?.split('/') ?? []) {
    const child = chart.data?.panels?.find(entry => (entry as { id?: unknown })?.id === id) as SourceChart | undefined;
    // A metric stack's panels hold no data of their own: the stack's categories name the period.
    if (!child?.data) break;
    chart = child;
  }
  return chart;
}

function categoriesOf(chart: SourceChart): SourceCategory[] | undefined {
  const list = chart.data?.categories;
  if (!Array.isArray(list)) return undefined;
  return list.map(entry => typeof entry === 'string' ? { id: entry } : entry as SourceCategory);
}

/** The words beside the numbers and names of a date: "week of 7 Sep", "7th", "1er", "Sep MTD". "Mrz" is Excel's short März. */
const DATE_WORD = /^(?:week|woche|of|ab|st|nd|rd|th|er|mrz|mtd|wtd)$/;
/** A week and its number: "CW36", "KW 36", "36. KW", "Week 36", "Sem. 36"; or its first day's "w/c". */
const WEEK_NUMBER = /(?<!\p{L})(?:w\/c|\d\d?\. ?kw|(?:[ck]?w|wk|week|woche|sem(?:aine|ana)?|sett(?:imana)?)[ .]*\d\d?(?!\d))/gu;

/**
 * Whether a label only repeats the date of its period, in any shipped
 * language ("Jan", "CW36", "14 Sep", "2026-01"): every name and number in it
 * is one the date has. "Q1 FY25", "Sprint 1" and "P3" are names of their own,
 * and so is a year alone where each date has another year (a fiscal year).
 */
function repeatsDate(label: string, date: Date, unit: string, dates: readonly Date[], toDate: string): boolean {
  const text = label.trim().toLowerCase();
  if (/^\d{4}$/.test(text) && new Set(dates.map(entry => entry.getUTCFullYear())).size === dates.length) return false;
  // A lone small number is an axis tick, such as the day.
  if (/^\d\d?$/.test(text)) return true;
  const words = toDate.split(' ');
  const numbers = new Set<number>();
  // A week may be named by any of its days, and its date may be its first or its last day.
  const reach = unit === 'week' ? 6 : 0;
  for (let offset = -reach; offset <= reach; offset++) {
    const day = new Date(date.getTime() + offset * DAY);
    const month = day.getUTCMonth(), year = day.getUTCFullYear(), weekday = day.getUTCDay();
    for (const number of [day.getUTCDate(), month + 1, year, year % 100]) numbers.add(number);
    for (const language of DATE_NAME_LANGUAGES) {
      const names = dateNames(language);
      words.push(names.months[month]!, names.monthsShort[month]!, names.days[weekday]!, names.daysShort[weekday]!);
    }
  }
  return (text.replace(WEEK_NUMBER, ' ').match(/\p{L}+|\d+/gu) ?? []).every(part => /\d/.test(part) ? numbers.has(Number(part))
    // Any cut of a name from three letters on ("Sept"), and an axis of initials ("J").
    : DATE_WORD.test(part) || words.some(word => word.toLowerCase() === part || ((part.length > 2 || part === text) && word.toLowerCase().startsWith(part))));
}

/**
 * A category's period with its grain and year, from the dates of every
 * category of its chart: a 7-day step is a week (the first may be cut), month starts a month. An
 * authored name of its own ("Q1 FY25", "Sprint 1") stays, as the record words
 * it (`name`), and an authored quarter or year keeps the record's heading.
 */
function periodName(all: readonly SourceCategory[], at: number, locale: string | undefined, toDate: string, name?: string): string | undefined {
  // A total category names no period, and the periods beside it keep theirs.
  if (all[at]!.role === 'total') return undefined;
  const categories = all.filter(category => category.role !== 'total');
  const index = categories.indexOf(all[at]!);
  const points = categories.map(category => calendarPoint(category.date ?? category.id));
  if (points.some(point => point === undefined) || new Set(points.map(point => point!.unit)).size !== 1) return undefined;
  const point = points[index]!;
  // Groups over the same months repeat them, so the grain is that of the distinct dates in time order.
  const dates = [...new Map(points.map(entry => [entry!.date.getTime(), entry!.date])).values()].sort((a, b) => a.getTime() - b.getTime());
  let unit: string = point.unit;
  if (unit === 'day') {
    unit = dayUnit(dates);
    const steps = dates.slice(1).map((date, at) => date.getTime() - dates[at]!.getTime());
    // A first week that a month or quarter start cuts short is still a week.
    const cut = steps.length > 2 && steps[0]! < 7 * DAY ? 1 : 0;
    if (unit === 'day' && steps.length > 0 && steps.slice(cut).every(step => step === 7 * DAY)) unit = 'week';
  }
  const { date } = point;
  const { label } = categories[index]!;
  if (label !== undefined && (unit === 'quarter' || unit === 'year')) return undefined;
  if (label !== undefined && !repeatsDate(label, date, unit, dates, toDate)) return name;
  const year = date.getUTCFullYear();
  const names = dateNames(locale);
  const day = dayText(date, locale);
  if (unit === 'year') return String(year);
  if (unit === 'quarter') return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${year}`;
  if (unit === 'month') return `${names.months[date.getUTCMonth()]} ${year}`;
  if (unit === 'week') return chartString({ locale: { language: locale } }, 'weekOf', { v1: day });
  return day;
}

/**
 * The card's title for a record's category: its period where every category
 * of the chart has a date and the label is no name of its own, else its authored label; a running period
 * (`partial`) adds the chart's "to date" words, and a period that stands in
 * several groups its group ("April 2026, North"). Undefined where the record
 * has no category, or where the card's own heading already says it all.
 */
export function cardTitle(request: ResolvedChartRequest, record: InteractionRecord, records: readonly InteractionRecord[] = []): string | undefined {
  const categoryId = record.target.owner.categoryId;
  if (categoryId === undefined || record.target.owner.annotationId !== undefined || record.event) return undefined;
  // A record that names its series only in its label (a waffle of several series) keeps that label.
  if (record.target.owner.seriesId !== undefined && !record.seriesLabel && !record.valueLabel && record.label !== record.categoryLabel) return undefined;
  const chart = sourceChart(request, record.target.panel);
  const categories = categoriesOf(chart);
  const index = categories?.findIndex(category => category.id === categoryId) ?? -1;
  if (index < 0) return undefined;
  const locale = request.locale?.language;
  const toDate = chartString({ locale: { language: locale }, strings: chart.options?.strings ?? request.options.strings }, 'toDate');
  const period = periodName(categories!, index, locale, toDate, record.categoryLabel);
  const { group, partial } = categories![index]!;
  // An authored label carries its group already (`categoryNameWithGroup`), and months under their years need none.
  const grouped = (title: string) => period !== undefined && period !== record.categoryLabel && group && (chart.type === 'column' || chart.type === 'bar') && groupsShareDates(categories!) ? `${title}, ${group}` : title;
  if (!partial || !running(chart, categories!, records.filter(other => other.target.panel === record.target.panel)).has(categoryId)) return period && grouped(period);
  const heading = period ?? record.categoryLabel ?? categories![index]!.label ?? categoryId;
  return grouped(toDate === '' || saysToDate(heading, toDate) ? heading : `${heading} ${toDate}`);
}

/** Whether one date stands in more than one group, so that the period alone names no single mark. */
function groupsShareDates(categories: readonly SourceCategory[]): boolean {
  const groups = new Map<string, string | undefined>();
  for (const { id, date = id, group } of categories) {
    if (groups.has(date) && groups.get(date) !== group) return true;
    groups.set(date, group);
  }
  return false;
}

/**
 * The categories that run now: a partial period with no actual after it. An
 * earlier partial period has closed. An actual is a value the chart's
 * records hold for a series that is no reference, and that the chart does
 * not draw as forecast or plan (hatched, outlined), as the chart counts it.
 */
function running(chart: SourceChart, categories: readonly SourceCategory[], records: readonly InteractionRecord[]): Set<string> {
  const series = (Array.isArray(chart.data?.series) ? chart.data!.series : []) as SourceSeries[];
  const references = new Set(series.filter(entry => entry?.role === 'reference').map(entry => entry.id));
  const actual = new Set<string>();
  for (const record of records) {
    const { categoryId, seriesId, annotationId } = record.target.owner;
    if (categoryId !== undefined && annotationId === undefined && !references.has(seriesId) && record.value.state === 'value'
      && scenarioFillPattern(record.scenario) === undefined) actual.add(categoryId);
  }
  return runningPeriodIds(categories as readonly Category[], index => records.length === 0 || actual.has(categories[index]!.id));
}

/**
 * The chart's metric where its records name none: a sparkline's subtitle
 * measure (or a subtitle of words alone), else a title short enough to be a
 * name; a funnel's series, which its last stages name nowhere else.
 */
export function metricName(request: ResolvedChartRequest, panel?: string, seriesId?: string): string | undefined {
  const chart = sourceChart(request, panel);
  const top = chart === (request as unknown as SourceChart);
  const type = top ? request.type : chart.type;
  const options = (top ? request.options : chart.options) as SourceChart['options'];
  if (type === 'funnel') {
    const series = (Array.isArray(chart.data?.series) ? chart.data!.series : []) as SourceSeries[];
    const label = (series.length === 1 ? series[0] : series.find(entry => entry?.id === seriesId))?.label;
    return typeof label === 'string' && label.trim() ? label.trim() : undefined;
  }
  if (type !== 'sparkline') return undefined;
  const subtitle = options?.subtitle;
  const measure = typeof subtitle === 'string' ? subtitle : (subtitle as { measure?: unknown } | undefined)?.measure;
  if (typeof measure === 'string' && measure.trim()) return measure.trim();
  const title = typeof options?.title === 'string' ? options.title.trim() : '';
  return title && title.split(/\s+/).length <= 4 ? title : undefined;
}

/**
 * The series that stand in a stack, by `stackKey`: every series of a
 * stacked column, bar or area that is no reference, and a combo's column
 * series. A part with no value in any shown category still has its place.
 */
export function stackSeries(request: ResolvedChartRequest, panels: readonly (string | undefined)[]): Set<string> {
  const ids = new Set<string>();
  for (const panel of panels) {
    const chart = sourceChart(request, panel);
    const top = chart === (request as unknown as SourceChart);
    const type = top ? request.type : chart.type;
    const variant = ((top ? request.options : chart.options) as { variant?: unknown } | undefined)?.variant;
    const series = (Array.isArray(chart.data?.series) ? chart.data!.series : []) as (SourceSeries & { kind?: unknown })[];
    const stacked = (type === 'column' || type === 'bar' || type === 'area') && (variant === 'stacked' || variant === 'stacked100');
    for (const entry of series) {
      if (typeof entry?.id !== 'string' || entry.role === 'reference') continue;
      if (stacked || (type === 'combo' && (entry.kind ?? 'column') === 'column')) ids.add(`${top ? '' : panel ?? ''}\u0000${entry.id}`);
    }
  }
  return ids;
}

/**
 * The place of each record's series in the key: its place in the drawn
 * legend (`legend`, the chart's own) or the legend's authored order (a
 * panel's), else in the spec's series list, else (a series the engine
 * adds) after them in record order.
 */
export function keyOrder(request: ResolvedChartRequest, records: readonly InteractionRecord[], legend?: readonly string[], panels: readonly string[] = []): Map<InteractionRecord, number> {
  const panelRank = new Map(panels.map((panel, index) => [panel, index]));
  const ranks = new Map<string | undefined, Map<string, number>>();
  const rankOf = (panel: string | undefined) => {
    let rank = ranks.get(panel);
    if (!rank) {
      const chart = sourceChart(request, panel);
      const series = chart.data?.series;
      const ids = (Array.isArray(series) ? series : []).flatMap(entry => {
        const id = (entry as { id?: unknown } | undefined)?.id;
        return typeof id === 'string' ? [id] : [];
      });
      // The drawn key leads (a grid's shared key for each of its panels), then
      // an authored legend order; series they leave out follow in data order.
      const authored = (chart === (request as unknown as SourceChart) ? request.options : chart.options) as SourceChart['options'];
      const own = Array.isArray(authored?.legend?.order) ? (authored!.legend!.order as unknown[]).filter((id): id is string => typeof id === 'string') : [];
      const drawn = legend?.filter(id => panel === undefined || ids.includes(id)) ?? [];
      const order = drawn.length ? [...drawn, ...own.filter(id => !drawn.includes(id))] : own;
      ranks.set(panel, rank = new Map([...order, ...ids.filter(id => !order.includes(id))].map((id, index) => [id, index] as const)));
    }
    return rank;
  };
  return new Map(records.map((record, index) => {
    const { seriesId } = record.target.owner;
    const rank = seriesId === undefined ? undefined : rankOf(record.target.panel).get(seriesId);
    // A grid lists its panels in the order they are drawn, each panel's series in its key's order.
    return [record, (panelRank.get(record.target.panel ?? '') ?? 0) * 2 * records.length + (rank ?? records.length + index)];
  }));
}

/** Each panel's title by its path, for a card row whose series name another panel's row repeats. */
export function panelNames(request: ResolvedChartRequest, panels: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const panel of panels) {
    const chart = sourceChart(request, panel);
    // The panel's heading (`title` on the panel), else its chart's title.
    const own = chart === (request as unknown as SourceChart) ? undefined : chart as SourceChart & { title?: unknown };
    const title = typeof own?.title === 'string' && own.title.trim() ? own.title : own?.options?.title;
    const text = typeof title === 'string' ? title : (title as { text?: unknown } | undefined)?.text;
    names.set(panel, typeof text === 'string' && text.trim() ? text.trim() : panel.split('/').at(-1)!);
  }
  return names;
}
