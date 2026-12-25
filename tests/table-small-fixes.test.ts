import { expect, it, vi } from 'vitest';
import { closestKey } from '../src/core/schema/unknownKeyWords';
import '../src/core/charts';
import { layoutResolvedRequest, measure, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { repaintGeometry } from '../src/core/repaintGeometry';
import { resolveTable } from '../src/core/charts/table/resolve';
import type { TableMarks } from '../src/core/charts/table/layout';
import { heatRanges } from '../src/core/charts/table/encodings/heat';
import { sortRows } from '../src/core/charts/table/view';
import { preparedTableRecords } from '../src/core/a11y/structuralRecords';
import { displayedValueText, interactionValueText } from '../src/core/a11y/valueText';
import { claimsForChart } from '../src/core/claims/browser';
import { bartableDataSchema } from '../src/core/charts/bartable/schema';
import { tableDataSchema } from '../src/core/charts/table/schema';
import { authoredTrackWidth, intrinsicColumnWidth, tableFonts, ENCODING_WIDTH } from '../src/core/charts/table/tracks';
import { levelLadder } from '../src/core/charts/table/ladder';
import { defaultMeasurer, twoLineWidth } from '../src/core/text';
import { resolvePaint } from '../src/core/svg/paint';
import { paintColor, registerTheme, resolveTheme, themes } from '../src/core/theme';
import { contrastRatio, hueSaturation, mixColors } from '../src/core/color';
import { onTableGround, toneTextPaint } from '../src/core/charts/table/chips';
import { tableStylesheet } from '../src/react/tablePresentation';
import type { TableData } from '../src/core/types/table';
import type { Paint, SceneNode } from '../src/core/types/scene';
import { getFixtures } from '../src/fixtures';
import { render } from '../src/cli/render';
import { AUTHORED_EXAMPLES, unscaledFormatLint, withUnitStandIns } from '../src/core/formatSpec';
import { swatchApart } from '../src/core/colorDistance';
import { cellGrounds } from '../src/core/paints/table';

vi.mock('../src/core/schema/unknownKeyWords', async (importActual) => {
  const actual = await importActual<typeof import('../src/core/schema/unknownKeyWords')>();
  return { ...actual, closestKey: vi.fn(actual.closestKey) };
});

type TextNode = Extract<SceneNode, { t: 'text' }>;

const layout = (type: string, data: unknown, options: object = {}) =>
  requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options } as never)));

// A saved spec with the retired format fitting must still draw, and its revenue printed $2.5M on a phone and $2.47M on a laptop.
it('draws a spec with the retired format fitting, warns for each key and prints the same text at every width', () => {
  const weeks = ['w1', 'w2', 'w3'];
  const data = {
    columns: [{ id: 'kpi', kind: 'rowLabel', label: 'KPI', width: 120 },
      ...weeks.map((id, i) => ({ id, kind: 'value', label: `W${i + 1}`, width: 44, ...(i === 0 ? { fitFormat: false } : {}) }))],
    rows: [
      { id: 'revenue', label: 'Revenue', format: '$1.23M', cells: { w1: 2_470_000, w2: 2_630_000, w3: 2_520_000 } },
      { id: 'orders', label: 'Orders', format: '1,234', fitFormat: false, cells: { w1: 18_400, w2: 19_150, w3: 18_900 } },
    ],
  };
  for (const width of [400, 960]) {
    const result = measure({ type: 'table', data, options: { fitFormats: true, size: { width } } } as never);
    expect(result.geometry, `${width}`).toBeDefined();
    const retired = result.warnings.filter((w) => w.code === 'option-deprecated');
    expect(retired.map((w) => w.message)).toEqual(['options.fitFormats is retired and ignored.',
      'data.columns.1.fitFormat is retired and ignored.', 'data.rows.1.fitFormat is retired and ignored.']);
    const revenue = result.geometry!.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:revenue:w1')!;
    expect(revenue.lines.join(''), `${width}`).toBe('$2.47M');
  }
});

// A missing value with cell metadata must draw the same missing state as a scalar null.
it('accepts null inside an annotated table cell', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
    rows: [{ id: 'a', label: 'Orders', cells: { v: { v: null, note: 'Awaiting source' } } }],
  });
  const resolved = resolveTable(data).table.rows[0]!.cells.v!;
  expect(resolved).toMatchObject({ raw: null, state: 'missing' });
  const geometry = layout('table', data, { size: { width: 400, height: 300 } });
  expect(geometry.scene.filter(node => node.t === 'text' && node.id === 'cell:a:v')).toHaveLength(1);
});

// Accepted IDs with colons or percent escapes must not mix up printed shares, records or claim targets.
it('keeps compound table cell keys and escaped scene IDs distinct', () => {
  const data: TableData = {
    columns: [
      { id: 'label', kind: 'rowLabel' },
      { id: 'v', kind: 'value' },
      { id: 'w', kind: 'value' },
      { id: 'c', kind: 'computed', calc: { op: 'share', of: 'v' } },
      { id: 'b:c', kind: 'computed', calc: { op: 'share', of: 'w' } },
      { id: 'x%3Ay', kind: 'computed', calc: { op: 'share', of: 'v' } },
      { id: 'x:y', kind: 'computed', calc: { op: 'share', of: 'w' } },
    ],
    rows: [
      { id: 'a:b', label: 'First', cells: { v: 1, w: 3 } },
      { id: 'a', label: 'Second', cells: { v: 3, w: 1 } },
    ],
  };
  const { computedCells } = resolveTable(data);
  const geometry = layout('table', data, { size: { width: 960 } });
  const text = (id: string) => geometry.scene.find((node): node is TextNode => node.t === 'text' && node.id === id)!;
  expect([text('cell:a%3Ab:c')?.lines.join(' '), text('cell:a:c')?.lines.join(' ')]).toEqual(['25.0%', '75.0%']);
  expect(new Set(geometry.scene.map(node => node.id)).size).toBe(geometry.scene.length);
  const claims = claimsForChart('table', geometry);
  for (const [rowId, escapedRow, share, reverse] of [
    ['a:b', 'a%3Ab', '25.0%', '75.0%'],
    ['a', 'a', '75.0%', '25.0%'],
  ]) {
    for (const [colId, escapedCol, displayed] of [
      ['c', 'c', share], ['b:c', 'b%3Ac', reverse],
      ['x%3Ay', 'x%253Ay', share], ['x:y', 'x%3Ay', reverse],
    ]) {
      const records = computedCells.filter(record => record.kind === 'calc' && record.rowId === rowId && record.colId === colId);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ rowId, colId, displayed });
      const nodeId = `cell:${escapedRow}:${escapedCol}`;
      expect(text(nodeId)).toMatchObject({ owner: { rowId, colId }, lines: [displayed] });
      expect(claims.filter(claim => claim.nodeId === nodeId)).toMatchObject([{ output: { displayed } }]);
    }
  }
});

// A child row's change must not look more important than its value, even with a large micro face or a strong judgment.
it('keeps changes below their own row values at regular weight with their sign colours', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
    rows: [
      { id: 'kpi', label: 'Orders', cells: { v: 120 } },
      { id: 'kpi-change', parentId: 'kpi', label: 'Change', inline: true, relation: 'displayOnly', format: '+1.1%', cells: { v: { v: 20, tone: 'good', strong: true } } },
      { id: 'channel', parentId: 'kpi', label: 'Search', cells: { v: 120 } },
      { id: 'channel-change', parentId: 'channel', label: 'Change', inline: true, relation: 'displayOnly', format: '+1.1%', cells: { v: { v: -5, tone: 'bad', strong: true } } },
      { id: 'channel-reference', parentId: 'channel', label: 'Reference', inline: true, relation: 'displayOnly', cells: { v: 10 } },
    ],
  };
  const options = { size: { width: 400 }, theme: { preset: 'standard', overrides: { type: { micro: { size: 18 } }, table: { weights: { change: 700 }, tones: 'fill' } } } };
  const g = layout('table', data, options);
  const text = (id: string) => g.scene.find((n): n is TextNode => n.t === 'text' && n.id === id)!;
  expect(text('cell:kpi:v').font.size).toBe(12);
  expect(text('cell:channel:v').font.size).toBe(11);
  const kpi = text('cellline:kpi:v:kpi-change');
  const channel = text('cellline:channel:v:channel-change');
  const reference = text('cellline:channel:v:channel-reference');
  expect([kpi, channel, reference].map((node) => [node.font.size, node.font.weight])).toEqual([[11, 400], [11, 400], [11, 400]]);
  expect(kpi.ink).toMatchObject({ theme: { kind: 'series-text', base: { token: 'good' } } });
  expect(channel.ink).toMatchObject({ theme: { kind: 'series-text', base: { token: 'bad' } } });
  expect(reference.ink).toEqual({ token: 'inkMuted', theme: { kind: 'table-ink', role: 'secondary' } });
  expect(g.warnings.find(warning => warning.code === 'option-deprecated')).toMatchObject({
    field: ['options', 'theme', 'overrides', 'table', 'weights', 'change'],
    fix: [{ op: 'remove', path: '/options/theme/overrides/table/weights/change' }],
  });
});

// A theme selected by name must not offer a removal patch beneath a string.
it('points change-weight advice to the registered theme definition', () => {
  const base = resolveTheme('standard');
  const name = 'table-change-weight-advice';
  registerTheme({ ...base, name, table: { ...base.table, weights: { ...base.table?.weights, change: 700 } } });
  try {
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
      rows: [{ id: 'value', label: 'Orders', cells: { v: 120 } },
        { id: 'change', parentId: 'value', label: 'Change', inline: true, relation: 'displayOnly', format: '+1.1%', cells: { v: 5 } }],
    };
    const warning = layout('table', data, { theme: name, size: { width: 400 } }).warnings.find(w => w.code === 'option-deprecated');
    expect(warning).toMatchObject({ field: ['options', 'theme'] });
    expect(warning?.fix).toBeUndefined();
    expect(warning?.suggest).toContain(name);
    expect(warning?.suggest).toContain('theme definition');
  } finally {
    delete themes[name];
  }
});

// An override removal must not leave the same retired key active in its registered base theme.
it('points to the base definition when removing an override would leave the retired key', () => {
  const base = resolveTheme('standard');
  const name = 'table-change-weight-base';
  registerTheme({ ...base, name, table: { ...base.table, weights: { ...base.table?.weights, change: 700 } } });
  try {
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
      rows: [{ id: 'value', label: 'Orders', cells: { v: 120 } }],
    };
    const warning = layout('table', data, { theme: { preset: name, overrides: { table: { weights: { change: 400 } } } }, size: { width: 400 } })
      .warnings.find(w => w.code === 'option-deprecated');
    expect(warning).toMatchObject({ field: ['options', 'theme'] });
    expect(warning?.fix).toBeUndefined();
    expect(warning?.suggest).toContain(name);
    expect(warning?.suggest).toContain('theme definition and authored overrides');
  } finally {
    delete themes[name];
  }
});

// An ignored change-weight key must not keep a bold width budget that shortens the change text.
it('ignores the retired change weight on change text', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', width: 71 }],
    rows: [{ id: 'value', label: 'Orders', cells: { v: 120 } },
      { id: 'change', parentId: 'value', label: 'Change', inline: true, relation: 'displayOnly', format: '+1.12%', cells: { v: 54.12 } }],
  };
  const measure: typeof defaultMeasurer = (text, font) => ({
    ...defaultMeasurer(text, font),
    ...(text === '+54.12%' ? { width: (font.weight ?? 400) >= 600 ? 49 : 46.5 } : {}),
  });
  const g = layout('table', data, { measure, size: { width: 320 },
    theme: { preset: 'standard', overrides: { type: { micro: { size: 10.9 } }, table: { weights: { change: 700 } } } } });
  const change = g.scene.find((n): n is TextNode => n.t === 'text' && n.id === 'cellline:value:v:change')!;
  expect(change.lines.join('')).toBe('+54.12%');
  expect(change.font).toMatchObject({ size: 11, weight: 400 });
});

// Every authored change-weight key needs a usable migration warning, even at 400 or without change rows.
it('accepts and ignores change weights and offers a working removal fix without depending on rows', () => {
  const value = { id: 'value', label: 'Orders', cells: { v: { v: 120, note: 'Observed' } } };
  const change = { id: 'change', parentId: 'value', label: 'Change', inline: true as const, relation: 'displayOnly' as const, cells: { v: 5 } };
  for (const rows of [[value], [value, change]]) {
    const data: TableData = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }], rows };
    const baseline = layout('table', data, { theme: 'standard', size: { width: 400 } });
    for (const weight of [400, 700]) {
      const request = { type: 'table', data, options: { theme: { preset: 'standard', overrides: { table: { weights: { change: weight } } } }, size: { width: 400 } } };
      const result = layout(request.type, data, request.options);
      expect(result.scene).toEqual(baseline.scene);
      const warnings = result.warnings.filter(w => w.code === 'option-deprecated');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.fix).toEqual([{ op: 'remove', path: '/options/theme/overrides/table/weights/change' }]);
      const fixed = structuredClone(request);
      delete (fixed.options.theme.overrides.table.weights as { change?: number }).change;
      expect(layout(fixed.type, data, fixed.options).warnings.some(w => w.code === 'option-deprecated')).toBe(false);
    }
  }
});

// A missing calculation input must not look like a first period or a skipped calculation.
it('names missing calculation inputs while keeping structural and authored placeholders', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'range', kind: 'value' }, { id: 'a', kind: 'value' }, { id: 'b', kind: 'value' }, { id: 'c', kind: 'value' },
      { id: 'twice', kind: 'computed', calc: { op: 'mul', a: { ref: 'c' }, b: { lit: 2 } } }, { id: 'pct', kind: 'computed', calc: { op: 'percentDelta', a: 'a', b: 'b' } }],
    columnGroups: [{ id: 'weeks', label: 'Weeks', columns: ['a', 'b', 'c'] }],
    rows: [{ id: 'source', label: 'Orders', cells: { range: 10, a: 0, b: 0, c: null } },
      { id: 'double', label: 'Twice orders', relation: 'displayOnly', calc: { op: 'mul', a: { ref: { row: 'source' } }, b: { lit: 2 } } },
      { id: 'change', label: 'Change', relation: 'displayOnly', calc: { op: 'delta', a: { row: 'source' }, b: { row: 'source', previous: true } } },
      { id: 'ratio', label: 'Ratio', relation: 'displayOnly', calc: { op: 'div', a: { ref: { row: 'source' } }, b: { ref: { row: 'source', previous: true } } } }],
  };
  // The theme patch of the old look: the n/a word for a data gap, the em dash elsewhere.
  const oldLook = { preset: 'standard', overrides: { table: { dataGap: 'word' as const, glyphs: { missing: '\u2014', suppressed: '\u2014' } } } };
  const table = resolveTable(data, { target: 'report', theme: oldLook }).table, cell = (row: string, col: string) => table.rows.find(r => r.id === row)!.cells[col]!;
  expect(cell('source', 'twice')).toMatchObject({ raw: null, state: 'missing', displayed: 'n/a' });
  expect(cell('double', 'c').displayed).toBe('n/a'); expect(cell('change', 'c').displayed).toBe('n/a');
  expect(cell('ratio', 'b')).toMatchObject({ raw: null, state: 'na', displayed: 'n/a' });
  expect(cell('change', 'a').displayed).toBe('—'); expect(cell('change', 'range').displayed).toBe('—'); expect(cell('change', 'pct').displayed).toBe('—');
  expect(cell('change', 'b')).toMatchObject({ raw: 0, state: 'value' });
  expect(resolveTable(data, { target: 'report', nulls: 'blank', theme: oldLook }).table.rows.find(r => r.id === 'double')!.cells.c!.displayed).toBe('');
  const kit = resolveTable(data, { target: 'report' }).table.rows.find(r => r.id === 'change')!;
  expect(kit.cells.a!.displayed).toBe('\u2013'); expect(kit.cells.c!.displayed).toBe('\u2013');
});

// A rise from 1 to 12 used to look like a comparison against zero, even in the computed values.
it('keeps large finite percent changes for positive references', () => {
  const { table, computedCells } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'now', kind: 'value' }, { id: 'prior', kind: 'value' },
      { id: 'change', kind: 'computed', format: '+1,234%', calc: { op: 'percentDelta', a: 'now', b: 'prior' } }],
    rows: [
      { id: 'gain', cells: { now: 12, prior: 1 } },
      { id: 'loss', cells: { now: -10, prior: 1 } },
      { id: 'zero', cells: { now: 12, prior: 0 } },
      { id: 'equal', cells: { now: 0, prior: 0 } },
      { id: 'negative', cells: { now: 12, prior: -1 } },
      { id: 'missing', cells: { now: 12, prior: null } },
    ],
  });
  expect(table.rows.map(row => row.cells.change!.displayed)).toEqual(['+1,100%', '−1,100%', 'n.m.', 'n/a', 'n.m.', '–']);
  expect(computedCells.filter(cell => cell.colId === 'change').map(cell => cell.raw)).toEqual([1100, -1100, null, null, null, null]);
});

// A result row printed a dash in a percent change column although its own plan and actual cells exist.
it('prints the percent change of a result row from its own cells', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'plan', kind: 'value' }, { id: 'act', kind: 'value' },
      { id: 'pct', kind: 'computed', calc: { op: 'percentDelta', a: 'act', b: 'plan' } },
      { id: 'mix', kind: 'computed', calc: { op: 'share', of: 'act' } }],
    rows: [{ id: 'sales', label: 'Sales', cells: { plan: 1000, act: 1100 } },
      { id: 'costs', label: 'Costs', cells: { plan: 600, act: 650 } },
      { id: 'profit', label: 'Profit', kind: 'result', calc: { op: 'sub', a: { ref: { row: 'sales' } }, b: { ref: { row: 'costs' } } } }],
  };
  const profit = resolveTable(data, { target: 'report' }).table.rows.find(r => r.id === 'profit')!;
  expect(profit.cells.pct).toMatchObject({ raw: 12.5, state: 'value' });
  expect(profit.cells.mix!.state).toBe('missing');
});

// An input left blank on purpose has nothing to compare, so the change keeps the structural dash and not n/a.
it('keeps the dash when a calculation input is an explicit blank', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'fy', kind: 'value' }, { id: 'plan', kind: 'value' }],
    rows: [{ id: 'now', label: 'Revenue', cells: { fy: 40, plan: 38 } },
      { id: 'yoy', label: 'YoY', relation: 'displayOnly', calc: { op: 'percentDelta', a: { row: 'now' }, b: { row: 'py' } } },
      { id: 'py', label: 'Prior year', relation: 'displayOnly', missing: 'blank', cells: { fy: 36 } }],
  };
  const yoy = resolveTable(data, { target: 'report', theme: { preset: 'standard', overrides: { table: { dataGap: 'word' } } } }).table.rows.find(r => r.id === 'yoy')!;
  expect(yoy.cells.plan!.displayed).toBe('\u2013');
});

// A row's money format printed a percent change and a parent share as "$0.0M", and a cell format on a computed cell was ignored.
it('keeps a computed column in its own kind under a row format and honours a computed cell format', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'py', kind: 'value' },
      { id: 'yoy', kind: 'computed', calc: { op: 'percentDelta', a: 'ac', b: 'py' } },
      { id: 'share', kind: 'computed', calc: { op: 'share', of: 'ac' } }],
    rows: [
      { id: 'p', format: '$1.2m', children: [
        { id: 'a', format: '$1.2m', cells: { ac: 2500000, py: 2000000 } },
        { id: 'b', format: '$1.2m', cells: { ac: 1500000, py: 1000000 } }] },
      { id: 'c', format: '$1.2m', cells: { ac: 1000000, py: 1000000 } }],
  };
  const rows = resolveTable(data, {}).table.rows;
  const shown = (row: string, col: string) => rows.find(r => r.id === row)!.cells[col]!.displayed;
  // Default number rule: the percent change is a signed change set, before "25.0%" and "33.3%".
  expect(['yoy', 'share'].map(col => shown('a', col))).toEqual(['+25%', '50.0%']);
  expect(['yoy', 'share'].map(col => shown('p', col))).toEqual(['+33%', '80.0%']);

  const delta = resolveTable({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value', format: '1,234' }, { id: 'py', kind: 'value', format: '1,234' },
      { id: 'd', kind: 'computed', format: '+1,234', calc: { op: 'delta', a: 'ac', b: 'py' } }],
    rows: [{ id: 'rev', cells: { ac: 200, py: 100 } }, { id: 'margin', cells: { ac: { v: 19.84, format: '1.0%' }, py: { v: 18.5, format: '1.0%' }, d: { format: '+1.0pp' } } }],
  }, {}).table.rows;
  expect(delta.map(r => r.cells.d!.displayed)).toEqual(['+100', '+1.3pp']);

  // A column that multiplies or divides by a literal lost its row's currency and unit ("2.6" and "208,333" instead of "$2.6M" and "$0.2M").
  const scaled = resolveTable({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value' },
      { id: 'fc', kind: 'computed', calc: { op: 'mul', a: { ref: 'ac' }, b: { lit: 1.05 } } },
      { id: 'rr', kind: 'computed', calc: { op: 'div', a: { ref: 'ac' }, b: { lit: 12 } } }],
    rows: [{ id: 'rev', format: '$1.2m', cells: { ac: 2500000 } }],
  }, {}).table.rows;
  expect(['ac', 'fc', 'rr'].map(col => scaled[0]!.cells[col]!.displayed)).toEqual(['$2.5m', '$2.6m', '$0.2m']);
});

// A calculated row's own money format printed its percent change as "$0.0m" and "$50.00", on the cell and in the reading.
it('prints the percent change of a formatted calc row as a percent, and its sums in the row format', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'py', kind: 'value' },
      { id: 'pct', kind: 'computed', format: '+1.2%', calc: { op: 'percentDelta', a: 'ac', b: 'py' } },
      { id: 'run', kind: 'computed', format: '1,234', calc: { op: 'mul', a: { ref: 'ac' }, b: { lit: 2 } } }],
    rows: [
      { id: 'rev', format: '$1.2m', cells: { ac: 1200000, py: 1000000 } },
      { id: 'cost', format: '$1.2m', cells: { ac: 700000, py: 720000 } },
      { id: 'ebitda', relation: 'displayOnly', format: '$1.2m', calc: { op: 'sub', a: { ref: { row: 'rev' } }, b: { ref: { row: 'cost' } } } }],
  };
  const table = resolveTable(data, {}).table;
  expect(['ac', 'pct', 'run'].map(col => table.rows[2]!.cells[col]!.displayed)).toEqual(['$0.5m', '+78.6%', '$1.0m']);
  const read = preparedTableRecords(table, data, { chartId: 't' } as never, {}).find(record => record.target.owner.rowId === 'ebitda' && record.target.owner.colId === 'pct')!;
  expect(interactionValueText(read.value)).toBe('78.57%');
});

// A large Range total made unequal weekly counts and money both print as 0.2B.
it('keeps scaled weekly levels accurate beside a large range total', () => {
  const cells = { range: 5_705_293_076, w1: 188_633_562, w2: 195_633_562, zero: 0 };
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, ...Object.keys(cells).map(id => ({ id, kind: 'value' as const }))],
    rows: [
      { id: 'sessions', label: 'Sessions', scale: 'count', cells },
      { id: 'revenue', label: 'Revenue', scale: 'money', format: '$1.2', unitAffix: '$', cells },
      { id: 'exact', label: 'Authored counts', scale: 'count', format: '1,234', cells },
    ],
  });
  const printed = (index: number) => Object.keys(cells).map(id => table.rows[index]!.cells[id]!.displayed);
  // Default number rule: before "5.705B", "0.189B", "0.196B", "0.000B".
  expect(printed(0)).toEqual(['5.71B', '0.19B', '0.20B', '0']);
  expect(printed(1)).toEqual(['5.705B', '0.189B', '0.196B', '0.000B']);
  expect(table.rows[1]!.unitAffix).toBe('$');
  expect(printed(2)).toEqual(['5,705,293,076', '188,633,562', '195,633,562', '0']);
});

// Compact took 1 px of air off each side of a row, so a switch from regular to compact moved a table by about 3 % and a reader saw no change.
it('makes compact rows visibly shorter on both surfaces and keeps the total, group and sub row apart', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel', label: 'Channel' }, { id: 'v', kind: 'value', label: 'Orders' }],
    rows: [
      { id: 'total', label: 'All', role: 'total', cells: { v: 30 } },
      { id: 'paid', label: 'Paid', cells: { v: 20 }, children: [{ id: 'search', label: 'Search', cells: { v: 12 } }, { id: 'social', label: 'Social', cells: { v: 8 } }] },
      { id: 'direct', label: 'Direct', cells: { v: 10 } },
    ],
  };
  const rows = (density: 'regular' | 'compact') => new Map((requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'table', data, options: { density, size: { width: 480 } } }))).marks as unknown as TableMarks).rows.map((row) => [row.id, row.h] as const));
  const regular = rows('regular');
  const compact = rows('compact');
  const body = (heights: Map<string, number>) => [...heights.values()].reduce((sum, h) => sum + h, 0);
  expect(body(compact)).toBeLessThanOrEqual(0.85 * body(regular));
  expect(compact.get('total')!).toBeGreaterThan(compact.get('paid')!);
  expect(compact.get('paid')!).toBeGreaterThan(compact.get('search')!);
  // The grid pads a compact row with the same air as the SVG.
  const ladder = levelLadder(resolveTheme('standard'), 'compact');
  expect(tableStylesheet(resolveTheme('standard'))).toContain(`--bp-pad-anchor:${ladder.pad(0, true)}px;--bp-pad-leaf:${ladder.pad(1, false)}px`);
});

// A column toggle took its height from its text and padding alone: 21.6 px at phone width, under the 24 px target size.
it('holds a table column toggle to the 24 px target height', () => {
  expect(tableStylesheet(resolveTheme('standard'))).toMatch(/\.bp-table \.bp-col-toggle\{[^}]*min-height:24px/);
});

// Rounding made different acquisition costs and small fees look equal, with or without an authored format.
it('keeps fractional per-unit costs distinct with authored and default precision', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'w1', kind: 'value' }, { id: 'w2', kind: 'value' }],
    rows: [
      { id: 'cac', label: 'CAC', scale: 'perUnit', unitAffix: '$', format: '$1.2', cells: { w1: 29.0625, w2: 28.6363636364 } },
      { id: 'auto', label: 'Automatic CAC', scale: 'perUnit', unitAffix: '$', cells: { w1: 29.0625, w2: 28.6363636364 } },
      { id: 'fees', label: 'Fees per order', scale: 'perUnit', unitAffix: '$', cells: { w1: 0.038, w2: 0.042 } },
    ],
  });
  expect([table.rows[0]!.cells.w1!.displayed, table.rows[0]!.cells.w2!.displayed]).toEqual(['29.1', '28.6']);
  expect(table.rows[0]!.unitAffix).toBe('$');
  // Default number rule: before "29.1", "28.6".
  expect([table.rows[1]!.cells.w1!.displayed, table.rows[1]!.cells.w2!.displayed]).toEqual(['29.06', '28.64']);
  expect([table.rows[2]!.cells.w1!.displayed, table.rows[2]!.cells.w2!.displayed]).toEqual(['0.038', '0.042']);
});

// Keeping whole-unit figures under an authored column's scaled heading made the cells and heading state different units.
it('keeps the forced scale in authored columns and preserves authored cell and per-unit row formats elsewhere', () => {
  const examples = [
    { scale: 'perUnit', format: '$1,234', value: 323.7, automatic: [104.12, 98.5], expectedAutomatic: ['104', '99'], expectedColumn: { thousand: '324', million: '0.0003' } },
    { scale: 'count', format: '1.23M', value: 5_505_000, automatic: [5_505_000, 4_980_000], expectedAutomatic: ['5.5M', '5.0M'], expectedColumn: { thousand: '5,505', million: '5.51' } },
    { scale: 'percent', format: '1.2%', value: 68.23, automatic: [3.21, 2.98], expectedAutomatic: ['3.2%', '3.0%'], expectedColumn: { thousand: '68.2%', million: '68.2%' } },
  ] as const;
  for (const { scale, format, value, automatic, expectedAutomatic, expectedColumn } of examples) {
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'row', kind: 'value' }, { id: 'cell', kind: 'value' }, { id: 'column', kind: 'value', format }],
      rows: [
        { id: 'scaled', label: 'KPI', scale, format, cells: { row: value, cell: { v: value, format }, column: value } },
        { id: 'automatic', label: 'Automatic KPI', scale, cells: { row: automatic[0], cell: automatic[1] } },
        ...(scale === 'count' ? [{ id: 'matching', label: 'Matched column format', scale, cells: { column: { v: value, format } } }] : []),
        ...(scale === 'perUnit' ? [{
          id: 'calculated', label: 'Calculated KPI', scale, format, relation: 'displayOnly',
          calc: { op: 'mul', a: { ref: { row: 'scaled' } }, b: { lit: 1 } },
        } as const] : []),
        { id: 'money', label: 'Revenue', scale: 'money', format: '$1,234', cells: { row: 2_430_000, cell: { v: 2_430_000, format: '$1,234' } } },
        { id: 'unscaled', label: 'Sales', format: '$1,234', cells: { row: 2_610_000, cell: { v: 2_610_000, format: '$1,234' }, ...(scale === 'perUnit' ? { column: 2_610_000 } : {}) } },
      ],
    };
    const figures = (magnitude?: 'thousand' | 'million') => {
      const chart = layout('table', data, { magnitude, size: { width: 720, height: 320 } });
      const text = (row: string, column: string) => {
        const node = chart.scene.find((node): node is TextNode => node.t === 'text' && node.id === `cell:${row}:${column}`);
        return node?.lines.join('') ?? '';
      };
      return {
        scaled: ['row', 'cell'].map((column) => text('scaled', column)),
        column: text('scaled', 'column'),
        automatic: ['row', 'cell'].map((column) => text('automatic', column)),
        matching: text('matching', 'column'),
        calculated: ['row', 'column'].map((column) => text('calculated', column)),
        money: text('money', 'cell'),
        unscaled: text('unscaled', 'cell'),
      };
    };
    const expected = figures();
    expect(expected.scaled.every(Boolean)).toBe(true);
    for (const magnitude of ['thousand', 'million'] as const) {
      const actual = figures(magnitude);
      expect.soft(actual.scaled, `${scale}, ${magnitude}, row and cell formats`).toEqual(expected.scaled);
      expect.soft(actual.column, `${scale}, ${magnitude}, authored column format`).toBe(expectedColumn[magnitude]);
      expect.soft(actual.automatic, `${scale}, ${magnitude}, automatic format`).toEqual(expectedAutomatic);
      if (scale === 'count') expect.soft(actual.matching, `${magnitude}, cell format in authored column`).toBe(expectedColumn[magnitude]);
      if (scale === 'perUnit') {
        expect.soft(actual.calculated, `${magnitude}, calculated row across columns`).toEqual(['324', magnitude === 'thousand' ? '324' : '323.7']);
      }
      expect.soft([actual.money, actual.unscaled], `${scale}, ${magnitude}, money and unscaled rows`).toEqual(
        magnitude === 'thousand' ? ['$2,430k', '2,610'] : ['$2.4M', '2.6'],
      );
    }
  }
});

// An authored magnitude of thousand or million had no effect on money rows, which always climbed k, M, B.
it('holds an authored magnitude on money rows and climbs for auto', () => {
  const printed = (cells: number[], magnitude?: 'auto' | 'thousand' | 'million') => resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
    rows: cells.map((v, i) => ({ id: `r${i}`, label: `Row ${i}`, scale: 'money' as const, cells: { v } })),
  }, magnitude === undefined ? {} : { magnitude }).table.rows.map((row) => row.cells.v!.displayed);
  expect(printed([14_814_804, 2_222_220], 'thousand')).toEqual(['14,815k', '2,222k']);
  expect(printed([1_200_000_000], 'million')[0]).toMatch(/M$/);
  // Default number rule: before "2.2M" (each money row is its own set).
  expect(printed([14_814_804, 2_222_220], 'auto')).toEqual(['14.8M', '2.22M']);
  expect(printed([1_200_000_000])[0]).toMatch(/B$/);
});

// A forced thousand printed a $12.93 per-order row as "13": the row left the scale but lost its authored decimals.
it('keeps the authored decimals of a small money row under a forced magnitude', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'q1', kind: 'value' }],
    rows: [{ id: 'sales', label: 'Sales', format: '$1.2M', cells: { q1: 4_120_000 } }, { id: 'aov', label: 'AOV', format: '$1.23', cells: { q1: 12.93 } }],
  }, { magnitude: 'thousand' });
  expect(table.rows.map((row) => row.cells.q1!.displayed)).toEqual(['4,120', '$12.93']);
});

// A forced thousand printed a $42 cost per order in a '$1.1' column as "0", and the change column beside it as "n.m.".
it('keeps a small money column nonzero under a forced magnitude', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'spend', kind: 'value', format: '$1k' }, { id: 'early', kind: 'value', format: '$1.1' },
      { id: 'late', kind: 'value', format: '$1.1' }, { id: 'delta', kind: 'computed', calc: { op: 'percentDelta', a: 'late', b: 'early' }, format: '+1.1%' }],
    rows: [{ id: 'a', label: 'Spring offer', cells: { spend: 124_000, early: 42, late: 71 } }, { id: 'b', label: 'Summer offer', cells: { spend: 96_000, early: 55, late: 52 } }],
  }, { magnitude: 'thousand' });
  expect(table.rows.map((row) => [row.cells.spend!.displayed, row.cells.early!.displayed, row.cells.delta!.displayed])).toEqual([['124', '42.0', '+69.0%'], ['96', '55.0', '−5.5%']]);
  expect(table.columns.find((column) => column.id === 'early')!.unitLabel).toBe('$');
  // A cell that prints through its row's own format does not move the column out of thousands.
  const inline = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'rev', kind: 'value', format: '$1k' }],
    rows: [{ id: 'rev', label: 'Revenue', cells: { rev: 124_000 } }, { id: 'growth', label: 'vs prior', inline: true, format: '+1.1%', cells: { rev: 5 } }],
  }, { magnitude: 'thousand' }).table;
  expect(inline.rows.map((row) => row.cells.rev!.displayed)).toEqual(['124', '+5.0%']);
  expect(inline.columns.find((column) => column.id === 'rev')!.unitLabel).toBe('$k');
  const byRow = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'jan', kind: 'value' }, { id: 'feb', kind: 'value' }],
    rows: [{ id: 'rev', label: 'Revenue', format: '$1k', cells: { jan: 124_000, feb: 96_000 } }, { id: 'rate', label: 'Rate', format: '1.2%', cells: { jan: 5, feb: 4 } },
      { id: 'orders', label: 'Orders', format: '1,234', cells: { jan: 12, feb: 9 } }],
  }, { magnitude: 'thousand' }).table;
  expect(byRow.rows.map((row) => [row.cells.jan!.displayed, row.unitAffix])).toEqual([['124', '$k'], ['5.0%', undefined], ['12', undefined]]);
});

// A forced million took "$" and "x" out of rows it did not scale: only a scale letter leaves the cells.
it('keeps the unit in the cells of a row that prints no scale letter under a forced magnitude', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'q1', kind: 'value' }],
    rows: [
      { id: 'sales', label: 'Sales', format: '$1.2m', cells: { q1: 4_120_000 } },
      { id: 'plain', label: 'Plain', format: '$1,234', cells: { q1: 2_500_000 } },
      { id: 'aov', label: 'AOV', format: '$1.2', cells: { q1: 215.9 } },
      { id: 'roas', label: 'ROAS', format: '1.2x', cells: { q1: 5.1 } },
    ],
  }, { magnitude: 'million' });
  expect(table.rows.map((row) => row.cells.q1!.displayed)).toEqual(['4.1', '2.5', '$215.9', '5.1x']);
  expect(table.rows.map((row) => row.unitAffix)).toEqual(['$M', '$M', undefined, undefined]);
});

// One small cell lifted a whole row of an authored '$1M' format to "$4.000M, $6.000M, $0.002M", and then each small cell to "$0.002M".
// Every cell the row format prints, computed, subtotal and result cells too, prints as the example: 1,500 as "$0M".
it('prints every cell of an authored scaled row format as its example, small cells included', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'q1', kind: 'value' }, { id: 'q2', kind: 'value' }, { id: 'q3', kind: 'value' },
      { id: 'twice', kind: 'computed', calc: { op: 'mul', a: { ref: 'q3' }, b: { lit: 2 } } }],
    rows: [{ id: 'cost', label: 'Cost', format: '$1M', cells: { q1: 4_000_000, q2: 6_000_000, q3: 1_500 } },
      { id: 'fees', label: 'Fees', format: '$1M', cells: { q1: 4_000_000, q2: 6_000_000, q3: 200_000 } },
      { id: 'group', label: 'Group', kind: 'subtotal', format: '$1M', children: [
        { id: 'one', label: 'One', format: '$1M', cells: { q1: 5_000_000, q2: 1_000_000, q3: 1_000 } },
        { id: 'two', label: 'Two', format: '$1M', cells: { q1: 3_000_000, q2: 1_000_000, q3: 600 } }] },
      { id: 'net', label: 'Net', kind: 'result', format: '$1M', calc: { op: 'sub', a: { ref: { row: 'cost' } }, b: { ref: { row: 'two' } } } }],
  });
  const printed = (id: string) => ['q1', 'q2', 'q3', 'twice'].map((col) => table.rows.find((row) => row.id === id)!.cells[col]!.displayed);
  expect(printed('cost')).toEqual(['$4M', '$6M', '$0M', '$0M']);
  expect(printed('fees')).toEqual(['$4M', '$6M', '$0M', '$0M']);
  expect(printed('group')).toEqual(['$8M', '$2M', '$0M', '$0M']);
  expect(printed('net')).toEqual(['$1M', '$5M', '$0M', '$0M']);
});

// A forced thousand moved a count row with its own '1.23M' format to "5,505" under a "k" label.
it('keeps the authored scale of a count row under a forced magnitude', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'q1', kind: 'value' }],
    rows: [{ id: 'sales', label: 'Sales', format: '$1.2m', cells: { q1: 5_100_000 } },
      { id: 'users', label: 'Users', scale: 'count', format: '1.23M', cells: { q1: 5_505_000 } }],
  }, { magnitude: 'thousand' });
  expect(table.rows.map((row) => [row.cells.q1!.displayed, row.unitAffix])).toEqual([['5,100', '$k'], ['5.51M', undefined]]);
});

// A '1,234k' column printed 1,080,000 as "1.1M" under its "(k)" head: the example's grouped digits hold the magnitude.
// An authored '$0k' printed 2,496,000 as "$2.5M" beside "$640k", with no warning.
it('holds the magnitude of an authored example, grouped or not', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'spend', kind: 'value', format: '1,234k' }, { id: 'short', kind: 'value', format: '$1.2k' }],
    rows: [950_000, 1_080_000].map((v, i) => ({ id: `r${i}`, label: `Row ${i}`, cells: { spend: v, short: v } })),
  });
  expect(table.rows.map((row) => row.cells.spend!.displayed)).toEqual(['950', '1,080']);
  expect(table.rows.map((row) => row.cells.short!.displayed)).toEqual(['950.0', '1,080.0']);
  expect(table.columns.find((column) => column.id === 'short')!.unitLabel).toBe('$k');
});

// A bar table refused { state: 'nm' } cells, and a null in a one-series panel was called a blank sum with an incomplete-composition warning.
it('prints bar table cell states and calls a one-series null a missing value', () => {
  const data = (values: unknown[]) => ({
    categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }],
    series: [{ id: 'cpo', label: 'Cost per order' }],
    panels: [{ id: 'p', label: 'CPO', unit: '$', values: { cpo: values } }],
  });
  const stated = data([12.5, { state: 'na' }, { state: 'nm' }]);
  expect(bartableDataSchema.safeParse(stated).success).toBe(true);
  const g = layout('bartable', stated, { total: false });
  expect(Object.fromEntries(g.labels.filter((l) => l.id.startsWith('end:p:')).map((l) => [l.id.slice(6), l.text])))
    .toEqual({ a: '12.5', b: 'n/a', c: 'n.m.' });
  const missing = layout('bartable', data([12.5, 18.2, null]), { total: false, notes: { show: ['note', 'disclosure', 'method'] } });
  const codes = missing.warnings.map((w) => w.code);
  expect(codes).toContain('missing-value');
  expect(codes).not.toContain('incomplete-composition');
  const text = missing.scene.filter((n): n is TextNode => n.t === 'text').map((n) => n.lines.join(' ')).join(' | ');
  expect(text).toContain('marks a missing value');
  expect(text).not.toContain('sum');
});

// A table sparkline column ignored its width and cut a wide end value ("240...") in its fixed 88 px track.
it('sizes the sparkline track from its end value and keeps an authored width', () => {
  const table = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Metric' },
      { id: 'm1', kind: 'value', label: 'M1', format: '$1,1' },
      { id: 'm2', kind: 'value', label: 'M2', format: '$1,1' },
      { id: 'trend', kind: 'encoding', label: 'Trend', encoding: { type: 'sparkline', sourceColumns: ['m1', 'm2'] } },
    ],
    rows: [{ id: 'a', label: 'Revenue', cells: { m1: 1_800_000, m2: 2_400_000 } }],
  };
  const last = layout('table', table, { size: { width: 720 } }).scene.find((n): n is TextNode => n.t === 'text' && n.id === 'sparkLast:a:trend')!;
  expect(last.lines.join('')).toBe('2400000.0');
  // The React grid reads the same track functions.
  const theme = resolveTheme(undefined);
  const resolved = resolveTable(table as unknown as TableData).table;
  const trend = resolved.columns.find((column) => column.id === 'trend')!;
  const font = { family: theme.type.family, ...theme.type.axis };
  const context = {
    measure: defaultMeasurer, fonts: tableFonts(theme, levelLadder(theme), 4), cellFont: () => font, inlineFont: () => font,
    rowIndent: () => 0, padX: 12, headerText: (column: { label?: string }) => column.label ?? '', sparkFont: font,
  };
  expect(intrinsicColumnWidth(trend, resolved.rows, context as never)).toBeGreaterThan(ENCODING_WIDTH);
  expect(authoredTrackWidth({ ...trend, width: 120 }, resolved.rows, context as never)).toBe(120);
});

// only a nonzero figure that prints as 0 changes; row precision and the width stay unchanged.
it('lifts only zero-looking figures without costing the table its width', () => {
  const texts = (geometry: { scene: SceneNode[] }, prefix: string) => geometry.scene.filter((node): node is TextNode => node.t === 'text' && node.id.startsWith(prefix)).map(node => node.lines.join(' '));
  const drawn = (values: number[], width: number) => texts(layout('table', { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item', width: 140 }, { id: 'value', kind: 'value', label: 'Orders', width }],
    rows: values.map((v, i) => ({ id: `r${i}`, label: `Row ${i}`, cells: { value: v } })) }, { target: 'report', size: { width: 960 } }), 'cell:r');
  // An authored narrow track prints the text it prints at any width, and the track widens to hold it.
  expect(drawn([30680, 10336, 4], 56).filter(text => /\d/.test(text) && !text.startsWith('Row'))).toEqual(['30,680', '10,336', '4']);
  expect(drawn([3068000, 1033600, 1200], 50).filter(text => /\d/.test(text) && !text.startsWith('Row'))).toEqual(['3.07M', '1.03M', '1.2k']);
  const money = resolveTable({ columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value' }, { id: 'b', kind: 'value' }, { id: 'c', kind: 'value' }],
    rows: [{ id: 'm', label: 'Money', scale: 'money', cells: { a: 1500, b: 40, c: 2300 } }] }, { target: 'report' }).table.rows[0]!;
  expect(['a', 'b', 'c'].map(id => money.cells[id]!.displayed)).toEqual(['1,500', '40', '2,300']);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const wide = layout('table', { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item' }, ...ids.map(id => ({ id, kind: 'value', label: id.toUpperCase() }))],
    rows: ['x', 'y', 'z'].map((r, i) => ({ id: r, label: `Row ${r}`, cells: Object.fromEntries(ids.map((c, j) => [c, j === 3 && i === 1 ? 450 : 1234567 + j * 1000 + i])) })) }, { target: 'report', size: { width: 336 } });
  // Before: "<0.1" under an "(M)" head at 320 px. The default prints no bound, so 450 keeps its digits, the column
  // keeps its scale words in the cells, and the table needs 336 px.
  expect(texts(wide, 'cell:y:d')).toEqual(['450']);
  const share = resolveTable({ columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'computed', calc: { op: 'share', of: 'v' } }],
    rows: [{ id: 'a', label: 'A', cells: { v: 99990 } }, { id: 'b', label: 'B', cells: { v: 4 } }] }, { target: 'report' }).table.rows;
  expect(share.map(row => row.cells.s!.displayed)).toEqual(['100.0%', '<0.1%']);
});

// A tight table fell back to the plain rounded text and printed 0.001 as a bare "0.00". It prints the digits of 0.001.
it('prints the digits of a small value, not a bare zero, in a tight table', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const geometry = layout('table', { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item' }, ...ids.map(id => ({ id, kind: 'value', label: id.toUpperCase() }))],
    rows: ['x', 'y'].map((r, i) => ({ id: r, label: `Row ${r}`, cells: Object.fromEntries(ids.map((c, j) => [c, j === 3 ? (i ? 0.001 : 0.42) : 0.5 + j / 10 + i / 100])) })) }, { target: 'report', size: { width: 454 } });
  expect(geometry.scene.filter((node): node is TextNode => node.t === 'text' && node.id === 'cell:y:d').map(node => node.lines.join(''))).toEqual(['0.001']); // Default number rule: before "<0.01".
});

// The React grid and its server snapshot resolve cells outside a chart layout and printed the default bound under smallValues 'zero'.
it('resolves table cells in the table smallValues mode outside a layout', () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }], rows: [0.042, 0.0000000012].map((v, i) => ({ id: `r${i}`, label: `R${i}`, cells: { v } })) };
  expect(resolveTable(data as unknown as TableData, { smallValues: 'zero' }).table.rows.map(row => row.cells.v!.displayed)).toEqual(['0.042', '0.000']);
});

// The table hover card printed 0.000000001 for 0.0000000012 under the column's generated example; the bar card prints the source digits.
it('prints the source digits in the card of a table cell that rounds to zero', () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }], rows: [0.042, 0.0000000012].map((v, i) => ({ id: `r${i}`, label: `R${i}`, cells: { v } })) } as unknown as TableData;
  const options = { smallValues: 'zero' as const };
  // As in a chart whose author wrote no format: the column's example is the engine's.
  withUnitStandIns({ [AUTHORED_EXAMPLES]: new Set<string>() }, () => {
    const records = preparedTableRecords(resolveTable(data, options).table, data, { chartId: 't' } as never, options);
    expect(displayedValueText(records.find(record => record.target.owner.rowId === 'r1')!.value)).toBe('0.0000000012');
  });
});

// A table a little wider than its card draws with tighter spacing, not a refusal box. Comfort air gives way first; every cell prints whole.
it('draws a table a little wider than its card with tight spacing instead of refusing', () => {
  const fixture = getFixtures('table').find((entry) => entry.id === 'benchmark-competitors')!;
  const geometry = layout('table', fixture.data, { ...fixture.options, size: { width: 320 } });
  expect(geometry.size.width).toBe(320);
  expect(geometry.warnings.map((warning) => warning.code)).toContain('table-tight-spacing');
  expect(geometry.scene.filter((node) => node.t === 'text' && node.id.startsWith('cell:') && node.title !== undefined)).toEqual([]);
});

// Addition noise on billion-scale children must not read as a reconciliation gap or drop the partial mark.
it('validates a partial authored total with a scale-aware tolerance', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', nulls: 'skip' }],
    rows: [{ id: 'p', role: 'total', totalPolicy: 'validate', cells: { v: 1000000000.946312 } },
      { id: 'a', parentId: 'p', cells: { v: 1000000000.44814 } }, { id: 'b', parentId: 'p', cells: { v: 0.498172 } },
      { id: 'c', parentId: 'p', cells: { v: null } }],
  });
  const resolved = resolveTable(data, { target: 'report' });
  expect(resolved.warnings.map(w => w.code)).not.toContain('total-reconciliation');
  expect(resolved.table.rows.find(r => r.id === 'p')!.cells.v!.displayed).toContain('(partial)');
});

// A full pace against an outlook that skipped a child printed "+167.1% (partial)", a change between two different sets of rows.
it('prints n.m. for a change between a full total and a partial one, and keeps a like-for-like partial change', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'pace', kind: 'value' }, { id: 'out', kind: 'value', nulls: 'skip' },
      { id: 'plan', kind: 'value', nulls: 'skip' },
      { id: 'vsOut', kind: 'computed', calc: { op: 'percentDelta', a: 'pace', b: 'out' } },
      { id: 'vsPlan', kind: 'computed', calc: { op: 'percentDelta', a: 'out', b: 'plan' } },
      { id: 'both', kind: 'computed', calc: { op: 'add', a: { ref: 'pace' }, b: { ref: 'out' } } },
      { id: 'scaled', kind: 'computed', calc: { op: 'div', a: { ref: 'out' }, b: { lit: 1000 } } }],
    rows: [{ id: 'p', cells: {} },
      { id: 'a', parentId: 'p', cells: { pace: 700, out: null, plan: null } }, { id: 'b', parentId: 'p', cells: { pace: 395, out: 410, plan: 400 } }],
  });
  const resolved = resolveTable(data, { target: 'report' });
  const parent = resolved.table.rows.find(r => r.id === 'p')!.cells;
  expect(parent.vsOut!.displayed).toBe('n.m.');
  expect(parent.vsPlan!.displayed).toContain('(partial)');
  // A sum of a full and a partial total stays the partial sum of what exists.
  expect(parent.both!.displayed).toContain('(partial)');
  // A literal covers no rows: a partial total over 1000 stays a value.
  expect(parent.scaled!.displayed).toContain('(partial)');
});

// A row calc compared a full row total with a partial one and printed a change between two different sets of rows.
it('prints n.m. for a row calc that compares a full total with a partial one', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'pace', kind: 'value' }, { id: 'out', kind: 'value', nulls: 'skip' }],
    rows: [{ id: 'p', cells: {} },
      { id: 'a', parentId: 'p', cells: { pace: 700, out: null } }, { id: 'b', parentId: 'p', cells: { pace: 395, out: 410 } },
      { id: 'f', cells: { pace: 1000, out: 900 } },
      { id: 'r', relation: 'displayOnly', calc: { op: 'sub', a: { ref: { row: 'p' } }, b: { ref: { row: 'f' } } }, cells: {} }],
  });
  const resolved = resolveTable(data, { target: 'report' });
  const r = resolved.table.rows.find(row => row.id === 'r')!.cells;
  expect(r.out!.displayed).toBe('n.m.');
  expect(r.pace!.displayed).not.toBe('n.m.');
  // A row calc that changed its own partial cell does not make a later column, which read the authored cell, partial.
  const own = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', nulls: 'skip' }, { id: 'w', kind: 'value' }],
    rows: [{ id: 'p', cells: {} }, { id: 'a', parentId: 'p', cells: { v: null, w: 100 } }, { id: 'b', parentId: 'p', cells: { v: 10, w: 200 } },
      { id: 'r', kind: 'result', cells: { v: 5 }, calc: { op: 'add', a: { ref: 'v' }, b: { ref: { row: 'p' } } } },
      { id: 's', kind: 'result', calc: { op: 'sub', a: { ref: { row: 'r', col: 'w' } }, b: { ref: { row: 'p', col: 'w' } } } }],
  });
  const s = resolveTable(own, { target: 'report' }).table.rows.find(row => row.id === 's')!.cells;
  expect(s.w!.displayed).toBe('5');
});

// A table head split a word ("SHAR" / "E") when the browser drew it a pixel wider than the SVG measured; the SVG breaks heads at spaces only.
it('breaks a table head at spaces only in the browser', () => {
  expect(tableStylesheet(resolveTheme('standard'))).toMatch(/\[data-bp-rowgroup="head"\] \[role="row"\]>\*\{[^}]*overflow-wrap:normal/);
});

// A row topN.rest false omits kept its value for the calcs that read it, but lost which child its total skipped.
it('prints n.m. where a kept row calc compares a full total with a partial total that top-N omits', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'pace', kind: 'value' }, { id: 'out', kind: 'value', nulls: 'skip' }],
    rows: [{ id: 'big', cells: { pace: 1000, out: 950 } }, { id: 'next', cells: { pace: 900, out: 880 } },
      { id: 'mid', cells: {} }, { id: 'm1', parentId: 'mid', cells: { pace: 300, out: null } }, { id: 'm2', parentId: 'mid', cells: { pace: 200, out: 210 } },
      { id: 'gap', kind: 'result', calc: { op: 'sub', a: { ref: { row: 'big' } }, b: { ref: { row: 'mid' } } } }],
  });
  const resolved = resolveTable(data, { target: 'report', topN: { n: 2, rest: false } });
  expect(resolved.table.rows.some(row => row.id === 'mid')).toBe(false);
  const gap = resolved.table.rows.find(row => row.id === 'gap')!.cells;
  expect(gap.out!.displayed).toBe('n.m.');
  expect(gap.pace!.displayed).not.toBe('n.m.');
});

// Shares kept the omitted rows out of their denominator, so topN.rest false printed 62.5%, 37.5% and a total of 125.0%.
it('keeps the shares of the kept rows when topN.rest false omits rows', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'rev', kind: 'value' }, { id: 'share', kind: 'computed', calc: { op: 'share', of: 'rev' }, format: '1.1%' }],
    rows: [{ id: 'a', cells: { rev: 500 } }, { id: 'b', cells: { rev: 300 } }, { id: 'c', cells: { rev: 150 } }, { id: 'd', cells: { rev: 50 } },
      { id: 'tot', role: 'total', cells: { rev: 1000 } }],
  });
  const shares = (topN?: { n: number; rest: boolean }) =>
    Object.fromEntries(resolveTable(data, { target: 'report', topN }).table.rows.map(row => [row.id, row.cells.share!.displayed]));
  expect(shares({ n: 2, rest: false })).toEqual({ a: '50.0%', b: '30.0%', tot: '100.0%' });
  expect(shares()).toMatchObject({ a: '50.0%', b: '30.0%', tot: '100.0%' });
});

// An omitted row's of-which detail was counted in the share denominator, so the kept share read 58.8% against 62.5% in the full table.
it('leaves the detail under an omitted row out of the share denominator', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'rev', kind: 'value' }, { id: 'share', kind: 'computed', calc: { op: 'share', of: 'rev' }, format: '1.1%' }],
    rows: [{ id: 'a', cells: { rev: 500 } }, { id: 'b', cells: { rev: 300 } },
      { id: 'b1', parentId: 'b', relation: 'ofWhich', cells: { rev: 100 } }, { id: 'b1x', parentId: 'b1', cells: { rev: 50 } }],
  });
  const share = (topN?: { n: number; rest: boolean }) =>
    resolveTable(data, { target: 'report', topN }).table.rows.find(row => row.id === 'a')!.cells.share!.displayed;
  expect(share()).toBe('62.5%');
  expect(share({ n: 1, rest: false })).toBe('62.5%');
});

// Hidden rows were placed after every shown row, so an equal-remainder tie went to different rows than in the full table (26.7% against 26.6%).
it('breaks equal share remainders in full-table row order when rows are hidden', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'rev', kind: 'value' }, { id: 'share', kind: 'computed', calc: { op: 'share', of: 'rev' }, format: '1.1%' }],
    rows: [{ id: 'a', cells: { rev: 1 } }, { id: 'b', cells: { rev: 1 } }, { id: 'c', cells: { rev: 4 } }, { id: 'd', cells: { rev: 9 } }],
  });
  const share = (topN?: { n: number; rest: boolean }) =>
    resolveTable(data, { target: 'report', topN }).table.rows.find(row => row.id === 'c')!.cells.share!.displayed;
  // Before: "26.6%", the largest-remainder step that forced the shares to 100. No table forces its shares any
  // more, so each share rounds on its own, and hidden rows still leave the shown share as it is.
  expect(share()).toBe('26.7%');
  expect(share({ n: 2, rest: false })).toBe('26.7%');
});

// Tone text printed in the raw tone read 2.96:1 on the standard total ground of this fixture.
it('prints table tone text at 4.5:1 or more on its ground', () => {
  const tones = new Set(['good', 'bad', 'warn']);
  const toneOf = (ink: Paint) => 'token' in ink && ink.theme?.kind === 'series-text' && 'token' in ink.theme.base ? ink.theme.base.token : 'token' in ink ? ink.token : undefined;
  const theme = resolveTheme('standard');
  const fixture = getFixtures('table').find((f) => f.id === 'management-report')!;
  const scene = layout('table', fixture.data, { ...fixture.options, theme: 'standard' }).scene;
  const toned = scene.flatMap((node, i) => node.t === 'text' && tones.has(toneOf(node.ink) ?? '') ? [[node, i] as const] : []);
  expect(toned.length).toBeGreaterThan(0);
  for (const [node, i] of toned) {
    // The ground is the last rect drawn under the text's first line.
    const px = node.align === 'end' ? node.x - 2 : node.x + 2;
    const py = node.y + node.font.size * 0.6;
    const ground = scene.slice(0, i).reverse().find((r): r is Extract<SceneNode, { t: 'rect' }> =>
      r.t === 'rect' && r.fill !== undefined && px >= r.rect.x && px <= r.rect.x + r.rect.w && py >= r.rect.y && py <= r.rect.y + r.rect.h);
    const ratio = contrastRatio(paintColor(theme, node.ink), ground ? paintColor(theme, ground.fill!) : theme.color.background);
    expect(ratio, `${node.id} on ${ground?.part ?? 'page'}`).toBeGreaterThanOrEqual(4.5);
  }
});

// The ink of the page printed 3.2:1 on the dark neutral block of a `band: 'fill'` column, a judged figure 1.0:1.
it("prints the head, the figures and the tones of a band: 'fill' column at 4.5:1 or more on its block", () => {
  const theme = resolveTheme(undefined);
  const scene = layout('table', {
    columns: [
      { id: 'name', kind: 'rowLabel', label: 'Region' },
      { id: 'a', kind: 'value', label: 'Q1' },
      { id: 'b', kind: 'value', label: 'Q2' },
      { id: 'd', kind: 'computed', label: 'Change', subLabel: 'vs. Q1', band: 'fill', polarity: 'higherIsBetter', calc: { op: 'percentDelta', a: 'b', b: 'a' } },
    ],
    rows: [
      { id: 'n', label: 'North', cells: { a: 120, b: 140 } },
      { id: 's', label: 'South', cells: { a: 90, b: 80 } },
      { id: 't', label: 'Total', kind: 'result', cells: { a: 210, b: 220 } },
    ],
  }, { title: 'North grew' }).scene;
  const texts = scene.filter((node): node is Extract<SceneNode, { t: 'text' }> => node.t === 'text' && node.owner?.colId === 'd');
  const block = scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableColumnBand')!;
  expect(texts.length).toBeGreaterThanOrEqual(5);
  for (const node of texts) expect(contrastRatio(paintColor(theme, node.ink), paintColor(theme, block.fill!)), node.id).toBeGreaterThanOrEqual(4.5);
});

// A theme-authored total ground must not leave a toned figure under 4.5:1 on it.
it('deepens tone text for a light authored total ground', () => {
  const base = resolveTheme();
  const theme = { ...base, table: { ...base.table, grounds: { ...base.table?.grounds, total: '#C8CCD2' } } };
  expect(contrastRatio(paintColor(theme, toneTextPaint(theme, 'good')), '#C8CCD2')).toBeGreaterThanOrEqual(4.5);
});

// A strong column band at bandTint 0.52 must not turn all table and dimswitch tone text near-black or white.
it('keeps tone hues on page-side grounds and gives a strong column band its own readable ink', () => {
  const tones = ['good', 'bad', 'warn'] as const;
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel' }, ...tones.map(id => ({ id, kind: 'value' as const, band: true }))],
    rows: [{ id: 't', label: 'Total', role: 'total', cells: Object.fromEntries(tones.map(tone => [tone, { v: 1, tone }])) }],
  };
  for (const [preset, color] of [
    ['standard', { background: '#FFFFFF', ink: '#1C1F24', neutral: '#EDEDEB', good: '#157C48', bad: '#B42318', warn: '#7E6C14' }],
    ['standard-dark', { background: '#171A1F', ink: '#F5F5F4', neutral: '#24272C', good: '#4CC38A', bad: '#F2847A', warn: '#D4AE2A' }],
  ] as const) {
    const request = resolveChartRequest({ type: 'table', data, theme: { preset, overrides: {
      color, surface: { bandTint: 0.52, chipTint: 0.9, rowTint: 0.94, anchorTint: 0.97 },
    } } } as never);
    const theme = request.theme;
    const band = mixColors(color.neutral, color.background, 0.52);
    const strong = mixColors(color.ink, color.neutral, 0.52);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const css = tableStylesheet(theme);
    const cellRule = css.split('\n').find(rule => rule.startsWith('.bp-table-grid [data-bp-rowgroup="body"] [role="row"][data-bp-ground="emphasis"]') && rule.includes('--bp-good-text:'))!;
    expect(cellRule).toBeDefined();
    for (const tone of tones) {
      const shared = paintColor(theme, toneTextPaint(theme, tone));
      const hue = hueSaturation(shared)!;
      expect(hue.saturation).toBeGreaterThan(0.25);
      expect(Math.abs(hue.hue - hueSaturation(color[tone])!.hue)).toBeLessThan(3);
      for (const ground of [color.background, band, color.neutral]) expect(contrastRatio(shared, ground)).toBeGreaterThanOrEqual(4.5);
      const own = paintColor(theme, onTableGround(toneTextPaint(theme, tone), { css: strong }, tone));
      expect(contrastRatio(own, strong)).toBeGreaterThanOrEqual(4.5);
      const text = geometry.scene.find((node): node is TextNode => node.t === 'text' && node.id === `cell:t:${tone}`)!;
      expect(paintColor(theme, text.ink)).toBe(own);
      expect(cellRule).toContain(`--bp-${tone}-text:${own}`);
    }
  }
});

// A named palette must not select white band ink against a light neutral background that the React grid paints.
it('matches React column-band ink to the painted neutral grounds with a named palette', () => {
  for (const [preset, color] of [
    ['standard', { background: '#FFFFFF', ink: '#1C1F24', neutral: '#EDEDEB' }],
    ['standard-dark', { background: '#171A1F', ink: '#F5F5F4', neutral: '#24272C' }],
  ] as const) {
    const theme = resolveTheme({ preset, overrides: { color, surface: { bandTint: 0.52 } } });
    for (const palette of [undefined, 'atlantic']) {
      const css = tableStylesheet(theme, undefined, false, false, false, 1, palette);
      for (const [variable, qualifier] of [['emphasis', ''], ['column-band-strong', '[data-bp-ground="emphasis"]']] as const) {
        const ground = css.match(new RegExp(`--bp-${variable}:([^;}]+)`))![1]!;
        const selector = `.bp-table-grid [data-bp-rowgroup="body"] [role="row"]${qualifier}:not([data-highlight-tone]):not([data-anchor])>[data-bp-band]`;
        const rule = css.split('\n').find(line => line.startsWith(`${selector}{--bp-ink:`));
        const ink = rule?.match(/--bp-ink:([^;}]+)/)?.[1] ?? theme.color.ink;
        expect(contrastRatio(ink, ground), `${preset} ${palette ?? 'default'} ${variable}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

// Alpha hex and percentage rgba grounds must keep tone text as readable as the same opaque ground.
it('checks table tone text on the composited colour of every accepted alpha form', () => {
  const base = resolveTheme('standard');
  const ink = (ground: string) => {
    const theme = { ...base, table: { ...base.table, grounds: { ...base.table?.grounds, total: ground } } };
    return paintColor(theme, toneTextPaint(theme, 'good'));
  };
  const opaque = ink('#cccccc');
  expect(contrastRatio(opaque, '#cccccc')).toBeGreaterThanOrEqual(4.5);
  for (const ground of ['#0003', '#00000033', 'rgba(0, 0, 0, 0.2)', 'rgb(0, 0, 0, 0.2)', 'rgba(0%, 0%, 0%, 20%)']) {
    expect(ink(ground), ground).toBe(opaque);
  }
  for (const ground of ['#0000', '#00000000', 'rgba(0, 0, 0, 0)', 'transparent']) {
    expect(ink(ground), ground).toBe(ink(base.color.background));
  }
});

// A collapsed last section must keep its heavy rule in the SVG, as the grid draws it.
it('draws the section rule under a collapsed last section', () => {
  const geometry = layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }],
    rows: [
      { id: 's1', label: 'Growth', role: 'section', children: [{ id: 'a', label: 'First', cells: { ac: 1 } }] },
      { id: 's2', label: 'Cost', role: 'section', children: [{ id: 'c', label: 'Cost per order', cells: { ac: 12 } }] },
    ],
  }, { size: { width: 360 }, expansion: { collapsed: ['s2'] } });
  expect(geometry.scene.some((node) => node.id === 'rule:section:s2')).toBe(true);
});

// A number in a status column printed the missing dash with no warning; it keeps the dash and warns.
it('warns about a number in a status cell', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Ad' }, { id: 's', kind: 'status', label: 'State' }],
    rows: [{ id: 'a', label: 'Ad A', cells: { s: 1 } }],
  };
  const { table, warnings } = resolveTable(data);
  expect(table.rows[0]!.cells.s!.state).not.toBe('value');
  expect(warnings.map((w) => w.code)).toContain('status-value-number');
});

// A number in a date column printed the missing dash with no warning, so the author never learned that the value was dropped.
it('warns about a number in a date cell, naming the row and the column', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Task' }, { id: 'due', kind: 'date', label: 'Due' }],
    rows: [{ id: 'a', label: 'Plan', cells: { due: 123 } }, { id: 'b', label: 'Build', cells: { due: { v: 456 } } }, { id: 'c', label: 'Ship', cells: { due: null } }],
  };
  const { table, warnings } = resolveTable(data);
  expect(table.rows[0]!.cells.due!.state).not.toBe('value');
  expect(warnings.filter((w) => w.code === 'date-value-number').map((w) => w.owner)).toEqual([{ rowId: 'a', colId: 'due' }, { rowId: 'b', colId: 'due' }]);
});

// Date examples must control the printed cells, and ambiguous numeric dates must warn once per column.
it('reads date examples and patterns and names the day-first reading once per column', () => {
  const formats = ['30.09.2026', '09/30/2026', 'September 2026', '2026', 'dd.MM.yyyy', '03/04/2026', '2026/03/04', 'Wed 30 Sep'];
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel' }, ...formats.map((format, index) => ({ id: `d${index}`, kind: 'date' as const, format }))],
    rows: ['a', 'b'].map(id => ({ id, label: id, cells: Object.fromEntries(formats.map((_, index) => [`d${index}`, '2026-09-30'])) })),
  };
  const { table, warnings } = resolveTable(data);
  const expected = ['30.09.2026', '09/30/2026', 'September 2026', '2026', '30.09.2026', '30/09/2026', '2026/09/30', 'Wed 30 Sep'];
  expect(formats.map((_, index) => table.rows[0]!.cells[`d${index}`]!.displayed)).toEqual(expected);
  expect(formats.map(format => interactionValueText({ raw: '2026-09-30', state: 'value', kind: 'date', format }))).toEqual(expected);
  const ambiguous = warnings.filter(warning => warning.code === 'date-format-ambiguous');
  expect(ambiguous).toEqual([expect.objectContaining({
    severity: 'warn', field: ['data', 'columns', 6, 'format'], owner: { colId: 'd5' },
    message: "Read '03/04/2026' as day/month/year, 3 April 2026.",
    suggest: expect.stringContaining('MM/dd/yyyy'),
  })]);
  expect(layout('table', data).warnings.filter(warning => warning.code === 'date-format-ambiguous')).toEqual(ambiguous);
});

// Whitespace-only status labels must stay accepted and draw as before while both surfaces receive a repair warning.
it('warns once per blank status label and offers its removal', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 's', kind: 'status', labels: { pending: '   ', done: '\t', 'on-track': ' On track ' } }],
    rows: [{ id: 'a', cells: { s: 'pending' } }, { id: 'b', cells: { s: { v: 'pending' } } }],
  });
  const resolved = resolveTable(data);
  expect(resolved.table.rows.map(row => row.cells.s!.displayed)).toEqual(['   ', '   ']);
  const warnings = resolved.warnings.filter(warning => warning.code === 'status-label-blank');
  expect(warnings.map(warning => ({ field: warning.field, fix: warning.fix }))).toEqual(['pending', 'done'].map(key => ({
    field: ['data', 'columns', 1, 'labels', key], fix: [{ op: 'remove', path: `/data/columns/1/labels/${key}` }],
  })));
  expect(layout('table', data).warnings.filter(warning => warning.code === 'status-label-blank')).toEqual(warnings);
});

// Changes of 4.96% and 5.04% both printed +5% but fell on two sides of a 5% materiality threshold, so they took two tones.
it('mutes a change by its printed figure at the materiality threshold', () => {
  const { table } = resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value' }, { id: 'p', kind: 'value' },
      { id: 'd', kind: 'computed', calc: { op: 'percentDelta', a: 'a', b: 'p' }, polarity: 'higherIsBetter', format: '+1%', materiality: { pct: 5 } }],
    rows: [104.96, 105.04, 104.4].map((a, i) => ({ id: `r${i}`, label: `Store ${i}`, cells: { a, p: 100 } })),
  });
  expect(table.rows.map((row) => [row.cells.d!.displayed, row.cells.d!.tone])).toEqual([['+5%', 'good'], ['+5%', 'good'], ['+4%', 'neutral']]);
});

// Under tones: 'fill' an inline line of one tone sits on its parent's fill of another tone; its text read under 4.5:1 there.
it('prints tone text at 4.5:1 on every tone fill under tones fill', () => {
  for (const [name, preset] of Object.entries(themes)) {
    const theme = { ...preset, table: { ...preset.table, tones: 'fill' as const } };
    const grounds = cellGrounds(theme);
    for (const tone of ['good', 'bad', 'warn'] as const) for (const fill of ['good', 'goodStrong', 'warn', 'bad'] as const) {
      expect(contrastRatio(paintColor(theme, toneTextPaint(theme, tone)), grounds[fill]), `${name} ${tone} on ${fill}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

// A custom table head ink of #DDDDDD on white drew nearly invisible heads with no finding, while ink itself is held to 4.5:1.
it('holds a custom table head ink to the ink contrast floor', () => {
  const spec = (head: string) => ({
    type: 'table',
    data: { columns: [{ id: 'label', kind: 'rowLabel', label: 'Store' }, { id: 'v', kind: 'value', label: 'Sales' }], rows: [{ id: 'a', label: 'North', cells: { v: 12 } }] },
    theme: { preset: 'standard', overrides: { table: { inks: { head: head } } } },
  });
  const pale = render({ spec: spec('#DDDDDD') }).body as { ok: boolean; errors?: { code: string; message: string }[] };
  expect(pale.ok).toBe(false);
  expect(pale.errors?.map((error) => error.code)).toEqual(['contrast-ink']);
  expect((render({ spec: spec('#333333') }).body as { ok: boolean }).ok).toBe(true);
  // An operator without its own ink paints in the secondary ink, so a pale secondary ink is refused there too.
  const operators = (ink: Record<string, string>) => render({ spec: {
    type: 'table',
    data: { columns: [{ id: 'label', kind: 'rowLabel', label: 'Line' }, { id: 'v', kind: 'value', label: 'Amount' }], rows: [{ id: 'a', label: 'Revenue', cells: { v: 12 } }, { id: 'b', label: 'Cost', operator: '−', cells: { v: 4 } }] },
    options: { signs: 'operators' },
    theme: { preset: 'standard', overrides: { table: { inks: ink } } },
  } }).body as { ok: boolean; errors?: { code: string }[] };
  expect(operators({ secondary: '#DDDDDD' }).errors?.map((error) => error.code)).toEqual(['contrast-ink-muted']);
  // A figure ink used only on a dark total ground is decided against that ground, not the page.
  const total = render({ spec: {
    type: 'table',
    data: { columns: [{ id: 'label', kind: 'rowLabel', label: 'Line' }, { id: 'v', kind: 'value', label: 'Amount' }], rows: [{ id: 't', label: 'Total', role: 'total', cells: { v: 12 } }] },
    theme: { preset: 'standard', overrides: { table: { grounds: { total: '#222222' }, inks: { figure: '#FFFFFF' } } } },
  } }).body as { ok: boolean };
  expect(total.ok).toBe(true);
});

// Two heat lanes capped at 500 and 200 looked comparable, and nothing said that each column shades on its own scale.
it('notes per-column shading for heat lanes with different caps, not for one shared cap', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value' }, { id: 'b', kind: 'value' }],
    rows: [{ id: 'n', label: 'North', cells: { a: 120, b: -80 } }, { id: 's', label: 'South', cells: { a: -40, b: 60 } }],
  };
  const note = 'Shading compares values within each column, not across columns.';
  const footnotes = (caps: number[]) => resolveTable(data, {
    encodings: { a: { type: 'heat', cap: { abs: caps[0]! } }, b: { type: 'heat', cap: { abs: caps[1]! } } },
  } as never).table.footnotes;
  expect(footnotes([500, 200])).toContain(note);
  expect(footnotes([500, 500])).not.toContain(note);
});

// The heavy section rule drew where the theme asks for no line: the close under closeRule 'none', above a result under resultRule 'none'.
it('draws no heavy section rule where the theme rules are none', () => {
  const data = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
    rows: [
      { id: 's1', kind: 'section', label: 'Revenue' }, { id: 'a', label: 'Product', cells: { v: 120 } },
      { id: 's2', kind: 'section', label: 'Result' }, { id: 'r', label: 'Net', kind: 'result', cells: { v: 120 } },
      { id: 's3', kind: 'section', label: 'Later' },
    ],
  };
  const rules = (overrides: object) => layout('table', data, { theme: { preset: 'boardroom', overrides: { table: overrides } } })
    .scene.filter((node) => node.id.startsWith('rule:section:')).map((node) => node.id);
  expect(rules({})).toEqual(['rule:section:s1', 'rule:section:s2', 'rule:section:s3']);
  expect(rules({ closeRule: 'none', resultRule: 'none' })).toEqual(['rule:section:s1']);
});

// A status label wider than an authored column width drew over its neighbours with no warning.
it('cuts a status label at its authored column width and warns', () => {
  for (const mark of ['square', undefined]) {
    const geometry = layout('table', {
      columns: [{ id: 'l', kind: 'rowLabel' }, { id: 's', kind: 'status', width: 70, ...(mark ? { mark } : {}), labels: { 'at-risk': 'Learning limited' } }, { id: 'v', kind: 'value' }],
      rows: [{ id: 'a', label: 'Lookalike', cells: { s: 'at-risk', v: 900 } }],
    });
    const label = geometry.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:a:s')!;
    expect(label.lines.join(''), String(mark)).toMatch(/…$/);
    expect(label.title).toBe('Learning limited');
    expect(geometry.warnings.map((w) => w.code), String(mark)).toContain('table-column-clipped');
  }
});

// A row calc that reads the previous period printed the dash in every cell, with no warning, when no columnGroup ordered the periods.
it('warns when a previous-period calc has no column group to read', () => {
  const data = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'jan', kind: 'value' }, { id: 'feb', kind: 'value' }],
    rows: [{ id: 'rev', cells: { jan: { v: 100, tone: 'good', strong: true }, feb: { v: 110, tone: 'good' } }, children: [
      { id: 'mom', relation: 'displayOnly', inline: true, calc: { op: 'percentDelta', a: { row: 'rev' }, b: { row: 'rev', previous: true } } },
    ] }],
  } as TableData;
  expect(resolveTable(data).warnings.filter(warning => warning.code === 'calc-previous-ungrouped').map(warning => warning.owner)).toEqual([{ rowId: 'mom' }]);
  const grouped = resolveTable({ ...data, columnGroups: [{ id: 'm', label: 'Months', columns: ['jan', 'feb'] }] });
  expect(grouped.warnings.some(warning => warning.code === 'calc-previous-ungrouped')).toBe(false);
  // Default number rule: a percent change row is a signed change set, before "10.0%".
  expect(grouped.table.rows.find(row => row.id === 'mom')!.cells.feb!.displayed).toBe('+10%');
  // A group over the label column and one month gives no value column a predecessor, so it still warns.
  const unrelated = resolveTable({ ...data, columnGroups: [{ id: 'x', label: 'X', columns: ['l', 'jan'] }] });
  expect(unrelated.warnings.some(warning => warning.code === 'calc-previous-ungrouped')).toBe(true);
  // A value column after a ratio column reads the ratio as its previous member, so no warning.
  const afterRatio = resolveTable({ ...data, columns: [...data.columns, { id: 'r', kind: 'computed', calc: { op: 'div', a: { ref: 'feb' }, b: { ref: 'jan' } } }, { id: 'mar', kind: 'value' }], columnGroups: [{ id: 'x', label: 'X', columns: ['r', 'mar'] }] } as TableData);
  expect(afterRatio.warnings.some(warning => warning.code === 'calc-previous-ungrouped')).toBe(false);
});

// A table squeezed across by the compact retry also lost the air above its section labels, though its height was open.
it('keeps the air above a section label when only the width is tight', () => {
  const months = Array.from({ length: 12 }, (_, i) => `m${i}`);
  const section = (id: string, members: string[]) => ({ id, label: id.toUpperCase(), role: 'section', children: members.map((m, i) => ({ id: m, label: m, cells: Object.fromEntries(months.map((c, j) => [c, 1_234_567 + i * 1000 + j])) })) });
  const data = { columns: [{ id: 'label', kind: 'rowLabel', label: 'KPI' }, ...months.map((id) => ({ id, kind: 'value', label: id, format: '1,234' }))],
    rows: [section('sales', ['revenue', 'orders']), section('ads', ['spend', 'clicks'])] };
  const geometry = layout('table', data, { size: { width: 800 } });
  expect(geometry.warnings.map((w) => w.code)).toContain('table-tight-spacing');
  const h = (id: string) => (geometry.marks as unknown as TableMarks).rows.find((row) => row.id === id)!.h;
  // The second section opens a new block with a body line box of air; the first under the head takes a quarter.
  expect(h('ads')).toBeGreaterThan(h('sales'));
});

// A retained table executor kept the section air of the first height policy it saw, so the bytes depended on what was drawn before.
it('draws a sectioned table the same at a pinned and an open height in either order', () => {
  const fixture = getFixtures('dimswitch').find((candidate) => candidate.id === 'statement')!;
  const draw = (data: unknown, size: object) => JSON.stringify(layout('dimswitch', data, { ...fixture.options, size }).scene);
  const open = { width: 400 }, pinned = { width: 400, height: 900 };
  const fresh = [draw(structuredClone(fixture.data), open), draw(structuredClone(fixture.data), pinned)];
  const first = structuredClone(fixture.data), second = structuredClone(fixture.data);
  expect([draw(first, open), draw(first, pinned)]).toEqual(fresh);
  expect([draw(second, pinned), draw(second, open)]).toEqual([fresh[1], fresh[0]]);
});

// A status group wider than its authored track overlapped its neighbours, and a cut label kept its full text only in the SVG title.
it('fits a status group into a narrow track and names cut labels in the notes list', () => {
  const columns = (width: number) => [
    { id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' },
    { id: 's', kind: 'status', width, labels: { 'on-track': 'Active', 'at-risk': 'Learning limited' } },
  ];
  const rows = [{ id: 'a', label: 'Alpha', cells: { v: 1, s: 'on-track' } }, { id: 'b', label: 'Beta', cells: { v: 2, s: 'at-risk' } }];
  for (const [width, note] of [[20, 's: Alpha = Active; Beta = Learning limited'], [64, 's: A… = Active; L… = Learning limited']] as const) {
    const geometry = layout('table', { columns: columns(width), rows }, { size: { width: 480, height: 160 } });
    const track = (geometry.marks as { columns: { id: string; x: number; w: number }[] }).columns.find(column => column.id === 's')!;
    const chips = geometry.scene.filter((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableChip');
    for (const chip of chips) expect(chip.rect.x >= track.x && chip.rect.x + chip.rect.w <= track.x + track.w, `${width}`).toBe(true);
    // The narrower track cuts its heading too; retain that name without repeating the status note.
    expect(geometry.frame.noteList?.filter(entry => entry.kind === 'disclosure').map(entry => entry.text))
      .toEqual([note]);
  }
  // Under the cut floor a short label that fits the track without the cell padding still prints whole.
  const short = layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width: 40, labels: { 'on-track': 'OK', pending: 'Hold', 'at-risk': 'Late', 'off-track': 'No' } }],
    rows: ['on-track', 'pending', 'at-risk', 'off-track'].map((s, i) => ({ id: `r${i}`, label: `R${i}`, cells: { v: i, s } })),
  }, { size: { width: 480, height: 200 } });
  const printed = short.scene.filter((node): node is TextNode => node.t === 'text' && node.part === 'tableCell' && node.owner.colId === 's').map(node => node.lines[0]);
  expect(printed).toEqual(['OK', 'Late', 'No']);
  expect(short.frame.noteList?.filter(entry => entry.kind === 'disclosure').map(entry => entry.text)).toEqual(['s: R1 = Hold']);
  // A note that named only the first rows of a squared label left the others with no status a reader can find.
  const many = layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width: 20, labels: { 'at-risk': 'Learning limited' } }],
    rows: [0, 1, 2, 3, 4].map((i) => ({ id: `r${i}`, label: `R${i}`, cells: { v: i, s: 'at-risk' } })),
  }, { size: { width: 480, height: 240 } });
  expect(many.frame.noteList?.filter(entry => entry.kind === 'disclosure').map(entry => entry.text))
    .toEqual(['s: R0, R1, R2, R3, R4 = Learning limited']);
  // A label that fits whole but starts with "…" is not a tail-only cut and prints.
  const lead = layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width: 100, labels: { pending: '…held' } }],
    rows: [{ id: 'a', label: 'Alpha', cells: { v: 1, s: 'pending' } }],
  }, { size: { width: 480, height: 160 } });
  expect(lead.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:a:s')?.lines[0]).toBe('…held');
  // Such a label too wide for its column drew the square alone: its own "…" read as the cutter's.
  const leadCut = layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width: 80, labels: { pending: '…held by budget' } }],
    rows: [{ id: 'a', label: 'Alpha', cells: { v: 1, s: 'pending' } }],
  }, { size: { width: 480, height: 160 } });
  expect(leadCut.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:a:s')?.lines[0]).toMatch(/^…\p{L}+…$/u);
});

// A dark authored total ground on a light page printed the row label and figures in the page ink at about 1.2:1,
// and a repaint from a light to a dark theme kept the light page's choice for a light ground.
it('prints every text on a ground across the page lightness at 4.5:1, after a repaint too', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'pl', kind: 'value' }, { id: 'd', kind: 'computed', calc: { op: 'percentDelta', a: 'ac', b: 'pl' }, polarity: 'higherIsBetter', format: '+1.1%' }],
    rows: [{ id: 't', label: 'Group', role: 'total', cells: { ac: 128, pl: 121 } }, { id: 'a', label: 'North', cells: { ac: 70, pl: 60 } }],
  };
  const texts = (geometry: { scene: SceneNode[] }, theme: ReturnType<typeof resolveTheme>, ground: string) => geometry.scene
    .filter((node): node is TextNode => node.t === 'text' && node.owner?.rowId === 't' && node.lines.join('') !== '')
    .map((node) => contrastRatio(paintColor(theme, node.ink), ground));
  const request = (preset: string, total: string, options: object = {}) => resolveChartRequest({ type: 'table', data, options, theme: { preset, overrides: { table: { grounds: { total } } } } } as never);
  // A heat lane leaves the total bare, so its figure stands on the row's ground too.
  const dark = layoutResolvedRequest(request('boardroom', '#1F2A44', { encodings: { ac: 'heat' } }));
  expect(Math.min(...texts(requireGeometry(dark), resolveTheme('boardroom'), '#1F2A44'))).toBeGreaterThanOrEqual(4.5);
  const light = requireGeometry(layoutResolvedRequest(request('standard', '#eeeeee')));
  const target = request('standard-dark', '#eeeeee');
  const repainted = repaintGeometry(light, target.theme, {});
  expect(Math.min(...texts(repainted, target.theme, '#eeeeee'))).toBeGreaterThanOrEqual(4.5);
  // A banded column draws its band over the dark total; its figures printed white on that light band (1.28:1).
  const band = getFixtures('table').find((fixture) => fixture.id === 'column-band')!;
  const banded = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'table', data: band.data, options: band.options, theme: { preset: 'standard', overrides: { table: { grounds: { total: '#1F2A44' } } } } } as never)));
  const standard = resolveTheme('standard');
  const bandFill = banded.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableColumnBand' && node.owner?.rowId === 'total')!;
  const bandedText = banded.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:total:ytdAc')!;
  expect(contrastRatio(paintColor(standard, bandedText.ink), paintColor(standard, bandFill.fill!))).toBeGreaterThanOrEqual(4.5);
  // A highlight washes over the dark total; its text printed white on that light wash (1.10:1).
  const washed = requireGeometry(layoutResolvedRequest(request('standard', '#111111', { highlight: ['t'] })));
  const wash = washed.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableRowTint')!;
  expect(Math.min(...texts(washed, standard, paintColor(standard, wash.fill!)))).toBeGreaterThanOrEqual(4.5);
  // A repaint replaces the ground-text warnings it re-decides; it kept a stale one beside the new.
  const stale = { ...light, warnings: [...light.warnings, { code: 'table-tone-text-unreadable', severity: 'warn' as const, message: 'stale' }] };
  expect(repaintGeometry(stale, target.theme, {}).warnings.map((warning) => warning.code)).not.toContain('table-tone-text-unreadable');
});

// Two status labels cut to one text ("L… = Learning, L… = Learning limited") left the reader unable to tell the marks apart,
// and a square drawn alone lost the cell's data-bp-state.
it('keeps the status cuts of one column distinct and states a square drawn alone', () => {
  const geometry = (width: number) => layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width, labels: { 'on-track': 'Learning', 'at-risk': 'Learning limited' } }],
    rows: [{ id: 'a', label: 'Alpha', cells: { v: 1, s: 'on-track' } }, { id: 'b', label: 'Beta', cells: { v: 2, s: 'at-risk' } }],
  }, { size: { width: 480, height: 160 } });
  const notes = (width: number) => geometry(width).frame.noteList?.filter(entry => entry.kind === 'disclosure').map(entry => entry.text);
  expect(notes(64)).toEqual(['s: L… = Learning; Beta = Learning limited']);
  expect(notes(100)).toEqual(['s: L…limited = Learning limited']);
  const square = geometry(64).scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableChip' && node.owner.rowId === 'b')!;
  expect(square.display?.state).toBe('Learning limited');
  // The cuts read every row of the column, so expanding a parent does not change a visible cut.
  const cut = (expanded: boolean) => layout('table', {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }, { id: 's', kind: 'status', width: 100, labels: { 'at-risk': 'Learning limited', 'off-track': 'Learning paused' } }],
    rows: [{ id: 'a', label: 'Alpha', cells: { v: 1, s: 'at-risk' }, children: [{ id: 'c', label: 'Child', cells: { v: 1, s: 'off-track' } }] }],
  }, { size: { width: 480, height: 160 }, expansion: expanded ? { depth: 'all' } : { depth: 0 } }).scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:a:s')!.lines[0];
  expect(cut(false)).toBe(cut(true));
});

// A column-count threshold must not remove cell padding while the frame has room for all columns.
it('keeps cell padding in a wide table with free frame space', () => {
  const columns: TableData['columns'] = [{ id: 'label', kind: 'rowLabel', label: 'Item' },
    ...Array.from({ length: 25 }, (_, index) => ({ id: `v${index}`, kind: 'value' as const, label: `${index + 1}`, format: '1,234' }))];
  const data: TableData = { columns, rows: [{ id: 'north', label: 'North',
    cells: Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`v${index}`, 1234])) }] };
  const geometry = layout('table', data, { size: { width: 3000 }, frameFill: 'none' });
  const track = (geometry.marks as { columns: { id: string; x: number; w: number }[] }).columns.find(column => column.id === 'v0')!;
  const text = geometry.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'cell:north:v0')!;
  expect(track.x + track.w - text.x).toBe(12);
});

// A narrow frame must not silently undercut an authored label width.
it('warns before narrowing authored tracks and gives a size that keeps them', () => {
  const data: TableData = { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item', width: 360 },
    { id: 'value', kind: 'value', label: 'Value', width: 90 }],
    rows: [{ id: 'north', label: 'North division', cells: { value: 1234 } }] };
  const geometry = layout('table', data, { size: { width: 375 }, margin: { left: 0, right: 0, top: 0, bottom: 0 } });
  expect((geometry.marks as { columns: { w: number }[] }).columns.map(column => column.w)).toEqual([285, 90]);
  const warnings = geometry.warnings.filter(warning => warning.code === 'table-overflow');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ severity: 'warn', fix: [{ op: 'add', path: '/options/size', value: { width: 450 } }] });
  const fixed = layout('table', data, { size: { width: 450 }, margin: { left: 0, right: 0, top: 0, bottom: 0 } });
  expect((fixed.marks as { columns: { w: number }[] }).columns.map(column => column.w)).toEqual([360, 90]);
  expect(fixed.warnings.some(warning => warning.code === 'table-overflow')).toBe(false);
  expect(geometry.sizing?.naturalWidth).toBe(fixed.sizing?.naturalWidth);
  const fixture = getFixtures('table').find(item => item.id === 'contribution-margin-statement')!;
  const narrow = layout('table', fixture.data, { ...fixture.options, size: { width: 320 } });
  const repair = narrow.warnings.find(warning => warning.code === 'table-overflow')!.fix![0];
  if (repair?.op !== 'add') throw new Error('Expected a size patch.');
  expect(repair.value).not.toHaveProperty('height');
  const repaired = layout('table', fixture.data, { ...fixture.options, size: repair.value });
  expect(repaired.warnings.some(warning => warning.severity === 'error')).toBe(false);
  expect(repaired.warnings.some(warning => warning.code === 'table-overflow')).toBe(false);
  expect((repaired.marks as { columns: { w: number }[] }).columns.map(column => column.w)).toEqual([260, 100, 100]);
});

// A known width failure must not offer wrapping; an undecided render keeps the existing advice.
it('omits impossible wrap advice and keeps it when the width check cannot decide', async () => {
  const data: TableData = { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item' }, { id: 'text', kind: 'text', label: 'Explanation' }, { id: 'v', kind: 'value', label: 'Value' }],
    rows: [{ id: 'r', label: 'North', cells: { text: 'This explanation contains several words that should fit on separate lines at a narrow width', v: 123456789 } }] };
  const draw = (width: number, wrap = false) => layoutResolvedRequest(resolveChartRequest({ type: 'table', data: { ...data, columns: data.columns.map(c => c.kind === 'text' ? { ...c, wrap } : c) }, options: { size: { width }, belowMinimum: 'refuse' } }));
  expect(draw(240).warnings.find(w => w.code === 'size-below-floor')?.suggest).not.toContain('Or set wrap: true');
  expect(draw(320).warnings.find(w => w.code === 'size-below-floor')?.suggest).toContain('Or set wrap: true');
  expect(draw(320, true).refused).not.toBe(true);
  const { measureResolvedRequest } = await import('../src/core/request');
  for (const width of [240, 320]) {
    const measured = measureResolvedRequest(resolveChartRequest({ type: 'table', data, options: { size: { width }, belowMinimum: 'refuse' } }));
    expect(measured.warnings.find(w => w.code === 'size-below-floor')?.suggest?.includes('Or set wrap: true')).toBe(width === 320);
  }
  // Width alone cannot settle the fixed height; measure can check the wrapped rows.
  const shortRequest = resolveChartRequest({ type: 'table', data, options: { size: { width: 320, height: 80 }, belowMinimum: 'refuse' } });
  expect(layoutResolvedRequest(shortRequest).warnings.find(w => w.code === 'size-below-floor')?.suggest).toContain('Or set wrap: true');
  expect(measureResolvedRequest(shortRequest).warnings.find(w => w.code === 'size-below-floor')?.suggest).not.toContain('Or set wrap: true');
  const { render } = await import('../src/cli/render');
  const { callTool } = await import('../src/mcp/server');
  for (const wrap of [false, true]) {
    const args = { spec: { type: 'table', data: { ...data, columns: data.columns.map(c => c.kind === 'text' ? { ...c, wrap } : c) }, options: { size: { width: 320 }, belowMinimum: 'refuse' } }, return: ['svg'] };
    const cli = render(args).body as { errors?: unknown; svg?: string };
    const mcp = callTool('boardplot_render', args).structuredContent as typeof cli;
    expect(JSON.stringify(mcp.errors)).toBe(JSON.stringify(cli.errors));
    expect(mcp.svg).toBe(cli.svg);
    if (wrap) expect(cli.svg).toContain('<svg');
  }
});

// Mid-tone heat bands must keep their figures and note lines readable after a paint-only theme change.
it('reads figures and notes on a heat band in the active theme', () => {
  const data = { columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value', noteLine: true }], rows: [0, 1, 2, 3, 4].map(i => ({ id: `r${i}`, label: `Group ${i}`, cells: { v: { v: 10 + i, note: 'Estimate' } } })) };
  const options = { encodings: { v: { type: 'heat', steps: 5 } }, size: { width: 480 } };
  const source = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options, theme: 'standard' } as never)));
  const dark = resolveTheme('standard-dark');
  const painted = repaintGeometry(source, dark, {});
  const fresh = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options, theme: 'standard-dark' } as never)));
  for (const geometry of [painted, fresh]) {
    const ground = geometry.scene.find(n => n.t === 'rect' && n.owner?.rowId === 'r3' && n.part === 'tableHeat')! as Extract<SceneNode, { t: 'rect' }>;
    const texts = geometry.scene.filter((n): n is TextNode => n.t === 'text' && n.owner?.rowId === 'r3' && n.owner?.colId === 'v');
    expect(texts.length).toBeGreaterThanOrEqual(2);
    for (const text of texts) expect(contrastRatio(paintColor(dark, text.ink), paintColor(dark, ground.fill!)), text.id).toBeGreaterThanOrEqual(4.5);
  }
});

// A tone ground must not retain failing page ink or a failing inline-change ink on a mid-tone fill.
it('reads all text on a tone fill before and after repainting', () => {
  const data = { columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }], rows: [{ id: 'regular', label: 'North', cells: { v: { v: 60, tone: 'good' } }, children: [{ id: 'change', label: 'Change', inline: true, relation: 'displayOnly', cells: { v: { v: 12, tone: 'bad' } } }] }] };
  const theme = { preset: 'standard', overrides: { table: { tones: 'fill', grounds: { good: '#777777' } } } };
  const source = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options: { size: { width: 480 } }, theme } as never)));
  for (const preset of ['standard', 'standard-dark']) {
    const target = resolveTheme({ ...theme, preset } as never);
    const painted = repaintGeometry(source, target, {});
    const texts = painted.scene.filter((n): n is TextNode => n.t === 'text' && n.owner?.rowId === 'regular' && n.owner?.colId === 'v');
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(contrastRatio(paintColor(target, text.ink), '#777777'), text.id).toBeGreaterThanOrEqual(4.5);
  }
});

// A polarity badge in a two-line cell must sit behind its figure, clear of its change line.
it('centres a polarity badge on its figure line', () => {
  const geometry = layout('table', { columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }], rows: [{ id: 'regular', label: 'North', cells: { v: { v: 60, tone: 'good' } }, children: [{ id: 'change', label: 'Change', inline: true, relation: 'displayOnly', cells: { v: 12 } }] }] }, { encodings: { v: 'polarityBadge' }, size: { width: 480 } });
  const badge = geometry.scene.find(n => n.id === 'badge:regular:v')! as Extract<SceneNode, { t: 'rect' }>;
  const figure = geometry.scene.find(n => n.id === 'cell:regular:v')! as TextNode;
  expect(Math.abs(badge.rect.y + badge.rect.h / 2 - (figure.y + figure.font.size * 1.2 / 2))).toBeLessThanOrEqual(0.5);
});

// A page-side total ground that needs its own muted ink must not overrule an authored figure ink that reads on it.
it('keeps a readable authored figure ink on a page-side total ground in React', () => {
  const theme = resolveTheme({ preset: 'standard', overrides: { table: { grounds: { total: '#dddddd' }, inks: { figure: '#990000' } } } } as never);
  const totalRules = tableStylesheet(theme).split('\n').filter(rule => rule.includes('[data-role="total"]') && rule.includes('[role="gridcell"]'));
  expect(totalRules.length).toBeGreaterThan(0);
  expect(totalRules.some(rule => rule.endsWith('{color:var(--bp-ink)}'))).toBe(false);
  expect(totalRules.some(rule => rule.endsWith('{color:#990000}'))).toBe(true);
});

// The group rule under "MONTH-TO-DATE · Jul 1–15" covered the heading text only: it stopped before YOY and started inside PRIOR YEAR.
it("rules every column of a column group under groupRule 'span'", () => {
  const fixture = getFixtures('table').find((f) => f.id === 'management-report-compact')!;
  const scene = layout('table', fixture.data, { ...fixture.options, groupRule: 'span' }).scene;
  const rule = scene.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.id === 'group-rule:g-mtd')!;
  const yoyHead = scene.find((node): node is TextNode => node.t === 'text' && node.id === 'header:mtdYoY')!;
  expect(Math.abs(rule.x2 - yoyHead.x)).toBeLessThanOrEqual(1);
  // A group that lists its columns right to left still rules from its first drawn column to its last.
  const reversed = layout('table', {
    columnGroups: [{ id: 'g', label: 'Actual', columns: ['b', 'a'] }, { id: 'h', label: 'Plan', columns: ['c'] }],
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value', label: 'A' }, { id: 'b', kind: 'value', label: 'B' }, { id: 'c', kind: 'value', label: 'C' }],
    rows: [{ id: 'r', label: 'Revenue', cells: { a: 1, b: 2, c: 3 } }],
  }, { size: { width: 600, height: 300 }, groupRule: 'span' }).scene;
  const span = reversed.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.id === 'group-rule:g')!;
  const heads = ['a', 'b'].map((id) => reversed.find((node): node is TextNode => node.t === 'text' && node.id === `header:${id}`)!);
  expect(span.x1).toBeLessThan(heads[0]!.x);
  expect(span.x2).toBeGreaterThanOrEqual(heads[1]!.x - 1);
});

// 0.52.0 started every group heading at its group's first column by default; the default is a centred heading again.
it('centres a group heading over its columns by default, on the SVG and in React', () => {
  const scene = layout('table', {
    columnGroups: [{ id: 'g', label: 'Actual', columns: ['a', 'b'] }, { id: 'h', label: 'Plan', columns: ['c'] }],
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value', label: 'A' }, { id: 'b', kind: 'value', label: 'B' }, { id: 'c', kind: 'value', label: 'C' }],
    rows: [{ id: 'r', label: 'Revenue', cells: { a: 1, b: 2, c: 3 } }],
  }, { size: { width: 600, height: 300 } }).scene;
  const heading = scene.find((node): node is TextNode => node.t === 'text' && node.id === 'group:g')!;
  const rule = scene.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.id === 'group-rule:g')!;
  expect(heading.align).toBe('middle');
  expect(Math.abs(heading.x - (rule.x1 + rule.x2) / 2)).toBeLessThanOrEqual(1);
  // React: a group cell centres its heading unless 'left' is set or the group is wider than the scroll box.
  const css = tableStylesheet(resolveTheme());
  expect(css).toContain('.bp-groups>*{padding-bottom:.2em;align-items:safe center;');
  expect(css).toContain('.bp-table-grid:not([data-bp-group-align]) [data-bp-rowgroup="head"] .bp-groups>[data-bp-group-wide],.bp-table-grid[data-bp-group-align="left"] [data-bp-rowgroup="head"] .bp-groups>*{align-items:flex-start}');
});

// A heading wider than its fixed-width columns ran past the block divider with no warning, while the frame had free width.
it('gives a group heading over fixed columns free frame width, and warns where none is left', () => {
  const data = {
    columnGroups: [{ id: 'g', label: 'Rolling twelve months to date', columns: ['a', 'b'] }, { id: 'h', label: 'Plan', columns: ['c'] }],
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'a', kind: 'value', label: 'A', width: 40 }, { id: 'b', kind: 'value', label: 'B', width: 40 },
      { id: 'c', kind: 'value', label: 'C', width: 60 }],
    rows: [{ id: 'r', label: 'Row', cells: { a: 1, b: 2, c: 3 } }],
  };
  const wide = layout('table', data, { size: { width: 900, height: 300 } });
  expect(wide.warnings.map((w) => w.code)).not.toContain('table-group-heading-overflow');
  const rule = wide.scene.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.id === 'group-rule:g')!;
  const heading = wide.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'group:g')!;
  expect(rule.x2 - rule.x1).toBeGreaterThanOrEqual(defaultMeasurer(heading.lines[0]!, heading.font).width - 1);
  const narrow = layout('table', data, { size: { width: 240, height: 300 } });
  expect(narrow.warnings.map((w) => w.code)).toContain('table-group-heading-overflow');
});

// A heading too wide for its full frame wraps inside its block, so a warning that it runs past the block would be false.
it('wraps a group heading inside its block and does not warn that it runs past', () => {
  const fixture = getFixtures('table').find((f) => f.id === 'cohort-heat-blocks')!;
  const result = layout('table', fixture.data, fixture.options);
  expect(result.warnings.map((w) => w.code)).not.toContain('table-group-heading-overflow');
  const rule = result.scene.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.id === 'group-rule:revenue')!;
  const note = result.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'group-note:revenue')!;
  expect(note.lines).toEqual(['$ cumulative']);
  expect(note.x + defaultMeasurer(note.lines[0]!, note.font).width / 2).toBeLessThanOrEqual(rule.x2);
});

// A pinned narrow label width cut "South" to "So…" in the SVG and the React grid; the track now grows to whole labels and gives the growth back to a narrow frame.
it('grows an authored row-label width to whole labels and still draws where the authored width drew', async () => {
  const data: TableData = { columns: [{ id: 'label', kind: 'rowLabel', label: 'Key', width: 52 }, ...['A', 'B', 'C', 'D'].map(id => ({ id, kind: 'value' as const, label: id, width: 64 }))],
    rows: ['South', 'North America'].map((label, i) => ({ id: `r${i}`, label, cells: { A: 12, B: 24, C: 36, D: 48 } })) };
  const { render } = await import('../src/cli/render');
  const svg = (width: number) => (render({ spec: { type: 'table', data, options: { size: { width } } }, return: ['svg'] }).body as { svg?: string }).svg ?? '';
  for (const width of [320, 480]) {
    expect(svg(width)).toMatch(/data-id="cell:r0:label"[^>]*>(<title>[^<]*<\/title>)?<tspan[^>]*>South<\/tspan>/);
    expect(svg(width)).toMatch(/data-id="cell:r1:label"[^>]*>(<title>[^<]*<\/title>)?<tspan[^>]*>North( America)?<\/tspan>/);
  }
  const warnings = layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options: { size: { width: 480 } } })).warnings;
  expect(warnings.find(w => w.code === 'table-column-widened')?.detail).toMatchObject({ width: 52 });
});

// The compact fallback must not give a theme with no head air the least air of 7 px, or refuse a table that draws at 192 px.
it('never gives a theme with less head air more in the compact fallback', () => {
  const geometry = layout('table', {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', label: 'Value' }],
    rows: [{ id: 's', label: 'Section', role: 'section' }, ...Array.from({ length: 9 }, (_, i) => ({ id: `r${i}`, label: `Item ${i}`, cells: { v: i + 1 } }))],
  }, {
    size: { width: 600, height: 195 }, margin: { top: 0, bottom: 0, left: 12, right: 12 },
    theme: { preset: 'standard', overrides: { table: { headPad: { top: 0, bottom: 0 }, rows: { pad: 0 } } } },
  });
  expect(geometry.refused).not.toBe(true);
  expect(geometry.warnings.map(w => w.code)).not.toContain('size-below-floor');
});

// `table.inks.head` was documented, but no table-family head read it, on the SVG or in the React grid.
it('paints every table-family column head in table.inks.head, on the SVG and in React', () => {
  const head = '#AA0000';
  const cases = [['table', 'management-report-compact'], ['cohort', 'retention-pure-exhibit'], ['bartable', 'impact-two-panels'], ['status', 'central-bank-decisions'], ['heatmap', 'harvey-quarter-steps']] as const;
  for (const [type, id] of cases) {
    const fixture = getFixtures(type).find((f) => f.id === id)!;
    const spec = { type, data: fixture.data, options: { ...fixture.options, theme: { preset: 'boardroom', overrides: { table: { inks: { head } } } } } };
    const svg = (render({ spec, return: ['svg'] }).body as { svg: string }).svg;
    expect(svg, type).toContain(`fill="${head}"`);
    expect((render({ spec, return: ['svg'] }).body as { svg: string }).svg, type).toBe(svg);
  }
  const groups = layout('table', getFixtures('table').find((f) => f.id === 'management-report-compact')!.data, { theme: { preset: 'boardroom', overrides: { table: { inks: { head } } } } }).scene;
  expect(groups.find((node): node is TextNode => node.t === 'text' && node.id === 'group:g-mtd')!.ink).toMatchObject({ theme: { kind: 'table-ink', role: 'head' } });
  const css = tableStylesheet(resolveTheme({ preset: 'boardroom', overrides: { table: { inks: { head } } } })).split('\n');
  const base = css.findIndex((rule) => rule.startsWith('.bp-table-grid [data-bp-rowgroup="head"] [role="row"]>*{'));
  const themed = css.findIndex((rule) => rule === `.bp-table-grid [data-bp-rowgroup="head"] .bp-columns>*,.bp-table-grid [data-bp-rowgroup="head"] .bp-groups>*{color:${head}}`);
  expect(themed).toBeGreaterThan(base);
  expect(base).toBeGreaterThanOrEqual(0);
});

// A transparent total ground once beat the pinned cell's page ground, so scrolled numbers showed through the Total label on a phone.
it('a pinned cell in a groundless total row keeps the page under it', () => {
  const css = tableStylesheet(resolveTheme('boardroom')).split('\n');
  const clear = css.findIndex((rule) => rule.includes('[data-role="total"]') && rule.endsWith('>*{background:transparent}'));
  const pinned = css.findIndex((rule) => rule.includes('[data-role="total"]') && rule.includes('>[data-bp-pin]{background:linear-gradient(var(--bp-row-ground),var(--bp-row-ground)),var(--bp-background)}'));
  expect(clear).toBeGreaterThanOrEqual(0);
  expect(pinned).toBeGreaterThan(clear);
});

// A head or a row label took its unit from the column or the row and ignored a cell's own format: "$" stood over euro cells.
it('leaves the unit in the cells when a cell format names another one', () => {
  const columns: TableData['columns'] = [{ id: 'l', kind: 'rowLabel', label: 'Item' }, { id: 'v', kind: 'value', label: 'Revenue', format: '$1,234' }];
  const byColumn = resolveTable({ columns, rows: [
    { id: 'a', label: 'US', cells: { v: 1200 } },
    { id: 'b', label: 'DE', cells: { v: { v: 900, format: '€1,234' } } },
  ] }, { subtitle: 'By market' }).table;
  expect(byColumn.columns.find((c) => c.id === 'v')!.unitLabel).toBeUndefined();
  expect(byColumn.unit).toBeUndefined();
  expect(byColumn.rows.map((r) => r.cells.v!.displayed)).toEqual(['$1,200', '€900']);

  const byRow = resolveTable({ columns: [columns[0]!, { id: 'v', kind: 'value', label: 'Q1' }, { id: 'w', kind: 'value', label: 'Q2' }], rows: [
    { id: 'a', label: 'Net sales', format: '$1,234', cells: { v: 12000, w: { v: 9000, format: '€1,234k' } } },
  ] }, { magnitude: 'thousand' }).table;
  expect(byRow.rows[0]!.unitAffix).toBeUndefined();
  expect(byRow.rows[0]!.cells.v!.displayed).toMatch(/^\$/);
  expect(byRow.rows[0]!.cells.w!.displayed).toMatch(/^€/);
});

// 'arrow' on a column of supplied changes, or on a column without a polarity, drew nothing and said nothing.
it('draws the arrow on a supplied column, in the ink where the column has no polarity', () => {
  const data = (polarity?: 'higherIsBetter') => ({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'yoy', label: 'YoY', kind: 'value', format: '+1.2%', ...(polarity ? { polarity } : {}) }],
    rows: [{ id: 'a', label: 'A', cells: { yoy: 12.4 } }, { id: 'b', label: 'B', cells: { yoy: -4.1 } }],
  });
  for (const polarity of [undefined, 'higherIsBetter'] as const) {
    const geometry = layout('table', data(polarity), { encodings: { yoy: 'arrow' }, size: { width: 480 } });
    const arrows = geometry.scene.filter((node) => node.t === 'text' && node.part === 'tableArrow') as { lines: string[]; ink: unknown }[];
    expect(arrows.map((node) => node.lines[0])).toEqual(['↑', '↘']);
    if (polarity === undefined) expect(arrows.map((node) => node.ink)).toMatchObject([{ token: 'ink' }, { token: 'ink' }]);
  }
});

// The accessible table read the percent change under a money row format as "$25" while the cell printed 25.0%.
it('reads a percent change under a row format as a percent, as it reads one without the row format', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'py', kind: 'value' },
      { id: 'yoy', kind: 'computed', calc: { op: 'percentDelta', a: 'ac', b: 'py' } }],
    rows: [{ id: 'rev', label: 'Revenue', format: '$1.2m', cells: { ac: 2500000, py: 2000000 } }],
  };
  const table = resolveTable(data, {}).table;
  const records = preparedTableRecords(table, data, { chartId: 't' } as never, {});
  const value = records.find(record => record.target.owner.rowId === 'rev' && record.target.owner.colId === 'yoy')!.value;
  // Default number rule: a signed change set, before "25.0%".
  expect(table.rows[0]!.cells.yoy!.displayed).toBe('+25%');
  // The accessible table reads a derived percent at two decimals.
  expect(interactionValueText(value)).toBe('25.00%');
});

// A cell key that names no column dropped its value with no warning, so a typo such as `amunt` made a number vanish unseen.
it('warns about a cell key that names no column and offers the nearest column id', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Unit' }, { id: 'amount', kind: 'value', label: 'Amount' }],
    rows: [{ id: 'all', label: 'All', children: [{ id: 'a', label: 'North', cells: { amunt: 63.9 } }, { id: 'b', label: 'South', cells: { amount: 41.2 } }] }],
  };
  const { warnings } = resolveTable(data);
  const found = warnings.filter((w) => w.code === 'cell-column-unknown');
  expect(found).toHaveLength(1);
  expect(found[0]!.owner).toEqual({ rowId: 'a' });
  expect(found[0]!.suggest).toContain("'amount'");
});

// The total of the column set the heat scale, so 900 and 120 got nearly the same light grey beside a total of 2,120.
it('scales the heat to the rows it tints, and to the totals only where it tints them', () => {
  const max = (encoding: unknown) => heatRanges(...(() => {
    const { table } = resolveTable({
      columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
      rows: [{ id: 'a', cells: { v: 900 } }, { id: 'b', cells: { v: 120 } }, { id: 't', role: 'total', cells: { v: 1020 } }],
    }, { encodings: { v: encoding } } as never);
    return [table.columns, table.rows] as const;
  })()).get('v')!.max;
  expect([max('heat'), max({ type: 'heat', excludeTotals: false })]).toEqual([900, 1020]);
});

// A sparkline over ids that name no column drew a dash in every row and said nothing.
it('warns about sparkline source ids that name no column, with a patch for a typo', () => {
  const found = (sourceColumns: string[]) => resolveTable({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'jan', kind: 'value' }, { id: 'feb', kind: 'value' }, { id: 'trend', kind: 'encoding', encoding: { type: 'sparkline', sourceColumns } }],
    rows: [{ id: 'a', label: 'North', cells: { jan: 3, feb: 5, t1: 1, t2: 2 } }],
  }).warnings.filter((w) => w.code === 'sparkline-source-unknown');
  expect(found(['jan', 'feb'])).toEqual([]);
  expect(found(['t1', 't2'])).toEqual([expect.objectContaining({ owner: { colId: 'trend' }, message: expect.stringContaining("'t1', 't2'") })]);
  expect(found(['Jan', 'Feb'])[0]!.fix).toEqual([{ op: 'replace', path: '/data/columns/3/encoding/sourceColumns', value: ['jan', 'feb'] }]);
});

// A total beside flat rows printed a dash in every column and said nothing, also under totalPolicy 'derive'.
it('warns about a total row without cells, children or a calc', () => {
  const found = (total: object, children?: TableData['rows']) => resolveTable({
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'rev', kind: 'value' }],
    rows: [{ id: 'a', cells: { rev: 500 } }, { id: 'b', cells: { rev: 300 } }, { id: 't', role: 'total', ...total, ...(children ? { children } : {}) }],
  } as TableData).warnings.filter((w) => w.code === 'total-without-values').map((w) => w.owner);
  expect(found({ totalPolicy: 'derive' })).toEqual([{ rowId: 't' }]);
  expect([found({ cells: { rev: 800 } }), found({}, [{ id: 'c', cells: { rev: 2 } }])]).toEqual([[], []]);
});

// A table that filters its columns on purpose got one cell-column-unknown warning per row and key, so the response grew with the row count.
it('warns once per cell key and stays quiet for keys that are not a typo of an empty column', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Unit' }, { id: 'amountPlan', kind: 'value', label: 'Plan' }, { id: 'amount', kind: 'value', label: 'Amount' }],
    rows: Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}`, cells: { amountPlan: 2, amountPlans: 3, region: 4, amunt: 5 } })),
  };
  const found = resolveTable(data).warnings.filter((w) => w.code === 'cell-column-unknown');
  expect(found.map((w) => w.field?.at(-1))).toEqual(['amunt']);
  expect(found[0]!.message).toContain('19 more');
  expect(found[0]!.fix).toBeUndefined();
});

// The near-key search ran again for every row and unknown key, so a long table with a few far keys rendered much slower.
it('measures each unknown cell key once, however many rows carry it', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Unit' }, { id: 'amount', kind: 'value', label: 'Amount' }],
    rows: Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}`, cells: { amount: 1, region: 2, owner: 3 } })),
  };
  vi.mocked(closestKey).mockClear();
  resolveTable(data);
  expect(vi.mocked(closestKey)).toHaveBeenCalledTimes(2);
});

// A repair patch that tests a cell format the author never wrote fails on the authored spec.
it('builds the cell-column-unknown repair from the authored cells', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel', label: 'Region', width: 120 }, { id: 'amount', kind: 'value', label: 'Amount', width: 44 }, { id: 'orders', kind: 'value', label: 'Orders', width: 44 }],
    rows: [{ id: 'a', label: 'North', cells: { orders: { v: 1_234_567, format: '1,234,567' }, amunt: 5 } }],
  };
  const { warnings } = layout('table', data, { size: { width: 320 } });
  const fix = warnings.find((w) => w.code === 'cell-column-unknown')!.fix!;
  expect(fix[0]).toEqual({ op: 'test', path: '/data/rows/0/cells', value: data.rows[0]!.cells });
});

// A margin on a credit-note row with negative revenue printed 11.8% for -2 over -17 with no word that it is arithmetic, while percentDelta prints n.m. off a negative base.
it('warns once per computed column when a ratio divides by a negative cell, and keeps the number', () => {
  const data: TableData = {
    columns: [{ id: 'l', kind: 'rowLabel', label: 'Line' }, { id: 'rev', kind: 'value' }, { id: 'ebit', kind: 'value' },
      { id: 'm', kind: 'computed', calc: { op: 'mul', a: { op: 'div', a: { ref: 'ebit' }, b: { ref: 'rev' } }, b: { lit: 100 } }, format: '1.0%' },
      { id: 'h', kind: 'computed', calc: { op: 'div', a: { ref: 'ebit' }, b: { lit: -2 } }, format: '1.0' }],
    rows: [
      { id: 'a', label: 'Normal line', cells: { rev: 100, ebit: 20 } },
      { id: 'b', label: 'Credit notes', cells: { rev: -17, ebit: -2 } },
      { id: 'c', label: 'Returns', cells: { rev: -5, ebit: -1 } },
    ],
  };
  const resolved = resolveTable(data);
  const found = resolved.warnings.filter((w) => w.code === 'ratio-negative-base');
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ severity: 'info', owner: { rowId: 'b', colId: 'm' } });
  expect(found[0]!.message).toContain('1 more');
  expect(resolved.computedCells.find((r) => r.rowId === 'b' && r.colId === 'm')).toMatchObject({ displayed: '11.8%', state: 'value' });
  // A calculated row that a ratio column divides names the column, as a plain row does: it said "row 'p' in column 'm'".
  const summed = resolveTable({ ...data, rows: [data.rows[1]!, data.rows[2]!, { id: 'p', label: 'Profit', relation: 'displayOnly', calc: { op: 'add', a: { ref: { row: 'b' } }, b: { ref: { row: 'c' } } } }] } as TableData);
  const messages = summed.warnings.filter((w) => w.code === 'ratio-negative-base').map((w) => w.message);
  expect(messages.filter((message) => message.startsWith('row '))).toEqual([]);
  expect(messages.some((message) => message.startsWith("column 'm'"))).toBe(true);
});

// A margin row (gp / rev * 100) in a delta column printed the ratio of the changes (30.0%) and not the change of the margins (10.0%).
it('prints the change of a nonlinear row calc in a delta or sub column, and keeps a linear one', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'py', kind: 'value' },
      { id: 'd', kind: 'computed', calc: { op: 'delta', a: 'ac', b: 'py' } },
      { id: 's', kind: 'computed', calc: { op: 'sub', a: { ref: 'ac' }, b: { ref: 'py' } } }],
    rows: [
      { id: 'rev', label: 'Revenue', cells: { ac: 200, py: 100 } },
      { id: 'gp', label: 'Gross profit', cells: { ac: 40, py: 10 } },
      { id: 'margin', label: 'Margin', relation: 'displayOnly', format: '1.2%',
        calc: { op: 'mul', a: { op: 'div', a: { ref: { row: 'gp' } }, b: { ref: { row: 'rev' } } }, b: { lit: 100 } } },
      { id: 'sum', label: 'Sum', relation: 'displayOnly', calc: { op: 'add', a: { ref: { row: 'gp' } }, b: { ref: { row: 'rev' } } } },
    ],
  };
  const table = resolveTable(data, {}).table;
  const cell = (row: string, col: string) => table.rows.find((r) => r.id === row)!.cells[col]!.displayed;
  expect([cell('margin', 'ac'), cell('margin', 'py'), cell('margin', 'd'), cell('margin', 's'), cell('sum', 'd')]).toEqual(['20.0%', '10.0%', '10.0%', '10.0%', '130']);
});

// A bold (`strong`) label column was measured in the regular weight, so its track was too narrow and the next cell painted over the last letters.
it('measures a strong row-label column in the weight it draws', () => {
  const data: TableData = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Business', emphasis: 'strong' },
      ...['a', 'b'].map((id) => ({ id, kind: 'value' as const, label: `Column ${id}`, format: '0.0' })),
    ],
    rows: ['Point-of-Care Analyzers', 'Imaging Contrast Agents', 'Molecular Test Kits']
      .map((label, i) => ({ id: `r${i}`, label, cells: { a: 3.1 + i, b: 4.2 + i } })),
  };
  const encodings = { a: { type: 'heat', scale: 'column' }, b: { type: 'heat', scale: 'column' } };
  const geometry = layout('table', data, { encodings, target: 'slide', size: { width: 444, height: 396, unit: 'pt' } });
  for (const id of ['r0', 'r1', 'r2']) {
    const text = geometry.scene.find((node): node is TextNode => node.t === 'text' && node.id === `cell:${id}:label`)!;
    const heat = geometry.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.id === `heat:${id}:a`)!;
    const drawn = Math.max(...text.lines.map((line) => defaultMeasurer(line, text.font).width));
    expect(text.x + drawn).toBeLessThanOrEqual(heat.rect.x);
  }
});

// A fixed frame cut a head and a cell in text columns that were narrow while wrapping columns kept width they did not need.
it('takes width from a wrapping text column before it cuts another text column', () => {
  const data: TableData = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Offer' },
      { id: 'mix', kind: 'text', label: 'Consideration' },
      { id: 'terms', kind: 'text', label: 'Terms', wrap: true },
      { id: 'notes', kind: 'text', label: 'Notes', wrap: true },
      { id: 'when', kind: 'text', label: 'Timeline' },
    ],
    rows: ['A', 'B'].map((id) => ({
      id, label: `Bidder ${id}`,
      cells: {
        mix: 'Cash and stock',
        terms: 'Antitrust clearance in the EU and UK, no material adverse change, works council consulted',
        notes: 'Bridge facility from two lead banks, syndication after signing the offer',
        when: 'Signing in the second quarter, closing early next year',
      },
    })),
  };
  const geometry = layout('table', data, { size: { width: 760, height: 400 } });
  expect(geometry.warnings.filter((warning) => warning.code === 'label-truncated')).toEqual([]);
});

// The post-pass gave a column group's heading room to another column, and the heading then ran past its block.
it('keeps the room a column-group heading needs when a cut column takes width from a text column', () => {
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
  const text = (count: number, from: number) => Array.from({ length: count }, (_, i) => words[(i + from) % 6]).join(' ');
  const data: TableData = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Offer' },
      { id: 'a', kind: 'text', label: 'Aa', wrap: true },
      { id: 'b', kind: 'text', label: 'Bb', wrap: true },
      { id: 'c', kind: 'text', label: 'Cc', wrap: true },
      { id: 'd', kind: 'text', label: 'Dd' },
    ],
    columnGroups: [{ id: 'g', label: 'A long group heading text here', columns: ['c', 'd'] }],
    rows: ['x', 'y'].map((id) => ({
      id, label: `Row ${id}`,
      cells: { a: text(9, 0), b: text(8, 1), c: text(7, 2), d: 'Signing in the second quarter and closing early next year' },
    })),
  };
  const geometry = layout('table', data, { size: { width: 540, height: 400 } });
  expect(geometry.warnings.filter((warning) => warning.code === 'table-group-heading-overflow')).toEqual([]);
});

// Each rounded cut of the shrink could leave the tracks a pixel over the plot, and a table that fit in exact arithmetic then warned table-overflow.
it('does not report an overflow for a pixel of rounding in the shrink', () => {
  const rows: Array<[string, string[]]> = [
    ['syndication signing Q1', ['foxtrot', 'EU consideration', 'delta syndication EU works', 'echo alpha closing works charlie bravo closing UK financing EU financing Q2']],
    ['bravo unitranche', ['council unitranche Q1 echo clearance', 'alpha', 'syndication bravo antitrust foxtrot works EU EU UK', 'signing clearance alpha council consideration consideration council bravo consideration closing']],
    ['clearance financing Q1', ['financing', 'closing Q1 financing unitranche closing consideration syndication council alpha', 'foxtrot syndication UK council foxtrot syndication UK consideration foxtrot unitranche consideration', 'council UK clearance closing charlie financing Q1 financing Q1 foxtrot']],
    ['echo UK', ['charlie unitranche signing UK syndication charlie echo clearance unitranche', 'alpha Q2 works UK EU alpha Q2 alpha delta', 'unitranche works alpha EU financing echo Q2 alpha antitrust echo', 'charlie council works delta']],
  ];
  const ids = ['t1', 't2', 't0', 't3'];
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel', label: 'Offer' }, ...ids.map((id, i) => ({ id, kind: 'text' as const, label: ['Terms', 'Timeline', 'Conditions', 'Conditions'][i]!, wrap: true }))],
    rows: rows.map(([label, cells], i) => ({ id: `r${i}`, label, cells: Object.fromEntries(ids.map((id, c) => [id, cells[c]!])) })),
  };
  const geometry = layout('table', data, { theme: 'boardroom', variant: 'benchmark', size: { width: 1235, height: 700 } });
  expect(geometry.warnings.filter((warning) => warning.code === 'table-overflow')).toEqual([]);
});

// Bulk shrinking must keep the last removed pixel on the same column when another track reaches its floor.
it('keeps wide-table shrink order at unequal floors and fractional widths', () => {
  const measure: typeof defaultMeasurer = (text, font) => ({ ...defaultMeasurer(text, font), width: text.length === 0 ? 0 : 10 });
  for (const [fraction, width] of [[0, 500], [0, 280], [0.25, 500]] as const) {
    const tracks = [15 + fraction, 17, ...Array<number>(17).fill(30)];
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel', label: '', width: 14 },
        ...tracks.map((width, i) => ({ id: `v${i}`, kind: 'value' as const, label: '', width }))],
      rows: [{ id: 'a', label: 'A', cells: Object.fromEntries(tracks.map((_, i) => [`v${i}`, 1])) }],
    };
    const geometry = layout('table', data, { measure, columnHeads: false, cellPadX: 2, frameFill: 'none',
      margin: { left: 0, right: 0 }, size: { width, height: 800 }, belowMinimum: 'refuse' });
    expect((geometry.marks as unknown as TableMarks).columns.map(column => column.w)).toEqual(width === 280
      ? Array<number>(20).fill(14)
      : [14, fraction === 0 ? 14 : 13, 14, 26, ...Array<number>(16).fill(27)]);
  }
});

// The post-pass measured every non-wrap text column at its two-line width in each pass, also when the shrink cut none of them.
it('measures no two-line width of a text column the shrink did not cut', () => {
  const data: TableData = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Offer' },
      { id: 'when', kind: 'text', label: 'When' },
    ],
    rows: [{ id: 'a', label: 'A bidder with a long name that needs most of the frame', cells: { when: 'Q1 Q2 Q3' } }],
  };
  const seen: string[] = [];
  const measure: typeof defaultMeasurer = (text, font) => { seen.push(text); return defaultMeasurer(text, font); };
  layout('table', data, { measure, size: { width: 380, height: 200 } });
  expect(seen).not.toContain('Q2 Q3');
});

// A table asks for the two-line width of one cell again on each layout pass, and each ask measured every split of the text again.
it('measures the two-line width of a text once per measurer', () => {
  let calls = 0;
  const measure: typeof defaultMeasurer = (text, font) => { calls++; return defaultMeasurer(text, font); };
  const font = { size: 12, weight: 400 };
  const first = twoLineWidth('Signing in the second quarter and closing early next year', font, measure);
  const used = calls;
  expect(twoLineWidth('Signing in the second quarter and closing early next year', font, measure)).toBe(first);
  expect(calls).toBe(used);
});

// The React path skips schema validation, and a non-string options.unit threw "trim is not a function" instead of drawing.
it('draws a table whose options.unit is not a string', () => {
  const data: TableData = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', format: '1.2bn' }], rows: [{ id: 'r', label: 'North', cells: { v: 2500000000 } }] };
  for (const unit of [5, { a: 1 }, null]) {
    expect(() => resolveTable(data, { subtitle: { measure: 'Revenue' }, unit } as never)).not.toThrow();
  }
});

// A sign -1 row printed its figures negated but drew its arrow and sorted from the supplied figures, and a ratio of two cells printed -1.20 where the printed figures give 1.20.
it('reads arrows, sort and ratios of a sign -1 row from the printed figures', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'ac', kind: 'value' }, { id: 'py', kind: 'value' },
      { id: 'd', kind: 'computed', polarity: 'higherIsBetter', calc: { op: 'delta', a: 'ac', b: 'py' } },
      { id: 'r', kind: 'computed', format: '0.00', calc: { op: 'div', a: { ref: 'ac' }, b: { ref: 'py' } } }],
    rows: [
      { id: 'rev', label: 'Revenue', cells: { ac: 300, py: 300 } },
      { id: 'cost', label: 'Cost', sign: -1, cells: { ac: 120, py: 100 } },
      { id: 'fee', label: 'Fee', sign: -1, cells: { ac: 30, py: 20 } },
    ],
  };
  const table = resolveTable(data, {}).table;
  expect(table.rows.find((r) => r.id === 'cost')!.cells.r!.displayed).toBe('1.20');
  // A literal over a cell flips with the row sign, so it prints the quotient of the printed -120.
  const inverse = resolveTable({ ...data, columns: [...data.columns, { id: 'q', kind: 'computed', format: '0.00', calc: { op: 'div', a: { lit: 100 }, b: { ref: 'ac' } } }] }, {}).table;
  expect(inverse.rows.find((r) => r.id === 'cost')!.cells.q!.displayed).toBe('\u22120.83');
  // A sum of a ratio and a cell is neither odd nor invariant, so operand order must not change its sign.
  const ratio = { op: 'div', a: { ref: 'ac' }, b: { ref: 'py' } } as const;
  const mixed = resolveTable({ ...data, columns: [...data.columns,
    { id: 'm1', kind: 'computed', format: '0.00', calc: { op: 'add', a: ratio, b: { ref: 'ac' } } },
    { id: 'm2', kind: 'computed', format: '0.00', calc: { op: 'add', a: { ref: 'ac' }, b: ratio } }] }, {}).table;
  expect(mixed.rows.find((r) => r.id === 'cost')!.cells.m1!.displayed).toBe(mixed.rows.find((r) => r.id === 'cost')!.cells.m2!.displayed);
  // Printed -120 sorts before -30, though the supplied 120 is the larger figure.
  expect(sortRows(table, { column: 'ac', direction: 'asc' }).map((r) => r.id)).toEqual(['cost', 'fee', 'rev']);
  const arrows = layout('table', data, { encodings: { d: 'arrow' } }).scene
    .filter((node): node is TextNode => node.t === 'text' && node.part === 'tableArrow');
  // The cost change prints -20 and the fee change -10, so both fall.
  expect(arrows.map((node) => node.lines.join(''))).toEqual(['→', '↓', '↓']);
});

// A pinned canvas with spare height used to leave a short table and a short cohort grid floating above the source line.
it('gives the spare height of a pinned canvas to table rows and cohort rows', () => {
  const data = tableDataSchema.parse({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }],
    rows: ['Alpha', 'Beta', 'Gamma'].map((label, i) => ({ id: label, label, cells: { v: 10 + i } })),
  });
  const rowH = (options: object) => (layout('table', data, { size: { width: 720, height: 420 }, ...options }).marks as { rows: { h: number }[] }).rows.map((row) => row.h);
  const natural = rowH({ heightFill: 'none' });
  const filled = rowH({});
  expect(Math.min(...filled)).toBeGreaterThan(Math.max(...natural));
  // 16 px of air above and below the line is the most a row takes.
  expect(Math.max(...filled)).toBeLessThanOrEqual(2 * 16 + 24);
  const cohort = { periodLabel: 'Month', cohorts: [{ id: 'a', label: 'Jan', active: [100, 60, 40] }, { id: 'b', label: 'Feb', active: [100, 55] }] };
  const stepped = { variant: 'stepped', formatScope: 'classic', steps: [40, 60] };
  const grid = layout('cohort', cohort, { ...stepped, size: { width: 720, height: 420 } });
  expect(grid.plot.h).toBeGreaterThan(layout('cohort', cohort, { ...stepped, size: { width: 720 } }).plot.h);
  // The period columns of a stepped grid share the free width, as a pure grid's do.
  expect(grid.plot.w).toBeGreaterThan(600);
  // heightFill 'none' brings back the old cohort look: natural rows and stepped columns at their measured width, as an open height draws them.
  const cell = (options: object) => (layout('cohort', cohort, { ...stepped, ...options }).marks as { cells: { rect: { w: number; h: number } }[] }).cells[0]!.rect;
  const old = cell({ size: { width: 720 }, heightFill: 'none' });
  expect(cell({ size: { width: 720, height: 420 }, heightFill: 'none' })).toEqual(old);
  expect(cell({ size: { width: 720, height: 420 } }).w).toBeGreaterThan(old.w);
  // A bartable takes the same switch: 'none' keeps the 28 px pitch and the 14 px bar on a pinned canvas.
  const bars = bartableDataSchema.parse({
    categories: ['Alpha', 'Beta', 'Gamma', 'Delta'].map((label) => ({ id: label, label })),
    series: [{ id: 's', label: 'S' }],
    panels: [{ id: 'p', label: 'P', values: { s: [10, 20, 30, 40] } }],
  });
  const barH = (options: object) => (layout('bartable', bars, { size: { width: 720, height: 420 }, ...options }).marks as { segments: { rect: { h: number } }[] }).segments[0]!.rect.h;
  expect(barH({ heightFill: 'none' })).toBe(14);
  expect(barH({})).toBeGreaterThan(14);
});

// A diverging heat lane with a cap and no bins tints continuously, yet its key named default point bands ("1 to under 4") that no cell takes.
it('prints no heat key for a diverging lane that is not stepped', () => {
  const data: TableData = {
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'd', kind: 'value', label: 'vs plan', format: '+1,234' }],
    rows: [{ id: 'de', label: 'Germany', cells: { d: 410 } }, { id: 'uk', label: 'United Kingdom', cells: { d: -390 } }],
  };
  const keyText = (encoding: object) => layout('table', data, { encodings: { d: { type: 'heat', scale: 'diverging', ...encoding } } }).scene
    .filter((node): node is TextNode => node.t === 'text').map((node) => node.lines.join(' ')).filter((text) => /either way/.test(text));
  expect(keyText({ cap: { abs: 500 } })).toEqual([]);
  expect(keyText({ steps: 3 })).toHaveLength(1);
  expect(keyText({ bins: [100, 300] })).toHaveLength(1);
});

// A cascade bar table draws one bar colour per row group: its key must name the grey rest rows, its Total bar must not repeat a group colour, and a compact table must name each period at its bars.
it('keys the rest rows, keeps the Total off the group colours and names compact periods at the bars', () => {
  const fixture = (id: string) => getFixtures('bartable').find((f) => f.id === id)!;
  const groups = fixture('cascade-two-periods');
  for (const name of ['standard', 'standard-dark']) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'bartable', data: groups.data, options: groups.options, theme: name } as never)));
    const theme = resolveTheme(name);
    const rects = geometry.scene.filter((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect');
    const total = resolvePaint(rects.find((node) => node.part === 'totalBar')!.fill!, theme);
    const segments = rects.filter((node) => node.part === 'segment').map((node) => resolvePaint(node.fill!, theme));
    expect(segments.length).toBeGreaterThan(0);
    for (const color of segments) expect(swatchApart(total, color), `${name} Total against ${color}`).toBe(true);
    const keyText = geometry.scene.filter((node): node is TextNode => node.t === 'text').map((node) => node.lines.join(' '));
    expect(keyText).toContain('Rest rows');
    // totalApart false brings back the old look: the theme's own Total colour.
    const plain = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'bartable', data: groups.data, options: { ...groups.options, cascade: { ...groups.options!.cascade, totalApart: false } }, theme: name } as never)));
    const plainTotal = plain.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'totalBar')!;
    expect(resolvePaint(plainTotal.fill!, theme)).toBe(paintColor(theme, { token: 'total' }));
  }
  const years = fixture('cascade-four-years');
  const compact = layout('bartable', years.data, { ...years.options, mode: 'compact', size: { width: 1060 } });
  expect(compact.scene.some((node) => node.part === 'panelKey')).toBe(false);
  const name = compact.scene.find((node): node is TextNode => node.t === 'text' && node.id === 'label:head:y22')!;
  const track = compact.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.id === 'track:y22:app')!;
  // The name stands on the first row's 2022 bar line, past the end of its track.
  expect(name.x).toBeGreaterThanOrEqual(track.rect.x + track.rect.w);
  expect(Math.abs(name.y - (track.rect.y + track.rect.h / 2))).toBeLessThan(track.rect.h);
});

// A compact cascade's growth head hid number and Share heads, and a long number head was cut.
it('keeps the number, Share and growth heads in a compact cascade', () => {
  const spec = {
    type: 'bartable',
    data: {
      categories: [
        { id: 'b1', label: 'Cold Chain Pharma Logistics' }, { id: 'b2', label: 'Contract Warehousing Benelux' },
        { id: 'b3', label: 'Fresh Food Linehaul DACH' }, { id: 'b4', label: 'Last-Mile Urban Delivery' },
        { id: 'b5', label: 'Customs and Brokerage' }, { id: 'b6', label: 'Reefer Container Leasing' },
        { id: 'b7', label: 'Digital Freight Marketplace' }, { id: 'b8', label: 'Specialty Chemicals Haulage' },
      ],
      series: [{ id: 's', label: 'EUR m' }],
      columns: [
        { id: 'pre', label: 'EBITDA before central costs', values: [190, 100, 60, 15, 48, 74, -30, 36], format: '1,234' },
        { id: 'e', label: 'EBITDA', values: [180, 88, 49, 9, 44, 71, -37, 33], format: '1,234' },
      ],
      panels: [
        { id: 'rev', label: 'Revenue', unit: 'EUR m', format: '1,234', values: { s: [960, 670, 575, 440, 235, 225, 135, 280] } },
        { id: 'gp', label: 'Gross profit', unit: 'EUR m', format: '1,234', values: { s: [330, 210, 160, 120, 95, 120, 70, 100] } },
        { id: 'co', label: 'Contribution', unit: 'EUR m', format: '1,234', values: { s: [250, 140, 95, 45, 62, 88, 10, 52] } },
      ],
    },
    options: {
      variant: 'cascade', cascade: { growth: { measure: 'share-change' } },
      title: 'Where revenue turns into EBITDA', subtitle: { measure: 'Eight businesses, five stages' },
      source: 'Group controlling (invented data)', size: { width: 928 }, target: 'dashboard',
    },
  };
  const body = render({ spec, return: ['svg', 'reading'] }).body as {
    ok: boolean; svg: string; reading: { omissions: { labelId: string }[] }; warnings: { code: string }[];
  };
  expect(body.ok).toBe(true);
  expect(body.reading.omissions.filter((item) => item.labelId.startsWith('head:'))).toEqual([]);
  expect(body.warnings.some((warning) => warning.code === 'label-hidden')).toBe(false);
  const pre = body.svg.match(/<text data-id="label:head:pre"[\s\S]*?<\/text>/)?.[0] ?? '';
  expect(pre.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).toBe('EBITDA BEFORE CENTRAL COSTS');
  for (const id of ['e', 'share:rev', 'growth']) expect(body.svg).toContain(`data-id="label:head:${id}"`);
});

// A compact cascade names each period beside its bars. A very long period name must be cut, so it does not squeeze the bars of every period to nothing.
it('cuts a long period name of a compact cascade so the bars keep their width', () => {
  const years = getFixtures('bartable').find((f) => f.id === 'cascade-four-years')!;
  const names = ['Fiscal year 2022 actual', 'FY23', 'Fiscal year 2024 forecast figures', '2025'];
  const data = { ...years.data, panels: years.data.panels.map((panel: { label: string }, i: number) => ({ ...panel, label: names[i] })) };
  // The share change prints two digits in every group (−0.43, before −1), so its column is wider and the bars are about
  // 13 px narrower: this cascade draws from 289 px (before 280 px), with bars of 56 px there (before 62 px at 280 px).
  for (const width of [289, 320]) {
    const compact = layout('bartable', data, { ...years.options, mode: 'compact', size: { width } });
    const tracks = compact.scene.filter((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.id.startsWith('track:'));
    expect(tracks.length).toBeGreaterThan(0);
    expect(Math.min(...tracks.map((node) => node.rect.w)), `track width at ${width}`).toBeGreaterThan(50);
    for (const id of ['y22', 'y23', 'y24', 'y25']) expect(compact.scene.some((node) => node.t === 'text' && node.id === `label:head:${id}`), `${id} at ${width}`).toBe(true);
  }
});

// A compact cascade on one shared scale reserves room for the longest period name, so sizing.minWidth must include that room: at the width it names, the shortest track still reaches the track floor.
it('keeps the track floor at the minWidth of a compact cascade with long period names', () => {
  const years = getFixtures('bartable').find((f) => f.id === 'cascade-four-years')!;
  const names = ['Fiscal year 2022 actual', 'FY23', 'Fiscal year 2024 forecast figures', '2025'];
  const growth = [1, 1.44, 2.08, 3];
  const data = { ...years.data, panels: years.data.panels.map((panel: { label: string; values: { rev: number[] } }, i: number) => ({ ...panel, label: names[i], values: { rev: panel.values.rev.map((v) => Math.round(v * growth[i]!)) } })) };
  const options = { ...years.options, mode: 'compact' };
  const minWidth = Math.ceil(layoutResolvedRequest(resolveChartRequest({ type: 'bartable', data, options: { ...options, size: { width: 900 } } } as never)).sizing!.minWidth);
  const compact = layout('bartable', data, { ...options, size: { width: minWidth } });
  const tracks = compact.scene.filter((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.id.startsWith('track:'));
  expect(Math.min(...tracks.map((node) => node.rect.w))).toBeGreaterThanOrEqual(56);
});

// A bar table printed only each bar's sum, so a title about one segment could not be checked on the page.
it('prints bar table part values inside the segments that hold them, and only there', () => {
  const data = {
    categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }],
    series: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }, { id: 'z', label: 'Z' }],
    panels: [
      { id: 'abs', label: 'Value', unit: '$m', weight: 2, values: { x: [113.3, 20], y: [67.2, 1], z: [40.1, 70] } },
      { id: 'pct', label: 'Share', unit: '%', aggregate: 'none', format: '1.00', values: { x: [10.12, 20.5], y: [30.25, 40.5], z: [10.5, 20.5] } },
    ],
  };
  const parts = (options: object) => layout('bartable', data, options).labels.filter((l) => l.id.startsWith('part:')).map((l) => `${l.id.slice(5)}=${l.text}`);
  const on = parts({ total: false });
  // The 1-wide part of Beta has no room; the two-decimal panel prints end labels only.
  expect(on).toContain('abs:a:x=113');
  expect(on).not.toContain('abs:b:y=1');
  expect(on.some((id) => id.startsWith('pct:'))).toBe(false);
  expect(parts({ total: false, segmentValues: false })).toEqual([]);
});

// A pinned canvas taller than the chart left a 360 px empty band above the source line; the source follows the content, and the theme patch brings the old place back.
it('puts the source line under the content of a pinned canvas, and back at the bottom with space.footerFollows false', () => {
  const fixture = getFixtures('bullet').find((f) => f.id === 'neutral-change')!;
  const canvas = { target: 'slide', size: { width: 432, height: 396, unit: 'pt' } };
  const sourceY = (theme?: object) => {
    const geometry = layout('bullet', fixture.data, { ...fixture.options, ...canvas, ...(theme ? { theme } : {}) });
    const source = geometry.scene.find((node) => node.id === geometry.frame.sourceNodeId) as TextNode;
    return { y: source.y, height: geometry.size.height, footerTop: geometry.frame.footerRect!.y };
  };
  const old = sourceY({ overrides: { space: { footerFollows: false } } });
  const now = sourceY();
  expect(now.height).toBe(old.height);
  expect(now.y).toBeLessThan(old.y - 100);
  expect(now.footerTop).toBeLessThan(old.footerTop - 100);
});

// A table authored in "$k" printed 8.5 under "in M" and "$8.5 k M" in its hover card: a unit that names a scale takes no second one.
it('prints whole figures under a unit that names a scale, with no engine magnitude on top', () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'q1', kind: 'value', label: 'Q1' }],
    rows: [{ id: 'north', label: 'North', cells: { q1: 8540000 } }, { id: 'south', label: 'South', cells: { q1: 1160000 } }] } as unknown as TableData;
  const options = { unit: '$k', subtitle: { measure: 'Revenue' } };
  const { table } = resolveTable(data, options);
  expect(table.rows.map((row) => row.cells.q1!.displayed)).toEqual(['8,540,000', '1,160,000']);
  const subtitle = layout('table', data, options).scene.find((node): node is TextNode => node.t === 'text' && node.id.startsWith('frame:subtitle'))!;
  expect(subtitle.lines.join(' ').replace(/\s+/g, ' ')).toBe('Revenue in $k');
  const records = preparedTableRecords(table, data, { chartId: 't' } as never, options);
  expect(interactionValueText(records.find((record) => record.target.owner.rowId === 'north')!.value)).not.toMatch(/M/);
  // Whole figures under "EUR m" read as millions of millions: the table warns, as the other charts do, unless a column scales itself.
  const eurM = { unit: 'EUR m' };
  expect(unscaledFormatLint(eurM, data, layout('table', data, eurM)).map((warning) => warning.code)).toEqual(['unit-scale-digits']);
  const scaled = { ...data, columns: data.columns.map((column) => (column.kind === 'value' ? { ...column, format: '1.2M' } : column)) } as TableData;
  expect(unscaledFormatLint(eurM, scaled, layout('table', scaled, eurM))).toEqual([]);
});

// With columnHeads false the magnitude letter went into the hidden head, so 9,500,000 printed "9.5" under a title in "$k".
it('keeps the magnitude letter in the cells when the column heads are hidden', () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'fy25', kind: 'value', label: 'FY2025' }],
    rows: [{ id: 'revenue', label: 'Revenue', cells: { fy25: 9500000 } }, { id: 'costs', label: 'Costs', cells: { fy25: 5200000 } }] } as unknown as TableData;
  const shown = resolveTable(data, { title: 'Revenue and costs' }).table;
  expect(shown.rows.map((row) => row.cells.fy25!.displayed)).toEqual(['9.5', '5.2']);
  expect(shown.columns.find((column) => column.id === 'fy25')!.unitLabel).toBe('M');
  const hidden = resolveTable(data, { title: 'Revenue and costs', columnHeads: false });
  expect(hidden.table.rows.map((row) => row.cells.fy25!.displayed)).toEqual(['9.5M', '5.2M']);
  expect(hidden.warnings.map((warning) => warning.code)).not.toContain('column-heads-unit-hidden');
});

// A column that prints no figure ("Oct", still open) read "OCT (M)" while the filled months, whose rows name the unit, read bare.
it('names no unit over a column that prints no figure', () => {
  const months = [{ id: 'label', kind: 'rowLabel' as const }, { id: 'sep', kind: 'value' as const }, { id: 'oct', kind: 'value' as const }];
  const byRow = resolveTable({
    columns: months,
    rows: [{ id: 'rev', label: 'Revenue', format: '$1.2m', cells: { sep: 7_400_000, oct: null } }, { id: 'orders', label: 'Orders', format: '1,234', cells: { sep: 80_000 } }],
  }, { magnitude: 'million' }).table;
  expect(byRow.columns.map((column) => column.unitLabel)).toEqual([undefined, undefined, undefined]);
  // An empty column neither blocks nor adds the unit the frame hoists.
  const byColumn = (withEmpty: boolean, filled: string, empty: string, options: object = {}) => resolveTable({
    columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'sep', kind: 'value', format: filled }, ...(withEmpty ? [{ id: 'oct', kind: 'value' as const, format: empty }] : [])],
    rows: [{ id: 'rev', label: 'Revenue', cells: { sep: 7_400_000 } }, { id: 'cost', label: 'Cost', cells: { sep: 2_100_000 } }],
  }, { subtitle: 'Monthly revenue', ...options });
  expect(byColumn(true, '$1.2m', '1.2k').table.unit).toBe(byColumn(false, '$1.2m', '1.2k').table.unit);
  expect(byColumn(true, '$1.2m', '1.2k').table.columns.find((column) => column.id === 'oct')!.unitLabel).toBeUndefined();
  // Nor does its "$" decide how the frame's scale composes with options.unit ("EUR M").
  const composed = (withEmpty: boolean) => { const { table, warnings } = byColumn(withEmpty, '1.2m', '$1.2k', { unit: 'EUR' }); return [table.unit, warnings.map((w) => w.code)]; };
  expect(composed(true)).toEqual(composed(false));
});

// A body-row band painted its ground over the hairline that opens it, so the line vanished below the header.
// A theme without row rules draws no hairline, and the band keeps its full width there.
it('keeps the opening hairline of a column band visible and closes the band where no rule is drawn', () => {
  const data = {
    columns: [{ id: 'l', kind: 'rowLabel' }, { id: 'a', kind: 'value' }, { id: 'b', kind: 'value', band: true }],
    rows: [{ id: 'x', label: 'North', cells: { a: 1, b: 2 } }, { id: 'y', label: 'South', cells: { a: 3, b: 4 } }],
  };
  const scene = (theme?: object) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options: { size: { width: 360, height: 160 } }, theme } as never))).scene;
  const parts = (nodes: SceneNode[]) => ({
    divider: nodes.find((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.part === 'tableGroupDivider')!,
    bands: nodes.filter((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'tableColumnBand'),
  });
  const ruled = parts(scene());
  expect(ruled.bands.length).toBeGreaterThan(0);
  for (const band of ruled.bands) expect(band.rect.x).toBeGreaterThanOrEqual(ruled.divider.x1 + ruled.divider.width / 2);
  const bare = parts(scene({ preset: 'standard', overrides: { table: { ruleWidths: { row: 0 } } } }));
  for (const band of bare.bands) expect(band.rect.x).toBeLessThan(bare.divider.x1);
});

// A table with a $ column and a € column printed the authored "in USD" over both, also under unitShown: the heads name each unit.
it('leaves options.unit out of the subtitle when the columns print different units', async () => {
  const data = { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item' }, { id: 'us', kind: 'value', label: 'US', format: '$1,234' }, { id: 'eu', kind: 'value', label: 'EU', format: '€1,234' }],
    rows: [{ id: 'sales', label: 'Sales', cells: { us: 1200, eu: 900 } }, { id: 'cost', label: 'Cost', cells: { us: 800, eu: 600 } }] };
  const subtitle = (options: object) => layout('table', data, options).scene.find((node): node is TextNode => node.t === 'text' && node.id.startsWith('frame:subtitle'))!.lines.join(' ').trim();
  for (const unitShown of [false, true]) {
    const options = { unit: 'USD', unitShown, subtitle: { measure: 'Revenue' } };
    expect(subtitle(options)).toBe('Revenue');
    const warning = layout('table', data, options).warnings.find((w) => w.code === 'table-unit-overridden')!;
    expect(warning.fix).toEqual([{ op: 'remove', path: '/options/unit' }]);
  }
  // The fix keeps the same subtitle and ends the warning.
  expect(subtitle({ subtitle: { measure: 'Revenue' } })).toBe('Revenue');
  expect(layout('table', data, { subtitle: { measure: 'Revenue' } }).warnings.map((w) => w.code)).not.toContain('table-unit-overridden');
  // A bare magnitude ("1.2k", "1.2m") names no currency: options.unit stays the table's unit.
  const scaled = { ...data, columns: data.columns.map((col) => (col.id === 'us' ? { ...col, format: '1.2k' } : col.id === 'eu' ? { ...col, format: '1.2m' } : col)) };
  const scaledOptions = { unit: 'USD', subtitle: { measure: 'Revenue' } };
  const scaledLayout = layout('table', scaled, scaledOptions);
  expect(scaledLayout.scene.find((node): node is TextNode => node.t === 'text' && node.id.startsWith('frame:subtitle'))!.lines.join(' ').replace(/\s+/g, ' ').trim()).toBe('Revenue in USD');
  expect(scaledLayout.warnings.map((w) => w.code)).not.toContain('table-unit-overridden');
  // Without a subtitle the unit line does not print options.unit either, and the warning stays true.
  const drawn = async (d: unknown, options: object) => {
    const { render } = await import('../src/cli/render');
    const body = render({ spec: { type: 'table', data: d, options }, return: ['svg'] }).body as any;
    const texts = [...(body.svg as string).matchAll(/data-part="(title|subtitle)"[^>]*>(.*?)<\/text>/g)].map((m) => m[2]!.replace(/<[^>]*>/g, ''));
    return { texts, codes: (body.warnings ?? []).map((w: { code: string }) => w.code) };
  };
  const bare = await drawn(data, { unit: 'USD', title: 'Revenue' });
  expect(bare.texts).toEqual(['Revenue']);
  expect(bare.codes).toContain('table-unit-overridden');
  expect((await drawn(data, { title: 'Revenue' })).codes).not.toContain('table-unit-overridden');
  // One unit in every head ("$M") keeps the authored unit line and warns nothing, as before.
  const dollars = { ...data, columns: data.columns.map((col) => (col.kind === 'value' ? { ...col, format: '$1.2M' } : col)) };
  const oneUnit = await drawn(dollars, { unit: 'USD', title: 'Revenue' });
  expect(oneUnit.texts).toEqual(['Revenue', 'USD']);
  expect(oneUnit.codes).not.toContain('table-unit-overridden');
});

// An unformatted KPI table took one magnitude from its largest row: orders and rates printed "<0.1" and their changes "n.m.".
it('prints each unformatted row at its own scale where one column magnitude does not fit', () => {
  const row = (id: string, a: number, b: number) => ({ id, label: id, cells: { jan: a, feb: b }, children: [
    { id: `${id}-mom`, label: 'MoM %', relation: 'displayOnly', inline: true, calc: { op: 'percentDelta', a: { row: id }, b: { row: id, column: 'previous' } } },
  ] });
  const texts = (data: unknown) => new Map(layout('table', data, { size: { width: 480, height: 320 } }).scene
    .flatMap((node) => node.t === 'text' ? [[node.id, node.lines.join(' ')] as const] : []));
  const columns = [{ id: 'label', kind: 'rowLabel' }, { id: 'jan', kind: 'value' }, { id: 'feb', kind: 'value' }];
  const mixed = texts({ columns, rows: [row('revenue', 3_800_000, 3_600_000), row('orders', 17_600, 17_000), row('rate', 2.2, 2.3)] });
  expect([mixed.get('cell:revenue:feb'), mixed.get('cell:orders:feb'), mixed.get('cell:rate:feb')]).toEqual(['3.6M', '17k', '2.3']); // Default number rule: before "17,000".
  expect([...mixed.values()].filter((text) => text === 'n.m.')).toEqual([]);
  // One magnitude that fits every row keeps the column's scale.
  const fits = texts({ columns, rows: [row('revenue', 3_800_000, 3_600_000), row('spend', 750_000, 720_000)] });
  expect([fits.get('cell:revenue:feb'), fits.get('cell:spend:feb')]).toEqual(['3.6M', '720k']); // Default number rule: before "3.6", "0.7" under a column head scale.
  // A ratio column keeps its own format: the row's millions turned a revenue ratio of 1.06 into "1.1 × 10⁻⁶M".
  const ratio = texts({ columns: [...columns, { id: 'r', kind: 'computed', calc: { op: 'div', a: { ref: 'jan' }, b: { ref: 'feb' } } }],
    rows: [row('revenue', 3_800_000, 3_600_000), row('orders', 17_600, 17_000)] });
  expect([ratio.get('cell:revenue:r'), ratio.get('cell:orders:r')]).toEqual(['1.06', '1.04']); // Default number rule: before "1.1", "1.0".
  // A row scale the engine picks takes the locale's minus glyph, as a column's does.
  const minus = new Map(layout('table', { columns, rows: [{ id: 'revenue', label: 'Revenue', cells: { jan: 3_800_000, feb: -3_600_000 } }, { id: 'rate', label: 'Rate', cells: { jan: -2.3, feb: 1.1 } }] },
    { size: { width: 480, height: 200 }, locale: { minusGlyph: '-' } }).scene.flatMap((node) => node.t === 'text' ? [[node.id, node.lines.join(' ')] as const] : []));
  expect([minus.get('cell:revenue:feb'), minus.get('cell:rate:jan')]).toEqual(['-3.6M', '-2.3']);
});

const scenarioHeads = () => render({ spec: { type: 'table', data: {
  columns: [{ id: 'name', kind: 'rowLabel' }, { id: 'budget', kind: 'value', label: 'Budget', scenario: 'PL' }, { id: 'py', kind: 'value', label: 'Apr PY', scenario: 'PY' }],
  rows: [{ id: 'a', label: 'Revenue', cells: { budget: 28, py: 26 } }],
}, options: { title: 'Revenue beat budget' } }, return: ['svg'] }).body as { svg: string; warnings: { code: string }[] };

// The check reported "no visible explanation" for a scenario that the column head names.
it('counts a column head as the explanation of its scenario', () => {
  expect(scenarioHeads().warnings.map((warning) => warning.code)).not.toContain('scenario-unexplained');
});

// A column labelled "PY" printed "PY (PY)".
it('does not repeat a scenario code that the column label already holds', () => {
  expect(scenarioHeads().svg.match(/[^>]*\((?:PL|PY)\)/gi)).toEqual(['BUDGET (PL)']);
});

// "Contribution margin" printed as "Contribu… margin" beside two number columns with 40 px of free room each.
it('takes width from authored number columns before it cuts a row name', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'contribution-margin-statement')!;
  const narrow = layout('table', fixture.data, { ...fixture.options, size: { width: 330 } });
  const columns = (narrow.marks as { columns: { id: string; w: number }[] }).columns;
  expect(narrow.scene.flatMap((node) => (node.t === 'text' ? node.lines : [])).filter((line) => line.includes('…'))).toEqual([]);
  expect(narrow.warnings.map((warning) => warning.code)).not.toContain('table-column-clipped');
  expect(columns[1]!.w).toBeLessThan(100);
  expect(Math.abs(columns[1]!.w - columns[2]!.w)).toBeLessThanOrEqual(1);
  // The side margins give way before the number columns: "On-premises" broke over two lines beside 24 px margins.
  const report = getFixtures('table').find((item) => item.id === 'management-report-compact')!;
  const lines = layout('table', report.data, { ...report.options, size: { width: 700 } }).scene.flatMap((node) => (node.t === 'text' ? node.lines : []));
  expect(lines).toContain('On-premises');
});

// In a tight table the 3 px edge of a highlighted row touched the first letter of its name.
it('keeps 4 px between the edge of a highlighted row and its name in a tight table', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'department-steering-mini')!;
  const { scene } = layout('table', fixture.data, { ...fixture.options, size: { width: 460 } });
  const edge = scene.find((node) => node.part === 'tableRowEdge') as Extract<SceneNode, { t: 'rect' }>;
  const name = scene.find((node): node is TextNode => node.t === 'text' && node.lines[0] === 'Account management')!;
  expect(name.x - edge.rect.x - edge.rect.w).toBeGreaterThanOrEqual(4);
});

// A wide group heading pushed only the last of its columns to the right.
it('shares the room of a wide group heading among all columns under it', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'group-span-row-spacer')!;
  const { scene } = layout('table', fixture.data, { ...fixture.options, size: { width: 480 } });
  const right = (text: string) => scene.filter((node): node is TextNode => node.t === 'text' && node.lines[0] === text).at(-1)!.x;
  expect(Math.abs(right('M3') - right('M2') - (right('M2') - right('M1')))).toBeLessThanOrEqual(1);
});

// Each status square stood at its own x, and `align` moved the head but not the marks.
it('starts every status square of a column at one x and follows its align', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'table-status-square')!;
  const marks = (align?: 'left' | 'right', mark = 'square') => {
    const data = { ...fixture.data, columns: fixture.data.columns.map((column: any) => column.kind === 'status' ? { ...column, mark, ...(align && { align }) } : column) };
    const { scene } = layout('table', data, { ...fixture.options, size: { width: 720 } });
    const head = scene.find((node): node is TextNode => node.t === 'text' && node.part === 'tableHeader' && node.lines[0] === 'DELIVERY')!;
    return { head: head.x, rects: scene.flatMap((node) => node.t === 'rect' && node.part === 'tableChip' ? [node.rect] : []) };
  };
  expect(new Set(marks().rects.map((rect) => rect.x)).size).toBe(1);
  const left = marks('left');
  expect(left.rects.every((rect) => Math.abs(rect.x - left.head) <= 1)).toBe(true);
  const right = marks('right', 'chip');
  expect(right.rects.every((rect) => Math.abs(rect.x + rect.w - right.head) <= 1)).toBe(true);
});

// "(partial)" pushed its figure out of the column, so the digits did not line up.
it('hangs the word of an incomplete total right of the figures, and keeps the row names whole on a narrow table', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'nulls-policy')!;
  const texts = (width: number) => layout('table', fixture.data, { ...fixture.options, size: { width } }).scene.filter((node): node is TextNode => node.t === 'text');
  const wide = texts(720);
  const at = (text: string) => wide.find((node) => node.lines[0] === text)!;
  const total = at('19.5 (partial)');
  const word = defaultMeasurer(' (partial)', total.font).width;
  expect(Math.abs(total.x - word - at('11.4').x)).toBeLessThanOrEqual(1);
  expect(at('Q3 (skip)').x).toBe(at('11.4').x);
  expect(texts(340).some((node) => node.lines[0] === 'United Kingdom')).toBe(true);
  // The word's room came out of its own column, so that column stood nearer to the one before it.
  const quarters = ['q1', 'q2', 'q3', 'q4'];
  const even = layout('table', {
    columns: [{ id: 'n', kind: 'rowLabel', label: 'Region' }, ...quarters.map((id) => ({ id, kind: 'value', label: id, nulls: 'skip' }))],
    rows: [{ id: 't', label: 'Total', children: [{ id: 'a', label: 'North', cells: { q1: 10, q2: 12, q3: 90, q4: 15 } }, { id: 'b', label: 'South', cells: { q1: 20, q2: 22, q3: null, q4: 28 } }] }],
  } as never, { size: { width: 640 } }).scene.filter((node): node is TextNode => node.t === 'text');
  const [q1, q2, q3, q4] = quarters.map((id) => even.find((node) => node.id.includes(id) && node.lines[0]?.toLowerCase() === id)!.x);
  expect(Math.abs((q3! - q2!) - (q2! - q1!))).toBeLessThanOrEqual(1);
  expect(Math.abs((q4! - q3!) - (q3! - q2!))).toBeLessThanOrEqual(1);
});

// The end dot of a sparkline in a table cell stood 2 px from the value beside it.
it('keeps 4 px between the end dot of a sparkline and its value', () => {
  const fixture = getFixtures('table').find((item) => item.id === 'kpi-trend-sparkline')!;
  for (const theme of ['standard', { preset: 'standard', overrides: { marks: { sparkEnd: 'ring' } } }]) {
    const { scene } = layout('table', fixture.data, { ...fixture.options, theme, size: { width: 720 } });
    const dots = scene.flatMap((node) => node.t === 'circle' && node.part === 'tableSparkDot' ? [node.cx + node.r + (node.strokeWidth ?? 0) / 2] : []);
    const values = scene.flatMap((node) => node.t === 'text' && node.part === 'tableSparkLast' ? [node.x - defaultMeasurer(node.lines[0]!, node.font).width] : []);
    expect(Math.min(...values) - Math.max(...dots)).toBeGreaterThanOrEqual(4 - 1e-6);
  }
});

// A painted total under the lowest cell of its column stopped the chart with "invalid SVG paint tint 'NaN'".
it('paints a stepped total outside the range of its column in the nearest band', () => {
  const { scene } = layout('table', {
    columns: [{ id: 'n', kind: 'rowLabel', label: 'Area' }, { id: 'v', kind: 'value', label: 'Change' }],
    rows: [{ id: 'a', label: 'A', cells: { v: -12 } }, { id: 'b', label: 'B', cells: { v: -9 } }, { id: 't', label: 'Total', role: 'total', totalPolicy: 'source', cells: { v: -21 } }],
  }, { encodings: { v: { type: 'heat', steps: 5, excludeTotals: false } } });
  const fills = scene.flatMap((node) => node.t === 'rect' && node.part === 'tableHeat' ? [resolvePaint(node.fill!, resolveTheme('standard'))] : []);
  expect(fills).toHaveLength(3);
  expect(fills[2]).toBe(fills[0]);
});

// A theme with a large row-label head drew it over the title: the head row was measured in the size of the other heads.
it('gives a wrapped row-label head of its own size the height it draws in, and keeps the table at a tight pinned height', () => {
  const head = (size: object, line?: 'last') => layout('table', {
    columns: [{ id: 'n', kind: 'rowLabel', label: 'Very important measure of the business', width: 120 },
      { id: 'a', kind: 'value', label: 'A', ...(line === undefined ? {} : { subLabel: 'plan' }) }, { id: 'b', kind: 'value', label: 'B' }],
    rows: [{ id: 'x', label: 'On', cells: { a: 1, b: 2 } }],
  }, { size, theme: { overrides: { table: { head: { rowLabel: { size: 24, line } } } } } });
  for (const [size, line, px] of [[{ width: 720 }, undefined, 24], [{ width: 720 }, 'last', 24], [{ width: 720, height: 150 }, undefined, 12]] as const) {
    const { scene } = head(size, line);
    const text = scene.find((node): node is TextNode => node.t === 'text' && node.id === 'header:n')!;
    const rule = scene.find((node) => node.id === 'rule:header') as Extract<SceneNode, { t: 'line' }>;
    expect(text.font.size).toBe(px);
    expect(text.lines.join(' ')).toBe('VERY IMPORTANT MEASURE OF THE BUSINESS');
    expect(text.y).toBeGreaterThanOrEqual(0);
    expect(text.y + text.lines.length * px * 1.2).toBeLessThanOrEqual(rule.y1);
  }
});

// The note lines of a column ran into the column before it: their track was measured in a lighter, smaller face than they drew in.
it('gives a note line in the face of the theme the room it draws in', () => {
  const { scene, marks } = layout('table', {
    columns: [{ id: 'n', kind: 'rowLabel', label: 'Line' }, { id: 'a', kind: 'value', label: 'A' }, { id: 'b', kind: 'value', label: 'B', noteLine: true }],
    rows: [{ id: 'x', label: 'Online', cells: { a: 1, b: { v: 1, note: 'sum of the months to date' } } }],
  }, { size: { width: 480 }, frameFill: 'none', theme: { overrides: { table: { inline: { size: 16, weight: 800 } } } } });
  const note = scene.find((node): node is TextNode => node.t === 'text' && node.part === 'tableCellNote')!;
  const track = (marks as unknown as TableMarks).columns.find((column) => column.id === 'b')!;
  expect(note.x - defaultMeasurer(note.lines[0]!, note.font).width).toBeGreaterThanOrEqual(track.x);
});

// A year of days as sparkline columns drew bars of 0.1 px, a grey smear, and nothing said so.
it('warns about sparkline columns under 1 px wide and offers a line, in a table and on a KPI card', () => {
  const warned = (days: number) => {
    const values = Array.from({ length: days }, (_, i) => 20 + (i % 7));
    const ids = values.map((_, i) => `d${i}`);
    return [
      layout('table', {
        columns: [{ id: 'n', kind: 'rowLabel', label: 'Area' }, ...ids.map((id) => ({ id, kind: 'value', label: id })), { id: 't', kind: 'encoding', label: 'Trend', encoding: { type: 'sparkline', kind: 'column', sourceColumns: ids } }],
        rows: [{ id: 'a', label: 'North', cells: Object.fromEntries(ids.map((id, i) => [id, values[i]])) }],
      }, { columnVisibility: Object.fromEntries(ids.map((id) => [id, false])) }),
      layout('kpi', { value: 26, label: 'Orders', spark: { kind: 'column', values } }),
    ].map(({ warnings }) => warnings.filter((warning) => warning.code === 'spark-columns-thin').map((warning) => warning.fix));
  };
  expect(warned(365)).toEqual([
    [[{ op: 'replace', path: '/data/columns/366/encoding/kind', value: 'line' }]],
    [[{ op: 'replace', path: '/data/spark/kind', value: 'line' }]],
  ]);
  expect(warned(12)).toEqual([[], []]);
});
