import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactElement, type RefObject } from 'react';
import { useIsomorphicLayoutEffect as useLayoutEffect } from './useIsomorphicLayoutEffect';
import { formatNumber } from '../core/format';
import { roundHalfUp } from '../core/formatPrecision';
import { formatWithSpec, parseFormatExample } from '../core/formatSpec';
import type { TableCellPrinter } from '../core/charts/table/resolve';
import { columnHeadText } from '../core/charts/table/widths';
import type { Id } from '../core/types/cell';
import type { ResolvedCell, ResolvedColumn, ResolvedRow } from '../core/types/table';
import { cellSelector, type TableGridFocus } from './tableGrid';

/**
 * Spreadsheet cell selection for the table grid (`cellSelection` on TableChart): a click selects a cell, a drag or
 * Shift selects a rectangle, the keys work as in a spreadsheet, and a status line under the table prints
 * Average, Count, Min, Max and Sum. A second total counts overlapping rows once. The numbers come from the
 * resolved cells (`raw`), never from the printed text.
 *
 * A section heading is one wide cell that sits in the label column: its row has no cell in any other column. A
 * range that crosses a heading in other columns passes it, and the arrow keys pass it there too.
 *
 * The column heads join a selection of all cells, a selection of whole columns, and a range that Shift with Up
 * extends past the first row. A head is never the active cell.
 */

/** One body cell, by its ids. */
export interface TableCellRef {
  rowId: Id;
  columnId: Id;
}

/** The numbers of a selection. `count` is every cell that holds a value, text included; the rest read the numeric cells. */
export interface TableCellSummary {
  count: number;
  numericCount: number;
  sum: number | null;
  /** Present when a selected total covers another selected value in the same column. */
  sumWithoutOverlap?: number;
  average: number | null;
  min: number | null;
  max: number | null;
}

/** What `onCellSelectionChange` hands a host. */
export interface TableCellSelection {
  /** The active cell: the one cell of the range that stays clear and holds the keyboard focus. */
  active: TableCellRef;
  /** Two opposite corners of the rectangle. A Shift key moves `focus`. */
  anchor: TableCellRef;
  focus: TableCellRef;
  /** The selected rows and columns, in the order on screen. */
  rowIds: Id[];
  columnIds: Id[];
  /** The heads of the selected columns are part of the selection: a copy starts with their text. */
  heads: boolean;
  summary: TableCellSummary;
}

/**
 * `whole` marks a selection of whole rows or whole columns: Shift then adds rows or columns, not cells. `all` marks a
 * selection of every cell.
 */
/** `heads` puts the heads of the selected columns into the selection. */
interface Range { active: TableCellRef; anchor: TableCellRef; focus: TableCellRef; whole?: 'row' | 'column'; all?: boolean; heads?: boolean }
interface Box { x: number; y: number; w: number; h: number }
/** `cut` is the width at the left of a range that lies under the pinned columns while the table is scrolled sideways. */
interface RangeBox extends Box { cut: number }
interface Boxes { range: RangeBox; active: Box; copied: RangeBox | undefined; width: number; height: number }
interface Span { top: number; bottom: number; left: number; right: number }

const HANDLE = 6;
// The pointer over a column head: the down arrow a spreadsheet shows there, black with a white edge as a system
// pointer is, since an image reads no theme token. A page whose policy blocks data: images keeps the arrow pointer.
const COLUMN_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'16\' height=\'16\'><path d=\'M6 1.5h4v6.5h3.2L8 14.5 2.8 8H6z\' fill=\'#111\' stroke=\'#fff\'/></svg>')}") 8 8,default`;

// The frame of the selection is the table's focus colour. A host sets `--bp-cell-select` on the table for another one.
const FRAME = 'var(--bp-cell-select,var(--bp-highlight))';
const HEADS = '.bp-table-grid[data-bp-cell-select] [data-bp-rowgroup="head"]';
const STYLE = [
  '.bp-table-grid[data-bp-cell-select]{position:relative}',
  '.bp-table-grid[data-bp-cell-select] [data-bp-rowgroup="body"] [role="row"],.bp-table-grid[data-bp-cell-select] [data-bp-rowgroup="body"] [role="row"]>*{cursor:cell;-webkit-user-select:none;user-select:none}',
  `${HEADS} .bp-columns>[data-bp-column],${HEADS} .bp-groups>[data-group-id]{cursor:${COLUMN_CURSOR};-webkit-user-select:none;user-select:none}`,
  // The heads of the selected columns, as a spreadsheet marks its column letters. The marks are paint on the head cells, so a pinned head keeps them.
  `${HEADS} .bp-columns>[data-bp-cell-head]{background-image:linear-gradient(color-mix(in srgb,var(--bp-ink) 9%,transparent),color-mix(in srgb,var(--bp-ink) 9%,transparent));box-shadow:inset 0 -2px 0 ${FRAME}}`,
  // Heads that are part of the selection take the wash of the range and its border on their three outer sides.
  `${HEADS} .bp-columns>[data-bp-cell-head~="in"]{background-image:linear-gradient(color-mix(in srgb,var(--bp-ink) 16%,transparent),color-mix(in srgb,var(--bp-ink) 16%,transparent));box-shadow:inset 0 2px 0 ${FRAME},inset var(--bp-cell-left,0) 0 0 ${FRAME},inset var(--bp-cell-right,0) 0 0 ${FRAME}}`,
  `${HEADS} .bp-columns>[data-bp-cell-head~="first"]{--bp-cell-left:2px}${HEADS} .bp-columns>[data-bp-cell-head~="last"]{--bp-cell-right:-2px}`,
  // The selection border is the focus mark of the active cell.
  '.bp-table-grid[data-bp-cell-select][data-bp-cell-selected] [role="gridcell"]:focus-visible,.bp-table-grid[data-bp-cell-select][data-bp-cell-selected] [role="rowheader"]:focus-visible{outline:none}',
  // Above the pinned columns and under a pinned head and a pinned section heading, which cover the rows that scroll under them.
  '.bp-cell-layer{position:absolute;inset:0;z-index:2;pointer-events:none;overflow:hidden}',
  '.bp-cell-layer div,.bp-cell-layer svg{position:absolute;box-sizing:border-box}',
  '.bp-cell-fill{inset:0;background:color-mix(in srgb,var(--bp-ink) 16%,transparent)}',
  `.bp-cell-border{inset:0;border:2px solid ${FRAME}}`,
  `.bp-cell-handle{width:${HANDLE + 2}px;height:${HANDLE + 2}px;background:${FRAME};border:1px solid var(--bp-background)}`,
  // The copied cells: a dashed border that runs around them until Escape.
  `.bp-cell-copied{inset:0;width:100%;height:100%;overflow:visible;fill:none;stroke:${FRAME};stroke-width:2;stroke-dasharray:5 4;animation:bp-cell-ants .5s linear infinite}`,
  '.bp-cell-copied rect:first-child{stroke:var(--bp-background);stroke-dasharray:none}',
  '@keyframes bp-cell-ants{to{stroke-dashoffset:-9}}',
  '@media (prefers-reduced-motion:reduce){.bp-cell-copied{animation:none}}',
  // On a table taller than its window the status line stays at the bottom edge of the page or of the host box that
  // scrolls, over the pinned columns.
  'figure.bp-table>.bp-cell-status{position:sticky;bottom:0;z-index:5;display:flex;flex-wrap:wrap;justify-content:flex-end;column-gap:1.6em;min-height:2.2em;box-sizing:border-box;margin:0;padding:.35em var(--bp-note-indent,0);background:var(--bp-emphasis);color:var(--bp-ink-muted);font-size:var(--bp-label-size);line-height:1.5;font-variant-numeric:tabular-nums}',
  // Without figures the line keeps its room, so the page does not jump, and paints nothing over the rows under it. It
  // is not hidden: a hidden line is no live region, and a screen reader could miss its first figures.
  'figure.bp-table>.bp-cell-status:empty{background:none}',
  'figure.bp-table>.bp-cell-status>span{white-space:nowrap}',
  'figure.bp-table>.bp-cell-status b{font-weight:inherit;color:var(--bp-ink)}',
  '@media print{.bp-cell-layer,figure.bp-table>.bp-cell-status{display:none}}',
].join('\n');

/** The value a numeric cell prints: a row with sign -1 prints the negative of its raw value. */
function cellNumber(cell: ResolvedCell | undefined): number | undefined {
  if (cell === undefined || cell.state !== 'value' || typeof cell.raw !== 'number' || !Number.isFinite(cell.raw)) return undefined;
  return cell.negated ? -cell.raw : cell.raw;
}

function holdsValue(cell: ResolvedCell | undefined): boolean {
  return cell !== undefined && cell.state === 'value' && cell.raw !== null && cell.raw !== '';
}

/** A format example as a printer, for a table whose resolver hands out none (a prepared snapshot). */
const examplePrinters = new Map<string, ((value: number) => string) | undefined>();
function examplePrinter(format: string): ((value: number) => string) | undefined {
  if (!examplePrinters.has(format)) {
    let print: ((value: number) => string) | undefined;
    try {
      const spec = { ...parseFormatExample(format), nonzero: true as const };
      print = (value) => formatWithSpec(value, spec);
    } catch { /* not an example the parser reads */ }
    examplePrinters.set(format, print);
  }
  return examplePrinters.get(format);
}

// A standalone total restates its additive siblings. A total with children covers its own branch.
// Use row ids so a total at the bottom works exactly like one at the top.
function tableParents(rows: readonly ResolvedRow[]): Map<Id, Id> {
  const totals = new Map<Id | undefined, Id>();
  for (const row of rows) {
    if (row.role === 'total' && !row.hasChildren && row.relation === 'additive') totals.set(row.parentId, row.id);
  }
  const parents = new Map<Id, Id>();
  for (const row of rows) {
    if (row.relation !== 'additive') continue;
    const parent = row.role === 'total' ? row.parentId : totals.get(row.parentId) ?? row.parentId;
    if (parent !== undefined) parents.set(row.id, parent);
  }
  return parents;
}

/**
 * The numbers of the cells in `rows` x `columns`, and how to print them. A statistic prints as its cells print a
 * number: `printer` is the table's own, so a row or a cell with its own format prints in its own unit. Cells of
 * several formats (money and percent) print each statistic alike only by chance: then `print` is undefined, since no
 * unit is true for all of them.
 */
function summarizeCells(rows: readonly ResolvedRow[], columns: readonly ResolvedColumn[], parents?: ReadonlyMap<Id, Id>, printer?: TableCellPrinter): { summary: TableCellSummary; print: ((value: number) => string) | undefined } {
  let count = 0, numericCount = 0, sum = 0, min = Infinity, max = -Infinity;
  let once = 0, overlap = false;
  const selected = parents?.size ? new Map(rows.map(row => [row.id, row])) : undefined;
  // A blank parent in this column covers nothing. A selected zero still covers its parts.
  const covered = (row: ResolvedRow, column: Id) => {
    if (!parents || !selected) return false;
    for (let id = parents.get(row.id); id !== undefined; id = parents.get(id)) {
      if (cellNumber(selected.get(id)?.cells[column]) !== undefined) return true;
    }
    return false;
  };
  // One printer for each format among the cells, by the format's identity.
  const prints = new Map<unknown, ((value: number) => string) | undefined>();
  for (const row of rows) for (const column of columns) {
    const cell = row.cells[column.id];
    if (holdsValue(cell)) count++;
    const value = cellNumber(cell);
    if (value === undefined) continue;
    const own = printer?.(row.id, column.id);
    if (own !== undefined) { if (!prints.has(own.spec)) prints.set(own.spec, own.print); }
    else {
      const example = cell!.format ?? column.format;
      if (!prints.has(example)) prints.set(example, example === undefined ? undefined : examplePrinter(example));
    }
    numericCount++;
    sum += value;
    if (selected) {
      if (covered(row, column.id)) overlap = true;
      else once += value;
    }
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const some = numericCount > 0;
  const summary: TableCellSummary = { count, numericCount, sum: some ? sum : null, average: some ? sum / numericCount : null, min: some ? min : null, max: some ? max : null };
  if (overlap) summary.sumWithoutOverlap = once;
  const [first, ...others] = [...prints.values()];
  const values = some ? [summary.average!, summary.min!, summary.max!, sum] : [];
  if (overlap) values.push(once);
  const alike = first !== undefined && others.every((other) => other !== undefined && values.every((value) => other(value) === first(value)));
  return { summary, print: alike ? first : undefined };
}

/**
 * A number with no format of its own. A value of size 1 or more prints at most 2 decimal places, rounded half up and
 * without padded zeros. A smaller value prints every digit, to the 15 digits a number holds exactly.
 */
function plainNumber(value: number, locale: string | undefined): string {
  const exact = Math.abs(value) >= 1 ? Math.sign(value) * Number(roundHalfUp(Math.abs(value), 2)) : Number(value.toPrecision(15));
  const fraction = /\.(\d+)$/.exec(String(exact))?.[1]?.length ?? 0;
  return formatNumber(exact, { decimals: fraction, magnitude: 'none', locale });
}

const sameRef = (a: TableCellRef, b: TableCellRef): boolean => a.rowId === b.rowId && a.columnId === b.columnId;
const single = (cell: TableCellRef): Range => ({ active: cell, anchor: cell, focus: cell });

/**
 * Where Ctrl or Cmd with an arrow lands on a line of cells, as in a spreadsheet: inside a run of filled cells, its
 * last cell; from its last cell or from an empty cell, the next filled cell; with none ahead, the edge of the table.
 */
function dataEdge(filled: (index: number) => boolean, from: number, direction: number, last: number): number {
  const inside = (index: number): boolean => index >= 0 && index <= last;
  let index = from;
  if (!inside(index + direction)) return index;
  if (filled(index) && filled(index + direction)) {
    while (inside(index + direction) && filled(index + direction)) index += direction;
    return index;
  }
  index += direction;
  while (inside(index) && !filled(index)) index += direction;
  return Math.max(0, Math.min(last, index));
}

export function useTableCellSelection({ enabled, gridRef, rows, columns, selectionParents, headed, locale, styleNonce, printer, focusCell, onChange }: {
  enabled: boolean;
  gridRef: RefObject<HTMLDivElement | null>;
  /** The rows and columns on screen, in their order on screen. */
  rows: readonly ResolvedRow[];
  columns: readonly ResolvedColumn[];
  /** DimSwitch groups the same measure across members, independently of display order. */
  selectionParents?: ReadonlyMap<Id, Id>;
  /** The table draws its column heads. */
  headed: boolean;
  locale: string | undefined;
  styleNonce: string | undefined;
  /** How the table prints a number in a cell; absent, a statistic prints through the format example of its column. */
  printer: TableCellPrinter | undefined;
  /** Moves the keyboard focus to a cell that is not built yet (a very wide table builds the columns near its scroll position). */
  focusCell: (cell: TableGridFocus) => void;
  onChange: ((selection: TableCellSelection | null) => void) | undefined;
}): {
  /** Drawn inside the grid element. */
  layer: ReactElement | null;
  /** Drawn under the table. */
  status: ReactElement | null;
  onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  /** For the capture phase: a key this takes does not reach a cell's own handler or the grid's navigation. */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onCopy: (event: ClipboardEvent<HTMLElement>) => void;
} {
  const [stored, setRange] = useState<Range | null>(null);
  // The cells of the last copy, as two corners.
  const [copied, setCopied] = useState<[TableCellRef, TableCellRef] | null>(null);
  const [boxes, setBoxes] = useState<Boxes | null>(null);
  const dragging = useRef(false);
  // Set while this code moves the focus itself: the focus handler then leaves the range as it is.
  const holding = useRef(false);

  const lastRow = rows.length - 1, lastColumn = columns.length - 1;
  const labelColumn = Math.max(0, columns.findIndex((column) => column.kind === 'rowLabel'));
  const indexOf = (ref: TableCellRef): { row: number; column: number } =>
    ({ row: rows.findIndex((row) => row.id === ref.rowId), column: columns.findIndex((column) => column.id === ref.columnId) });
  const at = (row: number, column: number): TableCellRef =>
    ({ rowId: rows[Math.max(0, Math.min(lastRow, row))]!.id, columnId: columns[Math.max(0, Math.min(lastColumn, column))]!.id });
  const heading = (row: number): boolean => rows[row]?.role === 'section';
  /** A section heading has its one cell in the label column. */
  const hasCell = (row: number, column: number): boolean => !heading(row) || column === labelColumn;
  /** The next row in `direction` that passes `reached`; the same row where none is left. */
  const stepRow = (row: number, direction: number, reached: (row: number) => boolean): number => {
    let next = row + direction;
    while (next >= 0 && next <= lastRow && !reached(next)) next += direction;
    return next < 0 || next > lastRow ? row : next;
  };
  /** The first and the last row that have a cell in `column`. */
  const ends = (column: number): [number, number] => {
    const inColumn = (row: number): boolean => hasCell(row, column);
    return [inColumn(0) ? 0 : stepRow(0, 1, inColumn), inColumn(lastRow) ? lastRow : stepRow(lastRow, -1, inColumn)];
  };

  // Whole columns, whole rows and all cells cover the rows and the columns on screen now: after a sort, a fold or a
  // change by the host their corners move to the new edges, and an active cell that left the screen to the first one.
  const range = useMemo((): Range | null => {
    if (stored === null || lastRow < 0 || lastColumn < 0 || (stored.whole === undefined && stored.all !== true)) return stored;
    const tall = stored.whole !== 'row', wide = stored.whole !== 'column';
    const [top, bottom] = stored.all === true ? [0, lastRow] : ends(columns.findIndex((column) => column.id === stored.anchor.columnId));
    const fit = (ref: TableCellRef, row: number, column: number, keep: boolean): TableCellRef => ({
      rowId: tall && !(keep && rows.some((item) => item.id === ref.rowId)) ? rows[row]!.id : ref.rowId,
      columnId: wide && !(keep && columns.some((item) => item.id === ref.columnId)) ? columns[column]!.id : ref.columnId,
    });
    const next = { ...stored, active: fit(stored.active, top, 0, true), anchor: fit(stored.anchor, top, 0, false), focus: fit(stored.focus, bottom, lastColumn, false) };
    return sameRef(next.active, stored.active) && sameRef(next.anchor, stored.anchor) && sameRef(next.focus, stored.focus) ? stored : next;
  }, [stored, rows, columns]);

  // The selection as indices on screen. A range whose cell left the screen (a fold, a hidden column) selects nothing.
  const span = useMemo((): (Span & { active: { row: number; column: number } }) | undefined => {
    if (!enabled || range === null) return undefined;
    const [a, b, active] = [range.anchor, range.focus, range.active].map((ref) =>
      ({ row: rows.findIndex((row) => row.id === ref.rowId), column: columns.findIndex((column) => column.id === ref.columnId) })) as [{ row: number; column: number }, { row: number; column: number }, { row: number; column: number }];
    if (Math.min(a.row, a.column, b.row, b.column, active.row, active.column) < 0) return undefined;
    return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row), left: Math.min(a.column, b.column), right: Math.max(a.column, b.column), active };
  }, [enabled, range, rows, columns]);

  const multipleRows = span !== undefined && span.bottom > span.top;
  const parents = useMemo(() => multipleRows ? selectionParents ?? tableParents(rows) : undefined, [multipleRows, selectionParents, rows]);
  const selection = useMemo((): (TableCellSelection & { print: ((value: number) => string) | undefined }) | null => {
    if (span === undefined || range === null) return null;
    const selectedRows = rows.slice(span.top, span.bottom + 1), selectedColumns = columns.slice(span.left, span.right + 1);
    const heads = headed && range.heads === true, { summary, print } = summarizeCells(selectedRows, selectedColumns, parents, printer);
    // A head is a text cell of the selection: it adds to Count, as a head row does in a spreadsheet.
    if (heads) summary.count += selectedColumns.filter((column) => columnHeadText(column, {}) !== '' || column.subLabel !== undefined).length;
    return { active: range.active, anchor: range.anchor, focus: range.focus, rowIds: selectedRows.map((row) => row.id), columnIds: selectedColumns.map((column) => column.id), heads, summary, print };
  }, [span, range, rows, columns, parents, printer, headed]);

  const changed = useRef(onChange);
  changed.current = onChange;
  const reported = useRef<TableCellSelection | null>(null);
  useEffect(() => {
    if (selection === reported.current) return;
    reported.current = selection;
    if (selection === null) changed.current?.(null);
    else {
      const { print: _print, ...detail } = selection;
      changed.current?.(detail);
    }
  }, [selection]);

  /** The drawn cell at two indices. In a very wide table a column away from the scroll position is a light cell that carries its index alone. */
  const cellNode = (grid: Element, row: number, column: number): HTMLElement | undefined => {
    const id = rows[row]?.id;
    if (id === undefined) return undefined;
    return grid.querySelector<HTMLElement>(`[data-bp-rowgroup="body"] [role="row"][data-row-id="${id.replace(/["\\]/g, '\\$&')}"] [aria-colindex="${column + 1}"]`) ?? undefined;
  };
  /** The full cell of a ref, which takes the focus; undefined for a light cell. */
  const nodeOf = (grid: Element, ref: TableCellRef): HTMLElement | undefined => {
    const node = grid.querySelector(cellSelector({ rowId: ref.rowId, colId: ref.columnId }));
    return node instanceof HTMLElement ? node : undefined;
  };
  /** The body cell an event or a point is on. */
  const refOf = (target: EventTarget | null, grid: Element): TableCellRef | undefined => {
    const cell = target instanceof Element ? target.closest('[role="gridcell"],[role="rowheader"]') : null;
    const rowId = cell?.closest('[role="row"]')?.getAttribute('data-row-id');
    if (cell == null || rowId == null || !grid.contains(cell) || cell.closest('[data-bp-rowgroup="body"]') === null) return undefined;
    const columnId = cell.getAttribute('data-bp-column') ?? columns[Number(cell.getAttribute('aria-colindex')) - 1]?.id;
    return columnId === undefined ? undefined : { rowId, columnId };
  };

  // The boxes of the range, the active cell and the copied cells, in the grid's own coordinates, read from the drawn cells.
  const measure = useCallback(() => {
    const grid = gridRef.current;
    if (grid === null || span === undefined) return setBoxes(null);
    const origin = grid.getBoundingClientRect();
    const local = (rect: DOMRect): Box => ({ x: rect.left - origin.left - grid.clientLeft, y: rect.top - origin.top - grid.clientTop, w: rect.width, h: rect.height });
    const boxOf = (row: number, column: number): Box | undefined => {
      const rect = cellNode(grid, row, column)?.getBoundingClientRect();
      return rect === undefined || (rect.width === 0 && rect.height === 0) ? undefined : local(rect);
    };
    // Where the pinned columns end: a cell that is not pinned scrolls under them.
    const pinEnd = (row: number): number => {
      const pin = cellNode(grid, row, 0)?.parentElement?.querySelector('[data-bp-pin-last]');
      return pin == null ? -Infinity : local(pin.getBoundingClientRect()).x + pin.getBoundingClientRect().width;
    };
    const pinned = (row: number, column: number): boolean => cellNode(grid, row, column)?.hasAttribute('data-bp-pin') === true;
    // A rectangle of cells. Its width comes from a row of cells, its height from the first and the last row that have a cell in it.
    const around = ({ top, bottom, left, right }: Span): RangeBox | undefined => {
      const labelled = labelColumn >= left && labelColumn <= right;
      const inside = (row: number): boolean => !heading(row) || labelled;
      let first = top, last = bottom, model = top;
      while (first <= bottom && !inside(first)) first++;
      while (last >= first && !inside(last)) last--;
      while (model <= bottom && heading(model)) model++;
      if (first > last) return undefined;
      const wide = model > bottom;
      const a = wide ? boxOf(first, labelColumn) : boxOf(model, left), b = wide ? a : boxOf(model, right);
      const start = boxOf(first, heading(first) ? labelColumn : left), end = boxOf(last, heading(last) ? labelColumn : left);
      if (a === undefined || b === undefined || start === undefined || end === undefined) return undefined;
      const x = Math.min(a.x, b.x);
      const cut = wide || pinned(model, left) ? 0 : Math.max(0, pinEnd(model) - x);
      return { x, y: start.y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: end.y + end.h - start.y, cut };
    };
    const box = around(span);
    let active = boxOf(span.active.row, span.active.column);
    if (active === undefined || box === undefined) return setBoxes(null);
    if (!heading(span.active.row) && !pinned(span.active.row, span.active.column)) {
      const from = Math.max(active.x, pinEnd(span.active.row));
      active = { ...active, x: from, w: Math.max(0, active.x + active.w - from) };
    }
    const ants = copied === null ? undefined : [indexOf(copied[0]), indexOf(copied[1])] as const;
    const next: Boxes = {
      range: box, active,
      copied: ants === undefined || Math.min(ants[0].row, ants[0].column, ants[1].row, ants[1].column) < 0 ? undefined
        : around({ top: ants[0].row, left: ants[0].column, bottom: ants[1].row, right: ants[1].column }),
      width: grid.clientWidth, height: grid.clientHeight,
    };
    setBoxes((prev) => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers above read `rows` and `columns`, which `span` follows
  }, [gridRef, span, copied, rows, columns]);
  // After every drawing: a sort, a fold or a new width moves the cells without changing the selection.
  useLayoutEffect(() => { if (enabled) measure(); });
  const selected = span !== undefined;
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null || !selected) return;
    grid.setAttribute('data-bp-cell-selected', '');
    // A pinned cell moves in the grid while the table scrolls sideways.
    const scroller = grid.closest('.bp-scroll') ?? grid.querySelector('.bp-scroll');
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(grid);
    scroller?.addEventListener('scroll', measure, { passive: true });
    return () => {
      grid.removeAttribute('data-bp-cell-selected');
      observer?.disconnect();
      scroller?.removeEventListener('scroll', measure);
    };
  }, [gridRef, selected, measure]);
  // A screen reader hears which cells are selected, and the heads of the selected columns take their mark. After every
  // drawing, since a scroll builds new cells; only the cells that change are touched.
  const marked = useRef(new Map<Element, string>());
  useEffect(() => {
    const grid = gridRef.current;
    const next = new Map<Element, string>();
    if (grid !== null && selection !== null) {
      const inRows = new Set(selection.rowIds), inColumns = new Set(selection.columnIds);
      for (const cell of grid.querySelectorAll('[data-bp-rowgroup="body"] [data-bp-row][data-bp-column]')) {
        if (inRows.has(cell.getAttribute('data-bp-row')!) && inColumns.has(cell.getAttribute('data-bp-column')!)) next.set(cell, 'true');
      }
      for (const head of grid.querySelectorAll('[data-bp-rowgroup="head"] .bp-columns>[data-bp-column]')) {
        const id = head.getAttribute('data-bp-column')!;
        // A head inside the selection, and the two heads at its sides.
        if (inColumns.has(id)) next.set(head, !selection.heads ? '' : `in${id === selection.columnIds[0] ? ' first' : ''}${id === selection.columnIds[selection.columnIds.length - 1] ? ' last' : ''}`);
      }
    }
    const attribute = (node: Element): string => node.getAttribute('role') === 'columnheader' ? 'data-bp-cell-head' : 'aria-selected';
    for (const node of marked.current.keys()) if (!next.has(node)) node.removeAttribute(attribute(node));
    for (const [node, value] of next) if (marked.current.get(node) !== value) node.setAttribute(attribute(node), value);
    marked.current = next;
  });

  const reveal = (grid: Element, node: Element | undefined): void => {
    if (node === undefined || typeof node.scrollIntoView !== 'function') return;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // A pinned head, a pinned section heading and the pinned columns cover the top and the left of the scroll box: the cell moves clear of them.
    const cell = node.getBoundingClientRect(), row = node.closest('[role="row"]');
    const scroller = grid.closest('.bp-scroll') ?? grid.querySelector('.bp-scroll');
    // A table that scrolls with the page has its head pinned to the window.
    const port = scroller !== null && scroller.scrollHeight > scroller.clientHeight ? scroller : null;
    let cover = Math.max(grid.querySelector('[data-bp-rowgroup="head"]')?.getBoundingClientRect().bottom ?? 0, port?.getBoundingClientRect().top ?? 0);
    // The heading of the cell's own section is the one that stays pinned over it, in view or not at this scroll position.
    if (grid.hasAttribute('data-bp-sticky-sections')) {
      const index = rows.findIndex((item) => item.id === row?.getAttribute('data-row-id'));
      const above = heading(index) ? index : stepRow(index, -1, heading);
      if (above !== index) cover += cellNode(grid, above, labelColumn)?.closest('[role="row"]')?.getBoundingClientRect().height ?? 0;
    }
    const pin = node.hasAttribute('data-bp-pin') ? undefined : row?.querySelector('[data-bp-pin-last]')?.getBoundingClientRect();
    const x = pin !== undefined && cell.left < pin.right ? cell.left - pin.right : 0, y = Math.min(0, cell.top - cover);
    if (x !== 0) scroller?.scrollBy(x, 0);
    if (y !== 0) (port ?? grid.ownerDocument.defaultView)?.scrollBy(0, y);
    // The status line covers the bottom edge of the page or of a host box while the table runs on below it: the cell
    // moves clear of the line, in the nearest box around it that scrolls on. The root element scrolls the page.
    const under = y !== 0 ? 0 : cell.bottom - (grid.closest('figure')?.querySelector(':scope>.bp-cell-status')?.getBoundingClientRect().top ?? Infinity);
    for (let box = under > 0 ? node.parentElement : null; box !== null; box = box.parentElement) {
      const top = box.scrollTop;
      box.scrollTop += under;
      if (box.scrollTop !== top) break;
    }
  };
  /** Sets the selection, keeps the keyboard focus on its active cell, and scrolls `show` into view. */
  const select = (grid: Element, next: Range, show: TableCellRef = next.focus): void => {
    setRange(next);
    const node = nodeOf(grid, next.active);
    // A cell that is not built yet takes the focus after the next drawing.
    if (node === undefined) focusCell({ rowId: next.active.rowId, colId: next.active.columnId });
    else if (node !== node.ownerDocument.activeElement) {
      holding.current = true;
      node.focus({ preventScroll: true });
      holding.current = false;
    }
    const shown = indexOf(show);
    reveal(grid, cellNode(grid, shown.row, shown.column));
  };
  /** Shift with a click, a drag or a key: the range runs from the active cell to `to`; whole rows or columns add whole rows or columns. */
  const extend = (prev: Range, to: TableCellRef): Range => {
    if (prev.whole === 'column') return { ...prev, focus: { rowId: prev.focus.rowId, columnId: to.columnId } };
    if (prev.whole === 'row') return { ...prev, focus: { rowId: to.rowId, columnId: prev.focus.columnId } };
    return { active: prev.active, anchor: prev.active, focus: to };
  };
  /** A range that runs on to a section heading keeps its column: the heading lies across every column. */
  const across = (prev: Range, to: TableCellRef): TableCellRef =>
    heading(rows.findIndex((row) => row.id === to.rowId)) && !sameRef(prev.active, to) ? { rowId: to.rowId, columnId: prev.focus.columnId } : to;
  /** Whole columns, with their heads: from the first to the last row that has a cell in them. */
  const columnRange = (first: number, last: number, active?: TableCellRef): Range | undefined => {
    const [top, bottom] = ends(first);
    if (!hasCell(top, first)) return undefined;
    return { active: active ?? at(top, first), anchor: at(top, first), focus: at(bottom, last), whole: 'column', heads: true };
  };

  const onMouseDown = (event: MouseEvent<HTMLElement>): void => {
    const grid = event.currentTarget, target = event.target;
    if (event.button !== 0 || rows.length === 0 || columns.length === 0 || !(target instanceof Element) || target.closest('a,button') !== null) return;
    const cell = refOf(target, grid);
    // A click on a column head selects the column, a click on a group heading the columns of the group.
    const head = cell === undefined ? target.closest('[data-bp-rowgroup="head"] [data-bp-column],[data-bp-rowgroup="head"] [data-group-id]') : null;
    const groupId = head?.getAttribute('data-group-id'), headId = head?.getAttribute('data-bp-column');
    const picked = columns.flatMap((column, index) => (groupId != null ? column.groupId === groupId : column.id === headId) ? [index] : []);
    let next: Range | undefined;
    if (head != null) {
      if (picked.length === 0) return;
      const from = range === null ? undefined : indexOf((range.whole === 'column' ? range.anchor : range.active)).column;
      next = event.shiftKey && range !== null && from !== undefined && from >= 0
        ? columnRange(from, picked[0]! < from ? picked[0]! : picked[picked.length - 1]!, range.active)
        : columnRange(picked[0]!, picked[picked.length - 1]!);
    } else if (cell !== undefined) next = event.shiftKey && range !== null ? extend(range, across(range, cell)) : single(cell);
    if (next === undefined) return;
    // A head takes no focus, and Shift keeps the focus on the active cell, as in a spreadsheet.
    if (head != null || event.shiftKey) event.preventDefault();
    select(grid, next, next.active);
    dragging.current = true;
    const view = grid.ownerDocument;
    const move = (moved: globalThis.MouseEvent): void => {
      // Past an edge of the body, the range runs to that edge.
      const body = grid.querySelector('[data-bp-rowgroup="body"]')?.getBoundingClientRect();
      if (body === undefined) return;
      const x = Math.max(body.left + 1, Math.min(body.right - 1, moved.clientX)), y = Math.max(body.top + 1, Math.min(body.bottom - 1, moved.clientY));
      const over = refOf(view.elementFromPoint(x, y), grid);
      if (over === undefined) return;
      let shown: TableCellRef | undefined;
      setRange((prev) => {
        const to = prev === null ? undefined : extend(prev, across(prev, over));
        shown = to?.focus;
        return to === undefined || sameRef(to.focus, prev!.focus) ? prev : to;
      });
      // A cell cut off by the window or the scroll box scrolls into view, so a drag can run past what is on screen.
      const index = indexOf(shown ?? over);
      reveal(grid, cellNode(grid, index.row, hasCell(index.row, index.column) ? index.column : labelColumn));
    };
    const end = (): void => {
      dragging.current = false;
      view.removeEventListener('mousemove', move);
      view.removeEventListener('mouseup', end);
    };
    view.addEventListener('mousemove', move);
    view.addEventListener('mouseup', end);
  };

  // A plain arrow, Home, End or Page key moves the focus through the grid's own navigation: the selection follows the focused cell.
  const onFocus = (event: FocusEvent<HTMLElement>): void => {
    if (holding.current || dragging.current) return;
    // Focus that comes from outside the table (the Tab key, the window back in front) keeps the selection as it is.
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) return;
    // A fold mark or a link inside a cell is no cell: a click on it keeps the selection, as the outline buttons of a spreadsheet do.
    const cell = event.target instanceof Element && event.target.closest('a,button') !== null ? undefined : refOf(event.target, event.currentTarget);
    // The active cell of a range takes the focus after it is built: the range stays.
    if (cell === undefined) return;
    setRange((prev) => prev !== null && sameRef(prev.active, cell) ? prev : single(cell));
    if (event.target instanceof Element) reveal(event.currentTarget, event.target.closest('[role="gridcell"],[role="rowheader"]') ?? undefined);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.altKey || rows.length === 0 || columns.length === 0) return;
    const grid = event.currentTarget, { key } = event;
    const control = event.ctrlKey || event.metaKey, shift = event.shiftKey;
    if (key === 'Escape') {
      // First the mark of the copied cells, then the selection.
      if (copied !== null) setCopied(null);
      else setRange(null);
      return;
    }
    const here = refOf(event.target, grid);
    if (here === undefined) return;
    if (control && !shift && key.toLowerCase() === 'c') {
      // A browser that sends no copy event while no text is marked still copies. The copy event above writes the same text.
      const text = copyText();
      if (text !== undefined) void grid.ownerDocument.defaultView?.navigator.clipboard?.writeText(text).catch(() => undefined);
      return;
    }
    // Without a selection (after Escape, or when the Tab key brought the focus in), a shortcut starts from the focused cell.
    const from = span === undefined || range === null ? single(here) : range;
    const active = indexOf(from.active), anchor = indexOf(from.anchor), focus = indexOf(from.focus);
    if (Math.min(active.row, active.column, anchor.row, anchor.column, focus.row, focus.column) < 0) return;
    const filled = (row: number, column: number): boolean => holdsValue(rows[row]?.cells[columns[column]!.id]);
    // The key is this code's: no cell handler and no grid navigation acts on it too.
    const take = (): void => { event.preventDefault(); event.stopPropagation(); };
    const inColumn = (column: number) => (row: number): boolean => hasCell(row, column);

    if (control && ((key.toLowerCase() === 'a' && !shift) || (key === ' ' && shift))) {
      take();
      return select(grid, { active: from.active, anchor: at(0, 0), focus: at(lastRow, lastColumn), all: true, heads: true }, from.active);
    }
    if (key === ' ' || key === 'Enter') {
      const target = event.target instanceof Element ? event.target : null;
      // The key belongs to a link or a button inside the cell, or picks the row for the host (`onRowSelect`).
      if (target?.closest('a,button') != null || (!shift && !control && target?.closest('[role="row"][data-bp-selectable]') != null)) return;
    }
    if (key === ' ') {
      if (shift === control) {
        // Space alone folds or unfolds a parent row from its label cell: the arrow keys only move here.
        const toggle = shift ? null : event.target instanceof Element ? event.target.closest('[role="rowheader"]')?.querySelector<HTMLElement>('[data-bp-toggle-row]') : null;
        if (toggle != null) { take(); toggle.click(); }
        return;
      }
      take();
      // Shift with Space: the rows of the selection. Ctrl with Space: its columns.
      const next = shift
        ? { active: from.active, anchor: at(anchor.row, 0), focus: at(focus.row, lastColumn), whole: 'row' as const }
        : columnRange(Math.min(anchor.column, focus.column), Math.max(anchor.column, focus.column), from.active);
      return next === undefined ? undefined : select(grid, next, from.active);
    }
    if (key === 'Enter' || key === 'Tab') {
      // Without a selection the Tab key leaves the table, as on a table without cell selection.
      if (control || (key === 'Tab' && range === null)) return;
      const top = Math.min(anchor.row, focus.row), left = Math.min(anchor.column, focus.column);
      const height = Math.abs(anchor.row - focus.row) + 1, width = Math.abs(anchor.column - focus.column) + 1;
      const step = shift ? -1 : 1, cells = height * width;
      if (cells > 1) {
        // Inside a range the active cell goes round: Enter down the columns, Tab along the rows. The range stays.
        const place = (index: number): [number, number] => key === 'Enter' ? [top + index % height, left + Math.floor(index / height)] : [top + Math.floor(index / width), left + index % width];
        let index = key === 'Enter' ? (active.column - left) * height + active.row - top : (active.row - top) * width + active.column - left;
        for (let tries = 0; tries < cells; tries++) {
          index = (index + step + cells) % cells;
          if (hasCell(...place(index))) break;
        }
        const next = at(...place(index));
        take();
        return select(grid, { ...from, active: next }, next);
      }
      // One cell: Enter moves down, Tab moves right and on to the next row. Past the last cell, Tab leaves the table.
      let next: TableCellRef | undefined;
      if (key === 'Enter') next = at(stepRow(active.row, step, inColumn(active.column)), active.column);
      else {
        let index = active.row * columns.length + active.column + step;
        const cell = (): [number, number] => [Math.floor(index / columns.length), index % columns.length];
        while (index >= 0 && index < rows.length * columns.length && !hasCell(...cell())) index += step;
        next = index < 0 || index >= rows.length * columns.length ? undefined : at(...cell());
      }
      if (next === undefined) return;
      take();
      return select(grid, single(next));
    }

    const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number] | undefined>)[key];
    // Ctrl or Cmd with an arrow: to the edge of the data, as in a spreadsheet. A section heading has no cell to its side.
    const jump = (row: number, column: number, [down, right]: [number, number]): TableCellRef => {
      if (down === 0) return heading(row) ? at(row, column) : at(row, dataEdge((index) => filled(row, index), column, right, lastColumn));
      let to = dataEdge((index) => filled(index, column), row, down, lastRow);
      while (to !== row && !hasCell(to, column)) to -= down;
      return at(to, column);
    };
    if (!shift) {
      if (arrow === undefined) return;
      if (control) {
        take();
        return select(grid, single(jump(active.row, active.column, arrow)));
      }
      // Left and right move by one cell. The grid's own navigation walks the row tree from a label cell (to a child,
      // to the parent) and folds with these keys, which a spreadsheet does not.
      if (arrow[0] === 0) {
        take();
        if (!heading(active.row)) select(grid, single(at(active.row, active.column + arrow[1])));
        return;
      }
      // Up and down belong to the grid's own navigation. It stops on every section heading; away from the label
      // column, where a heading has no cell, the arrow passes the heading and keeps its column.
      if (active.column !== labelColumn && heading(active.row + arrow[0])) {
        take();
        const next = stepRow(active.row, arrow[0], inColumn(active.column));
        if (next !== active.row) select(grid, single(at(next, active.column)));
      }
      return;
    }
    if (arrow === undefined && key !== 'Home' && key !== 'End') return;
    // Shift moves the far corner of the range: by one cell, with Ctrl or Cmd to the edge of the data, with Home or End to the end of the row or of the table.
    take();
    const base = from.whole !== undefined || sameRef(from.anchor, from.active) ? from : single(from.active);
    const corner = base === from ? focus : active, start = base === from ? anchor : active;
    // Shift with Down takes the column heads out of a range before a corner moves.
    if (base.heads === true && base.whole === undefined && key === 'ArrowDown' && !control) return select(grid, { ...base, heads: false });
    let to: TableCellRef;
    if (arrow === undefined) to = key === 'Home' ? at(control ? 0 : corner.row, 0) : at(control ? lastRow : corner.row, lastColumn);
    else if ((base.whole === 'row' && arrow[1] !== 0) || (base.whole === 'column' && arrow[0] !== 0)) return;
    else if (control) to = jump(corner.row, corner.column, arrow);
    else if (arrow[0] === 0) to = at(corner.row, corner.column + arrow[1]);
    else {
      // Up or down, the range grows to the next row that has a cell in its columns.
      const labelled = labelColumn >= Math.min(start.column, corner.column) && labelColumn <= Math.max(start.column, corner.column);
      to = at(stepRow(corner.row, arrow[0], (row) => !heading(row) || labelled), corner.column);
    }
    const next = extend(base, to);
    // Shift with Up from the first row, and Ctrl or Cmd with Shift and Home, run on to the column heads.
    const up = base.whole === undefined && (key === 'ArrowUp' ? to.rowId === rows[corner.row]!.id : key === 'Home' && control);
    select(grid, up ? { ...next, heads: true } : next);
  };

  // Copy hands the clipboard the cells, tab-separated, one line per row, and marks the copied cells. A cell that holds
  // a number copies the number the status line counts, written as a spreadsheet reads it in every format: no unit, no
  // separator, no scale. Every other cell copies the text it shows. Selected heads are the first line: each holds the
  // label the table received and the line under it, without the unit, the scenario and the case the table prints,
  // since a unit in the head can name a scale ("$k") that the copied numbers do not have.
  const copyText = (): string | undefined => {
    if (span === undefined) return undefined;
    setCopied([at(span.top, span.left), at(span.bottom, span.right)]);
    const copiedColumns = columns.slice(span.left, span.right + 1);
    const lines = rows.slice(span.top, span.bottom + 1).map((row) => copiedColumns.map((column) => {
      const cell = row.cells[column.id];
      return String(cellNumber(cell) ?? cell?.displayed ?? '');
    }));
    if (selection?.heads === true) lines.unshift(copiedColumns.map((column) => [column.label, column.subLabel].filter(Boolean).join(' ')));
    return lines.map((line) => line.join('\t')).join('\n');
  };
  const onCopy = (event: ClipboardEvent<HTMLElement>): void => {
    const text = copyText();
    if (text === undefined) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  };

  if (!enabled) return { layer: null, status: null, onMouseDown, onKeyDown, onFocus, onCopy };

  const several = span !== undefined && (span.bottom > span.top || span.right > span.left);
  let layer: ReactElement | null = null;
  if (boxes !== null && span !== undefined) {
    const { range: box, active, copied: ants } = boxes;
    // A range that scrolled under the pinned columns is cut where they end; the handle may reach over the other edges.
    const place = (b: RangeBox): CSSProperties => ({ left: b.x, top: b.y, width: b.w, height: b.h, ...(b.cut > 0 ? { clipPath: `inset(-${HANDLE}px -${HANDLE}px -${HANDLE}px ${b.cut}px)` } : {}) });
    // The active cell stays clear: the wash covers the range around it.
    const ax = active.x - box.x, ay = active.y - box.y;
    const hole = `polygon(evenodd,0 0,${box.w}px 0,${box.w}px ${box.h}px,0 ${box.h}px,0 0,${ax}px ${ay}px,${ax + active.w}px ${ay}px,${ax + active.w}px ${ay + active.h}px,${ax}px ${ay + active.h}px,${ax}px ${ay}px)`;
    // The handle sits on the corner of the range and stays inside the grid at the last row and the last column.
    const size = HANDLE + 2;
    const handle = { left: Math.min(box.w - size / 2 - 1, boxes.width - size - box.x), top: Math.min(box.h - size / 2 - 1, boxes.height - size - box.y) };
    layer = (
      <div className="bp-cell-layer" aria-hidden="true">
        <div style={place(box)}>
          {several ? <div className="bp-cell-fill" style={{ clipPath: hole }} /> : null}
          <div className="bp-cell-border" style={selection?.heads === true ? { borderTopWidth: 0 } : undefined} />
          <div className="bp-cell-handle" style={handle} />
        </div>
        {ants === undefined ? null : (
          <div style={place(ants)}>
            <svg className="bp-cell-copied">
              <rect x={1} y={1} width={Math.max(0, ants.w - 2)} height={Math.max(0, ants.h - 2)} />
              <rect x={1} y={1} width={Math.max(0, ants.w - 2)} height={Math.max(0, ants.h - 2)} />
            </svg>
          </div>
        )}
      </div>
    );
  }

  // The range keeps its spreadsheet statistics. Add the second total only for overlapping rows.
  const items: [string, string][] = [];
  if (selection !== null && several && selection.summary.count > 0) {
    const { summary } = selection;
    const print = selection.print ?? ((value: number) => plainNumber(value, locale));
    const whole = (value: number) => formatNumber(value, { decimals: 0, magnitude: 'none', locale });
    if (summary.numericCount > 0) items.push(['Average', print(summary.average!)]);
    items.push(['Count', whole(summary.count)]);
    if (summary.numericCount > 0) items.push(['Min', print(summary.min!)], ['Max', print(summary.max!)], ['Sum', print(summary.sum!)]);
    if (summary.sumWithoutOverlap !== undefined) items.push(['Total without overlap', print(summary.sumWithoutOverlap)]);
  }
  const status = (
    <>
      <style nonce={styleNonce} dangerouslySetInnerHTML={{ __html: STYLE }} />
      <p className="bp-cell-status" role="status" aria-live="polite" data-bp-cell-status="">
        {items.map(([label, value]) => <span key={label}>{label}: <b>{value}</b>{' '}</span>)}
      </p>
    </>
  );
  return { layer, status, onMouseDown, onKeyDown, onFocus, onCopy };
}
