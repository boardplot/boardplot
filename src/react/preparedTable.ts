import { resolveTable } from '../core/charts/table/resolve';
import { sortReadsRaw } from '../core/charts/table/view';
import { ENGINE_REV } from '../core/engine';
import { preparedTableRecords } from '../core/a11y/structuralRecords';
import type { LintWarning } from '../core/types/scene';
import type { PresentationInfo } from '../core/types/sizing';
import { tablePresentation } from './tablePresentation';
import type { InteractionRecord } from '../core/a11y/types';
import type { ResolvedChartRequest } from '../core/request';
import type { Id } from '../core/types/cell';
import type { ResolvedCell, ResolvedRow, ResolvedTable, TableData, TableOptions, TableRow } from '../core/types/table';
import { requestRenderKey, type PreparedHeader } from './prepared';

export interface PreparedTable extends PreparedHeader {
  kind: 'table';
  warnings?: LintWarning[];
  presentation?: Pick<PresentationInfo, 'target' | 'minDisplayWidth'>;
  records?: InteractionRecord[];
  table: Omit<ResolvedTable, 'provenance'>;
}

/** The grid does not render these suppression cases safely, so preparation refuses them. */
function assertSafeSuppression(data: TableData): void {
  const kinds = new Map(data.columns.map(column => [column.id, column.kind]));
  const visit = (row: TableRow): void => {
    for (const [columnId, cell] of Object.entries(row.cells ?? {})) {
      if (!cell || typeof cell !== 'object' || cell.state !== 'suppressed') continue;
      const kind = kinds.get(columnId);
      if ((kind !== 'value' && kind !== 'computed') || cell.note !== undefined || cell.href !== undefined) {
        throw new Error(`Cannot prepare suppressed table cell ${row.id}/${columnId}: only numeric suppression without note or href is supported`);
      }
    }
    row.children?.forEach(visit);
  };
  data.rows.forEach(visit);
}

function preparedCell(cell: ResolvedCell, keepRaw: boolean): ResolvedCell {
  if (cell.state === 'suppressed' && (cell.note !== undefined || cell.href !== undefined)) {
    throw new Error(`Cannot prepare suppressed table cell ${cell.rowId}/${cell.colId}: note and href disclosure is unsupported`);
  }
  return { ...cell, raw: cell.state === 'value' && keepRaw ? cell.raw : null };
}

/** One row with every field the grid reads; only the raw values it does not draw stay on the server. */
function preparedRow(row: ResolvedRow, rawColumns: ReadonlySet<Id>): ResolvedRow {
  return {
    ...row,
    ...(row.inlineRows ? { inlineRows: row.inlineRows.map((line) => preparedRow(line, rawColumns)) } : {}),
    cells: Object.fromEntries(Object.entries(row.cells).map(([id, cell]) => [id, preparedCell(cell, rawColumns.has(id))])),
  };
}

/** Resolve on the server; serialize only the table's display model, never calculation receipts. */
export function prepareTableRender(request: ResolvedChartRequest<TableData, TableOptions>): PreparedTable {
  if (request.type !== 'table') throw new Error('prepareTableRender requires a table request');
  const requestKey = requestRenderKey(request);
  assertSafeSuppression(request.data);
  const { table, warnings } = resolveTable(request.data, request.options);
  // The whole table travels: a snapshot that listed its fields dropped a new one, and the prepared grid drew without it.
  const { provenance: _provenance, ...shown } = table;
  // A heat cell is painted from its raw value on both surfaces, so a heat
  // column keeps one: without it `heatRanges` saw an empty lane and every
  // tint went, and under `figures: false` the ground IS the reading, so the
  // cell arrived blank.
  // An arrow picks its glyph and its key entry from the raw change, and a
  // sparkline draws the raw values of its source columns.
  // A sort orders a number or a date column by its raw value. By the printed
  // text, 88k sorted after 7.8M and −10 after −2.
  const rawColumns = new Set(table.columns.filter(column => column.kind === 'status'
    || sortReadsRaw(column.kind)
    || column.cellEncoding?.type === 'inCellBar'
    || column.cellEncoding?.type === 'heat'
    || column.cellEncoding?.type === 'arrow').map(column => column.id));
  for (const column of table.columns) {
    if (column.encoding?.type === 'sparkline') column.encoding.sourceColumns.forEach(id => rawColumns.add(id));
  }
  return {
    kind: 'table', engineRev: ENGINE_REV, requestKey, warnings,
    presentation: tablePresentation(request, table),
    records: preparedTableRecords(table, request.data, request.scope, request.options),
    table: { ...shown, rows: table.rows.map((row) => preparedRow(row, rawColumns)) },
  };
}
