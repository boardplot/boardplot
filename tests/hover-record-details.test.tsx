// @vitest-environment jsdom
/**
 * Dashboard hover: the hover card says a category's date once, the
 * line highlight can keep every series' own colour, and a host can hear a
 * series click without reading the engine's SVG ids.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import '../src/core/charts';
import '../src/core/geo/packs';
import { interactionRecords } from '../src/core/a11y/records';
import { accessibleDataTable } from '../src/core/a11y/accessibility';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { resolveChartRequest as resolvePublicRequest } from '../src/index';
import { paintColor } from '../src/core/theme';
import { requireGeometry } from '../src/core/sizing';
import { renderSvg } from '../src/core/svg/renderSvg';
import { withChartFormats } from '../src/core/formatSpec';
import { LineChart } from '../src/react/charts/line';
import { labelCardContent, sharedLabelCardContent, layoutLabelCardContent } from '../src/react/hover/labelCard';
import { categorySiblings, hoverModel, hoverTargets, hoverView, keyboardReading } from '../src/react/hover/engine';
import { DataTable } from '../src/react/hover/dataTable';
import { prepareChart } from '../src/react/prepare';
import { highlightScene } from '../src/react/hover/highlight';
import { getFixtures } from '../src/fixtures';
import { boxGap } from '../src/core/geometry';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const series = ['search', 'social', 'video', 'email', 'display'].map((id, index) =>
  ({ id, label: id[0]!.toUpperCase() + id.slice(1), values: [10 + index * 9, 12 + index * 9, 15 + index * 8, 14 + index * 9] }));
const dates = ['2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23'];
const categories = (labelled: boolean) => dates.map((date, index) => ({ id: `w${index + 1}`, ...(labelled ? { label: `Week ${index + 1}` } : {}), date }));
const lineSpec = (options: object = {}, labelled = true) =>
  ({ type: 'line', data: { categories: categories(labelled), series }, options: { title: 'Visits', size: { width: 640, height: 360 }, ...options } });

function build(spec: object) {
  const request = resolveChartRequest(spec as Parameters<typeof resolveChartRequest>[0]);
  const geometry = requireGeometry(layoutResolvedRequest(request));
  return { request, geometry };
}

describe('hover card events', () => {
  const months = ['2026-01', '2026-02', '2026-03'].map(id => ({ id, date: `${id}-01` }));
  const lineData = { categories: months, series: [{ id: 'web', label: 'Web', values: [10, 12, 14] }] };
  const events = [{ kind: 'event', id: 'a', date: '2026-03-02', label: 'New checkout' }, { kind: 'event', id: 'b', date: '2026-03-23', label: 'TV campaign' },
    { kind: 'event', id: 'c', date: '2026-01-10', label: 'Price change' }];
  const card = (spec: object, month: string) => {
    const { request, geometry } = build(spec);
    const model = hoverModel(request, geometry);
    const hit = model.records.find(record => record.target.owner.categoryId === month && record.target.owner.seriesId === 'web')!;
    return hoverView(model, request, geometry, [hit.id], { card: true, highlight: false }).card!.rows.map(row => row.text);
  };
  // A reader pointing at a month could not see what happened in it: the card now lists that month's events, and no others.
  it('lists the events of the hovered period under its values, in a chart and in a grid panel', () => {
    const size = { size: { width: 640, height: 360 } };
    const expected = ['March 2026', 'Web: 14', '2 Mar New checkout', '23 Mar TV campaign'];
    expect(card({ type: 'line', data: lineData, annotations: events, options: size }, '2026-03')).toEqual(expected);
    expect(card({ type: 'grid', data: { panels: [{ id: 'p', type: 'line', data: lineData, annotations: events }] }, options: size }, '2026-03')).toEqual(expected);
  });
  // A period without events must keep the card it had before.
  it('keeps the card of a period without events', () => {
    const size = { size: { width: 640, height: 360 } };
    expect(card({ type: 'line', data: lineData, annotations: events, options: size }, '2026-02')).toEqual(card({ type: 'line', data: lineData, options: size }, '2026-02'));
  });
});

describe('hover card date', () => {
  // A line that has ended must leave the shared card, while an internal gap stays visible as missing.
  it('leaves ended lines out of a shared card and keeps internal gaps', () => {
    const { request, geometry } = build({ type: 'line', data: {
      categories: ['a', 'b', 'c'].map(id => ({ id, label: id.toUpperCase() })),
      series: [
        { id: 'active', label: 'Active', values: [1, 2, 3] },
        { id: 'ended', label: 'Ended', values: [2, null, null] },
        { id: 'gap', label: 'Gap', values: [3, null, 4] },
      ],
    }, options: { size: { width: 640, height: 360 } } });
    const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
    const hit = records.find(record => record.target.owner.categoryId === 'b' && record.target.owner.seriesId === 'active')!;
    expect(categorySiblings(records, hit, true, true).map(record => record.seriesLabel)).toEqual(['Gap']);
    expect(categorySiblings(records, hit, true).map(record => record.seriesLabel)).toEqual(['Ended', 'Gap']);
  });
  // A single line's gap opened no card, and a stacked area's zero read as a share: the reader could not tell missing from zero.
  // The card prints a dash for the missing value, never the engine's reason.
  it('opens a card on a gap that prints a dash for the missing value, in a line and in a stack', () => {
    const gapCard = (variant: string, values: (number | null)[][]) => {
      const { request, geometry } = build({ type: 'line', data: {
        categories: ['a', 'b', 'c'].map(id => ({ id, label: id.toUpperCase() })),
        series: values.map((row, index) => ({ id: `s${index}`, label: `S${index}`, values: row })),
      }, options: { variant, size: { width: 640, height: 360 } } });
      const model = hoverModel(request, geometry);
      const gap = model.records.find(record => record.target.owner.categoryId === 'b' && record.value.state === 'missing')!;
      const hit = hoverTargets(model, request, { point: gap.anchor as { x: number; y: number } });
      return hit.length > 1 ? sharedLabelCardContent(hit).rows.map(row => row.text) : labelCardContent(hit[0]!).rows.map(row => row.text);
    };
    expect(gapCard('line', [[1, null, 3]])).toEqual(['B', 'S0: –']);
    const stacked = gapCard('stacked-area', [[1, null, 3], [2, 2, 2]]);
    expect(stacked).toContain('S0: –');
    expect(stacked.filter(text => text.includes('unavailable'))).toEqual([]);
  });
  const week1 = (labelled: boolean) => {
    const { request, geometry } = build(lineSpec({}, labelled));
    return interactionRecords({ request, geometry, scope: request.scope, claims: [] }).filter(record => record.target.owner.categoryId === 'w1');
  };

  // The axis names an unlabelled date category as its period; a heading of the raw id and ISO date read as a different category.
  it('a card names an unlabelled date category as the axis does, with its year, and no date row', () => {
    const rows = sharedLabelCardContent(week1(false)).rows.map(row => row.text);
    expect(rows[0]).toBe('2 Mar 2026');
    expect(rows.filter(text => text.startsWith('Date:'))).toEqual([]);
    expect(labelCardContent(week1(false)[0]!).rows.map(row => row.text)).not.toContain('Date: 2026-03-02');
    expect(sharedLabelCardContent(week1(true)).rows[0]!.text).toBe('Week 1');
  });
  // A '%' unit on a relative variance names the difference, so the card printed 412% and 400% for plain order counts.
  it('a relative variance card prints the plain values without the percent unit of the difference', () => {
    const { request, geometry } = build({ type: 'variance', data: {
      categories: [{ id: 'jan', label: 'Jan' }],
      series: [{ id: 'orders', label: 'Order intake', values: [412] }, { id: 'pl', label: 'Plan', role: 'reference', scenario: 'PL', values: [400] }],
    }, options: { variant: 'relative', variance: { of: 'orders', vs: 'pl' }, unit: '%' } });
    const model = hoverModel(request, geometry);
    const rows = labelCardContent(model.records[0]!).rows.map(row => row.text).join(' | ');
    expect(rows).toContain('Order intake: 412');
    expect(rows).toContain('Plan: 400');
    expect(rows).toContain('(+3%)');
    expect(rows).not.toMatch(/412\s*%|400\s*%|pp/);
  });
  // A combo reference series had no cell, so its values left the hover card and the reading that column and bar give.
  it('a combo card lists the reference series as the column card does', () => {
    for (const referenceStyle of ['tick', 'marker'] as const) {
      const { request, geometry } = build({ type: 'combo', data: {
        categories: [{ id: 'jan', label: 'Jan' }, { id: 'feb', label: 'Feb' }],
        series: [{ id: 'actual', label: 'Actual', kind: 'column', values: [50, 52] }, { id: 'py', label: 'Last year', role: 'reference', values: [60, 61] }],
      }, options: { referenceStyle } });
      const feb = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
        .filter(record => record.target.owner.categoryId === 'feb');
      expect(feb.map(record => [record.seriesLabel, record.value.raw])).toEqual([['Actual', 52], ['Last year', 61]]);
    }
  });
});

describe("highlightMode 'fade'", () => {
  const lineColours = (options: object) => {
    const { request, geometry } = build(lineSpec(options));
    return new Map(geometry.scene.filter(node => node.part === 'line').map(node =>
      [node.owner.seriesId!, paintColor(request.theme, (node as { stroke: Parameters<typeof paintColor>[1] }).stroke)]));
  };

  it('keeps one colour per series, the highlighted one as drawn without a highlight', () => {
    const plain = lineColours({});
    const grey = lineColours({ highlight: 'video' });
    const fade = lineColours({ highlight: 'video', highlightMode: 'fade' });
    expect(new Set(fade.values()).size).toBe(5);
    expect(fade.get('video')).toBe(plain.get('video'));
    for (const id of ['search', 'social', 'email', 'display']) expect(fade.get(id)).not.toBe(plain.get(id));
    expect(grey.get('video')).not.toBe(plain.get('video'));
  });

  it("'grey' and no mode draw the same SVG", () => {
    const svg = (options: object) => JSON.stringify(build(lineSpec(options)).geometry.scene);
    expect(svg({ highlight: 'video', highlightMode: 'grey' })).toBe(svg({ highlight: 'video' }));
  });
});

describe('onSeriesClick', () => {
  async function mount(props: object) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const { type: _type, ...spec } = lineSpec({ legend: { position: 'bottom' } }) as { type: string; data: never; options: object };
    await act(async () => { root.render(<LineChart data={spec.data} {...spec.options} {...props} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    return host;
  }

  it('fires with the series id from the line, the name label and the legend entry', async () => {
    const onSeriesClick = vi.fn();
    const host = await mount({ onSeriesClick });
    const click = (element: Element | undefined) => act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await click(host.querySelector('[data-id="mark:line:video:0"]')!);
    await click(host.querySelector('[data-id="label:series:video"]')!);
    await click(Array.from(host.querySelectorAll('[data-part="legendLabel"]')).find(element => element.textContent === 'Video'));
    expect(onSeriesClick.mock.calls).toEqual([['video'], ['video'], ['video']]);
    // Only the name and legend labels are keyboard stops; a line adds none.
    expect(host.querySelector('[data-part="line"]')!.getAttribute('tabindex')).toBeNull();
    expect(host.querySelector('[data-part="series"]')!.getAttribute('role')).toBe('button');
  });

  // A shading drawn over an area fill took the click and hover from the fill under it, so
  // onSeriesClick stopped firing there; the overlay and band edges pass the pointer through.
  it('passes the pointer through the shading and band edges over an area fill', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const data = { categories: ['q1', 'q2', 'q3', 'q4'], series: [{ id: 'volume', label: 'Volume', values: [86, 91, 88, 97] }] };
    const annotations = [{ kind: 'band', from: 'q2', to: 'q3', label: 'Era' }, { kind: 'valueLine', id: 'target', value: 90, tolerance: 5 }];
    await act(async () => { root.render(<LineChart data={data as never} title="Volume" variant="area" annotations={annotations as never} onSeriesClick={() => {}} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    const decorative = host.querySelectorAll('[data-part="shadingOverFill"], [data-part="bandEdge"]');
    expect(decorative.length).toBeGreaterThan(2);
    for (const element of decorative) expect(element.getAttribute('pointer-events')).toBe('none');
    const { request, geometry } = build({ type: 'line', data, annotations, options: { title: 'Volume', variant: 'area' } });
    const svg = renderSvg(geometry, request.theme);
    expect(svg.match(/data-part="(shadingOverFill|bandEdge)"[^>]*pointer-events="none"/g)).toHaveLength(decorative.length);
  });

  it('adds no interaction attributes without the prop', async () => {
    const host = await mount({ hover: false });
    expect(host.querySelector('[role="button"], [tabindex], [style*="cursor"]')).toBeNull();
  });
});

// A German hover card must translate its own omitted-row message and keep authored rows intact.
it('localizes the hover row limit message', () => {
  const { request, geometry } = build(lineSpec());
  const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!;
  const rows = Array.from({ length: 10 }, (_, i) => ({ kind: 'value' as const, text: `Authored ${i}: 1,234.5`, series: true }));
  const card = layoutLabelCardContent({ record, theme: request.theme, locale: 'de',
    canvas: { x: 0, y: 0, w: 640, h: 500 }, occupied: [] }, { rows, accessibleText: 'Authored full reading' });
  expect(card.rows.at(-1)?.text).toBe('… 2 weitere Zeilen');
  expect(card.rows[0]?.text).toBe('Authored 0: 1,234.5');
});

// A long series name was cut to one line with "…" beside its value, so two series with the same start read alike.
it('wraps a long series name beside its value and prints it in full', () => {
  const { request, geometry } = build(lineSpec());
  const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!;
  const label = 'Orders from returning customers in the first week after the campaign:';
  const card = layoutLabelCardContent({ record, theme: request.theme, canvas: { x: 0, y: 0, w: 640, h: 500 }, occupied: [] },
    { rows: [{ kind: 'value', text: `${label} $38k`, label, value: '$38k', series: true }], accessibleText: label });
  const name = card.scene.find(node => node.t === 'text' && node.lines.length > 1);
  expect(name?.t === 'text' && name.lines.join(' ')).toBe(label);
  expect(card.rect.w).toBeLessThanOrEqual(320);
});

// The longest name of one row and the longest value of another did not fit the card together, so rows that fit on their own wrapped.
it('keeps a row on one line when its own name and value fit the card', () => {
  const { request, geometry } = build(lineSpec());
  const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!;
  const rows = [['Repeat share of all orders:', '85.1% of orders'], ['Return rate, stores:', '1.02% of orders in stores']]
    .map(([label, value]) => ({ kind: 'value' as const, text: `${label} ${value}`, label, value, series: true }));
  const card = layoutLabelCardContent({ record, theme: request.theme, canvas: { x: 0, y: 0, w: 640, h: 500 }, occupied: [] },
    { rows, accessibleText: 'Both rows' });
  expect(card.scene.flatMap(node => node.t === 'text' ? [node.lines.length] : [])).toEqual([1, 1, 1, 1]);
});

// A value line had no card: a reader could not read the value a rounded or hidden label stands for, nor what a mean measures.
it('opens a value line card from its line and its label, and keeps it out of the data table', () => {
  const { request, geometry } = build({ type: 'line', data: { categories: ['2025-01', '2025-02', '2025-03', '2025-04'],
    series: [{ id: 'sales', label: 'Sales', values: [1, 2, 2, 3] }] }, annotations: [{ kind: 'valueLine', seriesId: 'sales', from: '2025-01', to: '2025-03' }],
  options: { size: { width: 640, height: 360 } } });
  const model = hoverModel(request, geometry);
  const nodes = geometry.scene.filter(node => node.owner.annotationId !== undefined).map(node => node.id);
  expect(nodes.length).toBe(2);
  for (const nodeId of nodes) {
    expect(labelCardContent(hoverTargets(model, request, { nodeId })[0]!).rows.map(row => row.text))
      // Default number rule: before "Average 1.7", "Value: 1.7" (a mean is a statistic set of one: three digits).
      .toEqual(['Average 1.67', 'Value: 1.67', 'Measure: Mean of Sales, Jan 2025 to Mar 2025']);
  }
  // The value reads in the line's own format and scale, never in the chart's unit ("$50" for a 50% line).
  const percent = build({ type: 'line', data: { categories: ['a', 'b'], series: [{ id: 'x', values: [1, 2] }, { id: 'y', values: [3, 2] }] },
    annotations: [{ kind: 'valueLine', value: 50, label: 'Half', format: '0%' }], options: { variant: 'stacked100-area', unit: '$', size: { width: 640, height: 360 } } });
  const half = hoverModel(percent.request, percent.geometry);
  const line = half.records.find(record => record.target.owner.annotationId !== undefined)!;
  expect(labelCardContent(line).rows.map(row => row.text)).toEqual([line.label, 'Value: 50%']);
  // A tolerance band's bounds read as the band prints them, unit included.
  const banded = build({ type: 'line', data: { categories: ['a', 'b'], series: [{ id: 'x', values: [18, 22] }] },
    annotations: [{ kind: 'valueLine', value: 20, label: 'Goal', tolerance: 5 }], options: { format: '1.0%', size: { width: 640, height: 360 } } });
  const goal = hoverModel(banded.request, banded.geometry).records.find(record => record.target.owner.annotationId !== undefined)!;
  expect(labelCardContent(goal).rows.map(row => row.text).at(-1)).toBe('Tolerance: 15.0% to 25.0%');
  expect(accessibleDataTable(model.records).rows.map(row => row.header)).toEqual(['Jan 2025', 'Feb 2025', 'Mar 2025', 'Apr 2025']);
});

// Small multiples compare one series across panels: hovering it in one panel faded the same series in the others.
it('keeps the pointed series at full ink in the other grid panels', () => {
  const panel = (id: string, offset: number) => ({ id, type: 'column', data: { categories: ['q1', 'q2'],
    series: [{ id: 'north', label: 'North', values: [1 + offset, 2] }, { id: 'south', label: 'South', values: [3, 4 + offset] }] } });
  const { request, geometry } = build({ type: 'grid', data: { panels: [panel('a', 0), panel('b', 1)] }, options: { size: { width: 800, height: 400 } } });
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  const at = (panelId: string, seriesId: string, categoryId = 'q1') => records.find(record => record.target.panel === panelId
    && record.target.owner.seriesId === seriesId && record.target.owner.categoryId === categoryId)!;
  const scene = highlightScene(geometry.scene, records, [at('a', 'north'), at('a', 'south')], request.theme);
  const opacity = (record: ReturnType<typeof at>) => scene.find(node => node.id === record.nodeIds[0])!.opacity;
  expect(opacity(at('b', 'north'))).toBeUndefined();
  expect(opacity(at('b', 'north', 'q2'))).toBeUndefined();
  expect(opacity(at('b', 'south'))).toBeLessThan(1);
  expect(scene.filter(node => node.part === 'interaction-outline' && node.id.includes(at('b', 'north').nodeIds[0]!))).toEqual([]);
  // A value inside the twin keeps the ink of its own full-strength bar, not of the faded bar with the same ids in panel a.
  const stacked = build({ type: 'grid', data: { panels: [panel('a', 0), panel('b', 1)].map(entry => ({ ...entry, options: { variant: 'stacked' } })) },
    options: { size: { width: 800, height: 400 } } });
  const stackedRecords = interactionRecords({ request: stacked.request, geometry: stacked.geometry, scope: stacked.request.scope, claims: [] });
  const pointed = stackedRecords.filter(record => record.target.panel === 'a' && record.target.owner.categoryId === 'q1');
  const lit = highlightScene(stacked.geometry.scene, stackedRecords, pointed, stacked.request.theme);
  const inks = (nodes: readonly typeof lit[number][]) => nodes.filter(node => node.t === 'text' && node.origin?.panels.includes('b')
    && node.owner.seriesId === 'north' && 'token' in node.ink && node.ink.theme?.kind === 'contrast-ink').map(node => JSON.stringify((node as { ink: unknown }).ink));
  expect(inks(stacked.geometry.scene).length).toBeGreaterThan(0);
  expect(inks(lit)).toEqual(inks(stacked.geometry.scene));
});

// A German band printed "85 to 95" on the chart while its card said "85 bis 95": two languages in one exhibit.
it('prints a tolerance band in the chart language, as its card reads it', () => {
  const { request, geometry } = build({ type: 'line', data: { categories: ['a', 'b'], series: [{ id: 'x', values: [18, 22] }] },
    annotations: [{ kind: 'valueLine', value: 20, label: 'Goal', tolerance: 5 }], options: { locale: { language: 'de-DE' }, size: { width: 640, height: 360 } } });
  const goal = hoverModel(request, geometry).records.find(record => record.target.owner.annotationId !== undefined)!;
  const band = geometry.scene.find(node => node.t === 'text' && node.id.includes('tolerance')) as { text?: string; lines?: string[] } | undefined;
  expect(labelCardContent(goal).rows.map(row => row.text).at(-1)).toBe('Toleranz: 15 bis 25');
  expect(band?.lines?.join(' ') ?? band?.text).toBe('15 bis 25');
});

// A caller's tolerance wording must reach the drawn band and its hover card on a waterfall too.
it('uses a German tolerance string override on the waterfall band and card', () => {
  const request = resolvePublicRequest({ type: 'waterfall', data: { items: [
    { id: 'start', type: 'total', label: 'Start', value: 18 },
    { id: 'gain', type: 'delta', label: 'Gain', value: 4 },
    { id: 'end', type: 'total', label: 'End', value: 22 },
  ] }, annotations: [{ kind: 'valueLine', value: 20, label: 'Goal', tolerance: 5 }],
  options: { locale: { language: 'de-DE' }, strings: { valueLineRange: 'von {v1} bis {v2}' }, size: { width: 640, height: 360 } } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const goal = hoverModel(request, geometry).records.find(record => record.target.owner.annotationId !== undefined)!;
  const band = geometry.scene.find(node => node.t === 'text' && node.id.includes('tolerance'));
  expect(band?.t === 'text' && band.lines.join(' ')).toBe('von 15 bis 25');
  expect(labelCardContent(goal).rows.map(row => row.text).at(-1)).toBe('Toleranz: von 15 bis 25');
  expect(renderSvg(geometry, request.theme)).toBe(renderSvg(requireGeometry(layoutResolvedRequest(request)), request.theme));
});

// The card of a waterfall total read "Total · 22 · Start: 0 · End: 22": a bar from zero to its value repeated the value twice.
it('prints no Start and End on a waterfall total, and keeps them on a step', () => {
  const rows = (data: object) => {
    const { request, geometry } = build({ type: 'waterfall', data, options: { size: { width: 640, height: 360 } } });
    return interactionRecords({ request, geometry, scope: request.scope, claims: [] }).map(record => labelCardContent(record).rows.map(row => row.text));
  };
  const items = [{ id: 'open', label: 'Open', type: 'total', value: 18 }, { id: 'gain', label: 'Gain', value: 4 }, { id: 'close', label: 'Close', type: 'total' }];
  expect(rows({ items })).toEqual([['Open', '18'], ['Gain', '+4', 'Start: 18', 'End: 22'], ['Close', '22']]);
  const cased = rows({ cases: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    items: [{ id: 'open', label: 'Open', type: 'total', values: [18, 20] }, { id: 'gain', label: 'Gain', values: [4, 5] }, { id: 'close', label: 'Close', type: 'total' }] });
  expect(cased.filter(card => card[0]!.startsWith('Open') || card[0]!.startsWith('Close')).every(card => card.length === 2)).toBe(true);
  expect(cased.filter(card => card[0]!.startsWith('Gain')).every(card => card.some(text => text.startsWith('Start:')))).toBe(true);
});

// Above 5,000 points the dots draw as one path per colour, and hovering a dot left the other group at full ink.
it('dims the dense paths of the other groups when a dot of a dense scatter is hovered', () => {
  const points = Array.from({ length: 5002 }, (_, i) => ({ id: `p${i}`, x: i % 97, y: (i * 7) % 89, group: i % 2 ? 'Trial' : 'Paid' }));
  const { request, geometry } = build({ type: 'scatter', data: { points }, options: { size: { width: 640, height: 360 } } });
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  const paid = records.find(record => record.target.owner.pointId === 'p0')!;
  const trial = records.find(record => record.target.owner.pointId === 'p1')!;
  expect(paid.nodeIds[0]).not.toBe(trial.nodeIds[0]);
  const scene = highlightScene(geometry.scene, records, [paid], request.theme);
  expect(scene.find(node => node.id === trial.nodeIds[0])!.opacity).toBeLessThan(1);
  expect(scene.find(node => node.id === paid.nodeIds[0])!.opacity).toBeUndefined();
});

// A column category with no value in any series had no record, so its empty slot opened no card.
it('opens a card with a dash on an empty column slot', () => {
  const { request, geometry } = build({ type: 'column', data: { categories: ['a', 'b', 'c'].map(id => ({ id, label: id.toUpperCase() })),
    series: [{ id: 's', label: 'S', values: [1, null, 3] }] }, options: { size: { width: 640, height: 360 } } });
  const model = hoverModel(request, geometry);
  const tick = geometry.axes.find(axis => axis.axis === 'x')!.ticks.find(entry => entry.at === 'b')!;
  const hit = hoverTargets(model, request, { point: { x: tick.pos, y: 300 } });
  expect(labelCardContent(hit[0]!).rows.map(row => row.text)).toEqual(['B', 'S: –']);
});

// A metric stack opened a card only on a mark, so the card went away between two bars.
it('opens the card of the nearest category between two bars of a metric stack', () => {
  const fixture = getFixtures('grid').find(candidate => candidate.id === 'metric-stack-volume')!;
  const { request, geometry } = build({ type: 'grid', data: fixture.data, options: fixture.options });
  const model = hoverModel(request, geometry);
  const [first, second] = model.records;
  const bar = (id: string) => (geometry.scene.find(node => node.t === 'rect' && node.id === id) as { rect: { x: number; w: number } }).rect;
  const a = bar(first!.nodeIds[0]!), b = bar(second!.nodeIds[0]!);
  const plot = (geometry.derived as { metricStack: { panels: { plot: { y: number } }[] } }).metricStack.panels[0]!.plot;
  const at = (x: number) => hoverTargets(model, request, { point: { x, y: plot.y + 2 } }).map(record => record.id);
  const gap = b.x - a.x - a.w;
  expect(gap).toBeGreaterThan(1);
  expect(at(a.x + a.w + gap * 0.4)).toEqual([first!.id]);
  expect(at(a.x + a.w + gap * 0.6)).toEqual([second!.id]);
});

// The actual value of a bullet row was the only number on its card without a name.
it('names the actual value on a bullet card by its column', () => {
  const card = (options: object) => {
    const { request, geometry } = build({ type: 'bullet', data: { rows: [{ id: 'o', label: 'Orders', value: 7863, target: 8410 }] }, options: { size: { width: 640 }, ...options } });
    return labelCardContent(hoverModel(request, geometry).records[0]!).rows[1]!.text;
  };
  expect(card({})).toBe('Actual: 7,863');
  expect(card({ columnOverrides: { actual: { label: 'Shipped' } } })).toBe('Shipped: 7,863');
});

// The two halves of a split neutral answer read as two series, so the card listed the answer twice under internal ids.
it('lists the split neutral answer of a Likert chart once', () => {
  const { request, geometry } = build({ type: 'likert', data: { scale: [{ id: 'd', label: 'Disagree' }, { id: 'n', label: 'Neutral', role: 'neutral' }, { id: 'a', label: 'Agree' }],
    items: [{ id: 'q', label: 'Q', values: [100, 200, 300] }] }, options: { values: 'counts', size: { width: 720 } } });
  const model = hoverModel(request, geometry);
  const halves = model.records.filter(record => record.target.owner.seriesId?.startsWith('likert:n:'));
  expect(halves).toHaveLength(2);
  for (const nodeId of halves[0]!.nodeIds) {
    const hit = hoverTargets(model, request, { nodeId });
    expect(hit).toHaveLength(1);
    expect(labelCardContent(hit[0]!).rows.slice(0, 2).map(row => row.text)).toEqual(['Q / Neutral', 'Responses: 200']);
  }
});

// A host's extra facts must reach the card in their declared label, format and order, with no key dropped.
it('lists cell details in the card through detailFields, then the undeclared keys', () => {
  const { request, geometry } = build({ type: 'column', data: {
    categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }],
    series: [{ id: 'rev', label: 'Revenue', values: [{ number: 42, details: { owner: 'North team', deals: 1234, winRate: 31.5, date: null } }, 38] }],
  }, options: { unit: 'EUR m', size: { width: 640, height: 360 },
    detailFields: [{ key: 'deals', label: 'Deals', format: '1,234' }, { key: 'winRate', label: 'Win rate', format: '0.0%' }] } });
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  const rows = (categoryId: string) => labelCardContent(records.find(record => record.target.owner.categoryId === categoryId)!).rows
    .filter(row => row.kind === 'field').map(row => row.text);
  expect(rows('q1')).toEqual(['Deals: 1,234', 'Win rate: 31.5%', 'owner: North team', 'date: –']);
  expect(rows('q2')).toEqual([]);
});

// A stacked column's card sat over the next column, so the reader lost the value the card was comparing against.
it('seats a column card clear of the filled columns of the other categories', () => {
  const { request, geometry } = build({ type: 'column', data: { categories: ['q1', 'q2', 'q3', 'q4'].map(id => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'a', label: 'A', values: [45, 48, 51, 55] }, { id: 'b', label: 'B', values: [30, 29, 27, 26] }, { id: 'c', label: 'C', values: [12, 14, 15, 17] }] },
  options: { variant: 'stacked', size: { width: 760, height: 520 } } });
  const model = hoverModel(request, geometry);
  const hit = model.records.find(record => record.target.owner.categoryId === 'q3' && record.target.owner.seriesId === 'a')!;
  // The viewport reaches 40 px past the chart on every side, as on a page with margins.
  const viewport = { scale: 1, origin: { x: 0, y: 0 }, boundary: { x: -40, y: -40, w: 840, h: 600 } };
  const view = hoverView(model, request, geometry, [hit.id], { card: true, highlight: false, keyboard: false }, { viewport });
  const { rect } = view.card!;
  const covered = view.cardInput!.occupied.filter(item => item.kind === 'mark' && item.filled !== false
    && item.rect.x < rect.x + rect.w && rect.x < item.rect.x + item.rect.w && item.rect.y < rect.y + rect.h && rect.y < item.rect.y + item.rect.h);
  expect(covered).toEqual([]);
});

// The card seat beside the mark won before cost was compared when it covered only text, so the card hid other series' end labels and values.
it('seats a card clear of the chart text when the chart has a clear seat', () => {
  const fixture = getFixtures('slope').find(candidate => candidate.id === 'market-share-shift')!;
  const { request, geometry } = build({ type: 'slope', data: fixture.data, options: fixture.options, annotations: fixture.annotations });
  const model = hoverModel(request, geometry);
  const { owner } = fixture.hover!;
  const hit = model.records.find(record => record.target.owner.seriesId === owner.seriesId && record.target.owner.categoryId === owner.categoryId)!;
  const view = hoverView(model, request, geometry, [hit.id], { card: true, highlight: false, keyboard: false });
  const { rect } = view.card!;
  const covered = view.cardInput!.occupied.filter(item => item.kind !== 'mark' && Math.min(item.rect.w, item.rect.h) > 2
    && item.rect.x < rect.x + rect.w && rect.x < item.rect.x + item.rect.w && item.rect.y < rect.y + rect.h && rect.y < item.rect.y + item.rect.h);
  expect(covered).toEqual([]);
  expect(rect.x).toBeGreaterThanOrEqual(8);
  expect(rect.x + rect.w).toBeLessThanOrEqual(geometry.size.width - 8);
});

// A tall card on a rising stacked column chart found no seat clear of all text near the bar, so it sat in the chart's far corner, hundreds of px from the bar.
it('seats a tall card next to its column', () => {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const { request, geometry } = build({ type: 'column', data: { categories: months.map(id => ({ id, label: id.toUpperCase() })),
    series: months.map((_, layer) => ({ id: `layer${layer}`, label: `Layer ${layer + 1}`,
      values: months.map((__, column) => column < layer ? null : 300 + 40 * layer + 25 * (column - layer)) })) },
  options: { variant: 'stacked', size: { width: 560, height: 280 } } });
  const model = hoverModel(request, geometry);
  // The viewport reaches far past the chart, as on a long page.
  const boundary = { x: -152, y: -436, w: 1424, h: 884 };
  months.forEach(month => {
    const base = model.records.find(record => record.target.owner.categoryId === month && record.anchor)!;
    const anchor = base.anchor as { x: number; y: number; w: number; h: number };
    const pointer = { x: anchor.x + anchor.w / 2, y: anchor.y + anchor.h / 2 };
    const ids = hoverTargets(model, request, { point: pointer }, false).map(record => record.id);
    const view = hoverView(model, request, geometry, ids, { card: true, highlight: false, keyboard: false },
      { viewport: { scale: 1, origin: { x: 0, y: 0 }, boundary, pointer } });
    const { rect } = view.card!;
    expect(boxGap(rect, anchor)).toBeLessThanOrEqual(48);
    expect(pointer.x >= rect.x && pointer.x <= rect.x + rect.w && pointer.y >= rect.y && pointer.y <= rect.y + rect.h).toBe(false);
    const own = view.cardInput!.occupied.filter(item => item.kind !== 'mark' && item.owner.categoryId === month && item.owner.seriesId === undefined
      && item.rect.x < rect.x + rect.w && rect.x < item.rect.x + item.rect.w && item.rect.y < rect.y + rect.h && rect.y < item.rect.y + item.rect.h);
    expect(own).toEqual([]);
  });
});

const revenue = { categories: [['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma'], ['d', 'Delta']].map(([id, label]) => ({ id, label })),
  series: [{ id: 'rev', label: 'Revenue', format: '$1.2', values: [4, 12, 43, 78] }] };
const deltaRecord = (options: object) => {
  const { request, geometry } = build({ type: 'column', data: revenue, options: { size: { width: 480 }, ...options } });
  return interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(record => record.target.owner.categoryId === 'd')!;
};

// The card formatted a value through its series format without the series' other values, so a stacked part whose label the chart hides (it draws the total 78) read another text than its label.
it('prints the text a hidden stacked part label carries in its card', () => {
  expect(labelCardContent(deltaRecord({ variant: 'stacked' })).rows.map(row => row.text)).toContain('Revenue: $78.0');
});

// With labels off a value had no shown text, so its card formatted it again and printed another number than its label would.
it('gives a value with labels off the text its label would print', () => {
  const record = deltaRecord({ labels: false });
  expect(record.value.displayed).toBe('$78.0');
  expect(labelCardContent(record).rows.map(row => row.text)).toContain('Revenue: $78.0');
});

// An ignored secondary-axis setting hid the prior-year comparison on a line chart with one scale.
it('shows the prior-year comparison on a line chart with an ignored secondary axis', () => {
  const { request, geometry } = build({ type: 'line', data: {
    categories: ['Jan', 'Feb', 'Mar'],
    series: [
      { id: 'ac', label: 'Actual', scenario: 'AC', values: [100, 120, 150] },
      { id: 'py', label: 'Prior year', scenario: 'PY', axis: 'secondary', values: [80, 100, 120] },
    ],
  } });
  const january = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
    .find(record => record.categoryLabel === 'Jan' && record.target.owner.seriesId === 'ac')!;
  expect(january.comparisons[0]).toMatchObject({ delta: { raw: 20 }, percent: { raw: 25 } });
  expect(labelCardContent(january).rows.find(row => row.kind === 'comparison')?.text).toBe('vs Prior year: +20 (+25%)');
});

// Scenario codes hid reference series names, and KPI hover rows added a second comparison prefix.
it('uses a reference series label and prints each KPI comparison label once', () => {
  const cardRows = (spec: object) => {
    const { request, geometry } = build(spec);
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
      .find(record => record.comparisons.length > 0)!;
    return withChartFormats(request.options, () => labelCardContent(record, request.locale?.language).rows.map(row => row.text));
  };
  const dumbbell = (reference: { label?: string }) => ({ type: 'dot', data: {
    categories: [{ id: 'north', label: 'North' }],
    series: [{ id: 'ac', label: 'Actual', scenario: 'AC', values: [27.9] },
      { id: 'pl', scenario: 'PL', values: [25], ...reference }],
  }, options: { variant: 'dumbbell', unit: '%' } });

  expect.soft(cardRows(dumbbell({ label: 'Plan' }))).toEqual(['North', 'Actual: 27.9%', 'vs Plan: +2.9pp (+12%)']);
  expect(cardRows(dumbbell({}))).toEqual(['North', 'Actual: 27.9%', 'vs PL: +2.9pp (+12%)']);
  expect(cardRows(dumbbell({ label: '' }))).toEqual(['North', 'Actual: 27.9%', 'vs PL: +2.9pp (+12%)']);

  const orders = { label: 'Orders', value: 120 };
  const compare = [{ vs: 100, label: 'YoY' }, { vs: 110, label: 'vs Plan' }];
  const german = { locale: { language: 'de' } };
  expect.soft(cardRows({ type: 'kpi', data: { ...orders, compare } }))
    .toEqual(['Orders', '120', 'YoY: +20 (+20.0%)', 'vs Plan: +10 (+9.1%)']);
  expect.soft(cardRows({ type: 'kpi', data: { ...orders, delta: { vs: 100 } } }))
    .toEqual(['Orders', '120', 'vs 100: +20 (+20%)']);
  expect.soft(cardRows({ type: 'kpi', data: { ...orders, compare: [{ vs: 100, label: 'ggü. Vorjahr' }] }, options: german }))
    .toEqual(['Orders', '120', 'ggü. Vorjahr: +20 (+20%)']);

  const scenarioDelta = { type: 'kpi', data: { ...orders, delta: { vs: 100, scenario: 'PY', mode: 'both' } } };
  expect.soft(cardRows(scenarioDelta))
    .toEqual(['Orders', '120', 'vs PY: +20 (+20%)']);
  expect(cardRows({ ...scenarioDelta, options: german })).toEqual(['Orders', '120', 'ggü. PY: +20 (+20%)']);
});

// The card formatted a drawn change again, so a change labelled −4% read −4.0%.
it('prints a drawn KPI change as the chart prints it', () => {
  const fixture = structuredClone(getFixtures('kpi').find(item => item.id === 'text-comparisons')!);
  const { request, geometry } = build({ type: 'kpi', data: fixture.data, options: fixture.options ?? {} });
  const rows = labelCardContent(interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!).rows.map(row => row.text);
  // Default number rule: before "−4%". A change prints two digits, so the chart prints −4.0% beside +9.1%.
  expect(rows.some(text => text.includes('−4.0%'))).toBe(true);
  expect(rows.some(text => text.includes('−4.00%'))).toBe(false);
});

// A value without a shown text printed its source digits in the card, not through its format: a scatter point read $48,250, a dropped share label 2.46%.
it('prints a value without a shown text through its format', () => {
  const scatter = build({ type: 'scatter', options: { format: '$0.0k' }, data: { points: [
    { id: 'a', label: 'Store A', x: 1200, y: 48250 }, { id: 'b', label: 'Store B', x: 2400, y: 61900 }] } });
  const point = interactionRecords({ request: scatter.request, geometry: scatter.geometry, scope: scatter.request.scope, claims: [] })
    .find(record => record.target.owner.pointId === 'a')!;
  expect(labelCardContent(point).rows.find(row => row.kind === 'value')?.value).toBe('$48.3k');
  const shares = build({ type: 'column', options: { variant: 'stacked100', sharesOfOneWhole: true, size: { width: 420, height: 260 } }, data: {
    categories: [{ id: 'q1', label: 'Q1' }],
    series: [['a', 2.46], ['b', 47.54], ['c', 50]].map(([id, pct]) => ({ id, label: String(id).toUpperCase(), values: [{ pct }] })) } });
  // The solver drops the label of the 2.46 % sliver, so its share has no shown text.
  expect(shares.geometry.labels.find(label => label.id === 'segment:a:q1')?.hidden).toBeDefined();
  const sliver = interactionRecords({ request: shares.request, geometry: shares.geometry, scope: shares.request.scope, claims: [] })
    .find(record => record.target.owner.seriesId === 'a')!;
  expect(labelCardContent(sliver, undefined, { hundredPercent: true }).rows.find(row => row.kind === 'share')?.value).toBe('2%');
});

// A label that joins a currency sign before its bound ("$<0.01") counted as the value's shown text, so the card printed the bound in place of the value.
it('prints the value, not a bound behind a currency sign, in the card', () => {
  const line = build({ type: 'line', options: { unit: '$', labels: { point: true }, size: { width: 640, height: 360 } }, data: {
    categories: ['q1', 'q2', 'q3'].map(id => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'a', label: 'Alpha', values: [0.26, 0.0371, 0.0000012] }] } });
  const last = interactionRecords({ request: line.request, geometry: line.geometry, scope: line.request.scope, claims: [] })
    .find(record => record.target.owner.categoryId === 'q3')!;
  expect(labelCardContent(last).rows.find(row => row.kind === 'value')?.value).toBe('$0.0000012');
  const variance = build({ type: 'variance', options: { variant: 'relative', variance: { of: 'total', vs: 'py' }, unit: '$m' }, data: {
    categories: [{ id: 'na', label: 'North' }, { id: 'emea', label: 'EMEA' }],
    series: [{ id: 'ac', label: 'Actual', values: [61, 0.02] },
      { id: 'py', label: 'Prior year', role: 'reference', scenario: 'PY', values: [74, -0.02] }] } });
  const emea = interactionRecords({ request: variance.request, geometry: variance.geometry, scope: variance.request.scope, claims: [] })
    .find(record => record.target.owner.categoryId === 'emea')!;
  expect(labelCardContent(emea).rows.find(row => row.kind === 'comparison')?.text).toMatch(/^vs Prior year: \+\$0\.04m \(/);
});

// A plan series without role 'reference' was added to the actual: 20 against a plan of 22 printed +20.
it.each(['absolute', 'relative', 'integrated'])('leaves the compared series out of the total of an %s variance, on the chart and in the card', (variant) => {
  const draw = (role?: 'reference') => {
    const { request, geometry } = build({ type: 'variance', options: { variant, variance: { vs: 'pl' }, size: { width: 640, height: 360 } }, data: {
      categories: ['2021', '2022'],
      series: [{ id: 'own', label: 'Own', values: [15, 14] }, { id: 'partner', label: 'Partner', values: [5, 10] },
        { id: 'pl', label: 'Plan', values: [22, 23], ...(role && { role }) }] } });
    return { scene: geometry.scene, warnings: geometry.warnings, delta: (geometry as any).derived.deltaAbs,
      records: interactionRecords({ request, geometry, scope: request.scope, claims: [] }) };
  };
  expect(draw().delta).toEqual({ 2021: -2, 2022: 1 });
  expect(draw()).toEqual(draw('reference'));
});

// A value its label prints as the example's zero (0.04 under '0.0%') printed that zero in its card too, so no surface stated the value.
it('keeps the digits of a value its label prints as zero in the value, change and cell rows of its card', () => {
  const rows = (spec: object, raw: number) => {
    const { request, geometry } = build(spec);
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(item => item.value.raw === raw)!;
    // The hover engine formats the card under the chart's formats.
    return { label: record.value.displayed, card: withChartFormats(request.options, () => labelCardContent(record).rows.map(row => row.value ?? row.text)) };
  };
  const column = rows({ type: 'column', options: { format: '0.0%' }, data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    series: [{ id: 's', label: 'S', values: [0.04, 2] }] } }, 0.04);
  expect([column.label, column.card[1]]).toEqual(['0.0%', '0.04%']);
  const kpi = rows({ type: 'kpi', data: { label: 'Rate', value: 0.04, delta: { vs: 0.02, scenario: 'PY', mode: 'both' }, format: '0.0%' } }, 0.04);
  expect(kpi.card).toEqual(expect.arrayContaining(['0.04%', '+0.02pp (+100%)']));
  const table = rows({ type: 'table', data: { columns: [{ id: 'label', kind: 'rowLabel', label: 'Item' }, { id: 'a', kind: 'value', label: 'Actual' }],
    rows: [{ id: 'r1', label: 'Row 1', cells: { a: { v: 4, format: '$1.2M' } } }, { id: 'r2', label: 'Row 2', cells: { a: 12 } }] } }, 4);
  // Default number rule: before "$4.0" (the card prints the value as a set of one).
  expect([table.label, table.card[1]]).toEqual(['$0.0M', '$4']);
});

// The card dropped the unit where the shown text carries a scale word: "41.2k" beside "$0.0000031", "0.43M" for a count.
it('keeps the unit of a value in its card beside a shown text with a scale word', () => {
  const cards = (spec: object) => {
    const { request, geometry } = build(spec);
    return interactionRecords({ request, geometry, scope: request.scope, claims: [] })
      .map(record => withChartFormats(request.options, () => labelCardContent(record).rows[1]?.value));
  };
  const line = cards({ type: 'line', options: { unit: '$', size: { width: 640, height: 360 } }, data: { categories: ['q1', 'q2', 'q3', 'q4'].map(id => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'revenue', label: 'Revenue', values: [41200, 33800, 9800, 0.0000031] }] } });
  expect(line).toEqual(['$41.2k', '$33.8k', '$9.8k', '$0.0000031']);
  const code = cards({ type: 'column', options: { unit: 'EUR', size: { width: 640, height: 360 } }, data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    series: [{ id: 's', label: 'Revenue', values: [7800000, 410000] }] } });
  expect(code).toEqual(['7.8M EUR', '410k EUR']);
});

// A unit that looks like a scale word was joined a second time: 57 in the unit "k" printed "57kk" in its card.
it('does not join a unit to a shown text that already ends in it', () => {
  const { request, geometry } = build({ type: 'line', options: { unit: 'k', size: { width: 640, height: 360 } }, data: { categories: ['a', 'b'].map(id => ({ id, label: id.toUpperCase() })),
    series: [{ id: 'orders', label: 'Orders', values: [41, 57] }] } });
  const cards = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
    .map(record => withChartFormats(request.options, () => labelCardContent(record).rows[1]?.value));
  expect(cards).toEqual(['41k', '57k']);
});

// A card share that the chart does not draw printed "40%" beside drawn shares such as "12.346%": its example "12.344%" read as a thousands group with no decimals.
it('prints a card share at the three decimals the chart draws', () => {
  const { request, geometry } = build({ type: 'column', data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    series: [{ id: 's1', label: 'S1', values: [123456, 401234] }, { id: 's2', label: 'S2', values: [876544, 598766] }] },
    options: { variant: 'stacked', shareLabels: { format: '0.000%', only: ['a'] }, size: { width: 720, height: 360 } } });
  const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] })
    .find(entry => entry.target.owner.seriesId === 's1' && entry.target.owner.categoryId === 'b')!;
  expect(labelCardContent(record).rows.map(row => row.text)).toContain('Share: 40.123% of 1,000,000');
});

// A percent unit on a 100% stack of counts put the share's unit on the count ("191 % of group") and dropped the share the segment prints.
// Parts already given as shares must keep printing once, with their unit.
it('prints the segment share on a 100% stack of counts whose unit is a percent, and shares once as given', () => {
  const card = (yes: number[], no: number[], unit: string) => {
    const { request, geometry } = build({ type: 'column', data: { categories: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }],
      series: [{ id: 'yes', label: 'Yes', values: yes }, { id: 'no', label: 'No', values: no }] },
    options: { variant: 'stacked100', unit, size: { width: 640, height: 360 } } });
    const record = hoverModel(request, geometry).records.find(entry => entry.target.owner.categoryId === 'n' && entry.target.owner.seriesId === 'yes')!;
    expect(geometry.labels.some(label => !label.hidden && label.text === '44%')).toBe(true);
    return labelCardContent(record, undefined, { hundredPercent: true }).rows.map(row => row.text);
  };
  expect(card([191, 120], [243, 80], '% of group')).toEqual(['North', 'Yes: 191', 'Share: 44%']);
  expect(card([44, 60], [56, 40], '%')).toEqual(['North', 'Yes: 44%']);
});

// A percent unit names the drawn shares, but 100 answers read "Responses: 100%".
it('prints a count of answers without the percent unit of its share', () => {
  const card = (spec: object) => {
    const { request, geometry } = build(spec);
    return labelCardContent(interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!).rows.map(row => row.text);
  };
  const likert = (unit: string) => card({ type: 'likert', data: { scale: [{ id: 'no', label: 'No' }, { id: 'maybe', label: 'Maybe', role: 'neutral' }, { id: 'yes', label: 'Yes' }],
    items: [{ id: 'q', label: 'Q', values: [100, 100, 300] }] }, options: { values: 'counts', unit, size: { width: 640, height: 360 } } });
  expect(likert('%')).toContain('Responses: 100');
  expect(likert('people')).toContain('Responses: 100 people');
});

// A sparkline card printed "Position: 4" under the label of the point, a row a reader could not place.
it('prints no position row on a labelled sparkline point, keeps it without labels, and keeps one record per repeated label', () => {
  const cards = (data: object) => {
    const { request, geometry } = build({ type: 'sparkline', data, options: { format: '1,234' } });
    return interactionRecords({ request, geometry, scope: request.scope, claims: [] }).map(record => ({ id: record.id, ...labelCardContent(record) }));
  };
  const labelled = cards({ values: [12, 15, 18], labels: ['1 Jan', '1 Jan', '3 Jan'] });
  expect(labelled.map(card => card.rows.map(row => row.text))).toEqual([['1 Jan', '12'], ['1 Jan', '15'], ['3 Jan', '18']]);
  expect(labelled.map(card => card.accessibleText).join(' ')).not.toContain('Position');
  expect(new Set(labelled.map(card => card.id)).size).toBe(3);
  expect(cards({ values: [12, 15, 18] })[1]!.rows.map(row => row.text)).toEqual(['p2', '15', 'Position: 2']);
});

// A metric stack card printed "Category state: mature" on every ordinary category, a term a business reader does not know.
it('prints no state row on a metric stack category in the default state, and keeps it on a running period', () => {
  const { request, geometry } = build({ type: 'grid', data: {
    categories: [{ id: 'jan', label: 'Jan' }, { id: 'feb', label: 'Feb' }, { id: 'mar', label: 'Mar', partial: true }],
    measures: [{ id: 'orders', label: 'Orders', values: [40, 44, 12] }, { id: 'returns', label: 'Returns', values: [4, 5, 1] }],
    panels: [{ id: 'volume', type: 'column', title: 'Orders', unit: 'orders', measure: { sum: ['orders'] }, readout: 'change' },
      { id: 'back', type: 'column', title: 'Returns', unit: 'returns', measure: { sum: ['returns'] }, readout: 'change' }],
    windows: { base: { from: 'jan', to: 'jan', label: 'Jan' }, compare: { from: 'feb', to: 'feb', label: 'Feb' } },
  }, options: { stack: {}, size: { width: 640 } } });
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).filter(record => record.seriesLabel === 'Orders');
  const cards = records.map(record => labelCardContent(record));
  expect(cards.slice(0, 2).map(card => card.rows.filter(row => row.kind === 'field'))).toEqual([[], []]);
  expect(cards.slice(0, 2).map(card => card.accessibleText).join(' ')).not.toContain('state');
  expect(cards[2]!.rows.filter(row => row.kind === 'field').map(row => row.text)).toEqual(['Category state: partial']);
});

// A card printed a bare "800 cases per month" or "18" with no name, so the reader could not tell which metric the number was.
// A unit phrase in front of the number took the place of the series name, which the key prints.
it('names the number on every card by its series, panel or sparkline name, with the unit as the spec writes it', () => {
  const cards = (spec: object) => {
    const { request, geometry } = build(spec);
    return interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  };
  const texts = (record: Parameters<typeof labelCardContent>[0]) => labelCardContent(record).rows.slice(0, 2).map(row => row.text);
  const stack = cards({ type: 'grid', data: {
    categories: ['Jan', 'Feb', 'Mar', 'Apr'].map(label => ({ id: label.toLowerCase(), label })),
    measures: [{ id: 'started', label: 'Started', values: [800, 1000, 1100, 900] }, { id: 'finished', label: 'Finished', values: [160, 170, 121, 150] }],
    panels: [{ id: 'volume', type: 'column', title: 'Started', unit: 'cases per month', measure: { sum: ['started'] }, readout: 'change' },
      { id: 'rate', type: 'line', title: 'Completion', unit: '% of started cases', measure: { numerator: ['finished'], denominator: 'started' }, readout: 'change' }],
    windows: { base: { from: 'jan', to: 'feb', label: 'Jan–Feb' }, compare: { from: 'mar', to: 'apr', label: 'Mar–Apr' } },
  }, options: { stack: {}, size: { width: 640 } } });
  expect(texts(stack.find(record => record.label === 'Started / Jan')!)).toEqual(['Jan', 'Started: 800 cases per month']);
  expect(texts(stack.find(record => record.label === 'Completion / Jan')!)).toEqual(['Jan', 'Completion: 20.0 % of started cases']);
  const spark = cards({ type: 'sparkline', data: { label: 'LTV at M6', values: [182, 196, 189], labels: ['Jan 2026', 'Feb 2026', 'Mar 2026'] }, options: { format: '$1,234' } });
  expect(texts(spark[1]!)).toEqual(['Feb 2026', 'LTV at M6: $196']);
  const line = cards({ type: 'line', data: { categories: ['Jan 26', 'Feb 26'], series: [
    { id: 'north', label: 'North', values: [65.8, 67.2] }, { id: 'south', label: 'South', values: [52.4, 51.9] }] }, options: { format: '1.1' } })
    .filter(record => record.categoryLabel === 'Jan 26');
  expect(texts(line[0]!)).toEqual(['Jan 26', 'North: 65.8']);
  expect(sharedLabelCardContent(line).rows.map(row => [row.label, row.value ?? row.text])).toEqual([[undefined, 'Jan 26'], ['North:', '65.8'], ['South:', '52.4']]);
  const margin = cards({ type: 'column', data: { categories: ['Q1'], series: [{ id: 'margin', label: 'Margin', values: [12.5] }] }, options: { unit: '%' } });
  expect(texts(margin[0]!)).toEqual(['Q1', 'Margin: 12.5%']);
});

// The card of a trend cell read "Unavailable (no observation)" over a drawn line.
it('reads a sparkline cell as the first and last value of its line, and as missing only without one', () => {
  const { request, geometry } = build({ type: 'table', data: {
    columns: [{ id: 'name', kind: 'rowLabel', label: 'Region' }, ...['q1', 'q2', 'q3'].map(id => ({ id, kind: 'value', label: id, format: '$1.2k' })),
      { id: 'trend', kind: 'encoding', label: 'Trend', encoding: { type: 'sparkline', kind: 'line', sourceColumns: ['q1', 'q2', 'q3'] } }],
    rows: [{ id: 'north', label: 'North', cells: { q1: 1200, q2: 900, q3: 1500 } }, { id: 'south', label: 'South', cells: { q1: null, q2: 800, q3: { value: null, state: 'suppressed' } } },
      { id: 'east', label: 'East', cells: {} }],
  }, options: { size: { width: 720 } } });
  const trend = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).filter(record => record.target.owner.colId === 'trend');
  expect(trend.map(record => labelCardContent(record).rows[1]!.text)).toEqual(['$1.2k → $1.5k', '$0.8k', '–']);
});

// A German card read "low" and "high" beside a key that says "Spanne, niedrig bis hoch".
it('names the ends of a range in the chart language', () => {
  const { request, geometry } = build({ type: 'column', data: { categories: ['Q1'], series: [{ id: 'r', label: 'Umsatz', values: [{ number: 96, range: { low: 89, high: 104, mid: 96 } }] }] },
    options: { locale: { language: 'de' }, size: { width: 640, height: 360 } } });
  const [record] = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  expect(record!.fields.map(field => field.label)).toEqual(['Niedrig', 'Hoch', 'Mittelwert']);
});

// The card of a price-volume-mix total was headed "prior" or "current" beside an axis that names the period.
it('titles the card of a price-volume-mix total as its bar', () => {
  const titles = (data: object, options: object = {}) => {
    const { request, geometry } = build({ type: 'pvm', data: { quantityUnit: 'units', items: [{ id: 'a', prior: { qty: 100, revenue: 1000 }, current: { qty: 120, revenue: 1500 } }, { id: 'b', prior: { qty: 50, revenue: 800 }, current: { qty: 60, revenue: 900 } }], ...data }, options: { size: { width: 640, height: 360 }, ...options } });
    const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
    return [records[0]!, records.at(-1)!].map(record => labelCardContent(record).rows[0]!.text);
  };
  expect(titles({ priorLabel: 'FY24', currentLabel: 'FY25' })).toEqual(['FY24', 'FY25']);
  expect(titles({}, { locale: { language: 'de' } })).toEqual(['Vorher', 'Aktuell']);
});

// A scatter card read "150, x: 1,200, y: 150, size: 80" beside titled axes: no measure had a name, and y stood twice.
it('names the numbers of a scatter card by the axis titles and the size key, and prints y once', () => {
  const rows = (options: object) => {
    const { request, geometry } = build({ type: 'scatter', data: { points: [{ id: 'n', label: 'North', x: 1200, y: 150, size: 80 }, { id: 's', label: 'South', x: 900, y: 90, size: 40 }] },
      options: { size: { width: 640, height: 400 }, ...options } });
    return labelCardContent(interactionRecords({ request, geometry, scope: request.scope, claims: [] })[0]!).rows.map(row => row.text);
  };
  expect(rows({ axisTitles: { x: 'Spend', y: 'Orders' }, sizeLegend: { label: 'Stores' } })).toEqual(['North', 'Spend: 1,200', 'Orders: 150', 'Stores: 80']);
  expect(rows({})).toEqual(['North', 'x: 1,200', 'y: 150', 'size: 80']);
});

describe('default card rows', () => {
  const card = (spec: object, category?: string, series?: string) => {
    const { request, geometry } = build(spec);
    const model = hoverModel(request, geometry);
    const hit = model.records.find(record => (category === undefined || record.target.owner.categoryId === category)
      && (series === undefined || record.target.owner.seriesId === series))!;
    const view = hoverView(model, request, geometry, hoverTargets(model, request, { nodeId: hit.nodeIds[0] }).map(record => record.id), { card: true, highlight: false });
    return view.card!.rows.map(row => [row.label ?? row.text, row.value, row.share, row.pointed].filter(cell => cell !== undefined));
  };
  const weeks = ['2026-09-07', '2026-09-14', '2026-09-21'];

  // The title printed the axis tick ("7", "Jan") or a week as one day, and a running week read as a closed one.
  it('titles the card with the period, its grain and its year, and a running period to date', () => {
    const title = (categories: object[], category: string) => card({ type: 'column',
      data: { categories, series: [{ id: 'r', label: 'Revenue', values: categories.map((_, index) => 10 + index) }] }, options: { size: { width: 640, height: 360 } } }, category)[0]![0];
    expect(title(weeks.map((date, index) => ({ id: `w${index}`, label: date.slice(8), date })), 'w1')).toBe('Week of 14 Sep 2026');
    expect(title(weeks.map((date, index) => ({ id: `w${index}`, date, partial: index === 2 })), 'w2')).toBe('Week of 21 Sep 2026 to date');
    // A first week cut by the month start turned every week into a single day; one full step proves no weeks.
    const cut = ['2026-04-01', '2026-04-05', '2026-04-12', '2026-04-19'].map(id => ({ id }));
    expect(['2026-04-01', '2026-04-19'].map(id => title(cut, id))).toEqual(['Week of 1 Apr 2026', 'Week of 19 Apr 2026']);
    expect(title(cut.slice(0, 3), '2026-04-05')).toBe('5 Apr 2026');
    expect(title(['2026-12', '2027-01'].map(id => ({ id })), '2027-01')).toBe('January 2027');
    expect(title([{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2', partial: true }], 'q2')).toBe('Q2 to date');
  });

  // The card of a column named "Q1 FY25" read "April 2024", and "Sprint 1" read "4 Mar 2024".
  it('keeps a name of its own as the title, and gives a label that repeats the date its grain and year', () => {
    const titles = (labels: string[], dates: string[]) => labels.map((_, index) => card({ type: 'column',
      data: { categories: labels.map((label, at) => ({ id: label, label, date: dates[at] })), series: [{ id: 'r', label: 'Revenue', values: labels.map((_, at) => 10 + at) }] },
      options: { size: { width: 640, height: 360 } } }, labels[index]!)[0]![0]);
    const months = ['2025-01-31', '2025-02-28', '2025-03-31'], years = ['2023-01-31', '2024-01-31', '2025-01-31'];
    for (const [names, dates] of [
      [['Q1 FY25', 'Q2 FY25', 'Q3 FY25'], ['2024-04-30', '2024-07-31', '2024-10-31']],
      [['Sprint 1', 'Sprint 2', 'Sprint 3'], ['2024-03-04', '2024-03-18', '2024-04-01']],
      [['P1', 'P2', 'P3'], months], [['FY23', '2024', '24/25'], years],
    ] as const) expect(titles([...names], [...dates])).toEqual(names);
    expect(titles(['Jan', 'févr.', 'März 25'], months)).toEqual(['January 2025', 'February 2025', 'March 2025']);
    expect(titles(['CW37', '14 Sep', '21–27 Sep'], weeks)).toEqual(['Week of 7 Sep 2026', 'Week of 14 Sep 2026', 'Week of 21 Sep 2026']);
  });

  // A stack repeated "Share: x% of total" under every part, sorted its rows by the hover and printed a sliver at a precision no other row had.
  it('lists a stack in key order with the share as a column, one Total row, the lines after it, and one format', () => {
    const rows = card({ type: 'combo', data: { categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }], series: [
      { id: 'north', label: 'North', kind: 'column', values: [132, 140] }, { id: 'south', label: 'South', kind: 'column', values: [0.43, 0.2] },
      { id: 'east', label: 'East', kind: 'column', values: [168, 171] }, { id: 'plan', label: 'Plan', kind: 'line', values: [290, 300] }] },
    options: { variant: 'stacked', unit: '$', size: { width: 640, height: 360 } } }, 'q1', 'plan');
    expect(rows).toEqual([['Q1'], ['North:', '$132', '43.9%', false], ['South:', '<$1', '0.1%', false], ['East:', '$168', '55.9%', false],
      ['Total:', '$300'], ['Plan:', '$290', true]]);
  });

  // A change with no room on a narrow chart stood under every series of the period, so a card stated a wrong change for all but one.
  it('prints an undrawn change once, under the series or the stack total it measures', () => {
    const spec = (variant: string) => ({ type: 'column', data: { categories: Array.from({ length: 14 }, (_, index) => `${2012 + index}`),
      series: [20, 28, 36].map((from, row) => ({ id: `s${row}`, label: `S${row}`, values: Array.from({ length: 14 }, (_, index) => from + index * (row + 1)) })) },
      options: { variant, unit: '€m', annotations: [2021, 2022, 2023, 2024].map((year) => ({ kind: 'diff', from: `${year}`, to: `${year + 1}` })), size: { width: 380, height: 260 } } });
    const names = (variant: string) => card(spec(variant), '2025').map(row => row[0]);
    expect(names('grouped')).toEqual(['2025', 'S0:', '2024–2025: +3.1%', 'S1:', 'S2:']);
    expect(names('stacked')).toEqual(['2025', 'S0:', 'S1:', 'S2:', 'Total:', '2024–2025: +3.8%']);
  });

  // The place in the drawn order stood as a rank: the highest value of a series read "2 of 4", equal bars differed, and Others had a rank.
  it('ranks the bars of a sorted single series by value, and no bar of several series or of the rest', () => {
    const data = (...series: (number | null)[][]) => ({ categories: ['A', 'B', 'C', 'D', 'E'].slice(0, series[0]!.length),
      series: series.map((values, index) => ({ id: `s${index}`, label: `S${index}`, values })) });
    const rank = (chart: object, options: object, category: string) => card({ type: 'bar', data: chart, options: { sort: 'desc', size: { width: 640, height: 360 }, ...options } }, category)
      .find(row => row[0] === 'Rank:')?.[1];
    expect(['A', 'B', 'C', 'D'].map(id => rank(data([42, 90, 42, 10]), {}, id))).toEqual(['2 of 4, highest first', '1 of 4, highest first', '2 of 4, highest first', '4 of 4, highest first']);
    expect(['A', '__others'].map(id => rank(data([50, 40, 30, 29, 28]), { topN: 2 }, id))).toEqual(['1 of 2, highest first', undefined]);
    expect(rank(data([90, 38], [60, 99]), {}, 'B')).toBeUndefined();
    expect(['A', 'C'].map(id => rank(data([42, null, 90]), {}, id))).toEqual(['2 of 3, highest first', '1 of 3, highest first']);
  });

  // An empty line stood at the end of the card where the chart drops an annotation or draws an arrow without words.
  it('adds no row for an annotation without text', () => {
    expect(card({ type: 'column', data: { categories: ['A', 'B', 'C'], series: [{ id: 'x', label: 'X', values: [100, 105, 110] }] },
      options: { annotations: [{ kind: 'cagr', from: 'A', to: 'C' }], size: { width: 640, height: 360 } } }, 'A')).toEqual([['A'], ['X:', '100', true]]);
  });

  // The card of a cell that prints "n.m." or "n/a" named the engine's state key, "nm" or "na".
  it('reads an n.m. and an n/a table cell in words', () => {
    const { request, geometry } = build({ type: 'table', data: { columns: [{ id: 'r', kind: 'rowLabel', label: 'Region' }, { id: 'v', kind: 'value', label: 'Growth' }],
      rows: [{ id: 'a', label: 'North', cells: { v: { v: null, state: 'nm' } } }, { id: 'b', label: 'South', cells: { v: { v: null, state: 'na' } } }] } });
    const records = hoverModel(request, geometry).records;
    expect(records.map(record => labelCardContent(record).accessibleText)).toEqual(['North / Growth. Not meaningful', 'South / Growth. Not applicable']);
  });

  // The card of a map marker labelled "92%" read "Fraction: 0.92", an internal unit name.
  it('reads a progress marker on a map as its percentage', () => {
    const { request, geometry } = build({ type: 'tilemap', data: { pack: 'us-states', regions: [{ id: 'US-TX', value: 50 }],
      overlays: [{ id: 'h', at: { region: 'US-TX' }, label: 'TX 92%', glyph: { kind: 'harvey', value: 0.92 } }] }, options: { size: { width: 720, height: 714 } } });
    const records = hoverModel(request, geometry).records;
    const marker = records.find(record => record.target.owner.categoryId === 'overlay:h')!;
    expect(marker.value.raw).toBe(0.92);
    expect(labelCardContent(marker).rows[1]!.text).toBe('92%');
    expect(accessibleDataTable(records).rows.at(-1)!.cells[0]!.text).toBe('92%');
  });

  // The card of a point on the cumulative line showed "100%" without saying of what.
  it('names the share of a pareto curve point', () => {
    const { request, geometry } = build({ type: 'pareto', data: { items: [{ id: 'A', label: 'A', value: 60 }, { id: 'B', label: 'B', value: 40 }] }, options: { size: { width: 640, height: 360 } } });
    const point = hoverModel(request, geometry).records.filter(record => record.target.owner.categoryId === 'A').at(-1)!;
    expect(labelCardContent(point).rows[1]!.text).toBe('Cumulative share: 60%');
  });

  // On a German chart the key said "Negativ" and the card "Negative".
  it('names the negative side of a diverging slope in the chart language', () => {
    const { request, geometry } = build({ type: 'slope', data: { categories: ['Mar', 'Jun'], series: [{ id: 'n', label: 'Nord', values: [44, 51], negative: [21, 17] },
      { id: 's', label: 'Süd', values: [52, 63], negative: [14, 8] }] }, options: { variant: 'diverging', unit: '%', locale: { language: 'de' }, size: { width: 960 } } });
    expect(new Set(hoverModel(request, geometry).records.map(record => record.seriesLabel))).toEqual(new Set(['Nord', 'Nord (Negativ)', 'Süd', 'Süd (Negativ)']));
  });

  // The card led with the state's id in the spec, "g" or even "green" on a blue cell, and then named the state.
  it('reads a status cell once, as the label of its state, and keeps the id for the host', () => {
    const { request, geometry } = build({ type: 'status', data: { columns: [{ id: 'd', label: 'Design' }, { id: 'p', label: 'Pilot' }],
      rows: [{ id: 'r', label: 'Pricing' }], cells: [{ row: 'r', col: 'd', state: 'g' }] }, options: { states: [{ id: 'g', label: 'On track', tone: 'good' }, { id: 'a', label: 'At risk', tone: 'warn' }] } });
    const records = hoverModel(request, geometry).records;
    expect(records.map(record => labelCardContent(record).accessibleText)).toEqual(['Pricing / Design. On track', 'Pricing / Pilot. –']);
    expect(records[0]!.value.raw).toBe('g');
    expect(accessibleDataTable(records).rows[0]!.cells[0]!.text).toBe('On track');
  });

  // A cohort card listed the engine's field names, "period: 0" and "denominator: 1,200 count", in every language.
  it('reads a cohort cell in chart words', () => {
    const read = (options: object) => {
      const { request, geometry } = build({ type: 'cohort', data: { cohorts: [{ id: 'jan', label: 'Jan', active: [1200, 648, 500] }, { id: 'feb', label: 'Feb', active: [1000, 520] }] },
        options: { size: { width: 720, height: 360 }, ...options } });
      return labelCardContent(hoverModel(request, geometry).records.find(record => record.target.owner.seriesId === 'jan' && String(record.label).endsWith('2'))!, request.locale?.language).rows.slice(2).map(row => row.text);
    };
    expect(read({})).toEqual(['Period: 2', 'Active: 500', 'Denominator: 1,200', 'Cohort size: 1,200', 'Basis: cohort size']);
    expect(read({ locale: { language: 'de', decimal: ',' } })).toEqual(['Periode: 2', 'Aktiv: 500', 'Nenner: 1.200', 'Kohortengröße: 1.200', 'Basis: Kohortengröße']);
    expect(read({ basis: 'previous' })).toEqual(['Period: 2', 'Active: 500', 'Denominator: 648', 'Cohort size: 1,200', 'Basis: previous active count']);
  });

  // A marker's card read "Region: US-TX", "longitude: -87.6 degrees" and "share:Passed: 40", the engine's keys.
  it('names the region, the position and the shares of a map marker in reader words', () => {
    const glyph = { kind: 'pie', shares: [{ label: 'Passed', value: 40 }, { label: 'Failed', value: 60 }] };
    const { request, geometry } = build({ type: 'tilemap', data: { pack: 'us-states', regions: [{ id: 'US-TX', value: 50 }],
      overlays: [{ id: 'p', at: { region: 'US-TX' }, label: 'Audit', glyph }] }, options: { size: { width: 720, height: 714 } } });
    const marker = hoverModel(request, geometry).records.find(record => record.target.owner.categoryId === 'overlay:p')!;
    expect(labelCardContent(marker).rows.slice(1).map(row => row.text)).toEqual(['Region: Texas', 'Passed: 40', 'Failed: 60']);
  });

  // A marker's card printed the engine's status key ("good"), and the label of a marker without a number twice.
  it('prints the status of a map marker in the words of the key, and a label once', () => {
    const at = (region: string) => ({ region });
    const cards = (options: object) => {
      const { request, geometry } = build({ type: 'tilemap', data: { pack: 'us-states', regions: [{ id: 'US-TX', value: 5 }], overlays: [
        { id: 'a', at: at('US-TX'), label: 'Site A', glyph: { kind: 'status', status: 'warn' } }, { id: 'b', at: at('US-ME'), label: 'Site B', glyph: { kind: 'status', status: 'good' } },
        { id: 'c', at: at('US-CA'), label: 'Site C', glyph: { kind: 'marker' } }] }, options: { size: { width: 720, height: 714 }, ...options } });
      return hoverModel(request, geometry).records.filter(record => record.target.owner.categoryId?.startsWith('overlay:'))
        .map(record => labelCardContent(record).rows.slice(0, -1).map(row => row.text));
    };
    expect(cards({ overlayTones: { good: 'Live' } })).toEqual([['Site A', 'Warning'], ['Site B', 'Live'], ['Site C']]);
    expect(cards({ locale: 'de' })[0]).toEqual(['Site A', 'Warnung']);
  });

  // A bar mekko printed "Share: 100.0% of 12.5%".
  it('prints no share on a bar mekko, whose column holds one segment', () => {
    expect(card({ type: 'mekko', data: { categories: ['A', 'B'], series: [{ id: 'm', label: 'Margin', values: [12.5, 8] }, { id: 'w', label: 'Revenue', values: [40, 60] }] },
      options: { variant: 'bar', widthSeriesId: 'w', unit: '%', size: { width: 640, height: 360 } } }, 'A', 'm').map(row => row[0])).toEqual(['A', 'Margin:']);
  });

  // Two groups over the same months opened the same card, "1 Apr 2026", which also read as one day.
  it('titles the card of a grouped month with the month and its group', () => {
    const categories = ['North', 'South'].flatMap(group => ['2026-04-01', '2026-05-01'].map((date, index) => ({ id: `${group}${index}`, label: ['Apr', 'May'][index], date, group })));
    const title = (category: string, rows: object[] = categories) => card({ type: 'column', data: { categories: rows, series: [{ id: 's', label: 'Sales', values: [10, 12, 7, 9] }] },
      options: { size: { width: 640, height: 360 } } }, category)[0]![0];
    expect([title('North0'), title('South0')]).toEqual(['April 2026, North', 'April 2026, South']);
    // Months under their years read "June 2026, 2026".
    const years = ['2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01'].map((date, index) => ({ id: `m${index}`, label: ['Dec', 'Jan', 'Feb', 'Mar'][index], date, group: date.slice(0, 4) }));
    expect([title('m0', years), title('m3', years)]).toEqual(['December 2025', 'March 2026']);
    expect(title('South1', categories.map((row, index) => index === 3 ? { ...row, partial: true } : row))).toBe('May 2026 to date, South');
  });

  // A grid's card showed only the hovered panel, so the reader hovered each panel in turn to read one week.
  it('lists the hovered category of every grid panel, in panel order, each with its unit', () => {
    const panel = (id: string, type: string, label: string, unit: string, values: number[]) => ({ id, type, options: { title: label, unit },
      data: { categories: weeks.map((date, index) => ({ id: `w${index}`, date })), series: [{ id: 's', label, values }] } });
    expect(card({ type: 'grid', data: { panels: [panel('visits', 'column', 'Visits', 'visits', [122034, 118200, 131500]),
      panel('rate', 'line', 'Conversion rate', '%', [2.1, 2.3, 2.2]), panel('cost', 'line', 'Cost per visit', '$', [0.42, 0.45, 0.41])] },
    options: { columns: 3, size: { width: 900, height: 360 } } }, 'w1')).toEqual([['Week of 14 Sep 2026'],
      ['Visits:', '118,200', true], ['Conversion rate:', '2.3%', false], ['Cost per visit:', '$0.45', false]]);
  });

  // A grid's readouts used the grid's minus glyph even when the drawn panel used another glyph.
  it('uses each grid panel’s minus glyph in the hover card, keyboard reading and data table', async () => {
    const data = { categories: ['Jan'], series: [{ id: 'actual', label: 'Actual', values: [-20] },
      { id: 'prior', label: 'Prior', role: 'reference', scenario: 'PY', values: [10] }] };
    const spec = { type: 'grid', data: { panels: [
      { id: 'north', type: 'column', data, options: { locale: { minusGlyph: '-' } } },
      { id: 'south', type: 'column', data },
    ] }, options: { size: { width: 900, height: 450 } } };
    const { request, geometry } = build(spec);
    const prepared = await prepareChart(spec);
    if (prepared.result.refused) throw new Error('Expected the prepared grid to draw');
    for (const drawn of [geometry, prepared.result]) {
      const model = hoverModel(request, drawn, prepared);
      const hit = model.records.find(record => record.target.panel === 'north' && record.target.owner.seriesId === 'actual')!;
      const hovered = hoverView(model, request, drawn, [hit.id], { card: true, highlight: false });
      expect(hovered.card?.rows.filter(row => row.kind === 'comparison').map(row => row.value)).toEqual(['-30 (-300%)', '−30 (−300%)']);
      const keyboard = keyboardReading(model, request, hit);
      expect(keyboard).toContain('-30 (-300%)');
      expect(keyboard).toContain('−30 (−300%)');
      const table = renderToStaticMarkup(<DataTable request={request} geometry={drawn} prepared={prepared} mode="below" />);
      expect(table).toContain('>-20</td>');
      expect(table).toContain('>−20</td>');
    }
  });

  // The grid card named panels by their ids, read a tier stack bottom up, gave every panel the hovered panel's 100 % rule,
  // and mixed panels that list one record per category with panels that list a series each.
  it('reads a grid in drawn order, by panel headings, each panel by its own rules', () => {
    const cats = [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }];
    const panel = (id: string, extra: object, series: object[]) => ({ id, type: 'column', ...extra, data: { categories: cats, series } });
    const one = (values: number[]) => [{ id: 'v', label: 'Value', values }];
    const size = { size: { width: 900, height: 500 } };
    expect(card({ type: 'grid', data: { panels: [panel('p1', { title: 'North' }, one([12, 20])), panel('p2', { title: 'South' }, one([16, 25]))] },
      options: { columns: 2, ...size } }, 'q1').map(row => row[0])).toEqual(['Q1', 'North · Value:', 'South · Value:']);
    expect(card({ type: 'grid', data: { panels: [panel('rev', {}, [{ id: 'r', label: 'Revenue', values: [52, 61] }]),
      { ...panel('basket', {}, [{ id: 'b', label: 'Basket', values: [31, 32] }]), type: 'line' }] },
    options: { sharedAxis: 'category', sharedScale: false, ...size } }, 'q1', 'r').map(row => row[0])).toEqual(['Q1', 'Basket:', 'Revenue:']);
    const mixed = { type: 'grid', data: { panels: [
      panel('rev', { options: { variant: 'stacked' } }, [{ id: 'n', label: 'North', values: [60, 70] }, { id: 's', label: 'South', values: [40, 30] }]),
      panel('mix', { options: { variant: 'stacked100' } }, [{ id: 'w', label: 'Web', values: [60, 70] }, { id: 'st', label: 'Store', values: [40, 30] }])] },
    options: { columns: 2, sharedScale: false, ...size } };
    for (const series of ['n', 'w']) expect(card(mixed, 'q1', series).map(row => row[0])).toEqual(['Q1', 'North:', 'South:', 'Total:', 'Web:', 'Store:']);
    // A grid of nine panels lists all nine, not eight and a counting row.
    const nine = { type: 'grid', data: { panels: Array.from({ length: 9 }, (_, index) => panel(`p${index}`, { title: `Region ${index + 1}` }, one([index + 1, index + 2]))) },
      options: { columns: 3, ...size } };
    expect(card(nine, 'q1').map(row => row[0])).toEqual(['Q1', ...Array.from({ length: 9 }, (_, index) => `Region ${index + 1} · Value:`)]);
    // A grid's shared key sets the order of the series in every panel.
    const shared = { type: 'grid', data: { panels: ['p1', 'p2'].map(id => panel(id, { title: id === 'p1' ? 'North' : 'South', options: { variant: 'stacked' } },
      [{ id: 'web', label: 'Web', values: [60, 70] }, { id: 'store', label: 'Store', values: [40, 30] }])) },
    options: { columns: 2, legend: { position: 'top', order: ['store', 'web'] }, ...size } };
    expect(card(shared, 'q1', 'web').map(row => row[0])).toEqual(['Q1', 'North · Store:', 'North · Web:', 'Total:', 'South · Store:', 'South · Web:', 'Total:']);
  });

  // A funnel card printed the stage total twice and "No preceding stage"; a variance card printed its Actual twice.
  it('prints each number once, with no engine words, on a funnel and a variance card', () => {
    const funnel = { type: 'funnel', data: { categories: [{ id: 'v', label: 'Visits' }, { id: 'o', label: 'Orders' }],
      series: [{ id: 'n', label: 'Visits', values: [5000, 600] }] }, options: { size: { width: 640, height: 360 } } };
    expect(card(funnel, 'v')).toEqual([['Visits'], ['', '5,000', true]]);
    expect(card(funnel, 'o')).toEqual([['Orders'], ['Visits:', '600', true], ['Advance:', '12%']]);
    expect(card({ type: 'variance', data: { categories: [{ id: 'jan', label: 'Jan' }], series: [{ id: 'actual', label: 'Actual', values: [4204] },
      { id: 'plan', role: 'reference', scenario: 'PL', values: [4000] }] }, options: { variant: 'integrated', variance: { of: 'actual', vs: 'plan' } } }, 'jan'))
      .toEqual([['Jan'], ['Actual:', '4,204', true], ['PL:', '4,000'], ['vs PL:', '+204 (+5.1%)']]);
  });

  // A unit caption that opens with a scale word printed "1.8 thousand per month"; the card prints the short scale as charts do.
  it('prints a scale word of the unit as the short scale on the number', () => {
    const spec = (unit: string, locale?: string) => ({ type: 'column', data: { categories: [{ id: 'q1', label: 'Q1' }],
      series: [{ id: 'a', label: 'Revenue', values: [1.8] }] }, options: { unit, size: { width: 640, height: 360 }, ...locale ? { locale } : {} } });
    expect(card(spec('thousand per month'), 'q1')[1]).toEqual(['Revenue:', '1.8k per month', true]);
    expect(card(spec('€ million'), 'q1')[1]).toEqual(['Revenue:', '€1.8M', true]);
    expect(card(spec('% of plan'), 'q1')[1]).toEqual(['Revenue:', '1.8% of plan', true]);
    // A percent unit without a series name stays on the number, not in front of it ("% of workloads: 92").
    expect(card({ type: 'pie', data: { categories: [{ id: 'a', label: 'Cloud' }, { id: 'b', label: 'Other' }], series: [{ id: 's', values: [92, 8] }] },
      options: { unit: '% of workloads', size: { width: 480, height: 360 } } }, 'a')[1]?.[1]).toBe('92% of workloads');
    // The same pie printed "Share: 92% of 100% of workloads" under the value, which says the number twice.
    expect(card({ type: 'pie', data: { categories: [{ id: 'a', label: 'Cloud' }, { id: 'b', label: 'Other' }], series: [{ id: 's', values: [92, 8] }] },
      options: { unit: '% of workloads', size: { width: 480, height: 360 } } }, 'a').map(row => row[0])).toEqual(['Cloud', '']);
    // A pie of money that adds up to 100 keeps its share row, and a percent pie drops it for every slice, also 58 and 29 whose division leaves float residue.
    const pie = (unit: string, values: number[]) => card({ type: 'pie', data: { categories: values.map((_, index) => ({ id: `c${index}`, label: `C${index}` })), series: [{ id: 's', values }] },
      options: { unit, size: { width: 480, height: 360 } } }, 'c0').map(row => row[0]);
    expect(pie('$m', [42, 58])).toEqual(['C0', '', 'Share:']);
    expect(pie('%', [58, 42])).toEqual(['C0', '']);
    expect(card(spec('Tausend pro Monat', 'de-DE'), 'q1')[1]?.[1]).toMatch(/^1[.,]8\u00a0Tsd\. pro Monat$/u);
  });

  // A pie slice named in a note can show a different share on hover when its label is missing.
  it('uses the rounded share in the pie record and hover card', () => {
    const fixture = getFixtures('pie').find(entry => entry.id === 'ten-tiny-slices')!;
    const { request, geometry } = build({ type: 'pie', data: fixture.data, options: { ...fixture.options, size: { width: 320, height: 320 } } });
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(entry => entry.target.owner.categoryId === 'c9')!;
    expect(record.share?.percent.displayed).toBe('3%');
    expect(labelCardContent(record).rows.find(row => row.kind === 'share')?.text).toMatch(/^Share: 3% of /);
  });

  // A pie label can show 34% while the hover card says 33% when the label only shows the value.
  it('uses the rounded share in the hover card when pie labels only show values', () => {
    const { request, geometry } = build({ type: 'pie', data: {
      categories: ['a', 'b', 'c'].map(id => ({ id })),
      series: [{ id: 's', values: [33.3, 33.3, 33.4] }],
    }, options: { format: '0%', labels: { outsidePie: ['category', 'absolute'] }, size: { width: 640, height: 360 } } });
    const label = geometry.labels.find(entry => entry.kind === 'outsidePie' && !entry.hidden && entry.owner.categoryId === 'c');
    expect(label?.text).toBe('c 34%');
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(entry => entry.target.owner.categoryId === 'c')!;
    expect(labelCardContent(record).rows.find(row => row.kind === 'share')?.text).toBe('Share: 34% of 100%');
  });

  // Hover cards showed 1% beside a slice labeled <1% and 100% beside a pie with another slice.
  it('keeps printed pie share bounds in records and hover cards', () => {
    const split = { values: [99, 0.5, 0.5], shares: ['99%', '<1%', '1%'] };
    const cases: { values: number[]; shares: string[]; format?: string; labels?: object; shownValues?: string[] }[] = [
      { ...split },
      { values: [9999, 1], shares: ['>99.9%', '<0.1%'] },
      { values: [99999, 1], format: '0.00%', shares: ['>99.99%', '<0.01%'] },
      { ...split, format: '0%', shownValues: split.shares },
      { ...split, format: '0%', labels: { outsidePie: ['category', 'absolute'] }, shownValues: split.shares },
    ];
    for (const { values, shares, format, labels, shownValues } of cases) {
      const { request, geometry } = build({ type: 'pie', data: {
        categories: ['a', 'b', 'c'].slice(0, values.length).map(id => ({ id })),
        series: [{ id: 's', values }],
      }, options: { format, labels, size: { width: 640, height: 360 } } });
      const drawnLabels = geometry.labels.filter(label => label.kind === 'outsidePie' && !label.hidden);
      expect(drawnLabels.map(label => label.lines.at(-1)?.split(' · ').at(-1))).toEqual(shares);
      const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
      const cards = records.map(record => labelCardContent(record, undefined, { hundredPercent: true }).rows);
      const sharedRows = sharedLabelCardContent(records).rows.filter(row => row.kind === 'value');
      expect(records.map(record => record.share?.percent.displayed)).toEqual(shares);
      expect(cards.map(rows => rows.find(row => row.kind === 'share')?.value)).toEqual(shares);
      expect(sharedRows.map(row => row.share)).toEqual(shares);
      if (shownValues) {
        expect(records.map(record => record.value.displayed)).toEqual(shownValues);
        expect(cards.map(rows => rows.find(row => row.kind === 'value')?.value)).toEqual(shownValues);
        expect(sharedRows.map(row => row.value)).toEqual(shownValues);
      }
    }
  });

  // A stack total read the authored base instead of the drawn sum, or went missing on a stack with a negative part or of counts on a 100 % axis.
  it('prints the total the stack draws', () => {
    const cats = [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }];
    const total = (options: object, series: object[], categories: object[] = cats) => card({ type: 'column', data: { categories, series },
      options: { size: { width: 640, height: 360 }, ...options } }, 'q2', 'a').find(row => row[0] === 'Total:')?.[1];
    const two = (a: number[], b: number[]) => [{ id: 'a', label: 'A', values: a }, { id: 'b', label: 'B', values: b }];
    expect(total({ variant: 'stacked' }, two([60, 55], [30, 25]), cats.map(category => ({ ...category, total100: 200 })))).toBe('80');
    expect(total({ variant: 'stacked' }, two([50, 55], [-20, -25]))).toBe('30');
    expect(total({ variant: 'stacked100' }, two([30, 35], [45, 40]))).toBe('75');
    expect(total({ variant: 'stacked100' }, two([60, 55], [40, 45]))).toBeUndefined();
    // With a part missing and no authored whole, the known part is no 100 % share.
    expect(card({ type: 'column', data: { categories: cats, series: [...two([10, 12], [5, 6]), { id: 'c', label: 'C', values: [null, null] }] },
      options: { variant: 'stacked', size: { width: 640, height: 360 } } }, 'q2', 'a').slice(1)).toEqual([['A:', '12', true], ['B:', '6', false], ['C:', '–', false], ['Total:', '18 (partial)']]);
  });

  // A stack whose total nets to nearly zero lost its unit in the hover card ("Total: <1" beside "$150") when pie bounds were kept as printed.
  it('keeps the unit on a stack total that rounds to a bound', () => {
    const rows = card({ type: 'column', data: { categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }], series: [
      { id: 'in', label: 'Inflow', values: [150, 120] }, { id: 'out', label: 'Outflow', values: [-149.6, -100] }] },
    options: { variant: 'stacked', unit: '$', size: { width: 640, height: 360 } } }, 'q1', 'in');
    expect(rows.find(row => row[0] === 'Total:')?.[1]).toBe('<$1');
  });

  // The rules against repeated numbers dropped a value that only matched by chance: a KPI's value, a funnel's conversion, a variance total.
  it('keeps a value that equals another number by chance', () => {
    expect(card({ type: 'kpi', data: { label: 'Orders', value: 100, delta: { vs: 50, scenario: 'PY', mode: 'both' } } })
      .slice(0, 2)).toEqual([['Orders'], ['', '100', true]]);
    expect(card({ type: 'funnel', data: { categories: [{ id: 'l', label: 'Leads' }, { id: 's', label: 'Calls' }], series: [{ id: 'n', label: 'Deals', values: [100, 50] }] },
      options: { size: { width: 640, height: 360 } } }, 's')).toEqual([['Calls'], ['Deals:', '50', true], ['Advance:', '50%']]);
    expect(card({ type: 'variance', data: { categories: [{ id: 'na', label: 'North' }, { id: 'so', label: 'South' }], series: [
      { id: 'a', label: 'Web', values: [61, 44] }, { id: 'b', label: 'Store', values: [22, 18] },
      { id: 'py', label: 'Prior year', role: 'reference', scenario: 'PY', values: [74, 55] }] },
    options: { variant: 'integrated', variance: { of: 'total', vs: 'py' }, unit: '$m' } }, 'na')[1]).toEqual(['Current:', '$83m', true]);
  });

  // The card format crossed axes ("Items per order: 2"), printed a scaled sliver as "$0.04k", and a unit's digit hid a zero.
  it('formats only the stack parts together, and bounds a sliver in any unit', () => {
    const cats = [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }];
    const stack = (unit: string, values: number[][]) => card({ type: 'column', data: { categories: cats,
      series: values.map((series, index) => ({ id: `s${index}`, label: `S${index}`, values: series })) },
    options: { variant: 'stacked', unit, size: { width: 640, height: 360 } } }, 'q1', 's0').map(row => row[1]);
    expect(stack('$', [[120000, 1], [43, 1], [180000, 1]]).slice(1, 5)).toEqual(['$120k', '<$1k', '$180k', '$300k']);
    expect(stack('t CO2', [[132, 1], [0.43, 1], [168, 1]])[2]).toBe('<1 t CO2');
    expect(card({ type: 'combo', data: { categories: cats, series: [{ id: 'o', label: 'Orders', kind: 'column', values: [420, 510] },
      { id: 'r', label: 'Items per order', kind: 'line', axis: 'secondary', values: [1.85, 2.14] }] },
    options: { secondaryAxis: { acknowledge: true }, size: { width: 640, height: 360 } } }, 'q1', 'o')[2]).toEqual(['Items per order:', '1.85', false]);
  });

  // A missing part fell below the Total, the legend's order was ignored, and a hovered ninth series fell off its own card.
  it('keeps the key order with a missing part, the legend order and the hovered series past the row limit', () => {
    const cats = [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }];
    const names = (spec: object, series: string) => card(spec, 'q2', series).map(row => row[0]);
    const parts = [{ id: 'n', label: 'North', values: [100, 120] }, { id: 's', label: 'South', values: [50, null] }, { id: 'e', label: 'East', values: [80, 80] }];
    expect(names({ type: 'column', data: { categories: cats, series: parts }, options: { variant: 'stacked', size: { width: 640, height: 360 } } }, 'n'))
      .toEqual(['Q2', 'North:', 'South:', 'East:', 'Total:']);
    // A line with no value stays after the Total; a stack with a missing part marks its total partial, as the chart does.
    const combo = card({ type: 'combo', data: { categories: cats, series: [parts[0], { id: 'p', label: 'Plan', kind: 'line', values: [200, null] }, parts[2]] },
      options: { variant: 'stacked', size: { width: 640, height: 360 } } }, 'q2', 'n');
    expect(combo.map(row => row[0])).toEqual(['Q2', 'North:', 'East:', 'Total:', 'Plan:']);
    expect(card({ type: 'column', data: { categories: cats, series: parts }, options: { variant: 'stacked', size: { width: 640, height: 360 } } }, 'q2', 'n')
      .find(row => row[0] === 'Total:')?.[1]).toBe('200 (partial)');
    expect(names({ type: 'column', data: { categories: cats, series: parts }, options: { variant: 'stacked', legend: { position: 'top', order: ['e', 's', 'n'] },
      size: { width: 640, height: 360 } } }, 'n')).toEqual(['Q2', 'East:', 'South:', 'North:', 'Total:']);
    const ten = card({ type: 'line', data: { categories: cats, series: Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, label: `S${index + 1}`,
      values: [10 * index, 10 * index + 1] })) }, options: { size: { width: 640, height: 480 } } }, 'q2', 's9');
    expect(ten.find(row => row.at(-1) === true)?.[0]).toBe('S10:');
    // The hovered series takes its own detail rows with it, not those of the row it replaces.
    const detailed = card({ type: 'line', data: { categories: cats, series: Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, label: `S${index + 1}`,
      values: [1, index >= 7 ? { number: 10 * index, details: { owner: index === 7 ? 'East' : 'West' } } : 10 * index] })) },
    options: { size: { width: 640, height: 480 } } }, 'q2', 's9');
    expect(detailed.slice(-3, -1)).toEqual([['S10:', '90', true], ['owner:', 'West']]);
  });

  // An earlier partial period, closed since, read "to date".
  it('says "to date" only for the running period', () => {
    const title = (category: string) => card({ type: 'line', data: { categories: [{ id: '2026-01', partial: true }, { id: '2026-02' }, { id: '2026-03', partial: true }],
      series: [{ id: 'o', label: 'Orders', values: [10, 25, 30] }] }, options: { size: { width: 640, height: 360 } } }, category)[0]![0];
    expect([title('2026-01'), title('2026-03')]).toEqual(['January 2026', 'March 2026 to date']);
    // A forecast after the running month is no actual, and a total category does not hide the other periods.
    expect(card({ type: 'column', data: { categories: [{ id: '2026-11', partial: true }, { id: '2026-12' }],
      series: [{ id: 's', label: 'Sales', values: [100, { number: 150, scenario: 'FC' }] }] }, options: { size: { width: 640, height: 360 } } }, '2026-11')[0]![0])
      .toBe('November 2026 to date');
    expect(card({ type: 'column', data: { categories: [{ id: '2026-01', label: 'Jan' }, { id: '2027-01', label: 'Jan' }, { id: 'total', role: 'total' }],
      series: [{ id: 's', label: 'Sales', values: [80, 90, null] }] }, options: { size: { width: 640, height: 360 } } }, '2027-01')[0]![0]).toBe('January 2027');
  });
});

// A box and a connection of a diagram can share an id, such as "1". The data table then left out the connection.
it('lists a diagram connection that has the id of a box in the data table', () => {
  const { data, options } = structuredClone(getFixtures('diagram').find(fixture => fixture.id === 'long-names')!) as { data: { nodes: { id: string }[]; edges: { id: string }[] }; options: object };
  const rows = () => {
    const { request, geometry } = build({ type: 'diagram', data, options });
    return accessibleDataTable(interactionRecords({ request, geometry, scope: request.scope, claims: [] })).rows.map(row => row.header);
  };
  const before = rows();
  data.edges[0]!.id = data.nodes[0]!.id;
  expect(rows().sort()).toEqual(before.sort());
});

// The data table headed its columns and rows with ids such as 'likert:n:neg' while the data named them, and gave two columns one head.
it.each([
  ['bartable', 'cascade-two-periods'], ['cohort', 'retention-pure-exhibit'], ['creative', 'creative-placeholder'], ['diagram', 'operating-cycle'],
  ['funnel', 'lead-funnel'], ['gantt', 'status-gantt'], ['grid', 'facet-regions'], ['kpi', 'spark-ends-below-card'], ['likert', 'employee-engagement-5pt'],
  ['pareto', 'period-growth-anchors'], ['pyramid', 'germany-age-structure'], ['sankey', 'channel-journeys'], ['scatter', 'price-quality-brands'],
  ['sparkline', 'reference-above-data'], ['status', 'central-bank-decisions'], ['dimswitch', 'by-measure'], ['table', 'steering-monthly'], ['treemap', 'growth-rect'],
  ['variance', 'absolute-centered-values'], ['waffle', 'single-share'], ['waterfall', 'ebit-bridge'],
])('heads the data table of a %s chart with names', (type, id) => {
  const fixture = getFixtures(type).find(candidate => candidate.id === id)!;
  const { request, geometry } = build({ type, data: fixture.data, options: fixture.options, annotations: fixture.annotations });
  const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
  const table = accessibleDataTable(records, { locale: request.locale?.language });
  // The names the data gives, every other text in it, and the ids it gives a name.
  const names = new Set<unknown>(), texts = new Set<unknown>(), named = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') { texts.add(String(value)); return; }
    const { id, label, title, options } = value as { id?: unknown; label?: unknown; title?: unknown; options?: { title?: unknown } };
    const name = [label, title, options?.title].find(text => typeof text === 'string' && text !== '');
    if (name !== undefined) { names.add(name); named.add(id); }
    Object.values(value).forEach(visit);
  };
  visit(fixture.data);
  const owned = new Set(records.flatMap(({ target }) => [...Object.values(target.owner), target.panel]));
  const heads = [...table.columns.map(column => column.label), ...table.rows.map(row => row.header)];
  const isId = (head: string) => head === '' || (!names.has(head) && (named.has(head) || (owned.has(head) && !texts.has(head))));
  expect(heads.filter(isId)).toEqual([]);
  // A survey answer drawn in two halves is one column, not a second, numbered one.
  expect(heads.filter(head => head.endsWith(' (2)') && !names.has(head))).toEqual([]);
  expect(new Set(table.columns.map(column => column.label)).size).toBe(table.columns.length);
});
