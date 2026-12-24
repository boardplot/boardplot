/**
 * data honesty (src/core/dataGaps.ts): a chart never prints incomplete or
 * non-additive data as complete, and never leaves a slice or a stage unnamed.
 * Missing values must stay distinct from zero and leave a visible explanation.
 */
import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { getChart } from '../src/core/registry';
import type { GridMarks } from '../src/core/charts/grid/layout';
import { getFixtures } from '../src/fixtures';
import { interactionRecords } from '../src/core/a11y/records';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { render } from '../src/cli/render';
import { specFromRows } from '../src/rows';
import { claimsForChart } from '../src/core/claims';
import { claimId, HOST_CLAIMS, unprintedClaims, type HostClaims } from '../src/core/claims/ids';
import { layoutWaterfall } from '../src/core/charts/waterfall/layout';
import { chartReading } from '../src/core/reading';
import type { Geometry, LintWarning } from '../src/core/types/scene';
import { requireGeometry } from '../src/core/sizing';
import { noteTexts } from './helpers/notes';
import { solveLabels, type LabelRequest } from '../src/core/label/solver';
import { createOccupiedIndex } from '../src/core/label/occupied';
import { measureText } from '../src/core/text';
import type { StatusDerived, StatusMarks } from '../src/core/charts/status/layout';

function lay(type: string, data: unknown, options: Record<string, unknown> = {}): Geometry {
  const definition = getChart(type)!;
  const result = definition.layout(data as never, { ...definition.defaults, title: 't', ...options } as never);
  if (result.refused) throw new Error(result.warnings[0]!.message);
  return result as Geometry;
}
const texts = (g: Geometry): string[] => g.scene.flatMap((n) => (n.t === 'text' ? [n.lines.join(' ')] : []));
const codes = (g: Geometry): string[] => g.warnings.map((w: LintWarning) => w.code);
const footer = (g: Geometry) => g.scene.flatMap(node => node.t === 'text' && node.part === 'footnote' ? [node.lines.join(' ')] : []);
const twoPartStack = (categories: string[], alpha: number[], beta: (number | null)[]) => ({
  categories, series: [{ id: 'a', label: 'Alpha', values: alpha }, { id: 'b', label: 'Beta', values: beta }],
});
const quarterStack = twoPartStack(['Q1', 'Q2', 'Q3'], [60, 60, 60], [40, null, 40]);
const stackNote = 'Totals add the known parts only: Q2 without Beta.';
const draw = (type: string, data: unknown, options: Record<string, unknown>) =>
  requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options })));

// Readers need to see partial totals, missing area values and clipped points unless the author hides disclosures.
it('prints the three caveats by default and hides them with notes.show [note]', () => {
  const examples = [
    { type: 'column', data: quarterStack, options: { variant: 'stacked' }, note: stackNote },
    { type: 'bar', data: quarterStack, options: { variant: 'stacked' }, note: stackNote },
    { type: 'combo', data: { ...quarterStack, series: quarterStack.series.map(series => ({ ...series, kind: 'column' })) }, options: {}, note: stackNote },
    { type: 'line', data: quarterStack, options: { variant: 'stacked-area' }, note: 'Missing values at Q2: 0 used; totals partial.' },
    { type: 'scatter', data: { points: [{ id: 'a', x: 1, y: 20 }, { id: 'b', x: 2, y: 300 }] },
      options: { valueAxis: { clamp: { max: 100 } } }, note: '1 point clipped at 100 (y).' },
  ];
  for (const { type, data, options, note } of examples) {
    const shown = lay(type, data, options);
    const hidden = lay(type, data, { ...options, notes: { show: ['note'] } });
    expect(footer(shown), type).toEqual([note]);
    expect(footer(hidden), type).toEqual([]);
    expect(hidden.frame.noteList, type).toContainEqual(expect.objectContaining({ text: note, inFrame: false }));
  }
});

// A caveat must give way when the plot needs the footer space.
it('draws a short fixed-height stack without the default caveat and keeps its warnings', () => {
  const fixture = getFixtures('column').find(entry => entry.id === 'stacked-with-connectors')!;
  const options = { ...fixture.options, size: { width: 480, height: 220 } };
  const chart = draw('column', fixture.data, options);
  const plain = draw('column', fixture.data, { ...options, notes: { show: ['note'] } });
  expect(texts(chart)).toEqual(texts(plain));
  expect(chart.plot).toEqual(plain.plot);
  expect(codes(chart)).toEqual(expect.arrayContaining(['incomplete-composition', 'plot-under-floor']));

  const size = { width: 720 };
  for (const height of [165, 260]) {
    const panels = [{ id: 'orders', type: 'column', align: { vertical: 'start', height }, options: { variant: 'stacked' },
      data: quarterStack }];
    const grid = draw('grid', { panels }, { columns: [1], size });
    const noNotes = draw('grid', { panels }, { columns: [1], size, notes: { show: ['note'] } });
    const child = (geometry: Geometry) => (geometry.marks.panels as GridMarks['panels'])[0]!.chart!.geometry;
    expect(codes(grid), `panel capped at ${height} px`).not.toContain('grid-panel-too-short');
    expect(texts(grid)).toEqual(texts(noNotes));
    expect(child(grid).plot).toEqual(child(noNotes).plot);
    expect(child(grid).frame.noteList).toContainEqual(expect.objectContaining({ text: stackNote, inFrame: false }));
  }
});

// A default caveat must not take the place of disclosures the author requested on a slide.
it('keeps requested disclosures when slide text steps down to fit', () => {
  const stack = twoPartStack(['Q1', 'Q2', 'Q3', 'Q4'], [100, 100, 100, 100], [3, null, 2, 4]);
  const data = { ...stack, series: [...stack.series, { id: 'g', label: 'Gamma', values: [50, 50, 50, 50] }] };
  const chart = draw('column', data, { variant: 'stacked', title: 'Sales by tier across four quarters',
    subtitle: 'USD millions', source: 'Internal', target: 'slide', notes: { placement: 'frame' }, size: { width: 720, height: 250 } });
  expect(codes(chart)).toContain('type-stepped');
  expect(codes(chart)).not.toContain('footnotes-off');
  expect(footer(chart)).toContain(stackNote);
});

// A long list of missing parts must leave room for the plot.
it('fits a combo caveat into two footer lines', () => {
  const categories = Array.from({ length: 20 }, (_, i) => `Month ${i + 1}`);
  const stack = twoPartStack(categories, categories.map(() => 40), categories.map(() => null));
  const combo = { ...stack, series: [...stack.series.map(series => ({ ...series, kind: 'column' })),
    { id: 'r', label: 'Rate', kind: 'line', values: categories.map(() => 25) }] };
  const chart = draw('combo', combo, { size: { width: 320, height: 300 } });
  const caveat = chart.scene.find(node => node.t === 'text' && node.part === 'footnote' && node.lines[0]?.startsWith('Totals add the known parts only'));
  expect(caveat).toMatchObject({ lines: [expect.stringMatching(/Month 1/), expect.stringMatching(/and \d+ more/)] });
  expect(chart.plot.h).toBeGreaterThanOrEqual(160);
});

// The grid's note settings must reach each chart panel, with explicit panel settings taking precedence.
it('honors the grid caveat switch inside chart panels', () => {
  const column = { id: 'orders', type: 'column', options: { variant: 'stacked' }, data: quarterStack };
  const options = { columns: [1], size: { width: 720 }, notes: { show: ['note'] } };
  expect(footer(draw('grid', { panels: [column] }, { ...options, notes: undefined }))).toEqual([stackNote]);
  expect(footer(draw('grid', { panels: [column] }, options))).toEqual([]);
  const override = { ...column, options: { ...column.options, notes: { show: ['disclosure'] } } };
  expect(footer(draw('grid', { panels: [override] }, options))).toEqual([stackNote]);
});

// A bare net past the positive end of a mixed-sign bar reads as the length of that side; on a tight card the word must not cost a label.
it('names the net of a mixed-sign bar stack and drops the word before a label', () => {
  const data = { categories: ['North', 'South', 'East', 'West'], series: [
    { id: 'won', label: 'Won', values: [80, 95, 40, 90] }, { id: 'more', label: 'More', values: [12, 20, 9, 15] },
    { id: 'lost', label: 'Lost', values: [-50, -41, -105, 0] }] };
  const labels = (size: object, strings?: object) => draw('bar', data, { variant: 'stacked', size, strings }).labels.filter(label => !label.hidden);
  const totals = (drawn: ReturnType<typeof labels>) => drawn.filter(label => label.kind === 'grandTotal').map(label => label.text);
  expect(totals(labels({ width: 720 }))).toEqual(['Net −56', 'Net 42', 'Net 74', '105']);
  const wordy = labels({ width: 400, height: 220 }, { net: 'Balance of all customers' });
  expect(totals(wordy)).toEqual(['−56', '42', '74', '105']);
});

// A crowded stack row used to skip its tallest column when that column fell between the retained totals.
it('keeps the tallest stacked column total in a crowded row', () => {
  const data = {
    categories: Array.from({ length: 20 }, (_, i) => ({ id: `d${i + 1}` })),
    series: [
      { id: 'a', values: [20, 22, 21, 25, 24, 23, 26, 30, 28, 27, 26, 25, 30, 32, 50, 29, 31, 33, 30, 28] },
      { id: 'b', values: [4, 5, 6, 4, 5, 6, 4, 5, 6, 4, 5, 6, 4, 5, 4, 6, 5, 4, 5, 6] },
    ],
  };
  const chart = lay('column', data, { variant: 'stacked', size: { width: 420 }, grandTotalLabels: true });
  const drawn = new Map(chart.labels.filter(label => label.kind === 'grandTotal' && !label.hidden)
    .map(label => [label.owner.categoryId, label.text]));
  expect([drawn.get('d14'), drawn.get('d15'), drawn.get('d16')]).toEqual(['37', '54', '35']);
});

const cats2 = [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }];
const partial = { categories: cats2, series: [{ id: 'a', label: 'A', values: [60, 50] }, { id: 'b', label: 'B', values: [null, 50] }] };

// A valid state named none must not inflate the missing count or share its legend and claim identity.
it('counts authored none states separately from missing status cells', () => {
  for (const missing of [false, true]) {
    const data = { rows: [{ id: 'row' }], columns: [{ id: 'bound' }, ...(missing ? [{ id: 'empty' }] : [])],
      cells: [{ row: 'row', col: 'bound', state: 'none' }] };
    const result = lay('status', data, { states: [
      { id: 'none', label: 'Cleared', tone: 'good' }, { id: '_none', label: 'Queued', tone: 'neutral' },
    ], legend: 'top' });
    const counts = (result.derived as unknown as StatusDerived).stateCounts;
    expect(counts).toEqual([{ state: 'none', count: 1, displayed: 'Cleared 1' },
      ...(missing ? [{ state: '__none', count: 1, displayed: 'No status 1' }] : [])]);
    const marks = (result.marks as unknown as StatusMarks).cells;
    expect(marks.filter(mark => mark.missing)).toHaveLength(missing ? 1 : 0);
    const claims = claimsForChart('status', result);
    expect(claims.map(claim => claim.id)).toEqual(counts.map(count => `status:count:${count.state}`));
    expect(claims.every(claim => claim.inputs.length === 1 && claim.output.raw === 1)).toBe(true);
    expect(new Set(result.scene.map(node => node.id)).size).toBe(result.scene.length);
    expect(texts(result).filter(text => text === 'Cleared')).toHaveLength(1);
    expect(texts(result).filter(text => text === 'No status')).toHaveLength(missing ? 1 : 0);
  }
});

describe('data gaps', () => {
  // A missing component cannot support an actual total or a gain/loss against a reference.
  it('withholds incomplete variance totals on every variance form', () => {
    const data = { categories: [{ id: 'missing' }, { id: 'zero' }, { id: 'complete' }], series: [
      { id: 'a', values: [60, 0, 60] }, { id: 'b', values: [null, 0, 40] },
      { id: 'plan', role: 'reference', values: [100, 100, 100] },
    ] };
    for (const variant of ['absolute', 'relative', 'integrated']) {
      const g = lay('variance', data, { variant, variance: { of: 'total', vs: 'plan' }, missingMark: 'dash' });
      expect(g.derived).toMatchObject({ ac: { missing: null, zero: 0, complete: 100 }, deltaAbs: { missing: null, zero: -100, complete: 0 }, deltaPct: { missing: null, zero: -100, complete: 0 } });
      expect(g.scene.find((n) => n.id === 'missing:missing')?.display?.state).toBe('missing');
      expect(g.scene.some((n) => n.owner.categoryId === 'missing' && n.part === 'bar')).toBe(false);
      const claims = claimsForChart('variance', g);
      for (const id of ['var:abs:missing', 'var:pct:missing']) expect(claims.find((c) => c.id === id)?.output).toMatchObject({ raw: null, state: 'missing' });
      const request = resolveChartRequest({ type: 'variance', data, options: { variant, variance: { of: 'total', vs: 'plan' } } } as never);
      const records = interactionRecords({ request, geometry: g, scope: request.scope, claims });
      expect(records.find((r) => r.target.owner?.categoryId === 'missing')?.comparisons[0]).toMatchObject({ current: { raw: null }, delta: { raw: null }, percent: { raw: null } });
      const reading = chartReading({ name: 'test', type: 'variance', request, geometry: g, claims });
      expect(reading.values.numbers).toBe(2);
      expect(reading.values.withoutNumber).toEqual([expect.objectContaining({ label: 'missing' })]);
    }
  });

  // A blank part drops its category from a variance chart, and the warnings must say so instead of leaving an empty slot that reads as no difference.
  it('warns once per variance category that a blank part leaves undrawn', () => {
    const data = { categories: [{ id: 'x' }, { id: 'y' }, { id: 'z' }], series: [
      { id: 'a', values: [5, null, 7] }, { id: 'b', values: [1, 1, null] },
      { id: 'plan', role: 'reference', values: [4, 4, 4] },
    ] };
    const missing = (g: Geometry) => g.warnings.filter((w) => w.code === 'missing-value');
    const plain = missing(lay('variance', data, { variance: { vs: 'plan' } }));
    expect(plain.map((w) => w.message)).toEqual([
      "series 'a' at 'y': missing value — the category is not drawn",
      "series 'b' at 'z': missing value — the category is not drawn",
    ]);
    expect(plain.map((w) => [w.severity, w.owner])).toEqual([['info', { categoryId: 'y' }], ['info', { categoryId: 'z' }]]);
    const dash = missing(lay('variance', data, { variance: { vs: 'plan' }, missingMark: 'dash' }));
    expect(dash[0]!.message).toBe("series 'a' at 'y': missing value — the category is drawn as an en dash");
    // A blank plan drops only the variance, which looks like an actual exactly on plan.
    const noPlan = { categories: data.categories, series: [{ id: 'a', values: [5, 6, 7] }, { id: 'plan', role: 'reference', values: [4, null, 7] }] };
    for (const mode of ['absolute', 'relative', 'integrated']) {
      expect(missing(lay('variance', noPlan, { variance: { vs: 'plan', mode } })).map((w) => [w.message, w.owner])).toEqual([
        ["reference series 'plan' at 'y': missing value — the variance is not drawn", { categoryId: 'y' }],
      ]);
    }
    // The integrated column on plan prints its 0; the column without a plan prints none.
    expect(lay('variance', noPlan, { variance: { vs: 'plan', mode: 'integrated' } }).labels.filter((l) => l.kind === 'point' && !l.hidden).map((l) => [l.id, l.text])).toEqual([['point:x', '+1'], ['point:z', '0']]);
  });

  // A reference must keep isolated values visible and leave missing periods open unless the author requests a disclosed bridge.
  it('splits reference paths at missing periods and marks explicit bridges', () => {
    const categories = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    const draw = (interpolateGaps?: boolean) => lay('line', { categories, series: [
      { id: 'actual', values: [10, 20, 15, 20] },
      { id: 'plan', role: 'reference', values: [30, null, 40, 35], ...(interpolateGaps === undefined ? {} : { interpolateGaps }) },
    ] });
    const base = draw();
    expect(base.scene).toEqual(draw(false).scene);
    const path = base.scene.find((n) => n.part === 'referenceLine');
    expect(path?.t).toBe('path');
    if (path?.t !== 'path') throw new Error('missing reference path');
    expect(path.d.match(/L/g)).toHaveLength(1);
    expect(base.scene.some((n) => n.part === 'gapBridge')).toBe(false);
    const bridged = draw(true);
    expect(bridged.scene.find((n) => n.part === 'gapBridge')).toMatchObject({ stroke: path.stroke });
    expect(bridged.scene.filter((n) => n.part === 'gapMarker').map((n) => n.owner)).toEqual([{ seriesId: 'plan', categoryId: 'b' }]);

    for (const values of [[30, 35, 40, null, 50], [30, null, 40, null, 50]]) {
      const isolated = lay('line', {
        categories: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id })),
        series: [
          { id: 'actual', values: [10, 20, 15, 20, 25] },
          { id: 'plan', role: 'reference', values },
        ],
      }, { size: { width: 800, height: 450 } });
      const markers = isolated.scene.filter((n) => n.part === 'marker' && n.owner.seriesId === 'plan');
      const expected = values[1] === null ? [['a', '30'], ['c', '40'], ['e', '50']] : [['e', '50']];
      expect(markers.map((n) => [n.owner.categoryId, n.display?.value])).toEqual(expected);
      for (const marker of markers) expect(marker).toMatchObject({ t: 'circle', r: 3, fill: path.stroke });
      expect(isolated.scene.filter((n) => n.part === 'referenceLine')).toHaveLength(values[1] === null ? 0 : 1);
      expect(isolated.scene.some((n) => n.part === 'gapBridge')).toBe(false);
    }
  });

  it('withholds the shares and totals of a composition with a missing part, and warns', () => {
    const shares = lay('column', partial, { variant: 'stacked100' });
    // A missing part prints nothing on a drawn column; no share of the known parts prints.
    expect(shares.labels.filter((l) => l.kind === 'segment' && l.owner.categoryId === 'q1').map((l) => l.text)).toEqual([]);
    expect(codes(shares)).toContain('incomplete-composition');
    // A 100% column and a percent mekko are drawn full: without the note their reader took the known parts for the whole.
    for (const type of ['bar', 'column', 'mekko']) expect(noteTexts(lay(type, partial, { variant: 'stacked100' })), type).toContain('Q1: shares of known parts only.');
    const columnTotals = lay('column', partial, { variant: 'stacked' });
    expect(columnTotals.labels.filter((l) => l.kind === 'grandTotal').map((l) => l.lines ?? [l.text])).toEqual([['60'], ['100']]);
    expect(noteTexts(columnTotals)).toContain('Totals add the known parts only: Q1 without B.');
    expect(columnTotals.warnings.filter((w) => w.code === 'incomplete-composition')).toHaveLength(1);
    const disclosed = lay('column', partial, { variant: 'stacked', notes: { show: ['disclosure'] } });
    expect(disclosed.labels.filter((l) => l.kind === 'grandTotal').map((l) => l.lines)).toEqual([['60'], ['100']]);
    expect(noteTexts(disclosed)).toContain('Totals add the known parts only: Q1 without B.');
    // a stack of one drawn part (the others null or 0) printed its number twice, in the segment and as the total.
    // also where a per-series format prints the part as "42.0" beside the total "42".
    for (const type of ['column', 'bar', 'combo']) for (const other of [null, 0]) for (const format of [undefined, '0.0']) {
      const plan = { categories: cats2, series: [{ id: 'old', kind: 'column', ...(format ? { format } : {}), values: [42, other] }, { id: 'new', kind: 'column', values: [other, 51] }] };
      const g = lay(type, plan, type === 'combo' ? {} : { variant: 'stacked', grandTotalLabels: true });
      expect(g.labels.filter((l) => !l.hidden && (l.kind === 'segment' || l.kind === 'grandTotal')).map((l) => `${l.kind} ${Number.parseFloat(l.text)}`)).toEqual(['grandTotal 42', 'grandTotal 51']);
    }
    // A segment label that prints more than the value (a series name, a share) lost it to the total on a one-part stack.
    // A zero part keeps the share known; a missing part withholds it, and the label prints the value alone.
    for (const type of ['column', 'combo']) for (const segment of [['series', 'absolute'], ['absolute', 'percent']]) {
      const plan = { categories: cats2, series: [{ id: 'old', kind: 'column', values: [42, 0] }, { id: 'new', kind: 'column', values: [0, 51] }] };
      const g = lay(type, plan, { ...(type === 'combo' ? {} : { variant: 'stacked', grandTotalLabels: true }), labels: { segment } });
      expect(g.labels.filter((l) => !l.hidden && l.kind === 'segment').map((l) => l.owner.categoryId).sort()).toEqual(['q1', 'q2']);
    }
    // since totals print on one line, two neighbouring totals on one row stood under 6 px from each other.
    // a total one stair step lower (less than half a line shared) is its own row and still prints.
    const daily = getFixtures('column').find((f) => f.id === 'stacked-missing-parts-daily')!;
    const row = lay('column', daily.data, { ...daily.options, size: { width: 320 } }).labels.filter((l) => l.kind === 'grandTotal' && !l.hidden).map((l) => l.rect!);
    for (const a of row) for (const b of row) {
      if (a !== b && a.x < b.x && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >= Math.min(a.h, b.h) / 2) expect(b.x - (a.x + a.w)).toBeGreaterThanOrEqual(6);
    }
    // a one-line latest total reached two of its own lines over a 1.3 times taller neighbour, and went to the note.
    const lastPartial = structuredClone(daily.data) as { series: { values: (number | null)[] }[] };
    lastPartial.series[3]!.values[15] = null;
    lastPartial.series[0]!.values[14] = 8211;
    const latest = lay('column', lastPartial, { ...daily.options, size: { width: 400 } }).labels.find((l) => l.id === 'grandTotal:2025-03-18')!;
    expect(latest.hidden).toBeUndefined();
    // Half of one line, not of the box: two-line totals 15 px apart share 13 of 28 px, and the second line of one beside the first of the other read as one number.
    const plot = { x: 0, y: 0, w: 400, h: 300 };
    const twoLine = (id: string, x: number, y: number): LabelRequest => ({ id: `grandTotal:${id}`, kind: 'grandTotal', owner: { categoryId: id }, text: '100', lines: ['100', 'to date'],
      font: { family: 'Inter', size: 12, weight: 400 }, priority: 900, candidates: [{ slot: 'aboveStack', rect: { x, y, w: 37, h: 28 }, penalty: 0 }] });
    const stair = solveLabels([twoLine('a', 100, 100), twoLine('b', 140, 115)], createOccupiedIndex(plot), { density: 'smart', pins: {}, measure: measureText, plot });
    expect(stair.placed.map((l) => l.hidden ?? 'shown')).toEqual(['shown', 'collision']);
    const flagged = getFixtures('combo').find((f) => f.id === 'option-anomaly-line')!;
    expect(lay('combo', flagged.data, { ...flagged.options, size: { width: 480 } }).labels.filter((l) => l.kind === 'grandTotal' && l.hidden)).toEqual([]);
    // a one-part segment too small for its value was named under "Values not printed", although its total prints it.
    const vals = [42, 8, 37, 3, 55, 12, 4, 61, 29, 6, 48, 2, 33, 71, 5, 40];
    const cats16 = vals.map((_, i) => ({ id: `c${i}`, label: `C${i + 1}` }));
    const alternating = { categories: cats16, series: [0, 1].map((side) => ({ id: `s${side}`, format: '0.0', values: vals.map((v, i) => (i % 2 === side ? v : null)) })) };
    const sliced = lay('column', alternating, { variant: 'stacked', grandTotalLabels: true, size: { width: 480 } });
    expect(sliced.labels.filter((l) => l.kind === 'grandTotal' && l.hidden)).toEqual([]);
    expect(noteTexts(sliced).join(' ')).not.toContain('not printed');
    // the sliver and too-wide warnings still named those one-part segments as not printed.
    for (const type of ['column', 'bar']) {
      const g = lay(type, alternating, { variant: 'stacked', grandTotalLabels: true, size: { width: 320, height: type === 'bar' ? 560 : 300 } });
      expect(codes(g).filter((code) => code === 'sliver-labels-hidden' || code === 'segment-labels-hidden')).toEqual([]);
    }
    // two case bars' equal totals stood 2 px apart and read as one number "120 120".
    const cases = getFixtures('waterfall').find((f) => f.id === 'two-case-budget-bridge')!;
    for (const width of [320, 480, 640]) {
      const [left, right] = lay('waterfall', getChart('waterfall')!.normalize!(cases.data), { ...cases.options, size: { width } }).labels
        .filter((l) => l.id.startsWith('total:fy25:') && !l.hidden).map((l) => l.rect!).sort((a, b) => a.x - b.x);
      expect(right!.x - (left!.x + left!.w)).toBeGreaterThanOrEqual(6 - 1e-9);
    }
    // The shift must not hide values: the Conservative step values at 320 px, and all but one of three FY25 totals.
    const conservative = lay('waterfall', getChart('waterfall')!.normalize!(cases.data), { ...cases.options, size: { width: 320 } }).labels
      .filter((l) => l.owner.seriesId === 'conservative' && l.id.startsWith('sum:') && !l.hidden).map((l) => l.text);
    expect(conservative.sort()).toEqual(['+3', '+5', '+8', '−9']);
    const three = { ...(cases.data as { cases: object[] }), cases: [...(cases.data as { cases: object[] }).cases, { id: 'mid', label: 'Middle' }],
      items: [{ id: 'fy25', label: 'FY25 budget', type: 'total', values: [120, 120, 121] }, { id: 'hiring', label: 'Hiring', values: [8, 18, 9] }, { id: 'media', label: 'Media', values: [5, 14, 6] },
        { id: 'tools', label: 'Tools', values: [3, 4, 4] }, { id: 'savings', label: 'Savings', values: [-9, -6, -8] }, { id: 'fy26', label: 'FY26 budget', type: 'total' }] };
    expect(lay('waterfall', getChart('waterfall')!.normalize!(three), { ...cases.options, size: { width: 800 } }).labels
      .filter((l) => l.id.startsWith('total:fy25:') && !l.hidden).map((l) => l.text)).toEqual(['120', '120', '121']);
    // a pinned one-part segment placed before its total, and both printed the value ("42.0" and "42").
    for (const type of ['column', 'bar', 'combo']) {
      const plan = { categories: cats2, series: [{ id: 'old', kind: 'column', format: '0.0', values: [42, null] }, { id: 'new', kind: 'column', values: [null, 51] }] };
      const g = lay(type, plan, { ...(type === 'combo' ? {} : { variant: 'stacked', grandTotalLabels: true }), labelPlacements: { 'segment:old:q1': 'insideMiddle' } });
      expect(g.labels.filter((l) => !l.hidden && l.owner.categoryId === 'q1' && (l.kind === 'segment' || l.kind === 'grandTotal')).map((l) => l.id)).toEqual(['segment:old:q1']);
    }
    // an authored cell text on a one-part stack printed twice, on the segment and on the total ("Peak 42.0" and "42").
    for (const type of ['column', 'bar', 'combo']) for (const pinned of [false, true]) {
      const plan = { categories: cats2, series: [{ id: 'old', kind: 'column', format: '0.0', values: [{ number: 42, label: 'Peak ${value}' }, null] }, { id: 'new', kind: 'column', values: [null, 51] }] };
      const g = lay(type, plan, { ...(type === 'combo' ? {} : { variant: 'stacked', grandTotalLabels: true }), ...(pinned ? { labelPlacements: { 'segment:old:q1': 'insideMiddle' } } : {}) });
      expect(g.labels.filter((l) => !l.hidden && l.owner.categoryId === 'q1' && (l.kind === 'segment' || l.kind === 'grandTotal')).map((l) => l.text)).toEqual(['Peak 42.0']);
    }
    // An authored zero cell beside the one part took over the total ("Zero 0") and hid the segment's 42.
    for (const type of ['column', 'bar']) {
      const plan = { categories: cats2, series: [{ id: 'old', values: [42, 30] }, { id: 'zero', values: [{ number: 0, label: 'Zero ${value}' }, 20] }] };
      const g = lay(type, plan, { variant: 'stacked', grandTotalLabels: true });
      expect(g.labels.filter((l) => !l.hidden && l.id === 'grandTotal:q1').map((l) => l.text)).toEqual(['42']);
    }
    // Combo hid the segment "Peak 42.0" behind a plain total "42" when the stack had a zero sibling.
    const zeroSibling = { categories: cats2, series: [{ id: 'old', kind: 'column', format: '0.0', values: [{ number: 42, label: 'Peak ${value}' }, 30] }, { id: 'new', kind: 'column', values: [0, 20] }] };
    expect(lay('combo', zeroSibling).labels.filter((l) => !l.hidden && l.owner.categoryId === 'q1' && (l.kind === 'segment' || l.kind === 'grandTotal')).map((l) => l.text)).toEqual(['Peak 42.0']);
    // A total that names its category ("Peak Q1") does not carry the value: the segment "Peak 42.0" was hidden and 42 printed nowhere.
    const named = { categories: cats2, series: [{ id: 'old', kind: 'column', format: '0.0', values: [{ number: 42, label: 'Peak ${value}' }, 30] }, { id: 'new', kind: 'column', values: [null, 51] }] };
    expect(lay('combo', named, { labels: { grandTotal: ['category'] } }).labels.filter((l) => !l.hidden && l.id === 'segment:old:q1').map((l) => l.text)).toEqual(['Peak 42.0']);
    const totals = lay('bar', partial, { variant: 'stacked', grandTotalLabels: true });
    expect(totals.labels.filter((l) => l.kind === 'grandTotal').map((l) => l.owner.categoryId)).toEqual(['q1', 'q2']);
    const pie = lay('pie', { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's', values: [60, null, 40] }] });
    expect(codes(pie)).toContain('incomplete-composition');
    // A stack with no value at all has no total either, not a total of 0.
    const empty = { categories: cats2, series: [{ id: 'a', values: [null, 10] }, { id: 'b', values: [null, 20] }] };
    const emptyBar = lay('bar', empty, { variant: 'stacked' });
    expect(emptyBar.labels.filter((l) => l.kind === 'grandTotal').map((l) => l.owner.categoryId)).toEqual(['q2']);
    expect(emptyBar.derived).toMatchObject({ totals: { q2: 30 } });
    expect((emptyBar.derived as { totals: Record<string, number> }).totals).not.toHaveProperty('q1');
    // An empty row is n/a, not a partial composition, so it does not warn as one.
    expect(codes(emptyBar)).not.toContain('incomplete-composition');
    // null for a part that does not apply made every total partial, and the advice never named 0.
    const absent = { categories: cats2, series: [{ id: 'a', values: [40, null] }, { id: 'b', values: [null, 55] }] };
    const advice = lay('column', absent, { variant: 'stacked', grandTotalLabels: true }).warnings.find((w) => w.code === 'incomplete-composition')?.suggest;
    expect(advice).toMatch(/^Every composition misses a part\. A component known to be zero there .* takes 0/);
  });

  it('keeps a missing funnel stage missing: no total, no conversion through it', () => {
    const data = { categories: [{ id: 's1' }, { id: 's2' }, { id: 's3' }], series: [{ id: 's', values: [100, null, 40] }] };
    for (const layout of ['rows', 'centered']) {
      const g = lay('funnel', data, { layout });
      expect((g.derived as { stageTotals: Record<string, number | null> }).stageTotals.s2).toBeNull();
      expect((g.derived as { conversions: unknown[] }).conversions).toEqual([]);
      expect(codes(g)).toContain('missing-value');
      expect(texts(g).join(' ')).toContain('–');
    }
  });

  // Independently rounded pie labels could add up to 103% when the slices represent a whole.
  it('prints pie shares that total 100% by default and warns if nearest rounding drifts', () => {
    const data = {
      categories: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id })),
      series: [{ id: 's', values: [16.5, 16.5, 16.5, 16.5, 16.5, 17.5] }],
    };
    const shares = (g: Geometry) => texts(g).join(' ').match(/\b\d+%/g)?.sort();
    const pie = lay('pie', data);
    expect(shares(pie)).toEqual(['16%', '16%', '17%', '17%', '17%', '17%']);
    expect(codes(pie)).not.toContain('share-rounding-drift');

    const nearest = lay('pie', data, { rounding: 'nearest' });
    expect(shares(nearest)).toEqual(['17%', '17%', '17%', '17%', '17%', '18%']);
    expect(nearest.warnings).toContainEqual(expect.objectContaining({
      code: 'share-rounding-drift', severity: 'info', message: expect.stringContaining('103%'),
    }));
  });

  // A 100% bar or area chart drew "8%" and "92%" for one whole and warned that its shares sum to 100.3%: the warning rounded
  // each share at its own precision, not at the precision the labels print. A mekko did the same where a chart or series format set the decimals.
  it('sums the shares of the drift warning at the precision the labels print them', () => {
    const categories = [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }, { id: 'w', label: 'West' }];
    const series = [{ id: 'a', label: 'A', values: [500, 300, 83] }, { id: 'b', label: 'B', values: [500, 700, 917] }];
    for (const g of [lay('bar', { categories, series }, { variant: 'stacked100' }), lay('line', { categories, series }, { variant: 'stacked100-area', rounding: 'nearest' })]) {
      expect(texts(g)).toEqual(expect.arrayContaining(['8%', '92%']));
      expect(codes(g)).not.toContain('share-rounding-drift');
    }
    const thirds = ['a', 'b', 'c'].map((id) => ({ id, label: id.toUpperCase(), values: [1, 1, 1] }));
    const drift = (g: Geometry) => g.warnings.find((w) => w.code === 'share-rounding-drift')?.message;
    const bar = lay('bar', { categories, series: thirds }, { variant: 'stacked100' });
    expect(texts(bar).filter((t) => t === '33%')).toHaveLength(9);
    expect(drift(bar)).toContain("99% for 'West'");
    const mekko = lay('mekko', { categories, series: thirds }, { format: '0.0%' });
    expect(texts(mekko).filter((t) => t.endsWith('33.3%'))).toHaveLength(9);
    expect(drift(mekko)).toContain("99.9% for 'West'");
    // A mekko segment prints its share by the format of its series where one exists, not by the chart's.
    const wholePercents = lay('mekko', { categories, series: thirds.map((s) => ({ ...s, format: '0%' })) }, { format: '0.0%' });
    expect(texts(wholePercents).filter((t) => t.endsWith('33%'))).toHaveLength(9);
    expect(drift(wholePercents)).toContain("99% for 'West'");
    const seriesDecimal = lay('mekko', { categories, series: thirds.map((s) => ({ ...s, format: '0.0%' })) });
    expect(texts(seriesDecimal).filter((t) => t.endsWith('33.3%'))).toHaveLength(9);
    expect(drift(seriesDecimal)).toContain("99.9% for 'West'");
  });

  it("bends them on request: rounding 'sum-consistent' prints thirds as 33 + 33 + 34 and lists the moved one", () => {
    const g = lay('pie', { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's', values: [1, 1, 1] }] }, { rounding: 'sum-consistent' });
    expect([texts(g).filter((t) => /(?:\(|· )(33|34)%/.test(t)).map((t) => /(?:\(|· )(\d+)%/.exec(t)![1]).sort(), (g.derived as { roundingAdjustments: unknown[] }).roundingAdjustments])
      .toEqual([['33', '33', '34'], [expect.objectContaining({ part: 'a', nearest: '33%', printed: '34%' })]]);
  });

  // A stack does not force its printed shares to total 100: each share rounds on its own (12% · 30% · 24% · 10% · 12% · 13%),
  // and only rounding: 'nearest' warns that the stack prints 101%.
  it('prints each stacked column share rounded on its own, without a forced total of 100', () => {
    const data = {
      categories: [{ id: 'selected', label: 'Selected' }, { id: 'other', label: 'Other' }],
      series: [290, 740, 610, 260, 287.5, 312.5].map((value, i) => ({
        id: `s${i}`, label: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'][i], values: [value, value],
      })),
    };
    const options = { variant: 'stacked', shareLabels: {} };
    const segments = (g: Geometry, categoryId: string) => g.labels
      .filter((label) => label.kind === 'segment' && label.owner.categoryId === categoryId && !label.hidden)
      .map((label) => label.text);
    const values = ['290', '740', '610', '260', '288', '313'];
    // Default number rule: before "313 12%" (no stack forces its shares to add to 100 by default).
    const rounded = ['290 12%', '740 30%', '610 24%', '260 10%', '288 12%', '313 13%'];
    const all = lay('column', data, options);
    expect(segments(all, 'selected')).toEqual(rounded);
    expect(segments(all, 'other')).toEqual(rounded);
    const selectedOptions = { ...options, labels: { segment: ['absolute', 'percent'] }, shareLabels: { only: ['selected'] } };
    const selected = lay('column', data, selectedOptions);
    expect(segments(selected, 'selected')).toEqual(rounded);
    expect(segments(selected, 'other')).toEqual(values);
    // Removed: reading.rounding named the share moved from 13% to 12%, and the method note said "moved by one step". No share moves by default.
    const nearest = lay('column', data, { ...selectedOptions, rounding: 'nearest' });
    expect(segments(nearest, 'selected')).toEqual([...rounded.slice(0, -1), '313 13%']);
    expect(noteTexts(nearest, ['method'])).toEqual([]);
    expect(nearest.warnings.find((warning) => warning.code === 'share-rounding-drift')?.message).toContain("101% for 'Selected'");
    const formatted = lay('column', data, { ...options, shareLabels: { format: '1.0%' } });
    expect(segments(formatted, 'selected')).toEqual(['290 11.6%', '740 29.6%', '610 24.4%', '260 10.4%', '288 11.5%', '313 12.5%']);
    const hidden = lay('column', data, { ...options, labels: { segment: false } });
    expect(noteTexts(hidden, ['method'])).toEqual([]);
    expect(hidden.derived).not.toHaveProperty('roundingAdjustments');
  });

  // The drift lint summed whole percents while the labels printed the authored decimals, so it named a sum no reader sees.
  it('checks share drift at the decimals of a percent options.format', () => {
    const thirds = { categories: [{ id: 'y' }], series: [{ id: 'a', values: [3334] }, { id: 'b', values: [3333] }, { id: 'c', values: [3333] }] };
    for (const type of ['bar', 'column']) {
      const options = { variant: 'stacked100', rounding: 'nearest', format: '1.00%' };
      expect(texts(lay(type, thirds, options)).join(' ')).toContain('33.34%');
      expect(codes(lay(type, thirds, options))).not.toContain('share-rounding-drift');
      expect(codes(lay(type, thirds, { variant: 'stacked100', rounding: 'nearest', format: '1%' }))).toContain('share-rounding-drift');
    }
  });

  // A percent options.format printed the pie's counts as percent and left the computed shares at whole percents, on bar and column too.
  it('prints computed shares at the decimals of a percent options.format', () => {
    const counts = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's', values: [238.7, 150, 231.3], unit: 'EUR m' }] };
    const pie = lay('pie', counts, { format: '1.0%' });
    expect(texts(pie).join(' ')).toContain('38.5%');
    expect(texts(pie).join(' ')).not.toMatch(/238\.7%/);
    expect(codes(pie)).toContain('percent-format-on-values');
    const stack = { categories: [{ id: 'y' }], series: [{ id: 'a', values: [60.4] }, { id: 'b', values: [39.6] }] };
    for (const type of ['bar', 'column']) expect(texts(lay(type, stack, { variant: 'stacked100', format: '0.0%' }))).toEqual(expect.arrayContaining(['60.4%', '39.6%']));
  });

  // The default share rounding gave a sliver of a 100% bar or area its own decimal ("1.7%", "9.0%" beside "26%").
  // The shares of one whole print at that whole's one precision, each rounded on its own; a share format brings the decimal back.
  it('prints the shares of a 100% bar and a 100% area at the one precision of their whole', () => {
    const segments = (g: Geometry) => g.labels.filter((label) => label.kind === 'segment' && !label.hidden).map((label) => `${label.owner.seriesId} ${label.text}`).sort();
    const bar = { categories: [{ id: 'y', label: 'FY25' }], series: [47.4, 25, 1.7, 2.4, 1.2, 22.3].map((value, i) => ({ id: `s${i}`, values: [value] })) };
    const whole = ['s0 47%', 's1 25%', 's2 2%', 's3 2%', 's4 1%', 's5 22%'];
    expect(segments(lay('bar', bar, { variant: 'stacked100' }))).toEqual(whole);
    expect(segments(lay('bar', bar, { variant: 'stacked100', rounding: 'nearest' }))).toEqual(whole);
    expect(segments(lay('bar', bar, { variant: 'stacked100', shareLabels: { format: '0.0%' } }))).toEqual(['s0 47.4%', 's1 25.0%', 's2 1.7%', 's3 2.4%', 's4 1.2%', 's5 22.3%']);
    const area = lay('line', { categories: ['a', 'b'].map((id) => ({ id, label: id.toUpperCase() })), series: [[65, 70], [26, 21], [9, 9]].map((values, i) => ({ id: `s${i}`, values })) },
      { variant: 'stacked100-area', valueLabels: 'all' });
    expect(texts(area)).toEqual(expect.arrayContaining(['9%']));
    expect(texts(area)).not.toEqual(expect.arrayContaining(['9.0%']));
  });

  // A 100% stack rescales parts that miss 100, and only reading.rounding told the reader. A stack of exact parts gets no note.
  it('lists a hidden method note when a 100% stack rescales shares', () => {
    // Removed: a stack of three thirds noted "moved by one step". No share moves by default, so it gets no note.
    const shares = [59.6, 19.8, 10.7, 5.8, 4.3].map((value, i) => ({ id: `s${i}`, values: [value] }));
    const rescaled = lay('column', { categories: [{ id: 'q', label: 'Sep' }], series: shares }, { variant: 'stacked100', sharesOfOneWhole: true });
    expect(noteTexts(rescaled, ['method']).join(' ')).toContain('Sep: the authored parts do not add up to 100');
    expect(noteTexts(lay('column', { categories: [{ id: 'q' }], series: ['a', 'b'].map((id) => ({ id, values: [50] })) }, { variant: 'stacked100' }), ['method'])).toEqual([]);
  });

  // A bar of direct percents prints them as authored, and the note said each share was divided by the stack total.
  it('adds no rescaling note for a bar of direct percents', () => {
    const direct = lay('bar', { categories: [{ id: 'q', label: 'Sep' }], series: [{ id: 'a', values: [{ pct: 55 }] }, { id: 'b', values: [{ pct: 30 }] }] }, { variant: 'stacked100', sharesOfOneWhole: true });
    expect(noteTexts(direct, ['method'])).toEqual([]);
  });

  // A column of direct percents prints them as authored, and the note said each share was divided by the stack total.
  it('adds no rescaling note for a column of direct percents', () => {
    const direct = lay('column', { categories: [{ id: 'q', label: 'Sep' }], series: [{ id: 'a', values: [{ pct: 55 }] }, { id: 'b', values: [{ pct: 30 }] }] }, { variant: 'stacked100', sharesOfOneWhole: true });
    expect(noteTexts(direct, ['method'])).toEqual([]);
  });

  // Printing method notes through notes.show also printed the hidden share note, and a bar or column that drew before was refused for the extra line.
  it('keeps the draw of a 100% stack when notes.show lists method notes', () => {
    const thirds = { categories: ['q1', 'q2', 'q3'].map((id) => ({ id })), series: ['a', 'b', 'c'].map((id) => ({ id, values: [10, 10, 10] })) };
    const drawn = (type: string, show?: string[]) => render({ spec: { type, data: thirds, options: { variant: 'stacked100', title: 'Mix', source: 'Source: invented', ...(show ? { notes: { show } } : {}) } }, width: 480, height: 220, return: ['svg'] }).body as { ok: boolean };
    for (const type of ['bar', 'column']) expect([type, drawn(type, ['method']).ok]).toEqual([type, drawn(type).ok]);
    expect(drawn('bar', ['method']).ok).toBe(true);
  });

  it('omits a CAGR to a partial period and flags a diff that uses one', () => {
    const categories = [{ id: 'y1', label: '2022', date: '2022-12-31' }, { id: 'y2', label: '2023', date: '2023-12-31' }, { id: 'y3', label: '2024 YTD', date: '2024-12-31', partial: true }];
    const g = lay('column', { categories, series: [{ id: 'a', values: [100, 120, 70] }] }, {
      annotations: [{ kind: 'cagr' }, { kind: 'diff', from: 'y2', to: 'y3' }],
    });
    expect(texts(g).some((t) => t.includes('p.a.'))).toBe(false);
    expect(codes(g)).toEqual(expect.arrayContaining(['cagr-partial-period', 'partial-period-comparison']));
  });

  it('names every drawn pie slice when no legend is drawn, and keys only drawn slices', () => {
    const categories = ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({ id, label: `Name ${id}` }));
    const unkeyed = lay('pie', { categories, series: [{ id: 's', values: [1, 1, 1, 1, 1, 1] }] }, { topN: { n: 10 } });
    for (const c of categories) expect(texts(unkeyed).join(' ')).toContain(c.label);
    const keyed = lay('pie', { categories, series: [{ id: 's', values: [3, 0, 2, null, 1, 1] }] }, { legend: 'bottom' });
    expect(keyed.legend!.items.map((item) => item.id)).toEqual(['A', 'C', 'E', 'F']);
  });

  it('does not sum percentages in a table total, and warns on an authored sum', () => {
    const columns = [{ id: 'label', kind: 'rowLabel' }, { id: 'm', kind: 'value', format: '1.1%' }];
    const rows = [{ id: 't', label: 'Total', role: 'total', children: [{ id: 'a', label: 'A', cells: { m: 12.5 } }, { id: 'b', label: 'B', cells: { m: 8 } }] }];
    expect(texts(lay('table', { columns, rows }))).not.toContain('20.5%');
    const summed = lay('table', { columns: [columns[0], { ...columns[1], aggregate: 'sum' }], rows });
    expect(codes(summed)).toContain('aggregate-non-additive');
    // The parent's own percent format counts too: plain 8 and 10 are no 18.0%.
    const parentPercent = [{ id: 't', label: 'Total', format: '1.0%', children: [{ id: 'a', label: 'A', cells: { m: 8 } }, { id: 'b', label: 'B', cells: { m: 10 } }] }];
    expect(texts(lay('table', { columns: [columns[0], { id: 'm', kind: 'value' }], rows: parentPercent }))).not.toContain('18.0%');
  });

  // Summand rows that differ only in decimals ("$1.2m", "$1.23m") dropped the parent total to a dash, though they add up.
  it('adds a table parent over rows that differ only in decimals, not over rows in another unit', () => {
    const columns = [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value' }];
    const parent = (bFormat: string) => ({ columns, rows: [{ id: 'p', label: 'P', children: [
      { id: 'a', label: 'A', format: '$1.2m', cells: { v: 2_500_000 } }, { id: 'b', label: 'B', format: bFormat, cells: { v: 1_250_000 } }] }] });
    // Default number rule: before "3.8M" (the default parent cell is a set of one).
    expect(texts(lay('table', parent('$1.23m')))).toContain('3.75M');
    expect(texts(lay('table', parent('$500k')))).not.toContain('3.75M');
  });

  it('lets a wrap: true text column take the lines it needs instead of the width', () => {
    // Two lines needed 925 px here.
    const note = 'This is an extremely long free-text comment that explains in painful detail why the number moved, including several sub-clauses, caveats and a reference to the appendix.';
    const g = lay('table', {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', format: '1,234' }, { id: 'n', kind: 'text', wrap: true }],
      rows: [{ id: 'a', label: 'Austria and South Tyrol (including transition areas)', cells: { v: 5, n: note } }],
    }, { size: { width: 720, height: 405 } });
    expect(g.size.width).toBe(720);
  });

  it('reports dropped values, empty charts, ignored totals and averages, and hidden slivers', () => {
    const gaps = { categories: cats2, series: [{ id: 'a', values: [10, null] }, { id: 'b', values: [null, 5] }] };
    expect(codes(lay('dot', gaps))).toContain('missing-value');
    expect(codes(lay('butterfly', gaps, { a: 'a', b: 'b' }))).toContain('missing-value');
    expect(codes(lay('line', { categories: cats2, series: [{ id: 'a', values: [null, null] }] }))).toContain('no-plotted-values');
    expect(codes(lay('column', partial, { grandTotalLabels: true }))).toContain('grand-total-ignored');
    expect(codes(lay('bar', partial, { variant: 'stacked100', averageMarker: true }))).toContain('average-marker-ignored');
    const sliver = { categories: cats2, series: [{ id: 'a', values: [100, 100] }, { id: 'b', values: [1, 2] }] };
    expect(codes(lay('column', sliver, { variant: 'stacked' }))).toContain('sliver-labels-hidden');
    // a thin TOP band prints over its edge, so the withheld sliver is a lower one.
    const lowSliver = { categories: cats2, series: [{ id: 'b', values: [1, 2] }, { id: 'a', values: [100, 100] }] };
    expect(codes(lay('line', lowSliver, { variant: 'stacked-area', valueLabels: 'all' }))).toContain('sliver-labels-hidden');
    // An area drop has no seat a density or a pin could open, so the advice is room or a shorter value.
    expect(lay('line', lowSliver, { variant: 'stacked-area', valueLabels: 'all' }).warnings.find((w) => w.code === 'sliver-labels-hidden')?.suggest).toContain('widen');
  });
});

describe('stack totals', () => {
  const datedCats = [{ id: 'q1', label: 'Q1', date: '2024-12-31' }, { id: 'q2', label: 'Q2', date: '2025-12-31' }];
  const shares = { categories: cats2, series: [{ id: 'web', label: 'Web share %', values: [55, 60] }, { id: 'app', label: 'App share %', values: [30, 25] }] };
  const money = { categories: cats2, series: [{ id: 'web', label: 'Web', values: [55, 60] }, { id: 'app', label: 'App', values: [30, 25] }] };
  const totals = (g: Geometry) => (g.derived as { stackTotals: Record<string, number> }).stackTotals;

  it('derives totals only for a stack whose parts add', () => {
    const grouped = lay('column', shares, { variant: 'grouped' });
    expect(totals(grouped)).toEqual({});
    const undeclared = lay('column', shares, { variant: 'stacked' });
    expect(totals(undeclared)).toEqual({});
    const declared = lay('column', shares, { variant: 'stacked', sharesOfOneWhole: true });
    expect(totals(declared)).toEqual({ q1: 85, q2: 85 });
  });

  it('prints no total, hover share or anchored sum on screen for a stack that does not add', () => {
    const annotations = [{ kind: 'abs', at: 'q1' }, { kind: 'note', at: 'q2', text: 'Launch' }];
    /** Grand-total texts, the abs text, the note and the hover share of Web in Q1. */
    const onScreen = (type: string, data: unknown, options: Record<string, unknown>) => {
      const request = resolveChartRequest({ type, data, options: { title: 't', annotations, ...options } } as never);
      const geometry = layoutResolvedRequest(request) as Geometry;
      const shown = geometry.labels.filter((label) => !label.hidden);
      const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
        .find((entry) => entry.target.owner?.seriesId === 'web' && entry.target.owner?.categoryId === 'q1');
      return {
        totals: shown.filter((label) => label.kind === 'grandTotal').map((label) => label.text),
        abs: shown.filter((label) => label.owner.annotationId === 'abs-1').map((label) => label.text),
        note: shown.some((label) => label.text === 'Launch'),
        share: record?.share?.percent.raw ?? null,
        dropped: geometry.warnings.some((warning) => warning.code === 'bad-anchor' && warning.message.includes('no total')),
      };
    };
    for (const type of ['column', 'bar']) {
      // The column total already prints this value, so its absolute annotation is redundant.
      const abs = type === 'column' ? [] : ['85'];
      expect(onScreen(type, shares, { variant: 'stacked' }), type).toEqual({ totals: [], abs: [], note: true, share: null, dropped: true });
      expect(onScreen(type, shares, { variant: 'stacked', sharesOfOneWhole: true }), type)
        .toMatchObject({ totals: ['85', '85'], abs, note: true, share: expect.closeTo(64.7, 1), dropped: false });
      expect(onScreen(type, money, { variant: 'stacked' }), type)
        .toMatchObject({ totals: ['85', '85'], abs, note: true, share: expect.closeTo(64.7, 1), dropped: false });
    }
    const comboShares = { categories: cats2, series: shares.series.map((series) => ({ ...series, kind: 'column' })) };
    expect(onScreen('combo', comboShares, {})).toMatchObject({ totals: [], abs: [], share: null, dropped: true });
    // An explicit request for totals on such a stack warns instead of printing a sum.
    const asked = lay('column', shares, { variant: 'stacked', grandTotalLabels: true });
    expect(asked.warnings.find((warning) => warning.code === 'grand-total-ignored')?.message).toContain('parts that add');
  });

  it('draws no mean over a stack that does not add, and names sharesOfOneWhole', () => {
    const annotations = [{ kind: 'valueLine', value: 'mean', label: 'Mean' }];
    for (const type of ['column', 'bar']) {
      const means = (data: unknown, extra: Record<string, unknown>) => {
        const g = lay(type, data, { variant: 'stacked', averageMarker: true, annotations, ...extra });
        return {
          // The Ø marker and the mean line, wherever their labels landed.
          lines: g.labels.filter((label) => label.kind === 'valueLine').length,
          warned: g.warnings.filter((w) => (w.code === 'average-marker-ignored' || w.code === 'no-mean') && w.suggest?.includes('sharesOfOneWhole')).map((w) => w.code).sort(),
        };
      };
      expect(means(shares, {}), type).toEqual({ lines: 0, warned: ['average-marker-ignored', 'no-mean'] });
      expect(means(shares, { sharesOfOneWhole: true }), type).toEqual({ lines: 2, warned: [] });
      expect(means(money, {}), type).toEqual({ lines: 2, warned: [] });
    }
  });

  it('gives a bar row totals only where the parts add, and no receipt for a total that is not one', () => {
    const barTotals = (g: Geometry) => (g.derived as { totals: Record<string, number> }).totals;
    const grouped = lay('bar', shares, { variant: 'grouped' });
    expect(barTotals(grouped)).toEqual({});
    const undeclared = lay('bar', shares, { variant: 'stacked' });
    expect(barTotals(undeclared)).toEqual({});
    for (const [data, extra] of [[shares, { sharesOfOneWhole: true }], [money, {}]] as const) {
      const g = lay('bar', data, { variant: 'stacked', ...extra });
      expect(barTotals(g)).toEqual({ q1: 85, q2: 85 });
    }
    // The receipts: a CAGR between two stacks is derived from their totals, so it exists only where they add.
    // A printed stack total is a receipt too, also for shares of one whole (it printed with reading.derived empty).
    const receipts = (data: unknown, extra = {}) => (render({ spec: { type: 'bar', data, options: { title: 't', variant: 'stacked', ...extra },
      annotations: [{ kind: 'cagr', from: 'q1', to: 'q2' }] }, return: ['reading'] }).body as { reading: { derived: { op: string }[] } }).reading.derived.map((entry) => entry.op);
    expect(receipts({ ...shares, categories: datedCats })).toEqual([]);
    expect(receipts({ ...money, categories: datedCats })).toEqual(['sum@1', 'sum@1', 'annotation-cagr@1']);
    expect(receipts({ ...shares, categories: datedCats }, { sharesOfOneWhole: true })).toEqual(['sum@1', 'sum@1', 'annotation-cagr@1']);
    // The receipt adds the raw parts: the pie keeps its total rounded to two decimals (0.01, not 0.011).
    const pie = render({ spec: { type: 'pie', data: { categories: ['a', 'b'], series: [{ id: 's', values: [0.004, 0.007] }] }, options: { title: 't', doughnut: 0.5, format: '0.000' } },
      return: ['reading'] }).body as { reading: { derived: { value: number }[] } };
    expect(pie.reading.derived.map((entry) => entry.value)).toEqual([0.011]);
  });

  it('reports a category-level attainment band on such a stack as a value-less anchor, not an empty band', () => {
    const band = { kind: 'band', style: 'attainment', value: 80 };
    const bandWarnings = (data: unknown, options: Record<string, unknown>) =>
      lay('column', data, { variant: 'stacked', annotations: [band], ...options }).warnings
        .filter((warning) => warning.code === 'bad-anchor' || warning.code === 'band-attainment-empty');
    expect(bandWarnings(shares, {})).toMatchObject([{ code: 'bad-anchor', message: expect.stringContaining('no total'), suggest: expect.stringContaining('sharesOfOneWhole') }]);
    expect(bandWarnings(shares, { sharesOfOneWhole: true })).toEqual([]);
    expect(bandWarnings(money, {})).toEqual([]);
  });

  it('counts { pct } cells as stated in percent', () => {
    const pct = { categories: cats2, series: [{ id: 'web', label: 'Web', values: [{ pct: 55 }, { pct: 60 }] }, { id: 'app', label: 'App', values: [{ pct: 30 }, { pct: 25 }] }] };
    const undeclared = lay('column', pct, { variant: 'stacked' });
    expect(totals(undeclared)).toEqual({});
    expect(undeclared.labels.filter((label) => label.kind === 'grandTotal')).toEqual([]);
    expect(totals(lay('column', pct, { variant: 'stacked', sharesOfOneWhole: true }))).toEqual({ q1: 85, q2: 85 });
  });
});

describe('an empty category in a stack', () => {
  it('reads n/a once on the baseline, none on a drawn column, and stays out of the partial note', () => {
    const fixture = getFixtures('column').find((entry) => entry.id === 'stacked-empty-weeks')!;
    const g = lay('column', fixture.data, fixture.options as Record<string, unknown>);
    expect(noteTexts(g)).toContain('Totals add the known parts only: W34 without Returning.');
    const na = (categoryId: string) => g.labels.filter((l) => l.id.startsWith('na:') && l.owner.categoryId === categoryId && !l.hidden).map((l) => l.id);
    expect([na('w31'), na('w32'), na('w34')]).toEqual([['na:w31'], ['na:w32'], []]);
    expect(g.warnings.find((w) => w.code === 'incomplete-composition')?.message).not.toMatch(/W31|W32/);
    // Bar twin: the empty row is n/a, not a partial row.
    const bar = lay('bar', fixture.data, fixture.options as Record<string, unknown>);
    expect(bar.warnings.find((w) => w.code === 'incomplete-composition')?.message).not.toMatch(/W31|W32/);
    expect(bar.scene.filter((n) => n.t === 'text' && n.part === 'nmMarker').map((n) => n.owner?.categoryId)).toEqual(['w31', 'w32']);
  });
});

describe('a blank category as an annotation anchor', () => {
  // A blank period was read as a total of 0, so a CAGR or a change printed -100% for data nobody has.
  it('prints no growth on a blank end, as a line does, and keeps a real 0', () => {
    const categories = ['2021', '2022', '2023', '2024'].map((id) => ({ id, date: `${id}-12-31` }));
    const grown = (type: string, last: number | null, more: Record<string, unknown> = {}) => {
      const series = [{ id: 'a', ...(type === 'combo' ? { kind: 'column' } : {}), values: [100, 110, 120, last] }];
      const g = lay(type, { categories, series }, { annotations: [{ kind: 'cagr', from: '2021', to: '2024' }], ...more });
      return {
        drawn: g.labels.some((label) => label.owner.annotationId === 'cagr-1' && !label.hidden),
        warned: g.warnings.some((warning) => warning.code === 'bad-anchor'),
      };
    };
    for (const type of ['column', 'bar', 'combo']) {
      expect(grown(type, null), type).toMatchObject({ drawn: false, warned: true });
      expect(grown(type, 0), type).toMatchObject({ drawn: true, warned: false });
    }
    expect(grown('column', null, { variant: 'stacked' })).toMatchObject({ drawn: false, warned: true });
    // A mekko column with an unknown part has no total, so it has no change either.
    const mekko = lay('mekko', { categories: ['A', 'B'], series: [{ id: 'x', values: [100, 120] }, { id: 'y', values: [100, null] }] },
      { annotations: [{ kind: 'diff', from: 'A', to: 'B', mode: 'relative' }] });
    expect(mekko.warnings.some((warning) => warning.code === 'bad-anchor')).toBe(true);
    expect(mekko.labels.some((label) => label.owner.annotationId === 'diff-1' && !label.hidden)).toBe(false);
  });
});

describe('bridged gaps on a line', () => {
  it('dash the bridge and ring each missing point', () => {
    const categories = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    const geometry = lay('line', { categories, series: [{ id: 's', label: 'S', values: [1, null, null, 4], interpolateGaps: true }] });
    const bridge = geometry.scene.find((node) => node.part === 'gapBridge');
    const rings = geometry.scene.filter((node) => node.part === 'gapMarker').map((node) => node.owner.categoryId);
    expect([bridge?.t === 'path' && bridge.dash !== undefined, rings]).toEqual([true, ['b', 'c']]);
  });

  // The highlight lifted the line over its own bridge, so the estimated stretch read as measured.
  it('draw the bridge of a highlighted line over the line', () => {
    const categories = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    const geometry = lay('line', { categories, series: [{ id: 's', values: [1, null, null, 4], interpolateGaps: true }, { id: 'o', values: [2, 2, 3, 3] }] }, { highlight: 's' });
    const order = geometry.scene.map((node) => node.id);
    expect(order.findIndex((id) => id.startsWith('bridge:s'))).toBeGreaterThan(order.indexOf('mark:line:s:0'));
  });
});

// beside an n.m. category, the one valid 100% category drew nothing but two loose shares.
describe('a lone valid 100% category', () => {
  it('draws the lone valid category as a short stacked column', () => {
    const categories = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
    const geometry = lay('line', { categories, series: [{ id: 's1', label: 'S1', values: [60, 40] }, { id: 's2', label: 'S2', values: [-20, 60] }] }, { variant: 'stacked100-area', valueLabels: 'all' });
    const columns = geometry.scene.filter((node) => node.part === 'segment' && node.owner.categoryId === 'b');
    expect(columns).toHaveLength(2);
  });
});

// The key of ratings 1 to 5 named fractions that no cell holds, such as 1.8–2.6.
it('names whole ratings from 1 to 5 in the key of a discrete heatmap', () => {
  const key = (values: number[]) => {
    const geometry = lay('heatmap', { categories: ['a', 'b', 'c', 'd', 'e'], series: [{ id: 'r', label: 'R', values }] }, { title: 't', scale: 'discrete' });
    return [geometry.scene.flatMap((node) => (node.t === 'text' && geometry.legend?.items.some((item) => item.labelId === node.id) ? node.lines : [])), geometry.warnings.some((warning) => warning.code === 'discrete-quintiles')];
  };
  expect(key([1, 2, 3, 4, 5])).toEqual([['1', '2', '3', '4', '5'], false]);
  expect(key([2, 3, 4, 5, 5])[1]).toBe(true);
});

// A heatmap cell the rows mark suppressed was drawn, keyed and counted as plain no data, so a reader could not tell withheld from absent.
describe('heatmap cell states', () => {
  it('names a suppressed cell in the key and the reading, and keeps a plain empty cell no data', () => {
    const rows = [
      { m: 'm1', d: 'a', v: 1.5, s: '' }, { m: 'm2', d: 'a', v: null, s: '' },
      { m: 'm1', d: 'b', v: null, s: 'suppressed' }, { m: 'm2', d: 'b', v: null, s: 'nm' },
    ];
    const { spec } = specFromRows({ type: 'heatmap', options: { title: 't' } }, { rows, columns: { category: 'm', series: 'd', value: 'v', state: 's' } });
    const body = render({ spec, return: ['reading'] }).body as { reading: { values: { byState: Record<string, number> } } };
    const keys = lay('heatmap', (spec as { data: unknown }).data, { title: 't' }).legend?.items.map((item) => item.id).filter((id) => /^scale:\D/.test(id));
    expect([body.reading.values.byState, keys]).toEqual([{ value: 1, missing: 1, suppressed: 1, nm: 1 }, ['scale:none', 'scale:nm', 'scale:suppressed']]);
  });

  // A Harvey matrix drew a missing rating as an empty box that nothing explained.
  it('stripes, dashes and names a missing Harvey rating', () => {
    const geometry = lay('heatmap', { categories: ['a', 'b', 'c'], series: [{ id: 'r', label: 'R', values: [1, null, null], states: [null, null, 'na'] }] }, { variant: 'harvey' });
    expect(geometry.legend?.items.map((item) => item.id)).toEqual(['scale:none', 'scale:na']);
    expect(geometry.scene.filter((node) => node.part === 'cell' && node.t === 'rect' && node.pattern)).toHaveLength(2);
    expect(texts(geometry).filter((text) => text === '–')).toHaveLength(2);
  });

  // A narrow matrix drew none of its numbers and its report said that nothing was left out.
  it.each(['value', 'bubble'])('reports the values a narrow %s matrix has no room for', (variant) => {
    const categories = Array.from({ length: 12 }, (_, ci) => `M${ci}`);
    const series = ['a', 'b', 'c'].map((id, ri) => ({ id, label: id, values: categories.map((_, ci) => 10.25 + ci + ri) }));
    const { body } = render({ spec: { type: 'heatmap', data: { categories, series }, options: { title: 't', variant, format: '1.23%', size: { width: 358 } } } as never, return: ['reading'] });
    const { reading, warnings } = body as { reading: { labelsPlaced: number; omissions: { labelId: string }[] }; warnings: { code: string }[] };
    expect(reading.omissions.filter((omission) => omission.labelId.startsWith('point:'))).toHaveLength(36);
    expect(warnings.filter((warning) => warning.code === 'label-hidden')).toHaveLength(1);
  });

  // A template's old per-cell states stayed on refilled rows, so a cell given a number was refused and a plain empty cell stayed suppressed.
  it('lets the refilled rows decide every cell state, not the template', () => {
    const template = { type: 'heatmap', options: { title: 't' }, data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 'm1', label: 'M1', values: [1, null], states: [null, 'suppressed'] }] } };
    const rows = [{ c: 'a', s: 'm1', v: null }, { c: 'b', s: 'm1', v: 2 }];
    const { spec } = specFromRows(template as never, { rows, columns: { category: 'c', series: 's', value: 'v' } });
    const series = (spec as { data: { series: { states?: unknown }[] } }).data.series[0]!;
    expect(series.states).toBeUndefined();
  });
});

// The n.m. text of a variance category ran past the canvas edge when its category sat at the plot edge.
describe('variance n.m. text', () => {
  it('stays inside the plot on a narrow canvas', () => {
    const categories = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => ({ id, label: id.toUpperCase() }));
    const actual = [14, 11.2, 9.8, 7.6, 6, 4.5, 2.9, 8.8, 0.4];
    const plan = [13, 10.4, 9, 7, 6.2, 4.6, 3, 10, 0];
    const geometry = lay('variance', { categories, series: [
      { id: 'ac', label: 'Actual', scenario: 'AC', values: actual },
      { id: 'pl', label: 'Plan', scenario: 'PL', role: 'reference', values: plan },
    ] }, { variant: 'relative', variance: { of: 'ac', vs: 'pl' }, unit: 'EUR m', size: { width: 343, height: 258, unit: 'px' } });
    const node = geometry.scene.find((n) => n.t === 'text' && n.id === 'nm:i');
    if (node?.t !== 'text') throw new Error('no n.m. text');
    const width = Math.max(...node.lines.map((line) => measureText(line, node.font).width));
    const { plot } = geometry;
    expect([node.x - width / 2 >= plot.x - 0.01, node.x + width / 2 <= plot.x + plot.w + 0.01]).toEqual([true, true]);
  });
});

// The reading called a printed Likert net or share and a printed Pareto cumulative share "Not displayed": their labels named no claim.
it('reads the printed text of Likert nets and shares and of Pareto cumulative shares', () => {
  for (const [type, id, claimPrefix] of [['likert', 'employee-engagement-5pt', /^likert:(net|share):/], ['pareto', 'revenue-concentration', /^pareto:cumshare:/]] as const) {
    const fixture = getFixtures(type).find((item) => item.id === id)!;
    const request = resolveChartRequest({ type, data: fixture.data, options: fixture.options as object } as never);
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error(`${id} refused`);
    const reading = chartReading({ name: id, type, request, geometry, claims: claimsForChart(type, geometry) });
    const printed = geometry.labels.flatMap((label) => label.hidden ? [] : (label.claimIds ?? []).filter((claimId) => claimPrefix.test(claimId)).map((claimId) => ({ claimId, text: label.text })));
    expect(printed.length, id).toBeGreaterThan(type === 'likert' ? 7 : 1);
    for (const label of printed) {
      const entry = reading.derived.find((item) => item.claimId === label.claimId);
      expect([entry?.displayed, entry?.visible], label.claimId).toEqual([label.text, true]);
    }
  }
});

// The reading called the share the vital few reach "Not displayed" although the curve, the threshold rule or the key prints it.
it('reads the Pareto vital-few share where the curve, the threshold rule or the key prints it', () => {
  const causes = (values: number[]) => ['Late delivery', 'Damaged box', 'Wrong item', 'Missing part', 'Billing error', 'Other']
    .map((label, i) => ({ id: label.toLowerCase().replace(' ', '-'), label, value: values[i] }));
  const cases = [
    [causes([50, 25, 10, 8, 4, 3]), {}, 'label:point:pareto:cumulative:wrong-item', '85%'],
    [causes([50, 30, 8, 6, 4, 2]), {}, 'label:valueLine:pareto:threshold', '80%'],
    [causes([50, 25, 10, 8, 4, 3]), { cumulative: false }, undefined, 'Top three: 85%'],
  ] as const;
  for (const [items, options, nodeId, text] of cases) {
    const request = resolveChartRequest({ type: 'pareto', data: { items }, options: { ...options, size: { width: 720, height: 420 } } } as never);
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error('pareto refused');
    const claims = claimsForChart('pareto', geometry);
    const reading = chartReading({ name: 'pareto', type: 'pareto', request, geometry, claims });
    const claim = claims.find((item) => item.id === 'pareto:vitalFew');
    const node = geometry.scene.find((item) => item.t === 'text' && item.id === claim?.nodeId);
    const entry = reading.derived.find((item) => item.claimId === 'pareto:vitalFew');
    expect([node?.t === 'text' ? node.lines.join(' ') : undefined, entry?.displayed, entry?.visible], text).toEqual([text, text, true]);
    if (nodeId) expect(claim?.nodeId).toBe(nodeId);
  }
});

/** Lays out one request and returns its geometry, claims and reading. */
function readChart(type: string, data: object, options: object) {
  const request = resolveChartRequest({ type, data, options: { ...options, size: { width: 720, height: 420 } } } as never);
  const geometry = layoutResolvedRequest(request);
  if (geometry.refused) throw new Error(`${type} refused`);
  const claims = claimsForChart(type, geometry);
  return { geometry, claims, reading: chartReading({ name: type, type, request, geometry, claims }) };
}

// The reading called every printed pyramid share "Not displayed": the value labels named no claim.
it('reads the printed text of each pyramid share', () => {
  const bands = ['Under 30', '30 to 49', '50 and over'].map((label, i) => ({ id: `b${i}`, from: i * 20, to: i * 20 + 20, label }));
  const { geometry, reading } = readChart('pyramid', { bands, groups: [{ id: 'east', label: 'East', values: [120, 300, 180] }, { id: 'west', label: 'West', values: [90, 250, 260] }] }, { basis: 'shareOfTotal' });
  const shares = reading.derived.filter((entry) => entry.claimId.startsWith('pyramid:share:'));
  expect(shares.length).toBe(6);
  for (const entry of shares) {
    const label = geometry.labels.find((item) => item.claimIds?.includes(entry.claimId));
    expect([entry.displayed, entry.visible], entry.claimId).toEqual([label?.text, true]);
    expect(entry.displayed).toBe(`${Number(entry.value).toFixed(1)}%`);
  }
});

// The reading called the trend slope and r² "Not displayed" although the scatter key prints both.
it('reads the scatter trend slope and r² from the key', () => {
  const points = [[10, 52], [20, 61], [30, 75], [40, 79], [50, 94]].map(([x, y], i) => ({ id: `p${i}`, label: `Store ${i + 1}`, x, y }));
  const { geometry, claims } = readChart('scatter', { points }, { trend: { label: 'Linear trend' } });
  const key = geometry.legend?.items.find((item) => item.id === 'trend:all');
  const node = geometry.scene.find((item) => item.t === 'text' && item.id === key?.labelId);
  if (node?.t !== 'text') throw new Error('no trend key');
  // Default number rule: before "slope 1.0, r² 0.98" (each statistic prints three digits).
  expect(node.lines.join(' ')).toContain('slope 1.02, r² 0.979');
  for (const part of ['slope', 'r2']) expect(claims.find((claim) => claim.id === `scatter:trend:all:${part}`)?.output.displayed).toBe(node.lines.join(' '));
});

// A stack total claim exists only where its label request names it: a total request that forgets the name drops the number from the reading.
it('reads each printed stack total of column, bar, mekko and pie from its label', () => {
  const categories = [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }, { id: 'west', label: 'West' }];
  const series = [{ id: 'retail', label: 'Retail', values: [42, 38, 46] }, { id: 'online', label: 'Online', values: [18, 24, 16] }];
  const cases: [string, object, object][] = [
    ['column', { categories, series }, { variant: 'stacked', grandTotalLabels: true }],
    ['bar', { categories, series }, { variant: 'stacked', grandTotalLabels: true }],
    ['mekko', { categories, series }, {}],
    ['pie', { categories, series: [{ id: 'sales', label: 'Sales', values: [42, 38, 46] }] }, { doughnut: 0.6 }],
  ];
  for (const [type, data, options] of cases) {
    const { geometry, claims } = readChart(type, data, options);
    const totals = geometry.labels.filter((label) => (label.kind === 'grandTotal' || label.kind === 'total') && !label.hidden);
    expect(totals.length, type).toBeGreaterThan(0);
    for (const label of totals) {
      const id = `stack:total:${label.id.replace(/^(grandTotal|total):/, '')}`;
      expect(claims.find((claim) => claim.id === id)?.output.displayed, `${type} ${id}`).toBe(label.lines.join(' '));
    }
  }
});

// A Likert share that rounds to zero or belongs to an excluded neutral is not printed; the chart must say so, or the census reads it as a lost number.
it('names every Likert claim at a label or states it as unprinted', () => {
  const scale = [{ id: 'no', label: 'Disagree' }, { id: 'mid', label: 'Neutral', role: 'neutral' }, { id: 'yes', label: 'Agree' }];
  const items = [{ id: 'pay', label: 'Pay is fair', values: [1, 300, 699] }, { id: 'tools', label: 'Tools work', values: [400, 200, 400] }];
  for (const options of [{ values: 'counts', neutral: 'exclude' }, { values: 'counts', summary: 'none' }]) {
    const { geometry, claims } = readChart('likert', { scale, items }, options);
    const named = new Set([...geometry.labels.flatMap((label) => label.claimIds ?? []), ...unprintedClaims(geometry)]);
    expect(claims.filter((claim) => !named.has(claim.id)).map((claim) => claim.id), JSON.stringify(options)).toEqual([]);
  }
});

// Labels turned off hide every Likert share and net, but the chart did not state them as unprinted, so the reading held numbers no text prints.
it('states Likert shares and nets as unprinted when labels turn them off', () => {
  const scale = [{ id: 'no', label: 'Disagree' }, { id: 'mid', label: 'Neutral', role: 'neutral' }, { id: 'yes', label: 'Agree' }];
  const items = [{ id: 'pay', label: 'Pay is fair', values: [100, 300, 600] }, { id: 'tools', label: 'Tools work', values: [400, 200, 400] }];
  for (const labels of [false, { grandTotal: false }, { segment: false }]) {
    const { geometry, claims } = readChart('likert', { scale, items }, { values: 'counts', summary: 'net', labels });
    const named = new Set([...geometry.labels.filter((label) => !label.hidden).flatMap((label) => label.claimIds ?? []), ...unprintedClaims(geometry)]);
    expect(claims.filter((claim) => !named.has(claim.id)).map((claim) => claim.id), JSON.stringify(labels)).toEqual([]);
  }
});

// A display switch hid the text of a funnel conversion, a gantt today date or event, or a line or scatter trend's slope and r², but the chart did not state the claim as unprinted, so the reading held numbers no text prints.
it('states a claim as unprinted when a display switch hides its text', () => {
  const funnel = { categories: [{ id: 'leads', label: 'Leads' }, { id: 'calls', label: 'Calls' }, { id: 'deals', label: 'Deals' }], series: [{ id: 'n', label: 'People', values: [1000, 400, 120] }] };
  const gantt = { rows: [{ id: 'build', label: 'Build', items: [{ id: 'b', kind: 'bar', start: '2026-01-05', end: '2026-06-26' }, { id: 'go', kind: 'milestone', start: '2026-04-06', label: 'Go live' }] }] };
  const line = { categories: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id, label: id })), series: [{ id: 'a', label: 'Sales', values: [20, 28, 25, 45] }, { id: 'b', label: 'Costs', values: [30, 26, 22, 18] }] };
  const points = [[1, 2], [2, 3.5], [3, 3.9], [4, 6], [5, 5.6], [6, 8]].map(([x, y], i) => ({ id: `p${i}`, group: i < 3 ? 'low' : 'high', x, y }));
  const scatter = { groups: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], points };
  const cases: [string, object, object][] = [
    ['funnel', funnel, { labels: false }],
    ['funnel', funnel, { variant: 'centered', labels: false }],
    ['gantt', gantt, { today: '2026-03-02', labels: false, annotations: [{ id: 'review', kind: 'event', at: 'go', label: 'Board review' }] }],
    ['line', line, { trend: true, legend: 'none' }],
    ['scatter', scatter, { trend: { groups: 'each' }, legend: 'none' }],
  ];
  for (const [type, data, options] of cases) {
    const { geometry, claims } = readChart(type, data, options);
    const texts = new Set(geometry.scene.flatMap((node) => (node.t === 'text' ? [node.id] : [])));
    const named = new Set([...geometry.labels.flatMap((label) => label.claimIds ?? []), ...unprintedClaims(geometry),
      ...geometry.annotations.filter((annotation) => annotation.labelId).map((annotation) => `annotation:${annotation.id}`)]);
    expect(claims.length, type).toBeGreaterThan(0);
    expect(claims.filter((claim) => !named.has(claim.id) && !(claim.nodeId && texts.has(claim.nodeId))).map((claim) => claim.id), `${type} ${JSON.stringify(options)}`).toEqual([]);
  }
});

// Option ids may contain ':', so a share claim id can collide with another option or row; the reading must never quote another value's text.
it('never reads a Likert share with the text of another option or row', () => {
  const inputs = [
    { scale: [{ id: 'x:pos', label: 'Disagree' }, { id: 'middle', label: 'Neutral', role: 'neutral' }, { id: 'x', label: 'Agree' }], items: [{ id: 'q', values: [20, 30, 50] }] },
    { scale: [{ id: 'b:c', label: 'Disagree' }, { id: 'neutral', role: 'neutral' }, { id: 'c', label: 'Agree' }], items: [{ id: 'a', values: [20, 30, 50] }, { id: 'a:b', values: [10, 20, 70] }] },
  ];
  for (const data of inputs) {
    const request = resolveChartRequest({ type: 'likert', data, options: { values: 'counts', size: { width: 1000, height: 700 } } } as never);
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error('likert refused');
    const reading = chartReading({ name: 'likert', type: 'likert', request, geometry, claims: claimsForChart('likert', geometry) });
    const shown = reading.derived.filter((entry) => entry.claimId.startsWith('likert:share:') && entry.visible);
    expect(shown.length).toBeGreaterThan(1);
    for (const entry of shown) expect(entry.displayed, entry.claimId).toBe(`${entry.value}%`);
  }
});

// Labels joined with ':' can share an id ('conv:a:b:c' for a→b:c and a:b→c): a claim read through that id quoted the other label's number.
it('never reads a funnel rate or Likert share from another label with the same id', () => {
  const cases = [
    ['funnel', { categories: ['a', 'b:c', 'a:b', 'c'].map((id) => ({ id, label: `Stage ${id}` })), series: [{ id: 's', label: 'Leads', values: [100, 50, 40, 10] }] }, { variant: 'rows' }, [[claimId('funnel:conv', 'a', 'b:c'), '50% advance'], [claimId('funnel:conv', 'a:b', 'c'), '25% advance']]],
    ['likert', { scale: [{ id: 'a', label: 'Disagree' }, { id: 'neutral', label: 'Neutral', role: 'neutral' }, { id: 'a:a', label: 'Agree' }], items: [{ id: 'a', values: [20, 30, 50] }, { id: 'a:a', values: [70, 20, 10] }] }, { values: 'counts' }, [[claimId('likert:share', 'a', 'a:a'), '50%'], [claimId('likert:share', 'a:a', 'a'), '70%']]],
  ] as const;
  for (const [type, data, options, expected] of cases) {
    const request = resolveChartRequest({ type, data, options: { ...options, size: { width: 1200, height: 800 } } } as never);
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error(`${type} refused`);
    const claims = claimsForChart(type, geometry);
    expect(expected.map(([id]) => [id, claims.find((claim) => claim.id === id)?.output.displayed]), type).toEqual(expected);
  }
});

// One printed number can be two claims (a Pareto vital-few share is also its cumulative share): both must read that label.
it('binds every claim a label names to that label', () => {
  const data = { items: [{ id: 'open', type: 'total', value: 100 }, { id: 'gain', value: 20 }, { id: 'mid', type: 'total' }, { id: 'close', type: 'total' }] };
  // The host prints the equal mid and closing totals once, on the closing label.
  const hostClaims: HostClaims = (request) => request.kind !== 'total' ? undefined
    : request.owner.categoryId === 'close' ? ['wf:total:mid', 'wf:total:close'] : request.owner.categoryId === 'open' ? ['wf:total:open'] : undefined;
  const geometry = layoutWaterfall(data as never, { size: { width: 600, height: 400 }, [HOST_CLAIMS]: hostClaims } as never);
  const close = geometry.labels.find((label) => label.id === 'total:close')!;
  const claims = claimsForChart('waterfall', geometry as never);
  for (const id of ['wf:total:mid', 'wf:total:close']) expect(claims.find((claim) => claim.id === id)?.output.displayed, id).toBe(close.text);
});

// Ids joined with ':' collided ('a' + 'b:c' and 'a:b' + 'c'): two printed Likert shares then shared one id and both read "Not displayed".
it('keeps claim ids apart when a part holds the separator', () => {
  expect([claimId('likert:share', 'a', 'b'), claimId('likert:share', 'a', 'b:c')]).toEqual(['likert:share:a:b', 'likert:share:a:b\\:c']);
  const data = { scale: [{ id: 'b:c', label: 'Disagree' }, { id: 'neutral', role: 'neutral' }, { id: 'c', label: 'Agree' }], items: [{ id: 'a', values: [20, 30, 50] }, { id: 'a:b', values: [10, 20, 70] }] };
  const request = resolveChartRequest({ type: 'likert', data, options: { values: 'counts', size: { width: 1000, height: 700 } } } as never);
  const geometry = layoutResolvedRequest(request);
  if (geometry.refused) throw new Error('likert refused');
  const derived = chartReading({ name: 'likert', type: 'likert', request, geometry, claims: claimsForChart('likert', geometry) }).derived;
  const read = (id: string) => [derived.filter((entry) => entry.claimId === id).length, derived.find((entry) => entry.claimId === id)?.displayed];
  expect([read(claimId('likert:share', 'a', 'b:c')), read(claimId('likert:share', 'a:b', 'c'))]).toEqual([[1, '20%'], [1, '70%']]);
});

// The reading called every printed box median, quartile and n "Not displayed": their labels named no claim.
it('reads the printed median, quartiles and n of each box from its labels', () => {
  const groups = [{ id: 'north', label: 'North', observations: [12, 15, 18, 21, 24, 27, 30, 33, 36, 60] }, { id: 'south', label: 'South', observations: [8, 10, 14, 16, 19, 22, 25, 28, 31, 34] }];
  const { geometry, claims } = readChart('box', { groups }, { boxValues: 'all' });
  for (const [stat, label] of [['median', 'median'], ['q1', 'stat'], ['q3', 'stat'], ['n', 'boxN']]) {
    for (const group of groups) {
      const id = label === 'stat' ? `stat:${group.id}:${stat}` : `${label}:${group.id}`;
      const text = geometry.labels.find((item) => item.id === id && !item.hidden)?.lines.join(' ');
      expect([text === undefined, claims.find((claim) => claim.id === `box:${stat}:${group.id}`)?.output.displayed], id).toEqual([false, text]);
    }
  }
});

// The reading called the real value of a clipped scatter point and the count of a captioned quadrant "Not displayed", although the point's name and the caption print them.
it('reads the real value of a clipped point and a quadrant count from their labels', () => {
  const points = [['Harbour', 20, 300], ['Old Town', 35, 420], ['Airport', 58, 2400], ['Outlet', 65, 510], ['Retail Park', 80, 640]]
    .map(([label, x, y]) => ({ id: String(label).toLowerCase().replace(' ', '-'), label, x, y }));
  const { claims } = readChart('scatter', { points }, { valueAxis: { clamp: { max: 1000 } }, quadrants: { x: 50, y: 450, labels: { tr: 'Stars' } } });
  const read = (id: string) => claims.find((claim) => claim.id === id)?.output.displayed;
  expect([read('scatter:clipped:y:max:airport'), read('scatter:quadrant:count:tr')]).toEqual(['Airport 2,400', 'Stars n = 3']);
});

// A member row with laid-out children prints only its label, yet the reading left its value claims and its change lines unbound, neither drawn nor stated unprinted.
it('states the claims of a label-only dimswitch row as unprinted and binds a drawn cell to its text', () => {
  const fixture = (getFixtures('dimswitch') as { id: string; data: unknown; options?: Record<string, unknown> }[]).find((item) => item.id === 'statement-operators')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'dimswitch', data: fixture.data, options: { ...fixture.options, size: { width: 960 } } } as never)) as Geometry;
  const claims = new Map(claimsForChart('dimswitch', geometry).map((claim) => [claim.id, claim]));
  const unprinted = new Set(unprintedClaims(geometry));
  const id = (rowId: string, colId: string) => `dimswitch:${JSON.stringify([rowId, colId, 'calc'])}`;
  const member = JSON.stringify(['by-member', 'stores']);
  for (const claimed of [id(member, 'range'), id(member, 'w1'), id(`${member}:change`, 'w1')]) {
    expect([claims.has(claimed), claims.get(claimed)?.nodeId, unprinted.has(claimed)], claimed).toEqual([true, undefined, true]);
  }
  const drawn = claims.get(id(JSON.stringify(['by-member', 'stores', 'orders']), 'w1'))!;
  const node = geometry.scene.find((item) => item.id === drawn.nodeId && item.t === 'text') as { lines: string[] } | undefined;
  expect([node?.lines.join(' '), unprinted.has(drawn.id)]).toEqual([drawn.output.displayed, false]);
  expect(drawn.output.displayed).not.toBe('');
});

// The reading quoted cohort rates that the matrix had no room to print. Each rate must read as its cell prints it: with its percent sign, or not at all.
it('reads each cohort rate from the value the matrix prints, or nothing where it prints none', () => {
  const cohorts = Array.from({ length: 12 }, (_, i) => ({ id: `w${i + 1}`, label: `Week ${i + 1}`, active: Array.from({ length: 12 - i }, (_, t) => Math.round(800 * 0.88 ** t)) }));
  const texts = new Set<string>();
  for (const options of [{ size: { width: 720, height: 420 } }, { size: { width: 480, height: 420 }, unit: '% of cohort base' }, { size: { width: 400, height: 500 } }]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'cohort', data: { cohorts }, options } as never)) as Geometry;
    for (const claim of claimsForChart('cohort', geometry)) {
      const [, row, period] = claim.id.split(':');
      const label = geometry.labels.find((item) => item.id === `point:${row === 'average' ? 'weighted-average' : row}:${period}` && !item.hidden);
      expect(claim.output.displayed, `${claim.id} at ${options.size.width}`).toBe(label?.lines.join(' ') ?? '');
      texts.add(claim.output.displayed.includes('%') ? '%' : claim.output.displayed === '' ? 'none' : 'bare');
    }
  }
  expect([...texts].sort()).toEqual(['%', 'none']);
});

// A child sum within float noise of the author's total took the total cell's text, so the reading printed 1,000,000,000.0 for a sum of 1,000,000,000.5.
it('ties a reconciled table total to its cell only where the sum prints as the cell does', () => {
  const data = {
    columns: [{ id: 'label', kind: 'rowLabel', label: 'Region' }, { id: 'rev', kind: 'value', label: 'Revenue', format: '1,234.5' }],
    rows: [{ id: 'all', label: 'All regions', cells: { rev: 1_000_000_000 }, children: [
      { id: 'north', label: 'North', cells: { rev: 600_000_000.25 } }, { id: 'south', label: 'South', cells: { rev: 400_000_000.25 } }] }],
  };
  const read = (rev: number) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'table', data: { ...data, rows: [{ ...data.rows[0], cells: { rev } }] }, options: {} } as never)) as Geometry;
    const claim = claimsForChart('table', geometry).find((item) => item.id === 'table:all:rev:reconciliation')!;
    return [claim.output.displayed, claim.nodeId ?? null, unprintedClaims(geometry).includes(claim.id)];
  };
  expect(read(1_000_000_000)).toEqual(['1,000,000,000.5', null, true]);
  expect(read(1_000_000_000.5)).toEqual(['1,000,000,000.5', 'cell:all:rev', false]);
});

// A reconciliation a missing child stopped listed only the children with values, so the reading held a sum that recomputed to a number while it stated none.
it('names the missing child in a table reconciliation that a missing child stops', () => {
  const data = {
    columns: [{ id: 'label', kind: 'rowLabel', label: 'Region' }, { id: 'rev', kind: 'value', label: 'Revenue', format: '1,234' }],
    rows: [{ id: 'all', label: 'All regions', cells: { rev: 900 }, children: [
      { id: 'north', label: 'North', cells: { rev: 400 } }, { id: 'south', label: 'South', cells: { rev: null } }] }],
  };
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'table', data, options: {} } as never)) as Geometry;
  const claim = claimsForChart('table', geometry).find((item) => item.id === 'table:all:rev:reconciliation')!;
  expect(claim.output.raw).toBeNull();
  expect(claim.inputs).toEqual([{ ref: 'north:rev', value: 400 }, { ref: 'south:rev', value: null, state: 'missing' }]);
});

// Nulls before the first and after the last value drew a row of hollow rings at the foot of a line spark, level with the series minimum, so they read as values.
it('leaves the periods outside a spark line empty and keeps their records', () => {
  const data = { values: [null, null, 5, null, 9, null] };
  const request = resolveChartRequest({ type: 'sparkline', data, options: {} } as never);
  const geometry = layoutResolvedRequest(request) as Geometry;
  expect(geometry.scene.filter((node) => node.part === 'sparkGap' && node.t === 'circle').map((node) => node.owner.categoryId)).toEqual(['p4']);
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: claimsForChart('sparkline', geometry) });
  expect(records.map((record) => record.value.raw)).toEqual(data.values);
  const card = (kind: string) => layoutResolvedRequest(resolveChartRequest({ type: 'kpi', data: { label: 'Orders', value: 9, spark: { kind, values: data.values } }, options: {} } as never)) as Geometry;
  const rings = (kind: string) => card(kind).scene.filter((node) => node.part === 'sparkGap' && node.t === 'circle').length;
  expect([rings('line'), rings('area'), rings('column')]).toEqual([1, 1, 4]);
});

// A funnel and a slope left a reference series out of the picture and said nothing.
it('names the reference series that a funnel or a slope does not draw', () => {
  const data = { categories: ['2024', '2025'], series: [{ id: 'now', values: [80, 60], negative: [10, 20] }, { id: 'before', role: 'reference', values: [70, 50], negative: [20, 30] }] };
  for (const [type, variant] of [['funnel', 'rows'], ['funnel', 'centered'], ['slope', undefined], ['slope', 'diverging']] as const) {
    const ignored = lay(type, data, variant ? { variant } : {}).warnings.filter((w) => w.code === 'reference-ignored');
    expect(ignored.map((w) => w.message), `${type} ${variant}`).toEqual([expect.stringContaining('(before)')]);
  }
});
