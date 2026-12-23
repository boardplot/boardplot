/**
 * The event lane above a time axis: which events get a text block and which
 * fall back to a numbered marker with a key entry under the plot.
 */
import { expect, it } from 'vitest';
import '../src/core/charts';
import { getFixtures } from '../src/fixtures';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { render } from '../src/cli/render';
import { fixtures as columnFixtures } from '../src/core/charts/column/fixtures';
import { fixtures as comboFixtures } from '../src/core/charts/combo/fixtures';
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

// The wider card grew by the second line of the event name, and the narrower card stayed a line lower.
it('keeps a narrow card as tall as a wider one beside an event name of two lines', () => {
  const fixture = getFixtures('line').find(({ id }) => id === 'oil-event-context')!;
  const height = (width: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'line', ...fixture, options: { ...fixture.options, size: { width } } } as never))).size.height;
  expect([320, 400].map((width) => height(width) >= height(480))).toEqual([true, true]);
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

// At automatic height the key packed into columns, the canvas settled a third lower, and event names written over their columns became numbers.
it('grows an automatic height for the event key before a written event name turns into a number', () => {
  const values = [50, 57, 64, 71, 55, 62, 69, 53, 60, 67, 51, 58, 65];
  const labels = ['Spring sale', 'New web shop', 'Stock-out of the winter jacket range', 'Launch', 'Newsletter to members', 'Free shipping', 'Price increase', 'Store opening in Lyon'];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'column', data: { categories: values.map((_, i) => ({ id: `w${i}`, label: `W${i + 1}` })), series: [{ id: 'a', values }] },
    annotations: [6, 7, 8, 2, 7, 12, 4, 9].map((week, i) => ({ kind: 'event', at: `w${week}`, label: labels[i] })),
    options: { title: 'Revenue grew across the period', target: 'dashboard', size: { width: 520 } },
  } as never))) as Geometry;
  const written = geometry.labels.filter((label) => label.id.startsWith('event:') && label.slot !== 'marker').map((label) => label.text);
  expect(written.sort()).toEqual(['Launch', 'New web shop', 'Price increase']);
  expect(geometry.plot.h).toBeGreaterThan(200);
});

// The names of the event kinds and the held rings took values off a card with a fixed height, and plot height off one with an automatic height.
it('keeps the values and the plot height beside grouped events', () => {
  const draw = (type: 'column' | 'combo', id: string, target: string, size: object, groups = true) => {
    const { data, annotations, options } = (type === 'column' ? columnFixtures : comboFixtures).find((fixture) => fixture.id === id)!;
    const events = groups ? options!.events : undefined;
    return requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, annotations, options: { ...options, events, target, size } } as never))) as Geometry;
  };
  const printed = (geometry: Geometry) => geometry.labels.filter((label) => !label.hidden).map((label) => label.text);
  expect(printed(draw('column', 'events-dashboard', 'slide', { width: 600, height: 338 }))).toContain('70.4');
  expect(printed(draw('combo', 'weekly-events-lane', 'dashboard', { width: 320, height: 540 }))).toContain('31.2');
  const card = { width: 360 };
  expect(draw('combo', 'weekly-events-lane', 'report', card).plot.h).toBeGreaterThan(draw('combo', 'weekly-events-lane', 'report', card, false).plot.h - 1);
});

// The fuller lane shortened the peak label to its week, dropped rings whose numbers the key still listed, and refused a card that draws with the plain lane.
it('gives up the fuller lane where it costs a value, a ring or the chart', () => {
  const weeks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `W${i + 1}` }));
  const draw = (spec: object) => requireGeometry(layoutResolvedRequest(resolveChartRequest(spec as never))) as Geometry;
  const rings = (geometry: Geometry) => geometry.scene.filter((n) => n.part === 'eventMarker').length;
  const events = (list: [number, string][]) => list.map(([week, group]) => ({ kind: 'event', at: `c${week}`, label: 'Free delivery', group }));
  const groups = [{ id: 'a', label: 'Price', glyph: 'triangle' }, { id: 'b', label: 'Product launch in stores', tone: 'good' }, { id: 'c', label: 'Disruption', tone: 'bad', glyph: 'diamond' }];

  const peak = draw({
    type: 'column', data: { categories: weeks(20), series: [{ id: 'a', values: [239, 595, 566, 458, 464, 394, 346, 400, 535, 567, 370, 335, null, 230, 514, 509, 344, 477, 261, 339].map((v) => (v === null ? v : v * 1000 + 307)) }] },
    annotations: [15, 15, 7, 13, 15, 2, 18, 3, 15, 13].map((week, i) => ({ kind: 'event', at: `c${week}`, label: ['Free delivery', 'Outage of the web shop', 'Supplier strike in the northern plants'][i % 3], ...(i === 8 ? { to: 'c17' } : {}) })),
    options: { title: 'Revenue grew', subtitle: 'All regions, 2025', source: 'Company accounts', valueLabels: 'all', target: 'dashboard', legend: { position: 'top' }, size: { width: 320, height: 460 } },
  });
  expect(peak.labels.find((label) => !label.hidden && label.id === 'extreme:a:c1')!.text).toContain('595k');
  expect(rings(peak)).toBe(10);

  const panel = (id: string, values: (number | null)[]) => ({ id, type: 'column', title: id, data: { categories: weeks(16), series: [{ id, label: id, values }] },
    annotations: [{ ...events([[2, 'b']])[0], placement: 'key' }, ...events([[12, 'a'], [3, 'b']])], options: { events: { groups } } });
  expect(rings(draw({ type: 'grid', data: { panels: [
    panel('north', [-64, 144, -114, 109, -141, -96, 70, 83, 124, 139, 70, 71, 76, -98, -138, null]), panel('south', [82, 103, 44, -60, null, -53, 89, -66, 52, 93, 72, 48, -89, -74, 98, -43]),
  ] }, options: { title: 'Revenue grew', subtitle: 'All regions, 2025', theme: 'notation', target: 'slide', size: { width: 320 } } }))).toBe(6);

  expect(rings(draw({
    type: 'combo', data: { categories: weeks(16), series: [
      { id: 'orders', label: 'Orders', kind: 'column', values: [-347, 539, 567, 292, -561, 233, 416, 554, 273, 473, -596, 590, -304, -559, -400, 488].map((v) => v * 1000) },
      { id: 'cost', label: 'Cost', kind: 'line', values: [458, 322, 276, 473, -403, 288, 454, 448, 177, 238, -359, 454, 401, -191, 391, -289].map((v) => v * 1000) },
    ] },
    annotations: [...events([[0, 'a'], [11, 'b'], [3, 'b'], [15, 'c'], [4, 'c'], [14, 'a']]).map((event, i) => ({ ...event, label: ['New store in the north', 'New store in the north', 'Supplier strike in the northern plants', 'Tax change', 'Outage of the web shop', 'Loyalty program opens to all members'][i], ...(i % 3 ? {} : { detail: 'about 4 days' }), ...(i ? {} : { placement: 'key' }) })), { kind: 'band', from: 'c1', to: 'c3', label: 'Test phase' }],
    options: { title: 'Revenue grew', subtitle: 'All regions, 2025', target: 'slide', events: { groups }, size: { width: 700, height: 394 } },
  }))).toBe(6);
});

// The wider frame inset at 720 px cost the event key a column, and the added row took the 60.4 off its line.
it('keeps the event key in its columns at 720 px, so the plot keeps its values', () => {
  const { data, annotations, options } = getFixtures('combo').find((fixture) => fixture.id === 'weekly-events-lane')!;
  const { svg } = render({ spec: { type: 'combo', data, annotations, options: { ...options, size: { width: 720, height: 405 } } }, return: ['svg'] } as never).body as { svg: string };
  expect(svg).toContain('>60.4<');
});