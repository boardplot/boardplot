import { getFixtures } from '../src/fixtures';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/core/charts';
import { main } from '../src/cli/main';
import { render } from '../src/cli/render';
import { listCharts } from '../src/core/registry';
import {
  lintCodes,
  runDocLints,
  type LintChart,
  type LintCode,
  type LintDocument,
} from '../src/core/lint';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function chart(overrides: Partial<LintChart> = {}): LintChart {
  return {
    name: 'test',
    type: 'line',
    data: {
      categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      series: [{ id: 'actual', label: 'Actual', values: [10, 20] }],
    },
    options: { title: 'Growth accelerates in the second period' },
    ...overrides,
  };
}

function hasCode(code: LintCode, doc: LintDocument): boolean {
  return runDocLints(doc).some((warning) => warning.code === code);
}

function cliTriggerChart(code: LintCode): LintChart {
  const oneCategory = [{ id: 'fy26', label: 'FY26' }];
  const options = { title: 'Performance improves materially' };
  switch (code) {
    case 'partial-period-pairing':
      return chart({ data: { categories: oneCategory, series: [{ id: 'a', label: '2026 YTD', values: [10] }, { id: 'b', label: 'FY 2025', values: [12] }] } });
    case 'basis-change':
      return chart({ data: { categories: oneCategory, series: [{ id: 'a', label: 'Adjusted EBITDA', values: [10] }] } });
    case 'non-additive-stack':
      return chart({ type: 'column', data: { categories: oneCategory, series: [{ id: 'a', label: 'Margin %', values: [10] }] }, options: { ...options, variant: 'stacked' } });
    case 'duplicate-category-labels':
      return chart({ data: { categories: [{ id: 'a', label: 'North' }, { id: 'b', label: 'North' }], series: [{ id: 'a', values: [10, 12] }] } });
    case 'spurious-precision':
      return chart({ data: { categories: oneCategory, series: [{ id: 'a', values: [1234] }] }, options: { ...options, format: '1,234.567' } });
    case 'missing-message-title':
      return chart({ options: {} });
    case 'series-overload':
      return chart({ data: { categories: [{ id: 'a' }, { id: 'b' }], series: Array.from({ length: 7 }, (_, index) => ({ id: `s${index}`, values: [index + 1, index + 2] })) } });
    case 'integrated-stacked-variance-overload':
      return chart({
        type: 'column',
        data: {
          categories: Array.from({ length: 7 }, (_, index) => ({ id: `p${index}` })),
          series: [
            { id: 'core', values: Array(7).fill(10) },
            { id: 'growth', values: Array(7).fill(5) },
            { id: 'py', role: 'reference', scenario: 'PY', values: Array(7).fill(14) },
          ],
        },
        options: { ...options, variant: 'stacked' },
      });
    case 'pie-too-many-slices':
      return chart({ type: 'pie', options: { topN: { n: 7, rest: false } }, data: { categories: Array.from({ length: 7 }, (_, index) => ({ id: `c${index}`, label: `Slice ${index}` })), series: [{ id: 'share', values: Array(7).fill(1) }] } });
    case 'legend-redundant':
      return chart({ options: { ...options, legend: 'bottom' } });
    case 'unlabeled-units':
      return chart({ data: { categories: oneCategory, series: [{ id: 'a', values: [1000] }] } });
    case 'scenario-unexplained':
      return chart({ data: { categories: oneCategory, series: [{ id: 'plan', scenario: 'PL', values: [10] }] } });
    case 'series-unexplained':
      return chart({ type: 'column', options: { ...options, legend: 'none' }, data: { categories: oneCategory, series: [{ id: 'a', label: 'Gross', values: [10] }, { id: 'b', label: 'Net', values: [8] }] } });
    case 'clamp-ignored':
      return chart({ options: { ...options, valueAxis: { clamp: { max: 15 } }, annotations: [{ kind: 'valueLine', value: 18 }] } });
    case 'dash-on-actual-data':
      return chart({ data: {
        categories: ['Jan', 'Feb', 'Mar', 'Apr'],
        series: [
          { id: 'a', label: '2025', values: [10, 12, 14, 13] },
          { id: 'b', label: '2024', values: [8, 9, 11, 10], lineStyle: 'dashed' },
          { id: 'c', label: '2023', values: [7, 8, 9, 8], lineStyle: 'dotted', scenario: 'AC' },
          { id: 'forecast', label: 'Forecast', values: [11, 13, 15, 14], lineStyle: 'dashed', scenario: 'FC' },
          { id: 'plan', label: 'Plan', values: [12, 14, 16, 15], lineStyle: 'dotted', scenario: 'PL' },
          { id: 'cell-forecast', label: 'Cell forecast', values: [11, 12, 13, 14].map(number => ({ number, scenario: 'FC' })), lineStyle: 'dotted' },
          { id: 'cell-plan', label: 'Cell plan', values: ['Jan', 'Feb', 'Mar', 'Apr'].map((categoryId, i) => ({ categoryId, value: { number: 10 + i, scenario: 'PL' } })), lineStyle: 'dashed' },
          { id: 'benchmark', label: 'Benchmark', values: [6, 7, 8, 7], lineStyle: 'dashed', role: 'reference' },
        ],
      } });
  }
}

describe('honesty lints', () => {
  // Prevents bar-row lints from claiming that fixed rows stretch or that their reserved canvas space is an error.
  it('describes the fixed row pitch of a bar chart on a tall canvas', () => {
    const spec = { type: 'bar', data: { categories: ['North', 'South', 'West'], series: [{ id: 's', label: 'Accounts', values: [4, 7, 3] }] },
      options: { title: 'Regional accounts grew', unit: 'count', size: { width: 480, height: 520 },
        theme: { preset: 'boardroom', overrides: { space: { barRow: { thickness: 12, pitch: 24 } } } } } };
    const body = render({ spec, return: ['svg'] }).body as { warnings: { code: string; message: string }[] };
    expect(body.warnings.map(w => w.code)).not.toContain('height-off-ladder');
    expect(body.warnings.filter(w => w.code === 'dead-band')).toEqual([]);
  });
  // A 24 px pitch held the name line at the slide size but not the space between two names, so six of nine names dropped on a half-empty slide.
  it('prints every name of a fixed row pitch on a slide', () => {
    const { data, options } = getFixtures('bar').find(fixture => fixture.id === 'fixed-row-pitch')!;
    const spec = { type: 'bar', data, options: { ...options, target: 'slide', size: { width: 960, height: 540 } } };
    expect((render({ spec }).body as { warnings: { code: string }[] }).warnings.map(w => w.code)).not.toContain('label-hidden');
  });
  it('partial-period-pairing triggers for unlike periods and clears with a footnote', () => {
    const data = {
      categories: [{ id: 'metric' }],
      series: [
        { id: 'current', label: '2026 YTD', values: [50] },
        { id: 'prior', label: 'FY 2025', values: [80] },
      ],
    };
    expect(hasCode('partial-period-pairing', { charts: [chart({ data })] })).toBe(true);
    expect(
      hasCode('partial-period-pairing', {
        charts: [chart({ data, options: { title: 'Current run-rate trails prior year', footnotes: ['YTD annualized'] } })],
      }),
    ).toBe(false);
  });

  it('basis-change triggers on a changed basis and clears with a footnote', () => {
    const data = {
      categories: [{ id: 'fy26' }],
      series: [{ id: 'ebitda', label: 'Adjusted EBITDA', values: [42] }],
    };
    expect(hasCode('basis-change', { charts: [chart({ data })] })).toBe(true);
    expect(
      hasCode('basis-change', {
        charts: [chart({ data, options: { title: 'Underlying EBITDA expands', footnotes: ['Adjusted for one-offs'] } })],
      }),
    ).toBe(false);
  });

  it('non-additive-stack triggers only for non-additive labels in stacked columns or bars', () => {
    const data = {
      categories: [{ id: 'a' }],
      series: [{ id: 'margin', label: 'EBIT margin %', values: [20] }],
    };
    expect(
      hasCode('non-additive-stack', {
        charts: [chart({ type: 'column', data, options: { title: 'Margin expands', variant: 'stacked' } })],
      }),
    ).toBe(true);
    expect(
      hasCode('non-additive-stack', {
        charts: [chart({ type: 'column', data, options: { title: 'Margin expands', variant: 'grouped' } })],
      }),
    ).toBe(false);
    // a margin in money stacks; only a series stated in percent does not.
    const money = { categories: [{ id: 'a' }], series: [{ id: 'product', label: 'Product margin', values: [20] }] };
    expect(hasCode('non-additive-stack', { charts: [chart({ type: 'column', data: money, options: { title: 'Margin expands', variant: 'stacked', unit: '$m' } })] })).toBe(false);
  });

  // valueAxis.percent on a line of fractions drew a 100% stacked area without a word.
  it('warns that valueAxis.percent stacks a line into a 100% area and names the percent-formatted line', () => {
    const warnings = (options: object) => (render({ spec: { type: 'line', data: { categories: ['a', 'b'], series: [{ id: 's1', values: [0.2, 0.3] }, { id: 's2', values: [0.4, 0.5] }] },
      options: { title: 'Shares rise', valueAxis: { percent: true }, ...options } } }).body as { warnings: { code: string; suggest?: string }[] }).warnings.filter((w) => w.code === 'percent-axis-stacks-area');
    expect(warnings({})[0]?.suggest).toContain("valueKind: 'fraction'");
    expect(warnings({ variant: 'stacked100-area' })).toEqual([]);
  });

  it('non-additive-stack trusts declared shares of one whole up to 100 and names the option', () => {
    const stack = (values: [number, number]) => ({
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [{ id: 'web', label: 'Web share %', values: [55, values[0]] }, { id: 'app', label: 'App share %', values: [30, values[1]] }],
    });
    const lint = (data: unknown, extra: Record<string, unknown>) => runDocLints({ charts: [chart({ type: 'column', data, options: { title: 'Web leads', variant: 'stacked', ...extra } } as never)] })
      .filter((warning) => warning.code === 'non-additive-stack');
    expect(lint(stack([60, 25]), { sharesOfOneWhole: true })).toEqual([]);
    const over = lint(stack([70, 60]), { sharesOfOneWhole: true });
    expect(over).toHaveLength(1);
    expect(over[0]!.message).toContain("more than 100 in 'b'");
    const undeclared = lint(stack([60, 25]), {});
    expect(undeclared).toHaveLength(1);
    expect(undeclared[0]!.message).toContain('sharesOfOneWhole');
    // A declared stack is held to 100 whatever its names and units.
    const plain = { categories: [{ id: 'a' }], series: [{ id: 'web', label: 'Web', values: [70] }, { id: 'app', label: 'App', values: [60] }] };
    expect(lint(plain, { sharesOfOneWhole: true })).toHaveLength(1);
    // A keyed list reads only its own categories: A is 50, not 60 + 50.
    const keyed = {
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [
        { id: 'web', label: 'Web share %', values: [{ categoryId: 'b', value: 60 }] },
        { id: 'app', label: 'App share %', values: [{ categoryId: 'a', value: 50 }, { categoryId: 'b', value: 30 }] },
      ],
    };
    expect(lint(keyed, { sharesOfOneWhole: true })).toEqual([]);
    // { pct } cells state a series in percent as its name or unit would.
    const pctCells = { categories: [{ id: 'a' }], series: [{ id: 'web', label: 'Web', values: [{ pct: 55 }] }, { id: 'app', label: 'App', values: [{ pct: 30 }] }] };
    expect(lint(pctCells, {})).toHaveLength(1);
    expect(lint(pctCells, { sharesOfOneWhole: true })).toEqual([]);
    // On a variant that stacks nothing the declaration would do nothing, so it is refused.
    const grouped = render({ spec: { type: 'column', data: stack([60, 25]), options: { title: 'Web leads', sharesOfOneWhole: true } } });
    expect(grouped.exit).toBe(1);
    expect((grouped.body as { errors: unknown[] }).errors[0]).toMatchObject({ path: '/options/sharesOfOneWhole', fix: [{ op: 'remove', path: '/options/sharesOfOneWhole' }] });
  });

  // Shares that add to one whole in every category warned that percentages do not stack.
  it('non-additive-stack stays quiet when the parts add to one whole in every category', () => {
    const lint = (web: unknown[], app: unknown[], variant = 'stacked100', extra = {}) => runDocLints({ charts: [chart({ type: 'column', options: { title: 'Web leads', variant },
      data: { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 'web', label: 'Web share', unit: '%', values: web }, { id: 'app', label: 'App share', unit: '%', values: app }], ...extra } } as never)] })
      .filter((warning) => warning.code === 'non-additive-stack');
    expect(lint([0.55, 0.62], [0.45, 0.38])).toEqual([]);
    expect(lint([55, 61], [45, 40], 'stacked')).toEqual([]);
    expect(lint([0.55, 0.62], [0.45, 0.38], 'stacked', { valueKind: 'fraction' })).toEqual([]);
    // Percents of different wholes still warn, and so does a blank part.
    expect(lint([12, 18], [30, 25])).toHaveLength(1);
    expect(lint([55, 62], [45, null])).toHaveLength(1);
    // Points that add to 1 are one percentage point, not one whole.
    expect(lint([{ pct: 0.4 }, { pct: 0.3 }], [{ pct: 0.6 }, { pct: 0.7 }], 'stacked')).toHaveLength(1);
    expect(lint([0.55, 0.62], [0.45, 0.38], 'stacked')).toHaveLength(1);
  });

  it('duplicate-category-labels triggers on identical display labels and clears on unique labels', () => {
    const duplicate = {
      categories: [{ id: 'a', label: 'North' }, { id: 'b', label: 'North' }],
      series: [{ id: 'sales', values: [10, 20] }],
    };
    const unique = {
      ...duplicate,
      categories: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }],
    };
    expect(hasCode('duplicate-category-labels', { charts: [chart({ data: duplicate })] })).toBe(true);
    expect(hasCode('duplicate-category-labels', { charts: [chart({ data: unique })] })).toBe(false);
    // Blank labels thin the row on purpose; they are not copies of each other.
    const thinned = {
      categories: [{ id: 'a', label: 'Jan' }, { id: 'b', label: '' }, { id: 'c', label: ' ' }, { id: 'd', label: '' }],
      series: [{ id: 'sales', values: [10, 20, 30, 40] }],
    };
    expect(hasCode('duplicate-category-labels', { charts: [chart({ data: thinned })] })).toBe(false);
    // A month name that comes back in another year names another date, not a copy.
    const monthNames = {
      categories: [{ id: 'a', label: 'Jan', date: '2024-01-01' }, { id: 'b', label: 'Jan', date: '2025-01-01' }],
      series: [{ id: 'sales', values: [10, 20] }],
    };
    expect(hasCode('duplicate-category-labels', { charts: [chart({ data: monthNames })] })).toBe(false);
    const sameDate = { ...monthNames, categories: monthNames.categories.map((category) => ({ ...category, date: '2024-01-01' })) };
    expect(hasCode('duplicate-category-labels', { charts: [chart({ data: sameDate })] })).toBe(true);
    // The stride message counts names, so a blank label is not a name it dropped.
    const categories = Array.from({ length: 40 }, (_, i) => ({ id: String(i), label: i % 2 === 0 ? `Category ${i}` : '' }));
    const strided = render({ spec: { type: 'column', data: { categories, series: [{ id: 's', values: categories.map(() => 12) }] }, options: { theme: 'standard', size: { width: 500, height: 300 } } } });
    const stride = (strided.body as { warnings: { code: string; message: string }[] }).warnings.find((warning) => warning.code === 'category-stride');
    expect(stride?.message).toMatch(/ of 20 names drawn/);
  });

  // A sparse timeline must keep its latest name and report the earlier name lost to a collision.
  it('keeps the latest named period when two sparse timeline names collide', () => {
    const categories = Array.from({ length: 12 }, (_, i) => ({
      id: String(i), date: `2026-01-${String(i + 1).padStart(2, '0')}`,
      label: i === 10 ? 'Previous review' : i === 11 ? 'Final review' : '',
      ...(i === 11 ? { footnote: 1 } : {}),
    }));
    const result = render({ spec: {
      type: 'line', data: { categories, series: [{ id: 'output', values: categories.map((_, i) => 100 + i) }] },
      options: { target: 'report', theme: 'standard', size: { width: 640, height: 480 }, title: 'Output rises through the final review', seriesLabels: 'none', valueLabels: 'none', footnotes: ['The last day includes the final review.'] },
    } });
    expect(result.exit).toBe(0);
    const warnings = (result.body as { warnings: { code: string; message: string }[] }).warnings;
    expect(warnings.filter(warning => warning.code === 'category-stride').map(warning => warning.message)).toEqual([
      "category labels: 1 of 2 names drawn, 'Previous review' collide with a neighbouring name",
    ]);
  });

  it('spurious-precision triggers for 3 decimals on large values and clears at useful precision', () => {
    const data = {
      categories: [{ id: 'fy26' }],
      series: [{ id: 'sales', values: [1234] }],
    };
    expect(
      hasCode('spurious-precision', {
        charts: [chart({ data, options: { title: 'Sales expand', format: '1,234.567' } })],
      }),
    ).toBe(true);
    expect(
      hasCode('spurious-precision', {
        charts: [chart({ data, options: { title: 'Sales expand', format: '1,234.5' } })],
      }),
    ).toBe(false);
  });
});

describe('mechanical lints', () => {
  it('missing-message-title triggers for absent or generic titles and clears for an action title', () => {
    expect(hasCode('missing-message-title', { charts: [chart({ options: {} })] })).toBe(true);
    expect(hasCode('missing-message-title', { charts: [chart({ options: { title: 'Line chart' } })] })).toBe(true);
    expect(hasCode('missing-message-title', { charts: [chart()] })).toBe(false);
  });

  it('series-overload triggers above 6 data series and ignores reference roles', () => {
    const makeSeries = (count: number) => Array.from({ length: count }, (_, index) => ({
      id: `s${index}`,
      label: `Series ${index}`,
      values: [index, index + 1],
    }));
    const data = { categories: [{ id: 'a' }, { id: 'b' }], series: makeSeries(7) };
    const withReference = { ...data, series: [...makeSeries(6), { id: 'ref', role: 'reference', values: [1, 2] }] };
    expect(hasCode('series-overload', { charts: [chart({ data })] })).toBe(true);
    expect(hasCode('series-overload', { charts: [chart({ data: withReference })] })).toBe(false);
    // A bump chart ranks a whole field under its own 12-entity limit; the 6-line limit warned on every showcase bump.
    expect(hasCode('series-overload', { charts: [chart({ data, options: { title: 'A overtakes B', variant: 'bump' } })] })).toBe(false);
  });

  // An event's title line carries the whole event as its title; the cut check called every event label shortened.
  it('label-truncated leaves event labels alone, which the lane and the key never cut', () => {
    const fixture = getFixtures('line').find((f) => f.id === 'era-event-markers')!;
    const body = render({ spec: { type: 'line', data: fixture.data, options: fixture.options, annotations: fixture.annotations }, return: ['svg'] }).body as
      { warnings: { code: string }[]; notes: { text: string }[] };
    expect(body.warnings.map((w) => w.code)).not.toContain('label-truncated');
    expect(body.notes.map((note) => note.text).join(' ')).not.toContain('shortened labels');
  });

  // sizes multi-panel waffle headlines at 22/18 px; the 28 px hero floor warned on every such waffle.
  it('type-below-native-min holds multi-panel waffle headlines to the panel floor', () => {
    const codes = (type: string, id: string, options: object = {}) => {
      const fixture = getFixtures(type).find((f) => f.id === id)!;
      return (render({ spec: { type, data: fixture.data, options: { ...fixture.options, ...options } }, return: ['svg'] }).body as { warnings: { code: string }[] }).warnings.map((w) => w.code);
    };
    expect(codes('waffle', 'share-squares')).not.toContain('type-below-native-min');
    expect(codes('grid', 'kpi-and-waffle')).not.toContain('type-below-native-min');
  });

  it('integrated stacked variance advises at more than 6 periods or 4 components', () => {
    const makeChart = (
      periodCount: number,
      componentCount: number,
      optionOverrides: Record<string, unknown> = {},
      referenceCount = 1,
    ) =>
      chart({
        type: 'column',
        data: {
          categories: Array.from({ length: periodCount }, (_, index) => ({ id: `p${index}` })),
          series: [
            ...Array.from({ length: componentCount }, (_, index) => ({
              id: `s${index}`,
              values: Array(periodCount).fill(index + 1),
            })),
            ...Array.from({ length: referenceCount }, (_, index) => ({
              id: `py${index}`,
              role: 'reference',
              scenario: 'PY',
              values: Array(periodCount).fill(componentCount + index),
            })),
          ],
        },
        options: {
          title: 'Current mix remains ahead of prior year',
          variant: 'stacked',
          ...optionOverrides,
        },
      });

    expect(hasCode('integrated-stacked-variance-overload', { charts: [makeChart(6, 4)] })).toBe(false);
    for (const overloaded of [makeChart(7, 4), makeChart(6, 5)]) {
      const finding = runDocLints({ charts: [overloaded] }).find(
        (warning) => warning.code === 'integrated-stacked-variance-overload',
      );
      expect(finding).toMatchObject({ severity: 'info' });
      expect(finding?.suggest).toContain('dual-tier');
    }
    expect(hasCode('integrated-stacked-variance-overload', { charts: [makeChart(7, 5, { variant: 'grouped' })] })).toBe(false);
    expect(hasCode('integrated-stacked-variance-overload', { charts: [makeChart(7, 5, { valueAxis: { percent: true } })] })).toBe(false);
    expect(hasCode('integrated-stacked-variance-overload', { charts: [makeChart(7, 5, { labels: { annotation: false } })] })).toBe(false);
    expect(hasCode('integrated-stacked-variance-overload', { charts: [makeChart(7, 5, {}, 2)] })).toBe(false);
  });

  it("pie-too-many-slices triggers above 6 slices without 'Others' and clears with it", () => {
    const categories = Array.from({ length: 7 }, (_, index) => ({ id: `c${index}`, label: `Slice ${index}` }));
    const pie = (items: typeof categories) => chart({
      type: 'pie',
      options: { topN: { n: 7, rest: false } },
      data: { categories: items, series: [{ id: 'share', values: items.map(() => 1) }] },
    });
    expect(hasCode('pie-too-many-slices', { charts: [pie(categories)] })).toBe(true);
    expect(
      hasCode('pie-too-many-slices', {
        charts: [pie([...categories.slice(0, 6), { id: 'others', label: 'Others' }])],
      }),
    ).toBe(false);
  });

  it('legend-redundant is advice for the one-series legend and for explicit line double naming', () => {
    const single = runDocLints({
      charts: [chart({ options: { title: 'Sales expand', legend: 'bottom' } })],
    }).find((warning) => warning.code === 'legend-redundant');
    expect(single?.severity).toBe('advice');
    const data = {
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [{ id: 'a', values: [1, 2] }, { id: 'b', values: [2, 3] }],
    };
    const doubled = runDocLints({
      charts: [chart({ data, options: { title: 'Sales expand', legend: 'bottom' } })],
    }).filter((warning) => warning.code === 'legend-redundant');
    expect(doubled).toHaveLength(1);
    expect(doubled[0]?.severity).toBe('advice');
    expect(hasCode('legend-redundant', { charts: [chart({ data, options: { title: 'Sales expand' } })] })).toBe(false);
  });

  it('legend-redundant follows authored line name-content settings', () => {
    const data = {
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [{ id: 'a', values: [1, 2] }, { id: 'b', values: [2, 3] }],
    };
    const emits = (options: Record<string, unknown>) =>
      hasCode('legend-redundant', { charts: [chart({ data, options: { title: 'Sales expand', ...options } })] });
    expect(emits({ legend: { position: 'top' }, seriesLabels: 'inline', valueLabels: 'none' })).toBe(true);
    expect(emits({ legend: 'top', seriesLabels: 'key', valueLabels: 'all' })).toBe(false);
    expect(emits({ legend: 'top', seriesLabels: 'key', valueLabels: 'all', labels: { point: ['series'] } })).toBe(true);
    expect(emits({ legend: 'top', seriesLabels: 'none', valueLabels: 'none' })).toBe(false);
    expect(emits({ legend: 'top', labels: false })).toBe(false);
    expect(emits({ legend: 'top', labels: { series: ['absolute'] } })).toBe(false);

    const withReference = {
      ...data,
      series: [...data.series, { id: 'plan', role: 'reference', values: [2, 3] }],
    };
    expect(
      hasCode('legend-redundant', {
        charts: [chart({ data: withReference, options: { title: 'Sales expand', legend: 'top' } })],
      }),
    ).toBe(false);

    const invalidRebase = {
      ...data,
      series: [{ id: 'zero', values: [0, 2] }, { id: 'ok', values: [1, 3] }],
    };
    expect(
      hasCode('legend-redundant', {
        charts: [chart({ data: invalidRebase, options: { title: 'Sales expand', legend: 'top', rebase100: true } })],
      }),
    ).toBe(false);
  });

  it('unlabeled-units triggers document-wide and clears when any format or unit is declared', () => {
    const data = {
      categories: [{ id: 'fy26' }],
      series: [{ id: 'sales', values: [1000] }],
    };
    expect(hasCode('unlabeled-units', { charts: [chart({ data })] })).toBe(true);
    expect(
      hasCode('unlabeled-units', {
        charts: [chart({ data, options: { title: 'Sales expand', unit: 'EUR m' } })],
      }),
    ).toBe(false);
  });

  it('unlabeled-units counts a unit named by a size-key label, an axis title or an axis format', () => {
    const points = [{ id: 'a', x: 3, y: 12, size: 4000 }, { id: 'b', x: 7, y: 8, size: 1500 }];
    const bubbles = (options: Record<string, unknown>) =>
      hasCode('unlabeled-units', { charts: [chart({ type: 'scatter', data: { points }, options: { title: 'Alpha leads on size', ...options } })] });
    expect(bubbles({})).toBe(true);
    expect(bubbles({ sizeLegend: { label: 'Revenue' } })).toBe(true);
    expect(bubbles({ sizeLegend: { label: 'Revenue, €m' } })).toBe(false);
    expect(bubbles({ axisTitles: { y: 'Margin, %' } })).toBe(false);
    expect(bubbles({ axisFormat: { x: '0.0%' } })).toBe(false);
    const data = { categories: [{ id: 'fy26' }], series: [{ id: 'sales', values: [1000] }] };
    expect(hasCode('unlabeled-units', { charts: [chart({ data, options: { title: 'Sales expand', axisTitles: { primary: 'Sales, units' } } })] })).toBe(false);
  });

  // A % in a growth rate, an average line or the title hid the unit line, so the bars read 20, 22, 25, 27 with no unit.
  it.each([
    [{ annotations: [{ kind: 'cagr', from: '2020', to: '2023' }] }], [{ averageMarker: true }], [{ title: 'Churn is up 5% on last year' }],
  ])('annotation text and a sign in the title do not stand for the unit of the values: %j', (extra) => {
    const { svg } = render({ spec: {
      type: 'column', data: { categories: ['2020', '2021', '2022', '2023'], series: [{ id: 'share', label: 'Share', values: [20, 22, 25, 27] }] },
      options: { title: 'Share is rising', unit: '%', ...extra },
    }, return: ['svg'] }).body as { svg: string };
    expect(svg).toMatch(/<tspan font-weight="600">Share<\/tspan><tspan>.in %<\/tspan>/);
  });

  // A unit set only on the series, or an axis title on a hidden axis, vanished from the drawing without a warning.
  describe('a unit that prints nowhere warns with a patch that prints it', () => {
    const drawn = (type: string, series: object, options: object) => render({ spec: {
      type, data: { categories: ['Q1', 'Q2'], series: [{ id: 'a', label: 'Sales', values: [105, 98.7], ...series }] }, options: { title: 'Sales held up', ...options },
    }, return: ['svg'] }).body as { svg: string; warnings: { code: string; fix?: { value: unknown }[] }[] };
    it.each(['column', 'bar', 'line', 'dot'])('a unit set only on the series: %s', (type) => {
      const unit = drawn(type, { unit: '$m' }, {});
      expect(unit.warnings.find((warning) => warning.code === 'unit-not-shown')?.fix?.[0]?.value, type).toBe('$m');
      expect(drawn(type, { unit: '$m' }, { unit: '$m' }).warnings.map((warning) => warning.code), type).not.toContain('unit-not-shown');
      expect(drawn(type, { unit: '$m' }, { unitShown: true }).warnings.map((warning) => warning.code), type).not.toContain('unit-not-shown');
    });

    // The same unit on the series of a grid panel vanished in silence, in written panels and in repeated ones.
    it('a unit set only on the series of a grid panel', () => {
      const data = { categories: ['Q1', 'Q2'], series: [{ id: 'a', label: 'Sales', unit: '$m', values: [105, 98.7] }] };
      const paths = (grid: object, options: object = {}) => (render({ spec: { type: 'grid', data: grid, options: { title: 'Sales held up', ...options } }, return: ['svg'] })
        .body as { warnings: { code: string; path?: string }[] }).warnings.filter((warning) => warning.code === 'unit-not-shown').map((warning) => warning.path);
      const panel = (id: string, options: object = {}) => ({ id, type: 'column', title: id, data, options });
      expect(paths({ panels: [panel('north'), panel('south', { unitShown: true })] })).toEqual(['/data/panels/0/data/series/0/unit']);
      expect(paths({ panels: [panel('north'), panel('south')] }, { subtitle: 'Sales, $m' })).toEqual([]);
      expect(paths({ repeat: { dimension: 'region', values: ['north', 'south'] }, template: { type: 'column', data: { bySlice: { north: data, south: data } } } })).toHaveLength(2);
    });

    it.each(['column', 'bar'])('a value-axis title on a hidden axis: %s', (type) => {
      const titled = { axisTitles: { primary: 'Revenue, €m' } };
      const hidden = drawn(type, {}, titled);
      expect(hidden.svg, type).not.toContain('Revenue, €m');
      expect(hidden.warnings.find((warning) => warning.code === 'option-ignored')?.fix?.[0]?.value, type).toEqual({ show: true });
      const shown = drawn(type, {}, { ...titled, valueAxis: { show: true } });
      expect(shown.svg, type).toContain('Revenue, €m');
      expect(shown.warnings.map((warning) => warning.code), type).not.toContain('option-ignored');
    });
  });

  it('a unit no text carries prints as the unit line, so unit-not-shown has nothing left to report', () => {
    const rendered = (options: Record<string, unknown>) => render({ spec: {
      type: 'column', data: { categories: ['2024', '2025'], series: [{ id: 'revenue', label: 'Revenue', values: [120, 135] }] },
      options: { title: 'Revenue grew 12.5 percent', unit: '$m', ...options },
    }, return: ['svg'] }).body as { warnings: { code: string }[]; svg: string };
    const codes = (options: Record<string, unknown>) => rendered(options).warnings.map((warning) => warning.code);
    expect(codes({})).not.toContain('unit-not-shown');
    expect(rendered({}).svg).toMatch(/<tspan font-weight="600">Revenue<\/tspan><tspan>.in \$m<\/tspan>/);
    expect(codes({ subtitle: { measure: 'Revenue' } })).not.toContain('unit-not-shown');
    expect(codes({ unitShown: true })).not.toContain('unit-not-shown');
    // A relative variance prints its differences in % on purpose.
    const relative = getFixtures('variance').filter((fixture) =>
      (fixture.options as { variant?: string; unit?: string } | undefined)?.variant === 'relative' && (fixture.options as { unit?: string }).unit);
    expect(relative.length).toBeGreaterThan(0);
    for (const fixture of relative) {
      // A plain-string subtitle takes no unit line, so nothing else prints the base's unit.
      const body = render({ spec: { type: 'variance', data: fixture.data, options: { ...(fixture.options as object), subtitle: 'Against plan' } }, return: ['svg'] }).body as { warnings: { code: string }[] };
      expect(body.warnings.map((warning) => warning.code), fixture.id).not.toContain('unit-not-shown');
      // Without a subtitle the unit line stays off too: the relative variant prints %, not the base's unit.
      const { subtitle: _subtitle, ...bare } = fixture.options as Record<string, unknown>;
      const plain = render({ spec: { type: 'variance', data: fixture.data, options: bare }, return: ['svg'] }).body as { warnings: { code: string }[] };
      expect(plain.warnings.map((warning) => warning.code), fixture.id).not.toContain('unit-not-shown');
    }
  });

  // Bar and dot refused authored tick spacing, so a caller could not set readable linear ticks without cutting values.
  it('renders authored bar and dot tick multiples without cutting the values', () => {
    const data = { categories: ['North', 'South', 'West'], series: [{ id: 'orders', values: [11, 23, 31] }] };
    const draw = (type: string, step: number, values = data.series[0]!.values) => {
      const body = render({ spec: { type, data: { ...data, series: [{ id: 'orders', values }] },
        options: { title: 'Orders by region', size: { width: 960 }, valueAxis: { show: true, tickStep: step } } }, return: ['svg'] }).body as { ok: boolean; svg: string };
      expect(body.ok).toBe(true);
      const ticks = [...body.svg.matchAll(/<text[^>]*data-id="axis:x:tick:[^"]*"[^>]*>([\s\S]*?)<\/text>/g)]
        .map((match) => Number(match[1]!.replace(/<[^>]*>/g, '')));
      expect(body.svg).toContain('>31<');
      return ticks;
    };
    const bar = draw('bar', 5);
    expect(bar).toEqual(Array.from({ length: 8 }, (_, i) => i * 5));
    expect(bar.at(-1)).toBeGreaterThanOrEqual(31);
    // Dot ticks stay inside the data extent when at least two step multiples fit.
    expect(draw('dot', 5)).toEqual([15, 20, 25, 30]);
    // A coarse step falls back to outward bounds so the dot axis still has two ticks.
    expect(draw('dot', 50)).toEqual([0, 50]);
  });

  // A step with too many intervals or a logarithmic Y scale cannot draw its authored linear spacing.
  it('warns when bar or scatter cannot use the authored tick step', () => {
    const bar = render({ spec: { type: 'bar', data: { categories: ['North'], series: [{ id: 'orders', values: [1000] }] },
      options: { title: 'Orders', valueAxis: { show: true, tickStep: 1 } } }, return: ['svg'] }).body as { ok: boolean; svg: string; warnings: { code: string; message: string }[] };
    expect(bar.ok).toBe(true);
    expect(bar.warnings).toContainEqual(expect.objectContaining({ code: 'tick-step-ignored', message: expect.stringContaining('intervals') }));
    const scatter = render({ spec: { type: 'scatter', data: { points: [{ id: 'a', x: 1, y: 10 }, { id: 'b', x: 2, y: 100 }] },
      options: { title: 'Readings', valueAxis: { show: true, log: true, tickStep: 5 } } }, return: ['svg'] }).body as typeof bar;
    expect(scatter.ok).toBe(true);
    expect(scatter.warnings).toContainEqual(expect.objectContaining({ code: 'tick-step-ignored', message: expect.stringContaining('linear axis only') }));
  });

  // A zoomed scatter whose window holds no step multiple crashed with an unserializable NaN tick instead of drawing nice ticks.
  it('draws nice ticks when no tick step multiple falls inside a scatter view window', () => {
    const body = render({ spec: { type: 'scatter', data: { points: [{ id: 'a', x: 1, y: 30 }, { id: 'b', x: 2, y: 40 }, { id: 'c', x: 3, y: 95 }] },
      options: { title: 'Readings', viewDomain: { y: [28, 52] }, valueAxis: { show: true, tickStep: 60 } } }, return: ['svg'] }).body as { ok: boolean; svg: string; warnings: { code: string }[] };
    expect(body.ok).toBe(true);
    expect(body.warnings).toContainEqual(expect.objectContaining({ code: 'tick-step-ignored' }));
  });

  // A hidden value axis has no ticks, so the step used to vanish without a word.
  it('warns when tickStep is set on a hidden value axis', () => {
    const data = { categories: ['North', 'South'], series: [{ id: 'orders', values: [11, 23] }] };
    const bulletRows = { rows: [{ id: 'north', label: 'North', value: 11, target: 14 }, { id: 'south', label: 'South', value: 23, target: 20 }] };
    const varianceData = { categories: ['North', 'South'], series: [{ id: 'orders', label: 'Orders', values: [11, 23] }, { id: 'py', label: 'Prior year', role: 'reference', values: [9, 25] }] };
    for (const type of ['bar', 'dot', 'bullet', 'variance']) {
      const body = render({ spec: { type, data: type === 'bullet' ? bulletRows : type === 'variance' ? varianceData : data, options: { title: 'Orders', ...(type === 'variance' ? { variant: 'absolute', variance: { vs: 'py' } } : {}), valueAxis: { show: false, tickStep: 5 } } }, return: ['svg'] }).body as { ok: boolean; warnings?: { code: string }[] };
      expect(body.ok, type).toBe(true);
      expect(body.warnings, type).toContainEqual(expect.objectContaining({ code: 'tick-step-ignored' }));
    }
  });

  // A share chart kept "in $m" over its percent labels, and a mekko kept "in %" over amounts or dropped a percent cell's sign.
  it('names the percent in the unit line of a share chart and keeps a mekko percent cell as a percent', () => {
    const categories = [{ id: 'east', label: 'East' }, { id: 'west', label: 'West' }];
    const series = [{ id: 'core', label: 'Core', values: [60, 40] }, { id: 'growth', label: 'Growth', values: [20, 40] }];
    const body = (type: string, options: Record<string, unknown>, data: unknown = { categories, series }) => render({ spec: {
      type, data, options: { title: 'West sells more growth than East', unit: '$m', subtitle: { measure: 'Revenue' }, ...options },
    }, return: ['svg'] }).body as { warnings: { code: string; fix?: unknown }[]; svg: string };
    const text = (svg: string) => svg.replace(/<[^>]+>/g, '|');
    const column = text(body('column', { variant: 'stacked100' }).svg);
    expect(column).toContain('in %');
    expect(column).not.toContain('in $m');
    // An absolute figure on the chart keeps the unit.
    expect(text(body('bar', { variant: 'stacked100', grandTotalLabels: true }).svg)).toContain('in $m');
    expect(text(body('column', { variant: 'stacked100', labels: { segment: ['absolute'] } }).svg)).toContain('in $m');
    // An authored clause stays as written, warns, and the fix drops only the clause.
    const authored = body('column', { variant: 'stacked100', subtitle: { measure: 'Revenue in $m' } });
    expect(text(authored.svg)).not.toContain('in %');
    expect(authored.warnings.find((warning) => warning.code === 'share-unit-conflict')?.fix).toEqual([{ op: 'replace', path: '/options/subtitle/measure', value: 'Revenue' }]);
    const line = { categories: [{ id: 'y1', label: '2022' }, { id: 'y2', label: '2023' }], series };
    expect(text(body('line', { valueAxis: { percent: true } }, line).svg)).toContain('in %');
    const items = { items: [{ id: 'a', label: 'A', value: 70 }, { id: 'b', label: 'B', value: 30 }] };
    expect(text(body('treemap', { cellValue: 'share' }, items).svg)).toContain('in %');
    const margin = { categories, series: [{ id: 'margin', label: 'Margin', values: [{ pct: 12.5 }, { pct: 3.2 }] }] };
    expect(text(body('mekko', { variant: 'stacked', unit: '%' }, margin).svg)).toMatch(/12\.5%[\s\S]*3\.2%/);
    const amounts = { categories, series: series.map((entry) => ({ ...entry, unit: 'USD bn' })) };
    expect(body('mekko', { variant: 'stacked', unit: '% of market' }, amounts).warnings.map((warning) => warning.code)).toContain('percent-unit-over-amounts');
    // A format without a % sign changes no label of a 100% stack.
    expect(body('column', { variant: 'stacked100', format: '0.0' }).warnings.map((warning) => warning.code)).toContain('format-ignored');
  });

  // a tick step over an axis break left one side with only its end tick (0 under a 150-750 break at step 200).
  it('tick-step-ignored warns when a step leaves one side of an axis break only its end tick', () => {
    const fixture = getFixtures('column').find((f) => f.id === 'shared-absolute-outlier')!;
    const codes = (step: number) => (render({ spec: { type: 'column', data: fixture.data,
      options: { ...fixture.options, valueAxis: { ...fixture.options!.valueAxis, tickStep: step } } }, return: ['svg'] }).body as { warnings: { code: string }[] }).warnings.map((w) => w.code);
    expect(codes(100)).not.toContain('tick-step-ignored');
    expect(codes(200)).toContain('tick-step-ignored');
    // the rejected step still set the extent, so values 1 and 2 drew a 0 to 10 axis with a 3 to 5 break.
    const small = render({ spec: { type: 'column', data: { categories: ['a', 'b'], series: [{ id: 's', values: [1, 2] }] },
      options: { title: 't', valueAxis: { show: true, tickStep: 10, break: { from: 3, to: 5 } } } }, return: ['svg'] }).body as { svg: string; warnings: { code: string }[] };
    expect(small.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['tick-step-ignored', 'axis-break-invalid']));
    expect(small.svg).toBeDefined();
    expect(small.svg).not.toContain('>10<');
  });

  it('unit-in-format warns with a remove fix when the format already prints the unit', () => {
    const findings = (options: Record<string, unknown>) => (render({ spec: {
      type: 'line', data: { categories: ['Jan', 'Feb'], series: [{ id: 'revenue', label: 'Revenue', values: [2100, 2456] }] },
      options: { title: 'Revenue reached $2,456', ...options },
    } }).body as { warnings: { code: string; fix?: unknown }[] }).warnings.filter((warning) => warning.code === 'unit-in-format');
    expect(findings({ unit: 'USD', format: '$1,234' })).toEqual([expect.objectContaining({ severity: 'warn', fix: [{ op: 'remove', path: '/options/unit' }] })]);
    expect(findings({ unit: '€m', format: '€1.2m' })).toHaveLength(1);
    expect(findings({ unit: 'k orders', format: '1,234' })).toEqual([]);
    expect(findings({ unit: '%', format: '1.1%' })).toEqual([]);
    for (const [unit, format] of [['USD', 'US$1,234'], ['EUR', '€1.2m'], ['GBP', '£1.2m']]) {
      expect(findings({ unit, format }), `${unit} ${format}`).toEqual([expect.objectContaining({ fix: [{ op: 'remove', path: '/options/unit' }] })]);
    }
    // Another currency is a conflict, not a repeat: no remove fix may turn a euro chart into a dollar chart.
    expect(findings({ unit: 'EUR', format: '$1,234' })).toEqual([]);
  });

  it('unit-format-conflict warns without a fix when the unit names another currency than the format', () => {
    const findings = (options: Record<string, unknown>) => (render({ spec: {
      type: 'line', data: { categories: ['Jan', 'Feb'], series: [{ id: 'revenue', label: 'Revenue', values: [2100, 2456] }] },
      options: { title: 'Revenue reached 2,456', ...options },
    } }).body as { warnings: { code: string; message: string; fix?: unknown }[] }).warnings.filter((warning) => warning.code.startsWith('unit-'));
    for (const [unit, format] of [['EUR', '$1,234'], ['USD', '€1.2m'], ['GBP', 'US$1,234'], ['EUR m', '£1.2m'], ['JPY', 'CN¥1,234']]) {
      const found = findings({ unit, format });
      expect(found.map((warning) => warning.code), `${unit} ${format}`).toContain('unit-format-conflict');
      expect(found.some((warning) => warning.code === 'unit-in-format' || warning.fix !== undefined), `${unit} ${format}`).toBe(false);
      const conflict = found.find((warning) => warning.code === 'unit-format-conflict')!;
      expect(conflict.message).toContain(unit);
      expect(conflict.message).toContain(format);
    }
  });

  it('scenario-unexplained is info when FC/PL has no legend or footnote and clears when explained', () => {
    const data = {
      categories: [{ id: 'fy26' }],
      series: [{ id: 'plan', scenario: 'PL', values: [42] }],
    };
    const triggered = runDocLints({ charts: [chart({ data })] }).find((warning) => warning.code === 'scenario-unexplained');
    expect(triggered?.severity).toBe('info');
    expect(
      hasCode('scenario-unexplained', {
        charts: [chart({ data, options: { title: 'Plan sets a higher bar', footnotes: ['PL = approved plan'] } })],
      }),
    ).toBe(false);
  });

  it('series-unexplained fires on multi-series bars without a legend and clears with one', () => {
    const data = {
      categories: [{ id: 'q1' }, { id: 'q2' }],
      series: [
        { id: 'a', label: 'Gross', values: [10, 12] },
        { id: 'b', label: 'Net', values: [8, 9] },
      ],
    };
    const fired = runDocLints({ charts: [chart({ type: 'column', data, options: { legend: 'none' } })] }).find((w) => w.code === 'series-unexplained');
    expect(fired?.severity).toBe('warn');
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data, options: { title: 'Net tracks gross', legend: 'top' } })] })).toBe(false);
    const theme = { preset: 'boardroom', overrides: { legend: { auto: true } } };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data, options: { theme } })] })).toBe(false);
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data, options: { theme, legend: 'none' } })] })).toBe(true);
    // two series hatched as FC differ by fill alone; the shared hatch names neither.
    const hatched = { categories: [{ id: 'q1' }], series: [{ id: 'hw', label: 'Hardware', scenario: 'FC', values: [10] }, { id: 'sw', label: 'Software', scenario: 'FC', values: [8] }] };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data: hatched, options: { title: 'Forecast grows', variant: 'stacked', legend: 'none' } })] })).toBe(true);
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'column', data, options: { title: 'Net tracks gross', legend: 'none', subtitle: 'Gross vs net revenue, EUR m' } })],
      }),
    ).toBe(true);
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'column', data, options: { title: 'Net tracks gross', legend: 'none', footnotes: ['dark = gross, light = net'] } })],
      }),
    ).toBe(true);
  });

  it("series-unexplained knows valueLabels 'all' keeps the names and stripped content falls back to the key row", () => {
    const data = {
      categories: [{ id: 'q1' }, { id: 'q2' }],
      series: [
        { id: 'a', label: 'DACH', values: [10, 12] },
        { id: 'b', label: 'APAC', values: [8, 9] },
      ],
    };
    // 'all' maps to valueLabels 'all' and keeps the end names
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'line', data, options: { title: 'APAC closes the gap', valueLabels: 'all' } })] })).toBe(false);
    // a series-kind content array without the 'series' token drops the names, and the key row names them instead
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'line', data, options: { title: 'APAC closes the gap', labels: { series: ['absolute'] } } })] })).toBe(false);
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'line', data, options: { title: 'APAC closes the gap', labels: { series: ['absolute'] }, legend: 'none' } })] })).toBe(true);
  });

  // End labels with an authored line break were drawn but read as unnamed series.
  it('series-unexplained matches a name with a line break against its drawn lines', () => {
    const codes = (options: object) => (render({ spec: { type: 'line', options: { title: 'Actual stays above prior year', size: { width: 480 }, ...options }, data: { categories: ['m1', 'm2', 'm3', 'm4'],
      series: [{ id: 'a', label: 'Actual\nthis year', values: [10, 12, 13, 15] }, { id: 'b', label: 'Prior\nyear', values: [9, 10, 11, 12] }] } } }).body as { warnings: { code: string }[] })
      .warnings.map((w) => w.code);
    expect(codes({})).not.toContain('series-unexplained');
    expect(codes({ labels: { series: ['absolute'] }, legend: 'none' })).toContain('series-unexplained');
  });

  // Readers need a visible name for the dashed benchmark beside a single data line.
  it('names a reference line and clears series-unexplained', () => {
    const spec = { type: 'line', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr'], series: [
      { id: 'a', label: '2025', values: [10, 12, 14, 13] },
      { id: 'b', label: 'Benchmark', role: 'reference', lineStyle: 'dashed', values: [8, 9, 11, 10] },
    ] } };
    const { svg, warnings } = render({ spec, return: ['svg'] }).body as { svg: string; warnings: { code: string }[] };
    expect(svg).toMatch(/<text data-id="label:series:b"[^>]*><tspan[^>]*>Benchmark<\/tspan>/);
    expect(warnings.map(w => w.code)).not.toContain('series-unexplained');
  });

  // A reference name must leave every data name and value in place, and two references at one end must stay unambiguous.
  it('keeps data labels when reference names are long or share an endpoint', () => {
    const sales = { id: 'sales', label: 'Sales', values: [7, 9, 12, 13] };
    const costs = { id: 'costs', label: 'Costs', values: [3, 4, 5, 7] };
    const target = { id: 'target', label: 'Target', role: 'reference', values: [13, 13, 13, 13] };
    const draw = (...references: typeof target[]) => (render({ return: ['svg'], spec: { type: 'line',
      data: { categories: ['Jan', 'Feb', 'Mar', 'Apr'], series: [sales, costs, ...references] },
    } }).body as { svg: string }).svg;
    const dataLabels = (svg: string) => svg.split('\n').filter(node => /data-id="label:(?:point|series):(?:sales|costs)[":]/.test(node));
    const original = dataLabels(draw());
    expect(original).toHaveLength(4);
    const shared = draw(target);
    const near = draw({ ...target, label: 'Benchmark', values: [7.14, 9.18, 12.24, 13.26] });
    expect(near).toContain('data-id="label:series:target"');
    expect(near).toContain('data-id="label:series:sales"');
    const long = draw({ ...target, label: 'Prior-year subscription revenue', values: [6, 7, 8, 10] });
    const pair = draw({ ...target, values: [5, 6, 7, 9] }, { ...target, id: 'budget', label: 'Budget', values: [9, 11, 10, 9] });
    for (const svg of [shared, long, pair]) expect(dataLabels(svg)).toEqual(original);
    expect(pair).not.toMatch(/data-id="label:series:(?:budget|target)"/);
  });

  // A name must stand at its own line end, also on a cut number axis, and a target note on the reference must not take its place.
  it('puts a reference name beside its own end and keeps it beside a target note', () => {
    const cut = (render({ return: ['svg'], spec: { type: 'line', options: { xAxis: { type: 'number', max: 3.6 } }, data: { x: [0, 1, 2, 3, 4], series: [
      { id: 'a', label: 'Actual', values: [4, 5, 6, 8, 12] },
      { id: 'b', label: 'Target', role: 'reference', values: [10.4, 10.4, 10.4, 10.4, null] },
    ] } } }).body as { svg: string }).svg;
    expect(Number(/<text data-id="label:series:b"[^>]* x="([\d.]+)"/.exec(cut)![1])).toBeLessThan(600);
    const noted = (render({ return: ['svg'], spec: { type: 'line', data: { categories: ['2024', '2025', '2026', '2027'], series: [
      { id: 'a', label: 'Actual', values: [10, 12, 14, 16] },
      { id: 'b', label: 'Benchmark', role: 'reference', values: [8, 9, 10, null], targets: [{ at: '2027', value: 12, label: 'goal' }] },
    ] } } }).body as { svg: string }).svg;
    expect(noted).toContain('data-id="label:series:b"');
  });

  it("series-unexplained keys combo endpoint names to the 'point' label kind", () => {
    const comboData = {
      categories: [{ id: 'q1' }, { id: 'q2' }],
      series: [
        { id: 'rev', label: 'Revenue', kind: 'column', values: [10, 12] },
        { id: 'gm', label: 'Gross margin', kind: 'line', values: [3, 4] },
        { id: 'nm', label: 'Net margin', kind: 'line', values: [2, 3] },
      ],
    };
    // labels.point:false strips combo endpoint names → unreadable → fires
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData, options: { legend: 'none', title: 'Margins hold', labels: { point: false } } })] })).toBe(true);
    // the default end label is the value, so the lines stay unnamed → fires
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData, options: { legend: 'none', title: 'Margins hold' } })] })).toBe(true);
    // names requested on 'point' identify the lines; labels.series:false is a no-op for combo → silent
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData, options: { legend: 'none', title: 'Margins hold', labels: { point: ['series', 'absolute'], series: false } } })] })).toBe(false);
  });

  it('series-unexplained covers PY references and respects subtitle notation', () => {
    const pyRef = {
      categories: [{ id: 'q1' }],
      series: [
        { id: 'act', label: 'Actual', values: [10] },
        { id: 'py', label: 'PY', role: 'reference', scenario: 'PY', values: [12] },
      ],
    };
    // PY is not scenario-unexplained's beat — a bare PY tick must warn here
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data: pyRef })] })).toBe(true);
    // …but the notation subtitle naming the code is identification
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'column', data: pyRef, options: { title: 'Ahead of last year', subtitle: { measure: 'Revenue', scenarios: ['AC', 'PY'] } } })],
      }),
    ).toBe(false);
    // 'AC' must match as a word, not inside 'across'
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'column', data: { ...pyRef, series: [pyRef.series[0], { ...pyRef.series[1], scenario: 'AC' }] }, options: { title: 'T', subtitle: 'across regions' } })],
      }),
    ).toBe(true);
    // canonical notation pair: AC/PL data series, subtitle carries the codes → no warning
    const acPl = {
      categories: [{ id: 'q1' }],
      series: [
        { id: 'ac', label: 'Revenue AC', scenario: 'AC', values: [10] },
        { id: 'pl', label: 'Revenue PL', scenario: 'PL', values: [12] },
      ],
    };
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'column', data: acPl, options: { title: 'Above plan', subtitle: { measure: 'Revenue', scenarios: ['AC', 'PL'] } } })],
      }),
    ).toBe(false);
  });

  it('series-unexplained respects direct labeling: default line endpoints clear it, seriesLabels none does not', () => {
    const data = {
      categories: [{ id: 'q1' }, { id: 'q2' }],
      series: [
        { id: 'a', label: 'DACH', values: [10, 12] },
        { id: 'b', label: 'APAC', values: [8, 9] },
      ],
    };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'line', data })] })).toBe(false);
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'line', data, options: { title: 'APAC closes the gap', seriesLabels: 'inline', valueLabels: 'none' } })],
      }),
    ).toBe(false);
    expect(
      hasCode('series-unexplained', {
        charts: [chart({
          type: 'line',
          data,
          options: { title: 'APAC closes the gap', valueLabels: 'all', labels: { point: ['series'] } },
        })],
      }),
    ).toBe(false);
    // Without names the key row names the series, unless the legend is turned off.
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'line', data, options: { title: 'APAC closes the gap', seriesLabels: 'none', valueLabels: 'none', legend: 'none' } })] })).toBe(true);
    const withNullOnly = {
      ...data,
      series: [
        { id: 'visible', label: 'Visible', values: [1, 2] },
        { id: 'empty-a', label: 'Empty A', values: [null, null] },
        { id: 'empty-b', label: 'Empty B', values: [null, null] },
      ],
    };
    expect(
      hasCode('series-unexplained', {
        charts: [chart({ type: 'line', data: withNullOnly, options: { title: 'Visible series rises' } })],
      }),
    ).toBe(false);
    // combo: a line-kind series is named when the author asks for names on
    // 'point'; a single unlabeled bar series is carried by the title
    const comboData = {
      categories: [{ id: 'q1' }, { id: 'q2' }],
      series: [
        { id: 'rev', label: 'Revenue', kind: 'column', values: [10, 12] },
        { id: 'margin', label: 'Margin', kind: 'line', values: [3, 4] },
      ],
    };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData, options: { labels: { point: ['series', 'absolute'] } } })] })).toBe(false);
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData })] })).toBe(false);
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'combo', data: comboData, options: { legend: 'none' } })] })).toBe(true);
  });

  it('treats a grid legend as the shared series and scenario explanation', () => {
    const panelData = {
      categories: [{ id: 'q1', label: 'Q1' }],
      series: [
        { id: 'gross', label: 'Gross', values: [10] },
        { id: 'net', label: 'Net', values: [8] },
        { id: 'plan', label: 'Plan', scenario: 'PL', values: [9] },
      ],
    };
    const document = (legend?: unknown): LintDocument => ({
      charts: [
        {
          name: 'exhibit',
          type: 'grid',
          data: {
            panels: [
              {
                id: 'revenue',
                type: 'column',
                data: panelData,
                options: { legend: 'none' },
              },
            ],
          },
          options: { title: 'Net converges on gross', ...(legend !== undefined ? { legend } : {}) },
        },
      ],
    });

    expect(hasCode('series-unexplained', document())).toBe(true);
    expect(hasCode('scenario-unexplained', document())).toBe(true);
    // 'none' cannot hide keys no label names; the grid keeps its legend.
    expect(hasCode('series-unexplained', document('none'))).toBe(false);
    expect(hasCode('scenario-unexplained', document('none'))).toBe(false);
    const suggestion = runDocLints(document()).find((warning) => warning.code === 'series-unexplained');
    expect(suggestion?.suggest).toContain('grid options');

    for (const legend of ['top', { position: 'top' }]) {
      expect(hasCode('series-unexplained', document(legend))).toBe(false);
      expect(hasCode('scenario-unexplained', document(legend))).toBe(false);
    }

    const repeat: LintDocument = {
      charts: [
        {
          name: 'repeat',
          type: 'grid',
          data: {
            repeat: { dimension: 'region', values: ['EU'] },
            template: {
              type: 'column',
              data: { bySlice: { EU: panelData } },
            },
          },
          options: { title: 'Shared regional explanation', legend: 'top' },
        },
      ],
    };
    expect(hasCode('series-unexplained', repeat)).toBe(false);
    expect(hasCode('scenario-unexplained', repeat)).toBe(false);
  });

  it('series-unexplained flags a bare reference marker but leaves scenario-coded references to scenario-unexplained', () => {
    const bareRef = {
      categories: [{ id: 'q1' }],
      series: [
        { id: 'act', label: 'Actual', values: [10] },
        { id: 'ref', label: 'Target', role: 'reference', values: [12] },
      ],
    };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data: bareRef })] })).toBe(true);
    const scenarioRef = {
      categories: [{ id: 'q1' }],
      series: [
        { id: 'act', label: 'Actual', values: [10] },
        { id: 'ref', label: 'Plan', role: 'reference', scenario: 'PL', values: [12] },
      ],
    };
    expect(hasCode('series-unexplained', { charts: [chart({ type: 'column', data: scenarioRef })] })).toBe(false);
    expect(hasCode('scenario-unexplained', { charts: [chart({ type: 'column', data: scenarioRef })] })).toBe(true);
  });

  it('does not describe a selected palette as inapplicable on semantic panels', () => {
    const tablePanel = (palette?: string) => ({
      id: 'detail',
      type: 'table',
      data: {},
      options: palette === undefined ? {} : { palette },
    });
    const document = (panelPalette?: string): LintDocument => ({
      charts: [{
        name: 'exhibit',
        type: 'grid',
        data: { panels: [tablePanel(panelPalette)] },
        options: { title: 'Detail uses semantic table encodings', palette: 'atlantic' },
      }],
    });

    expect(runDocLints(document())).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'palette-inapplicable' })]),
    );
    expect(runDocLints(document('atlantic'))).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'palette-inapplicable' })]),
    );
  });
});

describe('ruleset and CLI integration', () => {
  // Warn once when dashed or dotted strokes can make actuals look like a forecast. Stacked areas draw fills.
  it('draws dashed and dotted actuals with one warning that names the series', () => {
    const spec = cliTriggerChart('dash-on-actual-data');
    const result = render({ spec, return: ['svg'] });
    const body = result.body as { svg: string; warnings: { code: string; severity: string; message: string }[] };
    expect(result.exit).toBe(0);
    expect(body.svg.match(/<path[^>]*data-id="mark:line:b:0"[^>]*>/)?.[0]).toContain('stroke-dasharray=');
    expect(body.svg.match(/<path[^>]*data-id="mark:line:c:0"[^>]*>/)?.[0]).toContain('stroke-dasharray=');
    const warnings = body.warnings.filter(warning => warning.code === 'dash-on-actual-data');
    expect(warnings).toMatchObject([{ severity: 'warn', message: expect.stringContaining("'b', 'c'") }]);
    expect(warnings[0]!.message).not.toMatch(/'(forecast|plan|cell-forecast|cell-plan|benchmark)'/);
    for (const options of [
      { variant: 'stacked-area' },
      { variant: 'stacked100-area' },
      { valueAxis: { percent: true } },
    ]) {
      const area = render({ spec: { ...spec, options: { ...spec.options, ...options } } });
      expect(area.exit).toBe(0);
      expect((area.body as typeof body).warnings.map(warning => warning.code), JSON.stringify(options)).not.toContain('dash-on-actual-data');
    }
  });

  // A combo refused a dashed line on actual data, while the line chart drew it with this warning.
  it('draws a dashed combo line or area edge on actual data with one warning, and ignores the stroke of a column', () => {
    const spec = {
      type: 'combo',
      data: {
        categories: ['Jan', 'Feb', 'Mar'],
        series: [
          { id: 'sales', label: 'Sales', kind: 'column', values: [10, 12, 14], lineStyle: 'dashed' },
          { id: 'trend', label: 'Trend', kind: 'line', values: [9, 11, 15], lineStyle: 'dashed' },
          { id: 'band', label: 'Band', kind: 'area', values: [5, 6, 7], lineStyle: 'dotted' },
          { id: 'forecast', label: 'Forecast', kind: 'line', values: [10, 12, 16], lineStyle: 'dashed', scenario: 'FC' },
        ],
      },
      options: { title: 'Sales rise' },
    };
    const result = render({ spec, return: ['svg'] });
    const body = result.body as { ok: boolean; svg: string; warnings: { code: string; message: string }[] };
    expect(result.exit).toBe(0);
    expect(body.ok).toBe(true);
    expect(body.svg.match(/<path[^>]*data-id="mark:line:trend"[^>]*>/)?.[0]).toContain('stroke-dasharray=');
    const warnings = body.warnings.filter(warning => warning.code === 'dash-on-actual-data');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain("'trend', 'band'");
    expect(warnings[0]!.message).not.toMatch(/'(sales|forecast)'/);
  });

  // A dashed reference series in a combo stayed solid without a word.
  it('says that a combo reference ignores its lineStyle, unless the reference marks are dashed anyway', () => {
    const codes = (referenceStyle?: string) => (render({ spec: { type: 'combo',
      data: { categories: ['Jan', 'Feb'], series: [{ id: 'sales', values: [10, 12] }, { id: 'plan', role: 'reference', kind: 'line', values: [9, 11], lineStyle: 'dashed' }] },
      options: { referenceStyle } } }).body as { warnings: { code: string; path?: string }[] }).warnings.filter(({ code }) => code === 'option-ignored').map(({ path }) => path);
    expect([codes(), codes('line')]).toEqual([['/data/series/1/lineStyle'], []]);
  });

  it('render emits all typed lint codes in JSON and keeps exit code zero', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardplot-lints-'));
    tempDirs.push(dir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const code of lintCodes) {
      const path = join(dir, `${code}.json`);
      writeFileSync(path, JSON.stringify({ version: 1, charts: [{ ...cliTriggerChart(code), name: code }] }));
      expect(main(['render', path]), code).toBe(0);
      const envelope = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as {
        ok: boolean;
        warnings: { code: string }[];
      };
      expect(envelope.ok, code).toBe(true);
      expect(envelope.warnings.map((warning) => warning.code), code).toContain(code);
    }
  });
});

const EXPECTED_FIXTURE_FINDINGS: Record<string, LintCode[]> = {
  // Input-only lints cannot see the axis-title keys. Render lints use their drawn geometry.
  'combo/revenue-units-dual-axis-anatomy': ['series-unexplained'],
  'combo/theme-dual-axis-anatomy': ['series-unexplained'],
  // Notation subtitles naming every scenario code
  // (e.g. " · AC vs FC") satisfy scenario-unexplained; 'Other'/'Others'
  // any-case satisfies the pie exception
  'funnel/sliver-segments': ['unlabeled-units'],
  'funnel/single-stage': ['missing-message-title', 'unlabeled-units'],
  // Host owns the visible heading; the reporting advice remains available.
  'line/era-event-markers': ['unlabeled-units'],
  // The host card owns the heading and the notes.
  // Cohort fixtures with partial names explicitly hide the legend.
  // Keep the unnamed-series warning as well as the overload advice.
  'line/cohort-curves': ['series-overload'],
  'line/cohort-curves-line-end': ['series-overload', 'series-unexplained'],
  'line/cohort-curves-gutter': ['series-overload', 'series-unexplained'],
  // Both codes are FALSE POSITIVES on a fan, recorded here rather than
  // silenced. Both lints read the DOC and
  // know nothing about `options.fan`, so they count band-bound series as
  // drawn lines (the lint trusts the
  // options, the renderer draws something else):
  //  · series-overload on fan-torture counts 9 "data series" where the layout
  //    draws ONE line and four washes; "show the top series" would delete the
  //    uncertainty that is the exhibit.
  //  · legend-redundant (info) says "the authored legend repeats series names
  //    requested by direct line labels". On a fan it does not: the bound
  //    series are never named on the page, and the extra legend keys are the
  //    BAND labels, which nothing else on the exhibit says.
  // A fan-aware fix belongs in the shared lint.
  'line/fan-retrospective': ['legend-redundant'],
  'line/fan-torture': ['series-overload', 'legend-redundant'],
  'line/revenue-forecast-fan': ['legend-redundant'],
  // A kpi card's label and figure are its message: no missing-message-title.
  'kpi/value-only': ['unlabeled-units'],
  'kpi/spark-nulls': ['unlabeled-units'],
  'kpi/mode-both': ['scenario-unexplained'],
  // The compact bullet, 120 x 28, is hosted inside someone else's card, and
  // that card carries the message.
  'bullet/compact-120': ['missing-message-title'],
  'pie/ten-tiny-slices': ['pie-too-many-slices'],
  'table/steering-monthly': ['scenario-unexplained'],
};

describe('all registered fixtures', () => {
  it('has zero unexpected lint findings across every registered chart type', () => {
    const findings: Record<string, LintCode[]> = {};
    for (const { type } of listCharts()) {
      for (const fixture of getFixtures(type)) {
        const codes = runDocLints({
          charts: [{
            name: fixture.id,
            type,
            data: fixture.data,
            options: fixture.options as Record<string, unknown> | undefined,
            annotations: fixture.annotations,
          }],
        }).map((warning) => warning.code);
        if (codes.length > 0) findings[`${type}/${fixture.id}`] = codes;
      }
    }
    expect(findings).toEqual(EXPECTED_FIXTURE_FINDINGS);
  });
});


describe('optional lint source paths', () => {
  it('keeps explicit panel indexes and escapes repeat slice keys in nested grids', () => {
    const leaf = cliTriggerChart('duplicate-category-labels');
    const doc: LintDocument = { charts: [{
      type: 'grid',
      data: { panels: [null, {
        id: "panel/'~", type: 'grid', data: {
          repeat: { values: [null, "slice/'~"] },
          template: { type: 'grid', data: { bySlice: {
            "slice/'~": { panels: [false, leaf] },
          } } },
        },
      }] },
    }] };
    const warnings = runDocLints(doc, true);
    expect(warnings.find((warning) => warning.code === 'duplicate-category-labels')?.path)
      .toBe("/charts/0/data/panels/1/data/template/data/bySlice/slice~1'~0/panels/1");
    expect(warnings.find((warning) => warning.code === 'missing-message-title')?.path).toBe('/charts/0');
    expect(warnings.map(({ path: _path, ...warning }) => warning)).toEqual(runDocLints(doc));
    expect(runDocLints(doc).every((warning) => !('path' in warning))).toBe(true);
    expect(runDocLints(doc, false)).toEqual(runDocLints(doc));
  });

  it('points repeat warnings at the authored slice data', () => {
    const doc: LintDocument = { charts: [{ type: 'grid', data: {
      repeat: { values: ['a/b~c'] },
      template: { type: 'line', data: { bySlice: { 'a/b~c': cliTriggerChart('duplicate-category-labels').data } } },
    } }] };
    expect(runDocLints(doc, true).find((warning) => warning.code === 'duplicate-category-labels')?.path)
      .toBe('/charts/0/data/template/data/bySlice/a~1b~0c');
  });
});

// The details of a cell folded into Others left the hover card with no word to the author.
describe('details-topn-omitted', () => {
  const data = {
    categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }],
    series: [{ id: 's', values: [{ number: 20 }, { number: 10, details: { deals: 5 } }, { number: 5 }] }],
  };
  const warning = (type: string, topN: unknown) => (render({ spec: { type, data, options: { topN } } }).body.warnings as { code: string; message: string }[])
    .find(({ code }) => code === 'details-topn-omitted');

  it('names the details butterfly folds into Others', () => {
    const series = [data.series[0]!, { id: 't', values: [1, 2, 3] }];
    const { warnings } = render({ spec: { type: 'butterfly', data: { ...data, series }, options: { a: 's', b: 't', topN: { n: 1, rest: true } } } }).body as { warnings: { code: string; message: string }[] };
    expect(warnings.find(({ code }) => code === 'details-topn-omitted')?.message).toContain('details of Beta were dropped (deals)');
  });

  for (const type of ['pie', 'bar', 'column', 'mekko']) it(`names the details ${type} folds into Others`, () => {
    expect(warning(type, { n: 1, rest: true })?.message).toContain('details of Beta were dropped (deals)');
    expect(warning(type, { n: 2, rest: true })).toBeUndefined();
  });
});
