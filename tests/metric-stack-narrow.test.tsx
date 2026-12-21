// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import '../src/core/charts';
import { render } from '../src/cli/render';
import { measure } from '../src/cli/measure';
import { GridChart } from '../src/react/charts/grid';
import { computeMetricStack } from '../src/core/charts/grid/metricStack';
import { metricStackFixtures } from '../src/core/charts/grid/metricStackFixtures';
import { claimsForChart } from '../src/core/claims/browser';
import { chartReading, chartRecords } from '../src/core/reading';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { renderSvg } from '../src/core/svg/renderSvg';
import type { Geometry } from '../src/core/types/scene';
import type { MetricStackDerived } from '../src/core/charts/grid/metricStackLayout';
import { loadHoverEngine } from '../src/react/useHover';
import { withStackFocus } from '../src/core/stackFocus';
import { contrastRatio } from '../src/core/color';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const categories = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map(label => ({ id: label.toLowerCase(), label }));
const data = {
  categories,
  measures: [
    { id: 'started', label: 'Started', values: [800, 1000, 1100, 900, 950, 1020] },
    { id: 'finished', label: 'Finished', values: [160, 170, 121, 150, 140, 160] },
  ],
  panels: [
    { id: 'volume', type: 'column', title: 'Started', unit: 'cases per month', measure: { sum: ['started'] }, readout: 'change' },
    { id: 'rate', type: 'line', title: 'Completion', unit: '% of started cases', measure: { numerator: ['finished'], denominator: 'started' }, readout: 'change' },
  ],
  windows: { base: { from: 'jan', to: 'feb', label: 'Jan–Feb' }, compare: { from: 'may', to: 'jun', label: 'May–Jun' } },
};
const body = (options: object) => render({ spec: { type: 'grid', data, options: { stack: {}, title: 'Starts rise', ...options } } }).body as { ok: boolean; errors?: { code: string; fix?: unknown[] }[] };

it('draws a metric stack on a 320 px card with each readout above its panel', () => {
  expect(body({ size: { width: 320 } }).ok).toBe(true);
  const svg = render({ spec: { type: 'grid', data, options: { stack: {}, title: 'Starts rise', size: { width: 320 } } }, return: ['svg'] }).body as { svg: string };
  expect(svg.svg).toContain('Starts rise');
  expect(svg.svg).toContain('cases per month');
});

// A dated running category with a blank axis label must still draw and keep its name in the reading and note.
it('draws a dated category with a blank axis label', () => {
  const stackData = {
    ...data,
    categories: categories.map(category => category.id === 'jun'
      ? { ...category, label: '', date: '2026-06-01', partial: true } : category),
    states: { partial: { panels: ['rate'] } },
    windows: { ...data.windows, compare: { from: 'may', to: 'may', label: 'May' } },
  };
  const drawn = render({ spec: { type: 'grid', data: stackData, options: { stack: {}, size: { width: 720 } } }, return: ['svg', 'reading'] }).body;
  expect(drawn.ok, JSON.stringify(drawn.errors)).toBe(true);
  expect(drawn.svg).toContain('data-id="volume:bar:jun:0"');
  expect(drawn.svg).toContain('data-id="label:volume:value:jun"');
  expect(drawn.reading).toMatchObject({
    values: { withoutNumber: expect.arrayContaining([expect.objectContaining({ label: 'Completion / jun' })]) },
    notes: expect.arrayContaining([expect.objectContaining({ text: 'jun to date' })]),
  });
});

// Prevents blank category labels from hiding named ticks or printing their own axis text, and a hatched running period from standing without a word.
it('keeps sparse stack axis names and leaves blank labels empty, except for the words of a running period', () => {
  const draw = (names: string[], running = false, footnote?: string, width = 320) => {
    const stackData = {
      ...data,
      categories: names.map((label, i) => ({ id: `w${i + 1}`, label, partial: running && i === names.length - 1 })),
      measures: [
        { id: 'started', label: 'Started', values: names.map((_, i) => 80 + 3 * i) },
        { id: 'finished', label: 'Finished', values: names.map((_, i) => 35 + 2 * i) },
      ],
      panels: [{ ...data.panels[0]!, type: 'line' }, data.panels[1]!],
      windows: { base: { from: 'w1', to: 'w1', label: 'First week' }, compare: { from: 'w2', to: 'w2', label: 'Second week' } },
      states: footnote === undefined ? undefined : { partial: { panels: ['rate'], footnote } },
    };
    const { body: drawn } = render({ spec: { type: 'grid', data: stackData, options: { stack: {}, size: { width } } }, return: ['svg'] });
    expect(drawn.ok, JSON.stringify(drawn.errors)).toBe(true);
    return new DOMParser().parseFromString(drawn.svg as string, 'image/svg+xml');
  };
  const axis = (chart: Document) => Array.from(chart.querySelectorAll('[data-id^="label:stack:category:"]'), label => label.textContent);
  const weeks = ['Jan', '', '', '', 'Feb', '', '', '', 'Mar', '', '', ''];
  expect.soft(axis(draw(weeks)), 'three names on a narrow axis').toEqual(['Jan', 'Feb', 'Mar']);
  const running = ['Mar', 'Apr', ''];
  expect.soft(axis(draw(running, true)), 'running period without a footnote').toEqual(['Mar', 'Apr', 'to date']);
  const chart = draw(running, true, 'Last week still running.');
  const markers = Array.from(chart.querySelectorAll('text'), label => label.textContent).join('\n').match(/^1\)$| 1\)$/gm)?.length ?? 0;
  expect.soft({ axis: axis(chart), markers }, 'running period with a footnote').toEqual({ axis: ['Mar', 'Apr'], markers: 0 });
  expect.soft(chart.documentElement.textContent).toContain('Last week still running.');
  const namedWeeks = Array.from({ length: 12 }, (_, i) => `W${String(i + 1).padStart(2, '0')}`);
  expect.soft(axis(draw([...namedWeeks, ''], true, undefined, 420)).sort(), 'named weeks before an unnamed running period')
    .toEqual([...namedWeeks, 'to date']);
  // The words took the room of the name beside them and cut it to "Ja…".
  const months = ['September', '', '', '', 'October', '', '', '', 'January', ''];
  expect.soft(axis(draw(months, true, undefined, 340)).sort(), 'a name right before an unnamed running period')
    .toEqual(['January', 'October', 'September', 'to date']);
});

// Prevents the ticks of blank weeks from crossing printed week names.
it('keeps blank week ticks clear of printed names', () => {
  const names = ['5 Jan', '2 Feb', '2 Mar', '30 Mar', '27 Apr', '25 May', '22 Jun'];
  const weeks = Array.from({ length: 26 }, (_, i) => ({ id: `w${i + 1}`, label: i % 4 === 0 ? names[i / 4]! : '' }));
  const stackData = {
    ...data,
    categories: weeks,
    measures: [
      { id: 'started', label: 'Started', values: weeks.map((_, i) => 80 - i) },
      { id: 'finished', label: 'Finished', values: weeks.map((_, i) => 35 - i * 0.5) },
    ],
    windows: { base: { from: 'w1', to: 'w4', label: 'Jan' }, compare: { from: 'w23', to: 'w26', label: 'Jun' } },
  };
  const request = resolveChartRequest({ type: 'grid', data: stackData, options: { stack: {}, size: { width: 420 } } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const labels = geometry.labels.filter(label => !label.hidden && label.id.startsWith('stack:category:'));
  const axisTicks = geometry.axes[0]!.ticks;
  const tickLines = geometry.scene.flatMap(node => node.t === 'line' && node.part === 'categoryTick' ? [node.x1] : []);
  expect(labels).toHaveLength(names.length);
  expect(axisTicks).toHaveLength(weeks.length);
  const clearTicks = axisTicks.filter(tick => !tick.labelId && !labels.some(({ rect }) => tick.pos >= rect.x - 2 && tick.pos <= rect.x + rect.w + 2));
  expect(tickLines).toEqual(clearTicks.map(tick => tick.pos));
});

// A running period in a stack without a maturing cohort must keep its mark and wording without gaining a cohort key.
it('draws a running period without a cohort key in the CLI and React', async () => {
  const partialData = {
    ...data,
    categories: categories.map(category => category.id === 'jun' ? { ...category, partial: true } : category),
    windows: { ...data.windows, compare: { from: 'may', to: 'may', label: 'May' } },
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    for (const variant of ['default', 'focus'] as const) {
      const options = { stack: variant === 'focus' ? { variant } : {}, size: { width: 720 } };
      const result = render({ spec: { type: 'grid', data: partialData, options }, return: ['svg'] });
      expect(result.body, JSON.stringify(result.body.errors)).toMatchObject({ ok: true });
      const cli = new DOMParser().parseFromString(result.body.svg as string, 'image/svg+xml');
      await act(async () => root.render(createElement(GridChart as never, { data: partialData, ...options })));
      for (const [entry, chart] of [['CLI', cli], ['React', host]] as const) {
        const keys = Array.from(chart.querySelectorAll('[data-part="legendLabel"]'), label => label.textContent);
        expect.soft(keys, `${entry}, ${variant}`).toEqual([]);
        expect(chart.querySelector('[data-id="volume:outline:jun"]')).not.toBeNull();
        expect(chart.querySelector('[data-id="label:stack:category:jun"]')?.textContent).toBe('Jun to date');
      }
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it('refuses a plot height under its floor with a coded fix, in React as in the CLI', async () => {
  const options = { stack: { heights: [40, 40] }, size: { width: 900 } };
  expect(body(options).errors?.[0]).toMatchObject({ code: 'metric-stack-spacing', fix: [{ op: 'replace', path: '/options/stack/heights/0' }, { op: 'replace', path: '/options/stack/heights/1' }] });
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(createElement(GridChart as never, { data, ...options })));
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  expect(host.querySelector('[data-bp-refused]')?.getAttribute('data-bp-refused')).toBe('metric-stack-spacing');
  act(() => root.unmount());
});

// The patch raised one panel and left the next refused, and measure refused the patched height with the need of a wider class's larger type.
it('draws the heights its spacing patch advises, through render and measure', () => {
  const spec = { type: 'grid', data, options: { stack: { heights: [40, 40] }, title: 'Starts rise', size: { width: 900 } } };
  const fix = (body(spec.options).errors?.[0]?.fix ?? []) as { path: string; value: number }[];
  const heights = [40, 40];
  for (const op of fix) heights[Number(op.path.split('/').at(-1))] = op.value;
  const patched = { ...spec, options: { ...spec.options, stack: { heights } } };
  expect(body(patched.options).ok).toBe(true);
  expect((measure({ spec: patched }).body as { ok: boolean }).ok).toBe(true);
});

it('prints a change span in the unit of its marks, with the divide step in its claims', () => {
  const panel = { ...data.panels[0]!, divisor: 1000, decimals: 1 };
  const readout = computeMetricStack({ ...data, panels: [panel, data.panels[1]!] } as never).panels[0]!.readout;
  // Jan–Feb averages 900, May–Jun 985: the bars read 0.9 and 1.0 thousand, so the span does too.
  expect(readout.spanText).toBe('0.9 → 1.0');
  const claim = (key: string) => readout.claims.find(c => c.id === `stack:volume:${key}`)!;
  expect(claim('before:scaled')).toMatchObject({ op: 'ratio@1', inputs: [{ value: 900 }, { ref: 'divisor', value: 1000 }], output: { raw: 0.9 } });
  expect(claim('after')).toMatchObject({ op: 'round-decimals@1', inputs: [{ ref: 'stack:volume:after:scaled' }, { value: 1 }], output: { raw: 1, displayed: '1.0' } });
});

// Guards the 320 px refusal ("needs at least 448px") and an engine note added for the thinning.
it('thins values and names to every second category plus the latest value where a card is too narrow, and writes no note', () => {
  const months = Array.from({ length: 13 }, (_, i) => ({ id: `m${i}`, label: ['Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'][i]! }));
  const thin = {
    categories: months,
    measures: [
      { id: 'started', label: 'Started', values: months.map((_, i) => 100 + i * 7) },
      { id: 'finished', label: 'Finished', values: months.map((_, i) => i === 12 ? null : i === 11 ? 12 : 13 - i) },
    ],
    panels: [
      { id: 'volume', type: 'column', title: 'Started', unit: 'cases', measure: { sum: ['started'] }, readout: 'change' },
      { id: 'rate', type: 'line', title: 'Completion', unit: '%', measure: { numerator: ['finished'], denominator: 'started' }, readout: 'change' },
    ],
    windows: { base: { from: 'm0', to: 'm2', label: 'Q1' }, compare: { from: 'm6', to: 'm8', label: 'Q3' } },
  };
  const svgAt = (width: number) => (render({ spec: { type: 'grid', data: thin, options: { stack: {}, size: { width } } }, return: ['svg'] }).body as { svg: string }).svg;
  const shown = (svg: string, panel: string) => months.filter(m => svg.includes(`data-id="label:${panel}:value:${m.id}"`)).map(m => m.id);
  const wide = svgAt(480);
  expect(shown(wide, 'volume')).toHaveLength(13);
  const narrow = svgAt(320);
  // Counted back from the latest category. The rate's latest value (m11) always shows;
  // its neighbour m10 yields because the steep last segment crosses its slot. n/a stays at m12.
  expect(shown(narrow, 'volume')).toEqual(['m0', 'm2', 'm4', 'm6', 'm8', 'm10', 'm12']);
  expect(shown(narrow, 'rate')).toEqual(['m0', 'm2', 'm4', 'm6', 'm8', 'm11', 'm12']);
  expect(narrow.match(/data-part="categoryTick"/g)).toHaveLength(6);
  expect(narrow).not.toMatch(/every second/i);
});

// A value without a seat refused the whole stack, so a width between two drawn widths was refused.
it('warns when a value finds no seat on a 286 px phone card', () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-volume')!;
  const drawn = render({ spec: { type: 'grid', data: fixture.data, options: { ...fixture.options, size: { width: 286 } } } }).body as
    { ok: boolean; warnings: { code: string; detail?: { hidden?: string[] } }[]; notes: { text: string }[] };
  expect(drawn.ok).toBe(true);
  expect(drawn.warnings.find(w => w.code === 'label-hidden')?.detail?.hidden).toContain('conversion:value:2026-09');
});

// A stack solved its labels at density 'full' whatever labelDensity said, and refused at every width when line values collided.
it("draws a long line panel under labelDensity 'minimal' with its latest value, at every width", () => {
  const weeks = Array.from({ length: 53 }, (_, i) => ({ id: `w${i + 1}`, label: `W${i + 1}` }));
  const long = {
    categories: weeks,
    measures: [
      { id: 'started', label: 'Started', values: weeks.map((_, i) => 900 + (i * 37) % 180) },
      { id: 'finished', label: 'Finished', values: weeks.map((_, i) => 80 + (i * 53) % 40) },
    ],
    panels: data.panels,
    windows: { base: { from: 'w1', to: 'w4', label: 'Jan' }, compare: { from: 'w44', to: 'w47', label: 'Nov' } },
  };
  for (const width of [1184, 1600, 2400]) {
    const drawn = render({ spec: { type: 'grid', data: long, options: { stack: {}, title: 'Weekly cases', labelDensity: 'minimal', size: { width } } }, return: ['svg'] }).body as
      { ok: boolean; svg: string };
    expect(drawn.ok, `${width} px`).toBe(true);
    expect(drawn.svg, `${width} px`).toContain('data-id="label:rate:value:w53"');
    expect(drawn.svg, `${width} px`).not.toContain('data-id="label:rate:value:w20"');
  }
});

// Under 'minimal' the values the density gate drops counted as lost labels, so an authored wide gutter that fits gave way to the default.
it("keeps an authored wide gutter under labelDensity 'minimal'", () => {
  const drawn = render({ spec: { type: 'grid', data, options: { stack: { columnOverrides: { gutter: { width: 240 } } }, title: 'Starts rise', labelDensity: 'minimal', size: { width: 1200 } } } }).body as
    { ok: boolean; warnings: { code: string }[] };
  expect(drawn.ok).toBe(true);
  expect(drawn.warnings.map(w => w.code)).not.toContain('generated-column-width-capped');
});

it('rounds a rate span once, from the unrounded window rate, at the panel decimals', () => {
  // Jan–Feb: 149 of 10,000 is 1.49%; May–Jun: 12,345 of 100,000 is 12.345%.
  const rates = {
    categories: data.categories,
    measures: [
      { id: 'started', label: 'Started', values: [5000, 5000, 1000, 1000, 50000, 50000] },
      { id: 'finished', label: 'Finished', values: [70, 79, 10, 10, 6170, 6175] },
    ],
    panels: [data.panels[0]!, { ...data.panels[1]!, decimals: 0 }],
    windows: data.windows,
  };
  expect(computeMetricStack(rates as never).panels[1]!.readout.spanText).toBe('1% → 12%');
  const two = computeMetricStack({ ...rates, panels: [data.panels[0]!, { ...data.panels[1]!, decimals: 2 }] } as never).panels[1]!.readout;
  expect(two.spanText).toBe('1.49% → 12.35%');
  expect(two.claims.find(c => c.id === 'stack:rate:after')).toMatchObject({ op: 'round-decimals@1', inputs: [{ ref: 'stack:rate:compare:raw' }, { value: 2 }] });
});

// A rate panel with decimals printed the difference of rates already rounded to one decimal: 0.85% to 0.74% read −0.2pp.
it('computes a rate change headline from the unrounded window rates, at the decimals of its span', () => {
  const change = (finished: number[], started: number, decimals: number) => computeMetricStack({
    categories: data.categories,
    measures: [
      { id: 'started', label: 'Started', values: Array(6).fill(started) },
      { id: 'finished', label: 'Finished', values: finished },
    ],
    panels: [data.panels[0]!, { ...data.panels[1]!, decimals }],
    windows: data.windows,
  } as never).panels[1]!.readout;
  const one = change([85, 85, 80, 80, 74, 74], 10_000, 1);
  expect([one.headline, one.headlineText, one.spanText]).toEqual([-0.1, '−0.1pp', '0.9% → 0.7%']);
  const two = change([276, 276, 270, 270, 272.5, 272.5], 50_000, 2);
  expect([two.headline, two.headlineText, two.spanText]).toEqual([-0.01, '−0.01pp', '0.55% → 0.55%']);
  expect(two.claims.find(c => c.id === 'stack:rate:headline')).toMatchObject({ inputs: [{ ref: 'stack:rate:change:raw' }, { value: 2 }] });
});

// Guards a refusal at every width: a panel key whose measure labels are wider than the 320 px gutter cap used to be unbreakable.
it('wraps long panel-key labels to the key width instead of refusing', () => {
  const long = {
    ...data,
    measures: [
      { id: 'kept', label: 'Cases still retained after the full observation window', values: [500, 600, 640, 520, 560, 610] },
      { id: 'lost', label: 'Cases no longer retained after the full observation window', values: [300, 400, 460, 380, 390, 410] },
      data.measures[1]!,
    ],
    panels: [{ ...data.panels[0]!, measure: { sum: ['kept', 'lost'] } }, { ...data.panels[1]!, measure: { numerator: ['finished'], denominator: 'kept' } }],
  };
  const body = render({ spec: { type: 'grid', data: long, options: { stack: {}, size: { width: 900 } } }, return: ['svg'] }).body as { ok: boolean; svg?: string };
  expect(body.ok).toBe(true);
  expect(body.svg).not.toContain('…');
});

// Guards an ellipsis cut: a key label with one word wider than the key area lost its full name.
// The character break also lost the authored newline and split words a no-break space joins.
it('breaks a key word wider than its area between characters and keeps every character', () => {
  const word = 'Customersatisfactionsurveyparticipantfeedbackresponsecompletionrate';
  const compound = { ...data, measures: [{ id: 'kept', label: `Kept 12\u00A0k\n${word}`, values: [500, 600, 640, 520, 560, 610] }, { id: 'lost', label: 'Lost', values: [300, 400, 460, 380, 390, 410] }, data.measures[1]!],
    panels: [{ ...data.panels[0]!, measure: { sum: ['kept', 'lost'] } }, { ...data.panels[1]!, measure: { numerator: ['finished'], denominator: 'kept' } }] };
  const body = render({ spec: { type: 'grid', data: compound, options: { stack: {}, size: { width: 900 } } }, return: ['svg'] }).body as { ok: boolean; svg: string };
  expect(body.ok).toBe(true);
  expect(body.svg).not.toContain('…');
  const label = body.svg.match(/data-id="label:volume:key:kept:label"[^>]*>(.*?)<\/text>/)![1]!;
  const lines = [...label.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map(m => m[1]).filter(line => line !== ' ');
  expect(lines[0]).toBe('Kept 12\u00A0k');
  const broken = lines.slice(1);
  expect(broken.length).toBeGreaterThan(1);
  // Each line the word breaks off ends with a hyphen; without them the lines spell the word.
  expect(broken.slice(0, -1).every(line => line!.endsWith('-'))).toBe(true);
  expect(broken.map(line => line!.replace(/-$/, '')).join('')).toBe(word);
});

// A provisional stacked column in a grey theme drew both segments' stripes on one grey (notation-dark #606060 and #5E5E5E); notation-dark has no golden.
it('keeps the stripes of a hatched stack a grey step apart in notation and notation-dark', async () => {
  const { getFixtures } = await import('../src/fixtures');
  const { palettePerceptualDistance } = await import('../src/core/themeRules');
  const fixture = getFixtures('grid').find(f => f.id === 'metric-stack-volume')!;
  for (const theme of ['notation', 'notation-dark']) {
    const { svg } = render({ spec: { type: 'grid', data: fixture.data, options: { ...fixture.options, theme, size: { width: 480 } } }, return: ['svg'] }).body as { svg: string };
    const stripes = [...new Set([...svg.matchAll(/<pattern [^>]*>.*?stroke="([^"]+)".*?<\/pattern>/g)].map(m => m[1]!))];
    const apart = Math.max(...stripes.flatMap(a => stripes.map(b => palettePerceptualDistance(a, b, 'normal'))));
    expect(apart, `${theme}: ${stripes.join(' ')}`).toBeGreaterThanOrEqual(24);
  }
});

// A fixed 16:9 slide used to refuse a three-panel stack ("needs 1263 x 867") because default plot heights only grew.
// A height that only the larger type cannot hold draws in the smaller type; a height that no type holds is refused.
it('draws a three-panel stack on a fixed 1184 x 528 canvas, in the smaller type at 380 px, and refuses below its stated floor', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `M${i + 1}` }));
  const slide = {
    categories: months,
    measures: [
      { id: 'intake', label: 'Intake', values: months.map((_, i) => 2400 + ((i * 137) % 600)) },
      { id: 'kept', label: 'Retained', values: months.map((_, i) => 300 + ((i * 211) % 420)) },
      { id: 'lost', label: 'Lost', values: months.map((_, i) => 60 + ((i * 53) % 130)) },
    ],
    panels: [
      { id: 'volume', type: 'column', title: 'New enquiries', unit: 'thousand per month', measure: { sum: ['intake'] }, divisor: 1000, decimals: 1, readout: 'change' },
      { id: 'done', type: 'column', title: 'Completed', unit: 'outcomes', measure: { sum: ['kept', 'lost'] }, readout: 'change' },
      { id: 'rate', type: 'line', title: 'Conversion', unit: '% of enquiries', measure: { numerator: ['kept', 'lost'], denominator: 'intake' }, readout: 'change', emphasis: true },
    ],
    windows: { base: { from: 'm0', to: 'm2', label: 'Q1' }, compare: { from: 'm9', to: 'm11', label: 'Q4' } },
  };
  const at = (height: number) => render({ spec: { type: 'grid', data: slide, options: { stack: {}, title: 'Slide stack', size: { width: 1184, height } } } }).body as { ok: boolean; errors?: { code: string; expected?: { minimum: { height: number } } }[] };
  expect(at(528).ok).toBe(true);
  expect(at(380).ok).toBe(true);
  const refused = at(300).errors![0]!;
  expect(refused.code).toBe('size-below-floor');
  const floor = refused.expected!.minimum.height;
  expect(floor).toBeLessThan(528);
  expect(at(floor).ok).toBe(true);
});

const stackSpec = (stack: object, width = 960) => ({ type: 'grid', data, options: { stack, title: 'Starts rise', size: { width } } });

// A hidden readout part must not stay behind in the claims and records that hosts and agents read.
it('leaves no claim, method line or reading for hidden readout parts', () => {
  const { svg, reading } = render({ spec: stackSpec({ columnVisibility: { headline: false, span: false } }), return: ['svg', 'reading'] }).body as { svg: string; reading: { metricStack: { readouts: { claims: unknown[]; headlineText: string; spanText: string }[] } } };
  expect(svg).not.toContain('Change: average');
  expect(reading.metricStack.readouts.every(readout => readout.claims.length === 0 && readout.headlineText === '' && readout.spanText === '')).toBe(true);
  const spanOnly = render({ spec: stackSpec({ columnVisibility: { headline: false } }), return: ['reading'] }).body as { reading: { metricStack: { readouts: { claims: { id: string }[] }[] } } };
  const ids = spanOnly.reading.metricStack.readouts[0]!.claims.map(claim => claim.id);
  expect(ids).toContain('stack:volume:after');
  expect(ids).not.toContain('stack:volume:headline');
});

// A warning that points at options.columnVisibility sends the author to a key the grid refuses.
it('warns on wrong gutter ids under options.stack, keeps the name, and refuses the keys on a panel grid', () => {
  const warnings = (render({ spec: stackSpec({ columnVisibility: { name: false, value: false }, columnOverrides: { plot: { width: 300 } }, columnOrder: ['gutters'] }) }).body as { warnings: { code: string; path?: string; field?: string[] }[] }).warnings;
  const named = warnings.filter(warning => warning.code.startsWith('generated-'));
  expect(named.map(warning => warning.code).sort()).toEqual(['generated-id-unknown', 'generated-id-unknown', 'generated-id-unknown', 'generated-name-column-kept']);
  expect(named.every(warning => warning.path?.startsWith('/options/stack/'))).toBe(true);
  const panelGrid = render({ spec: { type: 'grid', data: { panels: [{ id: 'a', type: 'column', data: { categories: [{ id: 'x', label: 'X' }], series: [{ id: 's', label: 'S', values: [1] }] } }] }, options: { stack: { columnOrder: ['plot'] } } } }).body as { ok: boolean };
  expect(panelGrid.ok).toBe(false);
});

// A gutter wider than the canvas would otherwise move the readouts above the panels or refuse the chart.
it('caps a wide gutter and floors a narrow one with a warning, and ignores it above the panels', () => {
  const codes = (stack: object, width?: number) => { const b = render({ spec: stackSpec(stack, width) }).body as { ok: boolean; warnings: { code: string }[] }; expect(b.ok).toBe(true); return b.warnings.map(warning => warning.code); };
  expect(codes({ columnOverrides: { gutter: { width: 5000 } } })).toContain('generated-column-width-capped');
  expect(codes({ columnOverrides: { gutter: { width: 10 } } })).toContain('generated-column-width-floored');
  expect(codes({ columnOverrides: { gutter: { width: 200 } }, columnOrder: ['plot', 'gutter'] }, 320).filter(code => code === 'option-ignored')).toHaveLength(2);
});

// The React entry reads options.stack on its own path; a dropped key would show a different chart on screen than in an export.
it('draws the gutter settings in React as in the CLI', async () => {
  const stack = { columnVisibility: { unit: false }, columnOrder: ['plot', 'gutter'] };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(GridChart as never, { data, stack, title: 'Starts rise', size: { width: 960 } })); });
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  const onScreen = host.querySelector('svg')!.textContent!;
  expect(onScreen).not.toContain('cases per month');
  expect(onScreen).toContain('Started');
  await act(async () => { root.unmount(); });
  host.remove();
});

// A gutter wide enough to take the room of the value labels refused the chart, though the spec without the width draws.
it('never refuses for an authored gutter width, at the cap or past it', () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-steps')!;
  for (const [spec, widths] of [[{ data, options: {} }, [720, 960]], [{ data: fixture.data, options: fixture.options }, [960, 1180]]] as const) {
    for (const canvas of widths) for (const gutter of [canvas * 0.6, canvas * 0.75, canvas * 0.95, 5000]) {
      const options = spec.options as { stack?: object };
      const drawn = render({ spec: { type: 'grid', data: spec.data, options: { title: 'Steps', ...options, stack: { ...options.stack, columnOverrides: { gutter: { width: gutter } } }, size: { width: canvas } } } }).body as { ok: boolean; warnings: { code: string }[] };
      expect(drawn.ok, `${canvas} ${gutter}`).toBe(true);
    }
  }
});

// The method line named the remaining-per-100 chain after the span that prints it was hidden.
it('names only the figures that print in the method line', () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-steps')!;
  const line = (columnVisibility: object) => (render({ spec: { type: 'grid', data: fixture.data, options: { ...fixture.options, stack: { columnVisibility } } }, return: ['svg'] }).body as { svg: string }).svg;
  expect(line({ headline: false })).toContain('Left: remaining per 100<');
});

// The span prints the averages with the headline hidden, so the line named a change that no figure shows.
it('drops only the word Change from the method line when the headline is hidden', () => {
  const fixture = metricStackFixtures.find(f => f.data.windows && f.data.panels.some(panel => panel.readout === 'change'))!;
  const line = (columnVisibility: object, language: string) => (render({ spec: { type: 'grid', data: fixture.data, options: { ...fixture.options, locale: { language }, stack: { ...fixture.options?.stack, columnVisibility } } }, return: ['svg'] }).body as { svg: string }).svg;
  expect(line({ headline: false }, 'en')).toContain('>Average per ');
  expect(line({ headline: false }, 'en')).not.toContain('Change: average');
  expect(line({ headline: false }, 'de')).toContain('>Mittelwert je ');
  expect(line({ headline: false }, 'de')).not.toContain('Änderung:');
  expect(line({}, 'en')).toContain('Change: average');
});

// A third stacked panel drew both of its measures in the same faint wash, so its key could not tell them apart.
it('gives each stacked panel two different segment paints, also a later one and one that mixes earlier measures', () => {
  const twoUp = (a: number, b: number) => categories.map((_, i) => a + b * i);
  const stacked = {
    categories,
    measures: ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, label: `Part ${id}`, values: twoUp(100 + 10 * i, 3) })),
    // The last panel mixes measures that earlier panels keyed: they must stay apart too.
    panels: ['ab', 'cd', 'ef', 'ac'].map(id => ({ id, type: 'column', title: `Panel ${id}`, unit: 'cases', measure: { sum: [id[0], id[1]] }, readout: 'change' })),
    windows: { base: { from: 'jan', to: 'feb', label: 'Jan–Feb' }, compare: { from: 'may', to: 'jun', label: 'May–Jun' } },
  };
  for (const theme of ['bridge', 'bridge-dark']) {
    const { svg } = render({ spec: { type: 'grid', theme, data: stacked, options: { stack: {}, size: { width: 900 } } }, return: ['svg'] }).body as { svg: string };
    const fill = (id: string) => svg.match(new RegExp(`data-id="${id}"[^>]*fill="([^"]+)"`))?.[1];
    for (const [p, x, y] of [['ab', 'a', 'b'], ['cd', 'c', 'd'], ['ef', 'e', 'f'], ['ac', 'a', 'c']]) {
      expect(fill(`${p}:key:${x}`)).toBeDefined();
      expect(fill(`${p}:key:${x}`)).not.toBe(fill(`${p}:key:${y}`));
    }
  }
});

// Shares rounded one by one print 33% three times for three equal parts; the key of a stacked panel must add up to 100.
it('keys the shares of a stacked panel in whole percent that add up to 100', () => {
  const stack = {
    categories: [{ id: 'w1', label: 'Week 1' }, { id: 'w2', label: 'Week 2' }],
    measures: [
      { id: 'a', label: 'A', values: [10, 20] }, { id: 'b', label: 'B', values: [10, 20] }, { id: 'c', label: 'C', values: [10, 20] },
    ],
    panels: [
      { id: 'all', type: 'column', title: 'All', unit: 'per week', measure: { sum: ['a', 'b', 'c'] }, readout: 'change' },
      { id: 'a', type: 'column', title: 'A', unit: 'per week', measure: { sum: ['a'] }, readout: 'change' },
    ],
    windows: { base: { from: 'w1', to: 'w1', label: 'Week 1' }, compare: { from: 'w2', to: 'w2', label: 'Week 2' } },
  };
  const panel = computeMetricStack(stack as never, undefined, undefined, true).panels[0]!;
  expect(panel.shares!.map(share => share.text)).toEqual(['34%', '33%', '33%']);
  const claims = panel.shares!.map(share => panel.readout.claims.find(claim => claim.id === share.claimId)!);
  expect(claims.reduce((sum, claim) => sum + claim.output.raw!, 0)).toBe(100);
});

// A segment share without room prints nowhere, so a reading that calls it visible states a number the chart never shows.
it('reports a segment share as visible only where the drawing prints it, at rest and under a moved focus', () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-focus-shares')!;
  const measures = (fixture.data.panels[1]!.measure as { sum: string[] }).sum;
  for (const options of [fixture.options, withStackFocus(fixture.options!, '2026-03')]) {
    const { svg, reading } = render({ spec: { type: 'grid', data: fixture.data, options }, return: ['svg', 'reading'] }).body as
      { svg: string; reading: { derived: { claimId: string; op: string; visible: boolean }[] } };
    const visible = reading.derived.filter(d => d.op === 'round-sum-consistent@1' && d.claimId.includes(':segment:') && d.visible).map(d => d.claimId).sort();
    const drawn = [...svg.matchAll(/data-id="label:orders:share:([^:"]+):(\d+)"/g)].map(([, at, si]) => `stack:orders:segment:${at}:${measures[Number(si)]}`).sort();
    expect(drawn.length).toBeGreaterThan(0);
    expect(visible).toEqual(drawn);
  }
});

const runningData = {
  ...data,
  categories: categories.map(category => category.id === 'jun' ? { ...category, partial: true } : category),
  windows: { ...data.windows, compare: { from: 'may', to: 'may', label: 'May' } },
};

// A running period looked like a change against a finished period when it got focus.
it('shows only to-date values when a running period gets focus', () => {
  const stackData = {
    ...runningData,
    panels: [
      { ...data.panels[0]!, measure: { sum: ['started', 'finished'] } },
      { ...data.panels[1]!, decimals: 1 },
      { id: 'per', type: 'line', title: 'Starts per completion', unit: 'cases', measure: { ratio: ['started'], per: 'finished' }, readout: 'change', decimals: 2 },
    ],
  };
  for (const toDate of [undefined, '']) {
    const options = withStackFocus({ stack: { variant: 'focus' }, strings: { toDate }, size: { width: 720 } }, 'jun');
    const request = resolveChartRequest({ type: 'grid', data: stackData, options });
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const claims = claimsForChart('grid', geometry);
    const records = chartRecords({ type: 'grid', request, geometry, claims });
    const reading = chartReading({ name: 'grid', type: 'grid', request, geometry, claims, records });
    const chart = new DOMParser().parseFromString(renderSvg(geometry, request.theme, { claims }), 'image/svg+xml');
    const label = (id: string) => chart.querySelector(`[data-id="label:${id}"]`)?.textContent;
    const words = toDate ?? 'to date';
    for (const [id, , value] of [['volume', 'Started', '1,180'], ['rate', 'Completion', '15.7%'], ['per', 'Starts per completion', '6.38']]) {
      expect(label(`${id}:after`)).toBe(value);
      expect.soft(label(`${id}:headline`)).toBeUndefined();
      expect.soft(label(`${id}:from`)).toBeUndefined();
      expect.soft(label(`${id}:before`)).toBeUndefined();
      expect.soft(label(`${id}:base-value`)).toBeUndefined();
      expect.soft(label(`${id}:to-date`)).toBe(words || undefined);
      const record = records.records?.find(record => record.target.panel === id && record.target.owner.categoryId === 'jun');
      expect.soft(record).toMatchObject({ value: { displayed: id === 'rate' ? '15.7' : value }, comparisons: [],
        fields: words ? [{ key: 'state', value: { raw: words } }] : [] });
    }
    expect.soft(label('volume:key:started:share')).toBe('86%');
    expect.soft(label('stack:focus')).toBe('Jun');
    expect.soft(label('stack:against')).toBeUndefined();
    expect.soft(label('stack:averages')).toBeUndefined();
    expect.soft(reading.metricStack?.readouts).toMatchObject([
      { panelId: 'volume', headline: null, before: null, after: 1180, headlineText: '', spanText: '' },
      { panelId: 'rate', headline: null, before: null, after: 15.7, headlineText: '', spanText: '' },
      { panelId: 'per', headline: null, before: null, after: 6.38, headlineText: '', spanText: '' },
    ]);
    expect.soft(claims.map(claim => claim.id).filter(id => /:(base|before|change|headline)(:|$)/.test(id))).toEqual([]);
  }
});

// The to-date line moved the plots when the headline and span were hidden.
it('keeps the plots in place when the comparison columns are hidden', () => {
  const stackData = { ...runningData, panels: [{ ...data.panels[0]!, measure: { sum: ['started', 'finished'] } }, data.panels[1]!] };
  const stack = { variant: 'focus', heights: [110, 110], columnVisibility: { headline: false, span: false } };
  const layoutAt = (category: string) => {
    const options = withStackFocus({ stack, size: { width: 1000 } }, category);
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: stackData, options })));
    const { gutterWidth, panels } = (geometry.derived as { metricStack: MetricStackDerived }).metricStack;
    return { size: geometry.size, gutterWidth, plots: panels.map(panel => panel.plot) };
  };
  expect(layoutAt('jun')).toEqual(layoutAt('may'));
});

// A currency sign on the running record's display text kept the hover card from adding the unit word.
it('keeps the bare display number for a running record with a currency unit word', () => {
  const stackData = { ...runningData, panels: [{ ...data.panels[0]!, unit: '$ thousand', divisor: 1000, decimals: 1 }, data.panels[1]!] };
  const options = withStackFocus({ stack: { variant: 'focus' }, size: { width: 1000 } }, 'jun');
  const request = resolveChartRequest({ type: 'grid', data: stackData, options });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const { records } = chartRecords({ type: 'grid', request, geometry, claims: [] });
  const record = records?.find(record => record.target.panel === 'volume' && record.target.owner.categoryId === 'jun');
  expect(record?.value).toMatchObject({ displayed: '1.0', unit: '$ thousand' });
});

// Hover redraws the focus look for the hovered week; a plot that moved under the pointer would shift the very column it points at.
it('moves the focus look to the hovered category in React and keeps every plot in place', async () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-focus')!;
  // jsdom lays out no SVG: the chart sits at the page origin at its own size.
  vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGSVGElement) {
    const [, , width = 0, height = 0] = (this.getAttribute('viewBox') ?? '').split(' ').map(Number);
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON() {} };
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const drawn: Geometry[] = [];
  const stackOf = () => drawn.at(-1)!.derived as { metricStack: MetricStackDerived };
  const header = () => host.querySelector('[data-id="label:stack:focus"]')?.textContent;
  await act(async () => { root.render(createElement(GridChart as never, { data: fixture.data, ...fixture.options, hover: true, onGeometry: (g: Geometry) => drawn.push(g) })); await loadHoverEngine(); });
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  const rest = stackOf().metricStack, plots = rest.panels.map(p => p.plot);
  expect(header()).toBe(fixture.data.windows!.compare.label);
  const move = (category: number, y: number) => {
    const event = new Event('pointermove', { bubbles: true }), now = stackOf().metricStack.focusBand!;
    Object.assign(event, { pointerType: 'mouse', clientX: now.x + (category + 0.5) * now.w / fixture.data.categories.length, clientY: y });
    act(() => host.querySelector('svg')!.dispatchEvent(event));
  };
  // In the gap between the first two panels, over week 11.
  move(10, plots[1]!.y - 4);
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  expect(header()).toBe(fixture.data.categories[10]!.label);
  expect(stackOf().metricStack.panels.map(p => p.plot)).toEqual(plots);
  expect(host.querySelector('[data-id="stack:focus-rule"]')).not.toBeNull();
  expect(document.querySelector('[data-part="interaction-card"]')).toBeNull();
  act(() => host.querySelector('[data-bp-hover]')!.dispatchEvent(Object.assign(new Event('pointerout', { bubbles: true }), { pointerType: 'mouse' })));
  await act(async () => { await new Promise(done => setTimeout(done, 200)); });
  expect(header()).toBe(fixture.data.windows!.compare.label);
  // With margin 0 on all four sides, as a dashboard host sets it, a focus value at the last week once passed the
  // canvas edge: the value labels were dropped and every plot moved left, so the plots jumped as the focus moved.
  await act(async () => { root.render(createElement(GridChart as never, { data: fixture.data, ...fixture.options, margin: { top: 0, right: 0, bottom: 0, left: 0 }, hover: true, onGeometry: (g: Geometry) => drawn.push(g) })); });
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  const flush = stackOf().metricStack.panels.map(p => p.plot), last = fixture.data.categories.length - 1;
  const labelled = (category: number) => fixture.data.panels.every(p => host.querySelector(`[data-id="label:${p.id}:value:${fixture.data.categories[category]!.id}"]`) !== null);
  expect(labelled(last)).toBe(true);
  for (const category of [0, 15, last]) {
    move(category, flush[0]!.y + 10);
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    expect(header()).toBe(fixture.data.categories[category]!.label);
    expect(stackOf().metricStack.panels.map(p => p.plot)).toEqual(flush);
    expect(labelled(category)).toBe(true);
  }
  await act(async () => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
});

// One category with more finished than started cases refused the whole chart, though only a step chain needs parts of a whole.
it('prints a rate above 100% as computed and refuses it only in a step chain', () => {
  const over = { ...data, measures: [data.measures[0]!, { ...data.measures[1]!, values: [160, 170, 121, 936, 140, 160] }] };
  const { svg } = render({ spec: { type: 'grid', data: over, options: { stack: {}, size: { width: 720 } } }, return: ['svg'] }).body as { svg: string };
  expect(svg).toMatch(/data-id="label:rate:value:apr"[^>]*>(?:<[^>]*>)*104</);
  const { windows: _, ...chain } = { ...over, panels: [
    { ...data.panels[1]!, readout: { base: 'started' } },
    { id: 'again', type: 'line', title: 'Again', unit: '%', measure: { numerator: ['started'], denominator: 'finished' }, readout: { base: 'started' } },
  ] };
  expect(render({ spec: { type: 'grid', data: chain, options: { stack: {} } } }).body).toMatchObject({ ok: false });
});

// Crowded focus columns dropped the value of the latest one and kept older ones.
it('prints the latest value of a crowded focus window in a column panel', () => {
  const weeks = Array.from({ length: 26 }, (_, i) => ({ id: `W${i + 1}` }));
  const stack = {
    categories: weeks,
    measures: ['a', 'b'].map((id, k) => ({ id, label: id, values: weeks.map((_, i) => 21000 + 700 * i + k) })),
    panels: ['a', 'b'].map(id => ({ id, type: 'column', title: `Panel ${id}`, unit: 'cases', measure: { sum: [id] }, readout: 'change' })),
    windows: { base: { from: 'W1', to: 'W4', label: 'W1–W4' }, compare: { from: 'W23', to: 'W26', label: 'W23–W26' } },
  };
  const { svg } = render({ spec: { type: 'grid', data: stack, options: { stack: { variant: 'focus' }, size: { width: 1000 } } }, return: ['svg'] }).body as { svg: string };
  expect(svg).toContain('data-id="label:a:value:W26"');
});

// A taller column beside the latest one took the only seat of its value, so the newest number went missing.
it('lifts the latest column value over a taller neighbour column', () => {
  const weeks = Array.from({ length: 40 }, (_, i) => ({ id: `W${i + 1}` }));
  const stack = {
    categories: weeks,
    measures: [{ id: 'a', label: 'a', values: weeks.map((_, i) => i === 38 ? 1346 : 1083) }, { id: 'b', label: 'b', values: weeks.map(() => 40) }],
    panels: [{ id: 'a', type: 'column', title: 'Panel a', unit: 'cases', measure: { sum: ['a'] }, readout: 'change' },
      { id: 'rate', type: 'line', title: 'Rate', unit: '%', measure: { numerator: ['b'], denominator: 'a' }, readout: 'change' }],
    windows: { base: { from: 'W1', to: 'W4', label: 'W1–W4' }, compare: { from: 'W37', to: 'W40', label: 'W37–W40' } },
  };
  const { svg } = render({ spec: { type: 'grid', data: stack, options: { stack: {}, size: { width: 900 } } }, return: ['svg'] }).body as { svg: string };
  const value = Number(svg.match(/data-id="label:a:value:W40"[^>]*? y="([^"]+)"/)![1]);
  expect(value).toBeLessThan(Number(svg.match(/data-id="a:bar:W39:0"[^>]*? y="([^"]+)"/)![1]));
});

// A light brand accent printed the headline of the emphasised panel at 1.5:1 on the page.
it('prints the headline of an emphasised panel at the text contrast floor under a light accent', () => {
  const emphasised = { ...data, panels: [data.panels[0]!, { ...data.panels[1]!, emphasis: true }] };
  const { svg } = render({ spec: { type: 'grid', theme: { preset: 'bridge', overrides: { color: { focus: '#FFC72C' } } }, data: emphasised, options: { stack: {}, size: { width: 720 } } }, return: ['svg'] }).body as { svg: string };
  const ink = svg.match(/data-id="label:rate:headline"[^>]*?fill="([^"]+)"/)![1]!;
  expect(contrastRatio(ink, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  expect(svg.match(/data-id="rate:point:jan"[^>]*?fill="([^"]+)"/)![1]).toBe('#FFC72C');
});

// A period of one narrow category printed a bare ellipsis for its name, and no warning named it.
it('prints a short period name beside its span, or reports it, and never prints an ellipsis alone', () => {
  const days = Array.from({ length: 33 }, (_, i) => ({ id: `d${i + 1}`, label: `${i + 1}` }));
  const names = (spans: [number, number, string][]) => {
    const stack = {
      categories: days,
      measures: ['a', 'b'].map(id => ({ id, label: id, values: days.map((_, i) => 100 + i % 4) })),
      panels: ['a', 'b'].map(id => ({ id, type: 'column', title: `Panel ${id}`, unit: 'cases', measure: { sum: [id] }, readout: 'change' })),
      windows: { base: { from: 'd2', to: 'd8', label: 'Early' }, compare: { from: 'd20', to: 'd26', label: 'Late' } },
      periods: spans.map(([from, to, label]) => ({ from: `d${from}`, to: `d${to}`, label })),
    };
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: stack, options: { stack: {}, size: { width: 720 } } } as never)));
    return {
      printed: geometry.labels.filter(label => label.id.startsWith('stack:period:') && !label.hidden).map(label => (label.lines ?? [label.text]).join(' ')),
      warned: geometry.warnings.find(warning => warning.code === 'label-hidden')?.detail?.hidden,
    };
  };
  expect(names([[1, 1, 'Dec'], [2, 32, 'January'], [33, 33, 'Feb']]).printed).toEqual(['Dec', 'January', 'Feb']);
  const crowded = names([[1, 15, 'January'], [16, 16, 'Holiday'], [17, 17, 'Break'], [18, 33, 'February']]);
  expect(crowded.printed).toEqual(['January', 'Holiday', 'February']);
  expect(crowded.warned).toContain('stack:period:2');
});

// Heights under a readout's need moved every readout above its plot and made the chart taller without a word.
it('says which panel height moves the readouts above the plots, and names heights that keep them beside', () => {
  const fixture = metricStackFixtures.find(f => f.id === 'metric-stack-volume')!;
  const moved = (heights: number[], width = 960) => {
    const { warnings } = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: fixture.data, options: { ...fixture.options, stack: { heights }, size: { width } } } as never)));
    return warnings.find(warning => warning.code === 'metric-stack-readouts-above');
  };
  const warning = moved([200, 150, 130])!;
  expect(warning).toMatchObject({ severity: 'info', message: expect.stringContaining("'completed'") });
  expect(moved(JSON.parse(warning.suggest!.match(/\[.*?\]/)![0]) as number[])).toBeUndefined();
  // On a phone card the width moves them, so no height would bring them back.
  expect(moved([200, 150, 130], 320)).toBeUndefined();
});
