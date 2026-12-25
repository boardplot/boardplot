import './helpers/link-core';
import { expect, it } from 'vitest';
import '../src/core/charts';
import { layoutCombo } from '../src/core/charts/combo/layout';
import { boxGap, rectContains, round2, type Rect } from '../src/core/geometry';
import { requireGeometry } from '../src/core/sizing';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { renderSvg } from '../src/core/svg/renderSvg';
import { resolveTheme } from '../src/core/theme';
import type { ChartData } from '../src/core/types/data';
import type { ComboOptions } from '../src/core/types/options';
import type { Geometry } from '../src/core/types/scene';
import { stampFreeSha } from './golden/stamp';

// A secondary area must not show a negative value as positive fill or reserve label space down to the other axis's zero.
it('closes secondary area paths and occupied fills at their own zero', () => {
  const draw = (axis: 'primary' | 'secondary', values: number[], secondaryAxis?: ComboOptions['secondaryAxis']) => {
    const data: ChartData = {
      categories: ['a', 'b', 'c'].map((id) => ({ id })),
      series: [
        { id: 'sales', label: 'Sales', kind: 'column', values: [30, 50, 40] },
        { id: 'aux', label: 'Auxiliary', kind: 'area', axis, values },
      ],
    };
    return requireGeometry(layoutCombo(data, {
      size: { width: 960, height: 540 }, title: 'Area baseline', labels: false,
      secondaryAxis, dualAxis: { anatomy: false },
    }));
  };
  const controls = {
    primary: draw('primary', [-10, 4, 8]),
    aligned: draw('secondary', [-10, 4, 8], { acknowledge: true }),
    positive: draw('secondary', [4, 6, 8], { acknowledge: true, domain: [0, 20] }),
  };
  // SVG bytes for these three invented controls (re-recorded when Helvetica Neue moved to the Liberation Sans widths, for the 280 px compact floor in data-bp-sizing, when the area moved behind the columns, and when the names moved under a line below zero), hashed without the engine stamp.
  const hashes: Record<string, string> = {
    primary: '4a28013ac64c16fc9f32cb80f4c75dca7c1578e38261c215fcf9f402c898865d',
    aligned: '566f2257bff8cd7a91f5148022880a82f15935ac1c997ffff9d556e5cea1b606',
    positive: 'ec24044b960361134b7c13ec2079e9ae8090321dc664ea9a384ecfdf91a228a5',
  };
  for (const [name, geometry] of Object.entries(controls)) {
    expect(stampFreeSha(renderSvg(geometry as unknown as Geometry, resolveTheme())), name).toBe(hashes[name]);
  }
  // Combo domains retain zero even when the positive pin starts above it.
  const positivePin = draw('secondary', [4, 6, 8], { acknowledge: true, domain: [2, 20] });
  expect(positivePin.derived.secondaryDomain).toEqual([0, 20]);
  expect(renderSvg(positivePin as unknown as Geometry, resolveTheme()))
    .toBe(renderSvg(controls.positive as unknown as Geometry, resolveTheme()));

  const geometry = draw('secondary', [-10, 4, 8], { acknowledge: true, domain: [-20, 20] });
  const secondaryZero = geometry.axes.filter((axis) => axis.axis === 'y').at(-1)!.ticks.find((tick) => tick.at === 0)!.pos;
  const primaryZero = geometry.axes.find((axis) => axis.axis === 'y')!.ticks.find((tick) => tick.at === 0)!.pos;
  expect(secondaryZero).not.toBeCloseTo(primaryZero);
  const path = geometry.scene.find((node) => node.id === 'mark:area:aux');
  if (path?.t !== 'path') throw new Error('missing secondary area');
  const points = geometry.marks.lines.find((line) => line.seriesId === 'aux')!.points;
  expect(path.d).toContain(`L${round2(points.at(-1)!.x)} ${round2(secondaryZero)}L${round2(points[0]!.x)} ${round2(secondaryZero)}Z`);
  const fills = geometry.debug!.occupied.filter((claim) => claim.kind === 'mark' && claim.owner.seriesId === 'aux').slice(0, 4);
  expect(fills).toHaveLength(4);
  for (const [index, claim] of fills.entries()) {
    const segment = Math.floor(index / 2);
    const top = Math.min(points[segment]!.y, points[segment + 1]!.y, secondaryZero);
    const bottom = Math.max(points[segment]!.y, points[segment + 1]!.y, secondaryZero);
    expect(claim.rect.y).toBeCloseTo(top);
    expect(claim.rect.y + claim.rect.h).toBeCloseTo(bottom);
  }
});

// A value inside its own area, drawn over another area, took its ink against the hidden fill beneath: white text on a light fill.
it('chooses a value ink against the fill drawn on top, not one hidden under it', () => {
  const data: ChartData = {
    categories: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id })),
    series: [
      { id: 'back', label: 'Back', kind: 'area', colorRole: 'neutral', values: [150, 150, 150, 150, 150] },
      { id: 'front', label: 'Front', kind: 'area', colorRole: 'neutralLight', values: [80, 80, 80, 80, 80] },
    ],
  };
  const geometry = requireGeometry(layoutCombo(data, { size: { width: 720 }, title: 'Two areas', valueLabels: 'all' }));
  const back = geometry.scene.find((node) => node.id === 'mark:area:back');
  if (back?.t !== 'path') throw new Error('missing back area');
  const lineY = geometry.marks.lines.find((line) => line.seriesId === 'front')!.points[0]!.y;
  const front = geometry.labels.filter((label) => label.owner.seriesId === 'front' && !label.hidden);
  expect(front.length).toBeGreaterThan(0);
  // Under its own line a value sits on its own fill, which covers the back one.
  for (const label of front.filter((label) => label.rect.y > lineY)) expect((label.ink as { theme?: { fill?: unknown } }).theme?.fill).not.toEqual(back.fill);
});

// A negative area draws its line under its baseline; with its edges taken the wrong way round, a value inside its light fill read the dark fill beneath.
it('takes a negative area\'s edges as drawn when it chooses a value ink', () => {
  const data: ChartData = {
    categories: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id })),
    series: [
      { id: 'back', label: 'Back', kind: 'area', colorRole: 'neutral', values: [150, 150, 150, 150, 150] },
      { id: 'neg', label: 'Neg', kind: 'area', axis: 'secondary', colorRole: 'neutralLight', values: [-100, -100, -100, -100, -100] },
      { id: 'line', label: 'Line', kind: 'line', values: [60, 60, 60, 60, 60] },
    ],
  };
  const geometry = requireGeometry(layoutCombo(data, {
    size: { width: 720 }, title: 'Negative area', valueLabels: 'all', secondaryAxis: { acknowledge: true, domain: [-200, 0] },
  }));
  const back = geometry.scene.find((node) => node.id === 'mark:area:back');
  if (back?.t !== 'path') throw new Error('missing back area');
  const negY = geometry.marks.lines.find((line) => line.seriesId === 'neg')!.points[0]!.y;
  for (const label of geometry.labels.filter((label) => !label.hidden && label.rect.y + label.rect.h <= negY)) {
    expect((label.ink as { theme?: { fill?: unknown } }).theme?.fill, label.id).not.toEqual(back.fill);
  }
});

// An opaque area drew over the columns and the shadings behind it: Q2 to Q5's
// columns and the corridor below the area's top were hidden.
it('draws a combo area behind the columns, with the shadings read through it', () => {
  const geometry = requireGeometry(layoutCombo({
    categories: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'].map((id) => ({ id })),
    series: [
      { id: 'orders', label: 'Orders', kind: 'column', values: [22, 25, 24, 28, 30, 33] },
      { id: 'capacity', label: 'Capacity', kind: 'area', values: [30, 30, 32, 36, 36, 38] },
    ],
  }, {
    size: { width: 720, height: 400 }, title: 'Capacity',
    annotations: [{ kind: 'band', id: 'corridor', style: 'corridor', low: 20, high: 27 }, { kind: 'band', id: 'launch', from: 'q4', to: 'q5' }],
  }));
  const parts = geometry.scene.map((node) => node.part);
  const area = parts.indexOf('area');
  expect(area).toBeGreaterThanOrEqual(0);
  expect(parts.indexOf('segment')).toBeGreaterThan(Math.max(parts.lastIndexOf('shadingOverFill'), parts.lastIndexOf('bandEdge'), parts.lastIndexOf('columnGap')));
  expect(parts.indexOf('shadingOverFill')).toBeGreaterThan(area);
  expect(parts.filter((part) => part === 'bandEdge')).toHaveLength(2);
  expect(parts.filter((part) => part === 'columnGap')).toHaveLength(6);
});

// A primary max between two ticks left the left axis short of it and off the rows of the right axis.
it('runs the rows of a dual axis up to the authored primary max', () => {
  const draw = (scale: number) => requireGeometry(layoutCombo({
    categories: ['q1', 'q2', 'q3'].map((id) => ({ id })),
    series: [
      { id: 'sales', label: 'Sales', kind: 'column', values: [150, 180, 190].map((value) => value * scale) },
      { id: 'visits', label: 'Visits', kind: 'line', axis: 'secondary', values: [15, 18, 21] },
    ],
  }, {
    size: { width: 720, height: 404 }, title: 'Sales and visits',
    valueAxis: { max: 240 * scale }, secondaryAxis: { acknowledge: true, domain: [0, 24] },
  }));
  const ticks = (geometry: { scene: Geometry['scene'] }, axis: string) => geometry.scene.flatMap((node) => node.t === 'text' && node.id.startsWith(`axis:${axis}:tick:`) ? [{ text: node.lines[0], y: node.y }] : []);
  const geometry = draw(1);
  expect(ticks(geometry, 'y').map((tick) => tick.text)).toEqual(['0', '60', '120', '180', '240']);
  expect(ticks(geometry, 'y2').map((tick) => tick.y)).toEqual(ticks(geometry, 'y').map((tick) => tick.y));
  // Rows on very small values keep their magnitude and do not all round to zero.
  expect(new Set(ticks(draw(1e-13), 'y').map((tick) => tick.y)).size).toBe(5);
});

// A pinned secondary minimum above zero was pulled back to zero, so the right axis ignored the authored scale.
it('keeps a pinned secondary line domain above zero and widens it only for data below', () => {
  const draw = (values: number[]) => requireGeometry(layoutCombo({
    categories: ['a', 'b', 'c'].map((id) => ({ id })),
    series: [
      { id: 'sales', label: 'Sales', kind: 'column', values: [520, 480, 560] },
      { id: 'count', label: 'Count', kind: 'line', axis: 'secondary', values },
    ],
  }, { size: { width: 720, height: 404 }, title: 'Pinned secondary', secondaryAxis: { acknowledge: true, domain: [30, 50] } }));
  expect(draw([40, 41, 42]).derived.secondaryDomain).toEqual([30, 50]);
  expect(draw([25, 41, 42]).derived.secondaryDomain).toEqual([25, 50]);
});

// A dense daily combo whose line dips where its columns peak ran through the columns, because no scale pair kept the columns a third of the plot high with the line above them.
it('squeezes the columns of a dual axis to keep the line above them, and says so', () => {
  const categories = Array.from({ length: 45 }, (_, i) => ({ id: `d${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'spend', label: 'Spend', kind: 'column', values: categories.map((_, i) => Math.round(1000 + 600 * Math.sin(i / 3))) },
      { id: 'revenue', label: 'Revenue', kind: 'line', axis: 'secondary', values: categories.map((_, i) => Math.round(2000 + 800 * Math.cos(i / 3))) },
    ],
  }, { size: { width: 720, height: 385 }, title: 'Spend and revenue', secondaryAxis: { acknowledge: true } }));
  const line = geometry.marks.lines.find((mark) => mark.seriesId === 'revenue')!;
  for (const column of geometry.marks.columns) {
    expect(line.points.find((point) => point.categoryId === column.categoryId)!.y, column.categoryId).toBeLessThan(column.rect.y);
  }
  const warning = geometry.warnings.find((w) => w.code === 'dual-axis-columns-squeezed');
  expect(warning?.severity).toBe('info');
  expect(warning?.suggest).toContain('secondaryAxis.domain');
});

// A margin line whose low is a third of its high crossed every column, because no scale pair from zero could keep it above them.
it('floats a dual-axis line over the columns on its own scale when no zero-based pair clears them', () => {
  const categories = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'revenue', label: 'Revenue', kind: 'column', values: categories.map((_, i) => 12 + 4 * Math.abs(Math.sin(i / 4))) },
      { id: 'margin', label: 'Margin', kind: 'line', axis: 'secondary', unit: '%', values: categories.map((_, i) => (i % 7 === 3 ? 11 : 22 + 11 * Math.sin(i))) },
    ],
  }, { size: { width: 1184, height: 528 }, title: 'Revenue and margin', secondaryAxis: { acknowledge: true } }));
  const line = geometry.marks.lines.find((mark) => mark.seriesId === 'margin')!;
  const top = Math.min(...geometry.marks.columns.map((column) => column.rect.y));
  for (const point of line.points) expect(point.y, point.categoryId).toBeLessThan(top);
  expect(geometry.warnings.some((w) => w.code === 'dual-axis-line-floated')).toBe(true);
  // The line's values stand in for the right ticks.
  expect(geometry.labels.some((label) => label.id === 'point:margin:m3' && !label.hidden)).toBe(true);
});

// With valueLabels 'none' a floated line dropped its right ticks and printed no value, so it had no readable scale.
it('keeps the right ticks of a dual-axis line whose values do not print', () => {
  const categories = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'revenue', label: 'Revenue', kind: 'column', values: categories.map((_, i) => 12 + 4 * Math.abs(Math.sin(i / 4))) },
      { id: 'margin', label: 'Margin', kind: 'line', axis: 'secondary', unit: '%', values: categories.map((_, i) => (i % 7 === 3 ? 11 : 22 + 11 * Math.sin(i))) },
    ],
  }, { size: { width: 1184, height: 528 }, title: 'Revenue and margin', secondaryAxis: { acknowledge: true }, valueLabels: 'none' }));
  expect(geometry.warnings.some((w) => w.code === 'dual-axis-line-floated')).toBe(false);
  expect(geometry.scene.some((node) => node.id.startsWith('axis:y2:tick:'))).toBe(true);
});

// A primary line of 1000 over columns of 10 fell outside the plot, because the float sized the left scale from the columns alone.
it('keeps the whole primary scale when a primary line stands above the columns', () => {
  const categories = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'units', label: 'Units', kind: 'column', values: categories.map(() => 10) },
      { id: 'target', label: 'Target', kind: 'line', values: categories.map(() => 1000) },
      { id: 'margin', label: 'Margin', kind: 'line', axis: 'secondary', unit: '%', values: [0, 30, 0, 30, 0, 30] },
    ],
  }, { size: { width: 720, height: 385 }, title: 'Units and target', secondaryAxis: { acknowledge: true } }));
  expect(geometry.warnings.some((w) => w.code === 'dual-axis-line-floated')).toBe(false);
  const target = geometry.marks.lines.find((mark) => mark.seriesId === 'target')!;
  for (const point of target.points) expect(point.y, point.categoryId).toBeGreaterThanOrEqual(geometry.plot.y);
});

// A line of 13 to 30 drawn on a scale of 10,000 lay on the baseline with no warning.
it('warns when a line lies flat on the scale it shares with larger columns', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'orders', label: 'Orders', kind: 'column', values: categories.map((_, i) => 8000 + 50 * i) },
      { id: 'accounts', label: 'Key accounts', kind: 'line', values: categories.map((_, i) => 13 + (i * 7) % 18) },
    ],
  }, { size: { width: 720, height: 385 }, title: 'Orders and key accounts' }));
  const warning = geometry.warnings.find((w) => w.code === 'line-flat-on-scale');
  expect(warning?.fix).toEqual([
    { op: 'add', path: '/data/series/1/axis', value: 'secondary' },
  ]);
});

// The gutter for a rule's label drew the chart again with the warning of an earlier, larger scale.
it('measures a flat line on the drawn scale when a rule label takes a gutter', () => {
  const categories = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}` }));
  const geometry = requireGeometry(layoutCombo({
    categories,
    series: [
      { id: 'revenue', label: 'Revenue', kind: 'column', values: [50, 55, 48, 60, 58, 64] },
      { id: 'plan', label: 'Plan', kind: 'line', values: [30, 32, 30, 32, 30, 32] },
      { id: 'rate', label: 'Rate', kind: 'line', axis: 'secondary', unit: '%', values: [12, 14, 11, 15, 13, 16] },
    ],
  }, { size: { width: 340, height: 340 }, title: 'Revenue and plan', secondaryAxis: { acknowledge: true },
    annotations: [{ kind: 'valueLine', id: 'even', value: 34, label: 'Break-even level' }] }));
  expect(geometry.warnings.find((w) => w.code === 'line-flat-on-scale')?.message).toContain('spans 1.7%');
});

// A pinned secondary range no ladder step divides put ticks at 1.55 and 2.65, which the axis format printed as "1.6" and "2.7".
it('puts pinned secondary ticks on values the axis format prints exactly', () => {
  const geometry = requireGeometry(layoutCombo({
    categories: ['a', 'b', 'c'].map((id) => ({ id })),
    series: [
      { id: 'volume', label: 'Volume', kind: 'column', values: [10, 15, 20] },
      { id: 'index', label: 'Index', kind: 'line', axis: 'secondary', values: [1.2, 2, 3.2] },
    ],
  }, { title: 'T', secondaryAxis: { acknowledge: true, domain: [1, 3.2], format: '0.0' } }));
  const ticks = geometry.scene.flatMap((node) => node.t === 'text' && node.id.startsWith('axis:y2:tick:') ? [node.lines[0]] : []);
  expect(ticks).toEqual(['1.0', '1.5', '2.0', '2.5', '3.0']);
});

// A plan line just under a column top hid that column's total at most heights: the inside seat sat at a fixed depth the line's claims covered.
it('labels every column total under a plan line that runs just below the column tops', () => {
  const hidden: string[] = [];
  for (const height of [400, 432, 460, 500, 560]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type: 'combo',
      data: {
        categories: ['W1', 'W2', 'W3', 'W4'].map((label, i) => ({ id: `w${i}`, label })),
        series: [{ id: 'sales', label: 'Sales', kind: 'column', values: [80, 96, 88, 104] }, { id: 'goal', label: 'Goal', kind: 'line', values: [79.4, 95.4, 87.4, 103.4] }],
      },
      options: { valueLabels: 'all', size: { width: 560, height } },
    } as never)));
    hidden.push(...geometry.labels.filter((l) => l.id.startsWith('grandTotal:') && l.hidden).map((l) => `${height} ${l.id}`));
  }
  expect(hidden).toEqual([]);
});

// A mixed-sign stack's bare net above its positive top reads as the column's height; it must be named and marked as on column.
it('names and marks the net of a mixed-sign combo stack, and keeps a one-sign total', () => {
  const geometry = requireGeometry(layoutCombo({
    categories: ['a', 'b'].map((id) => ({ id })),
    series: [
      { id: 'up', label: 'Up', kind: 'column', values: [10, 6] },
      { id: 'more', label: 'More', kind: 'column', values: [2, 3] },
      { id: 'down', label: 'Down', kind: 'column', values: [-3, 0] },
      { id: 'rate', label: 'Rate', kind: 'line', values: [5, 7] },
    ],
  }, { size: { width: 720, height: 405 }, title: 'Net stack' }));
  const total = (id: string) => geometry.labels.find((label) => label.id === `grandTotal:${id}` && !label.hidden)?.text;
  expect(total('a')).toBe('Net 9');
  expect(total('b')).toBe('9');
  expect(geometry.scene.some((node) => node.id === 'netTotal:a')).toBe(true);
  expect(geometry.scene.some((node) => node.id === 'netTotal:b')).toBe(false);
});

// On a phone card the plot kept room inside for line end labels that then found no seat, and ended about 20 px short of the card edge.
it('gives back the inside room of line end labels that do not print', () => {
  const categories = Array.from({ length: 12 }, (_, i) => `W${i + 1}`);
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories, series: [
      { id: 'orders', label: 'Orders', values: [420, 450, 430, 470, 510, 490, 530, 560, 540, 580, 600, 620] },
      { id: 'avg', label: '4-week average', kind: 'line', values: [420, 435, 433, 443, 465, 475, 500, 523, 530, 553, 570, 585] },
      { id: 'plan', label: 'Plan', kind: 'line', values: [400, 420, 440, 460, 480, 500, 520, 540, 560, 580, 600, 620] },
    ] },
    options: { target: 'dashboard', canvas: { margin: { top: 0, right: 0, bottom: 0, left: 0 } }, size: { width: 295, height: 320 } },
  } as never)));
  const ends = geometry.labels.filter((label) => label.kind === 'point' && label.id.endsWith(':W12'));
  expect(ends.every((label) => label.hidden)).toBe(true);
  const last = geometry.scene.find((node) => node.id === 'mark:orders:W12') as { rect: { x: number; w: number } };
  expect(last.rect.x + last.rect.w).toBeGreaterThan(285);
});

// A value-note retry could discard the column totals and line labels when the chart computed an average rule.
it('keeps the chart labels alongside a computed average rule', () => {
  const categories = Array.from({ length: 11 }, (_, i) => {
    const date = `2025-01-${String(i + 1).padStart(2, '0')}`;
    return { id: date, date };
  });
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories, series: [
      { id: 'sales', label: 'Sales', values: categories.map((_, i) => 108000 + i * 1300) },
      { id: 'orders', label: 'Orders', values: categories.map((_, i) => 106000 + i * 700) },
      { id: 'trend', label: 'Trend', kind: 'line', values: categories.map((_, i) => 98000 + i * 300) },
    ] },
    options: { averageMarker: true, size: { width: 375 } },
  })));
  const visible = geometry.labels.filter(label => !label.hidden);
  expect(visible.some(label => label.kind === 'grandTotal')).toBe(true);
  expect(visible.some(label => label.kind === 'point')).toBe(true);
});

// Months without a column value counted as 0 pulled the drawn mean of four 100s down to 66.7.
it.each([{}, { window: { from: 'b' } }])('leaves categories without a column value out of the mean line, options %j', (view) => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [100, 100, 100, null] },
      { id: 'plan', label: 'Plan', kind: 'line', values: [90, 90, 90, 90] },
    ] },
    options: { ...view, annotations: [{ kind: 'valueLine', value: 'mean' }] },
  } as never)));
  expect(geometry.labels.find((label) => label.kind === 'valueLine')?.text).toContain('100');
});

// A margin plan of 13% stood at 13 on the revenue axis, at the foot of the columns.
it('draws a reference for the right axis on the right scale, and says so when no line draws one', () => {
  const draw = (lineAxis?: 'secondary') => requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['a', 'b'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [120, 130] },
      { id: 'margin', label: 'Margin', unit: lineAxis && '%', kind: 'line', axis: lineAxis, values: [13, 15] },
      { id: 'plan', label: 'Margin plan', unit: lineAxis && '%', role: 'reference', kind: 'line', axis: 'secondary', values: [13, 14] },
    ] },
    options: {},
  } as never))) as Geometry<{ lines: { points: { y: number }[] }[]; referenceTicks: { rect: { y: number; h: number } }[] }>;
  const dual = draw('secondary');
  const { rect } = dual.marks.referenceTicks[0]!;
  expect(rect.y + rect.h / 2).toBeCloseTo(dual.marks.lines[0]!.points[0]!.y, 0);
  expect(draw().warnings.map((warning) => warning.code)).toContain('secondary-axis-ignored');
});

// A margin line below zero ran through the month names on the zero line: some moved one row down and one disappeared.
it('keeps the category names in one row under a line that falls below the columns', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [120, 132, 128, 141, 150, 162] },
      { id: 'margin', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [-5, -2, 1, 3, 6, 8] },
    ] },
    options: { size: { width: 720 } },
  } as never))) as Geometry<{ lines: { points: { y: number }[] }[] }>;
  const names = geometry.labels.filter((label) => label.kind === 'category');
  expect(names.map((label) => label.hidden)).toEqual(names.map(() => undefined));
  expect(new Set(names.map((label) => label.rect.y)).size).toBe(1);
  expect(names[0]!.rect.y).toBeGreaterThan(geometry.marks.lines[0]!.points[0]!.y);
});

// A reference cell with label: false still printed its value, and an authored text was replaced by the value.
it.each(['combo', 'column'])('prints a reference value on a %s as its cell label says', (type) => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type,
    data: { categories: ['a', 'b', 'c'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [10, 12, 14] },
      { id: 'plan', label: 'Plan', role: 'reference', values: [{ number: 5, label: false }, { number: 6, label: 'target ${value}' }, { number: 7, label: 'n/a' }] },
    ] },
    options: { size: { width: 960 } },
  } as never)));
  const texts = geometry.labels.filter((label) => label.id.startsWith('tick:') && label.hidden === undefined).map((label) => label.text);
  expect(texts).toEqual(['target 6', 'n/a']);
  expect(geometry.warnings.map((warning) => warning.code)).not.toContain('label-hidden');
});

// At a fixed height the room under the lowest line value came out of the plot, so two segment values lost their seat.
it('keeps the segment values of a fixed height where a line dips below zero', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id, label: id })), series: [
      { id: 'online', label: 'Online', values: [40, 60, 55, 70] },
      { id: 'retail', label: 'Retail', values: [20, 15, 25, 30] },
      { id: 'margin', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [8.1, -3.1, 2.2, 5.6] },
    ] },
    options: { size: { width: 400, height: 240 } },
  } as never)));
  expect(geometry.labels.find((label) => label.id === 'segment:retail:Q3')!.hidden).toBeUndefined();
});

// A target value printed beside the neighbour's column and read as the neighbour's target.
it('prints every reference value beside its own mark', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((id) => ({ id, label: id })), series: [
      { id: 'actual', label: 'Actual', values: [50, 62, 70, 66, 81, 90] },
      { id: 'target', label: 'Target', role: 'reference', values: [45, 55, 60, 75, 70, 80] },
    ] },
    options: { size: { width: 720, height: 360 } },
  } as never)));
  const values = geometry.labels.filter((label) => label.kind === 'tick' && !label.hidden);
  expect(values.map((label) => label.text).sort()).toEqual(['45', '55', '60', '70', '75', '80']);
  const marks = (geometry.marks as { referenceTicks: { categoryId: string; rect: Rect }[] }).referenceTicks;
  for (const value of values) {
    const nearest = [...marks].sort((a, b) => boxGap(value.rect, a.rect) - boxGap(value.rect, b.rect))[0]!;
    expect(nearest.categoryId).toBe(value.owner.categoryId);
  }
});

// A line point on the column top sent the column's value two rows up, where it read as the line's.
it('keeps a column value in its column when a line point sits on the column top', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((id) => ({ id, label: id })), series: [
      { id: 'revenue', label: 'Revenue', values: [41, 43, 46, 44, 48, 55, 58, 57, 49, 47, 50, 53] },
      { id: 'rolling', label: 'Average', kind: 'line', values: [null, null, 43, 44, 46, 49, 54, 57, 55, 51, 49, 50] },
    ] },
    options: { size: { width: 960, height: 540 }, target: 'slide', valueLabels: 'none', averageMarker: true },
  } as never))) as Geometry<{ columns: { categoryId: string; rect: Rect }[] }>;
  const value = geometry.labels.find((label) => label.id === 'grandTotal:Aug')!;
  expect(rectContains(geometry.marks.columns.find((column) => column.categoryId === 'Aug')!.rect, value.rect, 0)).toBe(true);
});

// The curve's first share stood in the name row of a Pareto and took the place of the first cause's name.
it('keeps a low first share of a Pareto out of the name row', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'pareto',
    data: { items: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, label: `Cause ${i + 1}`, value: 50 - i })) },
    options: { size: { width: 720 }, topN: { n: 5, rest: false } },
  } as never)));
  const drawn = (id: string) => geometry.labels.find((label) => label.id === id && label.hidden === undefined);
  const share = drawn('point:pareto:cumulative:c0')!;
  expect(share.rect.y + share.rect.h).toBeLessThanOrEqual(geometry.plot.y + geometry.plot.h);
  expect(drawn('category:c0')).toBeDefined();
});

// A total that a line pushed into the top part of its stack read as that part's value, and the part's own value was lost.
it('keeps a stack total over its stack where a line runs close above it', () => {
  const retail = [42, 39, 45, 44, 47, 51, 49, 46, 52, 55, 61, 74];
  const online = [18, 17, 19, 21, 22, 24, 26, 25, 27, 30, 38, 52];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: retail.map((_, i) => ({ id: `m${i}`, label: `M${i + 1}` })), series: [
      { id: 'retail', label: 'Retail', values: retail }, { id: 'online', label: 'Online', values: online },
      { id: 'traffic', label: 'Traffic', kind: 'line', axis: 'secondary', values: [88, 84, 90, 89, 93, 97, 95, 91, 99, 104, 118, 141] },
    ] },
    options: { size: { width: 900, height: 340 }, valueAxis: { max: 200 } },
  } as never))) as Geometry<{ columns: { categoryId: string; rect: Rect }[] }>;
  for (const month of ['m8', 'm9', 'm10']) {
    const stack = geometry.marks.columns.find((column) => column.categoryId === month)!.rect;
    const total = geometry.labels.find((label) => label.id === `grandTotal:${month}`)!;
    expect(total.rect.y + total.rect.h / 2, month).toBeLessThan(stack.y);
    expect(geometry.labels.find((label) => label.id === `segment:online:${month}`)!.hidden, month).toBeUndefined();
  }
});

// A total raised under a line stood on the plan tick over its stack and read as the plan.
it.each(['tick', 'line', 'marker'] as const)('keeps a stack total off a plan %s over its stack', (referenceStyle) => {
  const values = (value: number) => [value, value, value];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar'].map((id) => ({ id, label: id })), series: [
      { id: 'new', label: 'New', values: values(60) }, { id: 'old', label: 'Old', values: values(40) },
      { id: 'orders', label: 'Orders', kind: 'line', values: values(110) },
      { id: 'plan', label: 'Plan', role: 'reference', values: values(103) },
    ] },
    options: { size: { width: 720, height: 400 }, referenceStyle },
  } as never))) as Geometry<{ columns: { categoryId: string; rect: Rect }[]; referenceTicks: { categoryId: string; rect: Rect }[] }>;
  const plan = geometry.marks.referenceTicks.find((mark) => mark.categoryId === 'Feb')!.rect;
  expect(geometry.labels.find((label) => label.id === 'grandTotal:Feb')!.rect.y).toBeGreaterThan(plan.y + plan.h);
});

// The names under a margin line that dips below zero took the place of its lowest value, the one the reader looks for.
it('prints the lowest value of a line below zero over the category names', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [120, 132, 128, 141] },
      { id: 'services', label: 'Services', values: [40, 45, 50, 52] },
      { id: 'margin', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [8.1, -3.1, 2.2, 5.6] },
    ] },
    options: { size: { width: 720 }, valueLabels: 'extremes' },
  } as never)));
  expect(geometry.labels.filter((label) => ['point:margin:Q2', 'category:Q2'].includes(label.id)).map((label) => label.hidden)).toEqual([undefined, undefined]);
});

// A revenue value over the plan mark of a column that missed its plan read as the plan value.
it('prints a column value in its column when a reference mark stands above it', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id, label: id })), series: [
      { id: 'revenue', label: 'Revenue', values: [48, 55, 51, 62] },
      { id: 'plan', label: 'Plan', role: 'reference', values: [50, 52, 54, 58] },
      { id: 'average', label: 'Average', kind: 'line', values: [47.5, 49.5, 51, 54] },
    ] },
    options: { size: { width: 720 }, format: '1,234.5' },
  } as never))) as Geometry<{ columns: { categoryId: string; rect: Rect }[] }>;
  for (const quarter of ['Q1', 'Q3']) {
    const value = geometry.labels.find((label) => label.id === `grandTotal:${quarter}`)!;
    expect(rectContains(geometry.marks.columns.find((column) => column.categoryId === quarter)!.rect, value.rect, 0), quarter).toBe(true);
  }
});

// With the dual-axis anatomy, a last-year mark across the column top hid the column's own value.
it('prints a column value of the anatomy under a reference mark on its top', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id })), series: [
      { id: 'spend', label: 'Spend', values: [96, 101, 99, 110] },
      { id: 'before', label: 'Last year', role: 'reference', values: [95, 97, 98, 100] },
      { id: 'rate', label: 'Rate', kind: 'line', axis: 'secondary', values: [4.1, 4.3, 3.9, 4.5] },
    ] },
    options: { size: { width: 720 }, dualAxis: { anatomy: true } },
  } as never)));
  const texts = (kind: string) => geometry.labels.filter((label) => label.kind === kind && label.hidden === undefined).map((label) => label.text).sort();
  expect(texts('grandTotal')).toEqual(['101', '110', '96', '99']);
  expect(texts('tick')).toEqual(['100', '95', '97', '98']);
  expect(geometry.axes.some((axis) => axis.axis !== 'x' && axis.ticks.length > 0)).toBe(false);
});

// A line through the column tops lost its values on a wide chart, although the segment values under them had other room.
it('prints a line value on a stack when the segment value there has another seat', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May'].map((id) => ({ id, label: id })), series: [
      { id: 'a', label: 'North', values: [538, 506, 564, 532, 590] }, { id: 'b', label: 'South', values: [132, 169, 116, 153, 100] },
      { id: 'ratio', label: 'Ratio', kind: 'line', axis: 'secondary', values: [7, 6.5, 7.1, 6.6, 7.2] },
    ] },
    options: { size: { width: 900, height: 420 }, valueLabels: 'all', secondaryAxis: { domain: [0, 8] } },
  } as never)));
  const printed = (id: string) => geometry.labels.find((label) => label.id === id)!.hidden === undefined;
  expect(['point:ratio:Feb', 'segment:b:Feb', 'point:ratio:Apr', 'segment:b:Apr'].filter((id) => !printed(id))).toEqual([]);
});

// A maximum that the data passed ended the axis at the data, with ticks such as 226.00, 100.67 and −24.67.
it('draws a dual axis as without the bound when the data passes valueAxis.max', () => {
  const draw = (valueAxis?: { max: number }) => requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories: ['Jan', 'Feb', 'Mar'].map((id) => ({ id, label: id })), series: [
      { id: 'sales', label: 'Sales', values: [150, -63, 226] },
      { id: 'visits', label: 'Visits', kind: 'line', axis: 'secondary', values: [88, 80, 141] },
    ] },
    options: { size: { width: 480 }, ...(valueAxis ? { valueAxis } : {}) },
  } as never)));
  const ticks = (geometry: ReturnType<typeof draw>) => geometry.scene.flatMap((node) => node.t === 'text' && /^axis:y2?:tick:/.test(node.id) ? node.lines : []);
  const passed = draw({ max: 200 });
  expect(ticks(passed).length).toBeGreaterThan(6);
  expect(ticks(passed)).toEqual(ticks(draw()));
  expect(passed.warnings.find(({ code }) => code === 'value-axis-max-ignored')?.message).toContain('valueAxis.max 200');
});

// The dual-axis anatomy drew two keys: "Revenue, Margin" and under it "$m, %".
it('names each series beside its unit in one key when each axis carries one series', () => {
  const key = (options: Partial<ComboOptions>, extra: ChartData['series'] = []) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [{ id: 'r', label: 'Revenue', values: [80, 120] }, ...extra, { id: 'm', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [10, 15] }],
    }, options: { unit: '$m', dualAxis: { anatomy: true }, ...options } } as never)));
    return [geometry.legend?.items.map((item) => item.id) ?? [], geometry.labels.flatMap((label) => label.kind === 'axisTitle' ? label.text : [])];
  };
  expect(key({})).toEqual([[], ['Revenue, $m', 'Margin, %']]);
  expect(key({ legend: 'none' })).toEqual([[], ['$m', '%']]);
  expect(key({}, [{ id: 's', label: 'Services', values: [20, 30] }])).toEqual([['r', 's'], ['Margin, %', '$m']]);
});

// A cash-flow line over income and costs printed "22" beside the chart's own "Net 22".
it('prints a net once when a line carries it, and keeps its own net where the line has a gap', () => {
  const nets = (line: (number | null)[]) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: ['a', 'b', 'c', 'd'].map((id) => ({ id })),
      series: [
        { id: 'in', label: 'Income', values: [38.1, 25, 40, 50] },
        { id: 'out', label: 'Costs', values: [-20, -30, -32, -28] },
        { id: 'flow', label: 'Cash flow', kind: 'line', values: line },
      ],
    }, options: { size: { width: 720 } } } as never)));
    const printed = geometry.labels.filter((label) => !label.hidden && /^(grandTotal|point):/.test(label.id)).map((label) => label.text).sort();
    return [printed, geometry.scene.flatMap((node) => /^netTotal:/.test(node.id ?? '') ? [node.id] : []).length];
  };
  expect(nets([18.1, -5, 8, 22])).toEqual([['18.1', '22.0', '8.0', '−5.0'], 0]);
  expect(nets([18.1, null, 8, 22])[0]).toEqual(['18.1', '22.0', '8.0', 'Net −5.0']);
  expect(nets([18.1, -6, 8, 22])[0]).toContain('Net 22.0');
});
