import { expect, it } from 'vitest';
import '../src/core/charts';
import { getFixtures } from '../src/fixtures';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import type { SceneNode } from '../src/core/types/scene';

function layout(type: string, id: string, options: Record<string, unknown>) {
  const fixture = getFixtures(type).find((f) => f.id === id)!;
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type, data: fixture.data, ...(fixture.annotations ? { annotations: fixture.annotations } : {}),
    options: { ...(fixture.options ?? {}), averageMarker: true, ...options },
  } as never));
  if (geometry.refused) throw new Error('refused');
  return geometry;
}

// An average rule across a seat took the value's place: a stacked part went to the notes, a bar total moved into its last part, and a lollipop value ran to the plot edge on a leader.
it('keeps a value or total at its seat when the average rule runs across it', () => {
  const column = layout('column', 'stacked-value-and-share', {});
  expect(column.labels.filter((l) => l.id.startsWith('segment:') && l.hidden).map((l) => l.id)).toEqual([]);

  const combo = layout('combo', 'revenue-units-dual-axis-anatomy', {});
  expect(combo.labels.filter((l) => l.id.startsWith('grandTotal:') && l.hidden).map((l) => l.id)).toEqual([]);

  const bar = layout('bar', 'grouped-cloud-cagr', { variant: 'stacked' });
  expect(bar.labels.find((l) => l.id === 'grandTotal:fy22')!.slot).toBe('outsideEnd');

  const phone = layout('bar', 'margin-by-brand', { format: '1.0', size: { width: 343, unit: 'px' } });
  expect(phone.labels.filter((l) => l.kind === 'point' && l.hidden).map((l) => l.id)).toEqual([]);

  const dot = layout('dot', 'dot-range-benchmark', { variant: 'lollipop' });
  expect(dot.labels.find((l) => l.id.startsWith('point:') && l.id.endsWith(':central'))!.leader).toBeUndefined();
});

// A value the step past a target line moved onto the next dot of its row: the step has to land clear, or the value stays on a halo.
it('does not step a dot value past a target line onto another dot', () => {
  const names = ['North', 'South', 'East'];
  const values = [[30, 25, 36, 59], [53, 49, 80, 25], [45, 39, 20, 20]];
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'dot',
    data: {
      categories: ['Alder', 'Birch', 'Cedar', 'Dune'].map((label, i) => ({ id: `c${i}`, label })),
      series: values.map((v, i) => ({ id: `s${i}`, label: names[i]!, values: v })),
    },
    annotations: [{ kind: 'valueLine', value: 47, label: 'Target' }],
    options: { size: { width: 343, unit: 'px' } },
  } as never));
  if (geometry.refused) throw new Error('refused');
  const dots = geometry.scene.filter((n) => n.t === 'circle' && n.part === 'dot') as Array<{ id: string; cx: number; cy: number; r: number }>;
  const covered = geometry.labels.filter((l) => l.kind === 'point' && !l.hidden).flatMap((l) => dots
    .filter((d) => l.rect.x < d.cx + d.r && d.cx - d.r < l.rect.x + l.rect.w && l.rect.y < d.cy + d.r && d.cy - d.r < l.rect.y + l.rect.h)
    .map((d) => `${l.id} covers ${d.id}`));
  expect(covered).toEqual([]);
});

// On a card a dumbbell prints each name above its pair, and a zero or target line under the names took all of them off the chart.
it.each([[0, []], [5, [{ kind: 'valueLine', value: 6, label: 'Target' }]]])('keeps the row names of a dumbbell card over the line at the left (first value %i)', (first, annotations) => {
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'dot',
    data: {
      categories: ['Consumer goods', 'Industrial services', 'Energy and utilities'].map((label, i) => ({ id: `c${i}`, label })),
      series: [{ id: 'a', label: '2024', values: [first, 12, 25] }, { id: 'b', label: '2025', values: [4, 16, 31] }],
    },
    annotations,
    options: { variant: 'dumbbell', size: { width: 480, unit: 'px' } },
  } as never));
  if (geometry.refused) throw new Error('refused');
  expect(geometry.labels.filter((l) => l.kind === 'category' && l.hidden)).toEqual([]);
});

// Bar position preferences must keep legacy pins, scales and explicit auto output intact.
it('keeps grouped bar and column auto output, pins and plot geometry', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 'value', values: [80, -60] }] };
  for (const type of ['column', 'bar']) {
    const draw = (options: object) => {
      const result = layoutResolvedRequest(resolveChartRequest({ type, data, options: { size: { width: 720, height: 400 }, ...options } } as never));
      if (result.refused) throw new Error('refused');
      return result;
    };
    const plain = draw({});
    expect(draw({ labelPosition: 'auto' }).scene).toEqual(plain.scene);
    const pin = { labelPlacements: { 'point:value:a': 'insideEnd' } };
    expect(draw({ ...pin, labelPosition: 'center' }).labels.find(label => label.id === 'point:value:a')?.rect)
      .toEqual(draw(pin).labels.find(label => label.id === 'point:value:a')?.rect);
    expect(draw({ labelPosition: 'center' }).plot).toEqual(plain.plot);
  }
});

// A line along the column tops sent the values asked for outside into their columns, with no word to the author.
it('keeps a combo value outside its column where a line runs along the column top', () => {
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [
    { id: 'a', label: 'Actual', kind: 'column', values: [100, 80, 120, 90, 130, 110] }, { id: 'p', label: 'Plan', kind: 'line', values: [101, 82, 122, 92, 131, 112] }] },
    options: { size: { width: 640, height: 400 }, labelPosition: 'outsideEnd' } } as never));
  if (geometry.refused) throw new Error('refused');
  for (const id of ['Jan', 'Mar', 'May']) expect(geometry.labels.find((l) => l.id === `grandTotal:${id}`)!.slot, id).toBe('aboveStackShifted');
});

// An annotation through an authored inside seat must move the value clear of the line.
it('falls back outside when a value line blocks a requested column center', () => {
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'column',
    data: { categories: [{ id: 'a' }], series: [{ id: 'value', values: [100] }] },
    options: { labelPosition: 'center', annotations: [{ kind: 'valueLine', value: 50 }], size: { width: 720, height: 400 } },
  } as never));
  if (result.refused) throw new Error('refused');
  const label = result.labels.find(label => label.id === 'point:value:a')!;
  expect(label.hidden).toBeUndefined();
  expect(label.slot).toBe('outsideBarTop');
});

// A left-side value-line label had seats only at the line's two ends: with both taken by the data it went to the note,
// while a right-side label at the same width read on its line.
it('seats a left-side value-line label along its line when both ends are taken', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const values = [0.82, 0.91, 1.12, 1.18, 0.96, 1.06, 1.28, 0.72, 0.86, 1.01, 1.14, 1.24];
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'column',
    data: { categories: months.map((label, i) => ({ id: `m${i}`, label })), series: [{ id: 'index', values }] },
    annotations: [{ id: 'goal', kind: 'valueLine', value: 1, label: 'Target ${value}', side: 'left' }],
    options: { valueAxis: { show: true }, size: { width: 480, unit: 'px' } },
  } as never));
  if (geometry.refused) throw new Error('refused');
  expect(geometry.labels.find((l) => l.id === 'valueLine:goal')!.hidden).toBeUndefined();
});

// labels.valueLine: false was accepted on bar and column but the target line still printed its label.
it('takes the value-line label off with labels.valueLine false and keeps the line', () => {
  const data = { categories: ['Jan', 'Feb', 'Mar'].map((label, i) => ({ id: `m${i}`, label })), series: [{ id: 'sales', values: [40, 52, 61] }] };
  for (const type of ['column', 'bar']) {
    for (const annotation of [{ kind: 'valueLine', value: 50, label: 'Goal' }, { kind: 'valueLine', value: 50, label: 'Goal', tolerance: 5 }]) {
      const geometry = layoutResolvedRequest(resolveChartRequest({ type, data, annotations: [annotation], options: { labels: { valueLine: false } } } as never));
      if (geometry.refused) throw new Error('refused');
      expect(geometry.labels.filter((l) => l.kind === 'valueLine')).toEqual([]);
      expect(geometry.scene.some((n) => n.part === 'valueLine')).toBe(true);
    }
  }
});

// The opaque tolerance band was painted on top on these types: it erased bars, points and lines without a warning.
it('draws a target tolerance band behind the marks and its line on top', () => {
  const series = [{ id: 'a', label: 'A', values: [20, 30] }, { id: 'b', label: 'B', values: [28, 22] }];
  const cases = {
    waterfall: { items: [{ id: 's', label: 'Start', type: 'total', value: 20 }, { id: 'p', label: 'Price', value: 10 }, { id: 'e', label: 'End', type: 'total' }] },
    variance: { categories: ['X', 'Y'], series: [series[0], { ...series[1], role: 'reference', scenario: 'PY' }] },
    mekko: { categories: ['X', 'Y'], series },
    slope: { categories: ['X', 'Y'], series },
    scatter: { points: [{ id: 'a', x: 1, y: 20 }, { id: 'b', x: 2, y: 30 }] },
  };
  for (const [type, data] of Object.entries(cases)) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data, annotations: [{ kind: 'valueLine', value: type === 'variance' ? 2 : 25, tolerance: type === 'variance' ? 1 : 3 }], options: type === 'variance' ? { variance: { of: 'a', vs: 'b' } } : {} } as never));
    if (geometry.refused) throw new Error('refused');
    const at = (test: (node: SceneNode) => boolean) => geometry.scene.flatMap((node, i) => test(node) ? [i] : []);
    const marks = at((node) => node.t !== 'text' && (node.owner.categoryId ?? node.owner.seriesId ?? node.owner.pointId) !== undefined);
    const [band] = at((node) => node.part === 'band'), [line] = at((node) => node.part === 'valueLine');
    expect(marks.length, type).toBeGreaterThan(0);
    expect(band, type).toBeLessThan(marks[0]!);
    expect(line, type).toBeGreaterThan(marks[marks.length - 1]!);
  }
});

// The wash behind a highlighted category or row covered the tolerance band there, while the key still named the range.
it('draws a target tolerance band over the wash of a highlighted category, and an era shade under it', () => {
  const categories = ['X', 'Y'], series = [{ id: 'a', label: 'A', values: [20, 30] }, { id: 'b', label: 'B', values: [28, 22] }];
  for (const type of ['column', 'bar', 'dot']) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data: { categories, series }, options: { highlight: 'X' }, annotations: [
      { id: 'goal', kind: 'valueLine', value: 25, tolerance: 3 }, ...(type === 'dot' ? [] : [{ id: 'era', kind: 'band', from: 'X', to: 'Y' }]),
    ] } as never));
    if (geometry.refused) throw new Error('refused');
    const order = geometry.scene.flatMap((node) => node.part === 'band' ? [node.owner.annotationId] : node.part === 'highlightBand' || node.part === 'rowTint' ? ['wash'] : []);
    expect(order, type).toEqual(type === 'dot' ? ['wash', 'goal'] : ['era', 'wash', 'goal']);
  }
});

// A corridor too low for two lines of text printed one bound inside the plot and the other outside its right edge.
it('prints both bounds of a low corridor beside its right end', () => {
  const data = { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [{ id: 'c', label: 'Volume', values: [30, 32, 35, 37, 36, 40] }] };
  for (const [low, high] of [[31, 38], [34, 37]]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { size: { width: 720, unit: 'px' } }, annotations: [{ id: 'plan', kind: 'band', style: 'corridor', low, high }] } as never));
    if (geometry.refused) throw new Error('refused');
    const [bottom, top] = ['low', 'high'].map((end) => geometry.labels.find((label) => label.id === `annotation:plan:${end}`)!);
    expect([bottom!.hidden, top!.hidden]).toEqual([undefined, undefined]);
    expect(bottom!.rect.x).toBe(top!.rect.x);
    expect(top!.rect.y + top!.rect.h).toBeLessThan(bottom!.rect.y);
  }
});

// The attainment took over the value line's record: the reading listed the author's words as the engine's result, and the line's hover card read the ratio as its value.
it('keeps the record of an attainment apart from the record of its value line', () => {
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: ['Q1', 'Q2'], series: [{ id: 's', label: 'Orders', values: [80, 90] }] },
    annotations: [{ id: 'goal', kind: 'valueLine', value: 100, attainment: true, label: 'quota' }] } as never));
  if (geometry.refused) throw new Error('refused');
  expect(geometry.annotations.map((placed) => [placed.id, placed.computedText, placed.derivation?.basis, placed.derivation?.raw])).toEqual([
    ['goal', 'quota 100', 'authored', 100], ['goal:attainment', '90%', 'derived', 0.9],
  ]);
});

// On a phone card the average's name was clamped onto the edge of the picture, left of the title, while the plot had a free seat.
it('keeps the average label off the edge of a phone card', () => {
  for (const width of [360, 400]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', options: { title: 'Losses narrow', unit: '€m', source: 'Illustrative data', averageMarker: true, size: { width, unit: 'px' } },
      data: { categories: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'], series: [{ id: 's', label: 'S', values: [-42, -45, -75, -93, -90, -68, -72, -51, -26, -32] }] } } as never));
    if (geometry.refused) throw new Error('refused');
    const label = geometry.labels.find((entry) => entry.kind === 'valueLine')!;
    expect(label.hidden).toBeUndefined();
    expect(label.rect.x).toBeGreaterThanOrEqual(geometry.plot.x);
  }
});

// Two lines pushed single values past their bars, so 42, 28 and 8 stood inside and 34 and 19 outside in one series.
it('sets every value of a bar chart past its bar when a line takes one inside seat, unless a value is pinned', () => {
  const slots = (options: object) => new Set(layout('bar', 'margin-by-brand', { size: { width: 480, unit: 'px' }, ...options }).labels.filter((l) => l.kind === 'point').map((l) => l.hidden ?? l.slot));
  expect([...slots({})]).toEqual(['outsideEnd']);
  const fixture = getFixtures('bar').find((f) => f.id === 'margin-by-brand')!.data as { categories: { id: string }[]; series: { id: string }[] };
  const pin = `point:${fixture.series[0]!.id}:${fixture.categories[0]!.id}`;
  expect(layout('bar', 'margin-by-brand', { size: { width: 480, unit: 'px' }, labelPlacements: { [pin]: 'insideEnd' } }).labels.find((l) => l.id === pin)!.slot).toBe('insideEnd');
});

// Asking for the 100% mark removed it: its default side is the left, and the column chart kept room for it on the right only.
it('draws an authored 100% mark at its default side', () => {
  const data = { categories: ['2024', '2025'], series: [{ id: 'a', label: 'A', values: [36, 46] }, { id: 'b', label: 'B', values: [60, 61] }] };
  for (const width of [360, 720]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { variant: 'stacked100', size: { width, unit: 'px' } }, annotations: [{ kind: 'indicator100', id: 'full' }] } as never));
    if (geometry.refused) throw new Error('refused');
    const label = geometry.labels.find((entry) => entry.id === 'indicator100:full')!;
    expect(label.hidden).toBeUndefined();
    expect(label.rect.x + label.rect.w).toBeLessThan(geometry.plot.x);
    expect(geometry.scene.some((node) => node.part === 'indicator100')).toBe(true);
  }
});

// The plot cut a tolerance band that ends above the data, while the key and the hover card stated its full range.
it('gives a tolerance band that ends above the axis of a column or combo chart the room it needs', () => {
  const data = { categories: ['North', 'South'], series: [{ id: 's', label: 'Sales', values: [45, 55] }] };
  const heights = new Set<number>();
  const share = (type: string, value: unknown, tolerance: number, max?: number) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data, ...(max ? { options: { valueAxis: { max } } } : {}), annotations: [{ id: 'goal', kind: 'valueLine', value, tolerance }] } as never));
    if (geometry.refused) throw new Error('refused');
    heights.add(geometry.size.height);
    const band = geometry.scene.find((node) => node.part === 'band' && node.t === 'rect') as { rect: { h: number } };
    const column = geometry.scene.find((node) => node.owner.categoryId === 'South' && node.owner.seriesId === 's' && 'rect' in node) as { rect: { h: number } };
    return band.rect.h / column.rect.h * 55;
  };
  for (const type of ['column', 'combo']) {
    heights.clear();
    for (const value of [50, 'mean']) for (const tolerance of [25, 35]) expect(share(type, value, tolerance), `${type} ${value}`).toBeCloseTo(tolerance * 2, 1);
    // A band that needs more height than names over the columns may take ends at the axis.
    expect(share(type, 50, 500), type).toBeCloseTo(60, 1);
    // The band never makes the chart taller.
    expect(heights.size, type).toBe(1);
    // An authored maximum still ends the axis and the band.
    expect(share(type, 50, 25, 60), type).toBeCloseTo(35, 1);
  }
});

// At a fixed height the room for the band shortened the columns, and the change bracket and its number were dropped.
it('gives a tolerance band no room that costs a label', () => {
  const values = [412, 398, 431, 447, 452, 468, 503, 497, 488, 512, 534, 561];
  const labels = (tolerance?: number) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({
      type: 'column', data: { categories: values.map((_, i) => ({ id: `m${i}`, label: `M${i + 1}` })), series: [{ id: 's', label: 'Orders', values }] },
      options: { title: 'Orders rise', source: 'Illustrative data', labelDensity: 'minimal', size: { width: 720, height: 280 } },
      annotations: [{ id: 'change', kind: 'diff', placement: 'label', from: { categoryId: 'm0' }, to: { categoryId: 'm11' } }, { id: 'goal', kind: 'valueLine', value: 533, tolerance }],
    } as never));
    if (geometry.refused) throw new Error('refused');
    return geometry.labels.filter((label) => !label.hidden).map((label) => label.text);
  };
  expect(labels()).toContain('+36%');
  expect(labels(160)).toContain('+36%');
});

// The attainment fill covered the whole category slot, so it read as a second, wider column behind the first.
it('paints an attainment fill as wide as its column or bar, over it past the target', () => {
  const data = { categories: ['Q1', 'Q2'], series: [{ id: 's', label: 'Orders', values: [80, 125] }] };
  for (const [type, side] of [['column', ['x', 'w']], ['combo', ['x', 'w']], ['bar', ['y', 'h']]] as const) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data, annotations: [{ id: 'goal', kind: 'valueLine', value: 100, attainment: true }] } as never));
    if (geometry.refused) throw new Error('refused');
    for (const category of ['Q1', 'Q2']) {
      const at = (parts: string[]) => geometry.scene.findIndex((node) => node.owner.categoryId === category && parts.includes(node.part!));
      const mark = at(['bar', 'segment']), fill = at(['attainment']);
      const [drawn, painted] = [mark, fill].map((index) => (geometry.scene[index] as Extract<SceneNode, { t: 'rect' }>).rect);
      for (const key of side) expect(painted![key], `${type} ${category}`).toBeCloseTo(drawn![key], 3);
      expect(fill > mark, `${type} ${category}`).toBe(category === 'Q2');
    }
  }
  // On a stack the fill shows on each side of the segments, above the target too.
  const stack = { ...data, series: [...data.series, { id: 't', label: 'Returns', values: [10, 20] }] };
  for (const [type, size] of [['column', 'w'], ['combo', 'w'], ['bar', 'h']] as const) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data: stack, ...(type === 'combo' ? {} : { options: { variant: 'stacked' } }), annotations: [{ id: 'goal', kind: 'valueLine', value: 100, attainment: true }] } as never));
    if (geometry.refused) throw new Error('refused');
    const rect = (part: string) => (geometry.scene.find((node) => node.owner.categoryId === 'Q2' && node.part === part) as Extract<SceneNode, { t: 'rect' }>).rect;
    expect(rect('attainment')[size], type).toBeGreaterThan(rect('segment')[size]);
  }
});

// Two targets on one column: only the last fill was painted over it, and the part between the two targets stayed behind the column.
it('paints the part of a column past each of two targets', () => {
  const data = { categories: ['Q1', 'Q2'], series: [{ id: 's', label: 'Orders', values: [80, 125] }] };
  for (const type of ['column', 'combo', 'bar']) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data, annotations: [100, 110].map((value) => ({ id: `goal-${value}`, kind: 'valueLine', value, attainment: true })) } as never));
    if (geometry.refused) throw new Error('refused');
    const parts = geometry.scene.filter((node) => node.owner.categoryId === 'Q2').map((node) => node.part);
    const mark = parts.findIndex((part) => part === 'bar' || part === 'segment');
    expect(parts.slice(mark + 1).filter((part) => part === 'attainment'), type).toHaveLength(2);
  }
});

// The name of a narrow band took the row over it, and the two bounds the row was for did not print.
it('prints both bounds and the name of a band on narrow bar charts', () => {
  for (const id of ['plan-corridor', 'tolerance-band']) for (const width of [340, 480]) {
    const labels = layout('bar', id, { averageMarker: false, size: { width, unit: 'px' } }).labels.filter((label) => label.owner.annotationId);
    expect(labels.filter((label) => !label.hidden).length, `${id} ${width}`).toBe(3);
  }
});

// "Average 14" beside two lines was the mean of the first one only, and nothing on the chart said so.
it('names the series a computed mean reads on a line chart with several series', () => {
  const draw = (label: string, annotation: object, width = 720) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'line',
      data: { categories: ['2021', '2022', '2023', '2024'], series: [{ id: 'a', label, values: [12, 13, 15, 16] }, { id: 'b', label: 'South', values: [50, 53, 57, 60] }] },
      options: { size: { width } }, annotations: [{ kind: 'valueLine', value: 'mean', ...annotation }] } as never));
    if (geometry.refused) throw new Error('refused');
    const mean = geometry.labels.find((l) => l.kind === 'valueLine')!;
    return mean.hidden ?? mean.lines.join(' ');
  };
  expect(draw('North', {})).toBe('Average North 14');
  expect(draw('North', { seriesId: 'b' })).toBe('Average South 55');
  expect(draw('North', { label: 'Norm' })).toBe('Norm 14');
  // A name with no free seat gives way: the average itself still prints.
  expect(draw('Average revenue per user after discounts and refunds', {}, 320)).toBe('Average 14');
});

const printedTexts = (series: Record<string, number[]>, options: object, annotations: object[] = []) => {
  const values = Object.values(series);
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'line', annotations,
    data: { categories: values[0]!.map((_, i) => String(2010 + i)), series: Object.entries(series).map(([id, row]) => ({ id, label: id, values: row })) },
    options: { title: 'Example', ...options } } as never));
  if (geometry.refused) throw new Error('refused');
  return geometry.labels.filter((l) => !l.hidden && l.kind !== 'category' && l.kind !== 'tick').map((l) => l.lines.join(' '));
};

// The first pass set aside room for the longer average label, and the short label then found no seat: the dashed line had no text.
it('prints the average of a chart that prints every value', () => {
  const texts = printedTexts({ North: [50, 53, 52, 50, 55, 51, 46, 53, 49, 51, 58, 60], South: [72, 79, 63, 82, 66, 82, 79, 68, 72, 79, 78, 69] },
    { variant: 'area', valueLabels: 'all', size: { width: 720 } }, [{ kind: 'valueLine', value: 'mean' }]);
  expect(texts).toContain('Average 52.3');
});

// A name printed over the bend of its own line: the letters crossed the line and hid its highest point.
it('keeps an inline name off its own points where a seat beside the line is free', () => {
  const series = [['North and services', [26, 41, 36, 47, 44, 56, null]], ['West and services', [38, 52, 41, 44, 51, 39, 47]], ['South', [36, 40, 34, 33, 30, 31, 27]], ['Central region', [68, 57, 69, 83, 82, 72, 81]]] as const;
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'line',
    data: { categories: Array.from({ length: 7 }, (_, i) => `P${i}`), series: series.map(([label, values], i) => ({ id: `s${i}`, label, values })) },
    options: { title: 'Orders', seriesLabels: 'inline', size: { width: 320, height: 240 } },
  } as never));
  if (geometry.refused) throw new Error('refused');
  const name = geometry.labels.find((l) => l.id === 'series:s0')!;
  expect(name.slot).toContain('inline:over:');
  const { rect } = name;
  const marks = geometry.scene.filter((node): node is Extract<SceneNode, { t: 'circle' }> => node.t === 'circle' && node.id.startsWith('marker:s0:'));
  expect(marks).toHaveLength(6);
  expect(marks.filter(({ cx, cy, r }) => cx + r > rect.x && cx - r < rect.x + rect.w && cy + r > rect.y && cy - r < rect.y + rect.h)).toEqual([]);
});

// A name pinned beside the end of a line that stops early left its last value no seat, so both names moved to a key.
it('keeps an end name pinned beside an early end and seats the last value clear of it', () => {
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'line',
    data: {
      categories: Array.from({ length: 6 }, (_, i) => `M${i + 1}`),
      series: [{ id: 'a', label: 'Cohort 1', values: [100, 75, 56, 42, 31, 20] }, { id: 'b', label: 'Cohort 2', values: [100, 88, 77, 67, null, null] }],
    },
    options: { title: 'Retention', labelPlacements: { 'series:b': 'besideEnd' }, size: { width: 800 } },
  } as never));
  if (geometry.refused) throw new Error('refused');
  expect(geometry.legend).toBeUndefined();
  expect(geometry.labels.find((l) => l.id === 'series:b')).toMatchObject({ slot: 'besideEnd' });
  expect(geometry.labels.filter((l) => l.hidden).map((l) => l.id)).toEqual([]);
});

const linePrints = (valueLabels: string, values: number[], size: object) => {
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'line', data: { categories: values.map((_, i) => `P${i + 1}`), series: [{ id: 'a', label: 'North', values }] },
    options: { title: 'Orders', valueLabels, size },
  } as never));
  if (geometry.refused) throw new Error('refused');
  return geometry.labels.filter((l) => l.kind === 'point' && !l.hidden).map((l) => l.text);
};

// One value without a seat took every second value, or all but the first and the last, off the line, the peak with them.
it('drops only the values of a line that have no seat, and seats the lowest point over the axis', () => {
  const wide = { width: 720, unit: 'px' };
  expect(linePrints('all', [31, 33, 30, 36, 38, 41, 40, 44], wide).sort()).toEqual(['30', '31', '33', '36', '38', '40', '41', '44']);
  const spike = Array.from({ length: 51 }, (_, i) => (i === 20 ? 400 : Math.round(125 + 40 * Math.sin(i / 3))));
  expect(linePrints('all', spike, wide)).toEqual(expect.arrayContaining(['400', '125', String(spike[50])]));
});

// The peak at the plot's top and the low at the axis had no seat, and the line then printed neither, only its first and last value.
it('prints the peak and the low of a line that labels its extremes', () => {
  const day = Array.from({ length: 25 }, (_, i) => (i === 10 ? 98 : i === 15 ? 12 : 40 + (i % 3)));
  for (const width of [360, 720]) expect(linePrints('extremes', day, { width, height: 320, unit: 'px' }), `${width}`).toEqual(expect.arrayContaining(['98', '12', '40']));
});

// The last goal of a falling path stood as an empty ring at every card width: its eight seats lay outside the plot or on the path.
it.each([320, 480, 560, 640, 720])('names the last goal of a falling path at %i px', (width) => {
  const geometry = layout('line', 'emissions-target-path', { averageMarker: undefined, size: { width, unit: 'px' } });
  const goals = geometry.labels.filter((l) => l.id.startsWith('target-label:'));
  expect(goals.map((l) => (l.hidden ? 'hidden' : l.lines.join(' ')))).toEqual(['2028 goal 72', '2030 goal 48']);
});

// The added values of a full row took the only seat of an authored callout.
it('keeps a callout on a chart that prints every value, and fills the seats that are left', () => {
  const texts = printedTexts({ North: [45, 49, 45, 48, 58, 48, 60, 58, 56, 50, 58, 63], South: [75, 69, 75, 66, 68, 68, 59, 68, 64, 59, 65, 57], Online: [90, 88, 90, 99, 96, 89, 91, 105, 98, 101, 100, 107] },
    { valueLabels: 'all', target: 'dashboard', title: 'Example title states the message', size: { width: 480 } }, [{ kind: 'callout', at: { categoryId: '2017', seriesId: 'North' }, text: 'New price list starts' }]);
  expect(texts).toContain('New price list starts');
  expect(texts).toEqual(expect.arrayContaining(['105', '99', '101', '49', '50']));
});

// The bracket had room over the plot, but one of the added values stood in it, and the chart then drew no growth rate.
it('keeps a growth bracket on a crowded line that prints every value', () => {
  const values = [13, 14.7, 13.4, 14.6, 14.1, 13.4, 15.1, 14, 15.8, 14.9, 15.4, 15.9, 15.4, 16.4, 16.9, 16.3, 17.6, 16.7, 18.4, 18.1, 18.5, 17.4, 18.4, 18, 20.5, 18.3, 19.5, 18.8, 20.2, 21.1];
  for (const width of [340, 420]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({
      type: 'line',
      data: { categories: values.map((_, i) => { const date = new Date(Date.UTC(2026, 0, 5 + 7 * i)).toISOString().slice(0, 10); return { id: `w${i}`, label: date, date }; }), series: [{ id: 'orders', label: 'Orders', values }] },
      options: { title: 'Orders rise', target: 'dashboard', valueLabels: 'all', size: { width }, annotations: [{ kind: 'cagr', from: { categoryId: 'w0', seriesId: 'orders' }, to: { categoryId: 'w29', seriesId: 'orders' } }] },
    } as never));
    if (geometry.refused) throw new Error('refused');
    expect(geometry.labels.filter((l) => l.kind === 'annotation').map((l) => l.hidden), `${width}`).toEqual([undefined]);
  }
});

const endNames = (values: number[][], options: object = {}) => {
  const years = ['1990', '2000', '2005', '2010', '2015', '2020', '2022', '2024'];
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'line',
    data: { categories: years.slice(-values[0]!.length), series: values.map((row, i) => ({ id: 'abc'[i], label: ['Urban', 'Rural', 'Other'][i], values: row })) },
    options: { title: 'Share', size: { width: 720, unit: 'px' }, ...options },
  } as never));
  if (geometry.refused) throw new Error('refused');
  return { names: geometry.labels.filter((l) => l.kind === 'series' && !l.hidden).map((l) => l.text), lost: geometry.labels.filter((l) => l.hidden).map((l) => l.id), geometry };
};

// One last value just over the axis line had no seat, and a key at the side replaced every name at the line ends.
it('keeps the end names where a last value stands just over the axis line', () => {
  const { names, lost } = endNames([[43, 47, 49, 52, 54, 56, 57, 58], [57, 53, 51, 48, 46, 44, 43, 42]]);
  expect(names).toEqual(['Urban', 'Rural']);
  expect(lost).toEqual([]);
});

// The wash between two lines blocked the free seat under the lower line's last value, and both names moved to a key.
it('keeps the end names beside a filled gap', () => {
  const { names, lost } = endNames([[12, 15, 17, 19, 21, 24, 26], [12, 14, 15, 16, 17, 18, 19]], { gapFill: { between: ['a', 'b'] } });
  expect(names).toEqual(['Urban', 'Rural']);
  expect(lost).toEqual([]);
});

// Two lines that end on one value gave both names a leader from one point, the leaders met, and a key replaced every name.
it('stacks the names of two lines that end on one value in the order the lines arrive', () => {
  const { names, geometry } = endNames([[10, 14, 13, 18, 20, 24], [30, 27, 29, 26, 25, 24]]);
  expect(names).toEqual(['Urban 24', 'Rural 24']);
  const y = (id: string) => geometry.labels.find((l) => l.id === `series:${id}`)!.rect.y;
  expect(y('b')).toBeLessThan(y('a'));
  // A line listed between the two kept the sort from comparing them.
  const three = endNames([[10, 14, 13, 18, 20, 24], [42, 48, 44, 42, 47, 50], [30, 27, 29, 26, 25, 24]]).geometry;
  const at = (id: string) => three.labels.find((l) => l.id === `series:${id}`)!.rect.y;
  expect(at('b')).toBeLessThan(at('c'));
  expect(at('c')).toBeLessThan(at('a'));
});

// On a rank chart the tie key stands at that end too: the second name found no seat, and nothing named its line.
it('names both lines of a rank chart that tie on the last rank', () => {
  const texts = printedTexts({ North: [65, 84, 32, 74, 65, 24, 26, 15, 25, 37], South: [60, 44, 18, 85, 26, 62, 35, 62, 82, 37], East: [88, 55, 19, 80, 41, 25, 88, 60, 53, 82] },
    { variant: 'bump', size: { width: 340 } });
  expect(texts).toEqual(expect.arrayContaining(['North', 'South', 'East']));
});

// Years at uneven distances thinned to every second one from the last, and the axis then began without its first year.
it('names the first year of a thinned axis with uneven years', () => {
  const { geometry } = endNames([[43, 47, 49, 52, 54, 56, 57, 58], [57, 53, 51, 48, 46, 44, 43, 42]], { size: { width: 480, unit: 'px' } });
  expect(geometry.labels.filter((l) => l.kind === 'category' && !l.hidden).map((l) => l.text)).toEqual(['1990', '2000', '2010', '2020', '2024']);
});
