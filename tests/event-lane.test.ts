/**
 * The event lane above a time axis: which events get a text block and which
 * fall back to a numbered marker with a key entry under the plot.
 */
import { expect, it } from 'vitest';
import '../src/core/charts';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { render } from '../src/cli/render';
import type { Geometry } from '../src/core/types/scene';

// A block whose pole grazed the end of the earlier block went to the key, though the earlier block could turn left of its pole.
it('turns a placed block to the other side of its pole to fit the next event in the lane', () => {
  const categories = Array.from({ length: 30 }, (_, i) => ({ id: `2026-09-${String(i + 1).padStart(2, '0')}` }));
  const series = ['a', 'b', 'c'].map((id, s) => ({ id, values: categories.map((_, i) => 60 + 20 * s + i) }));
  for (const type of ['line', 'column'] as const) {
    const request = resolveChartRequest({
      type,
      data: { categories, series },
      annotations: [
        { kind: 'event', at: '2026-09-12', label: 'Campaign launch' },
        { kind: 'event', at: '2026-09-16', label: 'Price change on core plan' },
      ],
      options: { title: 'Daily sessions', size: { width: 960, height: 540 }, events: { rows: 2 } },
    } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request)) as Geometry;
    expect(geometry.frame.eventKeyRect, type).toBeUndefined();
  }
});

// Keep the authored accessible description when a chart has an event lane.
it('options.a11y.description replaces the generated description of a chart with events', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: `2026-09-${String(i + 1).padStart(2, '0')}` }));
  const data = { categories, series: [{ id: 'a', label: 'Sessions', values: categories.map((_, i) => 60 + i) }] };
  const annotations = [{ kind: 'event', at: '2026-09-05', label: 'Campaign launch' }];
  for (const type of ['line', 'column'] as const) {
    const spec = (a11y?: object) => ({ type, data, annotations, options: { title: 'Daily sessions', ...(a11y ? { a11y } : {}) } });
    const description = 'Sessions rose all month. The launch did not change the trend.';
    const authored = spec({ description });
    expect(requireGeometry(layoutResolvedRequest(resolveChartRequest(authored as never))).a11y.desc, type).toBe(description);
    const svg = String((render({ spec: authored as never, return: ['svg'] }).body as { svg: string }).svg);
    expect(svg, type).toContain(`>${description}</desc>`);
  }
});

// With axis titles the series key row stood under the lane, and an event pole ended at it instead of reaching its column.
it('runs an event pole past the series key row down to its column', () => {
  const categories = Array.from({ length: 24 }, (_, i) => ({ id: `w${i}`, label: `Week ${i + 1}` }));
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories, series: [
      { id: 'orders', label: 'Orders', kind: 'column', values: categories.map((_, i) => 30 + 2 * i) },
      { id: 'share', label: 'Return share', kind: 'line', axis: 'secondary', values: categories.map((_, i) => 1.5 + i / 10) },
    ] },
    annotations: [{ kind: 'event', at: 'w1', label: 'Promotion' }],
    options: { axisTitles: { primary: 'Weekly orders, k', secondary: 'Return share, %' }, secondaryAxis: { acknowledge: true }, size: { width: 1200, height: 340 } },
  } as never))) as Geometry;
  const poles = geometry.scene.filter((n) => n.t === 'line' && n.part === 'eventPole') as Array<{ y2: number }>;
  expect(Math.max(...poles.map((p) => p.y2))).toBeGreaterThan(geometry.plot.y + geometry.plot.h / 3);
});

// On a phone card a band name or a lifted value took the one seat of an event marker, and the key explained a number that stood nowhere.
it('draws a marker for every numbered key entry beside a band name and lifted values', () => {
  const values = [120, 136, 144, 140, 127, 115, 112, 121, 138, 154, 160, 154];
  const categories = values.map((_, i) => ({ id: `m${i}`, label: `M${i}`, date: `2026-${String(i + 1).padStart(2, '0')}-01` }));
  for (const [name, annotations] of [
    ['band', [{ kind: 'event', at: 'm8', label: 'Price increase' }, { kind: 'band', from: 'm6', to: 'm8', label: 'Summer campaign' }]],
    ['values', ['m3', 'm6', 'm10'].map((at) => ({ kind: 'event', at, label: 'Price increase' }))],
  ] as const) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type: 'column', data: { categories, series: [{ id: 'a', values }] }, annotations,
      options: { title: 'Revenue grew across the period', size: { width: 340 } },
    } as never))) as Geometry;
    expect(geometry.labels.filter((label) => label.id.startsWith('event:') && label.hidden).map((label) => label.text), name).toEqual([]);
  }
});

// The seat held for a ring was wider than the ring, so the highest columns lost the values that stand clear under it.
it('keeps the values that stand close under an event marker', () => {
  const values = [62.1, 55.4, 51.2, 52.9, 54.3, 60.8, 57, 56.7, 61.5, 64.2, 70.4, 68.9, 31.2];
  const categories = values.map((_, i) => ({ id: `w${i}`, label: `W${i + 27}` }));
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'column', data: { categories, series: [{ id: 'a', values }] },
    annotations: [0, 5, 8, 10, 11].map((i) => ({ kind: 'event', at: `w${i}`, label: 'Price increase' })),
    options: { title: 'Weekly revenue', size: { width: 460, height: 260 } },
  } as never))) as Geometry;
  expect(geometry.labels.filter((label) => label.id.startsWith('point:') && !label.hidden)).toHaveLength(13);
  expect(geometry.scene.filter((n) => n.t === 'circle' && n.part === 'eventMarker')).toHaveLength(5);
});

// Events of neighbouring weeks on a phone drew ring over ring, so number 1 could not be read. Twenty events need a second row.
it('keeps the rings of neighbouring periods clear of each other', () => {
  const categories = Array.from({ length: 26 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}` }));
  for (const [type, count] of [['column', 4], ['line', 20]] as const) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type, data: { categories, series: [{ id: 'a', values: categories.map((_, i) => 60 + i) }] },
      annotations: Array.from({ length: count }, (_, i) => ({ kind: 'event', at: `w${i}`, label: `Change ${i + 1}` })),
      options: { title: 'Weekly sessions', size: { width: 340 } },
    } as never))) as Geometry;
    const rings = geometry.scene.filter((n) => n.t === 'circle' && n.part === 'eventMarker') as Array<{ cx: number; cy: number; r: number }>;
    expect(rings).toHaveLength(count);
    for (const [i, a] of rings.entries()) for (const b of rings.slice(i + 1)) {
      expect(Math.hypot(a.cx - b.cx, a.cy - b.cy), type).toBeGreaterThan(a.r + b.r + 1.5);
    }
  }
});

// Two authored lines of a label ran together into one sentence in the numbered key.
it('keeps the line break of an event label in the key', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'line', data: { categories: ['jan', 'feb', 'mar'].map((id) => ({ id })), series: [{ id: 'a', values: [76, 96, 84] }] },
    annotations: [{ kind: 'event', at: 'feb', label: 'Supply halted\nFreight costs reset', placement: 'key' }],
    options: { title: 'Price per barrel', size: { width: 340 } },
  } as never))) as Geometry;
  const texts = geometry.scene.flatMap((n) => (n.t === 'text' && n.part === 'eventKey' ? [n.lines] : []));
  expect(texts).toContainEqual(['Supply halted', 'Freight costs reset']);
});

// The slanted leaders took nine more pixels, so a short chart that drew before was refused.
it('gives up the extra height of the slanted leaders before it refuses a short chart', () => {
  const categories = Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}` }));
  const result = layoutResolvedRequest(resolveChartRequest({
    type: 'column', data: { categories, series: [{ id: 'a', values: categories.map((_, i) => 60 + i) }] },
    annotations: Array.from({ length: 9 }, (_, i) => ({ kind: 'event', at: `w${i}`, label: `Change number ${i + 1}` })),
    options: { title: 'Weekly sessions', size: { width: 340, height: 372 } },
  } as never));
  expect(result.refused).toBeFalsy();
});

// A phone card dropped the names of the event kinds beside its series key, so red and green rings meant nothing.
it('names the event kinds beside the series on a phone card', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}` }));
  const draw = (height?: number) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type: 'combo',
      data: { categories, series: [
        { id: 'orders', label: 'Orders', kind: 'column', values: categories.map((_, i) => 100 + 3 * i) },
        { id: 'cost', label: 'Cost', kind: 'line', values: categories.map((_, i) => 50 + i) },
      ] },
      annotations: [{ kind: 'event', at: 'w1', label: 'Warehouse move', group: 'out' }, { kind: 'event', at: 'w3', label: 'New shop', group: 'launch' }],
      options: { events: { groups: [{ id: 'out', label: 'Out of stock', tone: 'bad' }, { id: 'launch', label: 'Launch of the new core range', tone: 'good' }] }, size: { width: 340, ...(height ? { height } : {}) } },
    } as never))) as Geometry;
    return { names: geometry.scene.flatMap((n) => (n.t === 'text' && n.part === 'legendLabel' ? [n.lines.join(' ')] : [])), codes: geometry.warnings.map((w) => w.code) };
  };
  expect(draw().names).toEqual(['Orders', 'Cost', 'Out of stock', 'Launch of the new core range']);
  // A canvas too short for the extra row keeps its plot and says so.
  const short = draw(264);
  expect(short.names).toEqual(['Orders', 'Cost']);
  expect(short.codes).toContain('event-lane-compact');
});

// On a short slide the event key took five rows in two columns and dropped its dates, and a row held for a value that no label draws flattened the lines.
it('leaves a short plot its height beside nine events', () => {
  const categories = Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}`, date: new Date(Date.UTC(2026, 5, 29 + 7 * i)).toISOString().slice(0, 10) }));
  const draw = (type: 'column' | 'line', series: object[]) => (requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type, data: { categories, series },
    annotations: Array.from({ length: 9 }, (_, i) => ({ kind: 'event', date: categories[i]!.date, label: `Change number ${i + 1}`, group: 'g' })),
    options: { title: 'Weekly result', target: 'slide', valueAxis: { show: true }, events: { groups: [{ id: 'g', label: 'Change', glyph: 'square' }], placement: 'key' }, size: { width: 960, height: 400 } },
  } as never))) as Geometry).scene;
  const column = draw('column', [{ id: 'a', values: categories.map((_, i) => 60 + i) }]);
  expect(new Set(column.flatMap((n) => (n.t === 'circle' && n.part === 'eventKey' ? [n.cx] : []))).size).toBe(3);
  expect(column.some((n) => n.t === 'text' && n.part === 'eventKey' && n.lines[0] === '29 Jun')).toBe(true);
  const line = draw('line', [{ id: 'a', label: 'Conversion rate', values: categories.map((_, i) => 2 + 0.05 * i) }, { id: 'b', label: 'Prior year', values: categories.map((_, i) => 2.1 + 0.035 * i) }]);
  const ys = line.flatMap((n) => (n.t === 'path' && n.part === 'line' ? n.d.match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2) : []));
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(60);
});

// Beside a series key, a packed key on a slide took a second key row, and the plot lost a quarter of its height.
it('keeps the plot height of a combo slide with nine grouped events', () => {
  const values = [62.1, 55.4, 51.2, 52.9, 54.3, 60.8, 57, 56.7, 61.5, 64.2, 70.4, 68.9, 31.2];
  const categories = values.map((_, i) => ({ id: `w${i}`, label: `W${i + 27}`, date: new Date(Date.UTC(2026, 5, 29 + 7 * i)).toISOString().slice(0, 10) }));
  const kinds = ['Out of stock', 'Launch', 'Price change', 'Promotion'];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'combo',
    data: { categories, series: [{ id: 'a', label: 'Revenue', kind: 'column', values }, { id: 'b', label: 'Prior year', kind: 'line', values: values.map((_, i) => 57 + (i % 5)) }] },
    annotations: Array.from({ length: 9 }, (_, i) => ({ kind: 'event', date: categories[i]!.date, end: categories[i + 1]!.date, label: `Change number ${i + 1}`, group: `g${i % 4}` })),
    options: { title: 'Weekly revenue', subtitle: 'Online revenue', target: 'slide', valueAxis: { show: true }, events: { groups: kinds.map((label, i) => ({ id: `g${i}`, label })), placement: 'key' }, size: { width: 960, height: 440 } },
  } as never))) as Geometry;
  expect(geometry.plot.h).toBeGreaterThan(100);
});

// Without its kind labels the key showed two kinds of the same tone with the same grey ring, whatever glyphs were set.
it('keeps the glyph of each event kind in a key without kind labels', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}` }));
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'column', data: { categories, series: [{ id: 'a', values: categories.map((_, i) => 60 + i) }] },
    annotations: [{ kind: 'event', at: 'w2', label: 'Range minus 10%', group: 'price' }, { kind: 'event', at: 'w7', label: 'Weekend sale', group: 'promo' }],
    options: { events: { groups: [{ id: 'price', label: 'Price change', glyph: 'triangle' }, { id: 'promo', label: 'Promotion', glyph: 'square' }] }, size: { width: 340 } },
  } as never))) as Geometry;
  expect(geometry.scene.flatMap((n) => (n.part === 'swatch' ? [n.t] : []))).toEqual(['path', 'rect']);
  expect(geometry.scene.filter((n) => n.t === 'path' && n.part === 'eventKey')).toHaveLength(2);
  expect(geometry.warnings.map((w) => w.code)).not.toContain('series-indistinguishable');
});

// Kind names in a key beside the plot narrow it after the rings had their places: rings stood off their weeks, and the last one fell away.
it('keeps the rings over their periods beside a side key', () => {
  const categories = Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, label: `W${i + 1}` }));
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'line', data: { categories, series: [{ id: 'a', label: 'Revenue', values: categories.map((_, i) => 50 + (7 * i) % 23) }] },
    annotations: categories.map((category, i) => ({ kind: 'event', at: category.id, label: `Stock-out in core range ${i + 1}`, group: i % 2 ? 'out' : 'price' })),
    options: { title: 'Weekly revenue', legend: { position: 'right' }, events: { groups: [{ id: 'price', label: 'Price change' }, { id: 'out', label: 'Out of stock', tone: 'bad' }] }, size: { width: 760, height: 340 } },
  } as never))) as Geometry;
  const rings = geometry.scene.flatMap((n) => (n.t === 'circle' && n.part === 'eventMarker' ? [n.cx] : []));
  const weeks = geometry.axes!.find((axis) => axis.axis === 'x')!.ticks.map((tick) => tick.pos);
  expect(rings).toHaveLength(13);
  rings.forEach((x, i) => expect(Math.abs(x - weeks[i]!)).toBeLessThan(1));
});
