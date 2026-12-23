import './helpers/link-core';
import { expect, it } from 'vitest';

import { layoutColumn } from '../src/core/charts/column/layout';
import { layoutLine } from '../src/core/charts/line/layout';
import { render } from '../src/cli/render';
import '../src/core/charts';
import { getChartDefinition } from '../src/core/registry';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { getFixtures } from '../src/fixtures';
import { segmentHitsRect } from '../src/core/geometry';
import { leaderPieces } from '../src/core/label/solver';
import { layoutPie } from '../src/core/charts/pie/layout';

const columns = {
  categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
  series: [{ id: 's', label: 'S', values: [40, 60, 50] }],
};

// A straight line over a value label strikes the number through: the line must break around the text and say so.
it('a line that crosses a label is cut around it and warns', () => {
  const geometry = layoutColumn(columns, { valueAxis: { min: 0, max: 100 }, annotations: [{ kind: 'line', id: 'L', from: { categoryId: 'b', value: 10 }, to: { categoryId: 'b', value: 95 } }] } as never);
  const value = geometry.labels.find((label) => label.owner.categoryId === 'b' && label.kind !== 'category' && !label.hidden)!;
  const runs = geometry.scene.filter((node) => node.part === 'drawing') as { y1: number; y2: number }[];
  expect(runs).toHaveLength(2);
  for (const run of runs) {
    expect(Math.max(run.y1, run.y2) <= value.rect.y - 2 + 1e-6 || Math.min(run.y1, run.y2) >= value.rect.y + value.rect.h + 2 - 1e-6).toBe(true);
  }
  expect(geometry.warnings.find((warning) => warning.code === 'draw-crosses-text')!.message).toContain("'L'");
});

// A value on a chart with no value axis has no honest position: nothing may be drawn, and the author must hear why.
it('a value point on a chart with no value scale warns and draws nothing', () => {
  const geometry = layoutPie({ categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 's', label: 'S', values: [3, 7] }] } as never, {
    annotations: [{ kind: 'line', id: 'L', from: { categoryId: 'a', value: 2 }, to: { categoryId: 'b', value: 4 } }],
  } as never);
  expect(geometry.scene.some((node) => node.part === 'drawing')).toBe(false);
  const warning = geometry.warnings.find((entry) => entry.code === 'bad-anchor')!;
  expect(warning.message).toContain('no value scale');
});

// A drawing past the axis would extend no scale and sit on no data: it must warn and stay off the chart.
it('a value outside the plot warns and draws nothing', () => {
  const geometry = layoutColumn(columns, { annotations: [{ kind: 'arrow', id: 'A', from: { categoryId: 'a', value: 10 }, to: { categoryId: 'b', value: 5000 } }] } as never);
  expect(geometry.scene.some((node) => node.part === 'drawing')).toBe(false);
  expect(geometry.warnings.find((entry) => entry.code === 'bad-anchor')!.message).toContain('outside the plot');
});

// A box claiming its whole area would push the label it encloses away; only its edges may block a seat.
it('a label inside a box stays free', () => {
  const geometry = layoutColumn(columns, { valueAxis: { min: 0, max: 100 }, annotations: [
    { kind: 'box', id: 'B', from: { categoryId: 'a', value: 70 }, to: { categoryId: 'c', value: 95 } },
    { kind: 'text', id: 'T', at: { categoryId: 'b', value: 82 }, text: 'Inside' },
  ] } as never);
  expect(geometry.labels.find((label) => label.id === 'annotation:T')!.slot).toBe('at');
  expect(geometry.warnings.map((warning) => warning.code)).not.toContain('draw-crosses-text');
});

// Writing inside a bar is the plainest use of text on a chart: the bar must not hide it.
it('text at a value inside a bar draws there', () => {
  const geometry = layoutColumn(columns, { valueAxis: { min: 0, max: 100 }, annotations: [{ kind: 'text', id: 'T', at: { categoryId: 'b', value: 20 }, text: 'Inside' }] } as never);
  const text = geometry.labels.find((label) => label.id === 'annotation:T')!;
  expect(text.hidden).toBeFalsy();
  expect(text.slot).toBe('at');
});

// An arrow to a column top meets the value printed there: it lost its head to that value, or its head vanished in the dark column, and read as a plain line.
it('an arrow that meets a value ends before it with its head', () => {
  const data = { categories: columns.categories, series: [{ id: 's', label: 'S', values: [100, 60, 120] }] };
  const definition = getChartDefinition('column')!;
  const geometry = definition.layout(definition.normalize(data), { size: { width: 480, height: 320 }, annotations: [{ kind: 'arrow', id: 'down', from: 'a', to: 'b' }, { kind: 'arrow', id: 'up', from: 'b', to: 'c' }] } as never) as ReturnType<typeof layoutColumn>;
  const head = (id: string) => geometry.scene.find((node) => node.id.includes('drawingHead') && node.owner.annotationId === id) as { d: string; fill: object };
  const value = geometry.labels.find((label) => label.kind === 'point' && label.owner.categoryId === 'b')!.rect;
  const points = [...head('down').d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  expect(points).toHaveLength(3);
  expect(points.every(([x, y]) => x < value.x || y < value.y)).toBe(true);
  expect(head('up').fill).toMatchObject({ theme: { kind: 'line-on-fill' } });
});

// A callout on a negative bar was squeezed between the row's name and the bar, or dropped, while its row was empty past the zero line.
it('a callout on a negative bar stands past the zero line in its own row', () => {
  const definition = getChartDefinition('bar')!;
  const data = { categories: ['Onboarding', 'Checkout', 'Search', 'Support', 'Billing'], series: [{ id: 's', label: 'Change', values: [12, 8, 3, -4, -15] }] };
  for (const width of [360, 480, 600]) {
    const geometry = definition.layout(definition.normalize(data), { size: { width, height: 240 }, annotations: [{ kind: 'callout', id: 'c', at: { categoryId: 'Billing' }, text: 'New flow since May launch' }] } as never) as ReturnType<typeof layoutColumn>;
    const label = geometry.labels.find((entry) => entry.owner.annotationId === 'c')!;
    const bar = geometry.scene.find((node) => node.t === 'rect' && node.id.startsWith('mark:') && node.owner.categoryId === 'Billing') as { rect: { x: number; y: number; w: number; h: number } };
    expect(label.hidden).toBeUndefined();
    expect(label.rect.x).toBeGreaterThan(bar.rect.x + bar.rect.w);
    expect(Math.abs(label.rect.y + label.rect.h / 2 - bar.rect.y - bar.rect.h / 2)).toBeLessThan(2);
  }
});

// On a stacked bar the text took the free end of the row, past another segment, without a line or with a line from that segment, and read as a comment on it.
it('a callout past another segment of its bar has a line that starts at its own segment', () => {
  const definition = getChartDefinition('bar')!;
  for (const [own, other] of [[[-40, -20, -10], [80, 60, 70]], [[20, 40, 50], [30, 60, 70]]]) for (const width of [480, 640]) for (const preferSide of [undefined, 'right']) {
    const data = { categories: ['North', 'South', 'East'], series: [{ id: 'own', label: 'Own', values: own }, { id: 'other', label: 'Other', values: other }] };
    const geometry = definition.layout(definition.normalize(data), { variant: 'stacked', size: { width },
      annotations: [{ kind: 'callout', id: 'c', at: { categoryId: 'North', seriesId: 'own' }, text: 'One plant closed', ...(preferSide ? { preferSide } : {}) }] } as never) as ReturnType<typeof layoutColumn>;
    const label = geometry.labels.find((entry) => entry.owner.annotationId === 'c')!, name = `${own} ${width} ${preferSide}`;
    const rect = (seriesId: string) => (geometry.scene.find((node) => node.part === 'segment' && node.owner.seriesId === seriesId && node.owner.categoryId === 'North') as { rect: { x: number; w: number } }).rect;
    expect(label.hidden, name).toBeUndefined();
    expect(label.rect.x, name).toBeGreaterThan(rect('other').x + rect('other').w);
    expect(Number(label.leader?.d.match(/-?[\d.]+/)?.[0]), name).toBeCloseTo(rect('own').x + rect('own').w, 0);
  }
});

// A mark's own value held the only seat a text on that category had, so the plainest text annotation never drew at any size.
it('text on a category stands past the value printed there', () => {
  const data = { ...columns, series: [{ id: 's', label: 'S', values: [40, -60, -25] }] };
  const geometry = layoutColumn(data, { size: { width: 480, height: 320 }, annotations: [{ kind: 'text', id: 'T', at: 'a', text: 'Price rise in spring' }, { kind: 'text', id: 'N', at: 'c', text: 'A longer remark on this' }] } as never);
  const find = (test: (label: (typeof geometry.labels)[number]) => boolean) => geometry.labels.find(test)!;
  const value = (id: string) => find((label) => label.kind === 'point' && label.owner.categoryId === id).rect;
  const [over, under] = [find((label) => label.id === 'annotation:T'), find((label) => label.id === 'annotation:N')];
  expect([over.hidden, under.hidden]).toEqual([undefined, undefined]);
  expect(over.rect.y + over.rect.h).toBeLessThan(value('a').y);
  expect(under.rect.y).toBeGreaterThan(value('c').y + value('c').h);
});

// A note takes a plain date on a time axis, so a drawing written the same way must not fail as an unknown anchor.
it('a drawing takes plain dates on a time axis', () => {
  const data = { x: ['2024-01-01', '2024-02-01', '2024-03-01'], series: [{ id: 's', label: 'S', values: [1, 2, 3] }] };
  const line = getChartDefinition('line')!;
  const geometry = line.layout(line.normalize(data), { xAxis: { type: 'time' }, annotations: [{ kind: 'arrow', id: 'A', from: '2024-01-01', to: '2024-03-01' }] } as never) as ReturnType<typeof layoutColumn>;
  expect(geometry.warnings.some((warning) => warning.code === 'bad-anchor')).toBe(false);
  expect(geometry.scene.some((node) => node.part === 'drawing')).toBe(true);
});

// A box edge on a category's centre cut its bars and values in half, and a box over one category was refused.
it('a box given by category wraps whole bars, also on one category', () => {
  const box = (from: string, to: string) => layoutColumn(columns, { valueAxis: { min: 0, max: 100 }, annotations: [{ kind: 'box', id: 'B', from: { categoryId: from, value: 0 }, to: { categoryId: to, value: 90 } }] } as never);
  const bar = (geometry: ReturnType<typeof layoutColumn>, id: string) => (geometry.scene.find((node) => node.t === 'rect' && node.owner.categoryId === id && node.id.startsWith('mark:')) as never as { rect: { x: number; w: number } }).rect;
  const xs = (geometry: ReturnType<typeof layoutColumn>) => (geometry.scene.filter((node) => node.part === 'drawing') as never as { x1: number; x2: number }[]).flatMap((run) => [run.x1, run.x2]);
  const wide = box('a', 'b');
  expect(Math.min(...xs(wide))).toBeLessThan(bar(wide, 'a').x);
  expect(Math.max(...xs(wide))).toBeGreaterThan(bar(wide, 'b').x + bar(wide, 'b').w);
  const one = box('c', 'c');
  expect(one.warnings.map((warning) => warning.code)).not.toContain('bad-anchor');
  expect(Math.min(...xs(one))).toBeLessThan(bar(one, 'c').x);
  expect(Math.max(...xs(one))).toBeGreaterThan(bar(one, 'c').x + bar(one, 'c').w);
});

// An arrow given by data points drifted off its note as the width changed: from a text it must start at that text's edge.
it('an arrow from a text annotation starts at the edge of that text at every width', () => {
  for (const width of [360, 960]) {
    const geometry = layoutColumn(columns, { size: { width, height: 360 }, valueAxis: { min: 0, max: 100 }, annotations: [
      { kind: 'text', id: 'note', at: { categoryId: 'a', value: 85 }, text: 'A note' },
      { kind: 'arrow', id: 'A', from: { annotationId: 'note' }, to: { categoryId: 'c', value: 55 } },
    ] } as never);
    const text = geometry.labels.find((label) => label.id === 'annotation:note')!.rect;
    const shaft = geometry.scene.find((node) => node.t === 'line' && node.part === 'drawing') as never as { x1: number; y1: number };
    const gap = Math.hypot(Math.max(text.x - shaft.x1, 0, shaft.x1 - text.x - text.w), Math.max(text.y - shaft.y1, 0, shaft.y1 - text.y - text.h));
    expect(gap).toBeGreaterThan(1);
    // The standard's 4 px tail gap, up to √2 of it off a corner of the text.
    expect(gap).toBeLessThan(4 * Math.SQRT2 + 0.1);
  }
});

// The arrow standard (marks.arrow): a callout arrow and a drawn arrow to a line point must never shrink to a
// head smaller than the marker, touch the marker, or keep a stub of a shaft, at any width.
it('callout and drawn arrows keep the head, tip gap and shortest shaft of the standard at every width', () => {
  const line = getChartDefinition('line')!;
  const data = {
    categories: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, label: id.toUpperCase() })),
    series: [{ id: 's', label: 'S', values: [18, 19, 21, 24, 27, 29] }],
  };
  const pathPoints = (d: string) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);
  for (const width of [360, 480, 720, 960]) {
    for (const annotation of [
      { kind: 'callout', id: 'c', at: { categoryId: 'c', seriesId: 's' }, text: 'Price cut', arrow: true },
      { kind: 'arrow', id: 'c', from: { categoryId: 'a', value: 28 }, to: { categoryId: 'c', seriesId: 's' } },
    ]) {
      type Node = { t: string; owner?: { annotationId?: string; categoryId?: string }; d?: string; x1?: number; y1?: number; cx?: number; cy?: number; fill?: unknown };
      const geometry = line.layout(data as never, { size: { width, height: 320 }, valueAxis: { min: 15, max: 30 }, annotations: [annotation] } as never) as unknown as { scene: Node[] };
      const owned = geometry.scene.filter((node) => node.owner?.annotationId === 'c' && node.t !== 'text');
      const head = owned.find((node) => node.t === 'path' && node.fill !== undefined);
      expect(head, `${annotation.kind} at ${width}`).toBeDefined();
      const [tx, ty, b1x, b1y, b2x, b2y] = pathPoints(head!.d!) as [number, number, number, number, number, number];
      const base = { x: (b1x + b2x) / 2, y: (b1y + b2y) / 2 };
      expect(Math.hypot(tx - base.x, ty - base.y)).toBeCloseTo(8, 1);
      expect(Math.hypot(b1x - b2x, b1y - b2y)).toBeCloseTo(7, 1);
      const point = geometry.scene.find((node) => node.t === 'circle' && node.owner?.categoryId === 'c')!;
      expect(Math.hypot(tx - point.cx!, ty - point.cy!)).toBeGreaterThanOrEqual(3 + 6 - 0.01);
      const shaft = owned.find((node) => node !== head && (node.t === 'line' || node.t === 'path'))!;
      const [sx, sy] = shaft.d ? pathPoints(shaft.d) as [number, number] : [shaft.x1!, shaft.y1!];
      expect(Math.hypot(base.x - sx, base.y - sy), `${annotation.kind} at ${width}`).toBeGreaterThanOrEqual(24 - 0.5);
    }
  }
});

// A bar difference that rides its row must not cover the shorter bar's value, cut through a bar, or merge with another difference into one arrow.
it('a bar difference rides its row only where the row is clear', () => {
  const bar = getChartDefinition('bar')!;
  type Node = { t: string; part?: string; owner?: { annotationId?: string }; d?: string; y1?: number; y2?: number; x1?: number; x2?: number };
  type Label = { owner: { categoryId?: string }; kind: string; hidden?: unknown; rect: { x: number; y: number; w: number; h: number } };
  const run = (values: number[], annotations: unknown[], options: object = {}) => bar.layout({
    categories: values.map((_, i) => ({ id: 'abc'[i]!, label: 'ABC'[i]! })),
    series: [{ id: 's', label: 'S', values }],
  } as never, { size: { width: 360, height: 260 }, annotations, ...options } as never) as unknown as { scene: Node[]; labels: Label[] };
  const diff = (from: string, to: string, extra: object = {}) => ({ kind: 'diff', id: `${from}${to}`, mode: 'absolute', from: { categoryId: from, seriesId: 's' }, to: { categoryId: to, seriesId: 's', ...extra } });
  // The head stops right of the value printed past a short bar.
  const small = run([100, 1], [diff('a', 'b')]);
  const value = small.labels.find((label) => label.owner.categoryId === 'b' && label.kind !== 'category' && !label.hidden)!;
  const head = small.scene.find((node) => node.part === 'arrowHead')!;
  const tipX = Number(head.d!.match(/^M(-?[\d.]+)/)![1]);
  expect(tipX).toBeGreaterThan(value.rect.x + value.rect.w);
  // Two differences into one row keep two separate shafts.
  const shafts = run([100, 80, 20], [diff('a', 'c'), diff('b', 'c')]).scene.filter((node) => node.part === 'diffArrow' && node.t === 'line');
  expect(shafts).toHaveLength(2);
  expect(Math.abs(shafts[0]!.y1! - shafts[1]!.y1!)).toBeGreaterThan(4);
  // An end on a bar's start edge keeps the arrow between the rows, off the bar it would cut through.
  const edge = run([82, 23], [diff('a', 'b', { edge: 'start' })]).scene;
  const start = edge.find((node) => node.part === 'diffArrow' && node.t === 'line')!;
  const barB = (edge.find((node) => node.t === 'rect' && (node.owner as { categoryId?: string } | undefined)?.categoryId === 'b') as unknown as { rect: { y: number; h: number } }).rect;
  expect(start.y1! < barB.y || start.y1! > barB.y + barB.h).toBe(true);
  // A long value past the shorter bar, or a range whisker in its row, keeps the arrow out of that row.
  for (const values of [[100, { number: 99, label: '99 units of goods' }], [80, { number: 20, range: { low: 10, high: 40 } }]]) {
    const scene = run(values as never, [diff('a', 'b')], { size: { width: 960, height: 320 } }).scene;
    const shaft = scene.find((node) => node.part === 'diffArrow' && node.t === 'line')!;
    const rowB = (scene.find((node) => node.t === 'rect' && (node.owner as { categoryId?: string } | undefined)?.categoryId === 'b') as unknown as { rect: { y: number; h: number } }).rect;
    expect(shaft.y1! < rowB.y || shaft.y1! > rowB.y + rowB.h, JSON.stringify(values[1])).toBe(true);
  }
});

// A plan tick just over a column's end must not push the column's value above the tick, where it reads as
// the plan's, and a delta and a callout on that column must stack above it instead of one being dropped or
// leading in from the side on an S-shaped leader.
it('a column under its plan tick keeps its value, and its notes stack straight above', () => {
  const data = {
    categories: ['a', 'b', 'c'].map((id) => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'act', label: 'Actual', values: [455, 470, 552] }, { id: 'plan', label: 'Plan', role: 'reference', values: [450, 505, 545] }],
  };
  type Label = { id: string; slot: string; rect: { x: number; y: number; w: number; h: number }; hidden?: unknown; leader?: unknown };
  const at = { categoryId: 'b', seriesId: 'act' };
  const layout = (annotations: object[]) => (layoutColumn(data as never, { size: { width: 960, height: 300 }, referenceStyle: 'tick', annotations } as never) as unknown as { labels: Label[] }).labels;
  expect(layout([]).find((label) => label.id === 'point:act:b')!.slot).toBe('insideEnd');
  const labels = layout([
    { kind: 'delta', id: 'd', at, vs: { categoryId: 'b', seriesId: 'plan' } },
    { kind: 'callout', id: 'c', at, text: 'Supplier switch delayed launches' },
  ]);
  const find = (id: string) => labels.find((label) => label.id === id)!;
  const [delta, callout] = [find('annotation:d'), find('annotation:c')];
  for (const note of [delta, callout]) expect([note.hidden, note.leader]).toEqual([undefined, undefined]);
  const centre = (label: Label) => label.rect.x + label.rect.w / 2;
  expect(Math.abs(centre(delta) - centre(callout))).toBeLessThan(1);
  expect(callout.rect.y + callout.rect.h).toBeLessThanOrEqual(delta.rect.y);
  // A note wider than its column stacks from its own column's tick, not from a taller neighbour's under its text.
  const fy = (id: string) => ({ categoryId: 'fy23', seriesId: id });
  const wide = (getChartDefinition('column')!.layout({ categories: ['FY21', 'FY22', 'FY23', 'FY24', 'FY25'].map((label) => ({ id: label.toLowerCase(), label })), series: [
    { id: 'revenue', label: 'Revenue', values: [410, 455, 470, 552, 588] }, { id: 'plan', label: 'Plan', role: 'reference', values: [400, 450, 505, 545, 580] }] } as never,
  { size: { width: 720, height: 405 }, title: 'FY23 was the only year below plan', unit: 'EUR m', source: 'Illustrative data', legend: 'top', highlight: ['fy23'], referenceStyle: 'tick', annotations: [
    { kind: 'delta', id: 'd', at: fy('revenue'), vs: fy('plan') },
    { kind: 'callout', id: 'c', at: fy('revenue'), text: 'Supplier switch delayed launches' }] } as never) as unknown as { labels: Label[] }).labels;
  for (const id of ['annotation:d', 'annotation:c']) expect(wide.find((label) => label.id === id)!.hidden, id).toBeUndefined();
  // A lone delta on a column whose value prints above it stands straight over that value, not on a curved leader.
  const lone = (layoutColumn({ categories: data.categories, series: [{ id: 'act', label: 'Actual', values: [412, 450, 561] }] } as never,
    { size: { width: 960, height: 300 }, annotations: [{ kind: 'delta', id: 'd', at: { categoryId: 'c', seriesId: 'act' }, vs: { categoryId: 'a', seriesId: 'act' } }] } as never) as unknown as { labels: Label[] }).labels;
  const [loneDelta, value] = [lone.find((label) => label.id === 'annotation:d')!, lone.find((label) => label.id === 'point:act:c')!];
  expect(loneDelta.leader).toBeUndefined();
  expect(loneDelta.rect.y + loneDelta.rect.h).toBeLessThanOrEqual(value.rect.y);
  // On a narrow chart a plan value never stands centred over a neighbour's column, where it reads as that column's plan.
  const five = { categories: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id.toUpperCase() })), series: [
    { id: 'act', label: 'Actual', values: [410, 455, 470, 552, 588] }, { id: 'plan', label: 'Plan', role: 'reference', values: [400, 450, 505, 545, 580] }] };
  const narrow = layoutColumn(five as never, { size: { width: 360, height: 300 }, referenceStyle: 'tick', highlight: ['c'] } as never) as unknown as
    { labels: (Label & { kind: string; owner: { categoryId?: string } })[]; scene: { t: string; part?: string; owner?: { categoryId?: string }; rect?: Label['rect'] }[] };
  const columns = narrow.scene.filter((node) => node.t === 'rect' && node.rect && node.owner?.categoryId);
  for (const tick of narrow.labels.filter((label) => label.kind === 'tick' && label.hidden === undefined)) {
    for (const column of columns.filter((node) => node.owner!.categoryId !== tick.owner.categoryId)) {
      const r = column.rect!;
      const mid = tick.rect.x + tick.rect.w / 2;
      expect(mid <= r.x || mid >= r.x + r.w, `${tick.id} over ${column.owner!.categoryId}`).toBe(true);
    }
  }
});

// At 360 px the named plan values ("400 Plan") found no seat beside their ticks and all went to the notes.
// With the key naming Plan, they print as numbers; authored tick content keeps the name.
it('a keyed plan tick drops its name where the named value has no seat beside its column', () => {
  const data = { categories: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id.toUpperCase() })), series: [
    { id: 'act', label: 'Actual', values: [410, 455, 470, 552, 588] }, { id: 'plan', label: 'Plan', role: 'reference', values: [400, 450, 505, 545, 580] }] };
  const ticks = (options: object) => (getChartDefinition('column')!.layout(data as never, { size: { width: 360, height: 300 }, referenceStyle: 'tick', legend: 'top', ...options } as never) as unknown as
    { labels: { kind: string; text: string; hidden?: unknown }[] }).labels.filter((label) => label.kind === 'tick');
  expect(ticks({}).map((label) => [label.text, label.hidden])).toEqual(['400', '450', '505', '545', '580'].map((text) => [text, undefined]));
  expect(ticks({ labels: { tick: ['absolute', 'series'] } }).map((label) => label.text)).toContain('400 Plan');
  // At 460 to 520 px the name test read half the label width, so the named values kept their names and all went to the notes.
  const six = { categories: [...data.categories, { id: 'f', label: 'F' }], series: [
    { ...data.series[0]!, values: [...data.series[0]!.values, 600] }, { ...data.series[1]!, values: [...data.series[1]!.values, 610] }] };
  for (const width of [460, 480, 500, 520]) {
    const hidden = (getChartDefinition('column')!.layout(six as never, { size: { width, height: 300 }, referenceStyle: 'tick', legend: 'top' } as never) as unknown as
      { labels: { kind: string; hidden?: unknown }[] }).labels.filter((label) => label.kind === 'tick' && label.hidden !== undefined);
    expect(hidden, `${width} px`).toEqual([]);
  }
  // Two references draw alike ticks: their values keep the names that tell them apart.
  const two = { ...data, series: [...data.series, { id: 'target', label: 'Target', role: 'reference', values: [350, 500, 420, 490, 620] }] };
  const named = (getChartDefinition('column')!.layout(two as never, { size: { width: 400, height: 300 }, referenceStyle: 'tick', legend: 'top' } as never) as unknown as
    { labels: { kind: string; text: string }[] }).labels.filter((label) => label.kind === 'tick');
  expect(named.every((label) => / (Plan|Target)$/.test(label.text))).toBe(true);
});

// On a narrow bar chart a named prior-year value ("117 Prior year") found no seat and its number was missing, and
// labels.tick content parts changed nothing on bars.
it('a keyed reference on a bar chart drops its name where a named value has no seat', () => {
  const data = { categories: ['Germany', 'United Kingdom', 'France', 'Sweden'].map((label) => ({ id: label, label })), series: [
    { id: 'ac', label: 'This year', values: [128, 96, 84, 41] }, { id: 'py', label: 'Prior year', role: 'reference', values: [117, 104, 78, 44] }] };
  const ticks = (width: number, options: object) => (getChartDefinition('bar')!.layout(data as never, { size: { width, height: 300 }, ...options } as never) as unknown as
    { labels: { kind: string; text: string; hidden?: unknown }[] }).labels.filter((label) => label.kind === 'tick' && label.hidden === undefined).map((label) => label.text);
  expect(ticks(340, {}).sort()).toEqual(['104', '117', '44', '78']);
  expect(ticks(720, {})).toContain('117 Prior year');
  expect(ticks(720, { labels: { tick: ['absolute'] } })).toContain('117');
  expect(ticks(340, { labels: { tick: ['absolute', 'series'] } })).toContain('104 Prior year');
});

// A plan tick drew over its column on a page-colour band: the band cut a light line through every column above
// plan, and two columns short of plan put their values in different seats (one in the gap, one inside).
// The tick now draws behind its column, and every column short of plan prints its value inside its end.
it('a plan tick draws behind its column, and each column short of plan keeps its value inside its end', () => {
  const data = { categories: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id.toUpperCase() })), series: [
    { id: 'act', label: 'Actual', values: [118, 109, 131, 112] }, { id: 'plan', label: 'Plan', role: 'reference', values: [115, 115, 122, 126] }] };
  type Node = { id: string; part?: string };
  const run = (options: object) => getChartDefinition('column')!.layout(data as never, { size: { width: 960, height: 400 }, referenceStyle: 'tick', ...options } as never) as unknown as
    { scene: Node[]; labels: { id: string; slot: string }[] };
  const at = (scene: Node[], id: string) => scene.findIndex((node) => node.id === id);
  const behind = run({});
  expect(behind.scene.some((node) => node.part === 'referenceCasing')).toBe(false);
  expect(at(behind.scene, 'ref:plan:a')).toBeLessThan(at(behind.scene, 'mark:act:a'));
  const slot = (labels: { id: string; slot: string }[], id: string) => labels.find((label) => label.id === `point:act:${id}`)!.slot;
  expect([slot(behind.labels, 'b'), slot(behind.labels, 'd')]).toEqual(['insideEnd', 'insideEnd']);
  // 'front' keeps the earlier look: the tick over the column on its band.
  const front = run({ referenceTick: { position: 'front' } });
  expect(front.scene.some((node) => node.part === 'referenceCasing')).toBe(true);
  expect(at(front.scene, 'ref:plan:a')).toBeGreaterThan(at(front.scene, 'mark:act:a'));
  // Columns that touch would hide the whole tick behind them: it stays in front.
  expect(run({ bandFraction: 1 }).scene.some((node) => node.part === 'referenceCasing')).toBe(true);
});

// A plan a few pixels over the column end pushed the actual value far above the tick, or off the chart.
it.each([[900, 905], [-900, -905]])('a column of %i prints its value inside its end when the plan of %i is a few pixels past it', (actual, plan) => {
  const data = { categories: ['q1', 'q2'].map((id) => ({ id, label: id })), series: [
    { id: 'act', label: 'Actual', values: [actual, actual] }, { id: 'plan', label: 'Plan', role: 'reference', values: [plan, plan] }] };
  const labels = (getChartDefinition('column')!.layout(data as never, { size: { width: 480, height: 349 } } as never) as unknown as
    { labels: { id: string; slot: string; hidden?: string }[] }).labels.filter((label) => label.id.startsWith('point:'));
  expect(labels.map(({ slot, hidden }) => hidden ?? slot)).toEqual(['insideEnd', 'insideEnd']);
});

// A difference across all twelve months of a narrow column chart lost its number (no seat right of its arrow beside the
// last column). As a total difference it runs as the growth bracket over the columns and keeps the values' row.
// The percent modes of a delta and a diff must print the right numbers.
it('a far column difference runs as the growth bracket and keeps its number at 360 px, and a delta prints percent', () => {
  const data = {
    categories: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].map((id) => ({ id, label: id })),
    series: [{ id: 's', label: 'S', values: [412, 398, 431, 447, 452, 468, 503, 497, 488, 512, 534, 561] }],
  };
  const at = (categoryId: string) => ({ categoryId, seriesId: 's' });
  const column = getChartDefinition('column')!;
  type Label = { id: string; text: string; hidden?: unknown; slot: string; leader?: unknown };
  const run = (annotation: object) => column.layout(data as never, { size: { width: 360, height: 300 }, labelDensity: 'minimal', annotations: [{ id: 'd', ...annotation }] } as never) as unknown as
    { labels: Label[]; scene: { owner?: { annotationId?: string }; part?: string }[] };
  const label = (annotation: object) => run(annotation).labels.find((entry) => entry.id === 'annotation:d')!;
  const far = run({ kind: 'diff', from: at('jan'), to: at('dec') });
  expect(far.labels.find((entry) => entry.id === 'annotation:d')).toMatchObject({ text: '+36%', slot: 'onArm' });
  expect(far.labels.find((entry) => entry.id === 'annotation:d')!.hidden).toBeUndefined();
  expect(far.scene.some((node) => node.owner?.annotationId === 'd' && node.part === 'arm')).toBe(true);
  // The values keep the seats they take without the difference: one row, no leaders.
  const values = (labels: Label[]) => labels.filter((entry) => entry.id.startsWith('point:')).map((entry) => [entry.slot, entry.leader !== undefined]);
  const plain = column.layout(data as never, { size: { width: 360, height: 300 }, labelDensity: 'minimal' } as never) as unknown as { labels: Label[] };
  expect(values(far.labels)).toEqual(values(plain.labels));
  expect(label({ kind: 'diff', from: at('jan'), to: at('dec'), mode: 'both' }).text).toBe('+149 (+36%)');
  // placement 'label' keeps the arrow at the columns; a delta between the totals takes the bracket as well.
  expect(label({ kind: 'diff', from: at('jan'), to: at('dec'), placement: 'label' }).slot).not.toBe('onArm');
  expect(label({ kind: 'delta', at: at('dec'), vs: at('jan'), mode: 'both' })).toMatchObject({ text: '+149 (+36%)', slot: 'onArm' });
  // A reference series is not the column's total: its difference keeps the arrow at its ticks.
  const planned = { ...data, series: [...data.series, { id: 'plan', label: 'Plan', role: 'reference', values: data.series[0]!.values.map((v) => v - 50) }] };
  const planDiff = (column.layout(planned as never, { size: { width: 600, height: 400 }, annotations: [{ kind: 'diff', id: 'd', from: { categoryId: 'jan', seriesId: 'plan' }, to: { categoryId: 'dec', seriesId: 'plan' } }] } as never) as unknown as
    { labels: Label[] }).labels.find((entry) => entry.id === 'annotation:d')!;
  expect(planDiff.slot).not.toBe('onArm');
  // A format shapes the number a mode prints in the values' unit; a relative delta prints a percent.
  const refusal = (annotation: object) => (render({ spec: { type: 'line', data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 's', label: 'S', values: [40, 50] }] },
    options: { annotations: [annotation] } } as never, return: ['svg'] }).body as { errors?: unknown[] }).errors?.length ?? 0;
  expect(refusal({ kind: 'diff', from: 'a', to: 'b', mode: 'both', format: '$0.0' })).toBe(0);
  expect(refusal({ kind: 'delta', at: 'b', vs: 'a', mode: 'relative', format: '$0.0' })).toBeGreaterThan(0);
  // A butterfly's difference column prints the value difference only, so a percent delta keeps its label.
  const butterfly = getChartDefinition('butterfly')!;
  const kept = (butterfly.layout({ categories: [{ id: 'c', label: 'C' }], series: [{ id: 'a', label: 'A', values: [40] }, { id: 'b', label: 'B', values: [50] }] } as never,
    { a: 'a', b: 'b', size: { width: 960, height: 300 }, diffColumn: true, annotations: [{ kind: 'delta', id: 'd', mode: 'relative', at: { categoryId: 'c', seriesId: 'b' }, vs: { categoryId: 'c', seriesId: 'a' } }] } as never) as unknown as
    { labels: Label[] }).labels.find((entry) => entry.id === 'annotation:d');
  expect(kept?.text).toBe('+25%');
  expect(label({ kind: 'delta', at: at('dec'), vs: at('jan'), mode: 'relative' }).text).toBe('+36%');
  // An authored format shapes the value but not the percent beside it.
  const line = getChartDefinition('line')!;
  const pair = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 'p', label: 'P', values: [10, 40] }, { id: 'q', label: 'Q', values: [20, 50] }] };
  const formatted = (line.layout(pair as never, { size: { width: 960, height: 400 }, valueLabels: 'all', annotations: [
    { kind: 'delta', id: 'd', at: { categoryId: 'b', seriesId: 'q' }, vs: { categoryId: 'b', seriesId: 'p' }, placement: 'label', mode: 'both', format: '$0.0' }] } as never) as unknown as
    { labels: { id: string; text: string }[] }).labels.find((entry) => entry.id === 'annotation:d')!.text;
  expect(formatted).toBe('+$10.0 (+25%)');
  // A gap bracket that a long label beside it moves keeps the mode too.
  const six = { categories: [...'abcdef'].map((id) => ({ id, label: id })), series: [
    { id: 'first', label: 'first', values: [10, 40, 20, 50, 30, 40] }, { id: 'second', label: 'second', values: [20, 50, 30, 60, 40, 50] }] };
  const bracketed = (layoutLine(six as never, { size: { width: 960, height: 300 }, valueLabels: 'all', seriesLabels: 'none', annotations: [
    { kind: 'diff', id: 'diff', from: { categoryId: 'a', seriesId: 'first' }, to: { categoryId: 'f', seriesId: 'first' }, text: 'Comparison of first and last period in the baseline series' },
    { kind: 'delta', id: 'd', at: { categoryId: 'f', seriesId: 'second' }, vs: { categoryId: 'f', seriesId: 'first' }, placement: 'bracket', mode: 'relative' }] } as never) as unknown as
    { labels: { id: string; text: string }[] }).labels.find((entry) => entry.id === 'annotation:d')!.text;
  expect(bracketed).toBe('+25%');
});

// A named value line at the level the series ends on printed "Normal load 53%" beside the end value "53%": the number twice.
it('a named value line at the series end value prints its name beside that value at every width', () => {
  const line = getChartDefinition('line')!;
  const data = {
    categories: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'].map((id) => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'load', label: 'Load', values: [52, 54, 51, 38, 35, 37, 49, 53] }],
  };
  type Label = { id: string; text: string; rect: { x: number; y: number; w: number; h: number }; hidden?: string };
  const layout = (width: number, label: string) => (line.layout(line.normalize(data), { size: { width, height: 340 }, unit: '%', valueAxis: { min: 30, max: 60 }, valueLabels: 'extremes',
    annotations: [{ kind: 'valueLine', id: 'normal', value: 53, label }] } as never) as unknown as { labels: Label[] }).labels;
  for (const width of [360, 960]) {
    const labels = layout(width, 'Normal load');
    const name = labels.find((entry) => entry.id === 'valueLine:normal')!;
    const end = labels.find((entry) => entry.text === '53%' && entry.id.startsWith('point:'))!;
    expect(name.text, `at ${width}`).toBe('Normal load');
    expect(name.hidden).toBeUndefined();
    // The name ends just left of the value and shares its row.
    expect(end.rect.x - (name.rect.x + name.rect.w), `at ${width}`).toBeGreaterThanOrEqual(0);
    expect(end.rect.x - (name.rect.x + name.rect.w), `at ${width}`).toBeLessThan(12);
    expect(Math.abs(end.rect.y + end.rect.h / 2 - (name.rect.y + name.rect.h / 2))).toBeLessThan(name.rect.h);
    // A label that places the number itself keeps it.
    expect(layout(width, 'Normal load ${value}').find((entry) => entry.id === 'valueLine:normal')!.text).toBe('Normal load 53%');
  }
  // An end value at another level that rounds to the same text does not take the line's number.
  const near = line.layout(line.normalize({ ...data, series: [{ id: 'load', label: 'Load', values: [51, 54, 52, 57, 55, 51, 50, 52.6] }] }),
    { size: { width: 960, height: 340 }, format: '1%', valueAxis: { min: 50, max: 60 }, valueLabels: 'last',
      annotations: [{ kind: 'valueLine', id: 'normal', value: 53.4, label: 'Normal load' }] } as never) as unknown as { labels: Label[] };
  expect(near.labels.find((entry) => entry.id === 'valueLine:normal')!.text).toBe('Normal load 53%');
  // A combo solves the end value together with the line's label: the end value can still lose its seat, so the label keeps its number.
  const combo = getChartDefinition('combo')!;
  const joint = combo.layout(combo.normalize({ categories: ['a', 'b', 'c'].map((id) => ({ id, label: id })),
    series: [{ id: 's', kind: 'line', label: 'S', values: [10, 20, 53] }, { id: 't', kind: 'line', label: 'T', values: [9, 21, 52] }] }),
  { size: { width: 360, height: 240 }, valueLabels: 'all', annotations: [{ kind: 'valueLine', id: 'n', value: 53, label: 'Normal operating load' }] } as never) as unknown as { labels: Label[] };
  expect(joint.labels.find((entry) => entry.id === 'valueLine:n')!.text).toBe('Normal operating load 53');
});

// A callout over a column in a two-tier grid was dropped at 360 px: the tier was too short for its text on one line.
// The grid grows at an open height until the callout seats, wrapped over the column's plan tick.
it('a callout in a grid tier seats at 360 px, wrapped over its column', async () => {
  const { render } = await import('../src/cli/render');
  const fy = {
    categories: ['FY21', 'FY22', 'FY23', 'FY24', 'FY25'].map((label) => ({ id: label.toLowerCase(), label })),
    series: [
      { id: 'ac', label: 'Actual', scenario: 'AC', values: [410, 455, 470, 552, 588] },
      { id: 'pl', label: 'Plan', scenario: 'PL', role: 'reference', values: [400, 450, 505, 545, 580] },
    ],
  };
  const spec = { type: 'grid', data: { panels: [
    { id: 'rev', type: 'column', data: fy, options: { labels: { tick: false }, highlight: ['fy23'] }, annotations: [{ kind: 'callout', at: { categoryId: 'fy23', seriesId: 'ac' }, text: 'Supplier switch delayed launches' }] },
    { id: 'dpl', type: 'variance', data: fy, options: { variant: 'absolute', variance: { vs: 'pl' } } },
  ] }, options: { sharedAxis: 'category', legend: 'top', unit: 'EUR m', title: 'FY23 was the only year below plan',
    subtitle: { measure: 'Revenue', period: 'FY21 to FY25', scenarios: ['AC', 'PL'] }, sharedScale: false, size: { width: 360 } } };
  const body = render({ spec: spec as never, return: ['svg'] }).body as { warnings?: { code: string }[]; svg?: string };
  expect((body.warnings ?? []).map((warning) => warning.code)).not.toContain('label-hidden');
  // Two lines over the column, not one line on a leader from a free spot.
  expect(body.svg).toMatch(/Supplier switch<\/tspan>|>Supplier switch</);
  // The wrapped seat reaches over the neighbours: it leaves the room a note on the next column needs.
  const pair = render({ spec: { type: 'column', data: { categories: ['c0', 'c1', 'c2'].map((id) => ({ id, label: id.toUpperCase() })),
    series: [{ id: 's', label: 'S', values: [40, 60, 50] }] }, options: { size: { width: 320 }, annotations: [
    { kind: 'callout', id: 'a', at: { categoryId: 'c0', seriesId: 's' }, text: 'Supplier switch delayed launches' },
    { kind: 'note', id: 'b', at: { categoryId: 'c1', seriesId: 's' }, text: 'Demand returned after launch' }] } } as never, return: ['svg'] }).body as { warnings?: { code: string }[] };
  expect((pair.warnings ?? []).map((warning) => warning.code)).not.toContain('label-hidden');
});

// A callout with a headline on the last period drew its leader through the name and value at the end of a line.
it('a callout with a headline takes a seat whose leader runs through no other label', () => {
  const categories = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'];
  const geometry = getChartDefinition('combo')!.layout({ categories: categories.map((id) => ({ id, label: id })), series: [
    { id: 'a', label: 'Volume', values: [40, 44, 47, 52, 55, 61, 66, 72] },
    { id: 'b', label: 'Gross margin', kind: 'line', values: [60, 62, 65, 68, 70, 75, 80, 85] },
    { id: 'c', label: 'Cost', kind: 'line', values: [50, 52, 55, 58, 60, 65, 70, 73] },
  ] } as never, { title: 'Volume and cost', labels: { point: ['series', 'absolute'] }, valueLabels: 'ends', size: { width: 640, unit: 'px' },
    annotations: [{ kind: 'callout', id: 'peak', at: 'Aug', text: 'Peak season demand', headline: 'Record' }] } as never) as ReturnType<typeof layoutColumn>;
  const pieces = leaderPieces(geometry.labels.find((label) => label.id === 'annotation:peak')!.leader!.d, 32);
  const named = geometry.labels.find((label) => label.text === 'Gross margin 85')!;
  expect(pieces.some(([a, b]) => segmentHitsRect(a, b, named.rect))).toBe(false);
});

// The icon of a callout stood at the far end of its text, so the leader ran back behind the words.
it('the icon of a callout stands at the end of its text that faces the mark', () => {
  const { data, options, annotations } = getFixtures('line').find((fixture) => fixture.id === 'trajectory-highlights')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'line', data, options: { ...options, size: { width: 480, unit: 'px' } }, annotations } as never));
  if (geometry.refused) throw new Error('refused');
  const label = geometry.labels.find((entry) => entry.text === 'Target run-rate reached')!;
  expect(label.leader).toBeDefined();
  expect(leaderPieces(label.leader!.d, 32).some(([a, b]) => segmentHitsRect(a, b, label.rect))).toBe(false);
});

// At slide type the row kept for period arrows was too low for their names, so the arrows fell into the plot and ran through the data.
it('period arrows of a line chart stand above the plot at slide type', () => {
  const { data, options, annotations } = getFixtures('line').find((fixture) => fixture.id === 'shared-recession-period-bands')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'line', data, options: { ...options, target: 'slide', size: { width: 960, height: 540, unit: 'px' } }, annotations } as never));
  if (geometry.refused) throw new Error('refused');
  const arrows = geometry.scene.filter((node) => node.part === 'bandBracket') as { y1: number }[];
  expect(arrows).toHaveLength(2);
  const shade = geometry.scene.find((node) => node.part === 'band') as { rect: { y: number } };
  for (const arrow of arrows) expect(arrow.y1).toBeLessThan(shade.rect.y);
});

// The arc of a pie comparison ran through a long label such as "+150 (+60%)".
it('keeps the label of a pie comparison clear of its arc', () => {
  const geometry = layoutPie({
    categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], series: [{ id: 's', values: [400, 250, 150, 120] }],
  }, { size: { width: 720 }, annotations: [{ kind: 'diff', id: 'x', from: { categoryId: 'b' }, to: { categoryId: 'a' }, mode: 'both' }] } as never);
  const { rect } = geometry.labels.find((label) => label.id === 'annotation:x')!;
  const arc = geometry.debug.occupied.filter((claim) => claim.part === 'arc').map((claim) => ({ x: claim.rect.x + 3, y: claim.rect.y + 3 }));
  expect(arc).toHaveLength(9);
  for (const point of arc) expect(point.x < rect.x || point.x > rect.x + rect.w || point.y < rect.y || point.y > rect.y + rect.h).toBe(true);
});

// A last period far under the others made the automatic height grow with 1 / its value, up to thousands of px.
it('keeps the automatic height of a stack with a growth rate when the last total is tiny', () => {
  const height = (last: number) => {
    const spec = { type: 'column', data: { categories: ['19', '20', '21', '22', '23', '24'].map((year) => ({ id: `y${year}`, label: `FY${year}`, date: `20${year}-12-31` })),
      series: [{ id: 'a', label: 'Software', values: [920, 1100, 1300, 1510, 1780, last] }, { id: 'b', label: 'Hardware', values: [510, 480, 440, 410, 380, last / 2] }] },
      options: { variant: 'stacked', unit: '$k', source: 'Invented data', size: { width: 720 },
        title: 'Revenue compounds at 11% per year until 2023 as software extends its lead over hardware' }, annotations: [{ kind: 'cagr' }] };
    const { svg } = render({ spec: spec as never, return: ['svg'] }).body as { svg: string };
    return Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)![1]);
  };
  expect(height(8)).toBeLessThan(height(1800) + 40);
});

// A 340 px stack took the height the 400 px card grew to for its segment values, and then printed none of them.
it('a narrow stack that prints no segment value is no taller than the 480 px card', () => {
  const rows = [[80, 90, 89, 100, 111, 109, 126, 139], [48, 55, 55, 62, 70, 70, 80, 89], [34, 40, 41, 46, 52, 53, 61, 68],
    [27, 31, 32, 37, 42, 43, 50, 56], [22, 26, 27, 32, 36, 37, 43, 48], [18, 22, 24, 28, 32, 33, 38, 43]];
  const at = (width: number) => {
    const spec = { type: 'column', data: { categories: rows[0]!.map((_, i) => ({ id: `y${i}`, label: String(2018 + i), date: `${2018 + i}-01-01` })),
      series: rows.map((values, i) => ({ id: `s${i}`, label: `Product line ${i + 1}`, values })) },
      options: { variant: 'stacked', unit: '€m', title: 'Revenue grew across the period', source: 'Invented data', size: { width } } };
    const { svg } = render({ spec: spec as never, return: ['svg'] }).body as { svg: string };
    return { height: Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)![1]), values: svg.includes('>139<') };
  };
  const [wide, narrow] = [at(480), at(340)];
  expect(wide.values).toBe(true);
  expect(narrow.values).toBe(false);
  expect(narrow.height).toBeLessThanOrEqual(wide.height);
});

// A period shade written after a value line painted over its tolerance band, so the band ended where the shade began.
it('a period shade paints under a tolerance band in either list order', () => {
  const line = { kind: 'valueLine', id: 'L', value: 25, tolerance: 3 };
  const shade = { kind: 'band', id: 'S', from: 'a', to: 'b' };
  const data = { categories: ['a', 'b', 'c'], series: [{ id: 's', label: 'S', values: [20, 30, 24] }] };
  for (const type of ['column', 'bar', 'line', 'combo']) for (const annotations of [[line, shade], [shade, line]]) {
    const chart = getChartDefinition(type)!;
    const geometry = chart.layout(chart.normalize(data), { annotations } as never) as ReturnType<typeof layoutColumn>;
    expect(geometry.scene.filter((node) => node.part === 'band').map((node) => node.owner?.annotationId), type).toEqual(['S', 'L']);
  }
});

// Two categories without values gave a thin box between the two bar tops, struck through their values, and one category gave none.
it('a box between categories without values wraps the bars and their value labels', () => {
  const data = { categories: ['a', 'b', 'c', 'd'], series: [{ id: 's', label: 'S', values: [20, 34, 30, 40] }] };
  const steps = { items: [{ id: 'a', label: 'A', value: 20, type: 'total' }, { id: 'b', label: 'B', value: 14 }, { id: 'c', label: 'C', value: -4 }, { id: 'd', label: 'D', value: 30, type: 'total' }] };
  for (const type of ['column', 'bar', 'line', 'combo', 'waterfall']) for (const [from, to, ids] of [['b', 'c', 'bc'], ['b', 'b', 'b'], ['a', 'c', 'abc']] as const) {
    const chart = getChartDefinition(type)!;
    const geometry = chart.layout(chart.normalize(type === 'waterfall' ? steps : data), { annotations: [{ kind: 'box', id: 'B', from, to }] } as never) as ReturnType<typeof layoutColumn>;
    const runs = geometry.scene.filter((node) => node.part === 'drawing') as never as { x1: number; x2: number; y1: number; y2: number }[];
    const [xs, ys] = [runs.flatMap((run) => [run.x1, run.x2]), runs.flatMap((run) => [run.y1, run.y2])];
    const inside = (rect: { x: number; y: number; w: number; h: number }) => rect.x >= Math.min(...xs) - 0.6 && rect.x + rect.w <= Math.max(...xs) + 0.6 && rect.y >= Math.min(...ys) - 0.6 && rect.y + rect.h <= Math.max(...ys) + 0.6;
    const wrapped = [
      ...geometry.scene.flatMap((node) => node.t === 'rect' && (node.part === 'bar' || node.part === 'segment') && ids.includes(node.owner.categoryId!) ? [node.rect] : []),
      ...geometry.labels.filter((label) => !label.hidden && label.kind !== 'category' && ids.includes(label.owner.categoryId!)).map((label) => label.rect),
    ];
    expect(type === 'line' || wrapped.length > 1, `${type} ${from} ${to}`).toBe(true);
    expect(wrapped.filter((rect) => !inside(rect)), `${type} ${from} ${to}`).toEqual([]);
    expect(geometry.warnings.map((warning) => warning.code)).not.toContain('bad-anchor');
  }
});

// An authored value is a position the author chose: wrapping the other end must not move it.
it('a box end with a value keeps it beside an end without one', () => {
  const geometry = layoutColumn(columns, { valueAxis: { min: 0, max: 100 }, annotations: [{ kind: 'box', id: 'B', from: 'a', to: { categoryId: 'b', value: 80 } }] } as never);
  const ys = (geometry.scene.filter((node) => node.part === 'drawing') as never as { y1: number; y2: number }[]).flatMap((run) => [run.y1, run.y2]);
  const bar = (geometry.scene.find((node) => node.t === 'rect' && node.owner.categoryId === 'b' && node.id.startsWith('mark:')) as never as { rect: { y: number; h: number } }).rect;
  const base = bar.y + bar.h;
  expect(Math.max(...ys)).toBeCloseTo(base, 1);
  expect(Math.min(...ys)).toBeCloseTo(base - bar.h * 80 / 60, 1);
});

// A box over the last periods hid a callout, and its edge ran through the series names at the line ends.
it('a box between categories hides no label and wraps the series names at the line ends', () => {
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6'];
  const box = { kind: 'box', id: 'B', from: 'Q4', to: 'Q6' };
  const callout = { kind: 'callout', at: 'Q4', text: 'Second plant opens' };
  const draw = (type: string, series: unknown[], annotations: unknown[]) => layoutResolvedRequest(resolveChartRequest({
    type, data: { categories: quarters, series }, options: { title: 'Orders', size: { width: 480 }, annotations },
  } as never)) as never as ReturnType<typeof layoutColumn>;
  const orders = { id: 's', label: 'Orders', values: [20, 24, 30, 34, 38, 45] };
  const visible = (annotations: unknown[]) => draw('column', [orders], annotations).labels.filter((label) => !label.hidden).map((label) => label.text).sort();
  expect(visible([callout, box])).toEqual(visible([callout]));

  const line = draw('line', [orders, { id: 't', label: 'Returns', values: [10, 12, 14, 9, 8, 7] }], [box]);
  const right = Math.max(...line.scene.flatMap((node) => node.part === 'drawing' && node.t === 'line' ? [node.x1, node.x2] : []));
  const names = line.labels.filter((label) => !label.hidden && ['Orders', 'Returns'].includes(label.text));
  expect(names).toHaveLength(2);
  for (const { rect } of names) expect(right).toBeGreaterThan(rect.x + rect.w);
});

// Rows with a scale each have no common zero, and a box between two such rows crashed the chart.
it('a box between bullet rows with their own scales draws', () => {
  const rows = [
    { id: 'a', label: 'A', value: { pct: 94 }, target: { pct: 95 }, bands: [{ to: 90, label: 'Poor' }, { to: 99, label: 'Good' }] },
    { id: 'b', label: 'B', value: 12, target: 10, bands: [{ to: 8, label: 'Good' }, { to: 20, label: 'Poor' }], direction: 'lowerIsBetter' },
  ];
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'bullet', data: { rows }, options: { annotations: [{ kind: 'box', id: 'B', from: 'a', to: 'b' }] } } as never)) as never as ReturnType<typeof layoutColumn>;
  expect(geometry.scene.filter((node) => node.part === 'drawing').length).toBeGreaterThanOrEqual(4);
});

const drawn = (type: string, data: unknown, options: unknown) => getChartDefinition(type)!.layout(data as never, options as never) as ReturnType<typeof layoutColumn>;
const pathYs = (geometry: ReturnType<typeof layoutColumn>, id: RegExp) => geometry.scene.flatMap((node) =>
  node.t === 'path' && id.test(node.id) ? [...node.d.matchAll(/[ML]\S+ (-?[\d.]+)/g)].map((match) => Number(match[1])) : []);

// The bracket took the axis titles for the top of its column and ran through the chart title.
it.each(['cagr', 'diff'] as const)('a %s bracket on a combo with axis titles stays under them', (kind) => {
  const geometry = drawn('combo', { categories: ['2019', '2020', '2021', '2022', '2023', '2024'], series: [
    { id: 'r', label: 'Revenue', values: [323, 342, 358, 381, 402, 429] },
    { id: 'u', label: 'Units', kind: 'line', axis: 'secondary', values: [21, 25, 27, 33, 42, 48] },
  ] }, { title: 'Units more than double', subtitle: 'Revenue and units sold', axisTitles: { primary: 'Revenue, $m', secondary: 'Units sold, k' },
    size: { width: 640, height: 400 }, annotations: [{ kind, from: '2019', to: '2024' }] });
  const titles = geometry.scene.filter((node) => node.t === 'text' && node.part === 'axisTitle') as { y: number }[];
  expect(titles).toHaveLength(2);
  expect(Math.min(...pathYs(geometry, /:arm:/))).toBeGreaterThan(Math.max(...titles.map(({ y }) => y)) + 8);
});

// The text started inside the last segment, so it moved off the row and its curved leader struck through two values.
it('a callout on an inner segment of a 100% bar stands past the bar, on its row', () => {
  const geometry = drawn('bar', { categories: ['EMEA', 'Americas', 'APAC'], series: [
    { id: 'a', label: 'Assistants', values: [44, 38, 26] }, { id: 'b', label: 'Platform', values: [33, 30, 24] }, { id: 'c', label: 'Suite', values: [23, 32, 50] },
  ] }, { variant: 'stacked100', size: { width: 360, height: 300 }, annotations: [{ kind: 'callout', id: 'note', at: { categoryId: 'Americas', seriesId: 'a' }, text: 'Mid note' }] });
  const note = geometry.labels.find((label) => label.id === 'annotation:note')!;
  expect(note.hidden).toBeUndefined();
  expect(note.leader!.curved).toBe(false);
});

// A free spot with a clear leader won at any distance: the leader then curved across the whole plot.
it('a callout keeps to its mark where a line straight down to it only pauses at a number', () => {
  const values = [40, 57, 74, 91, 48, 65, 82, 99, 56, 73, 90, 47, 64, 81, 98, 55];
  const geometry = drawn('combo', { categories: values.map((_, i) => ({ id: `c${i}`, label: `Paid social campaign ${i}` })), series: [
    { id: 'spend', label: 'Spend', values }, { id: 'roas', label: 'ROAS', kind: 'line', axis: 'secondary', values: [1.5, 2.2, 2.9, 1.6, 2.3, 3, 1.7, 2.4, 3.1, 1.8, 2.5, 3.2, 1.9, 2.6, 3.3, 2] },
  ] }, { title: 'Spend and ROAS by campaign', size: { width: 360 }, source: 'Invented example', annotations: [{ kind: 'callout', id: 'note', at: 'c0', text: 'First note' }] });
  expect(geometry.labels.find((label) => label.id === 'annotation:note')!.leader!.curved).toBe(false);
});
it('a callout on the last point of an area stands beside its number', () => {
  const geometry = drawn('line', { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], series: [{ id: 'r', label: 'Reservations', values: [48, 51, 47, 53, 56, 63, 68, 66, 57, 54, 52, 58] }] },
    { variant: 'area', title: 'Reservations left the plan corridor only during the summer promotion', subtitle: 'Reservations in k', valueLabels: 'extremes', valueAxis: { show: true }, size: { width: 360 },
      annotations: [{ kind: 'callout', id: 'note', at: 'Dec', text: 'First note here' }] });
  const note = geometry.labels.find((label) => label.id === 'annotation:note')!;
  expect(geometry.plot.x + geometry.plot.w - note.rect.x - note.rect.w).toBeLessThan(40);
});

// The strip under the axis was cut away as empty. With names over every column it is the only room for a note.
it('a callout on a staircase chart with parts below zero stands under the axis', () => {
  const sample = getFixtures('column').find(({ id }) => id === 'staircase-labels-stacked-auto-height')!;
  const first = sample.data.categories[0]!;
  const geometry = drawn('column', sample.data, { ...sample.options, annotations: [{ kind: 'callout', id: 'note', at: typeof first === 'object' ? first.id : first, text: 'First note' }] });
  expect(geometry.labels.find((label) => label.id === 'annotation:note')!.rect.y).toBeGreaterThan(Math.max(...geometry.marks.bars[0]!.segments!.map(({ rect }) => rect.y + rect.h)));
});

// The head of a difference that ends inside another bar was drawn in ink on the ink of that bar.
it('the arrow head of a difference over another bar takes the paint of its line', () => {
  const geometry = drawn('bar', { categories: ['2021', '2022', '2023', '2024'], series: [{ id: 'a', values: [100, 101, 30, 105] }] },
    { size: { width: 480, height: 300 }, annotations: [{ kind: 'diff', from: '2021', to: '2023' }] });
  const head = geometry.scene.find((node) => node.part === 'arrowHead') as { fill: { theme?: { kind: string } } };
  expect(head.fill.theme?.kind).toBe('line-on-fill');
});

// A difference without a seat takes its place before the other labels. That second try starts from the marks of the first: marks that a label adds must not draw twice.
it('a line that seats its difference first draws each ratio badge once', () => {
  const values = Array.from({ length: 60 }, (_, i) => 100 + 4 * (i % 8));
  const geometry = layoutLine({
    categories: values.map((_, i) => ({ id: `c${i}`, label: `FY${20 + i}` })),
    series: [{ id: 'market', label: 'Market', values: values.map((value) => value + 6) }, { id: 'output', label: 'Output', values }],
  }, {
    seriesLabels: 'end', size: { width: 1000, height: 500 }, valueAxis: { show: true },
    ratioTier: { id: 'rate', label: 'Operating rate', numeratorSeriesId: 'output', denominatorSeriesId: 'market', at: ['c0', 'c2', 'c4', 'c7'] },
    annotations: [{ kind: 'diff', from: 'c0', to: 'c59' }],
  } as never);
  const ids = geometry.scene.map((node) => node.id);
  expect(new Set(ids).size).toBe(ids.length);
});
