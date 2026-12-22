// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getChart } from '../src/core/registry';
import * as tableResolver from '../src/core/charts/table/resolve';
import type { Geometry } from '../src/core/types/scene';
import { prepareChart } from '../src/react/prepare';
import { BoardplotTheme } from '../src/react/BoardplotTheme';
import { BoardplotChart } from '../src/react/spec';
import { ScaleGroup } from '../src/react/ScaleGroup';
import { parseChartSpec } from '../src/react/parseChartSpec';
import { beginSpecParse } from '../src/react/specValidation';
import { loadChartTypes } from '../src/react/loadChartTypes';
import { mount, mountedMarkup, settle } from './helpers/spec-chunks';
import spec from './fixtures/spec-document.json';
import { exampleData } from '../src/core/charts/dimswitch/example';
import { defaultMeasurer } from '../src/core/text';

const dataTableLoads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/react/hover/dataTable', async (importOriginal) => { dataTableLoads.count += 1; return importOriginal(); });

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
/** BoardplotChart draws one chart: the envelope reduced to the named one. */
const only = (name: string) => ({ ...spec, charts: spec.charts.filter(chart => chart.name === name) });
let host: HTMLDivElement;
let root: Root | undefined;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); });
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; host.remove(); vi.restoreAllMocks(); });
const mountRoot = (element: Parameters<typeof mount>[0]) => mount(element, host);

// A line chart that opens on weekly sums showed the prepared daily values in the server HTML until the browser loaded.
it('shows the weekly sums of a prepared zoom in the first HTML and the busy box for a page it was not prepared for', async () => {
  const x = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
  const spec = { type: 'profile', data: { x, series: [{ id: 'units', label: 'Units', values: x.map(() => 1) }] }, options: { xAxis: { type: 'time' } } };
  const size = { width: 700, height: 400 };
  const zoom = { aggregate: 'sum' as const };
  const request = (await parseChartSpec(spec)).request;
  const reading = (element: Parameters<typeof renderToString>[0]) => { host.innerHTML = renderToString(element); return host.querySelector('svg desc')?.textContent; };
  const zoomed = await prepareChart({ ...request, size, zoom });
  expect(reading(<BoardplotChart spec={spec} size={size} zoom={zoom} prepared={zoomed} />)).toMatch(/58 periods/);
  const plain = await prepareChart({ ...request, size });
  expect(reading(<BoardplotChart spec={spec} size={size} zoom={zoom} prepared={plain} />)).toBeUndefined();
  expect(reading(<BoardplotChart spec={spec} size={size} prepared={zoomed} />)).toBeUndefined();
  expect(reading(<BoardplotChart spec={spec} size={size} zoom={{ aggregate: 'mean' }} prepared={zoomed} />)).toBeUndefined();
  expect(reading(<BoardplotChart spec={spec} size={size} zoom={{ aggregate: 'sum', range: [NaN, 10] }} prepared={zoomed} />)).toBeUndefined();
  // A width that stands in options.size gives the same grain on the server and in the browser.
  const narrow = { ...spec, options: { ...spec.options, size: { width: 320, height: 400 } } };
  const narrowRequest = (await parseChartSpec(narrow)).request;
  expect(reading(<BoardplotChart spec={narrow} zoom={zoom} prepared={await prepareChart({ ...narrowRequest, zoom })} />)).toMatch(/1[34] periods/);
  const container = await prepareChart({ ...request, size: 'container', zoom });
  expect(reading(<BoardplotChart spec={spec} size="container" zoom={zoom} prepared={container} />)).toBeUndefined();
});

// The page below a line or column chart moved 25 to 83 px down when the chart replaced the server's placeholder.
it.each([['line', 600], ['column', 900]])('reserves the height a %s chart of %i px draws at', async (type, width) => {
  await loadChartTypes([type], { schemas: true, cores: true });
  const spec = { type, data: { categories: ['A', 'B', 'C'], series: [{ id: 's', label: 'Cost', values: [1, 3, 2] }] }, options: { title: 'Cost rose', size: { width } } };
  const reserved = width / Number(/aspect-ratio:([\d.]+)/.exec(renderToString(<BoardplotChart spec={spec} />))![1]);
  const drawn = getChart(type)!.layout(spec.data, spec.options);
  expect(drawn.refused).toBeUndefined();
  expect(Math.abs(reserved - (drawn as Geometry).size.height)).toBeLessThanOrEqual(4);
});

it('attaches a prepared SVG after hydration and switches provider paint without layout', async () => {
  const prepared = await prepareChart((await parseChartSpec(spec, 'regions')).request, { theme: 'standard' });
  const layout = vi.spyOn(getChart('column')!, 'layout');
  // One spec object: BoardplotChart parses by identity, and a new object is a new spec.
  const regions = only('regions');
  const chart = (theme: string) => <BoardplotTheme theme={theme}><BoardplotChart spec={regions} prepared={prepared} /></BoardplotTheme>;
  // The spec entry links no chart engine, so the server pass is the busy
  // placeholder and hydration matches it; the prepared scene attaches once
  // the chunks are there, and no layout runs on the way.
  host.innerHTML = renderToString(chart('standard'));
  expect(host.innerHTML).toContain('<svg');
  expect(host.innerHTML).not.toContain('data-bp-loading');
  const first = host.querySelector('svg')!;
  const errors = vi.fn();
  await act(async () => { root = hydrateRoot(host, chart('standard'), { onRecoverableError: errors }); });
  expect(errors).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(host.querySelector('svg')).not.toBe(first));
  expect(host.querySelector('[data-bp-loading]')).toBeNull();
  const svg = host.querySelector('svg')!;
  const paints = svg.getAttribute('style');
  await act(async () => { root!.render(chart('standard-dark')); });
  expect(host.querySelector('svg')).toBe(svg);
  expect(svg.getAttribute('style')).not.toBe(paints);
  expect(layout).not.toHaveBeenCalled();
});

it('attaches a prepared HTML table after hydration and preserves expansion controls', async () => {
  const prepared = await prepareChart((await parseChartSpec(spec, 'detail')).request);
  const resolve = vi.spyOn(tableResolver, 'resolveTable');
  const chart = <BoardplotChart spec={only('detail')} prepared={prepared} />;
  host.innerHTML = renderToString(chart);
  expect(host.innerHTML).toContain('data-bp-loading');
  const errors = vi.fn();
  await act(async () => { root = hydrateRoot(host, chart, { onRecoverableError: errors }); });
  expect(errors).not.toHaveBeenCalled();
  await settle(host);
  expect(document.head.querySelector('style[data-bp-table-theme]')?.textContent).toContain('data-bp-table');
  expect(host.querySelector('.bp-table-grid')).not.toBeNull();
  // A closed row keeps its element inside a folded container.
  const retail = () => host.querySelector('[data-row-id="north-retail"]');
  expect(retail()!.closest('.bp-children[data-bp-collapsed]')).not.toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[data-bp-toggle-row]')!.click());
  expect(retail()!.closest('.bp-children[data-bp-collapsed]')).toBeNull();
  expect(retail()?.textContent).toContain('80');
  expect(resolve).not.toHaveBeenCalled();
});

it('applies explicit host settings after document and chart settings', async () => {
  const document = { ...spec, theme: 'standard', charts: [{ ...spec.charts[1], options: {
    ...spec.charts[1]!.options, theme: 'capital', locale: { language: 'de' },
  } }] };
  const resolve = vi.spyOn(tableResolver, 'resolveTable');
  await mountedMarkup(<BoardplotTheme theme="studio" locale="it"><BoardplotChart spec={document} /></BoardplotTheme>);
  expect(resolve.mock.calls.at(-1)![1]).toMatchObject({ theme: 'capital', locale: { language: 'de-x-marks-pc' } });
  await mountedMarkup(<BoardplotTheme theme="studio" locale="it"><BoardplotChart spec={document} theme="boardroom" /></BoardplotTheme>);
  expect(resolve.mock.calls.at(-1)![1]).toMatchObject({ theme: 'boardroom', locale: { language: 'de-x-marks-pc' } });
});

// A chart that changes the language must keep the document's decimal and grouping marks.
it('inherits document number marks when the chart sets its own language', async () => {
  const spec = {
    version: 1,
    locale: { decimal: ',', thousands: '.' },
    charts: [{
      name: 'sales', type: 'column',
      data: { categories: ['A', 'B'], series: [{ id: 'sales', values: [1345.6, 1000] }] },
      options: { format: '0.0', locale: { language: 'fr' } },
    }],
  };
  const warnings = vi.fn();
  const markup = await mountedMarkup(<BoardplotChart spec={spec} onWarnings={warnings} />);
  expect(markup).toContain('1.345,6');
  expect(warnings).toHaveBeenLastCalledWith(expect.not.arrayContaining([expect.objectContaining({ code: 'locale-ignored' })]));
});

// A nested provider that sets only a language must keep the outer provider's number marks.
it('inherits number marks through nested theme providers', async () => {
  const { ColumnChart } = await import('../src/react/charts/column');
  const data = { categories: ['A', 'B'], series: [{ id: 'sales', values: [1345.6, 1000] }] };
  const markup = renderToString(
    <BoardplotTheme locale={{ decimal: ',', thousands: '.' }}>
      <BoardplotTheme locale="fr"><ColumnChart data={data} format="0.0" /></BoardplotTheme>
    </BoardplotTheme>,
  );
  expect(markup).toContain('1.345,6');
});

// A chart that sets only number marks must keep the provider's language while loading and when refused.
it('keeps German wording in the loading box and refusal card', async () => {
  const { ColumnChart } = await import('../src/react/charts/column');
  const { DimSwitchChart } = await import('../src/react/charts/dimswitch');
  const loading = renderToString(
    <BoardplotTheme locale="de">
      <ColumnChart rows={[{ month: 'A', volume: 1 }]} columns={{ category: 'month', value: 'volume' }} locale={{ decimal: ',' }} />
    </BoardplotTheme>,
  );
  expect(loading).toContain('Wird geladen');

  const refused = (
    <BoardplotTheme locale="de" diagnostics="reader">
      <DimSwitchChart data={exampleData} collapsed={['missing']} locale={{ decimal: ',' }} onRefused={() => {}} />
    </BoardplotTheme>
  );
  const heading = 'Dieses Diagramm kann nicht angezeigt werden.';
  expect(renderToString(refused)).toContain(heading);
  root = await mountRoot(refused);
  expect(host.querySelector('[data-bp-refused] [aria-hidden="true"][title]')?.textContent).toBe(heading);
});

it('recovers from an explicit small frame and changes selected chart types', () => {
  const refused = vi.fn();
  const geometry = vi.fn<(value: Geometry) => void>();
  act(() => { root = createRoot(host); root.render(<BoardplotChart spec={only('regions')} size={{ width: 200, height: 100 }} onRefused={refused} />); });
  expect(host.querySelector('[data-bp-refused]')).not.toBeNull();
  expect(refused).toHaveBeenCalledOnce();
  act(() => root!.render(<BoardplotChart spec={only('regions')} onGeometry={geometry} />));
  expect(host.querySelector('svg')).not.toBeNull();
  expect(geometry.mock.calls.at(-1)![0].size).toEqual({ width: 800, height: 450 });
  act(() => root!.render(<BoardplotChart spec={only('detail')} />));
  // A table draws no chart SVG. The only <svg> it holds is the 8 px
  // outline mark in the gutter of a row with children.
  expect(host.querySelector('svg[data-bp-chart]')).toBeNull();
  expect(host.querySelector('.bp-table-grid')).not.toBeNull();
  expect(host.querySelector('.bp-table-grid')).not.toBeNull();
});

const rowTable = {
  type: 'tbl',
  data: {
    columns: [{ id: 'name', kind: 'rowLabel' }, { id: 'value', kind: 'value', label: 'Volume' }],
    rows: [{ id: 'a', label: 'A', cells: { value: 1 } }, { id: 'b', label: 'B', cells: { value: 2 } }, { id: 'c', label: 'C', cells: { value: 3 } }],
  },
  options: { title: 'Volume by row' },
};

// A typed host of the spec component (the notebook and Streamlit views) could not pass row picks: BoardplotChart did not declare them.
it('passes table row picks by click and by key, within isRowSelectable, to the host', async () => {
  const select = vi.fn();
  root = await mountRoot(<BoardplotChart spec={rowTable} onRowSelect={select} isRowSelectable={(row) => row.id !== 'b'} />);
  const cell = (row: string) => host.querySelector<HTMLElement>(`[data-row-id="${row}"] [data-bp-column="value"]`)!;
  act(() => { cell('a').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenLastCalledWith('a', expect.objectContaining({ columnId: 'value', row: expect.objectContaining({ id: 'a' }) }));
  act(() => { cell('b').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(select).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[data-row-id="b"][data-bp-selectable]')).toBeNull();
  act(() => cell('c').focus());
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(select).toHaveBeenCalledTimes(2);
  expect(select.mock.calls[1]![0]).toBe('c');
  expect(select.mock.calls[1]![1]).toMatchObject({ columnId: 'value', event: expect.objectContaining({ type: 'keydown' }) });
});

// A generic chart takes unknown props into its layout options, so a row callback meant for a table must never reach one.
it('keeps the row props away from a chart that is not a table', async () => {
  await import('../src/react/charts/column');
  const layout = vi.spyOn(getChart('column')!, 'layout');
  root = await mountRoot(<BoardplotChart spec={only('regions')} onRowSelect={() => {}} isRowSelectable={() => true} cellSelection onCellSelectionChange={() => {}} />);
  expect(host.querySelector('svg[data-bp-chart="column"]')).not.toBeNull();
  expect(layout).toHaveBeenCalled();
  for (const [, options] of layout.mock.calls) expect(Object.keys(options ?? {})).not.toEqual(expect.arrayContaining(['onRowSelect']));
  for (const [, options] of layout.mock.calls) expect(Object.keys(options ?? {})).not.toEqual(expect.arrayContaining(['isRowSelectable']));
  for (const [, options] of layout.mock.calls) expect(Object.keys(options ?? {})).not.toEqual(expect.arrayContaining(['cellSelection']));
  for (const [, options] of layout.mock.calls) expect(Object.keys(options ?? {})).not.toEqual(expect.arrayContaining(['onCellSelectionChange']));
});

// A host of the spec component must be able to turn cell selection on and read the selection: BoardplotChart and the
// dimswitch component hand both props on to the table.
it('passes cell selection and its callback to a table and to a dimswitch', async () => {
  const change = vi.fn();
  root = await mountRoot(<BoardplotChart spec={rowTable} cellSelection onCellSelectionChange={change} />);
  const press = (row: string, init: MouseEventInit = {}) => act(() => {
    host.querySelector<HTMLElement>(`[data-row-id="${row}"] [data-bp-column="value"]`)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  press('a');
  press('c', { shiftKey: true });
  expect(change).toHaveBeenLastCalledWith({
    active: { rowId: 'a', columnId: 'value' }, anchor: { rowId: 'a', columnId: 'value' }, focus: { rowId: 'c', columnId: 'value' },
    rowIds: ['a', 'b', 'c'], columnIds: ['value'], heads: false,
    summary: { count: 3, numericCount: 3, sum: 6, average: 2, min: 1, max: 3 },
  });
  act(() => root!.unmount());
  root = await mountRoot(<BoardplotChart spec={{ type: 'dimswitch', data: exampleData, options: { variant: 'by-measure' } }} cellSelection />);
  expect(host.querySelector('[data-bp-cell-status]')).not.toBeNull();
});

// BoardplotChart linked the accessible data table and its record code into every first chart, also with the table off.
it('loads the data table module only for a spec that asks for the table', async () => {
  root = await mountRoot(<BoardplotChart spec={only('regions')} />);
  expect(host.querySelector('svg[data-bp-chart="column"]')).not.toBeNull();
  expect(dataTableLoads.count).toBe(0);
  act(() => root!.unmount());
  const asked = { ...only('regions'), charts: only('regions').charts.map(chart => ({ ...chart, options: { ...chart.options, a11y: { table: 'hidden' } } })) };
  root = await mountRoot(<BoardplotChart spec={asked} />);
  expect(dataTableLoads.count).toBe(1);
  expect(host.querySelector('[data-bp-a11y-table]')).not.toBeNull();
});

// A dimswitch spec drew a static picture through BoardplotChart: the reader could not fold a row, and a row pick never reached the host.
it('draws a dimswitch spec as the interactive table, in the view the spec sets, and passes row picks', async () => {
  const select = vi.fn();
  const chart = (variant: string) => <BoardplotChart spec={{ type: 'dimswitch', data: exampleData, options: { variant } }} onRowSelect={select} />;
  root = await mountRoot(chart('by-measure'));
  expect(host.querySelector('.bp-table-grid')).not.toBeNull();
  expect(host.querySelector('svg[data-bp-chart="dimswitch"]')).toBeNull();
  const rowIds = () => Array.from(host.querySelectorAll('[data-row-id]'), (row) => row.getAttribute('data-row-id'));
  const byMeasure = rowIds();
  act(() => { host.querySelector<HTMLElement>('[data-row-id] [data-bp-column]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(select).toHaveBeenCalledTimes(1);
  await act(async () => { root!.render(chart('by-member')); });
  await settle(host);
  expect(rowIds()).not.toEqual(byMeasure);
});

// BoardplotChart had no wrapper of its own, so a host class sat on the chart only and the busy placeholder had none, and it took no text measurer.
it('puts className and style on one wrapper in every state and lays out with the host measurer', async () => {
  let calls = 0;
  const measure = Object.assign((...args: Parameters<typeof defaultMeasurer>) => { calls += 1; return defaultMeasurer(...args); }, defaultMeasurer);
  const chart = <BoardplotChart spec={only('regions')} className="card" style={{ margin: 4 }} measure={measure} />;
  expect(renderToString(chart)).toMatch(/^<div class="card" style="margin:4px"><div role="status"/);
  root = await mountRoot(chart);
  expect(host.children).toHaveLength(1);
  expect(host.querySelector(':scope > .card svg[data-bp-chart="column"]')).not.toBeNull();
  expect(host.querySelectorAll('.card')).toHaveLength(1);
  expect(calls).toBeGreaterThan(0);
});

// A container chart that mounts without a fallback size waits on the busy placeholder for its first width, so the reader saw the server's chart, then "Loading", then the chart.
it('replaces the prepared picture of a container chart without the busy placeholder', async () => {
  // jsdom has no ResizeObserver, and the chart waits for a width only where one exists.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const regions = only('regions');
  const prepared = await prepareChart({ ...(await parseChartSpec(regions, 'regions')).request, size: 'container' });
  const chart = <BoardplotChart spec={regions} size="container" prepared={prepared} />;
  host.innerHTML = renderToString(chart);
  const first = host.querySelector('svg')!;
  let busy = 0;
  const watcher = new MutationObserver(() => { if (host.querySelector('[data-bp-loading]')) busy += 1; });
  watcher.observe(host, { childList: true, subtree: true });
  await act(async () => { root = hydrateRoot(host, chart); });
  await vi.waitFor(() => expect(host.querySelector('svg')).not.toBe(first));
  watcher.disconnect();
  vi.unstubAllGlobals();
  expect(host.querySelector('[data-bp-container]')).not.toBeNull();
  expect(busy).toBe(0);
});

// The first frame drew a prepared chart for a spec with a key validation refuses, and inside a ScaleGroup, whose shared scale the prepared value does not hold.
it('draws no prepared chart for a spec it does not match or inside a ScaleGroup', async () => {
  const regions = only('regions');
  const prepared = await prepareChart((await parseChartSpec(regions, 'regions')).request);
  expect(renderToString(<BoardplotChart spec={regions} prepared={prepared} />)).toContain('<svg');
  const stray = { ...regions, charts: [{ ...regions.charts[0]!, unit: '%' }] };
  expect(renderToString(<BoardplotChart spec={stray} prepared={prepared} />)).toContain('data-bp-loading');
  expect(renderToString(<ScaleGroup group="g" members={[]}><BoardplotChart spec={regions} prepared={prepared} /></ScaleGroup>)).toContain('data-bp-loading');
});

// A spec and the request prepared from it compared in two different forms, so a language tag, a bare chart's theme or an undefined option lost the first chart or broke hydration once JSON carried the spec.
it('draws the prepared chart in the first frame for every form of the same chart', async () => {
  const kpi = { type: 'kpi', data: { label: 'Sales', value: 1 } };
  // The server reads the spec as written, the browser as JSON carried it: both draw the chart.
  const first = async (spec: object, prepared: object) => [spec, JSON.parse(JSON.stringify(spec)) as object]
    .map((form) => renderToString(<BoardplotChart spec={form} prepared={prepared as never} />)).join('');
  const charts = (html: string) => html.split('<svg').length - 1;
  const tagged = { ...kpi, options: { locale: 'de-DE' } };
  expect(charts(await first(tagged, await prepareChart(tagged as never)))).toBe(2);
  const themed = { ...kpi, theme: 'standard-dark' };
  expect(charts(await first(themed, await prepareChart((await parseChartSpec(themed)).request)))).toBe(2);
  const untitled = { ...kpi, options: { title: undefined } };
  expect(charts(await first(untitled, await prepareChart(untitled as never)))).toBe(2);
  // The host's theme prop wins over the chart's own theme, so a chart prepared with the chart's theme is another chart.
  const light = renderToString(<BoardplotChart spec={themed} theme="standard" prepared={await prepareChart((await parseChartSpec(themed)).request) as never} />);
  expect(light).toContain('data-bp-loading');
  // A request's top-level target wins over its options, so a slide chart is not the report chart of the spec.
  const slide = await prepareChart({ ...kpi, target: 'slide', options: { target: 'report' } } as never);
  expect(renderToString(<BoardplotChart spec={{ ...kpi, options: { target: 'report' } }} prepared={slide as never} />)).toContain('data-bp-loading');
  expect(charts(renderToString(<BoardplotChart spec={kpi} target="slide" prepared={slide as never} />))).toBe(1);
  // The match read the spec a second way beside the parser, so a short form, a one-chart document or a prop over the spec's target showed the loading box.
  const sorted = { type: 'bar', data: { categories: ['North', 'South'], series: [{ id: 'orders', values: [35, 42] }] }, options: { sort: 'desc' } };
  expect(charts(await first(sorted, await prepareChart((await parseChartSpec(sorted)).request)))).toBe(2);
  const german = await prepareChart({ ...kpi, options: { locale: 'de-DE' } } as never);
  expect(charts(await first({ version: 1, locale: 'de-DE', charts: [{ name: 'sales', ...kpi }] }, german))).toBe(2);
  const report = await prepareChart((await parseChartSpec({ ...kpi, options: { target: 'report' } })).request);
  expect(charts(renderToString(<BoardplotChart spec={{ ...kpi, options: { target: 'slide' } }} target="report" prepared={report as never} />))).toBe(1);
  expect(renderToString(<BoardplotChart spec={{ ...kpi, options: { target: 'slides' } }} target="report" prepared={report as never} />)).toContain('data-bp-loading');
  // A spec that validation refuses read like a valid one, so its first chart showed before the error card.
  expect(renderToString(<BoardplotChart spec={{ ...kpi, options: null }} prepared={await prepareChart(kpi as never) as never} />)).toContain('data-bp-loading');
  // An option set to undefined hid the document's root locale only while the spec was not carried as JSON, so the live chart and the first chart differed.
  const unset = { version: 1, locale: 'de-DE', charts: [{ name: 'sales', ...kpi, options: { locale: undefined } }] };
  expect((await parseChartSpec(unset)).request.options?.locale).toEqual({ language: 'de-DE' });
  const begun = beginSpecParse(unset);
  await loadChartTypes(begun.types, { schemas: true, cores: false });
  expect(begun.finish().request.options?.locale).toEqual({ language: 'de-DE' });
});

// The page key and the render key hash with fnv64 on 16-bit limbs. A slip in the carry would give the server and the
// browser keys that never meet, so a prepared chart would never show; the BigInt form of FNV-1a 64 is the reference.
it('hashes as 64-bit FNV-1a over UTF-8', async () => {
  const { fnv64 } = await import('../src/react/canonicalJson');
  const reference = (text: string) => {
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    return hash.toString(16).padStart(16, '0');
  };
  const texts = ['', 'a', '{"data":[1,2,3]}', 'Umsatz € 😀', '\ud800 lone', 'x'.repeat(5000)];
  for (let seed = 1; texts.length < 300; seed = seed * 48271 % 2147483647) {
    texts.push(String.fromCodePoint(...Array.from({ length: seed % 40 }, (_, i) => (seed * (i + 7)) % 0x10ffff % 0xd7ff + 1)));
  }
  for (const text of texts) expect(fnv64(text)).toBe(reference(text));
});
