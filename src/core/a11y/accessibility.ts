import { chartString } from '../strings/a11y-accessibility';
import { interactionValueText, rawUnit } from './valueText';
import type { InteractionRecord, InteractionValue } from './types';

/**
 * Record-derived accessible structures.
 *
 * Everything here reads the existing `InteractionRecord` population and the
 * existing shared value formatter. Nothing is measured, no geometry is
 * consulted, no value is invented: a fact the records do not carry is reported
 * as unavailable instead of being estimated, and a suppressed value keeps its
 * existing withheld wording rather than its raw number.
 */

/** How the accessible data table is presented by the React surface. */
export type A11yTablePlacement = 'hidden' | 'toggle' | 'below';

/** One table cell: formatted with the shared rules, tagged with its value state. */
interface A11yTableCell {
  text: string;
  state: InteractionValue['state'];
}

interface A11yTableColumn {
  /** The owner id its first part goes by. Two panels can use one id for two columns. */
  key: string;
  label: string;
  /** Declared unit of this column's values, when the records carry one. */
  unit?: string;
}

interface A11yTableRow {
  id: string;
  /** Nesting depth of the row header; panel grouping sits above its categories. */
  level: number;
  header: string;
  /** One cell per column, in column order; null means no record was drawn. */
  cells: readonly (A11yTableCell | null)[];
}

export interface A11yDataTable {
  locale?: string;
  caption: string;
  columns: readonly A11yTableColumn[];
  rows: readonly A11yTableRow[];
}

/** What a row of the table lists: a category, a point, a table column, or a part that stands alone, such as a link. */
function rowIdentity({ target: { owner } }: InteractionRecord): string | undefined {
  return owner.categoryId ?? owner.pointId ?? (owner.rowId === undefined ? owner.segmentId : undefined) ?? owner.colId;
}

/** What a column of the table lists. A bar table names its number column or panel beside the row (`colId`), so the same segment in two panels is two columns. */
function columnIdentity(record: InteractionRecord): string | undefined {
  const { categoryId, colId, rowId, segmentId, seriesId } = record.target.owner;
  const series = segmentId !== undefined && segmentId === rowIdentity(record) ? undefined : seriesId ?? rowId ?? segmentId;
  return categoryId === undefined && segmentId === undefined ? series : [colId, series].filter(id => id !== undefined).join('\0') || undefined;
}

/** One of several items of its row, such as a bar or a date of a Gantt row, and no value of a series. */
function isPart({ target: { owner } }: InteractionRecord): boolean {
  return owner.segmentId !== undefined;
}

function sameMark(a: InteractionRecord, b: InteractionRecord): boolean {
  return a.nodeIds.length > 0 && a.nodeIds[0] === b.nodeIds[0];
}

interface Column { key: string; label: string; cells: Map<string, InteractionRecord[]> }

/**
 * The columns, each with its records by row. Two parts under one name share a
 * column, and a row that holds both lists both; one mark drawn in two halves
 * counts once. Two series of one name that meet in a row stay two columns, the
 * later one numbered.
 */
function columnsOf(records: readonly InteractionRecord[], language?: string): Column[] {
  const parts = new Map<string, Column>();
  for (const record of records) {
    const id = columnIdentity(record);
    const label = record.names?.column ?? record.seriesLabel ?? id ?? chartString({ locale: { language } }, 'valueName');
    const key = JSON.stringify([id, label]);
    const part = parts.get(key) ?? { key: id ?? 'value', label, cells: new Map<string, InteractionRecord[]>() };
    parts.set(key, part);
    if (!part.cells.has(rowKey(record))) part.cells.set(rowKey(record), [record]);
  }
  const columns = new Map<string, Column>();
  for (const part of parts.values()) {
    const fits = (column: Column | undefined) => !column || [...part.cells].every(([row, [record]]) =>
      !column.cells.has(row) || isPart(record!) || sameMark(column.cells.get(row)![0]!, record!));
    let label = part.label;
    for (let n = 2; !fits(columns.get(label)); n++) label = `${part.label} (${n})`;
    const column = columns.get(label) ?? { ...part, label, cells: new Map<string, InteractionRecord[]>() };
    columns.set(label, column);
    for (const [row, [record]] of part.cells) {
      const held = column.cells.get(row) ?? [];
      if (!held.some(other => sameMark(other, record!))) column.cells.set(row, [...held, record!]);
    }
  }
  return [...columns.values()];
}

/** A column names a unit only when every cell under it reads in that unit: a "k" or "m²" of one row is not the column's. */
function columnUnit(column: Column): string | undefined {
  // A range cell ("110–160") reads in its unit too; a text cell without one names none.
  const units = new Set([...column.cells.values()].flat().filter(({ value }) => value.kind === 'number' || value.unit !== undefined).map(unitOf));
  return units.size === 1 ? [...units][0] : undefined;
}

function rowKey(record: InteractionRecord): string {
  const { panel, owner } = record.target;
  // A box and a link of one diagram can share an id, and each has a row.
  const link = owner.segmentId !== undefined && owner.categoryId === undefined && owner.pointId === undefined && owner.rowId === undefined;
  return JSON.stringify([panel, rowIdentity(record) ?? record.id, ...(link ? ['link'] : [])]);
}

/** Category rows in draw order, nested under a panel header when panels exist. */
function rowsOf(records: readonly InteractionRecord[], columns: readonly Column[], locale?: string,
  panelLocales?: ReadonlyMap<string, string>): A11yTableRow[] {
  const rows = new Map<string, A11yTableRow>();
  let lastPanel: string | undefined;
  for (const record of records) {
    const { panel } = record.target;
    const depth = panel === undefined ? 0 : panel.split('/').length;
    if (panel !== lastPanel && panel !== undefined) {
      rows.set(`panel:${panel}`, { id: `panel:${panel}`, level: depth - 1, header: record.names?.panel ?? panel, cells: columns.map(() => null) });
    }
    lastPanel = panel;
    const id = rowKey(record);
    if (rows.has(id)) continue;
    rows.set(id, {
      id,
      level: depth,
      header: record.names?.row ?? record.categoryLabel ?? record.label,
      cells: columns.map(column => cellFor(column.cells.get(id), panel === undefined ? locale : panelLocales?.get(panel) ?? locale)),
    });
  }
  return [...rows.values()];
}

/** The plotted records: an annotation (an event of the event lane, a value line) is no value and has no column or row of its own. */
function withoutEvents(records: readonly InteractionRecord[]): InteractionRecord[] {
  return records.filter(record => record.target.owner.annotationId === undefined);
}

function unitOf(record: InteractionRecord): string | undefined {
  // The cells read raw values, so a head's magnitude ("k") is not their unit.
  const unit = rawUnit(record.value);
  // A fraction reads as its percentage.
  return unit === 'fraction' ? '%' : unit || undefined;
}

function cellFor(records: readonly InteractionRecord[] | undefined, locale?: string): A11yTableCell | null {
  if (!records) return null;
  return { text: records.map(({ value }) => interactionValueText(value, locale)).join(', '), state: records[0]!.value.state };
}

/** Spec-derived accessible table over the displayed records; no invented values. */
export function accessibleDataTable(
  records: readonly InteractionRecord[],
  options: { title?: string; locale?: string; panelLocales?: ReadonlyMap<string, string> } = {},
): A11yDataTable {
  records = withoutEvents(records);
  const columns = columnsOf(records, options.locale);
  return {
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    caption: options.title === undefined ? chartString({ locale: { language: options.locale } }, 'chartData') : chartString({ locale: { language: options.locale } }, 'chartDataTitle', { v1: options.title }),
    columns: columns.map(column => {
      const unit = columnUnit(column);
      return { key: column.key, label: column.label, ...(unit === undefined ? {} : { unit }) };
    }),
    rows: rowsOf(records, columns, options.locale, options.panelLocales),
  };
}
