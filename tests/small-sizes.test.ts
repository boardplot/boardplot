import ReaderBox from '../src/react/ReaderBox';
import { resolveTheme as readerTheme } from '../src/core/theme';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import '../src/core/charts';
import '../src/core/geo/packs/dach';
import { getChart } from '../src/core/registry';
import { getFixtures, getRefusalExamples } from '../src/fixtures';
import { canDraw, measure } from '../src/index';
import { layoutContainerRequest } from '../src/react/containerLayout';
import { layoutResolvedRequest, measureLayout, measureResolvedRequest, resolveChartRequest } from '../src/core/request';
import { typeClassCap } from '../src/core/theme';
import { NARROW_FORM } from '../src/core/sizing';
import { interactionRecords } from '../src/core/a11y/records';
import { BoardplotTheme } from '../src/react/BoardplotTheme';
import { layoutDiagram } from '../src/core/charts/diagram/layout';
import type { DiagramData, DiagramMarks } from '../src/core/types/diagram';
import { boundsOf, rectLineDistance, rectsOverlap } from '../src/core/geometry';
import type { SlopeChartData } from '../src/core/types/data';
import type { Geometry, LayoutResult } from '../src/core/types/scene';
import { cutLabels } from '../src/core/label/omissions';
import { render } from '../src/cli/render';
import { measure as cliMeasure } from '../src/cli/measure';
import { callTool } from '../src/mcp/server';
// @ts-expect-error The scorecard script has no declaration file.
import { applyRepair } from '../scripts/layout-scorecard.mjs';

const scatterCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/core/charts/scatter/layout', async original => {
  const module = await original<typeof import('../src/core/charts/scatter/layout')>();
  return { ...module, layoutScatter: (...args: Parameters<typeof module.layoutScatter>) => {
    scatterCalls.count++;
    return module.layoutScatter(...args);
  } };
});

const barLayoutCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/core/charts/bar/rows', async original => {
  const module = await original<typeof import('../src/core/charts/bar/rows')>();
  return { ...module, layoutBarRows: (...args: Parameters<typeof module.layoutBarRows>) => {
    barLayoutCalls.count++;
    return module.layoutBarRows(...args);
  } };
});

// The larger axis text on a narrow card needs one more pixel. Only measurement needs to lay out that card.
it('draws a bar once and verifies its narrow width on measurement', () => {
  const data = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 's', values: [3, 7] }] };
  const options = { size: { width: 960, height: 400 }, margin: { left: 220, right: 24 }, theme: { overrides: { type: { scale: { S: { axis: 24 } } } } } };
  const request = resolveChartRequest({ type: 'bar', data, options });
  barLayoutCalls.count = 0;
  const drawn = layoutResolvedRequest(request);
  expect(barLayoutCalls.count).toBe(1);
  expect(drawn.sizing!.minWidth).toBe(280);
  expect(measureResolvedRequest(request).geometry!.sizing!.minWidth).toBe(281);
  expect(measureLayout(request, drawn).minWidth).toBe(281);
});

// Plot-height advice must not repeat the layout on every dashboard render or resize.
it('renders a short scatter without extra layouts for plot-height advice', () => {
  const fixture = getFixtures('scatter').find(f => f.id === 'option-info-grid')!;
  const request = { type: 'scatter', data: fixture.data, options: { ...fixture.options, size: { width: 400, height: 300 } } };
  scatterCalls.count = 0;
  const result = layoutResolvedRequest(resolveChartRequest(request));
  expect(result.warnings.some(w => w.code === 'plot-under-floor')).toBe(true);
  expect(scatterCalls.count).toBe(1);
  // The layout draws and estimates a height: a patch that was not drawn is left to measure.
  expect(result.warnings.find(w => w.code === 'plot-under-floor')!.fix).toBeUndefined();
  const verified = measure(request).warnings.find(w => w.code === 'plot-under-floor')!;
  const repaired = render({ spec: applyRepair(request, verified.fix) }).body as any;
  expect(repaired.ok).toBe(true);
  expect(repaired.warnings.some((w: any) => w.code === 'plot-under-floor')).toBe(false);
});

// A short card draws small bubbles, and the size key printed its two values over each other.
it('keeps the two values of a bubble size key apart on a short card', () => {
  const points = [[5, 13, 180], [7, 37, 220], [5, 89, 5], [20, 85, 50], [11, 76, 60], [39, 89, 150], [41, 25, 40], [72, 45, 210], [92, 50, 160], [82, 32, 15], [19, 38, 110], [92, 5, 120]]
    .map(([x, y, size], i) => ({ id: `p${i}`, label: `Region ${i}`, x, y, size }));
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'scatter', data: { points }, options: { target: 'dashboard', title: 'Quality rises with price', axisTitles: { x: 'Price', y: 'Quality' }, size: { width: 480, height: 280 } } } as never)) as Geometry;
  const values = geometry.scene.filter((node) => node.part === 'sizeKeyValue') as Array<{ y: number; font: { size: number } }>;
  expect(values).toHaveLength(2);
  expect(values[1]!.y - values[0]!.y).toBeGreaterThanOrEqual(values[0]!.font.size);
});

// The taller key took the only seat of a bubble's name.
it('keeps every bubble name where the size key has no room to grow', () => {
  const { data, options, annotations } = getFixtures('scatter').find((fixture) => fixture.id === 'portfolio-bubbles')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'scatter', data, annotations, options: { ...options, target: undefined, size: { width: 460, height: 340 } } } as never)) as Geometry;
  expect(geometry.labels.find((label) => label.id === 'point:railbridge')?.hidden).toBeUndefined();
});

const shortCombo = {
  type: 'combo', data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [
    { id: 'r', label: 'Revenue', kind: 'column', values: [10, 12, 14, 13] },
    { id: 'm', label: 'Margin', kind: 'line', axis: 'secondary', values: [0.2, 0.22, 0.25, 0.24] },
  ] }, options: { title: 'Revenue and margin', size: { width: 480, height: 200 }, secondaryAxis: { acknowledge: true as const } },
};

// Prevents furniture advice from blaming notes when the drawn event key takes the most height.
it('names the event key as the costliest furniture row', () => {
  const fixture = getFixtures('combo').find(f => f.id === 'revenue-events-key-title')!;
  const body = render({ spec: { type: 'combo', data: fixture.data, options: fixture.options, annotations: fixture.annotations } }).body as any;
  expect(body.ok).toBe(true);
  const warning = body.warnings.find((warning: any) => warning.code === 'furniture-budget');
  expect(warning?.message).toContain('event key row costs the most at 139px.');
  expect(warning?.suggest).toContain('event');
  expect(warning?.suggest).not.toContain('footnotes');
});

// Prevents an automatic height from breaking the furniture budget when a taller ladder height keeps it.
it('grows an automatic height inside the ladder until the furniture budget holds', () => {
  const fixture = getFixtures('mekko').find(f => f.id === 'unit-cost-staircase')!;
  const body = render({ spec: { type: 'mekko', data: fixture.data, options: { ...fixture.options, size: { width: 720 } } } }).body as any;
  expect(body.ok).toBe(true);
  expect(body.warnings.map((warning: any) => warning.code)).not.toContain('furniture-budget');
  expect(body.size.height).toBeGreaterThan(442);
  expect(body.size.height).toBeLessThanOrEqual(541);
  expect(measure({ type: 'mekko', data: fixture.data, options: { ...fixture.options, size: { width: 720 } } } as never).naturalHeight).toBe(body.size.height);
});

// A 340 px card with a long event key or many point names was more than three times as high as wide, most of it stretched plot.
it('stops the plot of a card at 1.5 times its width, and leaves rows their height', () => {
  const ratio = (type: string, id: string) => {
    const fixture = getFixtures(type).find(f => f.id === id)!;
    const spec = { type, data: fixture.data, annotations: fixture.annotations, options: { ...fixture.options, size: { width: 340 } } };
    const { plot } = layoutResolvedRequest(resolveChartRequest(spec as never)) as Geometry;
    return plot.h / plot.w;
  };
  for (const [type, id] of [['combo', 'events-key-only'], ['scatter', 'story-use-case-matrix']] as const) {
    expect(ratio(type, id), id).toBeLessThanOrEqual(1.51);
    expect(ratio(type, id), id).toBeGreaterThan(1.45);
  }
  expect(ratio('dot', 'long-labels-lollipop')).toBeGreaterThan(3);
});

// Prevents the narrow last column of a percent mekko from losing every share: the plot gave up a gutter for them and drew nothing in it.
it('prints the shares of a narrow last mekko column in the gutter at 375 px', () => {
  const fixture = getFixtures('mekko').find(f => f.id === 'stacked100-market-map')!;
  const { size: _size, ...options } = fixture.options as Record<string, unknown>;
  const body = render({ spec: { type: 'mekko', data: fixture.data, options: { ...options, size: { width: 375 } } }, return: ['reading'] } as never).body as any;
  expect(body.warnings.map((warning: any) => warning.code)).not.toContain('label-hidden');
  expect(body.reading.omissions.filter((omission: any) => omission.labelId.endsWith(':latam'))).toEqual([]);
});

// Prevents a card with long category names from drawing at a different height to its measurement.
it('measures the height a dense combo draws', () => {
  const fixture = getFixtures('combo').find(f => f.id === 'ranked-campaigns-key-shown')!;
  const spec = { type: 'combo', data: fixture.data, options: { ...fixture.options, size: { width: 320 } } };
  const body = render({ spec }).body as any;
  expect(measure(spec as never).naturalHeight).toBe(body.size.height);
});

// Bubble matrices must keep their circles and rows unchanged when value labels or decimals change.
it('keeps bubble matrix geometry stable across value label settings and formats', () => {
  const data = {
    categories: Array.from({ length: 12 }, (_, ci) => ({ id: `c${ci}`, label: `Step ${ci + 1}` })),
    series: Array.from({ length: 6 }, (_, ri) => ({
      id: `s${ri}`, label: `Group ${ri + 1}`,
      values: Array.from({ length: 12 }, (_, ci) => ({ pct: 9 + (13 * ci + 17 * ri) % 62 })),
      sizes: Array.from({ length: 12 }, (_, ci) => 1 + (ci + ri) % 3),
    })),
  };
  const options = { variant: 'bubble', scale: 'discrete', breaks: [0, 30, 50, 100],
    bubble: { levels: ['Low', 'Medium', 'High'] }, title: 'Results by group and step' };
  const layout = (extra: Record<string, unknown>, size: { width: number; height?: number }) => {
    const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { ...options, ...extra, size } }));
    if (result.refused) throw new Error(result.warnings[0]!.message);
    return result;
  };
  const geometry = (result: Geometry) => ({
    size: result.size,
    cells: result.scene.flatMap(node => node.t === 'rect' && node.part === 'cell' ? [node.rect] : []),
    circles: result.scene.flatMap(node => node.t === 'circle' && node.part === 'bubble' ? [{ id: node.id, cx: node.cx, cy: node.cy, r: node.r }] : []),
  });
  for (const size of [{ width: 960 }, { width: 960, height: 350 }]) {
    const reference = geometry(layout({}, size));
    expect(reference.circles).toHaveLength(72);
    for (const extra of [{}, { labels: false }, { labels: { point: false } }, { format: '1.0' }]) {
      const result = layout(extra, size);
      expect(geometry(result)).toEqual(reference);
      const values = result.scene.filter(node => node.t === 'text' && node.part === 'point');
      expect(values).toHaveLength('labels' in extra ? 0 : 24);
      if (values.length) expect(new Set(values.map(node => node.t === 'text' && node.font.size)).size).toBe(1);
    }
  }
});

// A levelled bubble matrix with no top-level cell prints its values in every circle, so its rows must stay tall enough for them.
it('prints every value of a levelled bubble matrix that holds no top-level cell', () => {
  const fixture = getFixtures('heatmap').find(f => f.id === 'survey-journey-bubbles')!;
  const data = structuredClone(fixture.data) as { series: { sizes: (number | null)[] }[] };
  for (const s of data.series) s.sizes = s.sizes.map(v => v === 3 ? 2 : v);
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { ...fixture.options, size: { width: 960 } } }));
  if (result.refused) throw new Error(result.warnings[0]!.message);
  expect(result.scene.filter(node => node.t === 'text' && node.part === 'point')).toHaveLength(72);
});

// Long column names on a Harvey or value matrix used to turn 45 degrees and get cut as soon as one name was wider than its column. They now stagger on two tiers first.
it('staggers long matrix column names on two tiers before any name turns', () => {
  const names = ['Other operating expenses and charges', 'Selling and distribution overheads', 'Interest and similar expenses paid', 'Northern Hills and Lake District',
    'Income from equity-accounted firms', 'Harbour Coast and Port Region', 'Customer acquisition cost', 'Maintenance and repair services'];
  const data = { categories: names.map((label, ci) => ({ id: `c${ci}`, label })),
    series: ['Other revenue from abroad', 'Managed services and support', 'Training and certification', 'Upkeep and maintenance', 'Subscription revenue, annual plans'].map((label, ri) => ({ id: `s${ri}`, label, values: names.map((_, ci) => (ci + ri) % 5) })) };
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data,
    options: { title: 'Matrix of results', variant: 'harvey', scale: 'discrete', target: 'slide', size: { width: 1184, height: 528 } } }));
  if (result.refused) throw new Error(result.warnings[0]!.message);
  const headers = result.scene.filter(node => node.t === 'text' && node.part === 'category');
  expect(headers).toHaveLength(8);
  expect(headers.every(node => node.t === 'text' && !node.rotate && !node.lines.some(line => line.endsWith('…')))).toBe(true);
  expect(result.scene.some(node => node.id.startsWith('tierTick:'))).toBe(true);
  // A two-line name in the upper tier at the plot's top stays drawn: tiers sit further apart than the label solver's padding.
  const fixture = getFixtures('heatmap').find(f => f.id === 'capability-matrix')!;
  const narrow = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data: fixture.data, options: { ...fixture.options, size: { width: 400 } } } as never));
  if (narrow.refused) throw new Error(narrow.warnings[0]!.message);
  expect(narrow.scene.filter(node => node.t === 'text' && node.part === 'category')).toHaveLength(5);
});

// A name pushed aside by its neighbours left its tick at the name's end, so it read as a divider between the lower names.
it('keeps every staggered column name centred over its tick', () => {
  const names = ['Western Valley and Riverside', 'Depreciation on fixed assets', 'Central Plains (Riverside)', 'Northern Hills and Lake District',
    'Expenses for purchased goods', 'Income from equity-accounted firms', 'General and administrative costs', 'Other comprehensive income items'];
  const data = { categories: names.map((label, ci) => ({ id: `c${ci}`, label })),
    series: ['Transaction fees, card payments', 'Upkeep and maintenance', 'Professional services, fixed price', 'Other services, domestic', 'Enterprise software licences', 'Subscription revenue, monthly plans', 'Subscription revenue, annual plans', 'Training and certification'].map((label, ri) => ({ id: `s${ri}`, label, direction: 'higherIsBetter', values: names.map((_, ci) => ({ pct: 10 + ((ci * 7 + ri * 13) % 70) })), sizes: names.map((_, ci) => 1 + ((ci + ri) % 3)), bases: names.map((_, ci) => ((ci * 3 + ri) % 5 === 0 ? 30 : 200)) })) };
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data,
    options: { title: 'Matrix of results', unit: '%', variant: 'bubble', scale: 'discrete', breaks: [0, 30, 50, 80], minBase: 50, bubble: { levels: ['Low', 'Medium', 'High'], sizeLabel: 'Importance', colorLabel: 'Exceeded, % of respondents' }, target: 'slide', size: { width: 1184, height: 552 } } } as never));
  if (result.refused) throw new Error(result.warnings[0]!.message);
  const ticks = result.scene.filter(node => node.t === 'line' && node.id.startsWith('tierTick:'));
  expect(ticks.length).toBeGreaterThan(0);
  for (const tick of ticks) {
    const label = result.labels.find(l => l.id.includes(tick.id.slice('tierTick:'.length)))!;
    expect(Math.abs(label.rect.x + label.rect.w / 2 - (tick as { x1: number }).x1)).toBeLessThan(label.rect.w * 0.1);
  }
});

// One long head used to step every head of a status board over two or three bare rows, which read as levels of a head.
it('wraps the heads of a status board in one row, or joins two rows to their columns with ticks', () => {
  const fixture = getFixtures('status').find(f => f.id === 'capability-assessment')!;
  const at = (width: number) => {
    const { size: _, ...options } = fixture.options as { size?: unknown };
    const result = layoutResolvedRequest(resolveChartRequest({ type: 'status', data: fixture.data, options: { ...options, size: { width } } } as never));
    if (result.refused) throw new Error(result.warnings[0]!.message);
    const heads = result.labels.filter(label => label.kind === 'category');
    expect(cutLabels(result)).toEqual([]);
    return { bottoms: new Set(heads.map(head => Math.round(head.rect.y + head.rect.h))).size, ticks: result.scene.filter(node => node.id.startsWith('tierTick:')).length };
  };
  expect(at(480)).toEqual({ bottoms: 1, ticks: 0 });
  expect(at(340)).toEqual({ bottoms: 2, ticks: 3 });
});

// Two rows of short heads broke 'Week 1' over two lines although each head fits on one.
it('keeps short status heads on one line when they stand on two rows', () => {
  const columns = Array.from({ length: 16 }, (_, i) => ({ id: `c${i}`, label: `Week ${i + 1}` }));
  const fixture = getFixtures('status').find(f => f.id === 'capability-assessment')!;
  const { rows, cells: [first] } = fixture.data as { rows: { id: string }[]; cells: { state: string }[] };
  const cells = rows.flatMap(row => columns.map(column => ({ row: row.id, col: column.id, state: first!.state })));
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'status', data: { ...fixture.data, columns, cells }, options: { ...fixture.options, size: { width: 720 } } } as never));
  if (result.refused) throw new Error(result.warnings[0]!.message);
  expect(result.labels.filter(label => label.kind === 'category' && !label.hidden).map(label => label.lines.join('|')).sort()).toEqual(columns.map(column => column.label).sort());
});

// A side callout seat was sized from a bold wrap of its text while the callout wraps in the regular weight, so the drawn text
// could be wider than its seat: the callout fell under the grid, and a 405 px card that drew at 540 px was refused at 560 px.
it('keeps a matrix callout beside the grid at a wider width with the same height', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const rows = [[6, 5.8, 7.1, 6.4, 6.9, 7.3, 5.1, 4.8, 6.6, 7, 7.4, 8.1], [3.1, 2.8, 3.4, 3, 3.6, 3.9, 2.2, 2, 3.3, 3.5, 3.8, 4.2],
    [2.4, 2.1, 2.6, 2.3, 2.7, 2.5, 1.8, 1.6, 2.2, 2.4, 2.6, 2.9], [1.9, 1.4, 2.2, 1.7, 2, 1.5, 0.4, 0.2, 1.1, 1.3, 1.6, 1.8],
    [2.8, 2.5, 3.1, 2.9, 3.2, 3, 2.4, 2.1, 2.7, 2.9, 3.1, 3.4], [0.8, 0.5, 0.9, 0.3, -0.2, -0.8, -1.4, -1.9, -1.1, -0.6, -0.3, 0.1],
    [0.4, 0.1, 0.6, -0.3, -0.9, -1.6, -2.4, -3.1, -2.2, -1.5, -0.8, -2.8], [1.2, 1, 1.4, 1.1, 1.3, 1.5, 0.9, 0.7, 1.2, 1.4, 1.5, 1.7]];
  const spec = (width: number) => ({ type: 'heatmap',
    data: { categories: months.map((m) => ({ id: m, label: `${m} planning period regional operating review` })),
      series: ['North', 'East', 'West', 'Coast', 'Islands', 'South', 'Peninsula', 'Central'].map((label, ri) => ({ id: `r${ri}`, label, values: rows[ri]! })) },
    options: { title: 'Southern regions drive the second half margin slippage',
      subtitle: { measure: 'Margin variance vs plan', period: 'FY25' }, unit: '$m', source: 'Invented sample data', highlight: 'r6', cap: { abs: 5 }, target: 'report', size: { width, height: 405 } },
    annotations: [{ kind: 'callout', at: { categoryId: 'Dec', seriesId: 'r6' }, text: 'Strike in Dec:\n${value}', preferSide: 'right' }] });
  for (const width of [540, 560, 580]) expect(layoutResolvedRequest(resolveChartRequest(spec(width) as never)).refused, `${width} px`).toBeUndefined();
});

// measure() probes a narrow grid at its floor width, where a rotated first name took more room than the panel's plot had and the band scale threw.
// At 320 px the panels then drew 2 px columns and no names: the plot gave room to a rotated name the narrower row did not draw.
it('keeps the columns of a narrow grid when its long names cannot rotate', () => {
  const panel = (id: string) => ({ id, type: 'column', options: { title: id },
    data: { categories: ['a', 'b', 'c'].map((c) => ({ id: c, label: `${c.toUpperCase()} quarter with a long descriptive name` })),
      series: [{ id: 's', label: 'Sales', values: [2, 3, 4] }] } });
  const grid = { type: 'grid', data: { panels: ['North', 'South', 'West'].map(panel) }, options: { size: { width: 320 }, columns: 3, sharedAxis: 'none' } };
  const codes = measure(grid as any).geometry!.warnings.map((warning) => warning.code);
  expect(codes).toContain('category-labels-truncated');
  expect(codes).not.toContain('value-labels-font-stepped');
});

// A host needs the refusal's minimum to size its card without a separate measurement.
it('keeps canDraw minimum on a fixed-size refusal', () => {
  expect(canDraw(shortCombo)).toMatchObject({ ok: false, code: 'size-below-floor', minimum: { width: 480, height: 240 } });
  const rendered = render({ spec: shortCombo }).body as any;
  expect(rendered.errors[0]).toMatchObject({ expected: { minimum: { width: 480, height: 240 } },
    fix: [{ op: 'replace', path: '/options/size', value: { width: 480, height: 240 } }] });
});

// A secondary-axis warning must not hide a size that clears the plot floor.
it('measures the first combo height without a size warning despite dual-axis', () => {
  const minimum = { width: 480, height: 272 };
  const measured = measure(shortCombo);
  expect(measured.refused!.warnings[0]).toMatchObject({ expected: { minimum }, fix: [{ op: 'replace', path: '/options/size', value: minimum }] });
  for (const body of [cliMeasure({ spec: shortCombo }).body, JSON.parse(callTool('boardplot_measure', { spec: shortCombo }).text)] as any[]) {
    expect(body.refused.required).toEqual(minimum);
  }
  const draw = (height: number) => render({ spec: { ...shortCombo, options: { ...shortCombo.options, size: { width: 480, height } } } }).body as any;
  expect(draw(271).warnings.some((warning: any) => warning.code === 'plot-under-floor')).toBe(true);
  expect(draw(272)).toMatchObject({ ok: true });
  expect(draw(272).warnings.map((warning: any) => warning.code)).toContain('dual-axis');
  expect(draw(272).warnings.map((warning: any) => warning.code)).not.toContain('plot-under-floor');
});

// Prevents a plot-height repair from returning the same plot-height warning.
it('verifies the complete frame at the height offered for a short plot', () => {
  for (const [type, id] of [['scatter', 'option-info-grid'], ['pareto', 'revenue-concentration']]) {
    const fixture = getFixtures(type!).find(f => f.id === id)!;
    const request = { type: type!, data: fixture.data, options: { ...fixture.options, size: { width: 400, height: 300 } } };
    expect(getChart(type!)!.layout(request.data, request.options).warnings.find(w => w.code === 'plot-under-floor')!.fix).toBeUndefined();
    for (const result of [measure(request)]) {
      const warning = result.warnings.find(w => w.code === 'plot-under-floor')!;
      expect(warning).toBeDefined();
      expect(warning.fix).toBeDefined();
      const drawn = render({ spec: applyRepair(request, warning.fix) }).body as any;
      expect(drawn.ok).toBe(true);
      expect(drawn.warnings.some((w: any) => w.code === 'plot-under-floor')).toBe(false);
      const repaired = measure(applyRepair(request, warning.fix));
      expect(repaired.geometry).toBeDefined();
      expect(repaired.warnings.filter(w => w.code === 'plot-under-floor')).toEqual([]);
    }
  }
});

// Prevents a size refusal from repairing to a chart with a new plot-height warning.
it('repairs a size refusal without adding a plot-height warning', () => {
  const fixture = getFixtures('line').find(f => f.id === 'recession-era-band')!;
  const request = { type: 'line', data: fixture.data, options: { ...fixture.options, size: { width: 480, height: 150 } } };
  const result = measure(request);
  const warning = result.refused!.warnings.find(w => w.code === 'size-below-floor')!;
  const repaired = measure(applyRepair(request, warning.fix));
  expect(repaired.geometry).toBeDefined();
  expect(repaired.warnings.filter(w => w.severity !== 'info')).toEqual([]);
  const direct = getChart('line')!.layout(request.data, request.options).warnings.find(w => w.code === 'size-below-floor')!;
  expect(direct.expected?.minimum).toBeDefined();
  expect(direct.fix).toBeDefined();
  const cli = render({ spec: request, return: ['svg'] }).body as { errors: { code: string; fix?: unknown }[] };
  expect(cli.errors.find(w => w.code === 'size-below-floor')!.fix).toBeDefined();
  for (const measured of [cliMeasure({ spec: request }).body,
    JSON.parse(callTool('boardplot_measure', { spec: request }).text)] as { refused: { required?: unknown } }[]) {
    expect(measured.refused.required).toEqual({ width: 480, height: 314 });
  }

  const map = getFixtures('tilemap').find(f => f.id === 'us-state-tile-grid')!;
  const mapRequest = { type: 'tilemap', data: map.data, options: { ...map.options, size: { width: 100 } } };
  const mapResult = measure(mapRequest);
  const mapFix = mapResult.refused!.warnings.find(w => w.code === 'size-below-floor')!.fix;
  expect(mapFix).toBeDefined();
  expect(measure(applyRepair(mapRequest, mapFix)).geometry).toBeDefined();
});

// Prevents size advice from claiming to repair a chart refused for its data.
it('gives no plot-height repair when a combo has a unit conflict', () => {
  const fixture = getRefusalExamples('combo').find(f => f.id === 'stacked-margin-line')!;
  const result = measure({ type: 'combo', data: fixture.data, options: { ...fixture.options, size: { width: 400, height: 300 } } });
  expect(result.refused).toBeDefined();
  expect(result.warnings.filter(w => w.code === 'plot-under-floor')).toEqual([]);
});

const line = getChart('line')!;
const fixture = getFixtures('line').find((f) => f.id === 'recession-era-band')!;
const at = (width: number, height: number, extra: object = {}) =>
  line.layout(fixture.data as never, { ...fixture.options, ...extra, size: { width, height } } as never) as Geometry & { refused?: boolean };

// Prevents a crowded full solve from blocking the alternate values with labels that the retry drops.
it('retries crowded value rows without their dropped neighbours', () => {
  const fixture = getFixtures('line').find(f => f.id === 'dense-20-categories-all-labels')!;
  const geo = line.layout(line.normalize!(fixture.data), { ...line.defaults, ...fixture.options, size: { width: 400 } } as never) as Geometry;
  const row = geo.labels.filter(l => l.kind === 'point' && l.owner.seriesId === 'returns');
  const categories = (fixture.data as { categories: { id: string }[] }).categories.map(c => c.id);
  expect(row.filter(l => !l.hidden).map(l => l.owner.categoryId)).toEqual(expect.arrayContaining(categories.filter((_, i) => (categories.length - 1 - i) % 2 === 0)));
});

// Prevents an authored label string from being thinned, gated or stripped of its seats like a computed value.
it('keeps authored labels where a seat exists', () => {
  const layout = (type: string, id: string, width: number, edit: (data: any) => void, options: object = {}) => {
    const chart = getChart(type)!;
    const fixture = getFixtures(type).find(f => f.id === id)!;
    const data = structuredClone(fixture.data) as any;
    edit(data);
    return chart.layout(chart.normalize!(data), { ...chart.defaults, ...fixture.options, ...options, size: { width } } as never) as Geometry;
  };
  const drawn = (geo: Geometry, text: string) => geo.labels.some(l => l.text === text && !l.hidden);
  // A numeric-looking authored line label keeps the shifted and leader seats.
  expect(drawn(layout('line', 'dense-20-categories-all-labels', 320, d => { d.series[0].values[3] = { number: 441, label: '441' }; }), '441')).toBe(true);
  // An authored value in a thin top stacked band sits over the band on a leader.
  expect(drawn(layout('line', 'stacked100-area-thin-interior-bands', 640, d => { d.series[2].values[1] = { number: 3, label: 'AUTH' }; }), 'AUTH')).toBe(true);
  // Authored waterfall values stay out of the thinned value rows and pass the minimal density gate.
  const bridge = layout('waterfall', 'ebit-bridge', 320, d => {
    d.items[0].value = { number: 142, label: 'F21' };
    d.items[1].value = { number: 38, label: 'PRX' };
    d.items[4].value = { number: -24, label: 'CST' };
  }, { labelDensity: 'minimal' });
  expect(['F21', 'PRX', 'CST'].filter(text => drawn(bridge, text))).toEqual(['F21', 'PRX', 'CST']);
});

// Prevents a horizontal bridge from printing its highlighted step's value as plain secondary text.
it('keeps the highlighted step value bold in a horizontal waterfall', () => {
  const chart = getChart('waterfall')!;
  const fixture = getFixtures('waterfall').find(f => f.id === 'ebit-bridge')!;
  const geo = chart.layout(chart.normalize!(fixture.data), { ...chart.defaults, ...fixture.options, variant: 'horizontal', size: { width: 640 } } as never) as Geometry;
  const node = geo.scene.find(n => n.id === 'label:sum:price');
  expect(node?.t === 'text' && node.font.weight).toBeGreaterThan(400);
});

// Prevents explicit area endpoints from vanishing when their own stroke and the axis gutter leave a free seat.
it('keeps the first and last actual area values at their own points on narrow cards', () => {
  const fixture = getFixtures('line').find(f => f.id === 'area-focus-tint')!;
  for (const width of [640, 400]) {
    const geo = line.layout(line.normalize!(fixture.data), { ...line.defaults, ...fixture.options, size: { width } } as never) as Geometry;
    for (const [id, text] of [['point:revenue:jan', '11.2'], ['point:revenue:sep', '13.1']]) {
      const label = geo.labels.find(l => l.id === id)!;
      expect(label.hidden).toBeFalsy();
      expect(label.text).toBe(text);
      expect(label.leader).toBeUndefined();
      expect(label.slot).toMatch(/^(?:above(?:Edge(?:High)?|Left)?|below)$/);
    }
  }
});

// Prevents a valid tight inside segment label from being hidden by the roomier fit gate.
it('keeps a Mekko share in its tight top segment seat', () => {
  const chart = getChart('mekko')!;
  const fixture = getFixtures('mekko').find(f => f.id === 'torture-long-labels')!;
  const geo = chart.layout(chart.normalize!(fixture.data), { ...chart.defaults, ...fixture.options, size: { width: 480 } } as never) as Geometry;
  const label = geo.labels.find(l => l.id === 'segment:gamma:americas')!;
  expect(label.hidden).toBeUndefined();
  expect(label.text).toBe('9%');
  expect(label.slot).toBe('insideTightTop');
  expect(label.leader).toBeUndefined();
});

describe('below the minimum', () => {
  // A fixed card must give up its comfortable plot before moving its source off the canvas.
  it('keeps the frame at a short height with a readable plot under the comfort floor', () => {
    const result = at(480, 223);
    expect(result.refused).toBeUndefined();
    expect(result.size.height).toBe(223);
    expect(result.mode).toBe('compact');
    expect(result.plot.h).toBeGreaterThanOrEqual(40);
    expect(result.warnings.some(warning => warning.code === 'plot-under-floor')).toBe(true);
  });
  // A pinned card a few px short of the 80 px plot draws a smaller plot and names
  // the height it needs, instead of an empty refusal box.
  it('keeps the subtitle when it fits and draws under the plot floor before it refuses', () => {
    expect(at(480, 244).a11y.compactNotes ?? []).toEqual([]);
    const subtitle = at(480, 244).scene.find((node) => node.t === 'text' && node.id.includes('subtitle'));
    expect(subtitle?.t === 'text' && subtitle.lines.join(' ')).toMatch(/^Indexed volume\W+Q1 2024–Q2 2025$/);
    const short = at(480, 200);
    expect(short.refused).toBeUndefined();
    expect(short.size.height).toBe(200);
    const estimate = short.warnings.find((warning) => warning.code === 'plot-under-floor')!;
    expect(estimate.fix).toBeUndefined();
    expect(estimate.message).toContain('estimated height');
    expect(estimate.suggest).toContain('measure');
    const request = { type: 'line', data: fixture.data, options: { ...fixture.options, size: { width: 480, height: 200 } } };
    const repaired = render({ spec: applyRepair(request, measure(request).warnings.find((warning) => warning.code === 'plot-under-floor')!.fix) }).body as any;
    expect(repaired.ok).toBe(true);
    expect(repaired.warnings.some((warning: any) => warning.code === 'plot-under-floor')).toBe(false);
    const tiny = at(480, 150);
    expect(tiny.refused).toBe(true);
    const minimum = tiny.warnings[0]!.expected?.minimum as { width: number; height: number };
    expect(at(minimum.width, minimum.height).refused).toBeUndefined();
  });
  it("refuses with belowMinimum 'refuse' and names the full minimum", () => {
    const result = at(480, 200, { belowMinimum: 'refuse' });
    expect(result.refused).toBe(true);
    expect(result.warnings[0]!.expected?.minimum).toMatchObject({ width: 480, height: 270 });
  });
  it('refuses below the floor and names a minimum', () => {
    const result = at(480, 100);
    expect(result.refused).toBe(true);
    expect(result.warnings[0]!.message).toMatch(/needs at least \d+ × \d+px/);
  });
});

// A rectangle treemap must use the available card before refusing for its comfortable plot height.
it('draws a rectangle treemap card while preserving an explicit refusal policy', () => {
  const f = getFixtures('treemap').find(f => f.id === 'growth-rect')!;
  const request = { type: 'treemap', data: f.data, options: { ...f.options, target: 'dashboard' as const, size: { width: 400, height: 300 } } };
  const result = measure(request);
  expect(canDraw(request)).toEqual({ ok: true });
  expect(render({ spec: request }).body.ok).toBe(true);
  expect(result.geometry?.size).toEqual({ width: 400, height: 300 });
  expect(result.warnings.filter(warning => warning.code === 'plot-under-floor')).toHaveLength(1);
  expect(canDraw({ ...request, options: { ...request.options, belowMinimum: 'refuse' } }).ok).toBe(false);
});

// A tilemap must not refuse a smaller square lattice when every country code still fits.
// The card is below the eu27 floor (414 px high at 400 px wide), which needs seven tile rows.
// At 343 px the one-row stepped key leaves room for every code; the three-row swatch key did not.
it('draws readable tilemap codes in a fixed card before requiring full-width tiles', () => {
  const f = getFixtures('tilemap').find(f => f.id === 'eu27-equal-tiles')!;
  const request = { type: 'tilemap', data: f.data, options: { ...f.options, target: 'dashboard' as const, size: { width: 400, height: 343 } } };
  const geometry = measure(request).geometry!;
  expect(geometry?.size).toEqual({ width: 400, height: 343 });
  expect(geometry.labels.filter(label => label.kind === 'category' && label.hidden)).toEqual([]);
  expect(canDraw(request)).toEqual({ ok: true });
  expect(render({ spec: request }).body.ok).toBe(true);
  expect(canDraw({ ...request, options: { ...request.options, belowMinimum: 'refuse' } }).ok).toBe(false);
});

// A narrow tile map printed codes alone and showed no value anywhere in the drawing, although every value fits its tile at the type floor.
it('steps every tile of a narrow tile map down to the type floor so each value prints under its code', () => {
  const f = getFixtures('tilemap').find(f => f.id === 'eu27-demand-versus-plan')!;
  const geometry = measure({ type: 'tilemap', data: f.data, options: { ...f.options, size: { width: 400 } } }).geometry!;
  const tiles = geometry.labels.filter(label => label.kind === 'category');
  const valued = tiles.filter(label => label.lines?.length === 2);
  expect(valued).toHaveLength(26);
  expect(tiles.filter(label => label.hidden)).toEqual([]);
  // 2 lines at the 11 px report floor and 1.2 line height, where the 12 px label size needs 28.8 px of a 30 px tile.
  expect(new Set(valued.map(label => label.rect.h))).toEqual(new Set([26.4]));
});

// A category axis title must stay clear of the category names on a narrow chart.
it.each(['column', 'bar', 'line', 'combo'])('%s keeps the category title on its own line', type => {
  const fixture = getFixtures(type).find(f => f.id === 'category-axis-title')!;
  const result = layoutResolvedRequest(resolveChartRequest({
    type, data: fixture.data, options: { ...fixture.options, size: { width: 320 } },
  }));
  if (result.refused) throw new Error(result.warnings[0]?.message);
  const title = result.labels.find(label => label.kind === 'axisTitle' && !label.hidden && label.text === 'Quarter');
  const names = result.labels.filter(label => label.kind === 'category' && !label.hidden);
  expect(title?.lines).toEqual(['Quarter']);
  expect(names).toHaveLength(3);
  const rect = title!.rect;
  if (type === 'bar') {
    expect(rect.y + rect.h).toBeLessThanOrEqual(Math.min(...names.map(label => label.rect.y)));
  } else {
    expect(rect.y).toBeGreaterThanOrEqual(Math.max(...names.map(label => label.rect.y + label.rect.h)));
    expect(rect.x + rect.w).toBeCloseTo(result.plot.x + result.plot.w);
  }
});

// An authored dot-axis title must reach the drawing instead of refusing the whole chart.
it('draws a dot value-axis title inside its fixed canvas', () => {
  const request = { type: 'dot', data: { categories: ['North', 'South'], series: [{ id: 'orders', values: [10, 20] }] },
    options: { target: 'dashboard' as const, size: { width: 400, height: 300 }, axisTitles: { primary: 'Orders, thousands' } } };
  expect(canDraw(request)).toEqual({ ok: true });
  expect(render({ spec: request }).body.ok).toBe(true);
  const geometry = measure(request).geometry!;
  const title = geometry.labels.find(label => label.kind === 'axisTitle' && label.text === 'Orders, thousands')!;
  expect(title.hidden).toBeUndefined();
  expect(title.rect.y + title.rect.h).toBeLessThanOrEqual(300);
  const hidden = measure({ ...request, options: { ...request.options, valueAxis: { show: false } } }).geometry!;
  expect(hidden.labels.filter(label => label.kind === 'axisTitle')).toEqual([]);
  // A title that wraps wider than the space left of the axis end still draws whole on the canvas.
  const long = 'Average orders per customer across all distribution channels, thousands';
  const wide = measure({ ...request, options: { ...request.options, axisTitles: { primary: long } } }).geometry!;
  const wideTitle = wide.labels.find(label => label.kind === 'axisTitle')!;
  expect(wideTitle.hidden).toBeUndefined();
  expect(wideTitle.rect.x).toBeGreaterThanOrEqual(0);
  expect(wideTitle.rect.x + wideTitle.rect.w).toBeLessThanOrEqual(400);
});

// Prevents a pinned card from growing past its size when static notes and source text need room.
it('fits a pinned tornado card and keeps its advertised repair inside the repaired frame', () => {
  const chart = getChart('bar')!;
  const fixture = getFixtures('bar').find(f => f.id === 'tornado-two-drivers')!;
  const draw = (size: { width: number; height: number }) => chart.layout(fixture.data, { ...fixture.options, size } as never);
  const size = { width: 320, height: 280 };
  const fitted = draw(size);
  expect(fitted.refused).toBeUndefined();
  expect(fitted.size).toEqual(size);
  const short = draw({ width: 320, height: 160 });
  expect(short.refused).toBe(true);
  expect(short.warnings[0]!.code).toBe('size-below-floor');
  const repair = short.warnings[0]!.expected!.minimum as { width: number; height: number };
  const repaired = draw(repair);
  expect(repaired.refused).toBeUndefined();
  expect(repaired.size).toEqual(repair);
});

// Prevents a pinned table or cohort card from printing its notes below the set height.
it('keeps pinned table-family cards at their set size', () => {
  for (const [type, id] of [['table', 'steering-executive-report'], ['cohort', 'cumulative-conversion-pure'], ['cohort', 'emphasis-disabled']]) {
    const fixture = getFixtures(type!).find(f => f.id === id)!;
    const result = getChart(type!)!.layout(fixture.data, { ...fixture.options, target: 'dashboard', size: { width: 400, height: 300 } } as never);
    expect(result.refused, id).toBeUndefined();
    expect(result.size, id).toEqual({ width: 400, height: 300 });
  }
});

describe('the cliff at the minimum', () => {
  const column = getChart('column')!;
  const crowded = { categories: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, label: `Category number ${i}` })),
    series: [{ id: 's', label: 'S', values: Array.from({ length: 40 }, (_, i) => 10 + (i % 7)) }] };
  const lay = (size: { width: number; height: number }, extra: object = {}) =>
    column.layout(crowded as never, { title: 'T', size, ...extra } as never) as Geometry & { refused?: boolean };
  it('falls back to compact when full mode lacks room on a pinned canvas', () => {
    expect(lay({ width: 480, height: 260 }).mode).toBe('compact');
  });
  it("keeps the full-mode refusal under belowMinimum 'refuse' and names its minimum", () => {
    const result = lay({ width: 480, height: 260 }, { belowMinimum: 'refuse' });
    expect(result.refused).toBe(true);
    // The capped note (two lines) sets this floor; the 40 names listed in full needed 426.
    expect(result.warnings[0]!.expected?.minimum).toMatchObject({ width: 480, height: 270 });
  });
  it('refuses, naming the size compact needs, when compact does not fit either', () => {
    const tiny = lay({ width: 480, height: 150 });
    expect(tiny.refused).toBe(true);
    const minimum = tiny.warnings[0]!.expected?.minimum as { width: number; height: number };
    expect(minimum.height).toBeLessThan(270);
    expect(lay(minimum).refused).toBeUndefined();
  });
});

describe('the React placeholder', () => {
  const text = (strings?: { refusalMessage: string }) => renderToStaticMarkup(createElement(BoardplotTheme, { strings },
    createElement(ReaderBox, { theme: readerTheme(), kind: 'refused', size: { width: 300, height: 180 }, findings: [{ code: 'size-below-floor', message: 'Minimum 320 × 180 px.', expected: { minimum: { width: 320, height: 180 } } }] })));
  it('uses reader copy and defers legacy minimum templates with the full details', () => {
    expect(text()).toContain('This chart needs more room.');
    expect(text({ refusalMessage: 'Need {width}x{height}' })).toContain('data-bp-loading');
    expect(text({ refusalMessage: 'Mehr Platz.' })).toContain('Mehr Platz.');
  });
});

// Prevents the bullet's new compact floor from leaking where it does not hold: a narrow grid of
// bullet panels (10 px plots) and the compact-density bullet (120 px).
it('keeps the bullet compact floor out of grids and compact density', () => {
  const fixture = getFixtures('bullet')[0]!;
  const panel = { type: 'bullet', data: fixture.data, options: { ...fixture.options, title: undefined } };
  const grid = getChart('grid')!.layout({ layout: { columns: 2 }, panels: [panel, panel] } as never,
    { target: 'dashboard', size: { width: 320, height: 400 } } as never) as Geometry & { refused?: boolean };
  expect(grid.refused).toBe(true);
  const bullet = getChart('bullet')!;
  const dense = bullet.layout(fixture.data as never, { ...fixture.options, density: 'compact', target: 'report' } as never);
  expect(dense.sizing?.minWidth).toBe(120);
  expect(dense.sizing?.compactFloor).toBeUndefined();
});

// A grid with a waffle panel on a 280 px phone card refused (it needed 480 px); its compact form stacks the panels in one column and draws there.
it('draws a grid with a waffle panel on a phone card', () => {
  const fixture = getFixtures('grid').find(f => f.id === 'kpi-and-waffle')!;
  const { size: _size, ...options } = fixture.options as { size?: unknown };
  const shown = layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: fixture.data, options: { ...options, size: { width: 280 } } } as never)) as unknown as Geometry & { refused?: boolean };
  expect(shown.refused).toBeFalsy();
  expect(shown.size.width).toBe(280);
  expect(shown.labels.filter(label => label.hidden)).toEqual([]);
});

// A KPI name in a small grid panel ended in an ellipsis above empty space; it takes a third line there, and the figure keeps its size.
it('wraps the whole KPI name where its grid panel has free height', () => {
  const fixture = getFixtures('grid').find(f => f.id === 'kpi-and-waffle')!;
  const { size: _size, ...options } = fixture.options as { size?: unknown };
  const shown = layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: fixture.data, options: { ...options, size: { width: 480 } } } as never)) as unknown as Geometry;
  const name = shown.labels.find(label => label.id === 'spend/category:label')!;
  const value = shown.labels.find(label => label.id === 'spend/total:value')!;
  expect(name.lines.join(' ')).toBe('Average spend per high-spending customer');
  expect(value.rect.y).toBeGreaterThanOrEqual(name.rect.y + name.rect.h);
});

// A one-panel, one-series waffle on a pinned slide stacked label, value and grid and drew a 28 px cell on a 528 px canvas; the value and label now stand beside the grid so the cell grows, and an unpinned height keeps the stack.
it('puts the value and label of a single waffle panel beside a grid that fills the pinned height', () => {
  const data = { categories: [{ id: 'all', label: 'Forest' }], series: [{ id: 'plus', label: 'Plus', values: [46.4] }] };
  const draw = (size: { width: number; height?: number }) => layoutResolvedRequest(resolveChartRequest({ type: 'waffle', data, options: { variant: 'cells', target: 'slide', subtitle: { measure: 'Share of land', period: 'FY26' }, size } } as never)) as unknown as Geometry<{ panels: { rect: { x: number; w: number } }[] }>;
  const pinned = draw({ width: 1184, height: 528 });
  const rect = pinned.marks.panels[0]!.rect;
  const value = pinned.labels.find(label => label.id === 'total:all')!;
  const name = pinned.labels.find(label => label.id === 'category:all')!;
  expect(rect.w).toBeGreaterThan(350);
  expect(value.hidden).toBeFalsy();
  expect(name.hidden).toBeFalsy();
  expect(value.rect.x).toBeGreaterThan(rect.x + rect.w);
  expect(name.rect.x).toBe(value.rect.x);
  expect(draw({ width: 1184 }).marks.panels[0]!.rect.w).toBeLessThan(rect.w);
});

// Prevents the side readout from taking away the old stacked form: heightFill 'none' must give back the exact stacked drawing on a pinned height.
it("keeps the stacked single waffle panel on a pinned height with heightFill 'none'", () => {
  const data = { categories: [{ id: 'all', label: 'Forest' }], series: [{ id: 'plus', label: 'Plus', values: [46.4] }] };
  const draw = (options: object) => layoutResolvedRequest(resolveChartRequest({ type: 'waffle', data, options: { variant: 'cells', target: 'slide', subtitle: { measure: 'Share of land', period: 'FY26' }, size: { width: 1184, height: 528 }, ...options } } as never)) as unknown as Geometry<{ panels: { rect: { x: number; w: number } }[] }>;
  const stacked = draw({ heightFill: 'none' });
  expect(stacked.marks.panels[0]!.rect.w).toBeLessThan(draw({}).marks.panels[0]!.rect.w);
  expect(stacked.labels.find(label => label.id === 'total:all')!.rect.x).toBeLessThan(stacked.marks.panels[0]!.rect.x + stacked.marks.panels[0]!.rect.w);
});

// Prevents waffle panels from cutting a long name in one cells row, and from leaving one square alone on a second row (7 + 1).
it('wraps waffle panels into evenly filled rows when a name is wider than its panel', () => {
  const rowsOf = (variant: string, labels: string[], width: number): number[] => {
    const data = { categories: labels.map(label => ({ id: label, label })), series: [{ id: 's', label: 'S', values: labels.map((_, i) => 20 + i * 7) }] };
    const shown = layoutResolvedRequest(resolveChartRequest({ type: 'waffle', data, options: { variant, size: { width } } } as never)) as unknown as Geometry & { marks: { panels: { rect: { y: number } }[] } };
    expect(cutLabels(shown)).toEqual([]);
    const ys = [...new Set(shown.marks.panels.map(panel => panel.rect.y))];
    return ys.map(y => shown.marks.panels.filter(panel => panel.rect.y === y).length);
  };
  expect(rowsOf('cells', ['Infrastructure', 'Manufacturing', 'Subscriptions', 'Distribution', 'International'], 440)).toEqual([3, 2]);
  expect(rowsOf('square', ['Retail stores', 'Gross margin', 'Intercontinental', 'Telecommunications', 'Licence income', 'Marketing spend', 'Online shop', 'Warehouse costs'], 760)).toEqual([4, 4]);
});

// Prevents a pinned waffle with two series from wrapping its panels into 3.6 px cells, or refusing a height where one row with cut names draws.
it('keeps one readable row when two wrapped waffle rows do not fit the pinned height', () => {
  const names = ['Telecommunications', 'Manufacturing', 'Subscriptions', 'Distribution', 'International'];
  const data = { categories: names.map(label => ({ id: label, label })), series: [{ id: 'a', label: 'Alpha', values: names.map(() => 20) }, { id: 'b', label: 'Beta', values: names.map(() => 30) }] };
  const shown = layoutResolvedRequest(resolveChartRequest({ type: 'waffle', data, options: { variant: 'cells', size: { width: 550, height: 300 } } } as never)) as unknown as Geometry & { refused?: boolean };
  expect(shown.refused).toBeUndefined();
  expect(shown.warnings.map(w => w.code)).not.toContain('waffle-cells-small');
});

// Prevents pinned pies from drawing a radius under 36 px or an explode that leaves the frame.
it('draws a compact pie only when the radius and the explode fit, and names a size that draws', () => {
  const pie = getChart('pie')!;
  const draw = (id: string, size: { width: number; height: number }, extra: object = {}) => {
    const f = getFixtures('pie').find(x => x.id === id)!;
    return pie.layout(f.data as never, { ...f.options, ...extra, size } as never) as Geometry & { refused?: boolean };
  };
  const compact = draw('dominant-slice', { width: 320, height: 240 });
  expect(compact.refused).toBeUndefined();
  expect(compact.mode).toBe('compact');
  const exploded = draw('full-explode-envelope', { width: 320, height: 240 });
  expect(exploded.refused).toBe(true);
  const repair = exploded.warnings[0]!.expected!.minimum as { width: number; height: number };
  expect(repair).toEqual({ width: 320, height: 283 });
  expect(draw('full-explode-envelope', repair).refused).toBeUndefined();
});

// Prevents a pie with labels off from leaving its colours unnamed and from growing taller than the labelled pie.
it('keeps the height of a pie with labels off and names its slices in a key', () => {
  const fixture = getFixtures('pie').find(f => f.id === 'doughnut-device-revenue')!;
  const draw = (extra: object) => layoutResolvedRequest(resolveChartRequest({
    type: 'pie', data: fixture.data, options: { ...fixture.options, ...extra } } as never)) as unknown as Geometry;
  const labelled = draw({});
  const off = draw({ labels: false });
  expect(off.size.height).toBe(labelled.size.height);
  expect(off.legend?.items.map(item => item.id)).toEqual(['mobile', 'pc', 'tablet']);
  expect(off.labels.filter(label => !label.hidden)).toEqual([]);
  expect(draw({ labels: false, legend: 'none' }).legend).toBeUndefined();
});

// Prevents a narrow diagram card from drawing one sibling group's frame inside another's (false nesting),
// from refusing a width-only request at its probe height, and from dropping or cutting an edge label without a note.
it('judges a narrow diagram card by its card and group text at its content height', () => {
  const node = (id: string, label: string, groupId?: string) => ({ id, kind: 'entity', shape: { kind: 'roundedRect' }, label, ...(groupId ? { groupId } : {}) });
  const edge = (from: string, to: string) => ({ id: `${from}-${to}`, source: { nodeId: from }, target: { nodeId: to } });
  const data = {
    groups: [{ id: 'ga', title: 'Group A' }, { id: 'gb', title: 'Group B' }],
    nodes: [node('ceo', 'Chief'), node('a', 'North', 'ga'), node('b', 'Centre', 'gb'), node('c', 'South', 'ga')],
    edges: [edge('ceo', 'a'), edge('ceo', 'b'), edge('ceo', 'c')],
  };
  const result = getChart('diagram')!.layout(data as never, { variant: 'hierarchy', target: 'report', size: { width: 400 } } as never);
  expect(result.refused).toBe(true);
  expect((result.warnings[0]!.expected!.minimum as { width: number }).width).toBe(480);
  const deep = getFixtures('diagram').find((f) => f.id === 'deep-hierarchy')!;
  expect(getChart('diagram')!.layout(deep.data as never, { ...deep.options, target: 'report', size: { width: 400 } } as never).refused).toBeUndefined();
  // Edge labels the narrow card would cut or hide keep the 480 px floor instead of vanishing without a note.
  const share = { nodes: [node('r', 'Parent'), node('a', 'Child 1'), node('b', 'Child 2')],
    edges: [{ ...edge('r', 'a'), label: 'Share 45%' }, { ...edge('r', 'b'), label: 'Share 45%' }] };
  const shared = getChart('diagram')!.layout(share as never, { variant: 'hierarchy', target: 'report', size: { width: 320 } } as never);
  expect(shared.refused).toBe(true);
  expect((shared.warnings[0]!.expected!.minimum as { width: number }).width).toBe(480);
  // Authored positions that collide only at the narrow width keep the 480 px floor too.
  const placed = { nodes: [{ ...node('a', 'Alpha'), position: { x: 0.42, y: 0.5 } }, { ...node('b', 'Beta'), position: { x: 0.58, y: 0.5 } }], edges: [edge('a', 'b')] };
  expect(getChart('diagram')!.layout(placed as never, { variant: 'hierarchy', target: 'report', size: { width: 320, height: 600 } } as never).refused).toBe(true);
});

// A 340 px diagram took the height of the 400 px card, whose larger type needs more, and ended in an empty band.
it('a narrow diagram card is as tall as its own content', () => {
  const cycle = getFixtures('diagram').find((f) => f.id === 'operating-cycle')!;
  const height = (width: number) => getChart('diagram')!.layout(cycle.data as never, { ...cycle.options, target: 'dashboard', size: { width } } as never).size.height;
  expect(height(340)).toBeLessThan(height(400));
});

// A chart without category names and source set its zero line 10 px above the canvas edge, beside 28 px side margins.
it('a plot with nothing under it keeps the side margin below, unless a label needs the room', () => {
  const data = { categories: ['A', 'B', 'C'], series: [{ id: 's', label: 'Returns', values: [42, 26, 12] }] };
  const draw = (type: string, given: unknown, options: object) => layoutResolvedRequest(resolveChartRequest({ type, data: given, options } as never));
  const below = (result: ReturnType<typeof draw>) => result.refused ? undefined : result.size.height - result.plot.y - result.plot.h;
  const size = { width: 960, height: 540 };
  for (const type of ['column', 'line', 'combo']) {
    const bare = { size, target: 'slide', labels: { category: false } };
    expect(below(draw(type, data, bare)), type).toBeCloseTo(28, 1);
    expect(below(draw(type, data, { ...bare, margin: { bottom: 10 } })), type).toBeCloseTo(10, 1);
  }
  const survey = getFixtures('column').find((f) => f.id === 'stacked100-survey-total-column')!;
  const { source: _source, ...options } = survey.options as { source?: string };
  const tight = { ...options, target: 'dashboard', size: { width: 640, height: 360 }, labels: { category: false } };
  const hidden = (result: ReturnType<typeof draw>) => result.refused ? undefined : result.labels.filter((label) => label.hidden).length;
  expect(hidden(draw('column', survey.data, tight))).toBe(hidden(draw('column', survey.data, { ...tight, margin: { bottom: 10 } })));
});

// Prevents a badge from refusing a diagram and being named as the cause: a house header too short for its
// label beside a pill draws with the pill inside it, and a tree taller than its canvas names its labels, not a badge.
it('does not refuse a diagram for its badges', () => {
  const cell = (id: string, kind: string, label: string, extra: object = {}) => ({ id, kind, shape: { kind: 'rectangle' }, label, role: 'primary', ...extra });
  // Placeholder text of a given length: the badge fit depends on label length, not on its words.
  const filler = (name: string, length: number) => `${name} ${'text '.repeat(length)}`.slice(0, length).replace(/ $/, 'x');
  const initiatives = [82, 76, 64, 83, 64, 72, 82, 78, 75].map((length, i) => filler(`Initiative ${i + 1}`, length));
  const house = {
    groups: ['g1', 'g2', 'g3'].map((id, order) => ({ id, title: `Pillar ${order + 1}`, role: 'primary', order: order + 1 })),
    nodes: [
      cell('roof', 'vision', filler('Roof', 47), { shape: { kind: 'roof' } }),
      ...['g1', 'g2', 'g3'].flatMap((g, i) => [
        cell(`o${i}`, 'objective', filler(`Objective ${i + 1}`, [15, 17, 22][i]!), { groupId: g, badge: { text: String(i + 1), role: 'accent' } }),
        ...[1, 2, 3].map((row) => cell(`${g}-${row}`, 'initiative', initiatives[i * 3 + row - 1]!, { groupId: g, order: row, role: 'secondary' })),
      ]),
      ...[1, 2, 3].map((order) => cell(`e${order}`, 'enabler', `Enabler ${order}`, { order, role: 'muted' })),
      cell('base', 'foundation', filler('Base', 31)),
    ],
  };
  const crowded = getChart('diagram')!.layout(house as never, { variant: 'strategy-house', target: 'slide', size: { width: 960, height: 540, unit: 'pt' } } as never);
  expect(crowded.warnings.filter((warning) => warning.severity === 'error')).toEqual([]);
  const nodes = [cell('q', 'issue', filler('Question', 27)),
    ...[1, 2, 3, 4, 5, 6].map((n) => cell(`l${n}`, 'driver', filler(`Driver ${n}`, 46), { badge: { text: `H${n}`, role: 'accent' } }))];
  const edges = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `e${n}`, source: { nodeId: 'q' }, target: { nodeId: `l${n}` } }));
  const tree = getChart('diagram')!.layout({ nodes, edges } as never, { variant: 'issue-tree', target: 'slide', size: { width: 1184, height: 200 } } as never);
  expect(tree.warnings.filter((warning) => warning.severity === 'error').map((warning) => warning.message).join(' ')).not.toMatch(/badge/i);
});

// Prevents a strategy house from refusing at half slide because a hyphenated name is one unbreakable word in a pillar,
// and a two-line label from sitting flush left in a centred cell.
it('breaks hyphenated house names at the hyphen instead of refusing', () => {
  const cell = (id: string, kind: string, label: string, extra: object = {}) => ({ id, kind, shape: { kind: 'rectangle' }, label, role: 'primary', ...extra });
  const house = {
    groups: ['g1', 'g2', 'g3'].map((id, order) => ({ id, title: `Pillar ${order + 1}`, role: 'primary', order: order + 1 })),
    nodes: [
      cell('roof', 'vision', 'Research and development expenses', { shape: { kind: 'roof' } }),
      cell('o0', 'objective', 'North-Westmoor (Riverland)', { groupId: 'g1' }),
      cell('o1', 'objective', 'Depreciation of fixed assets', { groupId: 'g2' }),
      cell('o2', 'objective', 'Depreciation and amortisation', { groupId: 'g3' }),
      cell('a', 'initiative', 'Northumberland-Westmoreland', { groupId: 'g2', order: 1, role: 'secondary' }),
      cell('b', 'initiative', 'Reinvoiced transportation costs', { groupId: 'g3', order: 1, role: 'secondary' }),
      cell('c', 'initiative', 'Selling and distribution overheads', { groupId: 'g1', order: 1, role: 'secondary' }),
      cell('e1', 'enabler', 'Other operating income', { order: 1, role: 'muted' }),
      cell('base', 'foundation', 'Income from equity-accounted firms'),
    ],
  };
  const half = getChart('diagram')!.layout(house as never, { variant: 'strategy-house', target: 'slide', size: { width: 432, height: 396, unit: 'pt' } } as never);
  if (half.refused) throw new Error('the house is refused at half a slide');
  expect(half.warnings.filter((warning) => warning.severity === 'error')).toEqual([]);
  // The three-line label of the first pillar is centred, not flush left.
  const aligned = half.scene.flatMap((n) => (n.t === 'text' && n.lines.length > 1 ? [n.align] : []));
  expect(aligned.length).toBeGreaterThan(0);
  expect(aligned.every((align) => align === 'middle')).toBe(true);
});

// A short process stood in the middle of a slide, with empty space above and below: the row, and the stack on half a slide.
it.each([[1200, 600], [400, 500]])('starts a short process under the title on %i x %i', (width, height) => {
  const nodes = ['Diagnose', 'Design', 'Mobilize'].map((label, index) => ({ id: `s${index}`, kind: 'step', shape: { kind: 'chevron' }, label, caption: 'Teams', order: index + 1 }));
  const geometry = getChart('diagram')!.layout({ nodes } as never, { variant: 'linear-process', title: 'Three steps', size: { width, height } } as never);
  if (geometry.refused) throw new Error('the process is refused');
  const { nodes: steps } = geometry.marks as { nodes: { rect: { y: number } }[] };
  expect(Math.min(...steps.map((step) => step.rect.y))).toBeCloseTo(geometry.plot.y, 0);
});

// Prevents measure and render from naming different floors: a height that render refuses, a card width
// that render refuses while measure says it draws, and a pinned choropleth that draws taller than measure says.
it('names the size that render draws in measure', () => {
  const names = ['Northern upland districts', 'Southern river valleys', 'Eastern coastal plains', 'Western forest foothills', 'Central market towns',
    'Island ferry crossings', 'Research and development expenses', 'Income from equity-accounted firms', 'Pension provisions, domestic'];
  const nodes = names.map((label, index) => ({ id: `n${index}`, kind: 'entity', shape: { kind: 'roundedRect' }, label, role: index === 0 ? 'accent' : 'primary', order: index }));
  const edges = [[0, 1], [0, 2], [1, 3], [2, 4], [1, 5], [2, 6], [1, 7], [2, 8]].map(([from, to]) => ({ id: `e${from}-${to}`, source: { nodeId: `n${from}` }, target: { nodeId: `n${to}` } }));
  const tree = { type: 'diagram', data: { nodes, edges }, options: { variant: 'hierarchy', title: 'Structure of the programme', source: 'Invented sample data' } };
  const needed = (cliMeasure({ spec: tree, width: 720 }).body as { minHeightAtWidth: number }).minHeightAtWidth;
  expect((render({ spec: { ...tree, options: { ...tree.options, size: { width: 720, height: needed } } } }).body as { ok: boolean }).ok).toBe(true);

  const steps = ['Fix lead qualification', 'Shorten the demo wait', 'Simplify legal terms', 'Launch referral scheme'].map((label, index) => ({
    id: `p${index}`, kind: 'step', shape: { kind: 'chevron' }, label, caption: `Sales ops, ${index + 4} weeks`, badge: { text: 'Sales ops', role: 'accent' }, order: index + 1, role: 'primary' }));
  const card = { type: 'diagram', data: { nodes: steps }, options: { variant: 'linear-process', title: 'Four steps take 28 weeks and start with lead qualification', subtitle: 'Owner and duration for each step', source: 'Invented plan', target: 'dashboard' } };
  const narrow = { ...card, options: { ...card.options, size: { width: 360 } } };
  const floor = (cliMeasure({ spec: narrow }).body as { minWidth: number }).minWidth;
  const refused = (render({ spec: narrow }).body as { errors: { code: string; fix: { value: { width: number } }[] }[] }).errors[0]!;
  expect(refused.code).toBe('size-below-floor');
  expect(refused.fix[0]!.value.width).toBe(floor);
  expect((render({ spec: { ...card, options: { ...card.options, size: { width: floor } } } }).body as { ok: boolean }).ok).toBe(true);

  // A width-only refusal at the chart's static floor advises the width alone, and that width draws.
  const football = getFixtures('bar').find((f) => f.id === 'valuation-football-field')!;
  const narrowBar = { type: 'bar', data: football.data, options: { ...football.options, size: { width: 150 } } };
  const barRefused = (render({ spec: narrowBar }).body as { errors: { code: string; fix: { value: { width: number; height?: number } }[] }[] }).errors[0]!;
  expect(barRefused.code).toBe('size-below-floor');
  expect(barRefused.fix[0]!.value).toEqual({ width: 280 });
  expect((render({ spec: { ...narrowBar, options: { ...narrowBar.options, size: barRefused.fix[0]!.value } } }).body as { ok: boolean }).ok).toBe(true);

  const map = { type: 'choropleth', data: { pack: 'dach', regions: [{ id: 'DE', value: 620.3 }, { id: 'AT', value: 618.9 }, { id: 'CH', value: 148.3 }] },
    options: { title: 'Value by region', unit: 'EUR m', source: 'Invented sample data', classes: 5, size: { width: 720, height: 270 } } };
  const drawn = (render({ spec: map }).body as { size: { height: number } }).size.height;
  expect((cliMeasure({ spec: map }).body as { size: { height: number } }).size.height).toBe(drawn);

  // A pin far taller than the map still finds the empty band: the canvas stays the pin plus the footer.
  const tall = { ...map, options: { ...map.options, size: { width: 720, height: 1200 } } };
  const found = (cliMeasure({ spec: tall }).body as { size: { height: number } }).size.height;
  expect(found).toBeLessThan(700);
  const fitted = { ...map, options: { ...map.options, size: { width: 720, height: Math.round((found - (drawn - 270)) * 10) / 10 } } };
  expect((render({ spec: fitted }).body as { size: { height: number } }).size.height).toBeCloseTo(found, 0);
});

describe('matrix widths', () => {
  // The width floor counted the length of a turned column name, and that length grows with the width, so a heatmap
  // drew at 380 px, was refused from 420 px and drew again from 505 px.
  it('draws at every width above the first one that draws', () => {
    const names = ['Partner onboarding across channels', 'Onboarding and renewal in Europe', 'Channel and digital', 'Partner retention and quality', 'Partner onboarding', 'Renewal quality of digital partners',
      'Platform and services retention', 'Renewal and services', 'Channel renewal and platform', 'Europe renewal channel', 'Retention channel', 'Enterprise services and quality'];
    const data = { categories: names.map((label, ci) => ({ id: `c${ci}`, label })),
      series: ['North', 'South', 'East', 'West region', 'Central and Eastern', 'Online', 'Retail'].map((label, ri) => ({ id: `r${ri}`, label, values: names.map((_, ci) => (ci * 3 + ri * 7) % 10 + 0.5) })) };
    const annotations = [{ kind: 'callout', at: { categoryId: 'c5', seriesId: 'r1' }, text: 'Strike in Dec' }];
    const drawn = [360, 380, 400, 420, 440, 460, 480, 500, 520].map(width =>
      layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { title: 'Scores differ', highlight: 'r1', annotations, size: { width } } } as never)).refused !== true);
    expect(drawn).toContain(true);
    expect(drawn.slice(drawn.indexOf(true))).not.toContain(false);
  });
});

describe('the cost of a size refusal', () => {
  const at = (type: string, id: string, data: unknown, width: number) => {
    const fixture = getFixtures(type).find((f) => f.id === id)!;
    return resolveChartRequest({ type, data, options: { ...fixture.options, annotations: fixture.annotations, size: { width } } } as never);
  };
  const dataOf = (type: string, id: string) => getFixtures(type).find((f) => f.id === id)!.data;
  // A React host measures a chart it rendered refused; the measure must not lay out the widths render advice already searched.
  // A refused width also tries its narrower form (NARROW_FORM): that is another layout of the same width.
  it('lays out each width once when a refused render is measured', () => {
    const widths: string[] = [];
    const heatmap = getChart('heatmap')!;
    const layout = heatmap.layout;
    const spy = vi.spyOn(heatmap, 'layout').mockImplementation((data, options) => {
      const size = (options as { size?: { width: number; height?: number } }).size;
      if (size && size.height === undefined && (options as { belowMinimum?: string }).belowMinimum !== 'refuse') widths.push(`${size.width}:${NARROW_FORM in options!}`);
      return layout(data, options);
    });
    try {
      const data = structuredClone(dataOf('heatmap', 'torture-long-labels')) as { categories: { id: string }[]; series: { values: unknown[] }[] };
      data.categories = Array.from({ length: 14 }, (_, i) => ({ ...data.categories[i % 5]!, id: `c${i}` }));
      for (const row of data.series) row.values = Array.from({ length: 14 }, (_, i) => row.values[i % 5]);
      const request = at('heatmap', 'torture-long-labels', data, 320);
      const refused = layoutResolvedRequest(request);
      expect(refused.refused).toBe(true);
      const measured = measureLayout(request, refused);
      expect(measured.refused?.warnings[0]?.fix).toEqual(refused.warnings[0]?.fix);
    } finally { spy.mockRestore(); }
    expect(widths.length).toBeGreaterThan(5);
    expect(new Set(widths).size).toBe(widths.length);
  });

  // Measure's full-chart search reads whether a stored width drew compact; a stored probe without its mode named a compact width as the minimum.
  it('names a minimum width where a refused box draws in full', () => {
    const data = structuredClone(dataOf('box', 'mixed-support-groups'));
    const request = at('box', 'mixed-support-groups', data, 280);
    const { minWidth } = measureLayout(request, layoutResolvedRequest(request));
    expect((layoutResolvedRequest(at('box', 'mixed-support-groups', data, minWidth)) as Geometry).mode).not.toBe('compact');
  });

  // A chart that draws in full and is measured again at another width, from a new copy of the same spec (an agent
  // trying widths), laid out every narrower width of the minimum-width search again.
  it('lays out at most two widths when a chart that draws in full is measured again at another width', () => {
    const spec = { type: 'column', data: { categories: [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }, { id: 'east', label: 'East' }, { id: 'west', label: 'West' }],
      series: [{ id: 'orders', label: 'Orders', values: [42, 35, 51, 28] }] }, options: { title: 'East takes the most orders', unit: 'k' } };
    const column = getChart('column')!;
    const layout = column.layout;
    const widths = new Set<number>();
    const spy = vi.spyOn(column, 'layout').mockImplementation((data, options) => {
      const size = (options as { size?: { width: number; height?: number } }).size;
      if (size && size.height === undefined) widths.add(size.width);
      return layout(data, options);
    });
    try {
      const first = measure({ ...structuredClone(spec), options: { ...spec.options, size: { width: 960 } } });
      expect(first.geometry?.mode).toBe('full');
      widths.clear();
      const again = measure({ ...structuredClone(spec), options: { ...spec.options, size: { width: 600 } } });
      expect(again.minWidth).toBe(first.minWidth);
    } finally { spy.mockRestore(); }
    expect(widths.size).toBeLessThanOrEqual(2);
  });

  // A caller that skips validation can pass data whose JSON hides its content (class instances, a BigInt), and the shared probe store gave the second chart the first chart's minimum width or threw.
  it('measures unvalidated data that JSON cannot show on its own and never throws on it', () => {
    class Row {
      #label: string;
      constructor(readonly _id: string, label: string) { this.#label = label; }
      get id() { return this._id; }
      get label() { return this.#label; }
      get cells() { return { v: 42 }; }
    }
    const table = (label: string) => ({ columns: [{ id: 'label', kind: 'rowLabel', label: 'Metric' }, { id: 'v', kind: 'value', label: 'Value', format: '1,234' }],
      rows: ['a', 'b', 'c'].map((id, i) => new Row(id, `${label} ${i + 1}`)) });
    const measured = (data: object) => measureResolvedRequest(resolveChartRequest({ type: 'table', data, options: { size: { width: 960 } } } as never));
    const short = measured(table('N')).minWidth;
    expect(measured(table('A much longer row label that needs width')).minWidth).toBeGreaterThan(short);
    expect(() => measured({ ...table('N'), note: 10n })).not.toThrow();
  });

  // A grid prepares a new data object on every call, so a host that renders it refused again at another width searched every width again.
  it('reuses the widths a refused grid searched when the host renders it at another width', () => {
    const grid = getChart('grid')!;
    const layout = grid.layout;
    let calls = 0;
    const spy = vi.spyOn(grid, 'layout').mockImplementation((data, options) => { calls++; return layout(data, options); });
    const count = (run: () => LayoutResult) => { calls = 0; const result = run(); return [calls, result.warnings[0]] as const; };
    try {
      const data = structuredClone(dataOf('grid', 'status-panel-hatched-key'));
      const [fresh, freshAdvice] = count(() => layoutResolvedRequest(at('grid', 'status-panel-hatched-key', structuredClone(data), 300)));
      layoutResolvedRequest(at('grid', 'status-panel-hatched-key', data, 280));
      const [again, advice] = count(() => layoutResolvedRequest(at('grid', 'status-panel-hatched-key', data, 300)));
      expect(advice).toEqual(freshAdvice);
      expect(again).toBeLessThan(fresh / 2);
    } finally { spy.mockRestore(); }
  });

  // Advice copies the refusal it advises on, so render tried the smaller type class a second time for the copy.
  it('tries the smaller type class once for a refused render', () => {
    const table = getChart('table')!;
    const layout = table.layout;
    let capped = 0;
    const spy = vi.spyOn(table, 'layout').mockImplementation((data, options) => {
      if (typeClassCap() !== undefined && (options as { size?: { width: number } }).size?.width === 720) capped++;
      return layout(data, options);
    });
    try {
      const refused = layoutResolvedRequest(at('table', 'cohort-heat-calendar', structuredClone(dataOf('table', 'cohort-heat-calendar')), 720));
      expect(refused.refused).toBe(true);
    } finally { spy.mockRestore(); }
    expect(capped).toBe(1);
  });

  // A caller that edits the prepared data of a resolved diagram between two refused renders got the advice of the data before the edit.
  it('advises on the prepared data as edited between two refused renders', () => {
    const team = (id: string) => ({ id, kind: 'entity', shape: { kind: 'roundedRect' }, label: `Regional sales team ${id}` });
    const spec = () => ({ type: 'diagram', data: { nodes: [team('north')], edges: [] as unknown[] }, options: { variant: 'hierarchy', title: 'Sales structure', size: { width: 120 } } });
    const grow = (data: { nodes: unknown[]; edges: unknown[] }) => ['east', 'south', 'west', 'central'].forEach((id, index, ids) => {
      data.nodes.push(team(id));
      data.edges.push({ id: `to-${id}`, source: { nodeId: index ? ids[index - 1]! : 'north' }, target: { nodeId: id } });
    });
    const request = resolveChartRequest(spec() as never);
    expect(layoutResolvedRequest(request).refused).toBe(true);
    grow(request.data as never);
    const edited = spec();
    grow(edited.data);
    expect(layoutResolvedRequest(request).warnings[0]).toEqual(layoutResolvedRequest(resolveChartRequest(edited as never)).warnings[0]);
  });
});

// Prevents a pinned slope from refusing a 180–269 px slot where its end labels fit, from drawing a
// plot under 80 px there.
it('draws a pinned slope under its 270 px floor while its plot keeps 80 px', () => {
  const slope = getChart('slope')!;
  const spec = getFixtures('slope').find((f) => f.id === 'cost-per-unit-plants')!;
  const draw = (height: number) => slope.layout(spec.data as never,
    { ...spec.options, target: 'report', size: { width: 960, height } } as never) as Geometry & { refused?: boolean };
  const pinned = draw(240);
  expect(pinned.refused).toBeUndefined();
  expect(pinned.plot.h).toBeGreaterThanOrEqual(80);
  const short = draw(200);
  expect(short.refused).toBe(true);
  const minimum = short.warnings[0]!.expected?.minimum as { width: number; height: number };
  expect(minimum.height).toBeLessThan(270);
  expect(draw(minimum.height).refused).toBeUndefined();
});

// A pinned Pareto can leave value labels without room. The reading must identify them.
it('lists every value label omitted by a pinned Pareto', () => {
  const f = getFixtures('pareto').find((x) => x.id === 'revenue-concentration')!;
  const options = { ...f.options, target: 'dashboard', size: { width: 320, height: 353 } };
  const geo = getChart('pareto')!.layout(f.data as never,
    options as never) as Geometry & { refused?: boolean };
  expect(geo.refused).toBeUndefined();
  const hidden = geo.labels.filter((l) => l.hidden !== undefined && l.hidden !== 'redundant' && ['point', 'grandTotal'].includes(l.kind));
  expect(hidden.length).toBeGreaterThan(0);
  const body = render({ spec: { type: 'pareto', data: f.data, options }, return: ['reading'] }).body as { reading: { omissions: { labelId: string }[] } };
  expect(body.reading.omissions.map(item => item.labelId)).toEqual(expect.arrayContaining(hidden.map(label => label.id)));
});

// A series is named on the chart when a drawn text it owns (an end name or its key entry) holds its name.
const namedOnChart = (geo: Geometry, id: string, name: string) => geo.scene.some((node) => node.t === 'text' && node.opacity !== 0
  && node.owner?.seriesId === id && node.lines.join(' ').includes(name));
const card = (type: string, data: object, options: object = {}, annotations: object[] = []) =>
  measure({ type, data, annotations, options: { title: 'A two-line title that wraps on a small dashboard card', ...options, target: 'dashboard', size: { width: 400, height: 300 } } } as never).geometry as Geometry;

// Prevents a pinned slope from dropping the end names of its context lines: since 0.41.0 no note names them.
it('names every line of a pinned slope at its end, one type step down when the rail needs it', () => {
  const names = ['Alpha Group', 'Beta Works', 'Gamma Labs', 'Delta Systems', 'Epsilon', 'Zeta Partners', 'Eta Cloud', 'Theta Soft', 'All others'];
  const ends = [[11, 25], [22, 20], [19, 15], [13, 11], [10, 9], [8, 7.5], [6, 5.2], [5.8, 4.2], [4.6, 3.1]];
  const geo = card('slope', { categories: [{ id: 'a', label: '2020' }, { id: 'b', label: '2025' }],
    series: names.map((label, i) => ({ id: `s${i}`, label, values: ends[i] })) }, { highlight: 's0', subtitle: { company: 'Research Group', measure: 'Market share', period: '2020 vs 2025' }, unit: '% of all seats', source: 'Invented data' });
  expect(names.filter((name, i) => !namedOnChart(geo, `s${i}`, name))).toEqual([]);
});

// Prevents a longer slope name from restoring two name columns and cutting other series names.
it('keeps compact slope names as one label grows at 400 px', () => {
  const fixture = getFixtures('slope').find(f => f.id === 'market-share-shift')!;
  const results = ['Brevinth', 'Brevinth Systems', 'Brevinth Software'].map(name => {
    const data = structuredClone(fixture.data) as SlopeChartData;
    data.series.find(s => s.id === 'brevinth')!.label = name;
    const geo = getChart('slope')!.layout(data as never, { ...fixture.options, size: { width: 400 } } as never) as Geometry;
    const labels = geo.labels.filter(label => label.kind === 'series' && !label.hidden);
    return {
      name,
      left: labels.filter(label => label.owner?.categoryId === '2020').map(label => label.text),
      right: labels.filter(label => label.owner?.categoryId === '2025').map(label => label.text),
    };
  });
  for (const result of results) {
    expect(result.left).toHaveLength(fixture.data.series.length);
    expect(result.left.every(text => !/[A-Za-z…]/.test(text)), result.name).toBe(true);
    expect(result.right).toContain('19.8 Software Company A');
    expect(result.right).toContain('15.2 Software Company B');
    expect(result.right).toContain('11.4 Software Company C');
    expect(result.right.some(text => text.includes(result.name)), result.name).toBe(true);
  }
});

// Prevents a wider slope from cutting names that its narrower compact layout prints whole.
it('keeps whole slope names when the two capped name columns gain room', () => {
  const fixture = getFixtures('slope').find(f => f.id === 'torture-long-labels')!;
  for (const width of [480, 500]) {
    const geo = getChart('slope')!.layout(fixture.data as never,
      { ...fixture.options, size: { ...fixture.options?.size as object, width } } as never) as Geometry;
    expect(geo.labels.filter(label => label.kind === 'series' && !label.hidden && label.title), `${width}px`).toEqual([]);
    expect((fixture.data as SlopeChartData).series.filter(series => !namedOnChart(geo, series.id, series.label ?? series.id)), `${width}px`).toEqual([]);
  }
});

// Prevents a compact slope from leaving a line unnamed when its second end label is off or dropped for density.
it('keeps a name for every line of a compact slope', () => {
  const name = 'InternationalTechnologyInfrastructureServicesAndConsultingDivision';
  const named = (geo: Geometry, id: string) => geo.scene.some(node => node.t === 'text' && node.opacity !== 0
    && node.owner?.seriesId === id && /[A-Za-z]{4}/.test(node.lines.join(' ')));
  const layout = (series: object[], width: number, height: number) => getChart('slope')!.layout({ categories: [{ id: 'a', label: '2020' }, { id: 'b', label: '2025' }], series } as never,
    { size: { width, height } } as never) as Geometry;
  const off = layout([{ id: 'intl', label: name, values: [10, { number: 20, label: false }] }, { id: 'other', label: 'Other', values: [20, 10] }], 960, 300);
  expect(named(off, 'intl')).toBe(true);
  const dense = Array.from({ length: 15 }, (_, i) => ({ id: `s${i}`, label: i === 0 ? name : `Unit ${String.fromCharCode(65 + i)}`,
    values: [{ number: 10 + 10 * i, priority: i === 0 ? 1000 : 100 }, { number: 20 + 10 * i, priority: i === 0 ? 1 : 100 }] }));
  // 360 px makes the slope compact for room, 960 px for a cut name.
  for (const width of [360, 960]) {
    const crowded = layout(dense, width, 250);
    expect(dense.filter(s => !named(crowded, s.id)).map(s => s.id), `${width}px`).toEqual([]);
  }
});

// Prevents both rails from dropping the same lines for density, which leaves those lines named nowhere.
it('names each crowded slope line on at least one rail', () => {
  const series = Array.from({ length: 15 }, (_, i) => ({ id: `s${i}`, label: `Unit ${String.fromCharCode(65 + i)} Holdings`, values: [10 + 10 * i, 20 + 10 * i] }));
  const geo = getChart('slope')!.layout({ categories: [{ id: 'a', label: '2020' }, { id: 'b', label: '2025' }], series } as never,
    { size: { width: 360, height: 250 } } as never) as Geometry;
  expect(series.filter(s => !namedOnChart(geo, s.id, s.label)).map(s => s.id)).toEqual([]);
  // A line without a first-rail name never takes the highlighted line's second label.
  const fixture = getFixtures('slope').find(f => f.id === 'dense-20-series')!;
  const dense = getChart('slope')!.layout(fixture.data as never, { ...fixture.options, size: { width: 400, height: 300 } } as never) as Geometry;
  expect(dense.labels.filter(label => label.owner?.seriesId === 'leipzig' && label.kind === 'series' && !label.hidden)).toHaveLength(2);
});

// Prevents an authored inline name that finds no seat from leaving its line unnamed: the key names the lines.
it('names inline lines in the key when an inline name finds no seat', () => {
  const f = getFixtures('line').find((x) => x.id === 'gap-bracket')!;
  const geo = card('line', f.data, { ...f.options }, f.annotations);
  expect(namedOnChart(geo, 'loyalty', 'Loyalty stores') && namedOnChart(geo, 'region', 'Regional average')).toBe(true);
});

// Prevents the key fallback from moving, reordering or relabelling a visible legend the author set: it already names every line.
it('keeps an authored legend as set when an inline name finds no seat', () => {
  const f = getFixtures('line').find((x) => x.id === 'gap-bracket')!;
  const geo = card('line', f.data, { ...f.options, legend: { position: 'bottom', order: ['region', 'loyalty'] } }, f.annotations);
  const text = (id: string) => geo.scene.flatMap((n) => n.t === 'text' && n.id === id ? [n.lines.join(' ')] : []).join('');
  expect(geo.legend!.rect.y).toBeGreaterThan(geo.plot.y + geo.plot.h);
  expect(geo.legend!.items.map((i) => [i.id, text(i.labelId)])).toEqual([['region', 'Regional average'], ['loyalty', 'Loyalty stores']]);
});

// Prevents a combo's axis title, the only key of its line, from losing its seat to a column total.
it('keeps the swatched axis title that keys a combo line over a column total it touches', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const geo = card('combo', { categories: months.map((m) => ({ id: m.toLowerCase(), label: m })), series: [
    { id: 'rev', label: 'Revenue', values: [410, 420, 415, 430, 440, 520, 445, 450, 390, 455, 470, 480] },
    { id: 'aov', label: 'Average order value', axis: 'secondary', kind: 'line', values: [58, 59, 58, 59, 59, 67, 59, 59, 51, 59, 60, 60] },
  ] }, { anomaly: { method: 'mad', baseline: 'median' }, secondaryAxis: { acknowledge: true }, dualAxis: { anatomy: true },
    axisTitles: { primary: 'Revenue, €k', secondary: 'Average order value, €' }, valueAxis: { show: true }, valueLabels: 'none',
    subtitle: { measure: 'Revenue and average order value', period: 'FY26 by month' } });
  expect(namedOnChart(geo, 'aov', 'Average order value')).toBe(true);
});

// Prevents an automatic height from stopping under its own plot share when a rotated category row takes part of each added px.
it('keeps the plot share of an automatic Pareto card whose rotated names grow with the canvas', () => {
  const names = ['Authentication service timeout during peak hours in all regions', 'Edge cache miss storm in one region only',
    'Primary database failover', 'Message queue backpressure', 'Expired intermediate certificate', 'Resolver flap',
    'Disk pressure on the ingest tier', 'Memory leak in the report renderer', 'Bad configuration rollout, staged',
    'Third-party payment provider degradation', 'Inter-zone network partition', 'Planned maintenance overrun'];
  const values = [992, 2, 1, 1, 1, 1, 0.5, 0.5, 0.4, 0.3, 0.3, 0];
  for (const width of [320, 400]) {
    const geo = measure({ type: 'pareto', data: { items: names.map((label, i) => ({ id: `c${i}`, label, value: values[i] })) },
      options: { title: 'Minutes of downtime by root cause', subtitle: { measure: 'Downtime', period: 'FY25' }, unit: 'minutes', threshold: 95, size: { width } } } as never).geometry as Geometry;
    // The plot of a card also stops at 1.5 times its width.
    expect(Math.max(geo.plot.h / geo.size.height / 0.4, geo.plot.h / geo.plot.w / 1.49)).toBeGreaterThanOrEqual(1);
  }
});

describe('size advice', () => {
  // Pairing the needed width with the auto height measured at the narrow width gives advice that
  // refuses again when applied, so an open height gets the width alone.
  it('advises a size that draws when the height is open', async () => {
    const { layoutResolvedRequest, resolveChartRequest } = await import('../src/core/request');
    const cohort = getFixtures('cohort').find((f) => f.id === 'retention-stepped-column')!;
    // Full mode: the compact form draws this table at 480 px.
    const layout = (size: object) => layoutResolvedRequest(resolveChartRequest({ type: 'cohort', data: cohort.data, options: { ...cohort.options, mode: 'full', size } as never }));
    const refused = layout({ width: 480 });
    expect(refused.refused).toBe(true);
    const fix = refused.warnings[0]!.fix![0]! as { value: { width: number; height?: number } };
    expect(fix.value.height).toBeUndefined();
    expect(layout(fix.value).refused).toBeUndefined();
  });

  // Prevents a size patch that loops or turns a drawn chart into a refusal: a size warning on a chart that
  // draws carries no height patch, and every patch from render and measure leads to a drawn chart at a new size,
  // also when the size came from a width or height argument that a spec patch would not change.
  // The nine requests take about 12 s on a two-core CI runner, so the test sets its own limit above the 15 s default.
  it('names a size patch only at a drawn size, and following the patches never repeats a size', () => {
    const names = ['Field service', 'Net revenue', 'Order intake', 'Rhein-Main', 'Warehouse costs', 'Personnel costs', 'Turnover', 'Black Forest', 'Churn rate', 'Cost of sales', 'Saxony-Anhalt', 'Retail stores'];
    const column = (size: object) => ({ type: 'column', data: { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [
      { id: 'a', label: 'Partner channel', values: names.map((_, i) => (i % 5 === 0 ? 1e9 : 7.5e8)) },
      { id: 'b', label: 'Mid market', values: names.map((_, i) => (i % 3 === 0 ? 1.25e9 : 1.5e9)) },
    ] }, options: { title: 'Revenue by unit', unit: 'EUR', source: 'Invented data', variant: 'grouped', format: '1.2bn', size } });
    const labels = ['Schleswig-Holstein and Hamburg', 'Depreciation of fixed assets', 'Rebilled freight costs', 'Mecklenburg-Western Pomerania', 'Research and development expenses', 'Income from equity-accounted firms', 'Thuringia and Saxony-Anhalt', 'Pension provisions, domestic'];
    const diagram = (size?: object) => ({ type: 'diagram', data: { nodes: labels.map((label, i) => ({ id: `n${i}`, kind: 'entity', shape: { kind: 'roundedRect' }, label, role: i ? 'primary' : 'accent', order: i })),
      edges: [[0, 1], [0, 2], [1, 3], [2, 4], [1, 5], [2, 6], [1, 7]].map(([s, t], i) => ({ id: `e${i}`, source: { nodeId: `n${s}` }, target: { nodeId: `n${t}` } })) },
    options: { variant: 'hierarchy', title: 'Structure of the programme', source: 'Invented data', ...(size ? { size } : {}) } });
    const fixture = (type: string, id: string, size: object) => {
      const found = getFixtures(type as never).find(f => f.id === id)!;
      return { type, data: found.data, options: { ...found.options, size } };
    };
    // A request is a spec plus the CLI width and height. A patch aims at the spec or at one of those arguments.
    type Request = { spec: any; width?: number; height?: number };
    const apply = (request: Request, fix: { path: string }[]): Request => {
      const next = { ...request };
      const toSpec = fix.filter(op => !/^\/(width|height)$/.test(op.path));
      for (const op of fix.filter(op => /^\/(width|height)$/.test(op.path)) as { path: string; value: number }[]) (next as any)[op.path.slice(1)] = op.value;
      return toSpec.length ? { ...next, spec: applyRepair(next.spec, toSpec as never) } : next;
    };
    const sizePatches = (body: any) => [...(body.errors ?? []), ...(body.warnings ?? [])]
      .filter((item: any) => item.fix?.some((op: any) => op.path.endsWith('/options/size') || /^\/(width|height)$/.test(op.path)));
    const requests: [string, Request][] = [
      ['column 480x213', { spec: column({ width: 480, height: 213 }) }],
      ['column 480x270', { spec: column({ width: 480, height: 270 }) }],
      ['column 480x361', { spec: column({ width: 480, height: 361 }) }],
      ['column 360x202.5pt', { spec: column({ width: 360, height: 202.5, unit: 'pt' }) }],
      ['diagram 320x200', { spec: diagram({ width: 320, height: 200 }) }],
      ['diagram 320x200 by argument', { spec: diagram({ width: 800, height: 600 }), width: 320, height: 200 }],
      ['heatmap survey-journey-long-names 480x200', { spec: fixture('heatmap', 'survey-journey-long-names', { width: 480, height: 200 }) }],
      ['heatmap survey-journey-long-names 480x200 by argument', { spec: fixture('heatmap', 'survey-journey-long-names', { width: 800, height: 600 }), width: 480, height: 200 }],
      ['line recession-era-band 1200x200', { spec: fixture('line', 'recession-era-band', { width: 1200, height: 200 }) }],
    ];
    const sizeOf = (request: Request) => JSON.stringify([request.width, request.height, request.spec.options.size]);
    for (const [name, start] of requests) {
      const first = render(start).body as any;
      if (first.ok) expect(sizePatches(first), `${name}: render of a drawn chart names a size patch`).toEqual([]);
      // Every patch of render and of measure, applied once to the request, draws and names no size patch again.
      const patches = [...sizePatches(first), ...sizePatches(cliMeasure(start).body)];
      for (const item of patches) {
        const patched = apply(start, item.fix);
        expect(sizeOf(patched), `${name}: ${item.code} patch changes nothing`).not.toBe(sizeOf(start));
        const after = render(patched).body as any;
        expect(after.ok, `${name}: ${item.code} patch ${sizeOf(patched)} is refused`).toBe(true);
        expect(sizePatches(after), `${name}: ${item.code} patch ${sizeOf(patched)} draws with a size patch`).toEqual([]);
      }
      // Measure's own patches, followed one after another, end without a repeated size.
      let current = start;
      const seen = new Set<string>();
      for (let step = 0; step < 6; step++) {
        expect(seen.has(sizeOf(current)), `${name}: measure came back to ${sizeOf(current)}`).toBe(false);
        seen.add(sizeOf(current));
        const [next] = sizePatches(cliMeasure(current).body);
        if (!next) break;
        current = apply(current, next.fix);
      }
      expect(seen.size, `${name}: measure advice still going after 6 patches`).toBeLessThan(6);
    }
  }, 60_000);

  // Prevents the layout of a card (what React reports) from naming an estimated plot-floor height that refuses:
  // a heatmap at 414 px drew with an estimate of 518 px, and 518 px needs 566 px.
  it('reports the plot-floor estimate of a drawn layout with no patch', () => {
    const found = getFixtures('heatmap').find(f => f.id === 'survey-journey-long-names')!;
    const drawn = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data: found.data, options: { ...found.options, size: { width: 480, height: 414 } } } as never));
    expect(drawn.refused).toBeUndefined();
    const floor = drawn.warnings.find(w => w.code === 'plot-under-floor')!;
    expect(floor.message).toContain('estimated height');
    expect(floor.fix).toBeUndefined();
  });

  // Prevents a plain render of a table from laying out a second, wider frame (1.6x to 2x slower than main) to name a
  // patch: a drawn table with a fixed height reports table-overflow with no patch, and measure names the height that draws.
  it('names the table-overflow height in measure, not in a plain render', () => {
    const found = getFixtures('table').find(f => f.id === 'cohort-heat-relative')!;
    const spec = { type: 'table', data: found.data, options: { ...found.options, size: { width: 1048, height: 379 } } };
    const drawn = render({ spec }).body as any;
    expect(drawn.ok).toBe(true);
    const plain = drawn.warnings.find((warning: any) => warning.code === 'table-overflow');
    expect(plain.fix).toBeUndefined();
    expect(plain.suggest).toContain('measure');
    const overflow = measure(spec).warnings.find(warning => warning.code === 'table-overflow')!;
    expect(overflow.fix).toBeDefined();
    const after = render({ spec: applyRepair(spec, overflow.fix) }).body as any;
    expect(after.ok).toBe(true);
    expect(after.warnings.map((warning: any) => warning.code)).not.toContain('table-overflow');
  });
});

// Prevents a head size the theme sets from drawing smaller because the rows are small.
it('draws table heads at the size the theme sets, at every density', () => {
  const { data, options } = getFixtures('table').find(f => f.id === 'text-scale-small')!;
  const { textScale: _textScale, ...rest } = options as { textScale?: number };
  for (const density of ['compact', 'regular', 'relaxed']) for (const size of [11, 12, 14]) {
    const theme = { preset: 'boardroom', overrides: { type: { label: { size: 13 } }, table: { head: { size } } } };
    const geo = getChart('table')!.layout(data, { ...rest, target: 'dashboard', density, theme, size: { width: 720 } }) as Geometry;
    expect([...new Set(geo.scene.flatMap(n => n.t === 'text' && n.part === 'tableHeader' ? [n.font.size] : []))]).toEqual([size]);
  }
});

describe('textScale under 1', () => {
  // A smaller scale stops each text at the target floor; a size the theme sets under the floor stays its own.
  it('keeps table heads at the floor, and an authored smaller head at its size', async () => {
    const { layoutResolvedRequest, resolveChartRequest } = await import('../src/core/request');
    const small = getFixtures('table').find((f) => f.id === 'text-scale-small')!;
    const heads = (options: object) => {
      const geo = layoutResolvedRequest(resolveChartRequest({ type: 'table', data: small.data, options: { ...small.options, size: { width: 720 }, ...options } as never })) as Geometry;
      return [...new Set(geo.scene.flatMap((n) => n.t === 'text' && n.part === 'tableHeader' ? [n.font.size] : []))];
    };
    expect(heads({})).toEqual([12]);
    const own = { preset: 'boardroom', overrides: { table: { head: { size: 8 } } } };
    for (const textScale of [1, 0.85, 0.5]) expect(heads({ textScale, theme: own })).toEqual([8]);
  });
});

// Prevents shared children from expanding into millions of placements or losing nodes.
it('places every shared-child diagram node once', () => {
  for (const variant of ['hierarchy', 'issue-tree'] as const) {
    const nodes: DiagramData['nodes'] = [{ id: 'root', kind: variant === 'hierarchy' ? 'entity' : 'issue', shape: { kind: 'rectangle' }, label: 'Root' }];
    const edges: NonNullable<DiagramData['edges']> = [];
    let previous = ['root'];
    for (let level = 1; level <= 25; level++) {
      const ids = [`${level}a`, `${level}b`];
      for (const id of ids) nodes.push({ id, kind: variant === 'hierarchy' ? 'entity' : 'driver', shape: { kind: 'rectangle' }, label: id });
      for (const target of ids) for (const source of previous) edges.push({ id: `${source}-${target}`, source: { nodeId: source }, target: { nodeId: target } });
      previous = ids;
    }
    // A short path to a deep child: the child stays below (right of) its deepest parent.
    edges.push({ id: 'root-25a', source: { nodeId: 'root' }, target: { nodeId: '25a' } });
    const result = layoutDiagram({ nodes, edges }, { variant, size: { width: 960, height: 540 } }, false);
    expect(result.marks.nodes.map(node => node.id).sort()).toEqual(nodes.map(node => node.id).sort());
    expect(result.marks.nodes.every(node => Object.values(node.rect).every(Number.isFinite))).toBe(true);
    const rect = new Map(result.marks.nodes.map(node => [node.id, node.rect]));
    const axis = variant === 'hierarchy' ? 'y' : 'x';
    expect(rect.get('25a')![axis]).toBeGreaterThan(rect.get('24a')![axis]);
  }
});

// Prevents an automatic height from dropping the event key's detail that a taller canvas holds.
it('keeps the full event key at an automatic height, whatever the series key does', () => {
  const f = getFixtures('line').find(f => f.id === 'events-key-only')!;
  const { size: _size, ...options } = f.options as { size?: unknown };
  const at = (width: number, legend?: 'none') => getChart('line')!.layout(f.data, { ...options, annotations: f.annotations, legend, size: { width } }) as Geometry;
  for (const width of [480, 800]) {
    const keyed = at(width);
    expect(keyed.warnings.map(warning => warning.code)).not.toContain('event-key-detail-omitted');
    expect(keyed.size.height).toBe(at(width, 'none').size.height);
  }
});

// A spec without the compact fallback reported the static floor, where it refuses.
it('reports no compact floor where belowMinimum refuses', () => {
  const fixture = getFixtures('dot').find(f => f.id === 'dot-range-benchmark')!;
  const measured = measure({ type: 'dot', data: fixture.data, options: { ...fixture.options, belowMinimum: 'refuse', size: { width: 480 } } } as never);
  expect(measured.compactFloor).toBeUndefined();
});

// measure reported a 320 x 28 compact floor for a two-panel bartable that refuses at 358 x 380, so a host laid out at a size that refuses.
it('reports a compact floor where the spec draws and names the compact size below the full floor', () => {
  const fixture = getFixtures('bartable').find(f => f.id === 'cascade-four-years')!;
  const floor = measure({ type: 'bartable', data: fixture.data, options: fixture.options }).compactFloor!;
  expect(floor.width).toBe(280);
  expect(canDraw({ type: 'bartable', data: fixture.data, options: { ...fixture.options, size: floor } }).ok).toBe(true);
  const refused = measure({ type: 'bartable', data: fixture.data, options: { ...fixture.options, size: { width: 358, height: 380 } } }).refused!;
  const minimum = refused.warnings[0]!.expected!.minimum as { width: number; height: number };
  expect(minimum.width).toBe(358);
  expect(canDraw({ type: 'bartable', data: fixture.data, options: { ...fixture.options, size: minimum } }).ok).toBe(true);
});

// The wider-card probe read an mm height as pixels and found no card that prints every name.
it('names a wider card for lost band names at a height authored in mm', () => {
  const fixture = getFixtures('waterfall').find(f => f.id === 'torture-long-labels')!;
  const at = (size: object) => layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: fixture.data, options: { ...fixture.options, size } } as never));
  const px = at({ width: 240, height: 600 });
  const mm = at({ width: 240 * 25.4 / 96, height: 600 * 25.4 / 96, unit: 'mm' });
  expect(px.warnings[0]?.code).toBe('size-below-floor');
  expect(mm.warnings[0]?.code).toBe('size-below-floor');
  expect(mm.warnings[0]?.expected?.minimum).toEqual(px.warnings[0]?.expected?.minimum);
});

// A 360 px phone with a 16 px gutter and a 24 px card padding gives a chart 280 px; the column there was refused.
it('draws a column compact at 280 px, the phone card floor', () => {
  const fixture = getFixtures('column').find(f => f.id === 'grouped-average-marker')!;
  const result = getChart('column')!.layout(fixture.data, { ...fixture.options, size: { width: 280 } });
  expect(result.refused).toBeFalsy();
  expect((result as Geometry).mode).toBe('compact');
});

// Bold bullet row names cut "Order backlog (days)" at 360 to 440 px where regular names fit whole:
// a name that bold would cut prints the whole chart's names at the regular weight.
it('keeps bullet row names whole by giving up their bold weight', () => {
  const fixture = getFixtures('bullet').find(f => f.id === 'ops-dashboard')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'bullet', data: fixture.data, options: { ...fixture.options, size: { width: 400, height: 500 } } }));
  if (geometry.refused) throw new Error('refused');
  const names = geometry.labels.filter(label => label.kind === 'category');
  expect(names.map(label => label.lines.join(' ')).sort()).toEqual((fixture.data as { rows: { label: string }[] }).rows.map(row => row.label).sort());
  expect(geometry.scene.filter(node => node.t === 'text' && node.id.startsWith('label:category:')).map(node => node.t === 'text' && node.font.weight)).not.toContain(600);
});

// measure named a width that draws only at a pinned height, so a host sizing a card from minWidth got a refusal.
it('names a minimum width that draws at the automatic height', () => {
  const series = ['Coastal freight, harbour logistics and bonded warehouse handling for bulk importers', 'Regional rail signalling, track renewal and level-crossing upkeep across older lines',
    'Municipal water treatment, sewer relining and storm-drain mapping for smaller towns', 'Orchard irrigation, frost protection and packing-shed cold chains for fruit growers',
    'Community library lending, archive scanning and reading rooms for rural districts', 'Ferry timetabling, pier maintenance and winter crew rosters for island crossings'];
  const data = {
    categories: ['Northern upland districts and hill farms', 'Southern river valleys and flood plains', 'Eastern coastal plains', 'Western forest foothills'].map((label, index) => ({ id: `c${index}`, label })),
    series: series.map((label, index) => ({ id: `s${index}`, label, values: [0, 1, 2, 3].map((value) => (value + index) % 5) })),
  };
  const options = { variant: 'harvey', scale: 'discrete', title: 'Long names read whole at a generous size', subtitle: { company: 'Invented Group', measure: 'Maturity, 0 = absent to 4 = leading', period: 'May 2026' }, source: 'Invented capability assessment, May 2026' };
  const { minWidth } = measure({ type: 'heatmap', data, options } as never);
  expect(canDraw({ type: 'heatmap', data, options: { ...options, size: { width: minWidth } } } as never)).toMatchObject({ ok: true });
});

// Prevents circular-process arrow labels from losing their last letters: the label box is as wide as its text, so no side padding may be taken from it.
it('prints a circular-process arrow label in full', () => {
  const names = ['Share results', 'Refer leads', 'Qualify fast', 'Deliver value'];
  const labels = ['proof', 'leads', 'deals', 'features'];
  const nodes = names.map((label, i) => ({ id: `s${i}`, kind: 'step', shape: { kind: 'circle' }, label, role: 'primary', order: i + 1 }));
  const edges = labels.map((label, i) => ({ id: `e${i}`, source: { nodeId: `s${i}` }, target: { nodeId: `s${(i + 1) % 4}` }, arrowEnd: true, label }));
  const body = render({ spec: { type: 'diagram', data: { nodes, edges }, options: { variant: 'circular-process', size: { width: 456 } } } }).body as any;
  expect(body.ok).toBe(true);
  expect(body.reading.labelsTruncated).toEqual([]);
});

// Prevents a six-step circular process from dropping arrow labels or drawing them against arrows, arrowheads, nodes or text when space is available.
it('seats all six circular-process arrow labels clear of the whole diagram', () => {
  const names = ['Customers share results', 'New leads arrive from referrals', 'Sales converts leads faster',
    'Revenue funds more product work', 'Product adds visible features', 'Customers see more value'];
  const edgeNames = ['Proof points', 'Referral invites', 'Shorter cycles', 'Investment', 'Releases', 'Advocacy'];
  const nodes = names.map((label, i) => ({ id: `s${i + 1}`, kind: 'step', shape: { kind: 'circle' }, label,
    badge: { text: String(i + 1), role: 'accent' }, role: 'primary', order: i + 1 }));
  const edges = edgeNames.map((label, i) => ({ id: `e${i + 1}`, source: { nodeId: `s${i + 1}` },
    target: { nodeId: `s${(i + 1) % 6 + 1}` }, arrowEnd: true, label }));
  const spec = { type: 'diagram', data: { nodes, edges }, options: { variant: 'circular-process', target: 'dashboard' as const,
    title: 'Circular process: the growth loop', subtitle: 'Growth loop', source: 'Illustrative growth model', size: { width: 920 } } };
  const body = render({ spec }).body as any;
  expect(body.ok).toBe(true);
  expect(body.reading.omissions).toEqual([]);
  const geometry = layoutResolvedRequest(resolveChartRequest(spec));
  if (geometry.refused) throw new Error('refused');
  const marks = geometry.marks as unknown as DiagramMarks;
  const labels = geometry.labels.filter(label => label.id.startsWith('edge-label:') && !label.hidden);
  expect(labels.map(label => label.text).sort()).toEqual([...edgeNames].sort());
  const arrowBoxes = geometry.scene.filter(node => node.t === 'path' && node.part === 'diagramArrow').map(node => {
    const values = (node.t === 'path' ? node.d : '').match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    return boundsOf([0, 2, 4].map(i => ({ x: values[i]!, y: values[i + 1]!, w: 0, h: 0 })));
  });
  for (const label of labels) {
    for (const edge of marks.edges) {
      if (edge.route.kind !== 'polyline') throw new Error('expected orthogonal arrow');
      expect(rectLineDistance(label.rect, edge.route.points), `${label.text} touches ${edge.id}`).toBeGreaterThan(2);
    }
    for (const box of [...arrowBoxes, ...marks.nodes.map(node => node.rect),
      ...geometry.labels.filter(other => other !== label && !other.hidden).map(other => other.rect)]) {
      expect(rectsOverlap(label.rect, box, 2), `${label.text} crowds another part of the diagram`).toBe(false);
    }
  }
});

// A 13-row bar on the default slide canvas was refused, while the same canvas written out as a size drew in compact mode.
it('draws compact on the default slide canvas as it does on the same size written out', () => {
  const categories = Array.from({ length: 13 }, (_, i) => `Region ${i + 1}`);
  const data = { categories, series: [{ id: 'rev', label: 'Revenue', values: categories.map((_, i) => 100 - 3 * i) }] };
  const draw = (options: object) => render({ spec: { type: 'bar', data, options: { title: 'Revenue by region', unit: '$m', ...options } } }).body as any;
  const slide = draw({ target: 'slide' });
  expect(slide.ok).toBe(true);
  expect(slide.reading.mode).toBe('compact');
  expect(slide.size).toEqual(draw({ target: 'slide', size: { width: 888, height: 396, unit: 'pt' } }).size);
  expect(draw({ target: 'slide', belowMinimum: 'refuse' }).errors[0].code).toBe('size-below-floor');
});

// A column of 20 long names at 320 px kept three names and listed the other 17 as redundant, so no fallback saw the loss.
it('draws a column whose names cannot fit or rotate as bars, or lists the names it drops', () => {
  const names = ['Automotive OEM', 'Automotive suppliers', 'Chemicals', 'Consumer goods', 'Energy utilities', 'Financial services', 'Food and beverage', 'Healthcare providers', 'Industrial machinery', 'Insurance',
    'Logistics', 'Media', 'Oil and gas', 'Pharmaceuticals', 'Retail', 'Software', 'Telecommunications', 'Transport', 'Utilities', 'Wholesale'];
  const data = { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
  const spec = (size: { width: number; height?: number }) => ({ type: 'column', data, options: { title: 'Margin by sector', unit: '%', size } });
  const hiddenNames = (geometry: Geometry) => geometry.labels.filter(label => label.kind === 'category' && label.hidden).map(label => label.hidden);
  const stepped = layoutResolvedRequest(resolveChartRequest(spec({ width: 320 }))) as Geometry;
  expect(stepped.type).toBe('bar');
  expect(stepped.warnings.map(w => w.code)).toContain('column-stepped-to-bar');
  expect(hiddenNames(stepped)).toEqual([]);
  // The records read the drawn bars: one per name.
  expect((render({ spec: spec({ width: 320 }) }).body as any).reading.values.total).toBe(20);
  // A pinned height that the rows do not fit keeps the column, and its dropped names are a loss, not redundant.
  const kept = layoutResolvedRequest(resolveChartRequest(spec({ width: 320, height: 443 }))) as Geometry;
  expect(kept.type).toBe('column');
  expect(hiddenNames(kept).length).toBeGreaterThan(0);
  expect(new Set(hiddenNames(kept))).toEqual(new Set(['density']));
  // A pinned height that holds every row draws the bars: the early out for short canvases skips only heights no row layout can hold.
  const tall = layoutResolvedRequest(resolveChartRequest(spec({ width: 320, height: 700 }))) as Geometry;
  expect(tall.type).toBe('bar');
  expect(hiddenNames(tall)).toEqual([]);
});

// Eight long names rotated 45 degrees and were all cut with an ellipsis; only the SVG title kept them, while bars had room for each.
it('draws a column whose rotated names would be cut as bars', () => {
  const names = ['Hospital groups West', 'Hospital groups East', 'Private clinics West', 'Private clinics East', 'Outpatient centres West', 'Outpatient centres East', 'University hospitals', 'Rehabilitation centres'];
  const data = { categories: names.map((label, i) => ({ id: `h${i}`, label })), series: [{ id: 's', label: 'Beds', values: [48, 41, 36, 31, 26, 21, 17, 11] }] };
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { title: 'Beds by provider', size: { width: 480 } } })) as Geometry;
  expect(geometry.type).toBe('bar');
  expect(geometry.labels.filter(label => label.kind === 'category' && (label.hidden || label.title !== undefined)).map(label => label.id)).toEqual([]);
});

// The break glyph's claim reached below the axis and hid the name of the last column on a phone, so the plan column had no name.
it('keeps the name of the column after an axis break on a phone', () => {
  const fixture = getFixtures('column').find(f => f.id === 'stacked-series-cagr')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: fixture.data, options: { ...fixture.options, size: { width: 343, height: 476 } } })) as Geometry;
  const name = geometry.labels.find(label => label.id === 'category:y2022')!;
  expect(name.hidden).toBeUndefined();
});

// A width pinned below the floor refuses. The refusal named 133 px, from its own estimate, where the column, stepped to
// bars as render draws it, draws from 120 px. The advice is the width it draws from, so its check lays out the bars.
it('names the width from which a column that steps to bars draws', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const data = { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
  const at = (width: number) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { title: 'Margin by sector', unit: '%', size: { width } } } as never)) as Geometry;
  const refused = at(100);
  expect(refused.refused).toBe(true);
  const width = (refused.warnings[0]!.fix![0] as { value: { width: number } }).value.width;
  expect(width).toBe(120);
  expect([at(width - 1).refused, at(width).type]).toEqual([true, 'bar']);
});

// A pinned height between the row floor and the bar's real minimum laid out a bar before the column kept its place, which slowed those columns.
it('does not lay out a bar for a pinned height the bar rows and frame cannot fit', () => {
  const names = ['Automotive OEM', 'Automotive suppliers', 'Chemicals', 'Consumer goods', 'Energy utilities', 'Financial services', 'Food and beverage', 'Healthcare providers', 'Industrial machinery', 'Insurance',
    'Logistics', 'Media', 'Oil and gas', 'Pharmaceuticals', 'Retail', 'Software', 'Telecommunications', 'Transport', 'Utilities', 'Wholesale'];
  const data = { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
  const draw = (height: number) => {
    barLayoutCalls.count = 0;
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { title: 'Margin by sector', unit: '%', source: 'Invented', size: { width: 320, height } } })) as Geometry;
    return { type: geometry.type, layouts: barLayoutCalls.count };
  };
  // 560 px is the rows alone at the row floor; the title and the source line need more.
  expect(draw(600)).toEqual({ type: 'column', layouts: 0 });
  const tall = draw(900);
  expect(tall.type).toBe('bar');
  expect(tall.layouts).toBeGreaterThan(0);
});

// A column that stepped to bars at 320 px took the bar's natural and comfortable sizes, so advice to widen drew a column at other sizes.
it('measures a column that stepped to bars with the natural sizes of the chart drawn at its natural width', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const data = { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
  const spec = (width: number) => ({ type: 'column', data, options: { title: 'Margin by sector', unit: '%', size: { width } } }) as never;
  const narrow = measure(spec(320));
  expect((narrow.geometry as Geometry).type).toBe('bar');
  const wide = measure(spec(narrow.naturalWidth));
  expect((wide.geometry as Geometry).type).toBe('column');
  expect([narrow.naturalHeight, narrow.comfortableWidth, narrow.comfortableHeight, narrow.fit]).toEqual([wide.naturalHeight, wide.comfortableWidth, wide.comfortableHeight, wide.fit]);
});

// A 100% share column, and a stacked column with a PY reference, stepped to bars that drew absolute values and no growth labels, with no warning.
it('keeps the column when it draws shares of 100% or growth against a PY reference', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const categories = names.map((label, i) => ({ id: `c${i}`, label }));
  const values = (k: number) => names.map((_, i) => 8 + ((i * k) % 23));
  const draw = (series: object[], options: object) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories, series }, options: { title: 'Margin by sector', size: { width: 320 }, ...options } } as never)) as Geometry;
  const two = [{ id: 'a', label: 'Online', values: values(7) }, { id: 'b', label: 'Stores', values: values(5) }];
  expect(draw(two, {}).type).toBe('bar');
  expect(draw(two, { valueAxis: { percent: true } }).type).toBe('column');
  const withPy = [...two, { id: 'py', label: 'PY', role: 'reference', scenario: 'PY', values: values(3).map((v) => v * 2) }];
  expect(draw(withPy, { variant: 'stacked' }).type).toBe('column');
});

// A column with a total category stepped to bars, which draw the total as one more plain row, with no gap, divider or bold type.
it('keeps the column when a category is a total', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const draw = (role?: 'total') => {
    const categories = names.map((label, i) => (i === 19 && role ? { id: `c${i}`, label, role } : { id: `c${i}`, label }));
    const data = { categories, series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
    return layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { title: 'Margin by sector', unit: '%', size: { width: 320 } } } as never)) as Geometry;
  };
  expect(draw().type).toBe('bar');
  expect(draw('total').type).toBe('column');
});

// The step lost one more column setting in each review round, so a column steps to bars only when every setting and data key of the request is one a bar draws as a column does.
it('keeps the column for every setting a bar draws differently, drops or has not been checked', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const categories = names.map((label, i) => ({ id: `c${i}`, label }));
  const values = (k: number) => names.map((_, i) => 8 + ((i * k) % 23));
  const single = [{ id: 's', label: 'Margin', values: values(7) }];
  const stack = [{ id: 'a', label: 'Online', values: values(7) }, { id: 'b', label: 'Stores', values: values(5) }];
  const draw = (series: object[], options: object = {}, cats: object[] = categories) => {
    barLayoutCalls.count = 0;
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: cats, series }, options: { title: 'Margin by sector', unit: '%', size: { width: 320 }, ...options } } as never)) as Geometry;
    return { type: geometry.type, layouts: barLayoutCalls.count };
  };
  const at = (categoryId: string, seriesId = 's') => ({ categoryId, seriesId });
  const kept: [string, object[], object][] = [
    ['labels.segment content', stack, { variant: 'stacked', labels: { segment: ['absolute', 'percent'] } }],
    ['labels.point content', single, { labels: { point: ['absolute', 'category'] } }],
    ['labels.annotation off', single, { labels: { annotation: false }, annotations: [{ kind: 'note', at: at('c3'), text: 'A note' }] }],
    ['labels.growth', stack, { variant: 'stacked', labels: { growth: true } }],
    ['strings.range', single, { strings: { range: 'Spread' } }],
    ['two cagr annotations', single, { annotations: [{ kind: 'cagr', from: 'c0', to: 'c9' }, { kind: 'cagr', from: 'c9', to: 'c19' }] }],
    ['value line with a value and a span', single, { annotations: [{ kind: 'valueLine', value: 20, from: 'c3', to: 'c12' }] }],
    ['indicator100 on a raw stack', stack, { variant: 'stacked', annotations: [{ kind: 'indicator100' }] }],
    ['valueAxis.max', stack, { variant: 'stacked', valueAxis: { max: 50 } }],
    ['netLine.connectors', stack, { variant: 'stacked', netLine: { connectors: true } }],
    ['stacked100', stack, { variant: 'stacked100' }],
    ['scaleGroup', single, { scaleGroup: { y: 'g1' } }],
    ['story', single, { story: { steps: [{ id: 's1', title: 'One', highlight: 'c3' }] } }],
    ['embed', single, { embed: { width: 320 } }],
    ['cell range', [{ id: 's', label: 'Margin', values: values(7).map((v, i) => (i === 3 ? { number: v, range: { low: v - 3, high: v + 4 } } : v)) }], {}],
    ['cell details', [{ id: 's', label: 'Margin', values: values(7).map((v, i) => (i === 3 ? { number: v, details: { orders: 12 } } : v)) }], { detailFields: [{ key: 'orders' }] }],
  ];
  for (const [name, series, options] of kept) expect(draw(series, options), name).toEqual({ type: 'column', layouts: 0 });
  // What a bar draws as a column does still steps, so the list does not block the plain case.
  for (const [name, series, options] of [
    ['plain', single, {}],
    ['one cagr', single, { annotations: [{ kind: 'cagr' }] }],
    ['value line without a span', single, { annotations: [{ kind: 'valueLine', value: 20 }] }],
    ['value axis minimum', single, { valueAxis: { min: 5 } }],
    ['stack with labels', stack, { variant: 'stacked', labels: { restSeries: false }, strings: { net: 'Net' }, netLine: true }],
  ] as [string, object[], object][]) expect(draw(series, options).type, name).toBe('bar');
});

// The step-to-bars check read a plain string name as an object with unknown keys, so the same names written as { id, label } stepped to bars and the strings stayed a column.
it('steps a column with plain string names to bars as it does the same names written as id and label', () => {
  const names = Array.from({ length: 20 }, (_, i) => `Sector number ${i + 1} of the survey`);
  const series = [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }];
  const draw = (categories: unknown[]) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories, series }, options: { title: 'Margin by sector', unit: '%', size: { width: 320 } } } as never)) as Geometry;
  expect(draw(names).type).toBe('bar');
  expect(draw(names.map(label => ({ id: label, label }))).type).toBe('bar');
});

// The reading of a column that stepped to bars said column, so an agent reading it took the wrong chart type.
it('reports the drawn type in the reading of a column that stepped to bars', () => {
  const names = ['Automotive OEM', 'Automotive suppliers', 'Chemicals', 'Consumer goods', 'Energy utilities', 'Financial services', 'Food and beverage', 'Healthcare providers', 'Industrial machinery', 'Insurance',
    'Logistics', 'Media', 'Oil and gas', 'Pharmaceuticals', 'Retail', 'Software', 'Telecommunications', 'Transport', 'Utilities', 'Wholesale'];
  const data = { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', label: 'Margin', values: names.map((_, i) => 8 + ((i * 7) % 23)) }] };
  const body = render({ spec: { type: 'column', data, options: { title: 'Margin by sector', unit: '%', size: { width: 320 } } }, return: ['reading'] }).body as any;
  expect(body.reading.type).toBe('bar');
});

// Taking owed off a thinned grand total let a pin override the thinning and hide a total the engine draws.
it('keeps the thinned grand total when a pin names another one', () => {
  const categories = Array.from({ length: 24 }, (_, i) => ({ id: `c${i}`, label: `Cat ${i + 1}` }));
  const data = { categories, series: [
    { id: 'a', label: 'A', values: categories.map((_, i) => 1200000 + i * 51234) },
    { id: 'b', label: 'B', values: categories.map((_, i) => 900000 + i * 31234) },
  ] };
  const totals = (labelPlacements?: Record<string, string>) => (layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { title: 'T', variant: 'stacked', size: { width: 560, height: 360 }, ...(labelPlacements ? { labelPlacements } : {}) } })) as Geometry)
    .labels.filter(label => label.kind === 'grandTotal' && label.hidden === undefined).map(label => label.owner.categoryId);
  const pinned = totals({ 'grandTotal:c4': 'aboveStack' });
  expect(pinned).toContain('c1');
  // The pinned total prints only where its seat is free: every total of the chart without the pin stays.
  expect(pinned).toEqual(expect.arrayContaining(totals()));
});

// A roadmap milestone is a small circle with its name outside, so its secondary text had no seat inside the circle and went to an off-page note.
it('draws a roadmap milestone secondary text under its name', () => {
  const lanes = [{ id: 'w1', label: 'Wave 1', orientation: 'vertical', role: 'category', paletteKey: 'w1', order: 1 }, { id: 'w2', label: 'Wave 2', orientation: 'vertical', role: 'category', paletteKey: 'w2', order: 2 }];
  const names = ['Pilot live', 'First ten sites', 'Platform v2 live', 'All sites live'];
  const nodes = names.map((label, i) => ({ id: `m${i}`, kind: 'milestone', shape: { kind: 'circle' }, label, secondaryLabel: `Q${i + 1} FY27`, laneId: i < 2 ? 'w1' : 'w2', role: 'category', paletteKey: i < 2 ? 'w1' : 'w2', order: i + 1 }));
  const body = render({ spec: { type: 'diagram', data: { lanes, nodes }, options: { variant: 'roadmap', title: 'Four milestones in two waves', source: 'Invented' } } }).body as any;
  expect(body.ok).toBe(true);
  expect(body.reading.omissions).toEqual([]);
  expect(body.warnings.filter((warning: { code: string }) => warning.code === 'diagram-secondary-label-unplaced')).toEqual([]);
});

// A milestone whose secondary text prints under its name must not open a hover card that only repeats that text.
it('opens no hover card for a roadmap secondary text printed under the name', () => {
  const lanes = [{ id: 'w1', label: 'Wave 1', orientation: 'vertical', role: 'category', paletteKey: 'w1', order: 1 }];
  const nodes = ['Pilot live', 'First ten sites', 'Platform v2 live', 'All sites live'].map((label, i) => ({ id: `m${i}`, kind: 'milestone', shape: { kind: 'circle' }, label, secondaryLabel: `Q${i + 1} FY27`, laneId: 'w1', role: 'category', paletteKey: 'w1', order: i + 1 }));
  const request = resolveChartRequest({ type: 'diagram', data: { lanes, nodes }, options: { variant: 'roadmap', title: 'Four milestones', source: 'Invented' } } as never);
  const geometry = layoutResolvedRequest(request) as Geometry;
  expect(geometry.labels.filter(label => label.id.startsWith('node-label:') && label.text.includes('\n') && !label.hidden).length).toBe(4);
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  expect(records.map(record => record.cardFields)).toEqual([[], [], [], []]);
  expect(records[0]!.fields.map(field => field.key)).toContain('secondaryLabel');
});

// Twelve milestones in three waves on a small canvas: every name must draw, as it does without secondary text.
it('keeps every roadmap milestone name when secondary text crowds the canvas', () => {
  const lanes = [0, 1, 2].map(i => ({ id: `w${i}`, label: `Wave ${i}`, orientation: 'vertical', role: 'category', paletteKey: `w${i}`, order: i + 1 }));
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, kind: 'milestone', shape: { kind: 'circle' }, label: `Milestone ${i} reached`, secondaryLabel: `Q${i % 4} FY27 delivery`, laneId: `w${i % 3}`, role: 'category', paletteKey: `w${i % 3}`, order: i + 1 }));
  const result = layoutDiagram({ lanes, nodes } as never, { variant: 'roadmap', size: { width: 700, height: 400 } } as never, false);
  expect(result.labels.filter(label => label.id.startsWith('node-label:') && label.hidden)).toEqual([]);
  expect(result.warnings.filter(warning => warning.code === 'diagram-node-label-unplaced')).toEqual([]);
});

// A cycle step whose node is tall enough keeps its secondary text inside, so the text must fit the node's own width, not the wider outside label.
it('keeps a cycle step secondary text inside its node', () => {
  const nodes = ['Share results', 'Refer leads', 'Qualify fast', 'Deliver value'].map((label, i) => ({ id: `s${i}`, kind: 'step', shape: { kind: 'circle' }, label, secondaryLabel: 'Customer reply within twenty-four hours', role: 'primary', order: i + 1 }));
  const edges = nodes.map((node, i) => ({ id: `e${i}`, source: { nodeId: node.id }, target: { nodeId: `s${(i + 1) % 4}` }, arrowEnd: true }));
  const result = layoutDiagram({ nodes, edges } as never, { variant: 'circular-process', size: { width: 700, height: 700 } } as never, false);
  const inside = result.labels.filter(label => label.slot === 'inside-secondary' && !label.hidden);
  expect(inside.length).toBeGreaterThan(0);
  for (const label of inside) {
    const node = result.marks.nodes.find(mark => mark.id === label.owner.pointId)!;
    expect(label.rect.w).toBeLessThanOrEqual(node.contentRect.w);
  }
});

// Prevents a bubble matrix with few wide columns from reserving a size key as tall as a column is wide: at a 380 pt
// height the key left the rows no room and the chart refused, though the bubbles it draws are small.
describe('bubble matrix key height', () => {
  const stages = ['Seed', 'Series A', 'Series B', 'Growth'];
  const sizes = [[4, 12, 30, 0], [3, 9, 22, 48], [0, 8, 26, 0], [2, 14, 0, 0], [0, 0, 35, 70], [5, 10, 18, 0], [2, 6, 20, 41], [6, 16, 0, 0]];
  const spec = (size: { width: number; height?: number; unit?: string }) => ({
    type: 'heatmap',
    data: {
      categories: stages.map((label, i) => ({ id: `c${i}`, label })),
      series: sizes.map((row, i) => ({ id: `s${i}`, label: `Company ${i + 1}`, values: row.map(v => (v > 0 ? v : null)), sizes: row })),
    },
    options: { variant: 'bubble', scale: 'discrete', breaks: [0, 50, 70, 100], bubble: { sizeLabel: 'Invested, EUR m', colorLabel: 'Invested, EUR m' }, title: 'Invested capital by stage', source: 'Invented ledger', target: 'slide', size },
  });

  it('draws at 380 pt of height', () => {
    expect(canDraw(spec({ width: 960, height: 380, unit: 'pt' }) as never)).toMatchObject({ ok: true });
  });

  it('keeps a content-fit height: the pinned render at the height it returns is the same SVG', () => {
    const open = render({ spec: spec({ width: 960 }), return: ['svg'] }).body as { svg: string; size: { width: number; height: number } };
    const pinned = render({ spec: spec({ width: open.size.width, height: open.size.height }), return: ['svg'] }).body as { svg: string };
    // The ids hash the request and the sizing attribute names the request's size; the drawing is the rest.
    const drawing = (svg: string) => svg.replace(/-[0-9a-f]{10}\b/g, '').replace(/ data-bp-sizing="[^"]*"/, '');
    expect(drawing(pinned.svg)).toBe(drawing(open.svg));
  });

  // One or two columns drew circles as wide as the column, so the chart grew up to four times as high as wide.
  it('keeps normal circles in the matrix and its key when only one or two columns share the width', () => {
    for (const columns of [1, 2]) {
      const few = spec({ width: 720 });
      few.data.categories.length = columns;
      for (const row of few.data.series) { row.values.length = columns; row.sizes = row.sizes.slice(0, columns); }
      const body = render({ spec: few, return: ['svg'] }).body as { svg: string; size: { height: number } };
      expect(body.size.height).toBeLessThan(900);
      expect(Math.max(...[...body.svg.matchAll(/<circle[^>]* r="([\d.]+)"/g)].map(match => Number(match[1])))).toBeLessThan(40);
    }
  });
});

// The narrow columns of a bubble or Harvey matrix held its rows closer than two wrapped names need, so the second name was dropped.
it.each([['bubble', 350], ['harvey', 420]] as const)('draws every row name of a %s matrix with many narrow columns', (variant, width) => {
  const names = ['Conversion rate per visit', 'Average order value per customer', 'Returning customers per month', 'Time to the first answer'];
  const data = { categories: Array.from({ length: 12 }, (_, ci) => ({ id: `c${ci}`, label: `M${ci}` })),
    series: names.map((label, ri) => ({ id: `s${ri}`, label, values: Array.from({ length: 12 }, (_, ci) => (ci + ri) % 5), ...(variant === 'bubble' ? { sizes: Array.from({ length: 12 }, (_, ci) => 1 + ci % 3) } : {}) })) };
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { variant, ...(variant === 'bubble' ? { bubble: { track: true } } : {}), size: { width } } }));
  if (result.refused) throw new Error(result.warnings[0]!.message);
  expect(result.labels.filter(label => label.kind === 'series' && !label.hidden).map(label => label.id)).toEqual(names.map((_, ri) => `series:s${ri}`));
});

// A heatmap row with a unit of its own printed 410 and 2.1 with no unit anywhere on the chart.
describe('the unit of a heatmap row', () => {
  const draw = (options: Record<string, unknown>, width = 760) => {
    const rows = [['Revenue', '$k', 410], ['Conversion rate', '%', 2.1], ['Average order value', 'EUR', 82]] as const;
    const data = { categories: Array.from({ length: 12 }, (_, ci) => ({ id: `c${ci}`, label: `M${ci}` })),
      series: rows.map(([label, unit, value], ri) => ({ id: `s${ri}`, label, unit, values: Array.from({ length: 12 }, (_, ci) => value + ci) })) };
    const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { ...options, size: { width } } }));
    if (result.refused) throw new Error(result.warnings[0]!.message);
    const texts = (kind: string) => result.labels.filter(label => label.kind === kind && !label.hidden).map(label => label.lines.join(' '));
    return { names: texts('series'), values: texts('point').length };
  };
  const plain = ['Revenue', 'Conversion rate', 'Average order value'];
  it('stands once, in the row name', () => {
    expect(draw({}).names).toEqual(['Revenue, $k', 'Conversion rate, %', 'Average order value, EUR']);
    expect(draw({ unit: 'EUR' }).names).toEqual(plain);
    expect(draw({ unitShown: true }).names).toEqual(plain);
    expect(draw({ subtitle: { measure: 'Share, %' } }).names).toEqual(['Revenue, $k', 'Conversion rate', 'Average order value, EUR']);
  });
  it('stands on every row or on none, and adds no second line where the cells have room', () => {
    const names = ['Sales', 'Marketing', 'Finance', 'Operations'];
    const data = { categories: Array.from({ length: 12 }, (_, ci) => ({ id: `c${ci}`, label: `M${ci}` })), series: names.map((label, ri) => ({ id: `s${ri}`, label, unit: '%', values: Array.from({ length: 12 }, (_, ci) => 10 + ci * ri * 1.5) })) };
    const units = [340, 480, 640].map(width => {
      const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { size: { width } } }));
      if (result.refused) throw new Error(result.warnings[0]!.message);
      return result.labels.filter(label => label.kind === 'series' && label.lines.at(-1)!.endsWith(', %')).length;
    });
    expect(units).toEqual([0, 4, 4]);
  });
  it('gives way before an authored name width does', () => {
    const heads = [{}, { unit: '€k' }].map(unit => {
      const data = { categories: Array.from({ length: 13 }, (_, ci) => ({ id: `c${ci}`, label: `W${ci + 31}` })), series: [{ id: 's', label: 'UK & Ireland', ...unit, values: Array.from({ length: 13 }, (_, ci) => 11 + ci) }] };
      const result = layoutResolvedRequest(resolveChartRequest({ type: 'heatmap', data, options: { columnOverrides: { label: { width: 130 } }, size: { width: 476 } } }));
      return result.refused ? 0 : result.labels.filter(label => label.kind === 'category' && !label.hidden).length;
    });
    expect(heads).toEqual([13, 13]);
  });
  it('costs no cell value at any width', () => {
    for (let width = 320; width <= 640; width += 20) expect([width, draw({}, width).values]).toEqual([width, draw({ unitShown: true }, width).values]);
  });
});

// Prevents a slide or print canvas a few percent under the class-size floor from being refused where the same chart
// draws with a slightly smaller type that stays at the reader floor.
describe('type steps toward the reader floor before a size refusal', () => {
  const half = (options: object) => ({
    type: 'bar',
    data: { categories: ['FY21', 'FY22', 'FY23', 'FY24'], series: [{ id: 'cloud', label: 'Cloud', values: [100, 130, 160, 200] }, { id: 'license', label: 'License', values: [124, 118, 109, 97] }] },
    options: { variant: 'grouped', title: 'Cloud doubles in three years while license declines', subtitle: { measure: 'Revenue', period: 'FY21–FY24' }, unit: '$m', source: 'Invented accounts', target: 'slide', size: { width: 360, height: 405 }, ...options },
    annotations: [
      { kind: 'cagr', from: { categoryId: 'FY21', seriesId: 'cloud' }, to: { categoryId: 'FY24', seriesId: 'cloud' } },
      { kind: 'diff', mode: 'absolute', from: { categoryId: 'FY24', seriesId: 'license' }, to: { categoryId: 'FY24', seriesId: 'cloud' } },
    ],
  });
  const run = (spec: object) => layoutResolvedRequest(resolveChartRequest(spec as never));

  it('draws a slide slot 5 px under the floor, names the step and keeps every text at its floor', () => {
    const result = run(half({})) as Geometry;
    expect(result.refused).toBeUndefined();
    expect(result.warnings.find(w => w.code === 'type-stepped')).toMatchObject({ severity: 'info', suggest: expect.stringContaining('360 × 410px') });
    const sizes = result.scene.flatMap(n => n.t === 'text' ? [n.font.size] : []);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11);
  });

  // Prevents measure() from refusing a canvas that render() and canDraw() draw after the type step, which hides the chart in a host that measures first.
  it('measures a stepped canvas as drawn and a refused one as refused, like render and canDraw', () => {
    for (const size of [{ width: 360, height: 405 }, { width: 360, height: 380 }, { width: 200, height: 405 }]) {
      const spec = half({ size });
      const refused = run(spec).refused === true;
      expect(measure(spec as never).refused !== undefined).toBe(refused);
      expect(canDraw(spec as never).ok).toBe(!refused);
    }
    const measured = measure(half({}) as never);
    expect(measured.warnings.map(w => w.code)).toContain('type-stepped');
  });

  // Prevents advice that changes nothing: the note named a canvas one pixel wider, where the text is stepped down again.
  it('names a size that draws the full type sizes', () => {
    for (const [id, asked] of [['segment-migration', 360], ['sales-stages', 605]] as const) {
      const { data, options } = getFixtures('sankey').find(f => f.id === id)!;
      const note = (width: number) => run({ type: 'sankey', data, options: { ...options, target: 'slide', size: { width } } }).warnings.find(w => w.code === 'type-stepped');
      const advised = Number(/at (\d+) ×/.exec(note(asked)!.suggest!)![1]);
      expect(note(advised)).toBeUndefined();
    }
  });

  it('keeps the refusal when the author sets the text size or the refusal', () => {
    // bandFraction holds the gap between the groups, which would close otherwise.
    expect(run(half({ textScale: 1, bandFraction: 0.7 })).refused).toBe(true);
    expect(run(half({ textSize: 18, bandFraction: 0.7 })).refused).toBe(true);
    expect(run(half({ belowMinimum: 'refuse' })).refused).toBe(true);
  });

  it('refuses with the stepped need when the stepped text does not fit either', () => {
    const result = run(half({ size: { width: 200, height: 405 } }));
    expect(result.refused).toBe(true);
    expect(result.warnings[0]!.code).toBe('size-below-floor');
  });
});

// Prevents three diagrams from refusing or crowding on a wide, short full slide: the strategy house refused 28 px short,
// the eight-step stack refused 35 px short, and the six-step cycle drew a disc so wide that four of its six arrowheads were lost.
it('draws the house, the stack and the cycle on a full slide with the height they have', () => {
  const slide = { target: 'slide', size: { width: 888, height: 396, unit: 'pt' } };
  const draw = (spec: object) => render({ spec: { type: 'diagram', ...spec } }).body as any;
  const house = getFixtures('diagram').find(f => f.id === 'strategy-house')!;
  expect(draw({ data: house.data, options: { ...house.options, ...slide } }).ok).toBe(true);

  const named = (labels: string[], shape: string, extra: object = {}) => labels.map((label, i) => ({ id: `n${i}`, kind: 'step', shape: { kind: shape }, label, order: i + 1, role: 'primary', ...extra }));
  const long = ['Depreciation of fixed assets', 'Customer acquisition cost', 'Depreciation and amortisation', 'Pension provisions, domestic',
    'North-West Region (Lowlands)', 'Mid-Atlantic Operations', 'Change in net working capital', 'Maintenance and repair works'];
  expect(draw({ data: { nodes: named(long, 'chevron', { caption: 'Phase' }) }, options: { variant: 'linear-process', ...slide } }).ok).toBe(true);

  const cycle = draw({ data: { nodes: named(['Field service', 'Licence income', 'Net revenue', 'Upper region', 'Eastern Europe', 'Marketing spend'], 'circle') }, options: { variant: 'circular-process', ...slide } });
  expect(cycle.ok).toBe(true);
  expect(cycle.warnings.filter((warning: any) => warning.code === 'diagram-arrowhead-unplaced')).toEqual([]);
});

// Prevents the roof cut from hiding a required vision: a three-line vision on a 720 x 316 house that main draws was refused
// ("label unplaced") because the cut left the roof shorter than the vision's three lines.
it('keeps a three-line vision when the strategy house is a little short', () => {
  const node = (id: string, kind: string, label: string, extra: object = {}) => ({ id, kind, shape: { kind: kind === 'vision' ? 'roof' : 'rectangle' }, label, role: 'primary', ...extra });
  const data = {
    groups: [{ id: 'g', title: 'Grow', role: 'primary', order: 1 }],
    nodes: [node('v', 'vision', 'Trusted growth\npartner for\nevery customer'), node('o', 'objective', 'Grow', { groupId: 'g' }),
      node('a', 'initiative', 'New segments', { groupId: 'g', order: 1 }), node('b', 'initiative', 'Pricing', { groupId: 'g', order: 2 }),
      node('e', 'enabler', 'People', { order: 1 }), node('f', 'foundation', 'Customer trust')],
  };
  const body = render({ spec: { type: 'diagram', data, options: { variant: 'strategy-house', size: { width: 720, height: 316 } } } }).body as any;
  expect(body.errors).toEqual([]);
});

// Prevents a short org chart from floating in the middle of a tall plot: under a host-set height the level gaps grow
// into the spare height, and a plot with no spare height keeps the natural gaps.
it('spreads an org chart over the height the host sets', () => {
  const spec = getFixtures('diagram').find(f => f.id === 'org-structure')! as any;
  const span = (height: number, heightFill?: string) => {
    const result = layoutDiagram(spec.data, { ...spec.options, size: { width: 888, height }, ...(heightFill ? { heightFill } : {}) } as never, false);
    const rects = result.marks.nodes.map(mark => mark.contentRect);
    return Math.max(...rects.map(r => r.y + r.h)) - Math.min(...rects.map(r => r.y));
  };
  const natural = span(150);
  expect(span(396)).toBeGreaterThan(1.3 * natural);
  expect(span(396)).toBeLessThan(2.6 * natural);
  // heightFill 'none' is the old look: the natural gaps at any canvas height.
  expect(span(396, 'none')).toBe(natural);
});

// A KPI tile, a pie and a four-bar column that fit a 200 to 240 px dashboard tile were refused by the fixed 280 px floor; a hundred bars still do not fit.
it('draws a KPI, a pie and a column below 280 px when their content fits, and refuses a column whose bars do not', () => {
  const at = (type: string, data: unknown, options: object, width: number, height: number) =>
    layoutResolvedRequest(resolveChartRequest({ type, data, options: { target: 'dashboard', size: { width, height }, ...options } } as never)) as Geometry;
  const quarters = { categories: ['2021', '2022', '2023', '2024'], series: [{ id: 'rev', label: 'Revenue', values: [10, 12, 15, 19] }] };
  const slices = { categories: ['North', 'South', 'East', 'West'].map(label => ({ id: label, label })), series: [{ id: 's', label: 'Sales', values: [40, 30, 20, 10] }] };
  for (const width of [160, 200, 240]) {
    expect(at('kpi', { label: 'Revenue', value: 4200000, format: '$1.2M' }, {}, width, 110).refused, `kpi ${width}`).toBeFalsy();
    expect(at('column', quarters, { title: 'Revenue grows' }, width, 200).refused, `column ${width}`).toBeFalsy();
  }
  expect(at('pie', slices, {}, 240, 240).refused).toBeFalsy();
  // A pie whose circle and labels need 212 px in the narrow text sizes names that width.
  expect(at('pie', slices, {}, 200, 240)).toMatchObject({ refused: true, warnings: [{ code: 'size-below-floor', expected: { minimum: { width: 212 } } }] });
  const hundred = { categories: Array.from({ length: 100 }, (_, i) => `Item ${i + 1}`), series: [{ id: 's', label: 'Count', values: Array.from({ length: 100 }, (_, i) => 1 + (i % 13)) }] };
  expect(at('column', hundred, {}, 200, 240)).toMatchObject({ refused: true, warnings: [{ code: 'size-below-floor', expected: { minimum: { width: 280 } } }] });
  expect(at('column', hundred, {}, 280, 240).refused).toBeFalsy();
});

// Line, bar and waterfall in a dashboard card drew a size message under 280 px; they now draw down to 200 px and refuse below it.
it('draws a line, bar and waterfall at 200 px in a dashboard card and refuses them below it', () => {
  const data = { categories: ['Jan', 'Feb', 'Mar'], series: [{ id: 's', label: 'Sales', values: [10, 12, 15] }] };
  for (const type of ['line', 'bar', 'waterfall']) {
    const at = (width: number, target = 'dashboard') => layoutResolvedRequest(resolveChartRequest({ type, data: type === 'waterfall' ? { items: [{ id: 'a', label: 'Start', type: 'total', value: 10 }, { id: 'b', label: 'Gain', value: 5 }, { id: 'c', label: 'End', type: 'total' }] } : data, options: { target, size: { width, height: 240 } } } as never)) as Geometry;
    expect(at(200).refused, type).toBeFalsy();
    expect(at(199).refused, type).toBe(true);
    expect(at(200, 'report').refused, type).toBe(true);
  }
});

// A crowded quarter row must keep the newest period beside its value and keep value ticks at the smaller type size.
it('keeps the latest quarter on a narrow dashboard column', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: 'q' + i, label: `Q${i % 4 + 1} ${23 + Math.floor(i / 4)}` }));
  const data = { categories, series: [{ id: 's', label: 'Sales', values: [111, 114, 118, 117, 128, 131, 138, 139, 141, 146, 145, 156] }] };
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: {
    target: 'dashboard', size: { width: 300, height: 240 }, valueAxis: { show: true },
  } })) as Geometry;
  const drawn = geometry.scene.filter(node => node.t === 'text' && node.opacity !== 0);
  expect(drawn).toContainEqual(expect.objectContaining({ part: 'category', lines: ['Q4 25'], font: expect.objectContaining({ size: 11 }) }));
  expect(drawn).toContainEqual(expect.objectContaining({ part: 'point', lines: ['156'], font: expect.objectContaining({ size: 11 }) }));
  expect(drawn).toContainEqual(expect.objectContaining({ part: 'tick', font: expect.objectContaining({ size: 11 }) }));
  // The names carry data, so they keep the ink of the values and not the muted ink of the ticks.
  const ink = (part: string) => (drawn.find(node => node.part === part) as { fill?: unknown } | undefined)?.fill;
  expect(ink('category')).toEqual(ink('point'));
});

// A dashboard card of 400 px or wider that the usual sizes refuse drew a size message; it draws in the narrow sizes with one warning, and measure agrees with render.
it('draws a refused card from 400 px in the narrow sizes and measures it as drawn', () => {
  const fixture = getFixtures('line').find(f => f.id === 'brand-share-bump')!;
  const request = resolveChartRequest({ type: 'line', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width: 400, height: 270 } } } as never);
  const geometry = layoutResolvedRequest(request) as Geometry;
  expect(geometry.refused).toBeFalsy();
  expect(geometry.warnings.map(w => w.code)).toContain('narrow-sizes-used');
  expect(geometry.presentation?.typeClass).toBe('XS');
  expect(measureResolvedRequest(request).refused).toBeFalsy();
});

// A card of 600 px or wider that the usual sizes refuse drew a size message for a few pixels; it draws in the narrow sizes at every width and keeps the margins and the class of a narrow card.
it('draws a refused card of 600 px and wider in the narrow sizes with one set of margins', () => {
  const fixture = getFixtures('column').find(f => f.id === 'staircase-labels-stacked')!;
  for (const width of [600, 720, 1080]) {
    const request = resolveChartRequest({ type: 'column', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width, height: 270 } } } as never);
    const geometry = layoutResolvedRequest(request) as Geometry;
    expect(geometry.refused, `${width}`).toBeFalsy();
    expect(geometry.warnings.map(w => w.code)).toContain('narrow-sizes-used');
    expect(geometry.presentation?.typeClass, `${width}`).toBe('XS');
    expect(geometry.plot.x, `${width}`).toBeLessThan(40);
    expect(measureResolvedRequest(request).refused, `${width}`).toBeFalsy();
  }
});

// A flipped card at 600 to 615 px also takes the margin step; its drawn-by mark was overwritten, so the CLI measure refused a card that render draws.
it('measures a flipped card in a margin step band as drawn', () => {
  const fixture = getFixtures('diagram').find(f => f.id === 'org-structure')!;
  const spec = { type: 'diagram', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width: 605, height: 270 } } };
  expect((render({ spec } as never).body as { ok: boolean }).ok).toBe(true);
  expect((cliMeasure({ spec } as never).body as { refused?: unknown }).refused).toBeFalsy();
});

// A card that main draws must not be refused by the narrow sizes: this stacked area drew at 320 by 270 px and needed 272 px with the first version.
it('draws a stacked area from the origin at 320 by 270 px in a dashboard card', () => {
  const fixture = getFixtures('line').find(f => f.id === 'stacked-area-from-origin')!;
  const card = { type: 'line', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width: 320, height: 270 } } };
  expect((layoutResolvedRequest(resolveChartRequest(card as never)) as Geometry).refused).toBeFalsy();
});

// A dashboard card under 200 px showed "This chart needs more room" in React for a line, bar or waterfall whose content fits; the live layout draws it, and static output keeps its size error.
it('draws a line, bar and waterfall under 200 px in the live layout and keeps the static size error', () => {
  const periods = { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [{ id: 'a', label: 'Sales', values: [60, 70, 80, 75, 90, 95] }] };
  const steps = { items: [{ id: 's', label: 'Start', value: 100, type: 'total' }, { id: 'a', label: 'Price', value: 20 }, { id: 'b', label: 'Volume', value: -10 }, { id: 'e', label: 'End', type: 'total' }] };
  for (const [type, data] of [['line', periods], ['bar', periods], ['waterfall', steps]] as const) for (const width of [160, 180, 199]) for (const fit of ['fill', 'content'] as const) {
    const request = resolveChartRequest({ type, data, options: { target: 'dashboard', size: { width, height: 300 } } } as never);
    expect((layoutContainerRequest(request, fit) as Geometry).refused, `${type} ${width} ${fit}`).toBeFalsy();
    expect((layoutResolvedRequest(request) as Geometry).refused, `${type} ${width} static`).toBeTruthy();
  }
});

// The name column took width from the bars, and moving names over the baseline must keep them visible.
it('gives each bar a single name line above it on a live dashboard card below 200 px', () => {
  const fixture = getFixtures('bar').find(f => f.id === 'long-category-names')!;
  const at = (width: number) => layoutContainerRequest(resolveChartRequest({
    type: 'bar', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width, height: 420 } },
  }), 'fill') as Geometry;
  const narrow = at(199);
  const wide = at(200);
  const names = narrow.labels.filter(label => label.kind === 'category' && !label.hidden);
  const bars = narrow.scene.filter(node => node.t === 'rect').filter(node => node.part === 'bar');
  expect(names).toHaveLength(fixture.data.categories.length);
  for (const name of names) {
    const bar = bars.find(node => node.owner?.categoryId === name.owner.categoryId)!;
    expect(name.lines).toHaveLength(1);
    expect(name.rect.x).toBe(narrow.plot.x);
    expect(name.rect.y + name.rect.h).toBeLessThan(bar.rect.y);
  }
  expect(narrow.plot.w).toBeGreaterThan(wide.plot.w);
  expect(wide.labels.filter(label => label.kind === 'category').map(label => label.slot))
    .toEqual(names.map(() => 'left'));
});

// A line has no measured width, so a 120 px card drew a 10 px plot 1,300 px tall, and a bar with a break drew with its names hidden: both refuse as before.
it('refuses a live card under 200 px whose plot is under 60 px or whose bar names are hidden', () => {
  const live = (type: string, id: string, width: number, fit: 'fill' | 'content') => {
    const fixture = getFixtures(type).find(f => f.id === id)!;
    return layoutContainerRequest(resolveChartRequest({ type, data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width, height: 300 } } } as never), fit) as Geometry;
  };
  expect(live('line', 'gap-bracket', 120, 'content').refused).toBeTruthy();
  const bar = live('bar', 'axis-break', 199, 'fill');
  expect(bar.refused || bar.labels.every(label => !(label.hidden && label.kind === 'category'))).toBeTruthy();
});

// A slope laid its 720 px reference out in the narrow class, so a 399 px card was taller than the 400 px card; a grid card that main refuses at 400 by 300 px now draws in the narrow class.
it('takes the narrow class for a slope and a grid, with the slope no taller than at 400 px', () => {
  const height = (id: string, width: number) => {
    const fixture = getFixtures('slope').find(f => f.id === id)!;
    return (layoutResolvedRequest(resolveChartRequest({ type: 'slope', data: fixture.data, options: { ...fixture.options, target: 'dashboard', size: { width } } } as never)) as Geometry).size.height;
  };
  expect(height('market-share-shift', 399)).toBeLessThanOrEqual(height('market-share-shift', 400));
  const grid = getFixtures('grid').find(f => f.id === 'metric-ladder')!;
  const card = { type: 'grid', data: grid.data, options: { ...grid.options, target: 'dashboard', size: { width: 400, height: 300 } } };
  expect((layoutResolvedRequest(resolveChartRequest(card as never)) as Geometry).refused).toBeFalsy();
  // A KPI panel in a narrow grid keeps its own 27 px figure; the narrow theme must not reach it.
  const kpis = getFixtures('grid').find(f => f.id === 'kpi-row-status')!;
  const drawn = layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: kpis.data, options: { ...kpis.options, target: 'dashboard', size: { width: 320 } } } as never)) as Geometry;
  expect(Math.max(...drawn.scene.flatMap(node => node.t === 'text' ? [node.font.size] : []))).toBe(27);
});

describe('the type class step at 720 px', () => {
  const status = (width: number) => ({
    type: 'status', theme: 'notation',
    data: {
      rows: [{ id: 'team', label: 'Team and its much longer descriptive name' }],
      columns: [{ id: 'month', label: 'Month and its much longer descriptive name' }],
      cells: [{ row: 'team', col: 'month', state: 'ok', value: { number: 97.5, format: '1.0%' } }],
    },
    options: { title: 'Attainment stays on plan', states: [{ id: 'ok', label: 'On plan', tone: 'good' }], size: { width } },
  });
  // A chart that drew at 719 px was refused at 720 px, where its text steps up to the M class and no longer fits.
  it('draws in S type where the M type does not fit, and measure agrees', () => {
    expect(layoutResolvedRequest(resolveChartRequest(status(719) as never)).refused).toBeUndefined();
    expect(layoutResolvedRequest(resolveChartRequest(status(720) as never)).refused).toBeUndefined();
    expect(measure(status(720) as never).refused).toBeUndefined();
  });
  // A table read its cached layout of the M class back in the S class, so the step did not reach tables.
  it('reaches a table, whose layouts are cached', () => {
    const table = (width: number) => ({
      type: 'table', theme: 'notation',
      data: { columns: [{ id: 'label', kind: 'rowLabel', label: 'Name' }, { id: 'v', kind: 'value', label: 'Value' }], rows: [{ id: 'r1', label: 'Abc '.repeat(26).trim(), cells: { v: 12 } }] },
      options: { rowLabelLines: 1, size: { width } },
    });
    for (const width of [719, 720, 740]) expect(layoutResolvedRequest(resolveChartRequest(table(width) as never)).refused).toBeUndefined();
  });
  // A card with a set height that drew just under 720 or 1080 px was refused just over it: the larger type needed more
  // height than the card had, and the class step answered only a refusal for width.
  it('draws in the smaller type where a set height does not hold the larger type', () => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
    const matrix = (width: number, height: number) => ({ type: 'heatmap',
      data: { categories: months.map((id) => ({ id, label: `${id} planning period regional operating review` })),
        series: ['North', 'East', 'West', 'South'].map((label, ri) => ({ id: `r${ri}`, label, values: months.map((_, ci) => ((ci * 7 + ri * 3) % 9) - 3) })) },
      options: { title: 'Southern regions drive the second half margin slippage', unit: '$m', source: 'Invented sample data', size: { width, height } } });
    for (const width of [719, 720, 1079, 1080]) expect(layoutResolvedRequest(resolveChartRequest(matrix(width, 240) as never)).refused, `${width} px`).toBeUndefined();
    expect(measure(matrix(720, 240) as never).refused).toBeUndefined();
  });
  // A set height under the type's own floor is refused in every type class, yet render laid the chart out once more in
  // the smaller class, which doubled the time of a large chart that ends refused.
  it('lays out no smaller type for a set height under the type floor', () => {
    const line = getChart('line')!;
    const layout = line.layout;
    const classes: (string | undefined)[] = [];
    const spy = vi.spyOn(line, 'layout').mockImplementation((data, options) => { classes.push(typeClassCap()); return layout(data, options); });
    try {
      const result = layoutResolvedRequest(resolveChartRequest({ type: 'line',
        data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id })), series: [{ id: 'sales', label: 'Sales', values: [4, 6, 5, 7] }] },
        options: { title: 'Sales by quarter', size: { width: 960, height: 140 } } } as never));
      expect(result.refused).toBeDefined();
      expect(classes).toEqual([undefined]);
    } finally { spy.mockRestore(); }
  });
});

// Adding a category title to a dense grouped column chart at 320 px hid a value label that the chart prints without it.
it('drops the category title when it would hide a label, and keeps an empty title from changing the chart', () => {
  const fixture = getFixtures('column').find(f => f.id === 'dense-grouped-10x4')!;
  const draw = (categoryAxis?: { title: string }) => layoutResolvedRequest(resolveChartRequest({
    type: 'column', data: fixture.data, options: { ...fixture.options, size: { width: 320 }, ...(categoryAxis ? { categoryAxis } : {}) },
  }));
  const plain = draw();
  const titled = draw({ title: 'Quarter' });
  if (plain.refused || titled.refused) throw new Error('refused');
  expect(titled.warnings.map(w => w.code)).toContain('axis-title-dropped');
  expect(titled.labels.filter(label => label.hidden).length).toBe(plain.labels.filter(label => label.hidden).length);
  const empty = draw({ title: '' });
  if (empty.refused) throw new Error('refused');
  expect(empty.labels.filter(label => label.hidden).length).toBe(plain.labels.filter(label => label.hidden).length);
});

// The height of a narrow card with an event lane came from wider cards without the title, so the title took its row from the plot.
it('gives a category title its own row on a narrow card and leaves the plot its height', () => {
  const { data, options, annotations } = getFixtures('combo').find(f => f.id === 'weekly-events-lane')!;
  const plot = (categoryAxis?: { title: string }) => (layoutResolvedRequest(resolveChartRequest({
    type: 'combo', data, annotations, options: { ...options, size: { width: 320 }, ...(categoryAxis ? { categoryAxis } : {}) },
  } as never)) as Geometry).plot.h;
  expect(plot({ title: 'Week' })).toBeGreaterThan(plot() - 1);
});

// Four groups of three labelled bars were refused on the slide-16x9 preset while the space between the groups stood empty.
it('closes the gap between the groups of a bar chart before it refuses a low canvas', () => {
  const request = (height: number, extra: object = {}) => ({ type: 'bar', data: {
    categories: ['Germany', 'France', 'Italy', 'Spain'].map(label => ({ id: label, label })),
    series: ['2023', '2024', '2025'].map((label, i) => ({ id: label, label, values: [120, 98, 76, 54].map(value => value + 7 * i) })),
  }, options: { title: 'Revenue grew across the period', target: 'slide', size: { width: 720, height }, ...extra } }) as never;
  const drawn = layoutResolvedRequest(resolveChartRequest(request(405)));
  expect(drawn.refused || drawn.labels.filter(({ kind, hidden }) => kind === 'point' && !hidden).length).toBe(12);
  expect(measure(request(405)).refused).toBeUndefined();
  // The refusal names the height the closed form draws at.
  const floor = canDraw(request(300)).minimum!.height;
  expect([floor < 405, canDraw(request(floor)).ok]).toEqual([true, true]);
  expect(canDraw(request(405, { bandFraction: 0.7 })).ok).toBe(false);
  // A target band gives up the row over the plot for its name and bounds.
  for (const id of ['plan-corridor', 'tolerance-band']) {
    const { data, options, annotations } = getFixtures('bar').find((fixture) => fixture.id === id)!;
    expect(canDraw({ type: 'bar', data, annotations, options: { ...options, size: { width: 340, height: 220 } } } as never).ok, id).toBe(true);
  }
});

// The box around each sloped connector hid nine of 25 labels on a half-height slide and lifted one total beside the row above.
it('keeps every value of a stacked bar with connectors, each total on its own row', () => {
  const rows = [['North America', 61, 48, 20], ['Western Europe', 57, 62, 35], ['Germany', 120, 90, 60], ['Japan', 41, 45, 31], ['Rest of world', 33, 30, 25]] as const;
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'bar', data: {
    categories: rows.map(([label]) => ({ id: label, label })),
    series: ['Hardware', 'Software', 'Services'].map((label, i) => ({ id: label, label, values: rows.map(row => row[i + 1] as number) })),
  }, options: { title: 'Services take over the mix', variant: 'stacked', connectors: true, target: 'slide', size: { width: 960, height: 300 } } } as never)) as Geometry;
  expect(result.labels.filter(({ hidden }) => hidden)).toEqual([]);
  const middle = (id: string) => { const { rect } = result.labels.find(label => label.id === id)!; return rect.y + rect.h / 2; };
  for (const [label] of rows) expect(middle(`grandTotal:${label}`)).toBeCloseTo(middle(`segment:Hardware:${label}`), 1);
});

// A net total took the seats of the next columns' names, and a thin part's value beside its bar dropped where a connector starts under it.
it('keeps the column names and the values past a bar end on mixed-sign stacks with connectors', () => {
  const names = ['North', 'South', 'East', 'West', 'Centre', 'Export', 'Online', 'Retail', 'Partner', 'Direct', 'Outlet', 'Other'];
  const values = [[80, 95, 40, 90, -20, 30, 12, 55, -60, 18, 70, 25], [-50, -41, -105, 0, 35, -12, -30, 20, 45, -8, -66, 10]];
  const hidden = (type: 'bar' | 'column', options: object) => (layoutResolvedRequest(resolveChartRequest({ type, data: {
    categories: names, series: ['Hardware', 'Software'].map((label, i) => ({ id: label, label, values: values[i]! })),
  }, options: { title: 'Orders by region', variant: 'stacked', connectors: true, target: 'slide', ...options } } as never)) as Geometry).labels.filter((label) => label.hidden).map(({ id }) => id);
  expect(hidden('column', { format: '0.0', unit: '€m', size: { width: 960, height: 300 } }).filter((id) => id.startsWith('category:'))).toEqual([]);
  expect(hidden('bar', { size: { width: 640 } })).not.toContain('segment:Software:Direct');
});
