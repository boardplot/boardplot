import { chartSizing, TABLE_WIDTH_TEST, WIDTH_PROBE } from '../../sizing';
/** Zod-free table chart registration. */

import type { ChartCore } from '../../registry';
import type { Geometry } from '../../types/scene';
import type { TableData, TableDerived, TableOptions } from '../../types/table';
import { claimId, withUnprintedClaims } from '../../claims/ids';
import { printsInCell } from './cellKey';
import { layoutTableCard, prepareTableCardExecutor, type TableMarks } from './layout';
import { cellPrinted } from './view';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { tableRecipes } from '../../paints/table';

/** A computed cell's claim prints only where its number is the cell's figure and the layout prints that cell. */
function withUnprintedCells(geometry: Geometry<TableMarks, TableDerived>, options: TableOptions = {}): Geometry<TableMarks, TableDerived> {
  const { table, computedCells } = geometry.derived;
  if (!computedCells.length || (options as { [WIDTH_PROBE]?: string })[WIDTH_PROBE] === TABLE_WIDTH_TEST) return geometry;
  const printed = cellPrinted(table, geometry.marks, options);
  return withUnprintedClaims(geometry, computedCells
    .filter((c) => !printsInCell(c) || !printed(c.rowId, c.colId))
    .map((c) => (c.kind === 'calc' || c.kind === 'aggregate' ? claimId('table', c.rowId, c.colId) : claimId('table', c.rowId, c.colId, c.kind))));
}

export const tableCore: ChartCore<TableData, TableOptions, TableMarks, TableDerived> = {
  type: 'table',
  retired: retiredSettings,
  sizing: chartSizing('table'),
  title: 'Table',
  summary:
    'Consulting-grade table: hierarchy with honest totals (derive/validate/source), typed calc columns, status chips, composite cells — self-verifying via computed-cell records',
  aliases: ['tbl'],
  layout: withPaints(tableRecipes, (data, options) => withUnprintedCells(layoutTableCard(data, options), options)),
  prepareLayout(data) {
    const run = prepareTableCardExecutor(data);
    return (_data, options) => withUnprintedCells(run(options), options);
  },
  defaults: { variant: 'hierarchy', density: 'regular' },
  annotationKinds: []
};
