/**
 * Names that stand upright at the reader floor size must not rotate. A full slide drew eight
 * category names turned 45° (column, variance) or -90° (pareto) and cut to a few letters,
 * because one long word or one hyphenated name was wider than its slot at the base size,
 * although every name fits on up to three lines one size down.
 */
import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { render } from '../src/cli/render';
import { getChartDefinition } from '../src/core/registry';
import { requireGeometry } from '../src/core/sizing';

const slide = { format: 'svg', target: 'slide', width: '888pt', height: '396pt' } as const;
const warnings = (spec: unknown) => ((render({ spec, ...slide }).body as any).warnings as { code: string }[]).map((warning) => warning.code);
const labels = ['Income from equity-accounted firms', 'Reimbursable freight charges', 'Decommissioning and utilities', 'Depreciation of tangible assets',
  'Reimbursements for purchased goods', 'Net revenue retention, enterprise', 'Miscellaneous operating expenditures', 'Customer acquisition cost'];
const id = (label: string) => label.toLowerCase().replace(/\W+/g, '-');

describe('category names step to the floor size before they rotate', () => {
  it('a column row with one word wider than its slot stays upright', () => {
    const codes = warnings({
      type: 'column',
      data: { categories: labels.map((label) => ({ id: id(label), label })), series: [{ id: 'a', label: 'Plan', values: labels.map((_, i) => 10 + i) }] },
      options: { title: 'Revenue by unit' },
    });
    expect(codes).toContain('category-font-stepped');
    expect(codes).not.toContain('category-labels-rotated');
  });

  it('a pareto row breaks a hyphenated name after the hyphen instead of turning every name', () => {
    const names = ['General and administrative costs', 'Reimbursements and utilities', 'Maintenance and repair work', 'Subcontracting logistics abroad',
      'Miscellaneous operating expenditures', 'Brightmoor-Stonehaven', 'Northvale-Westfield (Rhineside)', 'Change in net working capital'];
    const codes = warnings({
      type: 'pareto',
      data: { items: names.map((label, i) => ({ id: id(label), label, value: 700 - 20 * i })) },
      options: { title: 'Causes by volume', unit: 'cases', categoryLabels: 'axis' },
    });
    expect(codes).not.toContain('category-labels-rotated');
    expect(codes).not.toContain('plot-under-floor');
  });

  // Hyphen wrapping once turned a numbered row ("Stage-one 1" to "Stage-one 9", every other name drawn) into nine two-line names.
  it('a numbered row keeps its stride', () => {
    const codes = warnings({
      type: 'column',
      data: { categories: Array.from({ length: 9 }, (_, i) => ({ id: `c${i + 1}`, label: `Production-ready ${i + 1}` })), series: [{ id: 'a', label: 'Plan', values: [20, 25, 30, 35, 40, 45, 50, 55, 60] }] },
      options: { title: 'Production stages' },
    });
    expect(codes).toContain('category-stride');
  });
});

// On a phone card twelve month names turned -90° instead of thinning to every other month.
it('a month row on a narrow card thins instead of turning', () => {
  const months = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
  const spec = { type: 'column', data: { categories: months.map((label) => ({ id: id(label), label })), series: [{ id: 'a', label: 'Share', values: [2, 5, 9, 12, 14, 13, 11, 9, 7, 5, 4, 3] }] }, options: { format: '12%' } };
  const codes = ((render({ spec, format: 'svg', target: 'dashboard', width: '260px', height: '181px' }).body as any).warnings as { code: string }[]).map((warning) => warning.code);
  expect(codes).toContain('category-stride');
  expect(codes).not.toContain('category-labels-rotated');
});

// On a phone card sixteen bins turned -90° from 295 px on, although the same row printed flat at 280 px.
it.each([
  ['a hyphen', 295, (from: number) => `${from}-${from + 10}`],
  ['a hyphen', 334, (from: number) => `${from}-${from + 10}`],
  ['an open last bin', 295, (from: number) => (from === 250 ? '250+' : `${from}–${from + 10}`)],
  ['an open last bin', 334, (from: number) => (from === 250 ? '250+' : `${from}–${from + 10}`)],
  ['an open first bin', 295, (from: number) => (from === 100 ? '<110' : `${from}–${from + 10}`)],
  ['an open first bin', 334, (from: number) => (from === 100 ? '<110' : `${from}–${from + 10}`)],
])('a row of number ranges with %s thins flat at %i px and keeps the highlighted name', (_, width, name) => {
  const categories = Array.from({ length: 16 }, (_, i) => ({ id: `b${i}`, label: name(100 + 10 * i) }));
  const spec = { type: 'column', data: { categories, series: [{ id: 'a', label: 'Orders', values: [3, 6, 11, 19, 30, 44, 58, 66, 63, 52, 39, 27, 17, 10, 5, 2] }] }, options: { highlight: ['b7'] } };
  const body = render({ spec, format: 'svg', target: 'dashboard', width: `${width}px`, height: '320px' }).body as any;
  const codes = (body.warnings as { code: string }[]).map((warning) => warning.code);
  expect(codes).toContain('category-stride');
  expect(codes).not.toContain('category-labels-rotated');
  expect(body.svg).toMatch(new RegExp(`>${categories[7]!.label}( 66)?<`));
  expect(categories.filter(({ label }) => body.svg.includes(`>${label.replace('<', '&lt;')}<`)).length).toBeGreaterThanOrEqual(4);
});

// A highlighted bin that is not the highest one lost its name when the row thinned: a blue bar with a bare number.
it('a highlighted bin the row leaves out says its name with its value', () => {
  const categories = Array.from({ length: 16 }, (_, i) => ({ id: `b${i}`, label: `${100 + 10 * i}-${110 + 10 * i}` }));
  const spec = { type: 'column', data: { categories, series: [{ id: 'a', label: 'Orders', values: [3, 6, 11, 19, 30, 44, 58, 66, 63, 52, 39, 27, 17, 10, 5, 2] }] }, options: { highlight: ['b11'] } };
  const body = render({ spec, format: 'svg', target: 'dashboard', width: '334px', height: '320px' }).body as any;
  expect(body.svg.replace(/<\/?tspan[^>]*>/g, ' ')).toMatch(/> *210-220 +27 *</);
  // A value that the spec pins to its place or moves kept neither the place nor a warning.
  for (const own of [{ labelPlacements: { 'point:a:b11': 'outsideTop' } }, { labelOffsets: { 'point:a:b11': { y: -3 } } }]) {
    const placed = render({ spec: { ...spec, options: { ...spec.options, ...own } }, format: 'svg', target: 'dashboard', width: '334px', height: '320px' }).body as any;
    expect(placed.svg.replace(/<\/?tspan[^>]*>/g, ' ')).toMatch(/> *27 *</);
  }
});

// Codes joined by a hyphen look like ranges; read as bins, a narrow card would leave most of them without a name.
it('a row of codes whose numbers do not rise keeps every name', () => {
  const codes = ['737-800', '747-400', '757-200', '767-300', '777-200', '787-900', '717-200', '727-100', '707-320', '737-700', '747-800', '757-300', '767-400', '777-300', '787-800', '737-900'];
  const spec = { type: 'column', data: { categories: codes.map((label) => ({ id: id(label), label })), series: [{ id: 'a', label: 'Orders', values: codes.map((_, i) => 10 + i) }] }, options: {} };
  const body = render({ spec, format: 'svg', target: 'dashboard', width: '295px', height: '320px' }).body as any;
  expect((body.warnings as { code: string }[]).map((warning) => warning.code)).toContain('category-labels-rotated');
});

// On a narrow weekly chart the first and the last name stood under the neighbouring bar, so 'to date' named a full week.
it('a thinned week row keeps its first and last name nearest to their own bars', () => {
  const weeks = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2026, 5, 29 + 7 * i)).toISOString().slice(0, 10));
  const definition = getChartDefinition('column')!;
  const geo = requireGeometry(definition.layout(definition.normalize({ categories: weeks.map((date, i) => ({ id: `w${i}`, label: `W${27 + i}\n${date.slice(5)}`, date })), series: [{ id: 'a', label: 'Orders', values: weeks.map((_, i) => 50 + i) }] }) as never,
    { ...definition.defaults, size: { width: 340, height: 360 } } as never));
  const middle = (rect: { x: number; w: number }) => rect.x + rect.w / 2;
  const bars = weeks.map((_, i) => middle(geo.marks.bars.find((bar: any) => bar.categoryId === `w${i}`).rect));
  const names = geo.labels.filter((label: any) => label.id.startsWith('category:') && !label.hidden);
  expect(names.length).toBeLessThan(13);
  for (const name of [names[0], names.at(-1)] as any[]) {
    const own = bars[Number(name.id.slice('category:w'.length))]!;
    expect(Math.min(...bars.map((bar) => Math.abs(bar - middle(name.rect))))).toBe(Math.abs(own - middle(name.rect)));
  }
});

// Slanted names under a bridge stood 1 px from the baseline, which then broke into a dash per name.
it.each(['waterfall', 'variance'])('slanted names leave the baseline of a %s whole', (type) => {
  const names = ['Opening balance', 'Subcontracting', 'Reimbursements', 'Decommissioning', 'Transportation', 'Miscellaneous', 'Depreciation', 'Closing balance'];
  const spec = type === 'waterfall'
    ? { type, data: { items: names.map((label, i) => (i === 0 || i === 7 ? { id: id(label), label, type: 'total', ...(i ? {} : { value: 400 }) } : { id: id(label), label, type: 'delta', value: 20 + i })) }, options: { variant: 'vertical' } }
    : { type, data: { categories: names.map((label) => ({ id: id(label), label })), series: [{ id: 'rev', label: 'Revenue', values: names.map((_, i) => 120 + i) }, { id: 'py', label: 'Prior year', role: 'reference', scenario: 'PY', values: names.map(() => 100) }] }, options: { variant: 'absolute', variance: { of: 'rev', vs: 'py' } } };
  const body = render({ spec, format: 'svg', target: 'report', width: '340px' }).body as any;
  expect((body.warnings as { code: string }[]).map((warning) => warning.code)).toContain('category-labels-rotated');
  expect(/<[^>]*data-part="baseline"[^>]*>/.exec(body.svg)![0].match(/M/g)?.length ?? 1).toBe(1);
});

// At some narrow widths a bridge printed every second step name and lost the closing total, although all eight fit upright beside a slightly narrower plot.
it('a bridge names every step where the names fit upright in the plot a slanted row would leave', () => {
  const names = ['EBIT 2024', 'Price', 'Volume', 'Mix', 'Materials', 'Labour', 'FX', 'EBIT 2025'];
  const items = names.map((label, i) => (i % 7 === 0 ? { id: id(label), label, type: 'total', ...(i ? {} : { value: 412 }) } : { id: id(label), label, type: 'delta', value: [64, 38, -21, -47, -33, 12][i - 1] }));
  const body = render({ spec: { type: 'waterfall', data: { items }, options: { variant: 'vertical' } }, format: 'svg', target: 'report', width: '338px' }).body as any;
  expect((body.warnings as { code: string }[]).map((warning) => warning.code)).not.toContain('category-stride');
});

// Four campaigns that differ in their last word all printed 'Paid social campaign…' at 45°.
it.each([['column', 480], ['combo', 720], ['pareto', 480], ['waterfall', 720]])('cut names of a %s at %i px that start alike keep the word that tells them apart', (type, width) => {
  const names = ['North', 'South', 'East', 'West'].flatMap((region) => ['Paid social campaign', 'Paid search campaign', 'Affiliate partners', 'Newsletter readers'].map((name) => `${name} ${region}`));
  const values = names.map((_, i) => 90 - 3 * i);
  const data = type === 'pareto' ? { items: names.map((label, i) => ({ id: id(label), label, value: values[i]! })) }
    : type === 'waterfall' ? { items: names.map((label, i) => ({ id: id(label), label, type: 'delta', value: values[i]! })) }
    : { categories: names.map((label) => ({ id: id(label), label })), series: [{ id: 'a', label: 'Spend', values }] };
  const svg = (render({ spec: { type, data, options: type === 'waterfall' ? { variant: 'vertical' } : {} }, format: 'svg', target: 'report', width: `${width}px`, height: '360px' }).body as any).svg as string;
  const drawn = [...svg.matchAll(/>([^<>]*…[^<>]*)</g)].map((match) => match[1]!);
  expect(drawn.length).toBeGreaterThan(3);
  expect(new Set(drawn).size).toBe(drawn.length);
});

// Vertical names of a slide pareto stood on one line each and pushed the plot under its floor, although their columns hold two lines.
it('vertical names of a pareto stack in their columns before the plot falls under its floor', () => {
  const names = ['Retail Company Group AB', 'Energy Company A', 'Machine Company Alpha', 'Freight Firm A', 'Health Co. A', 'Food Company', 'Media Co. AB', 'Logistics Co. A', 'Insurance Company A', 'Chemicals Company', 'Remaining smaller accounts'];
  const items = names.map((label, i) => ({ id: id(label), label, value: [7200, 3800, 2400, 1600, 1200, 700, 600, 520, 450, 380, 350][i]! }));
  const spec = { type: 'pareto', data: { items }, options: { title: 'Revenue concentration by account', subtitle: 'Revenue', unit: '$k', source: 'Billing extract' } };
  const codes = ((render({ spec, format: 'svg', target: 'slide', width: '960px', height: '540px' }).body as any).warnings as { code: string }[]).map((warning) => warning.code);
  expect(codes).toContain('category-labels-rotated');
  expect(codes).not.toContain('category-labels-truncated');
  expect(codes).not.toContain('plot-under-floor');
});
