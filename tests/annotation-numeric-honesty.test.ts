import './helpers/link-core';
import { describe, expect, it } from 'vitest';

import { yearSpan } from '../src/core/annotate';
import { claimsForChart } from '../src/core/claims';
import { recomputeClaim } from './helpers/recompute';
import { cagr as publicCagr } from '../src/core/format';
import { layoutBar } from '../src/core/charts/bar/layout';
import { layoutColumn } from '../src/core/charts/column/layout';
import { layoutDot } from '../src/core/charts/dot/layout';
import { layoutLine } from '../src/core/charts/line/layout';
import { layoutMekko } from '../src/core/charts/mekko/layout';
import { layoutVariance } from '../src/core/charts/variance/layout';
import { fixtures as waterfallFixtures } from '../src/core/charts/waterfall/fixtures';
import { layoutWaterfall } from '../src/core/charts/waterfall/layout';
import { renderSvg } from '../src/core/svg/renderSvg';
import { resolveTheme } from '../src/core/theme';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LineChart } from '../src/react/charts/line';
import { ColumnChart } from '../src/react/charts/column';
import { VarianceChart } from '../src/react/charts/variance';
import { prepareChart } from '../src/react/prepare';
import { getFixtures } from '../src/fixtures';
import { layoutResolvedRequest, resolveChartRequest } from '../src/index';
import { interactionRecords } from '../src/core/a11y/records';
import { deltaValueText, displayedValueText } from '../src/core/a11y/valueText';
import { labelCardContent } from '../src/react/hover/labelCard';
import { requireGeometry } from '../src/core/sizing';
import { boxGap } from '../src/core/geometry';
import { render } from '../src/cli/render';
import { callTool } from '../src/mcp/server';

// A bracket endpoint must not print a second copy of a value already visible at that point.
it('prints annotated point values once in line, area and column SVG and React', async () => {
  const data = {
    categories: Array.from({ length: 6 }, (_, i) => ({ id: `y${i}`, label: `FY${20 + i}`, date: `${2020 + i}-12-31` })),
    series: [
      { id: 'a', label: 'Series A', values: [48, 66, 86, 118, 152, 189] },
      { id: 'b', label: 'Series B', values: [124, 118, 109, 97, 88, 71] },
    ],
  };
  const start = { categoryId: 'y0', seriesId: 'a' };
  const end = { categoryId: 'y5', seriesId: 'a' };
  const annotations = [
    { kind: 'cagr', from: start, to: end },
    { kind: 'diff', from: start, to: end, mode: 'absolute' },
    { kind: 'diff', from: { categoryId: 'y5', seriesId: 'b' }, to: end, mode: 'absolute', placement: 'bracket' },
    { id: 'start', kind: 'abs', at: start },
    { id: 'end', kind: 'abs', at: end },
  ];
  const texts = (svg: string) => [...svg.matchAll(/<text\b[^>]*data-part="(?:point|annotation|series|total|grandTotal)"[^>]*>([\s\S]*?)<\/text>/g)].map(match => match[1]!.replace(/<title>.*?<\/title>/g, '').replace(/<[^>]*>/g, ''));
  for (const variant of ['line', 'area', 'column'] as const) {
    for (const [names, fractional] of [['none', false], ['end', false], ['end', true]] as const) {
      const chartData = structuredClone(data);
      if (fractional) chartData.series[0]!.values[1] = 66.5;
      const options = { size: { width: 1000, height: 650 }, valueLabels: 'all', highlight: 'a',
        annotations, ...(variant === 'column' ? { variant: 'grouped' } : { variant, seriesLabels: names, highlightMode: 'grey' }) };
      const geometry = variant === 'column' ? layoutColumn(chartData, options as never) : layoutLine(chartData, options as never);
      const svg = renderSvg(geometry as never, resolveTheme());
      const prepared = await prepareChart({ type: variant === 'column' ? 'column' : 'line', data: chartData, options } as never);
      const props = { data: chartData, ...options, prepared };
      const react = renderToStaticMarkup(variant === 'column' ? createElement(ColumnChart, props as never) : createElement(LineChart, props as never));
      for (const output of [svg, react]) {
        expect(texts(output).filter(text => /(?:^| )48(?:\.0+)?$/.test(text)), `${variant}/${names} start`).toHaveLength(1);
        expect(texts(output).filter(text => /(?:^| )189(?:\.0+)?$/.test(text)), `${variant}/${names} end`).toHaveLength(1);
      }
      expect(renderSvg((variant === 'column' ? layoutColumn(chartData, options as never) : layoutLine(chartData, options as never)) as never, resolveTheme())).toBe(svg);
      expect(geometry.annotations.filter(annotation => annotation.kind === 'abs')).toHaveLength(2);
      // A line with end names seats the gap bracket; the endpoint dedupe must keep it.
      if (variant === 'line' && names === 'end') expect(geometry.scene.some(node => node.part === 'bracket' && node.owner?.annotationId === 'diff-3'), `${variant}/${names} bracket`).toBe(true);
      // Without point values the annotation is still needed; authored words keep their meaning.
      const fallback = { ...options, valueLabels: 'none', annotations: [
        { kind: 'abs', at: start }, { kind: 'abs', at: end, text: 'Closing value' },
      ] };
      const alone = variant === 'column' ? layoutColumn(chartData, fallback as never) : layoutLine(chartData, fallback as never);
      expect(alone.labels.filter(label => !label.hidden && label.kind === 'annotation').map(label => label.text)).toEqual(expect.arrayContaining(['48', 'Closing value']));
    }
  }
});

/**
 * Annotation numeric honesty.
 *
 * Every case here is "the number printed is not the number claimed". Each
 * block below pins both the wrong answer and the honest one for the cagr
 * date math.
 */

type Ann = { kind: string; computedText?: string; valueText?: string; tone?: string };
type Warned = { warnings?: { code?: string }[] };

const codes = (geometry: Warned): string[] => (geometry.warnings ?? []).map((w) => w.code ?? '');
const annOf = (geometry: { annotations: Ann[] }, kind: string): Ann | undefined =>
  geometry.annotations.find((a) => a.kind === kind);

// Step annotations must read the step amount and explicit stack totals must read every band without changing level comparisons.
it('reads step amounts and explicit stack totals while keeping level comparisons', () => {
  const waterfall = {
    items: [
      { id: 'opening', label: 'Opening', type: 'total', value: 100 },
      { id: 'gain', label: 'Increase', date: '2022-01-01', segments: [
        { id: 'a', label: 'A', value: 10 }, { id: 'b', label: 'B', value: 20 },
      ] },
      { id: 'drop', label: 'Decrease', date: '2023-01-01', value: -10 },
      { id: 'subtotal', label: 'Subtotal', type: 'subtotal' },
      { id: 'ending', label: 'Ending', type: 'total' },
    ],
  };
  const checks: [object, string][] = [
    [{ kind: 'callout', at: 'gain', headline: '${value}', text: 'Increase' }, '30\nIncrease'],
    [{ kind: 'note', at: 'drop', text: 'Change ${value}' }, 'Change −10'],
    [{ kind: 'abs', at: 'drop' }, '−10'],
    [{ kind: 'abs', at: { categoryId: 'gain', edge: 'total' } }, '30'],
    [{ kind: 'abs', at: { categoryId: 'gain', edge: 'start' } }, '100'],
    [{ kind: 'abs', at: { categoryId: 'gain', edge: 'end' } }, '130'],
    [{ kind: 'abs', at: 'subtotal' }, '120'],
    [{ kind: 'abs', at: 'ending' }, '120'],
    [{ kind: 'delta', at: 'gain', vs: 0 }, '+30'],
    // A delta against another anchor compares running levels, so it must not subtract a total from a step amount (it read 10 minus 100 here).
    [{ kind: 'delta', at: 'drop', vs: 'opening' }, '+20'],
    [{ kind: 'delta', at: 'gain', vs: 'opening' }, '+30'],
    [{ kind: 'diff', from: 'gain', to: 'drop', mode: 'absolute' }, '−10'],
    [{ kind: 'cagr', from: 'gain', to: 'drop' }, '−7.7% p.a.'],
  ];
  for (const [annotation, expected] of checks) {
    const geometry = layoutWaterfall(waterfall as never, { annotations: [annotation] } as never);
    expect.soft(geometry.annotations[0]?.computedText, JSON.stringify(annotation)).toBe(expected);
  }
  const data = {
    categories: [{ id: 'a', label: 'A', date: '2022-01-01' }, { id: 'b', label: 'B', date: '2023-01-01' }],
    series: [{ id: 'x', label: 'X', values: [10, 20] }, { id: 'y', label: 'Y', values: [30, 40] }],
  };
  // A category anchor without a series means the stack total on an area, as on a stacked column.
  // It printed the bottom band's value at the stack top.
  const layouts = [
    ['stacked-area', (annotation: object) => layoutLine(data, { variant: 'stacked-area', valueLabels: 'none', seriesLabels: 'none', annotations: [annotation] } as never)],
    ['stacked100-area', (annotation: object) => layoutLine(data, { variant: 'stacked100-area', valueLabels: 'none', seriesLabels: 'none', annotations: [annotation] } as never)],
    ['stacked column', (annotation: object) => layoutColumn(data, { variant: 'stacked', valueLabels: 'none', annotations: [annotation] } as never)],
  ] as const;
  for (const [variant, layout] of layouts) {
    for (const [at, expected] of [
      [{ categoryId: 'b', edge: 'total' }, '60'],
      ['b', '60'],
      [{ categoryId: 'b' }, '60'],
      [{ categoryId: 'b', seriesId: 'x', edge: 'total' }, '20'],
    ] as const) {
      const geometry = layout({ kind: 'abs', at });
      expect.soft(geometry.annotations[0]?.computedText, `${variant} ${JSON.stringify(at)}`).toBe(expected);
    }
    // Default number rule: before "+50.0% p.a.".
    expect.soft(annOf(layout({ kind: 'cagr' }), 'cagr')?.computedText, variant).toBe('+50% p.a.');
  }
});

// A stacked area drew a missing component as 0 and printed a growth rate from the partial total.
it('prints no stacked-area total with a missing component', () => {
  const data = {
    categories: [{ id: 'a', label: '2022' }, { id: 'b', label: '2023' }],
    series: [{ id: 'x', label: 'X', values: [10, 20] }, { id: 'y', label: 'Y', values: [30, null] }],
  };
  for (const annotation of [{ kind: 'cagr' }, { kind: 'abs', at: { categoryId: 'b', edge: 'total' } }]) {
    const geometry = layoutLine(data, { variant: 'stacked-area', valueLabels: 'none', seriesLabels: 'none', annotations: [annotation] } as never);
    expect.soft(geometry.annotations[0]?.computedText, annotation.kind).toBeUndefined();
  }
});

// A stacked column, bar or combo compared a full total with a partial one and printed "−50.0% p.a."; a 0 is a value.
it('prints no growth or difference from a column, bar or combo stack total with a missing component', () => {
  const series = (last: number | null) => [{ id: 'x', label: 'North', values: [10, 10] }, { id: 'y', label: 'South', values: [10, last] }];
  const annotations = [{ kind: 'cagr' }, { kind: 'diff', from: 'a', to: 'b' }];
  for (const [type, options, extra] of [['column', { variant: 'stacked' }, []], ['bar', { variant: 'stacked' }, []],
    ['combo', { secondaryAxis: { acknowledge: true } }, [{ id: 'm', label: 'Margin', kind: 'line', axis: 'secondary', values: [5, 6] }]]] as const) {
    for (const last of [null, 0]) {
      const data = { categories: [{ id: 'a', label: '2022', date: '2022-01-01' }, { id: 'b', label: '2023', date: '2023-01-01' }], series: [...series(last), ...extra] };
      const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options: { ...options, annotations } } as never)));
      const texts = geometry.annotations.map((annotation) => annotation.computedText);
      const growth = claimsForChart(type, geometry).filter((claim) => claim.id.startsWith('annotation:'));
      if (last === null) {
        expect.soft([texts, growth.length, geometry.warnings.filter((w) => w.code === 'bad-anchor').length], type).toEqual([[], 0, 2]);
      } else {
        // Default number rule: before "−50.0% p.a.".
        expect.soft(texts, `${type} with 0`).toEqual(['−50% p.a.', '−50%']);
      }
    }
  }
});

// The growth beside a dual axis compared a full first total with a last total that lacks a part: "+167%".
it('measures the growth beside a dual axis between complete stack totals', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
    categories: ['2020', '2021', '2022', '2023'].map((id) => ({ id, label: id })),
    series: [{ id: 'x', label: 'North', values: [10, 20, 30, 40] }, { id: 'y', label: 'South', values: [5, 5, 5, null] },
      { id: 'm', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [10, 12, 14, 9] }],
  }, options: { size: { width: 720 }, dualAxis: { anatomy: true, growth: true } } } as never)));
  expect(geometry.labels.find((label) => label.id === 'growth:x')?.text).toBe('+133% 2020–2022');
});

// A margin that rose from 10% to 15% printed "+50%" beside a dual axis, as if it were a growth rate, and the reading held neither growth.
it.each([720, 480])('states the growth of a percent line beside a dual axis in points, at %i px', (width) => {
  const growth = (values: number[], format?: string) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: [{ id: '2023' }, { id: '2024' }],
      series: [{ id: 'x', label: 'Revenue', values: [80, 120] }, { id: 'm', label: 'Margin', unit: '%', format, kind: 'line', axis: 'secondary', values }],
    }, options: { unit: '$m', size: { width }, dualAxis: { anatomy: true, growth: true } } } as never)));
    if (width < 600) expect(JSON.stringify(geometry.frame)).toMatch(/Margin \+[\d.]+pp, Revenue \+50%, 2023–2024\./);
    return claimsForChart('combo', geometry).filter((claim) => claim.id.startsWith('growth:'))
      .map((claim) => [claim.output.displayed.split(' ')[0], claim.output.raw, recomputeClaim(claim).status]);
  };
  expect(growth([10, 15])).toEqual([['+5pp', 5, 'reproduced'], ['+50%', 50, 'reproduced']]);
  expect(growth([0, 15], '1.0%')[0]).toEqual(['+15.0pp', 15, 'reproduced']);
});

// A host that reports a margin as a percent change could not get it back once `growth: true` stated points.
it.each([720, 480])('states the growth of a percent line in percent or in the two, as dualAxis.growth asks, at %i px', (width) => {
  const growth = (mode: string, values: number[]) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: [{ id: '2023' }, { id: '2024' }],
      series: [{ id: 'x', label: 'Revenue', values: [80, 120] }, { id: 'm', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values }],
    }, options: { unit: '$m', size: { width }, dualAxis: { anatomy: true, growth: mode } } } as never)));
    return claimsForChart('combo', geometry).filter((claim) => claim.id.startsWith('growth:'))
      .map((claim) => [claim.output.displayed.replace(/ (Margin|Revenue)$/, ''), claim.output.raw, recomputeClaim(claim).status]);
  };
  const revenue = ['+50%', 50, 'reproduced'];
  expect(growth('relative', [10, 15])).toEqual([['+50%', 50, 'reproduced'], revenue]);
  expect(growth('both', [10, 15])).toEqual([['+5pp (+50%)', 5, 'reproduced'], revenue]);
  // From zero there is no percent change.
  expect(growth('relative', [0, 15])).toEqual([revenue]);
  expect(growth('both', [0, 15])).toEqual([['+15pp', 15, 'reproduced'], revenue]);
});

// Gross margin 10% to 15% and operating margin 5% to 9% printed one "+9pp", the change of a sum that means nothing.
it.each([720, 480])('states the growth of each percent column on its own, at %i px', (width) => {
  const growth = (unit: string, mode: boolean | string, gross: (number | null)[] = [10, 12, 15], second = unit) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: [{ id: '2022' }, { id: '2023' }, { id: '2024' }],
      series: [{ id: 'g', label: 'Gross', unit, values: gross }, { id: 'o', label: 'Operating', ...(second ? { unit: second } : {}), values: [5, 6, 9] },
        { id: 'r', label: 'Orders', kind: 'line', axis: 'secondary', values: [80, 90, 100] }],
    }, options: { size: { width }, dualAxis: { anatomy: true, growth: mode } } } as never)));
    return claimsForChart('combo', geometry).filter((claim) => claim.id.startsWith('growth:') && claim.id !== 'growth:r')
      .map((claim) => [claim.id, claim.output.displayed.match(/^\S+( \([^)]*\))?/)![0], claim.inputs.map((input) => input.ref).join(' '), recomputeClaim(claim).status]);
  };
  const g = '2024:g 2022:g', o = '2024:o 2022:o';
  expect(growth('%', true)).toEqual([['growth:g', '+5pp', g, 'reproduced'], ['growth:o', '+4pp', o, 'reproduced']]);
  expect(growth('%', 'relative')).toEqual([['growth:g', '+50%', g, 'reproduced'], ['growth:o', '+80%', o, 'reproduced']]);
  expect(growth('%', 'both')).toEqual([['growth:g', '+5pp (+50%)', g, 'reproduced'], ['growth:o', '+4pp (+80%)', o, 'reproduced']]);
  // A missing last value ends that column's growth at its last known one.
  expect(growth('%', true, [10, 12, null])[0]).toEqual(['growth:g', '+2pp', '2023:g 2022:g', 'reproduced']);
  // A column without a unit takes the percent of its axis.
  expect(growth('%', true, [10, 12, 15], '')[1]).toEqual(['growth:o', '+4pp', o, 'reproduced']);
  // Amounts add: one growth of the total.
  expect(growth('$m', true)).toEqual([['growth:g', '+60%', 'stack:total:2024 stack:total:2022', 'reproduced']]);
});

// On a flat chart or beside long names the statements of percent columns lost their figure or squeezed the plot to 10 px.
it.each([
  ['a flat chart', { width: 720, height: 270 }, 'Gross margin'],
  ['a long name', { width: 600 }, 'Gross margin after customer discounts and sales returns'],
])('keeps every growth statement of percent columns on %s', (_, size, label) => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
    categories: [{ id: '2022' }, { id: '2023' }, { id: '2024' }],
    series: [{ id: 'g', label, unit: 'percent', values: [10, 12, 15] }, { id: 'o', label: 'Operating margin', unit: 'percent', values: [5, 6, 9] },
      { id: 'r', label: 'Revenue', kind: 'line', axis: 'secondary', values: [80, 90, 100] }],
  }, options: { size, title: 'Margins', subtitle: 'Three years', dualAxis: { anatomy: true, growth: true } } } as never)));
  expect(JSON.stringify(geometry.frame)).toContain(`Revenue +25%, ${label} +5pp, Operating margin +4pp, 2022–2024.`);
  expect(geometry.plot.w).toBeGreaterThan(size.width / 2);
});

// "Gross margin (%)" without a unit, a percent cell and a percent format beside an empty unit stated +50%, or nothing from zero.
it.each([
  ['the name', { label: 'Gross margin (%)' }, [10, 12, 15], '+5pp'],
  ['a percent cell', {}, [0, { pct: 12 }, { pct: 15 }], '+15pp'],
  ['the format beside an empty unit', { unit: '', format: '0.0%' }, [10, 12, 15], '+5.0pp'],
  ['no percent at all', { label: 'Click rate' }, [10, 12, 15], '+50%'],
  ['a money unit under a percent name', { label: 'Discount, % of sales', unit: '$m' }, [10, 12, 15], '+50%'],
  ['a discount in the name', { label: '10% off' }, [10, 12, 15], '+50%'],
  ['a discount in words', { label: '10 percent off' }, [10, 12, 15], '+50%'],
  ['a quarter before the sign', { label: 'Gross margin Q1 %' }, [10, 12, 15], '+5pp'],
  ['a count beside a percent name', { label: 'Discount %' }, [10, 12, 15], '+50%', { unit: 'orders' }],
])('reads whether columns are percents from %s', (_, column, values, stated, first: { unit?: string } = {}) => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
    categories: [{ id: '2022' }, { id: '2023' }, { id: '2024' }],
    series: [{ id: 'g', label: 'Gross', ...column, ...first, values }, { id: 'o', label: 'Other', ...column, values }, { id: 'r', label: 'Orders', kind: 'line', axis: 'secondary', values: [80, 90, 100] }],
  }, options: { size: { width: 960 }, dualAxis: { anatomy: true, growth: true } } } as never)));
  expect(claimsForChart('combo', geometry).filter((claim) => ['growth:g', 'growth:o'].includes(claim.id)).map((claim) => claim.output.displayed.split(' ')[0])).toEqual([stated, stated]);
});

// Beside six months at 600 px the statements of percent columns took so much width that all twelve column values disappeared.
it('moves the growth of percent columns to the note where it would cost column values', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
    categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((id) => ({ id })),
    series: [{ id: 'g', label: 'Gross margin after returns', unit: '%', format: '0.0%', values: [22, 23, 24, 22, 21, 24] },
      { id: 'o', label: 'Operating margin after tax', unit: '%', format: '0.0%', values: [15, 14, 13, 14, 15, 16] },
      { id: 'r', label: 'Revenue', unit: 'EUR m', kind: 'line', axis: 'secondary', values: [80, 82, 85, 89, 85, 90] }],
  }, options: { size: { width: 600 }, dualAxis: { anatomy: true, growth: true } } } as never)));
  expect(geometry.labels.filter((label) => label.kind === 'segment' && !label.hidden)).toHaveLength(12);
  expect(JSON.stringify(geometry.frame)).toContain('Gross margin after returns +2.0pp, Operating margin after tax +1.0pp, Jan–Jun.');
});

// The same statements hid one of seven line values.
it('moves the growth of percent columns to the note where it would cost a line value', () => {
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
    categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul'].map((id) => ({ id })),
    series: [{ id: 'g', label: 'Gross margin after returns', unit: '%', values: [22, 23, 24, 22, 21, 24, 22] },
      { id: 'o', label: 'Operating margin after tax', unit: '%', values: [15, 14, 13, 14, 15, 16, 15] },
      { id: 'r', label: 'Revenue', unit: 'EUR', format: '1,234.00', kind: 'line', axis: 'secondary', values: [9600, 9840, 10200, 10680, 10300, 10800, 10900] }],
  }, options: { size: { width: 600 }, dualAxis: { anatomy: true, growth: true } } } as never)));
  expect(geometry.labels.filter((label) => ['segment', 'point'].includes(label.kind) && !label.hidden)).toHaveLength(21);
});

// Orders of 10 and 15 beside percent columns printed "+5.0pp": the format of the columns decided what the line holds.
it('states the growth of a secondary line by the unit and format of that line', () => {
  const growth = (line: object) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: {
      categories: [{ id: '2023' }, { id: '2024' }],
      series: [{ id: 'x', label: 'Share', values: [0.2, 0.3] }, { id: 'm', label: 'Orders', kind: 'line', axis: 'secondary', values: [10, 15], ...line }],
    }, options: { format: '0.0%', size: { width: 720 }, dualAxis: { anatomy: true, growth: true } } } as never)));
    return claimsForChart('combo', geometry).filter((claim) => claim.id === 'growth:m').map((claim) => [claim.output.displayed.split(' ')[0], claim.output.raw]);
  };
  expect(growth({})).toEqual([['+50%', 50]]);
  expect(growth({ unit: '%' })).toEqual([['+5pp', 5]]);
});

// A rebased stack prints an index; a series suppressed by the rebase gave its total the series' currency format.
it('prints a rebased stacked-area total as an index', () => {
  const data = {
    categories: [{ id: 'a' }, { id: 'b' }],
    series: [{ id: 'x', values: [10, 20], format: '$0.0' }, { id: 'y', values: [0, 30], format: '$0.0' }, { id: 'z', values: [30, 60], format: '$0.0' }],
  };
  const geometry = layoutLine(data, { variant: 'stacked-area', rebase100: true, valueLabels: 'none', seriesLabels: 'none', annotations: [{ kind: 'abs', at: 'b' }] } as never);
  expect(geometry.annotations[0]?.computedText).toBe('400');
});

// A category drawn as n.m. has no total, and a category of authored shares has a total in percent.
it('keeps explicit stack totals honest on a 100% area with signed or authored shares', () => {
  const categories = [{ id: 'a', label: 'A', date: '2022-01-01' }, { id: 'b', label: 'B', date: '2023-01-01' }];
  const options = { variant: 'stacked100-area', valueLabels: 'none', seriesLabels: 'none' } as const;
  const at = { categoryId: 'a', edge: 'total' } as const;
  const signed = layoutLine({ categories, series: [{ id: 'x', label: 'X', values: [40, 20] }, { id: 'y', label: 'Y', values: [-10, 30] }] },
    { ...options, annotations: [{ kind: 'abs', at }] });
  expect(signed.annotations).toHaveLength(0);
  expect(codes(signed)).toContain('bad-anchor');
  const shares = layoutLine({ categories, series: [{ id: 'x', label: 'X', values: [{ pct: 40 }, { pct: 20 }] }, { id: 'y', label: 'Y', values: [{ pct: 60 }, { pct: 80 }] }] },
    { ...options, annotations: [{ kind: 'abs', at }, { kind: 'note', at, text: 'Sum ${value}' }] });
  expect(shares.annotations.map((a) => a.computedText)).toEqual(['100%', 'Sum 100%']);
});

// An explicit stack total must print in the series number format, as the string anchor and the segment anchor do.
it('prints an explicit stack total and its delta in the series format', () => {
  const categories = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const series = [{ id: 'x', values: [10.5, 20.25, 30.5], format: '$0.0' }, { id: 'y', values: [30, 40.5, 50], format: '$0.0' }];
  const total = (id: string) => ({ categoryId: id, edge: 'total' }) as const;
  const geometry = layoutLine({ categories, series }, { variant: 'stacked-area', valueLabels: 'none', seriesLabels: 'none',
    annotations: [{ kind: 'abs', at: total('c') }, { kind: 'delta', at: total('c'), vs: total('a') }] });
  expect(geometry.annotations.map((a) => a.computedText)).toEqual(['$80.5', '+$40.0']);
});

// A computed reference must use the observations on its axis, not differences on a level axis.
it('measures variance value-line statistics on the drawn axis', () => {
  for (const percent of [false, true]) for (const variant of ['absolute', 'integrated'] as const) {
    const cell = (value: number) => percent ? { pct: value } : value;
    const data = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [
      { id: 'ac', values: [12, 20, 31].map(cell) },
      { id: 'ref', role: 'reference' as const, values: [10, 15, 22].map(cell) },
    ] };
    for (const value of ['mean', undefined, 7] as const) for (const format of [undefined, '0.00']) {
      const options = { variant, variance: { vs: 'ref' }, valueAxis: { show: true },
        size: { width: 640 }, format,
        annotations: [{ kind: 'valueLine' as const, id: 'stat', value, label: 'Average' }] };
      const geometry = layoutVariance(data, options);
      const expected = typeof value === 'number' ? value : variant === 'integrated' ? 21 : 16 / 3;
      expect(geometry.annotations.find(annotation => annotation.id === 'stat')?.derivation?.raw).toBeCloseTo(expected, 12);
      // An authored format prints a mean one decimal past its raster (5.333), as a bar's mean does.
      // Default number rule: before "5.3" for the unformatted mean.
      const printed = format ? expected === 16 / 3 ? '5.333' : expected.toFixed(2) : expected === 16 / 3 ? '5.33' : String(expected);
      const unit = percent ? variant === 'absolute' ? 'pp' : '%' : '';
      expect(annOf(geometry, 'valueLine')?.valueText).toBe(`${printed}${unit}`);
      const line = geometry.scene.find(node => node.part === 'valueLine');
      if (line?.t !== 'line') throw new Error('missing reference line');
      const ticks = geometry.axes.find(axis => axis.axis === 'y')!.ticks;
      const [lo, hi] = [ticks[0]!, ticks.at(-1)!];
      const at = (tick: typeof lo) => Number(tick.at);
      const position = lo.pos + (expected - at(lo)) * (hi.pos - lo.pos) / (at(hi) - at(lo));
      expect(line.y1).toBeCloseTo(position, 8);
    }
    for (const value of ['median', 'min', 'max', 'sum']) {
      expect(() => resolveChartRequest({ type: 'variance', data, options: { variant, variance: { vs: 'ref' },
        annotations: [{ kind: 'valueLine', value: value as never }] } })).toThrow(/finite number or 'mean'/);
    }
  }
});

// Prevents percent levels and their differences from losing or mixing units across variance surfaces.
it('uses percent for integrated levels and percentage points for integrated differences', async () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [
    { id: 'ac', values: [{ pct: 12.5 }, { pct: 16.25 }, { pct: 9 }] },
    { id: 'ref', role: 'reference' as const, values: [{ pct: 10 }, { pct: 12 }, { pct: 11.4 }] },
  ] };
  for (const width of [280, 640, 720]) for (const language of ['en', 'de']) for (const source of ['cells', 'unit', 'chart-format', 'series-format', 'cell-format', 'series-unit']) for (const format of [undefined, '0.00%']) {
    if (source === 'chart-format' && !format) continue;
    const chartData = source === 'cells' ? data : { ...data, series: data.series.map(series => ({ ...series,
      ...(source === 'series-format' ? { format: '0.00%' } : {}),
      ...(source === 'series-unit' ? { unit: '%' } : {}),
      values: series.values.map(cell => source === 'cell-format' ? { number: cell.pct, format: '0.00%' } : cell.pct),
    })) };
    const options = { variant: 'integrated' as const, variance: { vs: 'ref' }, format, ...(source === 'unit' ? { unit: '%' } : {}),
      locale: { language }, size: { width }, valueAxis: { show: true },
      annotations: [{ kind: 'valueLine' as const, value: 3, label: 'Target' }, { kind: 'valueLine' as const, value: 'mean' as const, label: 'Average' }] };
    const request = resolveChartRequest({ type: 'variance', data: chartData, options });
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error('percent variance refused');
    const tickIds = new Set(geometry.axes.find(axis => axis.axis === 'y')!.ticks.map(tick => tick.labelId));
    const levels = geometry.labels.filter(label => label.kind === 'total' && !label.hidden);
    const deltas = geometry.labels.filter(label => label.kind === 'point' && !label.hidden);
    expect(levels).toHaveLength(3);
    expect(deltas).toHaveLength(3);
    expect(geometry.labels.filter(label => label.kind === 'valueLine' && !label.hidden)).toHaveLength(2);
    for (const label of levels) expect(label.text).toMatch(/%$/);
    for (const label of deltas) expect(label.text).toMatch(/pp$/);
    const ticks = geometry.scene.filter(node => node.t === 'text' && tickIds.has(node.id));
    expect(ticks.length).toBeGreaterThan(0);
    for (const node of ticks) if (node.t === 'text') expect(node.lines.join('')).toMatch(/%$/);
    expect(annOf(geometry, 'valueLine')?.valueText).toMatch(/%$/);
    const svg = renderSvg(geometry, request.theme);
    const prepared = await prepareChart({ type: 'variance', data: chartData, options });
    const react = renderToStaticMarkup(createElement(VarianceChart, { data: chartData, ...options, prepared }));
    for (const output of [svg, react]) for (const label of [...levels, ...deltas]) expect(output).toContain(label.text);
    const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
    for (const record of records.filter(record => record.comparisons.length)) {
      expect(displayedValueText(record.value, request.locale?.language)).toMatch(/%$/);
      expect(deltaValueText(record.comparisons[0]!.delta, 2, request.locale?.language)).toMatch(/pp$/);
    }
    expect(renderSvg(layoutResolvedRequest(request) as never, request.theme)).toBe(svg);
  }
});

// Prevents the chart and its hover card from spacing one unit two ways: "+2.50pp" on the bar, "+2.50 pp" in the card.
it('prints percentage points with one spacing on the chart and in the hover card', () => {
  const data = { categories: [{ id: 'a' }], series: [{ id: 'ac', values: [12.5] }, { id: 'ref', role: 'reference' as const, values: [10] }] };
  for (const language of ['en', 'de']) {
    const request = resolveChartRequest({ type: 'variance', data, options: { variant: 'integrated', variance: { vs: 'ref' }, format: '0.00%', locale: { language }, size: { width: 640 } } });
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error('variance refused');
    const drawn = geometry.labels.find(label => label.kind === 'point' && !label.hidden)!.text;
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(item => item.comparisons.length)!;
    expect(deltaValueText(record.comparisons[0]!.delta, 2, request.locale?.language)).toBe(drawn);
  }
});

// Percent differences must read as percentage points on bars, ticks and references in both languages.
it('prints absolute percent variance in percentage points and integrated references in percent', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [
    { id: 'ac', values: [{ pct: 12.5 }, { pct: 16 }] },
    { id: 'ref', role: 'reference' as const, values: [{ pct: 10 }, { pct: 12 }] },
  ] };
  for (const variant of ['absolute', 'integrated'] as const) {
    // Default number rule: before "0.034%" and "0.0049%", and a decimal comma under language 'de' without marks.
    for (const [value, printed] of [[2.5, '2.5%'], [0.0341, '0.0341%'], [0.00493, '0.00493%']] as const) {
      for (const language of ['en', 'de']) {
        const options = { variant, variance: { vs: 'ref' }, locale: { language },
          annotations: [{ kind: 'valueLine' as const, value, label: 'Plan' }] };
        const geometry = layoutVariance(data, options);
        const unit = variant === 'integrated' ? printed : printed.replace('%', 'pp');
        const text = unit;
        expect(annOf(geometry, 'valueLine')?.computedText).toBe(`Plan ${text}`);
        expect(annOf(geometry, 'valueLine')?.valueText).toBe(text);
        expect(renderSvg(geometry as never, resolveTheme())).toBe(renderSvg(layoutVariance(data, options) as never, resolveTheme()));
      }
    }
    const draw = (extra: object, source = data) => layoutVariance(source, { variant, variance: { vs: 'ref' }, ...extra,
      annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan' }] });
    expect(annOf(draw({ format: '0.00%' }), 'valueLine')?.computedText).toBe(variant === 'integrated' ? 'Plan 2.50%' : 'Plan 2.50pp');
    expect(annOf(draw({}), 'valueLine')?.computedText).toBe(variant === 'integrated' ? 'Plan 2.5%' : 'Plan 2.5pp');
    const axis = draw({ valueAxis: { show: true } });
    if (variant === 'absolute') {
      expect(axis.labels.filter(label => label.kind === 'point' && !label.hidden).map(label => label.text).sort()).toEqual(['+2.5pp', '+4.0pp']);
      const tickIds = new Set(axis.axes.find(item => item.axis === 'y')!.ticks.map(tick => tick.labelId));
      const ticks = axis.scene.filter(node => node.t === 'text' && tickIds.has(node.id));
      expect(ticks.length).toBeGreaterThan(0);
      for (const tick of ticks) if (tick.t === 'text') expect(tick.lines.join('')).toMatch(/pp$/);
      const own = layoutVariance(data, { variant, variance: { vs: 'ref' }, annotations: [
        { kind: 'valueLine', value: 2.5, label: 'Plan', format: '0.000%' },
      ] });
      expect(annOf(own, 'valueLine')?.valueText).toBe('2.500pp');
    }
    const mixed = { ...data, series: [data.series[0]!, { ...data.series[1]!, values: [10, 12] }] };
    expect(annOf(draw({}, mixed as never), 'valueLine')?.computedText).toBe('Plan 2.5');
    const spec = { type: 'variance', data,
      options: { variant, variance: { vs: 'ref' }, size: { width: variant === 'absolute' ? 320 : 360 },
        annotations: [{ kind: 'valueLine' as const, value: 2.5, label: 'Plan' }] } };
    const narrow = layoutResolvedRequest(resolveChartRequest(spec));
    if (narrow.refused) throw new Error('percent variance refused');
    const reference = narrow.labels.find(label => label.kind === 'valueLine' && !label.hidden);
    expect(reference?.lines.join(' ')).toBe(variant === 'integrated' ? 'Plan 2.5%' : 'Plan 2.5pp');
    for (const value of narrow.labels.filter(label => ['point', 'total'].includes(label.kind) && !label.hidden)) {
      expect(boxGap(reference!.rect, value.rect) + 1e-6).toBeGreaterThanOrEqual(6);
    }
    const input = { spec, return: ['svg', 'reading'] };
    expect(callTool('boardplot_render', input).structuredContent).toMatchObject(render(input).body);
  }
});

// A percent reference must keep its unit when automatic precision needs more digits than the bars.
it('keeps the percent unit and precision of a reference', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', values: [{ pct: 1 }, { pct: 4 }] }] };
  for (const layout of [layoutBar, layoutColumn, layoutLine]) {
    // Default number rule: before "0.034%" and "0.0049%".
    for (const [value, printed] of [[2.5, '2.5%'], [0.0341, '0.0341%'], [0.00493, '0.00493%']] as const) {
      const geometry = layout(data, { annotations: [{ kind: 'valueLine', value, label: 'Plan' }] });
      expect(annOf(geometry, 'valueLine')?.computedText).toBe(`Plan ${printed}`);
      expect(annOf(geometry, 'valueLine')?.valueText).toBe(printed);
      expect(renderSvg(geometry as never, resolveTheme())).toBe(renderSvg(layout(data, { annotations: [{ kind: 'valueLine', value, label: 'Plan' }] }) as never, resolveTheme()));
    }
  }
  expect(annOf(layoutBar(data, { annotations: [{ kind: 'valueLine', value: 'mean', label: 'Mean' }] }), 'valueLine')?.computedText).toBe('Mean 2.5%');
  expect(layoutBar(data, { averageMarker: true }).annotations.find(annotation => annotation.id.startsWith('averageMarker'))?.computedText).toContain('2.5%');
  for (const options of [{ topN: { n: 1 } }, { annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan', tolerance: 0.5 }] }]) {
    expect(annOf(layoutBar(data, { annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan' }], ...options } as never), 'valueLine')?.computedText).toBe('Plan 2.5%');
  }
  for (const type of ['bar', 'column', 'line', 'waterfall', 'combo', 'slope', 'scatter', 'bullet', 'mekko', 'variance', 'dot']) {
    const fixture = getFixtures(type).find(fixture => fixture.kind === 'example')!;
    const geometry = layoutResolvedRequest(resolveChartRequest({ type,
      data: type === 'bar' ? data : type === 'bullet' ? { rows: [{ id: 'a', value: 1, target: 4 }, { id: 'b', value: 4, target: 4 }] } : fixture.data,
      options: { ...(type === 'bar' ? {} : fixture.options), valueLine: undefined, format: '0.00%', ...(type === 'bullet' ? { sharedScale: true } : {}),
        annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan' }] } }));
    if (geometry.refused) throw new Error(`${type} refused`);
    expect(annOf(geometry, 'valueLine')?.computedText, type).toBe('Plan 2.50%');
  }
  const counts = { ...data, series: [{ id: 's', values: [1, 4] }] };
  const implicit: { type: string; data: unknown; options?: Record<string, unknown> }[] = [
    ...['bar', 'column', 'line', 'combo', 'slope', 'dot', 'mekko'].map(type => ({ type, data })),
    { type: 'waterfall', data: { items: [{ id: 'a', type: 'total', value: { pct: 1 } }, { id: 'b', value: { pct: 3 } }] } },
    { type: 'scatter', data: { points: [{ id: 'a', x: 1, y: { pct: 1 } }, { id: 'b', x: 2, y: { pct: 4 } }] } },
    { type: 'bullet', data: { rows: [{ id: 'a', value: { pct: 1 } }, { id: 'b', value: { pct: 4 } }] }, options: { sharedScale: true } },
    { type: 'bar', data: counts, options: { variant: 'stacked100' } },
    { type: 'column', data: counts, options: { variant: 'stacked100' } },
    { type: 'line', data: counts, options: { variant: 'stacked100-area' } },
  ];
  const variance = getFixtures('variance').find(fixture => fixture.kind === 'example')!;
  implicit.push({ type: 'variance', data: variance.data, options: { ...variance.options, format: undefined, variant: 'relative' } });
  for (const spec of implicit) {
    const request = resolveChartRequest({ ...spec,
      options: { ...spec.options, annotations: [{ kind: 'valueLine', id: 'plan', value: 2.5, label: 'Plan' }] } });
    const geometry = layoutResolvedRequest(request);
    if (geometry.refused) throw new Error(`${spec.type} refused`);
    expect(annOf(geometry, 'valueLine')?.computedText, `${spec.type} implicit percent`).toBe('Plan 2.5%');
    expect(annOf(geometry, 'valueLine')?.valueText, `${spec.type} hover value`).toBe('2.5%');
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(record => record.target.owner.annotationId === 'plan');
    expect(record?.value.displayed, `${spec.type} hover record`).toBe('2.5%');
  }
  for (const { primaryPercent, format, secondaryFormat, primaryText, secondaryText } of [
    { primaryPercent: true, primaryText: 'Primary 2.5%', secondaryText: 'Secondary 10.5' },
    { primaryPercent: false, primaryText: 'Primary 2.5', secondaryText: 'Secondary 10.5%' },
    { primaryPercent: false, format: '$1,234', primaryText: 'Primary $3', secondaryText: 'Secondary 10.5%' },
    { primaryPercent: false, format: '$1,234', secondaryFormat: '0.000%', primaryText: 'Primary $3', secondaryText: 'Secondary 10.500%' },
  ]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'combo',
      data: { categories: data.categories, series: [
        { id: 'p', values: primaryPercent ? [{ pct: 1 }, { pct: 4 }] : [1, 4] },
        { id: 's', kind: 'line', axis: 'secondary', format: secondaryFormat, values: primaryPercent ? [10, 20] : [{ pct: 10 }, { pct: 20 }] },
      ] }, options: { format, secondaryAxis: { acknowledge: true }, annotations: [
        { kind: 'valueLine', id: 'p', value: 2.5, label: 'Primary' },
        { kind: 'valueLine', id: 's', axis: 'secondary', value: 10.5, label: 'Secondary' },
      ] } }));
    if (geometry.refused) throw new Error('combo refused');
    expect(geometry.annotations.find(annotation => annotation.id === 'p')?.computedText).toBe(primaryText);
    expect(geometry.annotations.find(annotation => annotation.id === 's')?.computedText).toBe(secondaryText);
  }
});

// A column Others sum and a column average marker must keep the percent unit of typed percent cells.
it('keeps the percent unit through column Others and the column average marker', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's', values: [{ pct: 1 }, { pct: 4 }, { pct: 2 }] }] };
  const others = layoutColumn(data, { topN: { n: 1 }, annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan' }] });
  expect(annOf(others, 'valueLine')?.computedText).toBe('Plan 2.5%');
  const marker = layoutColumn(data, { averageMarker: true }).annotations.find(annotation => annotation.id.startsWith('averageMarker'));
  expect(marker?.computedText).toMatch(/^Average 2\.33?%$/);
});

// The average marker mixed a running week into the mean of finished ones. It leaves partial categories out, names the periods it covers in sheet order, and includePartial brings the old mean back.
it('leaves partial categories out of the average marker and names the periods it covers', () => {
  const data = {
    categories: [{ id: 'a', label: 'W1' }, { id: 'b', label: 'W2' }, { id: 'c', label: 'W3', partial: true }],
    series: [{ id: 's', label: 'Series', values: [10, 20, 3] }],
  };
  const middle = {
    categories: ['P1', 'P2', 'P3', 'P4', 'P5'].map((id) => ({ id, ...(id === 'P3' ? { partial: true } : {}) })),
    series: [{ id: 's', values: [10, 20, 60, 40, 50] }],
  };
  // Four runs of kept periods are too many to name; the mean says nothing about its span.
  const scattered = {
    categories: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map((id, i) => ({ id, ...(i % 2 === 1 ? { partial: true } : {}) })),
    series: [{ id: 's', values: [5, 99, 5, 99, 5, 99, 5, 99, 5] }],
  };
  const marker = (layout: typeof layoutColumn, input: object, options: object) => layout(input as never, { averageMarker: true, ...options })
    .annotations.find(annotation => annotation.id.startsWith('averageMarker'))?.computedText;
  for (const layout of [layoutColumn, layoutBar as never]) {
    expect(marker(layout, data, {})).toBe('Average 15 (W1–W2)');
    expect(marker(layout, data, { averageMarker: { includePartial: true } })).toBe('Average 11');
    expect(marker(layout, middle, { sort: { categories: 'desc' } })).toBe('Average 30 (P1–P2, P4–P5)');
    expect(marker(layout, scattered, {})).toBe('Average 5');
  }
});

// An average of 1.25M must not print as "1M" because its raw number is whole: its decimals count at the printed scale.
it('keeps the decimals an average needs at the magnitude of the format', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', label: 'Series', values: [1000000, 1500000] }] };
  const text = (layout: typeof layoutColumn, format: string, values = data) => layout(values, { averageMarker: true, format })
    .annotations.find(annotation => annotation.id.startsWith('averageMarker'))?.computedText;
  expect(text(layoutColumn, '1M')).toBe('Average 1.3M');
  expect(text(layoutBar as never, '1M')).toBe('Average 1.3M');
  expect(text(layoutColumn, '$1k', { ...data, series: [{ id: 's', label: 'Series', values: [2000, 3000] }] })).toBe('Average $2.5k');
});

// A line chart rejects averageMarker, so its mean valueLine is its only average; it must print the mean, as a bar does.
it('keeps the decimals a mean valueLine needs on every chart that draws one', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', label: 'Series', values: [1000000, 1500000] }] };
  const small = { ...data, series: [{ id: 's', label: 'Series', values: [2000, 3000] }] };
  const text = (layout: typeof layoutColumn, format: string, values = data) => layout(values, { format, annotations: [{ kind: 'valueLine', value: 'mean' }] } as never)
    .annotations.find(annotation => annotation.kind === 'valueLine')?.computedText;
  for (const layout of [layoutBar, layoutColumn, layoutLine, layoutDot] as never[]) {
    expect(text(layout, '1M')).toBe('Average 1.3M');
    expect(text(layout, '1.0M')).toBe('Average 1.25M');
    expect(text(layout, '$1k', small)).toBe('Average $2.5k');
  }
});

// A reference at 2.5 must not call itself 3 because the plotted values use an integer format.
it('keeps a value line precise unless its author chooses a format', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', label: 'Series', values: [1, 4] }] };
  const draw = (value: number, format?: string) => layoutBar(data, {
    size: { width: 640, height: 360 },
    annotations: [{ kind: 'valueLine', value, label: 'Plan', ...(format ? { format } : {}) }],
  });
  expect(annOf(draw(2.5), 'valueLine')?.computedText).toBe('Plan 2.5');
  expect(annOf(draw(2.54), 'valueLine')?.computedText).toBe('Plan 2.54');
  expect(annOf(draw(2.543), 'valueLine')?.computedText).toBe('Plan 2.54');
  expect(annOf(draw(2.543, '1.0000'), 'valueLine')?.computedText).toBe('Plan 2.5430');
  expect(annOf(draw(2.5, '1'), 'valueLine')?.computedText).toBe('Plan 3');
  expect(annOf(layoutBar(data, { format: '1', annotations: [{ kind: 'valueLine', value: 2.5, label: 'Plan' }] }), 'valueLine')?.computedText).toBe('Plan 3');
  expect(annOf(layoutLine(data, { annotations: [{ kind: 'valueLine', value: 2.543, label: 'Plan' }] }), 'valueLine')?.computedText).toBe('Plan 2.54');
  expect(annOf(layoutLine(data, { annotations: [{ kind: 'valueLine', value: 0.034, label: 'Plan' }] }), 'valueLine')?.computedText).toBe('Plan 0.034');
  // The fallback must not drop below the value's own automatic precision: print 0.00493, not <0.01.
  // Default number rule: before "Plan 0.0049" and "Plan 0.034" (a value in no set prints as a set of one).
  expect(annOf(layoutLine(data, { annotations: [{ kind: 'valueLine', value: 0.00493, label: 'Plan' }] }), 'valueLine')?.computedText).toBe('Plan 0.00493');
  expect(annOf(layoutLine(data, { annotations: [{ kind: 'valueLine', value: 0.0341, label: 'Plan' }] }), 'valueLine')?.computedText).toBe('Plan 0.0341');
  expect(annOf(draw(0.0341), 'valueLine')?.computedText).toBe('Plan 0.0341');
  const mean = layoutColumn({ categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's', label: 'Series', values: [1, 2, 2] }] }, { averageMarker: true });
  // Default number rule: before "1.7" (a mean is a statistic, a set of one).
  expect(mean.annotations.find(annotation => annotation.id.startsWith('averageMarker'))?.valueText).toBe('1.67');
  expect(renderSvg(draw(2.543) as never, resolveTheme())).toBe(renderSvg(draw(2.543) as never, resolveTheme()));
});

// ---------------------------------------------------------------- --------

describe('yearSpan — the date math nothing covered', () => {
  it('counts an end-of-month anniversary as a whole year', () => {
    expect(yearSpan('2024-02-29', '2025-02-28')).toBe(1);
  });

  it('counts the same month and day as whole years, also 28 February across a leap year', () => {
    expect(yearSpan('2023-02-28', '2024-02-28')).toBe(1);
    expect(yearSpan('2024-02-28', '2025-02-28')).toBe(1);
  });
});

// A label that names a month, a quarter or a half read as a bare last-word year, so the rate ran over the wrong span and no warning said so.
// Default number rule: a growth rate prints two digits. Before: "+36.8%", "+45.6%", "+12.5%" and "+26.5% p.a.".
it.each([
  [['Jan 2023', 'Jul 2024'], '+37% p.a.'],
  [['January 2023', 'July 2024'], '+37% p.a.'],
  [["Jan '23", "Jul '24"], '+37% p.a.'],
  [['Mär 2023', 'Sep 2024'], '+37% p.a.'],
  [['Q1 FY23', 'Q3 FY24'], '+37% p.a.'],
  [['1H 2023', '2H 2024'], '+37% p.a.'],
  [['Revenue Q4 2023', 'Revenue Q1 2025'], '+46% p.a.'],
  [['FY98', 'FY02'], '+12% p.a.'],
  [['2023-01-01', '2024-07-01'], '+37% p.a.'],
  [['Plan 2024', 'Actual 2026'], '+26% p.a.'],
  [['Plan 2024', 'Actual 2026F'], '+26% p.a.'],
  // A scenario name before a quarter must not block the rate when both periods are the same quarter.
  [['Actual Q4 2023', 'Plan Q4 2025'], '+26% p.a.'],
  [['Actual Q4 2023', 'Plan Q1 2025'], undefined],
  // Default number rule: before "+60.0% p.a." (twice).
  [['FY 2023', 'FY2024'], '+60% p.a.'],
  [['FY 2023', 'FY 24'], '+60% p.a.'],
  [['Mid 2023', 'End 2024'], undefined],
  [['Spring 2023', 'Autumn 2024'], undefined],
  [['Sprint 3 2023', 'Sprint 7 2024'], undefined],
  [['W1 2023', 'W27 2024'], undefined],
  [['Wk 1 2023', 'Wk 27 2024'], undefined],
  [['Jan-23', 'Jul-24'], undefined],
])('reads the years of %j from the whole period, or prints no rate', (labels, text) => {
  const data = {
    // An ISO date is the category id alone, as a time series carries it.
    categories: labels.map((label, i) => (/^\d{4}-\d\d-\d\d$/.test(label) ? { id: label } : { id: `c${i}`, label })),
    series: [{ id: 'a', label: 'A', values: [100, 160] }],
  };
  const geometry = layoutColumn(data as never, { annotations: [{ kind: 'cagr' }] } as never);
  expect(annOf(geometry, 'cagr')?.computedText).toBe(text);
  if (text === undefined) expect(codes(geometry)).toContain('cagr-no-dates');
});

// The ends of an arrow show its span, so years in the oval only widen it and cover more of the line.
it('prints the rate alone on each of several cagr arrows unless period asks for the years', () => {
  const data = {
    categories: [{ id: 'y1', label: '2021', date: '2021-12-31' }, { id: 'y2', label: '2022', date: '2022-12-31' }, { id: 'y3', label: '2024', date: '2024-12-31' }],
    series: [{ id: 'a', label: 'A', values: [100, 120, 160] }],
  };
  const texts = (extra: object) => layoutColumn(data, { annotations: [{ kind: 'cagr', shape: 'arrow', to: 'y2', ...extra }, { kind: 'cagr', shape: 'arrow' }] } as never)
    .annotations.filter((ann) => ann.kind === 'cagr').map((ann) => ann.computedText);
  // Default number rule: before "+20.0% p.a." and "+17.0% p.a.".
  expect(texts({})).toEqual(['+20% p.a.', '+17% p.a.']);
  expect(texts({ period: true })[0]).toBe('2021–2022: +20% p.a.');
});

// An oval wider than the span would hide the whole arrow, head included, so the bracket must show the span.
it('draws a cagr too short for its oval as a bracket and says so', () => {
  const categories = Array.from({ length: 12 }, (_, i) => ({ id: `y${i}`, label: `${2010 + i}`, date: `${2010 + i}-12-31` }));
  const data = { categories, series: [{ id: 'a', label: 'A', values: categories.map((_, i) => 100 + i) }] };
  const geometry = layoutColumn(data, { size: { width: 480 }, annotations: [{ kind: 'cagr', from: 'y3', to: 'y4', shape: 'arrow' }] } as never);
  expect(codes(geometry)).toContain('cagr-arrow-no-room');
});

// A value line under the oval must not cost the chart its rate: the solver dropped the seat and the whole arrow with it.
it('keeps the rate of a cagr arrow when a value line crosses its oval', () => {
  const data = {
    categories: ['2021', '2022', '2023', '2024'].map((label) => ({ id: `y${label}`, label, date: `${label}-12-31` })),
    series: [{ id: 'a', label: 'A', values: [100, 120, 140, 160] }],
  };
  const geometry = layoutBar(data, { annotations: [{ kind: 'valueLine', value: 170, label: 'Plan' }, { kind: 'cagr', shape: 'arrow' }] } as never);
  expect(codes(geometry)).not.toContain('cagr-arrow-no-room');
  // Default number rule: before "+17.0% p.a.".
  expect(renderSvg(geometry as never, resolveTheme())).toContain('+17% p.a.');
});

// An arrow from over an inner layer would read as the growth of the whole stack, so the bracket keeps the rate on that layer.
it('draws a cagr on an inner stack layer as a bracket and says so', () => {
  const data = {
    categories: [{ id: 'y1', label: '2021', date: '2021-12-31' }, { id: 'y2', label: '2024', date: '2024-12-31' }],
    series: [{ id: 'a', label: 'A', values: [40, 50] }, { id: 'b', label: 'B', values: [30, 45] }],
  };
  const geometry = layoutColumn(data, { variant: 'stacked', annotations: [{ kind: 'cagr', from: { categoryId: 'y1', seriesId: 'a' }, to: { categoryId: 'y2', seriesId: 'a' }, shape: 'arrow' }] } as never);
  expect(codes(geometry)).toContain('cagr-arrow-no-room');
  expect(annOf(geometry, 'cagr')?.computedText).toContain('p.a.');
});

describe('a cagr without a usable span must not assert a per-annum rate', () => {
  const fixture = waterfallFixtures.find((item) => item.id === 'ebit-bridge')!;
  // The fixture totals are labelled FY21 and FY24. Since the label-year
  // inference a label that names a year IS a usable span, so
  // the refusal cases relabel the totals to plain words first.
  const unlabelled = (item: Record<string, unknown>) =>
    item.type === 'total' ? { ...item, label: item.id === 'fy21' ? 'Opening' : 'Closing' } : item;
  const withDates = (mapper: (item: Record<string, unknown>, n: number) => unknown) =>
    layoutWaterfall(
      { ...fixture.data, items: fixture.data.items.map((item, n) => mapper(unlabelled(item as never), n)) } as never,
      {
        ...fixture.options,
        annotations: [{ kind: 'cagr' }],
      } as never,
    );

  it('reads the span from fiscal-year labels when the dates are absent, and says so', () => {
    const geometry = layoutWaterfall(
      { ...fixture.data, items: fixture.data.items.map(({ date: _date, ...item }) => item) } as never,
      { ...fixture.options, annotations: [{ kind: 'cagr' }] } as never,
    );
    expect(annOf(geometry, 'cagr')?.computedText).toBe('+5.6% p.a.');
    expect(codes(geometry)).not.toContain('cagr-no-dates');
    expect(codes(geometry)).toContain('cagr-span-from-labels');
  });

  it.each([
    ['absent', (item: Record<string, unknown>) => ({ ...item, date: undefined })],
    ['year only', (item: Record<string, unknown>, n: number) => ({ ...item, date: String(2020 + n) })],
    ['unpadded', (item: Record<string, unknown>, n: number) => ({ ...item, date: `${2020 + n}-1-1` })],
    ['slashed', (item: Record<string, unknown>, n: number) => ({ ...item, date: `01/01/${2020 + n}` })],
  ])('refuses out loud on %s dates instead of printing total growth as "p.a."', (_name, mapper) => {
    const geometry = withDates(mapper as never);
    // A wrong text would be "+17.6% p.a." — the TOTAL growth over the span, annualised
    // by nothing at all. Nothing per-annum may survive.
    expect(annOf(geometry, 'cagr')).toBeUndefined();
    expect(codes(geometry)).toContain('cagr-no-dates');
    const warning = (geometry.warnings ?? []).find((w) => w.code === 'cagr-no-dates')!;
    // The suppressed element leaves a trace that says WHY.
    expect(warning.message).toMatch(/YYYY-MM-DD/);
    expect(warning.suggest).toMatch(/diff/);
  });

  it('refuses a zero-length span rather than dividing by it', () => {
    const geometry = withDates((item: Record<string, unknown>) =>
      item.date === undefined ? item : { ...item, date: '2024-12-31' },
    );
    expect(annOf(geometry, 'cagr')).toBeUndefined();
    expect(codes(geometry)).toContain('cagr-zero-span');
  });
});

// ---------------------- dot with cagr: anchors carry dates ------

describe('dot declares cagr, so its anchors must carry dates', () => {
  const dotData = {
    categories: [
      { id: 'fy21', label: 'FY21', date: '2021-12-31' },
      { id: 'fy24', label: 'FY24', date: '2024-12-31' },
    ],
    series: [{ id: 's', label: 'S', values: [100, 200] }],
  };

  // Default number rule: before "+26.0% p.a.".
  it('annualises over the category dates (100 -> 200 across 3y = +26% p.a.)', () => {
    const geometry = layoutDot(dotData as never, { annotations: [{ kind: 'cagr' }] } as never);
    // The bug printed "+100.0% p.a." — the total doubling, because the dot
    // anchors carried no date at all and yearSpan fell back to 1.
    expect(annOf(geometry, 'cagr')?.computedText).toBe('+26% p.a.');
  });

  it('refuses rather than fabricates when the dot categories have no dates', () => {
    // Year-bearing labels carry the period, as on every other chart. Dot anchors carry
    // their row label; labels without a year refuse.
    const fromLabels = { ...dotData, categories: dotData.categories.map((c) => ({ id: c.id, label: c.label })) };
    // Default number rule: before "+26.0% p.a.".
    expect(annOf(layoutDot(fromLabels as never, { annotations: [{ kind: 'cagr' }] } as never), 'cagr')?.computedText).toBe('+26% p.a.');
    const undated = { ...dotData, categories: dotData.categories.map((c, i) => ({ id: c.id, label: ['North', 'South'][i] })) };
    const geometry = layoutDot(undated as never, { annotations: [{ kind: 'cagr' }] } as never);
    expect(annOf(geometry, 'cagr')).toBeUndefined();
    expect(codes(geometry)).toContain('cagr-no-dates');
  });
});

// ---------------------------------------------------------------- --------

describe('a stacked100 SEGMENT annotation reports the value, not the share', () => {
  const data = {
    categories: [
      { id: 'q1', label: 'Q1', date: '2021-12-31' },
      { id: 'q2', label: 'Q2', date: '2024-12-31' },
    ],
    series: [
      { id: 'a', label: 'A', values: [10, 20] },
      { id: 'b', label: 'B', values: [5, 20] },
    ],
  };
  // q1: a=10 of 15 -> the plotted percentage is 66.7, the value is 10.
  const segmentAbs = [{ kind: 'abs', at: { categoryId: 'q1', seriesId: 'a' } }];
  const segmentCagr = [
    {
      kind: 'cagr',
      from: { categoryId: 'q1', seriesId: 'a' },
      to: { categoryId: 'q2', seriesId: 'a' },
    },
  ];
  // All FOUR composition surfaces, each in its own 100% mode. Whatever the
  // geometry is drawn in, the ANNOTATION must speak absolutes.
  const surfaces: [string, (annotations: unknown, format?: string) => unknown][] = [
    ['column.stacked100', (a, format) => layoutColumn(data as never, { variant: 'stacked100', annotations: a, format } as never)],
    ['bar.stacked100', (a, format) => layoutBar(data as never, { variant: 'stacked100', annotations: a, format } as never)],
    ['mekko.stacked100', (a, format) => layoutMekko(data as never, { variant: 'stacked100', annotations: a, format } as never)],
    [
      'line.stacked100-area',
      (a, format) =>
        layoutLine(data as never, {
          variant: 'area',
          valueAxis: { percent: true },
          annotations: a,
          format,
        } as never),
    ],
  ];

  // A percent format sets the shares of a 100% axis. abs and delta state source values, and printed "10.0%" and "+10.0pp" under it.
  it.each(surfaces)('%s keeps the percent format of the shares off abs and delta', (_name, layout) => {
    const delta = [{ kind: 'delta', at: { categoryId: 'q2', seriesId: 'a' }, vs: { categoryId: 'q1', seriesId: 'a' } }];
    expect(annOf(layout(segmentAbs, '1.0%') as never, 'abs')?.computedText).toBe('10');
    expect(annOf(layout(delta, '1.0%') as never, 'delta')?.computedText).toBe('+10');
  });

  it.each(surfaces)('%s reports 10, not the plotted 67', (_name, layout) => {
    expect(annOf(layout(segmentAbs) as never, 'abs')?.computedText).toBe('10');
  });

  it.each(surfaces)('%s runs segment diff math on the VALUE, not the share', (_name, layout) => {
    // a: 10 of 15 (66.7%) -> 20 of 40 (50%). The share FELL; the value ROSE.
    const geometry = layout([
      {
        kind: 'diff',
        mode: 'relative',
        from: { categoryId: 'q1', seriesId: 'a' },
        to: { categoryId: 'q2', seriesId: 'a' },
      },
    ]);
    // Column and bar drop the arrow on a 100% axis: it would state a change the equal columns do not show.
    expect(annOf(geometry as never, 'diff')?.computedText).toBe(_name.startsWith('column') || _name.startsWith('bar') ? undefined : '+100%');
  });

  // bar, column, mekko, and line all declare cagr; each annualises the VALUE.
  it.each(surfaces)(
    '%s annualises the VALUE, not the share drift',
    (_name, layout) => {
      // a runs 10 -> 20 over exactly 3 years = +26% p.a. (before the default number rule "+26.0% p.a."). Its SHARE runs
      // 66.7% -> 50%; annualising the share printed "+6.3% p.a." on
      // line/stacked100-area before this repair. The rate names the series it reads.
      expect(annOf(layout(segmentCagr) as never, 'cagr')?.computedText).toBe('A +26% p.a.');
    },
  );

  it('line.stacked100-area keeps the untouched variants and rebase100 honest', () => {
    const plain = layoutLine(data as never, { annotations: segmentAbs } as never);
    expect(annOf(plain, 'abs')?.computedText).toBe('10');
    const stackedArea = layoutLine(data as never, {
      variant: 'stacked-area',
      annotations: segmentAbs,
    } as never);
    expect(annOf(stackedArea, 'abs')?.computedText).toBe('10');
    // rebase100 declares the whole chart an index — there "the value" IS the
    // index, exactly as the point/endpoint labels render it.
    const indexed = layoutLine(data as never, {
      rebase100: true,
      annotations: [{ kind: 'abs', at: { categoryId: 'q2', seriesId: 'a' } }],
    } as never);
    expect(annOf(indexed, 'abs')?.computedText).toBe('200');
  });

  it('leaves the CATEGORY branch and non-stacked100 variants untouched', () => {
    const category = layoutColumn(data as never, {
      variant: 'stacked100',
      annotations: [{ kind: 'abs', at: { categoryId: 'q1' } }],
    } as never);
    expect(annOf(category, 'abs')?.computedText).toBe('15');
    for (const variant of ['stacked', 'grouped'] as const) {
      const geometry = layoutColumn(data as never, { variant, annotations: segmentAbs } as never);
      expect(annOf(geometry, 'abs')?.computedText).toBe('10');
    }
  });
});

// ---------------------------------------------------------------- --------

describe('relative diff must not invert its sign on a negative base', () => {
  const relDiff = (v0: number, v1: number, mode: 'relative' | 'reversed' = 'relative') =>
    layoutColumn(
      {
        categories: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        series: [{ id: 's', label: 'S', values: [v0, v1] }],
      } as never,
      {
        annotations: [{ kind: 'diff', mode, from: { categoryId: 'a' }, to: { categoryId: 'b' } }],
      } as never,
    );

  it.each([
    // base, tip, text, tone — the sign must follow the direction of the move.
    [-100, 50, '+150%', 'neutral'],
    [-100, -50, '+50%', 'neutral'],
    [-100, -200, '−100%', 'bad'],
    [-100, -100, '0%', 'neutral'],
  ])('%d -> %d renders %s (%s)', (v0, v1, text, tone) => {
    const geometry = relDiff(v0 as number, v1 as number);
    const diff = annOf(geometry, 'diff')!;
    expect(diff.computedText).toBe(text);
    expect(diff.tone).toBe(tone);
    expect(codes(geometry)).toContain('diff-negative-base');
  });

  it.each([
    [100, 150, '+50%', 'neutral'],
    [100, 50, '−50%', 'bad'],
    [100, -50, '−150%', 'bad'],
  ])('leaves the positive-base cases byte-identical: %d -> %d = %s', (v0, v1, text, tone) => {
    const geometry = relDiff(v0 as number, v1 as number);
    const diff = annOf(geometry, 'diff')!;
    expect(diff.computedText).toBe(text);
    expect(diff.tone).toBe(tone);
    expect(codes(geometry)).not.toContain('diff-negative-base');
  });

  it('applies the same correction to mode:"reversed"', () => {
    // reversed swaps base/tip: base = -100 (B), tip = 50 (A).
    const geometry = relDiff(50, -100, 'reversed');
    expect(annOf(geometry, 'diff')?.computedText).toBe('+150%');
    expect(codes(geometry)).toContain('diff-negative-base');
  });

  // Every mode that prints the percent says how it reads: 'both' and a delta printed "+250%" off −20 with no warning.
  it.each([
    { kind: 'diff', from: 'a', to: 'b', mode: 'both' },
    { kind: 'delta', at: 'b', vs: 'a', mode: 'relative' },
    { kind: 'delta', at: 'b', vs: -20, mode: 'both' },
  ])('warns for $kind in mode $mode', (annotation) => {
    const chart = (extra: object) => layoutColumn({ categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', label: 'S', values: [-20, 30] }] } as never,
      { annotations: [{ ...annotation, ...extra }] } as never);
    expect(codes(chart({}))).toContain('diff-negative-base');
    expect(codes(chart({ mode: 'absolute' }))).not.toContain('diff-negative-base');
  });

  it('still refuses a zero base', () => {
    const geometry = relDiff(0, 50);
    expect(annOf(geometry, 'diff')).toBeUndefined();
    expect(codes(geometry)).toContain('ref-zero');
  });
});

// The record of a growth rate under its series name gave the name alone as the displayed text.
it('records the whole text of a label that prints a headline over its number', () => {
  const geometry = layoutBar({ categories: [{ id: 'a', label: '2023' }, { id: 'b', label: '2024' }], series: [{ id: 'n', label: 'North', values: [100, 121] }, { id: 's', label: 'South', values: [50, 60] }] } as never,
    { variant: 'grouped', annotations: [{ kind: 'cagr', from: { categoryId: 'a', seriesId: 'n' }, to: { categoryId: 'b', seriesId: 'n' } }] } as never);
  expect(claimsForChart('bar', geometry as never).find((claim) => claim.id === 'annotation:cagr-1')?.output.displayed).toBe('North +21% p.a.');
});

// ---------------------- cagr from a start at or below zero ------

describe('cagr from a start at or below zero omits the rate', () => {
  const cagr = (v0: number, v1: number) =>
    layoutColumn(
      {
        categories: [
          { id: 'a', label: 'A', date: '2021-12-31' },
          { id: 'b', label: 'B', date: '2024-12-31' },
        ],
        series: [{ id: 's', label: 'S', values: [v0, v1] }],
      } as never,
      {
        annotations: [{ kind: 'cagr', from: { categoryId: 'a' }, to: { categoryId: 'b' } }],
      } as never,
    );

  // Default number rule: before "+26.0% p.a." and "−20.6% p.a.".
  it.each([
    [100, 200, '+26% p.a.'],
    [100, 50, '−21% p.a.'],
  ])('%d -> %d over 3 years = %s', (v0, v1, text) => {
    expect(annOf(cagr(v0 as number, v1 as number), 'cagr')?.computedText).toBe(text);
  });

  // A sign-flipped rate from a loss read as compound growth.
  it.each([[-100, -200], [-100, -50], [-100, 50], [0, 50]])('omits %d -> %d and warns', (v0, v1) => {
    const geometry = cagr(v0 as number, v1 as number);
    expect(annOf(geometry, 'cagr')).toBeUndefined();
    expect(codes(geometry)).toContain('cagr-undefined');
  });

  // A -100% from an end of zero was drawn while the shared helper refused it, so its receipt failed.
  it.each([[100, 200], [100, 0]])('agrees with the public cagr() and the receipt check for %d -> %d', (v0, v1) => {
    const geometry = cagr(v0 as number, v1 as number);
    const claim = claimsForChart('column', geometry as never).find((c) => c.op === 'annotation-cagr@1')!;
    expect(recomputeClaim(claim).status).toBe('reproduced');
    expect(publicCagr(v0 as number, v1 as number, 3)).toBeCloseTo(claim.output.raw!, 8);
  });
});

// Generated annotations must keep small differences and rates visible while an authored format stays fixed.
it('keeps nonzero automatic annotation values off zero', () => {
  const geometry = layoutColumn({
    categories: [{ id: 'a', label: '2021', date: '2021-01-01' }, { id: 'b', label: '2022', date: '2022-01-01' }],
    series: [{ id: 's', label: 'S', values: [1, 1.000004] }],
  }, { annotations: [
    { id: 'abs-auto', kind: 'diff', mode: 'absolute', from: 'a', to: 'b' },
    { id: 'pct-auto', kind: 'diff', mode: 'relative', from: 'a', to: 'b' },
    { id: 'cagr-auto', kind: 'cagr', from: 'a', to: 'b' },
    { id: 'abs-authored', kind: 'diff', mode: 'absolute', from: 'a', to: 'b', format: '$1,234' },
  ] });
  const text = (id: string) => geometry.annotations.find(annotation => annotation.id === id)?.computedText;
  // Before: +4.0 × 10⁻⁶ (scientific default).
  expect(text('abs-auto')).toBe('+0.000004');
  expect(text('pct-auto')).toBe('+0.0004%');
  expect(text('cagr-auto')).toBe('+0.0004% p.a.');
  expect(text('abs-authored')).toBe('$0');
});

describe('derived annotation numbers use the chart precision, language and unit', () => {
  const categories = [
    { id: 'a', label: '2021', date: '2021-12-31' },
    { id: 'b', label: '2022', date: '2022-12-31' },
    { id: 'c', label: '2023', date: '2023-12-31' },
  ];

  it('prints small differences with a decimal in the chart language, toned by what they print', () => {
    const geometry = layoutColumn(
      { categories, series: [{ id: 's', label: 'S', values: [1.2, 1.6, 1.62] }] } as never,
      {
        locale: { language: 'de' },
        annotations: [{ kind: 'diff', from: 'a', to: 'b', mode: 'absolute' }, { kind: 'delta', at: 'c', vs: 'b' }],
      } as never,
    );
    // Default number rule: before "+0,40" (marks come from the chart's marks, default '.').
    expect(annOf(geometry, 'diff')?.computedText).toBe('+0.40');
    // Default number rule: before "+0,020" (a change joins its level set; marks default to '.').
    expect(annOf(geometry, 'delta')?.computedText).toBe('+0.02');
    // The delta prints +0,020, a visible difference, so it has a direction; only a true zero is neutral.
    expect(annOf(geometry, 'delta')?.tone).toBe('good');
  });

  it('reads a grouped category anchor on one series, not the sum of the group', () => {
    const geometry = layoutColumn(
      {
        categories,
        series: [
          { id: 'rev', label: 'Revenue', values: [100, 130, 160] },
          { id: 'cost', label: 'Cost', values: [100, 90, 70] },
        ],
      } as never,
      { variant: 'grouped', annotations: [{ kind: 'diff', from: 'a', to: 'c' }] } as never,
    );
    expect(annOf(geometry, 'diff')?.computedText).toBe('+60%');
  });

  it('prints the absolute difference of two percent levels in points', () => {
    const geometry = layoutLine(
      { categories, series: [{ id: 'm', label: 'Margin', values: [{ pct: 12.5 }, { pct: 13.1 }, { pct: 15.2 }] }] } as never,
      { annotations: [{ kind: 'diff', from: 'a', to: 'c', mode: 'absolute' }] } as never,
    );
    expect(annOf(geometry, 'diff')?.computedText).toBe('+2.7pp');
  });
});

// ---------------------------------------------------------------- --------

describe('fixed line references remain visible at their authored value', () => {
  it('places a 5x ceiling inside a plot whose data tops out at 4.24', () => {
    const geometry = layoutLine(
      {
        categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        series: [{ id: 'ratio', label: 'Ratio', values: [3.6, 4.24] }],
      } as never,
      {
        seriesLabels: 'none', valueLabels: 'none',
        annotations: [{ kind: 'valueLine', id: 'ceiling', value: 5 }],
      } as never,
    );
    const annotation = geometry.annotations?.find((item) => item.id === 'ceiling');
    const node = geometry.scene.find((item) => annotation?.nodeIds.includes(item.id));
    // Default number rule: before "5" (a value in no set joins the group whose format covers its decimals).
    expect(annotation?.computedText).toBe('5.00');
    expect(node?.t).toBe('line');
    if (node?.t === 'line') {
      expect(node.y1).toBeGreaterThanOrEqual(geometry.plot.y);
      expect(node.y1).toBeLessThanOrEqual(geometry.plot.y + geometry.plot.h);
    }
  });
});

// Prevents one value from printing two scales: the bar, the React text and the hover card read alike,
// also where the engine scale prints "Mrd." on a German chart. Only the card of a value that its label prints as zero
// differs: it keeps the digits ("$1.0 billion" for 1e9 under "$1.0 trillion").
it('prints a magnitude the same on every surface', async () => {
  // An authored format keeps its scale word: 2.5e12 under '1,0M' prints in millions, 1e9 under '$1.0 trillion' in trillions.
  for (const [format, language, text, value, card] of [['$1.0 trillion', 'en', '$2.5 trillion', 2.5e12], ['1,0 Bio.', 'de', '2,5 Bio.', 2.5e12], ['1,0M', 'de', '2.500.000,0M', 2.5e12],
    // Default number rule: before card "$1.0 billion" (the card prints a zeroed value by the rule as a set of one).
    ['$1.0 trillion', 'en', '$0.0 trillion', 1e9, '$1B'], [undefined, 'de', '2,5 Mrd.', 2.5e9]] as const) {
    const data = { categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], series: [{ id: 's', label: 'Sales', values: [value, value / 6] }] };
    const options = { format, locale: { language, decimal: language === 'de' ? ',' : '.', thousands: language === 'de' ? '.' : ',' }, valueLabels: 'all', size: { width: 640, height: 400 } };
    const request = resolveChartRequest({ type: 'column', data, options } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const svg = renderSvg(geometry as never, request.theme);
    const react = renderToStaticMarkup(createElement(ColumnChart, { data, ...options, prepared: await prepareChart({ type: 'column', data, options } as never) } as never));
    for (const output of [svg, react]) expect(output, `${format} ${language}`).toContain(`>${text}<`);
    const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find(entry => entry.target.owner.categoryId === 'a')!;
    // The card prints the drawn label, also without a format. Where the label prints zero, the card keeps the digits.
    expect(labelCardContent(record, request.locale?.language).rows.map(row => row.text)).toContain(`Sales: ${card ?? text}`);
  }
});

// A line at 20 named 'Improve from -20' or 'Top 120' printed no value of its own, so it read as a line at -20 or 120.
it('adds a reference line value unless the name holds that same number', () => {
  const text = (value: number, label: string) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'line',
    data: { categories: ['a', 'b'], series: [{ id: 's', label: 'S', values: [5, 40] }] },
    options: { annotations: [{ kind: 'valueLine', value, label }] } } as never))).labels.find(entry => entry.kind === 'valueLine')?.text;
  expect(text(20, 'Improve from -20')).toBe('Improve from -20: 20');
  expect(text(20, 'Top 120')).toBe('Top 120: 20');
  expect(text(20, 'Target 20')).toBe('Target 20');
  expect(text(20, 'FY-20')).toBe('FY-20');
  expect(text(-20, 'Floor -20')).toBe('Floor -20');
});

// A quotient or fit was cleaned at its operands' scale: a percent change of operands near 1e12 recorded 10 for a
// printed +11.8%, and a slope of 1e-6 over x in the millions recorded 0. Equal totals must still record no change.
it('records a quotient at its own precision, whatever the size of its operands', () => {
  const claims = (type: string, data: unknown, options: object = {}, annotations?: unknown[]) => claimsForChart(type, requireGeometry(layoutResolvedRequest(
    resolveChartRequest({ type, data, options: { size: { width: 480 }, ...options }, ...(annotations ? { annotations } : {}) } as never))));
  const kpi = claims('kpi', { label: 'Net revenue', value: 4.82e12, compare: [{ vs: 4.31e12, label: 'YoY' }] });
  expect(kpi.find((claim) => claim.op === 'percentDelta@1')?.output.raw).toBeCloseTo(11.833, 3);
  const table = (calc: unknown) => claims('table', {
    columns: [{ id: 'kpi', kind: 'rowLabel', label: 'KPI' }, { id: 'now', kind: 'value', label: 'Now' }, { id: 'before', kind: 'value', label: 'Before' },
      { id: 'change', kind: 'computed', label: 'Change', format: '+1.0%', calc }],
    rows: [{ id: 'sessions', label: 'Sessions', cells: { now: 118.4e9, before: 121.9e9 } }],
  }).find((claim) => claim.id === 'table:sessions:change')?.output.raw;
  expect(table({ op: 'percentDelta', a: 'now', b: 'before' })).toBeCloseTo(-2.871, 3);
  expect(table({ op: 'abs', of: { op: 'percentDelta', a: 'now', b: 'before' } })).toBeCloseTo(2.871, 3);
  const trend = claims('scatter', { points: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1e6, y: 1 }, { id: 'c', x: 2e6, y: 2 }] }, { trend: true });
  expect(trend.find((claim) => claim.op === 'ols-slope@2')?.output.raw).toBeCloseTo(1e-6, 12);
  expect(trend.find((claim) => claim.op === 'ols-r2@2')?.output.raw).toBeCloseTo(1, 9);
  const growth = claims('line', { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    series: [{ id: 'x', label: 'X', values: [0.3, 0.1] }, { id: 'y', label: 'Y', values: [0, 0.2] }] }, { variant: 'stacked-area' },
  [{ id: 'growth', kind: 'diff', from: 'a', to: 'b', mode: 'relative' }]);
  expect(growth.find((claim) => claim.op.startsWith('annotation-diff-relative'))?.output.raw).toBe(0);
});

// The average marker drew "Average 5.009%" while its hover value read "5.0%" (column) or "5.01%" (bar).
it('an average marker hover value prints as its drawn label does (column, bar)', () => {
  const data = { valueKind: 'fraction', categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], series: [{ id: 's', label: 'Rate', values: [0.05012, 0.04998, 0.05016] }] };
  for (const type of ['column', 'bar']) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options: { title: 'T', averageMarker: true } } as never) as never));
    const marker = geometry.annotations.find((annotation) => annotation.id === 'averageMarker');
    // Default number rule: before "Average 5.009%" and "5.009%".
    expect([marker?.computedText, marker?.valueText], type).toEqual(['Average 5.01%', '5.01%']);
  }
});

// An authored value line may take the id 'averageMarker'; its hover value kept its own format, not the generated marker's.
it('an authored value line named averageMarker keeps its own format in the hover value', () => {
  const data = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], series: [{ id: 's', label: 'Rate', values: [4.1, 5.2] }] };
  const annotations = [{ kind: 'valueLine', id: 'averageMarker', value: 12.34, format: '0.00' }];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: { unit: '%', annotations } } as never) as never));
  const line = geometry.annotations.find((annotation) => annotation.id === 'averageMarker');
  expect([line?.computedText, line?.valueText]).toEqual(['12.34', '12.34']);
});

// An abs on a series with unit % printed "4.1" beside the series label "4.1%", and "4.1" beside a bar or dot label "4.12".
it('abs prints the anchored value as its point label does (combo, bar, dot)', () => {
  const series = [{ id: 'r', label: 'Rate', unit: '%', values: [3.14, 4.12] }, { id: 'q', label: 'Other', unit: '%', values: [2.5, 2.7] }];
  const categories = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
  const abs = (type: string, data: object, options: object = {}) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options: { title: 'T', annotations: [{ kind: 'abs', at: { categoryId: 'b', seriesId: 'r' } }], ...options } } as never) as never));
    return geometry.annotations.find((annotation) => annotation.kind === 'abs')?.computedText;
  };
  expect(abs('bar', { categories, series })).toBe('4.12');
  expect(abs('dot', { categories, series })).toBe('4.12');
  const combo = { categories, series: [{ id: 'v', label: 'Volume', values: [100, 140] }, { ...series[0], kind: 'line', axis: 'secondary', values: [3.1, 4.1] }] };
  expect(abs('combo', combo, { unit: '$m', secondaryAxis: { acknowledge: true } })).toBe('4.1%');
});

// A callout's ${value} printed −600,000 beside a mark whose label prints −600k, so one value read as two numbers.
it("prints ${value} in a callout as the anchored mark's drawn label prints it (column, dot)", () => {
  const data = {
    categories: ['cloud', 'devices', 'services', 'legacy'].map((id) => ({ id, label: id })),
    series: [{ id: 'd', label: 'Δ vs PY', values: [9_600_000, 400_000, -600_000, -7_400_000] }],
  };
  const layout = (type: string, at: object | string) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data,
    options: { title: 'T', size: { width: 480 }, annotations: [{ kind: 'callout', at, text: 'Held flat: ${value}' }] } } as never) as never));
  const column = layout('column', { categoryId: 'services', seriesId: 'd' });
  // Default number rule: before "−600k" on the label and in the callout.
  expect(column.labels.find((label) => label.id === 'point:d:services')?.text).toBe('−0.6M');
  expect(column.annotations[0]?.computedText).toBe('Held flat: −0.6M');
  // A dot's label stands beside the dot, so the callout leaves the repeated number out and says so.
  const dot = layout('dot', 'services');
  expect(dot.annotations[0]?.computedText).toBe('Held flat');
  expect(dot.warnings.find((warning) => warning.code === 'annotation-value-on-mark')?.message).toContain('−0.6M'); // Default number rule: before "−600k".
});

// A difference of two percent levels printed as a number of its own ("+4.35" for 22.4 to 26.75). It is in percentage points: a change set, two digits.
it('prints a difference of percent levels as a change set', () => {
  const geometry = layoutLine({ categories: ['q1', 'q2', 'q3', 'q4'].map((id) => ({ id, label: id.toUpperCase() })), series: [{ id: 's', label: 'Margin', values: [22.4, 23.1, 21.8, 26.75] }] },
    { unit: '%', annotations: [{ kind: 'delta', at: { categoryId: 'q4', seriesId: 's' }, vs: { categoryId: 'q1', seriesId: 's' }, mode: 'absolute' }] } as never);
  expect(geometry.labels.find((label) => label.id === 'label:annotation:delta-1' || label.id === 'annotation:delta-1')?.text).toBe('+4.4');
});

// On a combo in $m, a margin of 12.1% to 15.1% printed "+3", which reads as +$3m; the wider "+3pp (+25%)" must also find a seat on a card.
it('prints a change of a percent line on a combo in percentage points', () => {
  const at = (categoryId: string) => ({ categoryId, seriesId: 'm' });
  const label = (annotation: object, options: object = {}) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id })), series: [
      { id: 'r', label: 'Revenue', values: [120, 132, 128, 141, 150, 162] },
      { id: 'm', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [12.1, 12.8, 11.9, 13.4, 14.2, 15.1] },
    ] }, options: { title: 'T', unit: '$m', size: { width: 480 }, annotations: [annotation], ...options } } as never) as never));
    const found = geometry.labels.find((entry) => entry.kind === 'annotation')!;
    return found.hidden ?? found.text;
  };
  expect(label({ kind: 'diff', from: at('a'), to: at('f'), mode: 'both' })).toBe('+3pp (+25%)');
  expect(label({ kind: 'delta', at: at('f'), vs: at('a') }, { format: '$0.0m' })).toBe('+3pp');
  expect(label({ kind: 'delta', at: at('f'), vs: at('a'), format: '0.0' })).toBe('+3.0');
  expect(label({ kind: 'delta', at: 'f', vs: 'a' })).toBe('+42');
});

// On a one-series chart a category alone ran the difference arrow through the bars between, and a delta led through its column's value.
it('draws an anchor on the one series alike with and without its seriesId (bar, column, combo)', () => {
  const values = [420, 310, 280, 190];
  const draw = (type: string, at: (id: string) => unknown) => renderSvg(requireGeometry(layoutResolvedRequest(resolveChartRequest({ type,
    data: { categories: ['a', 'b', 'c', 'd'].map((id) => ({ id })), series: [{ id: 's', label: 'Sales', values }, ...(type === 'combo' ? [{ id: 'm', label: 'Margin', kind: 'line', axis: 'secondary', unit: '%', values: [9, 8, 7, 8] }] : [])] },
    options: { title: 'T', annotations: [{ kind: 'diff', from: at('a'), to: at('c') }, { kind: 'delta', at: at('b'), vs: at('a') }] } } as never) as never)) as never, resolveTheme());
  for (const type of ['bar', 'column', 'combo']) expect(draw(type, (id) => id), type).toBe(draw(type, (categoryId) => ({ categoryId, seriesId: 's' })));
});

const years = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `y${from + i}`, label: `${from + i}`, date: `${from + i}-12-31` }));
const annotated = (type: string, width: number, series: object[], annotations: object[], options: object = {}) =>
  requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data: { categories: years(2018, 2025), series }, options: { title: 'T', size: { width }, annotations, ...options } } as never) as never));
const REVENUE = { id: 'r', label: 'Revenue', values: [120, 132, 128, 141, 155, 149, 171, 188] };
const MARGIN = { id: 'm', label: 'Margin', unit: '%', kind: 'line', axis: 'secondary', values: [12, 14, 11, 15, 16, 14, 18, 19] };
/** Boxes of an annotation's arrowheads and runs, as the chart claimed them. */
const arms = (geometry: ReturnType<typeof annotated>, part: 'arrowHead' | 'arm' | 'leg', id?: string) =>
  geometry.debug!.occupied.filter((claim) => claim.part === part && (id === undefined || claim.owner.annotationId === id)).map((claim) => claim.rect);

// The head of a growth bracket on a column under a line covered the column's value: "188" read as "1", an arrowhead and "8".
it('ends a growth bracket over the value of a column that stands under a line', () => {
  const at = (categoryId: string) => ({ categoryId, seriesId: 'r' });
  const geometry = annotated('combo', 480, [REVENUE, MARGIN], [{ kind: 'cagr', from: at('y2018'), to: at('y2025') }]);
  const value = geometry.labels.find((label) => label.text === '188')!;
  expect(arms(geometry, 'arrowHead')).toHaveLength(1);
  expect(boxGap(arms(geometry, 'arrowHead')[0]!, value.rect)).toBeGreaterThan(2);
});

// A line card lost its growth bracket while the band over the line stood empty.
it('gives a growth bracket on a narrow line the room it lacks', () => {
  const months = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, label: `M${i + 1}`, date: `${2024 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-01` }));
  const card = (width: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'line',
    data: { categories: months, series: [{ id: 'a', label: 'Orders', values: months.map((_, i) => 100 + 12 * i) }] },
    options: { title: 'T', size: { width }, annotations: [{ kind: 'cagr' }] } } as never) as never));
  for (const width of [280, 340, 460]) expect(card(width).labels.find((label) => label.kind === 'annotation')!.hidden, String(width)).toBeUndefined();
});

// The room a growth bracket gets in a small card must not push out a label that already draws.
it.each([['line', 'two-series-level-diff', 200], ['column', 'series-cagr-product-b-named', 400]] as const)('draws every label of a %s card beside its growth bracket (%s)', (type, id, width) => {
  const fixture = getFixtures(type).find((f) => f.id === id)!;
  const card = (annotations: unknown) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data: fixture.data,
    options: { ...fixture.options, target: 'dashboard', size: { width, height: 300 } }, annotations } as never) as never));
  const labels = card(fixture.annotations).labels.filter(({ hidden }) => !hidden).map(({ text }) => text);
  expect(labels).toEqual(expect.arrayContaining(type === 'line' ? ['+103'] : ['18', '19', '21', '2014–2019: +5.77% p.a.', '2014–2022: +6.9% p.a.']));
});

// The overall growth bracket was lost when the list named it before a shorter one, and at narrow widths in either order.
it.each(['column', 'combo'])('nests two growth brackets on %s whatever their list order', (type) => {
  const overall = { kind: 'cagr', id: 'overall' };
  const recent = { kind: 'cagr', id: 'recent', from: 'y2022', to: 'y2025' };
  for (const width of [380, 720]) for (const annotations of [[overall, recent], [recent, overall]]) {
    const geometry = annotated(type, width, type === 'combo' ? [REVENUE, MARGIN] : [REVENUE], annotations);
    const label = (id: string) => geometry.labels.find((l) => l.id === `annotation:${id}`)!;
    expect([label('overall').hidden, label('recent').hidden], `${width}`).toEqual([undefined, undefined]);
    expect(label('overall').rect.y + label('overall').rect.h, `${width}`).toBeLessThanOrEqual(label('recent').rect.y);
    expect(geometry.annotations.map((a) => a.id), `${width}`).toEqual(annotations.map((a) => a.id));
  }
});

// Of two growth brackets that follow each other, the longer first one was lifted over the second: its arrow ended in the air, and a card lost it.
it('ends each of two growth brackets that follow each other over its own column', () => {
  const values = [120, 132, 128, 141, 155, 149, 171, 188, 180, 196, 204, 219];
  for (const width of [340, 720]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: years(2014, 2025), series: [{ id: 'r', label: 'Revenue', values }] },
      options: { title: 'T', size: { width }, annotations: [{ kind: 'cagr', id: 'first', from: 'y2014', to: 'y2020' }, { kind: 'cagr', id: 'second', from: 'y2020', to: 'y2025' }] } } as never) as never));
    for (const [id, end] of [['first', '171'], ['second', '219']] as const) {
      expect(geometry.labels.find((l) => l.id === `annotation:${id}`)!.hidden, `${id} ${width}`).toBeUndefined();
      const [head] = arms(geometry, 'arrowHead', id);
      expect(geometry.labels.find((l) => l.text === end)!.rect.y - (head!.y + head!.h), `${id} ${width}`).toBeLessThan(8);
    }
  }
});

// Of three growth brackets over the same years on a line only the first was drawn.
it('stacks the growth brackets of several lines, each rate over its own run', () => {
  const lines = [REVENUE, { id: 's', label: 'Services', values: [40, 42, 48, 51, 55, 59, 61, 68] }, { id: 'o', label: 'Other', values: [70, 70, 71, 70, 69, 69, 70, 71] }];
  const spans = lines.map(({ id }) => ({ kind: 'cagr', id: `rate-${id}`, from: { categoryId: 'y2018', seriesId: id }, to: { categoryId: 'y2025', seriesId: id }, period: true }));
  for (const width of [340, 720]) {
    const geometry = annotated('line', width, lines, spans);
    const rates = geometry.labels.filter((label) => label.kind === 'annotation');
    expect(rates.map(({ hidden, slot }) => [hidden, slot]), `${width}`).toEqual(lines.map(() => [undefined, 'aboveArm']));
  }
});

// The percent of a difference stood 3 px from the total beside it and read as one number, "+19%214".
it('keeps the percent of a difference arrow apart from the total on its line', () => {
  const stack = [[61, 57, 52, 41, 33, 30], [48, 62, 70, 85, 99, 120], [20, 25, 31, 35, 48, 64]].map((values, i) => ({ id: `s${i}`, label: `Part ${i + 1}`, values }));
  for (const width of [340, 380, 400]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: years(2020, 2025), series: stack },
      options: { title: 'T', size: { width }, variant: 'stacked', annotations: [{ kind: 'diff', from: 'y2024', to: 'y2025' }] } } as never) as never));
    const percent = geometry.labels.find((label) => label.kind === 'annotation')!;
    const total = geometry.labels.find((label) => label.text === '214')!;
    expect(percent.hidden, `${width}`).toBeUndefined();
    expect(boxGap(percent.rect, total.rect), `${width}`).toBeGreaterThanOrEqual(6);
  }
});

// A difference between two far columns of a combo found no gap between the columns and was not drawn, and a growth bracket ended at the line, whose growth it does not state.
it('draws a far difference and a growth rate on a combo as a bracket down to its columns', () => {
  for (const [kind, ends] of [['diff', { from: 'y2019', to: 'y2023' }], ['cagr', { from: 'y2019', to: 'y2023' }], ['delta', { vs: 'y2019', at: 'y2023' }]] as const) for (const width of [340, 640]) {
    const geometry = annotated('combo', width, [REVENUE, MARGIN], [{ kind, ...ends }]);
    const label = geometry.labels.find((l) => l.kind === 'annotation')!;
    const value = geometry.labels.find((l) => l.text === '149')!;
    expect([label.hidden, label.slot], `${kind} ${width}`).toEqual([undefined, 'onArm']);
    const [head] = arms(geometry, 'arrowHead');
    expect(value.rect.y - (head!.y + head!.h), `${kind} ${width}`).toBeLessThan(8);
  }
});

// With a target line on the combo, the legs of the bracket took the seats of the totals: a total was lost or stood in a segment and read as its value.
it('keeps the totals over their columns beside a far difference and a target line', () => {
  for (const width of [480, 720]) {
    const geometry = annotated('combo', width, [REVENUE, { id: 's', label: 'Services', values: [40, 42, 48, 51, 55, 59, 61, 68] }, MARGIN], [{ kind: 'valueLine', value: 150, label: 'Target' }, { kind: 'diff', from: 'y2018', to: 'y2025' }]);
    const totals = geometry.labels.filter((label) => label.id === 'grandTotal:y2018' || label.id === 'grandTotal:y2025');
    expect(totals.map(({ hidden, slot }) => [hidden, slot]), `${width}`).toEqual([[undefined, 'aboveStack'], [undefined, 'aboveStack']]);
    expect(geometry.labels.find((label) => label.kind === 'annotation')!.hidden, `${width}`).toBeUndefined();
  }
});

// On falling columns the target line's label stood over the last column, and the arrowhead of the difference covered its letters; a note on that column was lost.
it('keeps the arrowhead of a far difference off the label of a target line', () => {
  const falling = (n: number, width: number, extra: object[] = []) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: years(2026 - n, 2025), series: [
    { ...REVENUE, values: [180, 188, 171, 149, 155, 141, 128, 132, 120].slice(-n) }, { ...MARGIN, values: [12.1, 12.8, 11.9, 13.4, 14.2, 15.1, 16.4, 15.8, 17.2].slice(0, n) }] },
    options: { title: 'T', size: { width }, annotations: [{ kind: 'valueLine', value: 150, label: 'Target' }, { kind: 'diff', from: `y${2026 - n}`, to: 'y2025' }, ...extra] } } as never) as never));
  for (const [n, width] of [[6, 480], [9, 480], [9, 720]] as const) {
    const geometry = falling(n, width);
    const target = geometry.labels.find((label) => label.kind === 'valueLine')!;
    expect(target.hidden).toBeUndefined();
    expect(arms(geometry, 'arrowHead')).toHaveLength(1);
    expect(boxGap(arms(geometry, 'arrowHead')[0]!, target.rect), `${n} at ${width}`).toBeGreaterThan(0);
  }
  expect(falling(9, 480, [{ kind: 'note', at: 'y2025', text: 'Restated' }]).labels.find((label) => label.text === 'Restated')!.hidden).toBeUndefined();
});

// A target line, a far difference and a margin difference together cost the total of a compared column, which prints beside the arrow.
it('gives the bracket back for the arrow where it costs the total of a compared column', () => {
  const line = (categoryId: string) => ({ categoryId, seriesId: 'm' });
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: years(2014, 2025), series: [
    { ...REVENUE, values: [120, 132, 128, 141, 155, 149, 171, 188, 180, 196, 204, 219] }, { id: 's', label: 'Services', values: [40, 42, 48, 51, 55, 59, 61, 68, 70, 66, 72, 75] },
    { ...MARGIN, values: [12.1, 12.8, 11.9, 13.4, 14.2, 15.1, 16.4, 15.8, 17.2, 18.1, 17.7, 19.3] }] },
    options: { title: 'T', size: { width: 480 }, annotations: [{ kind: 'valueLine', value: 150, label: 'Target' }, { kind: 'diff', from: 'y2014', to: 'y2025' }, { kind: 'diff', from: line('y2014'), to: line('y2025') }] } } as never) as never));
  expect(geometry.labels.filter(({ hidden }) => !hidden).map(({ text }) => text)).toEqual(expect.arrayContaining(['160', '294', '+84%', '+60%', 'Target 150']));
});

// The bracket over the columns took the room of a second difference, on the margin line, which then vanished with its arrow.
it('draws the change of the line and the change of the columns together on a combo', () => {
  const line = (categoryId: string) => ({ categoryId, seriesId: 'm' });
  for (const width of [480, 720]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: years(2020, 2025), series: [
      { ...REVENUE, values: [120, 132, 128, 141, 150, 162] }, { ...MARGIN, values: [12.1, 12.8, 11.9, 13.4, 14.2, 15.1] }] },
      options: { title: 'T', size: { width }, annotations: [{ kind: 'event', at: 'y2022', label: 'Launch' }, { kind: 'diff', from: line('y2020'), to: line('y2025'), mode: 'both' }, { kind: 'diff', from: 'y2020', to: 'y2025', mode: 'both' }] } } as never) as never));
    expect(geometry.labels.filter((label) => label.kind === 'annotation' && !label.hidden).map(({ text }) => text), `${width}`).toEqual(expect.arrayContaining(['+3pp (+25%)', '+42 (+35%)']));
  }
});

// The change of one segment ran as a bracket over the totals: "+7.3%" over 210 and 208 read as the change of the total.
it('draws no bracket over the totals of a stack for the change of one segment', () => {
  const at = (categoryId: string) => ({ categoryId, seriesId: 'b' });
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: years(2020, 2025), series: [
    { id: 'a', label: 'Revenue', values: [120, 132, 128, 141, 155, 149] }, { id: 'b', label: 'Services', values: [40, 42, 48, 51, 55, 59] }] },
    options: { title: 'T', size: { width: 380 }, variant: 'stacked', annotations: [{ kind: 'diff', from: at('y2024'), to: at('y2025') }] } } as never) as never));
  expect(arms(geometry, 'arm')).toEqual([]);
});

// The change over the last column stood between the ticks of the right percent axis and read as one of them.
it('keeps a computed change out of the tick column of the right axis', () => {
  const geometry = annotated('combo', 640, [REVENUE, MARGIN], [{ kind: 'delta', at: 'y2025', vs: 'y2024', mode: 'relative' }]);
  const change = geometry.labels.find((label) => label.kind === 'annotation')!;
  const ticks = geometry.scene.flatMap((node) => (node.t === 'text' && node.id.startsWith('axis:y2:tick:') ? [node.x] : []));
  expect(change.hidden).toBeUndefined();
  expect(change.rect.x + change.rect.w).toBeLessThan(Math.min(...ticks));
});

// Where the longer or higher form of a comparison found no room, a rate, the change of the line or a value of the chart was lost that a tighter form prints.
it('prints the comparisons of a narrow chart in the form that keeps every number', () => {
  const printed = (geometry: ReturnType<typeof annotated>) => geometry.labels.filter(({ hidden }) => !hidden).map(({ text }) => text);
  const at = (categoryId: string, seriesId = 'r') => ({ categoryId, seriesId });
  for (const width of [340, 480]) {
    const rates = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: years(2021, 2025), series: [
      { ...REVENUE, values: [9.1, 9.1, 9.3, 8.5, 9.5] }, { id: 's', label: 'Services', values: [10.1, 12.8, 11.1, 14.6, 15.6] }] },
      options: { title: 'T', size: { width }, annotations: [{ kind: 'cagr', from: at('y2021'), to: at('y2023') }, { kind: 'cagr', from: at('y2023'), to: at('y2025') }] } } as never) as never));
    expect(printed(rates).filter((text) => text.includes('p.a.')), `${width}`).toHaveLength(2);
  }
  for (const width of [400, 440]) {
    const changes = annotated('combo', width, [REVENUE, MARGIN], [{ kind: 'diff', from: at('y2018', 'm'), to: at('y2025', 'm'), mode: 'both' }, { kind: 'cagr' }]);
    expect(printed(changes), `${width}`).toEqual(expect.arrayContaining(['+7pp (+58%)', '+6.6% p.a.']));
  }
  const values = annotated('combo', 340, [{ ...REVENUE, values: [41, 37, 45, 52, 66, 71, 69, 74] }, { ...MARGIN, values: [2, 4, 5.5, 7, 6.2, 8.1, 9, 11] }],
    [{ kind: 'valueLine', value: 78, label: 'Plan' }, { kind: 'diff', from: 'y2018', to: 'y2025' }, { kind: 'cagr' }]);
  expect(printed(values)).toContain('11.0%');
  // Only names of the axis are left out here, each as redundant, and the tighter form prints all of them.
  const quarters = Array.from({ length: 16 }, (_, i) => ({ id: `q${i}`, label: `Q${i % 4 + 1} ${20 + Math.floor(i / 4)}` }));
  const names = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'line', data: { categories: quarters, series: [
    { id: 'r', label: 'Revenue', values: [52, 56, 50, 56, 45, 59, 58, 70, 63, 76, 69, 78, 71, 69, 59, 62] },
    { id: 's', label: 'Services', values: [31, 56, 49, 45, 51, 42, 67, 46, 57, 73, 56, 61, 67, 64, 67, 73] }] },
    options: { title: 'T', size: { width: 664, height: 391 }, annotations: [{ kind: 'cagr', from: at('q5', 's'), to: at('q7', 's') }, { kind: 'cagr', from: at('q0', 's'), to: at('q15') }] } } as never) as never));
  expect(printed(names)).toEqual(expect.arrayContaining(quarters.map(({ label }) => label)));
});

// The arrowhead of a far difference stopped on the margin of the last column and covered its last letters.
it('keeps the arrowhead of a far difference off the line value over its column', () => {
  for (const width of [340, 480]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'combo', data: { categories: years(2023, 2025), series: [{ ...REVENUE, values: [9950, 9420, 8890] }, { ...MARGIN, values: [4.8, 4.4, 3.8] }] },
      options: { title: 'T', size: { width }, annotations: [{ kind: 'diff', from: 'y2023', to: 'y2025' }] } } as never) as never));
    const margin = geometry.labels.find((label) => label.text === '3.8%')!;
    expect(margin.hidden, `${width}`).toBeUndefined();
    expect(boxGap(arms(geometry, 'arrowHead')[0]!, margin.rect), `${width}`).toBeGreaterThan(0);
  }
});

// A value line between the two levels blocked every free place, and the arrow ran through a bubble of no part in the comparison.
it('draws a difference on a scatter beside the bubbles when a value line lies between its levels', () => {
  const points = [[10, 20], [18, 35], [26, 30], [34, 55], [42, 60]].map(([x, y], i) => ({ id: `p${i}`, label: `Unit ${i}`, x, y, size: 20 + i * 10 }));
  for (const width of [480, 720]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'scatter', data: { points }, options: { title: 'T', size: { width },
      annotations: [{ kind: 'valueLine', value: 40, label: 'Target' }, { kind: 'diff', from: { pointId: 'p0' }, to: { pointId: 'p4' }, mode: 'absolute' }] } } as never) as never));
    const arrow = geometry.scene.find((node) => node.part === 'diffArrow') as { x1: number } | undefined;
    const label = geometry.labels.find((l) => l.id.startsWith('annotation:'))!;
    const bubbles = (geometry.scene as { t: string; cx: number; r: number; owner?: { pointId?: string } }[]).filter((node) => node.t === 'circle' && node.owner?.pointId);
    expect(bubbles, `${width}`).toHaveLength(5);
    expect([label.hidden, bubbles.some(({ cx, r }) => Math.abs(cx - arrow!.x1) < r)], `${width}`).toEqual([undefined, false]);
  }
});

// A target line on bar or dot must honour its category span as column does: a band only over the named row and behind the marks, line and gridlines, and the warnings column gives for the same target.
it('draws a bar or dot target band on its row behind the marks, with the warnings of column', () => {
  const data = { categories: ['north', 'east', 'south'].map((id) => ({ id, label: id })), series: [{ id: 's', label: 'Sales', values: [120, 99, 90] }] };
  // The label seats of a vertical band differ by chart, so where a label lands (label-hidden, values-in-note) is left out.
  const seating = new Set(['label-hidden', 'values-in-note']);
  const targetCodes = (geometry: { warnings?: { code?: string; owner?: { annotationId?: string } }[] }) =>
    (geometry.warnings ?? []).filter((w) => w.owner?.annotationId === 'goal' && !seating.has(w.code ?? '')).map((w) => w.code).sort();
  const drawn = (geometry: { scene: { part?: string }[] }) => geometry.scene.some((node) => node.part === 'valueLine');
  for (const scope of [
    { tolerance: 5, from: 'north', to: 'north' },
    { from: 'north', to: 'east' },
    { from: 'absent', to: 'east' },
    { tolerance: 5, from: 'absent', to: 'east' },
    { from: 'north' },
    { tolerance: 5, to: 'east' },
  ]) {
    const options = { annotations: [{ kind: 'valueLine', id: 'goal', value: 99, ...scope }] } as never;
    const column = layoutColumn(data as never, options);
    for (const layout of [layoutBar, layoutDot]) {
      const geometry = layout(data as never, options);
      expect(targetCodes(geometry)).toEqual(targetCodes(column));
      expect(drawn(geometry)).toBe(drawn(column));
    }
  }
  for (const layout of [layoutBar, layoutDot]) {
    const geometry = layout(data as never, { annotations: [{ kind: 'valueLine', id: 'goal', value: 99, tolerance: 5, from: 'north', to: 'north' }] } as never);
    const at = geometry.scene.findIndex((node) => node.part === 'band' && node.owner?.annotationId === 'goal');
    const { rect } = geometry.scene[at] as { rect: { y: number; h: number } };
    const row = (id: string) => {
      const label = geometry.labels.find((l) => l.kind === 'category' && l.owner.categoryId === id)!.rect;
      return label.y + label.h / 2;
    };
    expect(row('north')).toBeGreaterThan(rect.y);
    expect(row('north')).toBeLessThan(rect.y + rect.h);
    expect(row('east')).toBeGreaterThan(rect.y + rect.h);
    const above = geometry.scene.slice(at + 1);
    expect(above.some((node) => node.part === 'valueLine' && node.owner?.annotationId === 'goal')).toBe(true);
    expect(above.some((node) => node.owner?.seriesId === 's' && node.owner.categoryId === 'east')).toBe(true);
    expect(geometry.scene.slice(0, at).some((node) => node.part === 'gridline' || node.owner?.seriesId === 's')).toBe(false);
  }
  // A dumbbell reads its current (last) dot: a row without one gets no fill from its previous dot.
  const filled = (now: (number | null)[]) => layoutDot({ ...data, series: [{ id: 'old', label: 'Old', values: [120, 104, 96] }, { id: 'now', label: 'Now', values: now }] } as never,
    { variant: 'dumbbell', annotations: [{ kind: 'valueLine', id: 'goal', value: 99, from: 'south', to: 'south', attainment: true }] } as never)
    .scene.some((node) => node.part === 'attainment');
  expect(filled([80, 70, 72])).toBe(true);
  expect(filled([80, 70, null])).toBe(false);
});

// A bar or dot tolerance band must end where its label says: the axis holds a drawn band whole (a numeric target above the data, a measured mean), an omitted band must not stretch the axis, and a break across an omitted target is still refused.
it('keeps a drawn bar or dot tolerance band whole inside the value axis', () => {
  const data = { categories: ['north', 'south'].map((id) => ({ id, label: id })), series: [{ id: 's', label: 'Sales', values: [45, 55] }] };
  for (const layout of [layoutBar, layoutDot]) {
    // Pixels per unit, from the two marks at 45 and 55.
    const unit = (geometry: { scene: object[] }) => {
      const at = (id: string) => {
        const mark = (geometry.scene as { t: string; owner?: { seriesId?: string; categoryId?: string }; rect?: { w: number }; cx?: number }[])
          .find((node) => (node.t === 'rect' || node.t === 'circle') && node.owner?.seriesId === 's' && node.owner.categoryId === id)!;
        return mark.rect ? mark.rect.w : mark.cx!;
      };
      return (at('south') - at('north')) / 10;
    };
    const bandWidth = (geometry: { scene: object[] }) =>
      (geometry.scene as { part?: string; rect?: { w: number } }[]).find((node) => node.part === 'band')?.rect?.w;
    const above = layout(data as never, { annotations: [{ kind: 'valueLine', value: 75, tolerance: 9, from: 'north', to: 'north' }] } as never);
    expect(bandWidth(above)! / unit(above)).toBeCloseTo(18, 6);
    const mean = layout(data as never, { annotations: [{ kind: 'valueLine', tolerance: 20 }] } as never);
    expect(bandWidth(mean)! / unit(mean)).toBeCloseTo(40, 6);
    const plain = layout(data as never, { annotations: [{ kind: 'valueLine', value: 50 }] } as never);
    const omitted = layout(data as never, { annotations: [{ kind: 'valueLine', value: 50, tolerance: 1000, from: 'north' }] } as never);
    expect(bandWidth(omitted)).toBeUndefined();
    expect(unit(omitted)).toBeCloseTo(unit(plain), 6);
    // A growth arrow beside grouped bars without a value axis must not end the axis inside a drawn band.
    if (layout === layoutBar) {
      const dated = { categories: [{ id: 'north', label: 'north', date: '2020-01-01' }, { id: 'south', label: 'south', date: '2022-01-01' }], series: [...data.series, { id: 'o', label: 'Other', values: [30, 50] }] };
      const arrow = layout(dated as never, { valueAxis: { show: false }, labels: { point: false }, annotations: [
        { kind: 'valueLine', value: 75, tolerance: { low: 60, high: 77 }, from: 'north', to: 'north' },
        { kind: 'cagr', from: { categoryId: 'north', seriesId: 's' }, to: { categoryId: 'south', seriesId: 's' } },
      ] } as never);
      expect(bandWidth(arrow)! / unit(arrow)).toBeCloseTo(17, 6);
    }
  }
  const broken = layoutBar({ ...data, series: [{ id: 's', label: 'Sales', values: [80, 900] }] } as never,
    { valueAxis: { break: { from: 150, to: 750 } }, annotations: [{ kind: 'valueLine', value: 400, from: 'north', to: 'south' }] } as never);
  expect(codes(broken)).toContain('axis-break-invalid');
  // A band that widens the axis does not make a break past the bars and the target valid.
  const outer = layoutBar(data as never,
    { valueAxis: { show: true, break: { from: 90, to: 110 } }, annotations: [{ kind: 'valueLine', value: 75, tolerance: 50, from: 'north', to: 'north' }] } as never);
  expect(codes(outer)).toContain('axis-break-invalid');
});

// With an anomaly rule the column chart draws once more, and that draw lost the room of the band: it ended at 88 while the key said 102.
it('keeps the headroom of a column tolerance band beside an anomaly rule', () => {
  const drawn = (options: object) => {
    const { scene } = layoutColumn({ categories: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, label: id })), series: [{ id: 's', label: 'Orders', values: [79, 57, 71, 52, 58, 53] }] } as never,
      { annotations: [{ kind: 'valueLine', value: 82, tolerance: 20 }], size: { width: 720, height: 420 }, ...options } as never) as unknown as { scene: { part?: string; owner?: { categoryId?: string }; rect?: { h: number } }[] };
    // The band's height in units, from the bar of 79.
    return scene.find((node) => node.part === 'band')!.rect!.h / scene.find((node) => node.owner?.categoryId === 'a' && node.rect)!.rect!.h * 79;
  };
  expect(drawn({})).toBeCloseTo(40, 6);
  expect(drawn({ anomaly: { method: 'threshold', low: 40, high: 77, label: 'House rule' } })).toBeCloseTo(40, 6);
});

// A tolerance band says nothing about itself: the key of a column, bar or dot chart names it after its line and prints its bounds. The band then prints no bounds, and a key that only the band brought does not repeat the name of the one series.
it('names a tolerance band and its bounds in the key of a column, bar or dot chart', () => {
  const data = { categories: ['north', 'south', 'west'].map((id) => ({ id, label: id })), series: [{ id: 's', label: 'Sales', values: [45, 55, 60] }] };
  const texts = (geometry: { scene: object[] }) =>
    (geometry.scene as { t: string; lines?: string[] }[]).flatMap((node) => (node.t === 'text' ? [node.lines!.join(' ')] : []));
  for (const layout of [layoutColumn, layoutBar, layoutDot]) {
    const chart = (options: object) => texts(layout(data as never,
      { annotations: [{ kind: 'valueLine', label: 'Target: ${value}', value: 50, tolerance: 5 }], ...options } as never));
    expect(chart({}).filter((text) => text.includes('45 to 55'))).toEqual(['Target range: 45 to 55']);
    expect(chart({})).not.toContain('Sales');
    expect(chart({ legend: 'top' })).toEqual(expect.arrayContaining(['Sales', 'Target range: 45 to 55']));
    expect(chart({ legend: 'none' }).join()).not.toContain('range:');
  }
});

// The change from the previous to the latest period vanished on a card: its number found no seat beside the arrow between the two marks.
it.each([['column', 'aboveArm'], ['line', 'below']] as const)('draws the difference between the last two of twelve periods on a %s card', (type, slot) => {
  const values = [120, 132, 128, 141, 155, 149, 171, 188, 180, 196, 204, 219];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type,
    data: { categories: values.map((_, i) => ({ id: `y${i}`, label: `${2014 + i}` })), series: [{ id: 'a', label: 'Revenue', values }] },
    options: { title: 'Revenue', unit: '€m', size: { width: 480 }, annotations: [{ kind: 'diff', from: { categoryId: 'y10', seriesId: 'a' }, to: { categoryId: 'y11', seriesId: 'a' } }] } } as never) as never));
  expect(geometry.labels.find((label) => label.kind === 'annotation')).toMatchObject({ text: '+7.4%', slot });
  expect(geometry.labels.filter(({ hidden }) => hidden)).toEqual([]);
});

// On a bar card the second bracket, a note on a stacked row and a difference beside a bracket vanished: nothing asked for the width they need.
it.each([
  ['two brackets', [{ kind: 'cagr', from: 'y0', to: 'y2' }, { kind: 'cagr', from: 'y2', to: 'y4' }]],
  ['a note past the total', [{ kind: 'callout', at: 'y2', text: 'New plant opened in spring' }]],
  ['a bracket and a difference inside it', [{ kind: 'cagr' }, { kind: 'diff', from: 'y3', to: 'y4' }]],
])('gives the comparisons beside stacked bars the width they need: %s', (_, annotations) => {
  const values = [188, 180, 196, 204, 219];
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'bar',
    data: { categories: values.map((_, i) => ({ id: `y${i}`, label: `${2021 + i}`, date: `${2021 + i}-01-01` })), series: [{ id: 'a', label: 'Revenue', values }, { id: 'b', label: 'Other', values: values.map((v) => v / 2) }] },
    options: { variant: 'stacked', title: 'Revenue', unit: '€m', size: { width: 480 }, annotations } } as never) as never));
  expect(geometry.labels.filter((label) => label.kind === 'annotation')).toHaveLength(annotations.length);
  expect(geometry.labels.filter(({ hidden }) => hidden)).toEqual([]);
});

const slope = (from: string, to: string, series: [string, number, number][], options: object) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'slope',
  data: { categories: [{ id: 'x', label: from }, { id: 'y', label: to }], series: series.map(([label, a, b]) => ({ id: label, label, values: [a, b] })) },
  options: { size: { width: 720 }, ...options } } as never) as never));

// A slope printed "+250" for a loss that became a profit and an empty cell for a start at zero.
it('prints n.m. for a slope change from zero or below', () => {
  const series: [string, number, number][] = [['North', 100, 120], ['South', -20, 30], ['West', 0, 40]];
  const column = slope('2023', '2024', series, { change: 'relative' });
  expect(series.map(([id]) => column.labels.find((label) => label.id === `change:${id}`)?.text)).toEqual(['+20', 'n.m.', 'n.m.']);
  expect(column.warnings.filter(({ code }) => code === 'ref-nonpositive')).toHaveLength(1);
  const ends = slope('2023', '2024', series, { labels: { series: ['series', 'percent'] } });
  expect(ends.labels.filter((label) => label.id.startsWith('right:') || label.owner.categoryId === 'y').map(({ text }) => text)).toEqual(expect.arrayContaining(['n.m. South', 'n.m. West']));
});

// A growth bracket on a slope with labels "2020" and "2025" drew nothing and left its empty row over the chart.
it('reads the years of a slope growth rate from the rail labels and keeps no row for a bracket that does not draw', () => {
  const series: [string, number, number][] = [['North', 42, 55], ['South', 38, 31]];
  const annotations = [{ kind: 'cagr', from: { categoryId: 'x', seriesId: 'North' }, to: { categoryId: 'y', seriesId: 'North' } }];
  const text = (geometry: ReturnType<typeof slope>) => geometry.labels.filter((label) => label.kind === 'annotation' && !label.hidden).map((label) => label.lines.join(' '));
  expect(text(slope('2020', '2025', series, { annotations }))).toEqual(['North +5.5% p.a.']);
  const undated = slope('Before', 'After', series, { annotations });
  expect(undated.warnings.map(({ code }) => code)).toContain('cagr-no-dates');
  expect(undated.plot.y).toBe(slope('Before', 'After', series, {}).plot.y);
  // A name with no room over the rails gives way: the rate still prints.
  const long: [string, number, number][] = [['Average revenue per user after discounts and refunds', 42, 55], ['South', 38, 31]];
  expect(text(slope('2020', '2025', long, { size: { width: 320 }, annotations: [{ kind: 'cagr', from: 'x', to: 'y' }] }))).toEqual(['+5.5% p.a.']);
});

// On an integrated variance chart an arrow over actuals of 52 and 64 printed −300%, the change of their gaps to plan.
it('reads the actual in an annotation on an integrated variance chart', () => {
  const data = { categories: ['Jan', 'Feb', 'Mar'].map((label) => ({ id: label, label })),
    series: [{ id: 'ac', label: 'Actual', values: [52, 55, 64] }, { id: 'pl', label: 'Plan', role: 'reference', scenario: 'PL', values: [50, 55, 68] }] };
  const texts = (variant: string) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'variance', data,
    options: { variant, variance: { vs: 'pl' }, size: { width: 720 }, annotations: [{ kind: 'diff', from: 'Jan', to: 'Mar' }, { kind: 'abs', at: 'Feb' }] } } as never) as never))
    .labels.filter((label) => label.kind === 'annotation' && label.hidden === undefined).map((label) => label.text);
  expect(texts('integrated').sort()).toEqual(['+23%', '55']);
  expect(texts('absolute')).toContain('−300%');
});

// A comparison vanished, or the chart was refused, where the room for the other comparisons left too little: each case drew before the brackets took room of their own.
it.each([
  ['pareto', 640, undefined, [7200, 3800, 2400, 1600, 1200, 700], [{ kind: 'diff', from: 'y0', to: 'y5', mode: 'both' }], ['\u22126,500 (\u221290%)']],
  ['column', 480, 300, [120, 132, 128, 141, 155], [{ kind: 'cagr' }, { kind: 'cagr', from: 'y2', to: 'y4' }, { kind: 'diff', from: 'y0', to: 'y4' }], ['+29%', 'Revenue 2022\u20132024: +10.0% p.a.']],
  ['line', 640, undefined, [64, 58, 41, 37, 45, 52], [{ kind: 'cagr', from: { categoryId: 'y0', seriesId: 'a' }, to: { categoryId: 'y5', seriesId: 'a' } }, { kind: 'cagr', from: { categoryId: 'y3', seriesId: 'a' }, to: { categoryId: 'y5', seriesId: 'a' } }],
    ['Revenue 2020\u20132025: \u22124.1% p.a.', 'Revenue 2023\u20132025: +18.5% p.a.']],
] as const)('keeps the comparisons of a %s chart where they need more room than it has', (type, width, height, values, annotations, texts) => {
  const categories = values.map((_, i) => ({ id: `y${i}`, label: `${2020 + i}`, date: `${2020 + i}-12-31` }));
  const data = type === 'pareto' ? { items: categories.map(({ id, label }, i) => ({ id, label, value: values[i] })) }
    : { categories, series: [{ id: 'a', label: 'Revenue', values }, { id: 'b', label: 'Costs', values: type === 'line' ? [70, 72, 69, 80, 84, 83] : [40, 42, 48, 51, 55] }] };
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data, options: { title: 'Revenue by year', size: { width, height }, annotations } } as never) as never));
  expect(geometry.labels.filter(({ kind, hidden }) => kind === 'annotation' && !hidden).map(({ text }) => text)).toEqual(expect.arrayContaining([...texts]));
});

// One-line names left the two rails of a 320 px slope 65 px apart, and the first period stood left of the title.
it('wraps the long names of a narrow slope before its rails come close, and starts the first period at the text edge', () => {
  const geometry = slope('Before launch', 'After launch', [['Enterprise accounts, Germany', 42, 55], ['Small business self-service', 38, 31], ['Education', 14, 17]], { size: { width: 320 } });
  expect(geometry.plot.w).toBeGreaterThanOrEqual(120);
  expect(geometry.labels.filter((label) => label.hidden || label.title)).toEqual([]);
  expect(geometry.labels.find((label) => label.id === 'category:x')!.rect.x).toBe(16);
});

// A series with a value in one period only left the slope without a word on the chart.
it('names a series without one endpoint in the key of a slope, with the period', () => {
  const key = (extra: object) => (slope('2023', '2025', [['North', 42, 45], ['South', 58, 30], ['New market', null as never, 25]], extra).legend?.items ?? []).map(({ id }) => id);
  expect(key({})).toEqual(['New market']);
  expect(key({ legend: 'top' })).toEqual(['North', 'South', 'New market']);
  // Low chart: the end labels keep their seats and the key gives way.
  expect(key({ title: 'Share by region', source: 'Survey', target: 'dashboard', size: { width: 480, height: 200 } })).toEqual([]);
});
