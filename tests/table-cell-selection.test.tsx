// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import '../src/core/charts';
import type { TableData } from '../src/core/types/table';
import { DimSwitchChart, TableChart, type TableCellSummary } from '../src/react';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// Both figures print "0" in the format '1': a sum of the printed text would be 0.
const data: TableData = {
  columns: [{ id: 'day', kind: 'rowLabel', label: 'Day' }, { id: 'rate', kind: 'value', label: 'Rate', format: '1' }, { id: 'note', kind: 'text', label: 'Note' }],
  rows: [
    { id: 'a', label: 'Mon', cells: { rate: 0.4, note: 'open' } },
    { id: 'b', label: 'Tue', cells: { rate: 0.4, note: null } },
    { id: 'c', label: 'Wed', cells: { rate: null, note: null } },
  ],
};
const cell = (row: string, column: string): HTMLElement => container.querySelector<HTMLElement>(`[data-bp-row="${row}"][data-bp-column="${column}"]`)!;
const press = (element: Element, init: MouseEventInit = {}): void => act(() => {
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
});
const key = (name: string, init: KeyboardEventInit = {}): void => act(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
});
const status = (): string => container.querySelector('[data-bp-cell-status]')!.textContent!.trim();

// The status line must add up the values the table received, count only the cells that hold a value, and say nothing for one cell.
it('sums a selected range from the received values', () => {
  act(() => root.render(<TableChart data={data} cellSelection />));
  // An empty status line with a ground covers the last visible row of a table taller than the window, and a hidden one is no live region for a screen reader.
  expect(getComputedStyle(container.querySelector('[data-bp-cell-status]')!)).toMatchObject({ backgroundColor: 'rgba(0, 0, 0, 0)', visibility: 'visible' });
  press(cell('a', 'rate'));
  expect(status()).toBe('');
  press(cell('c', 'rate'), { shiftKey: true });
  expect(status()).toBe('Average: 0 Count: 2 Min: 0 Max: 0 Sum: 1');
  press(cell('c', 'note'), { shiftKey: true });
  expect(status()).toBe('Average: 0 Count: 3 Min: 0 Max: 0 Sum: 1');
});

// Ctrl with an arrow must stop on the last filled cell before an empty one, and Shift with Space must take the whole row.
it('moves and selects with the spreadsheet keys', () => {
  act(() => root.render(<TableChart data={data} cellSelection />));
  press(cell('a', 'rate'));
  key('ArrowDown', { ctrlKey: true });
  expect(document.activeElement).toBe(cell('b', 'rate'));
  key(' ', { shiftKey: true });
  expect(status()).toBe('Average: 0 Count: 2 Min: 0 Max: 0 Sum: 0');
  expect(container.querySelectorAll('[aria-selected="true"]')).toHaveLength(3);
});

// A table that does not turn the feature on must keep the markup it has without it.
it('adds nothing to a table without cellSelection', () => {
  act(() => root.render(<TableChart data={data} />));
  press(cell('a', 'rate'));
  expect(container.querySelector('[data-bp-cell-select],[data-bp-cell-status],.bp-cell-layer')).toBeNull();
});

const tree: TableData = {
  columns: [{ id: 'line', kind: 'rowLabel', label: 'Line' }, { id: 'amount', kind: 'value', label: 'Amount', format: '1,234' }],
  rows: [
    { id: 'north', label: 'North', cells: { amount: 30 } },
    { id: 'east', parentId: 'north', label: 'East', cells: { amount: 10 } },
    { id: 'west', parentId: 'north', label: 'West', cells: { amount: 20 } },
    { id: 'more', role: 'section', label: 'More' },
    { id: 'south', label: 'South', cells: { amount: 5 } },
  ],
};

// A click on a parent row must select its cell and leave the row open, and a total must count beside its members.
it('selects a parent row without folding it and counts it beside its members', () => {
  let summary: TableCellSummary | undefined;
  act(() => root.render(<TableChart data={tree} cellSelection onCellSelectionChange={range => { summary = range?.summary; }} />));
  press(cell('north', 'amount'));
  act(() => cell('north', 'amount').click());
  expect(container.querySelector('[data-row-id="north"]')!.getAttribute('aria-expanded')).toBe('true');
  press(cell('west', 'amount'), { shiftKey: true });
  expect(status()).toBe('Average: 20 Count: 3 Min: 10 Max: 30 Sum: 60 Total without overlap: 30');
  expect(summary).toMatchObject({ sum: 60, sumWithoutOverlap: 30 });
  expect(copy()).toBe('30\n10\n20');
  press(cell('east', 'amount'));
  press(cell('west', 'amount'), { shiftKey: true });
  expect(summary).not.toHaveProperty('sumWithoutOverlap');
  expect(status()).toBe('Average: 15 Count: 2 Min: 10 Max: 20 Sum: 30');
});

// A missing subtotal in one period must leave that period's detail intact, even under a zero subtotal in another.
it('counts each selected branch once per column and preserves unrelated equal amounts', () => {
  const values: TableData = {
    columns: [tree.columns[0]!, ...['a', 'b'].map(id => ({ id, kind: 'value' as const, label: id, aggregate: 'source' as const }))],
    rows: [
      { id: 'group', cells: { a: 0, b: null } },
      { id: 'branch', parentId: 'group', cells: { a: 10, b: 40 } },
      { id: 'detail', parentId: 'branch', cells: { a: 10, b: 20 } },
      { id: 'other', cells: { a: 10, b: 40 } },
    ],
  };
  act(() => root.render(<TableChart data={values} cellSelection />));
  press(cell('group', 'a'));
  press(cell('other', 'b'), { shiftKey: true });
  expect(status()).toContain('Sum: 130 Total without overlap: 90');
});

// DimSwitch repeats the headline measure on a member row. A different measure in that block still counts.
it('uses the measure and member hierarchy in each DimSwitch view', () => {
  const cube = {
    dimension: { label: 'Channel', total: { id: 'all', label: 'Total' }, members: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], headline: ['sales'] },
    measures: [{ id: 'sales', label: 'Sales', value: { field: 'sales' } }, { id: 'cost', label: 'Cost', value: { field: 'cost' } }],
    periods: [{ id: 'range', label: 'Range', kind: 'range' as const }, { id: 'prior', label: 'Prior', kind: 'prior' as const }],
    facts: ['all', 'a', 'b'].flatMap((memberId, i) => ['range', 'prior'].map(periodId => ({
      memberId, periodId, sums: { sales: [100, 70, 30][i]!, cost: [40, 25, 15][i]! },
    }))),
  };
  for (const variant of ['by-measure', 'by-member'] as const) {
    act(() => root.render(<DimSwitchChart key={variant} data={cube} variant={variant} depth={2} cellSelection />));
    const cells = container.querySelectorAll<HTMLElement>('[data-bp-row][data-bp-column="range"]');
    press(cells[0]!);
    press(cells[cells.length - 1]!, { shiftKey: true });
    expect(status()).toContain('Sum: ' + (variant === 'by-measure' ? '280' : '380') + ' Total without overlap: 140');
  }
});

// A section heading has no cell in a value column: the arrow keys and a range must pass it, not stop on it or count it.
it('passes a section heading in a value column', () => {
  act(() => root.render(<TableChart data={tree} cellSelection />));
  press(cell('west', 'amount'));
  key('ArrowDown');
  expect(document.activeElement).toBe(cell('south', 'amount'));
  key('ArrowUp', { shiftKey: true });
  expect(status()).toBe('Average: 13 Count: 2 Min: 5 Max: 20 Sum: 25');
});

const report: TableData = {
  columns: [{ id: 'unit', kind: 'rowLabel', label: 'Unit' }, { id: 'revenue', kind: 'value', label: 'Revenue', format: '$1.2M' },
    { id: 'change', kind: 'value', label: 'Change', format: '+1.1%' }, { id: 'note', kind: 'text', label: 'Note' }],
  rows: [
    { id: 'north', label: 'North', cells: { revenue: 2200000, change: -12.5, note: 'open' } },
    { id: 'south', label: 'South', cells: { revenue: 950000, change: 3.25, note: null } },
  ],
};
const copy = (): string => {
  let text = '';
  const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData: { setData: (_type: string, value: string) => { text = value; } } });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return text;
};

// A pasted cell must arrive in a spreadsheet as a number: the copy holds the received value with an ASCII minus and no
// unit or scale, a text cell holds the text it shows, and the heads come first when they are selected. A head holds
// the label the table received: the unit the table adds ("$M") would name a scale the copied numbers do not have.
it('copies raw numbers, shown text and the selected heads', () => {
  act(() => root.render(<TableChart data={report} cellSelection />));
  expect(cell('north', 'revenue').textContent).toBe('2.2');
  expect(cell('north', 'change').textContent).toBe('\u221212.5%');
  expect(container.querySelector('[role="columnheader"][data-bp-column="revenue"]')!.textContent).toBe('REVENUE ($M)');
  press(cell('north', 'revenue'));
  press(cell('south', 'note'), { shiftKey: true });
  expect(copy()).toBe('2200000\t-12.5\topen\n950000\t3.25\t');
  key('a', { ctrlKey: true });
  expect(copy()).toBe('Unit\tRevenue\tChange\tNote\nNorth\t2200000\t-12.5\topen\nSouth\t950000\t3.25\t');
  expect(status()).toContain('Count: 11');
  // Shift with Up from the first row takes the heads in, Shift with Down takes them out again.
  press(cell('north', 'change'));
  key('ArrowUp', { shiftKey: true });
  expect(copy()).toBe('Change\n-12.5');
  key('ArrowDown', { shiftKey: true });
  expect(copy()).toBe('-12.5');
});

// The status line sticks to the bottom edge of the window on a tall table: a cell the keyboard moves to must scroll
// clear of the line, or the user types into a cell that the line covers.
it('scrolls the active cell clear of the status line', () => {
  act(() => root.render(<TableChart data={data} cellSelection />));
  const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
  container.querySelector<HTMLElement>('[data-bp-cell-status]')!.getBoundingClientRect = rect(100, 128);
  cell('b', 'rate').getBoundingClientRect = rect(110, 130);
  Element.prototype.scrollIntoView = () => {};
  press(cell('a', 'rate'));
  key('ArrowDown');
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  expect(cell('b', 'rate').parentElement!.scrollTop).toBe(30);
});

// Cells of two formats print the summary as plain numbers: a value of size 1 or more must print at most 2 decimal
// places, or the line fills with digits nobody reads. A smaller value keeps every digit.
const mixed: TableData = {
  columns: [{ id: 'kpi', kind: 'rowLabel', label: 'KPI' }, { id: 'week', kind: 'value', label: 'Week' }],
  rows: [
    { id: 'revenue', label: 'Revenue', format: '$1,234', cells: { week: 25594.2617051522 } },
    { id: 'orders', label: 'Orders', format: '1,234', cells: { week: 194559 } },
    { id: 'change', label: 'Change', format: '+1.1%', cells: { week: -12.363636363636363 } },
    { id: 'rate', label: 'Rate', format: '1.23%', cells: { week: 0.137051522 } },
    { id: 'share', label: 'Share', format: '1.23', cells: { week: 0.25 } },
  ],
};
it('prints at most 2 decimal places in the status line for a value of 1 or more', () => {
  act(() => root.render(<TableChart data={mixed} cellSelection />));
  press(cell('revenue', 'week'));
  press(cell('share', 'week'), { shiftKey: true });
  expect(status()).toBe('Average: 44,028.26 Count: 5 Min: \u221212.36 Max: 194,559 Sum: 220,141.29');
  press(cell('rate', 'week'));
  press(cell('share', 'week'), { shiftKey: true });
  expect(status()).toBe('Average: 0.193525761 Count: 2 Min: 0.137051522 Max: 0.25 Sum: 0.387051522');
});

// A selection of a whole column, of all cells or of a whole row must keep every cell of it after a sort or a change of the columns: its summary dropped the rows and the columns that moved outside its two old corners.
it('keeps whole columns, whole rows and all cells whole after a sort and a change of the columns', () => {
  const column = (id: string) => ({ id, kind: 'value' as const, label: id, format: '1' });
  const sorted: TableData = {
    columns: [{ id: 'day', kind: 'rowLabel', label: 'Day' }, column('rate'), column('more')],
    rows: [{ id: 'a', label: 'Mon', cells: { rate: 2, more: 10 } }, { id: 'b', label: 'Tue', cells: { rate: 1, more: 20 } }, { id: 'c', label: 'Wed', cells: { rate: 4, more: 40 } }],
  };
  const order = (): string[] => [...container.querySelectorAll('[data-bp-column="rate"][data-bp-row]')].map((node) => node.getAttribute('data-bp-row')!);
  for (const [select, before] of [
    [() => key(' ', { ctrlKey: true }), 'Average: 2 Count: 4 Min: 1 Max: 4 Sum: 7'],
    [() => key('a', { ctrlKey: true }), 'Average: 13 Count: 12 Min: 1 Max: 40 Sum: 77'],
  ] as const) {
    act(() => root.render(<TableChart key={before} data={sorted} cellSelection sortable />));
    press(cell('a', 'rate'));
    select();
    expect(status()).toBe(before);
    act(() => container.querySelector<HTMLElement>('[data-bp-sort="rate"]')!.click());
    expect(order()).toEqual(['c', 'a', 'b']);
    expect(status()).toBe(before);
  }
  act(() => root.render(<TableChart key="rows" data={sorted} cellSelection />));
  press(cell('a', 'rate'));
  key(' ', { shiftKey: true });
  expect(status()).toBe('Average: 6 Count: 3 Min: 2 Max: 10 Sum: 12');
  act(() => root.render(<TableChart key="rows" data={{ ...sorted, columns: [sorted.columns[0]!, sorted.columns[2]!, sorted.columns[1]!] }} cellSelection />));
  expect(status()).toBe('Average: 6 Count: 3 Min: 2 Max: 10 Sum: 12');
});
