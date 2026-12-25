import { interactionRecords } from '../src/core/a11y/records';
import type { BarTableData } from '../src/core/charts/bartable/types';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { getFixtures } from '../src/fixtures';
import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { getChart } from '../src/core/registry';
import type { ChartData } from '../src/core/types/data';
import type { Geometry } from '../src/core/types/scene';
import { noteTexts } from './helpers/notes';

type CompositionType = 'column' | 'bar' | 'line' | 'mekko';

const MIXED: ChartData = {
  categories: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
  series: [
    { id: 's1', label: 'S1', values: [60, 40] },
    { id: 's2', label: 'S2', values: [-20, 60] },
  ],
};

const COMPOSITION_OPTIONS: Record<CompositionType, Record<string, unknown>> = {
  column: { variant: 'stacked100' },
  bar: { variant: 'stacked100' },
  line: { variant: 'stacked100-area' },
  mekko: { variant: 'stacked100' },
};

function layoutComposition(
  type: CompositionType,
  data: ChartData,
  extra: Record<string, unknown> = {},
): Geometry {
  const definition = getChart(type)!;
  return requireGeometry(definition.layout(data, {
    ...definition.defaults,
    ...COMPOSITION_OPTIONS[type],
    ...extra,
  }));
}

function stateNodes(geometry: Geometry): Extract<Geometry['scene'][number], { t: 'text' }>[] {
  return geometry.scene.filter(
    (node): node is Extract<Geometry['scene'][number], { t: 'text' }> =>
      node.t === 'text' && node.part === 'nmMarker',
  );
}

function percentageValues(text: string): number[] {
  return [...text.matchAll(/([−-]?\d+(?:[.,]\d+)?)%/g)].map((match) =>
    Number(match[1]!.replace('−', '-').replace(',', '.')),
  );
}

function numericLeaves(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) return value.flatMap(numericLeaves);
  if (value && typeof value === 'object') return Object.values(value).flatMap(numericLeaves);
  return [];
}

function expectSharesInRange(geometry: Geometry, context: string): void {
  for (const label of geometry.labels.filter((candidate) => !candidate.hidden)) {
    for (const value of percentageValues(label.text)) {
      expect(value, `${context}: visible label '${label.id}' = ${label.text}`).toBeGreaterThanOrEqual(0);
      expect(value, `${context}: visible label '${label.id}' = ${label.text}`).toBeLessThanOrEqual(100);
    }
  }
  for (const node of geometry.scene) {
    const display = node.display?.value;
    if (typeof display !== 'string') continue;
    for (const value of percentageValues(display)) {
      expect(value, `${context}: visible mark '${node.id}' = ${display}`).toBeGreaterThanOrEqual(0);
      expect(value, `${context}: visible mark '${node.id}' = ${display}`).toBeLessThanOrEqual(100);
    }
  }
  const derived = geometry.derived as {
    percents?: unknown;
    shares?: unknown;
    endpoints?: Record<string, { value: number }>;
  };
  for (const [name, value] of [
    ['percents', derived.percents],
    ['shares', derived.shares],
  ] as const) {
    for (const share of numericLeaves(value)) {
      expect(share, `${context}: derived.${name}`).toBeGreaterThanOrEqual(0);
      expect(share, `${context}: derived.${name}`).toBeLessThanOrEqual(100);
    }
  }
  for (const endpoint of Object.values(derived.endpoints ?? {})) {
    expect(endpoint.value, `${context}: derived.endpoints`).toBeGreaterThanOrEqual(0);
    expect(endpoint.value, `${context}: derived.endpoints`).toBeLessThanOrEqual(100);
  }
}

function isComposition(type: CompositionType, options: Record<string, unknown>): boolean {
  if (type === 'column' || type === 'bar') return options.variant === 'stacked100';
  if (type === 'line') {
    const valueAxis = options.valueAxis as { percent?: boolean } | undefined;
    return options.variant === 'stacked100-area' || valueAxis?.percent === true;
  }
  return (options.variant ?? 'stacked100') === 'stacked100';
}

describe('composition warning taxonomy', () => {
  // Hiding optional values must leave a range chart's comparator named; only labels.valueLine hides that name.
  it('keeps the football-field comparator name when value labels are off', () => {
    const chart = getChart('bar')!;
    const data = { categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }],
      series: [{ id: 's', values: [{ number: 40, range: { low: 30, high: 50 } }, { number: 50, range: { low: 40, high: 60 } }] }] };
    const options = { variant: 'football-field', currentValue: { value: 42, label: 'Current price 42' }, size: { width: 900 } };
    const geometry = requireGeometry(chart.layout(data, { ...options, labels: false }));
    expect(geometry.labels.find(label => label.id === 'valueLine:currentValue')?.text).toBe('Current price 42');
    expect(geometry.labels.filter(label => label.kind === 'point' && !label.hidden)).toEqual([]);
    const hidden = requireGeometry(chart.layout(data, { ...options, labels: { valueLine: false } }));
    expect(hidden.labels.some(label => label.id === 'valueLine:currentValue')).toBe(false);
  });

  it('uses stacked100-mixed-signs with warn severity on all four surfaces', () => {
    const taxonomy = (['column', 'bar', 'line', 'mekko'] as const).map((type) => {
      const geometry = layoutComposition(type, MIXED, { labels: false });
      return geometry.warnings
        .filter((warning) => warning.code === 'stacked100-mixed-signs')
        .map(({ code, severity }) => ({ code, severity }));
    });

    expect(taxonomy).toEqual([
      [{ code: 'stacked100-mixed-signs', severity: 'warn' }],
      [{ code: 'stacked100-mixed-signs', severity: 'warn' }],
      [{ code: 'stacked100-mixed-signs', severity: 'warn' }],
      [{ code: 'stacked100-mixed-signs', severity: 'warn' }],
    ]);
  });

  it('escalates to error when every category is mixed-sign invalid', () => {
    const allInvalid: ChartData = {
      categories: [{ id: 'a', label: 'A' }],
      series: [
        { id: 'gain', label: 'Gain', values: [10] },
        { id: 'loss', label: 'Loss', values: [-2] },
      ],
    };
    for (const type of ['line', 'mekko'] as const) {
      const warning = layoutComposition(type, allInvalid).warnings.find(
        (candidate) => candidate.code === 'stacked100-mixed-signs',
      );
      expect(warning?.severity, type).toBe('error');
    }
  });
});

describe('line and mekko fail closed visibly', () => {
  // Missing Mekko columns must stay named as unavailable, and a negative total must not be described as zero.
  it('names missing Mekko columns and reports the real negative total', () => {
    const categories = ['North', 'Central', 'South'].map((label) => ({ id: label.toLowerCase(), label }));
    for (const variant of ['bar', 'stacked', 'stacked100']) {
      for (const widths of [undefined, [1, 2, 7], [1, 0, 7]]) {
        const geometry = layoutComposition('mekko', {
          categories,
          series: [
            { id: 'value', values: [12, null, 36] },
            ...(widths ? [{ id: 'size', role: 'reference' as const, values: widths }] : []),
          ],
        }, { variant, ...(widths ? { widthSeriesId: 'size' } : {}) });
        expect(noteTexts(geometry), `${variant}, widths ${widths}`).toContain('Not available: Central.');
        expect(geometry.derived).not.toHaveProperty('columnTotals.central');
        expect(geometry.labels.some((label) => label.id === 'category:central' && label.hidden === 'redundant')).toBe(false);
        if (widths?.[1] === 2 || (variant === 'bar' && widths === undefined)) {
          expect(geometry.labels.filter((label) => !label.hidden).map((label) => label.id)).toContain('category:central');
        }
      }
    }
    for (const shown of [false, true]) {
      const geometry = layoutComposition('mekko', {
        categories,
        series: [{ id: 'income', values: [12, -42, 6] }, { id: 'cost', values: [24, 12, 6] }],
      }, { variant: 'stacked', ...(shown ? { notes: { show: ['note', 'disclosure'] } } : {}) });
      expect(noteTexts(geometry)).toContain('Not drawn (negative total): Central −30.');
      const visible = geometry.scene.flatMap((node) => node.t === 'text' ? [node.lines.join(' ')] : []).join(' ');
      expect(visible).toContain('Not drawn (negative total): Central −30');
      expect(visible).not.toContain('total 0');
    }
  });

  // A bar mekko's heights are rates, so a folded Others column printed 12.5% and 18.9% as a false 31.4.
  it('folds bar mekko rates into their width-weighted mean', () => {
    const draw = (values: unknown[], widthSeriesId?: string) => {
      const request = resolveChartRequest({ type: 'mekko', data: {
        categories: ['a', 'b', 'c', 'd'].map((id) => ({ id })),
        series: [{ id: 'size', role: 'reference', values: [40, 90, 60, 20] }, { id: 'rate', values }],
      }, options: { variant: 'bar', topN: { n: 2, rest: true }, ...(widthSeriesId ? { widthSeriesId } : {}), size: { width: 960, height: 540 } } } as never);
      const geometry = requireGeometry(layoutResolvedRequest(request));
      const record = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find((r) => r.target.owner?.categoryId === 'others')!;
      return { geometry, record, total: geometry.labels.find((label) => label.id === 'total:others')?.text };
    };
    const rates = [{ pct: 10 }, { pct: 3 }, { pct: 6 }, { pct: 20 }];
    const weighted = draw(rates, 'size');
    expect(weighted.total).toBe('13%');
    expect(weighted.record.value.unit).toBe('%');
    expect(weighted.record.value.raw).toBeCloseTo(40 / 3);
    expect(draw([10, 3, 6, 20], 'size').record.value.raw).toBeCloseTo(40 / 3);
    // Without a width series the columns are equal, and plain heights stay amounts.
    expect(draw(rates).record.value.raw).toBe(13);
    expect(draw([10, 3, 6, 20]).record.value.raw).toBe(26);
    // A stacked column without a width series is as wide as its sum: a fold keeps the summed width.
    const stacked = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'mekko', data: {
      categories: ['a', 'b', 'c'].map((id) => ({ id })),
      series: [{ id: 's1', values: [{ pct: 80 }, { pct: 20 }, { pct: 10 }] }, { id: 's2', values: [{ pct: 20 }, { pct: 80 }, { pct: 90 }] }],
    }, options: { variant: 'stacked', topN: { n: 1, rest: true }, size: { width: 960, height: 540 } } } as never)));
    expect(stacked.derived).toMatchObject({ columnTotals: { others: 200 } });
  });

  // A bar mekko given two data series kept the first and dropped the second from the picture, so the totals read as one cost block.
  it('draws every data series of a one-bar mekko as stacked columns and warns', () => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'mekko', data: {
      categories: ['a', 'b'].map((id) => ({ id })),
      series: [{ id: 'labor', values: [34, 40] }, { id: 'material', values: [30, 34] }],
    }, options: { variant: 'bar', size: { width: 960, height: 540 } } } as never)));
    expect(geometry.derived).toMatchObject({ columnTotals: { a: 64, b: 74 } });
    expect(geometry.warnings.map((warning) => warning.code)).toContain('bar-mekko-extra-series');
  });

  // Stacking several series in a bar mekko switched its widths to category totals, so a column whose parts add to zero drew at width 0.
  it('keeps a stacked bar mekko at equal column widths', () => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'mekko', data: {
      categories: ['a', 'b'].map((id) => ({ id })),
      series: [{ id: 'up', values: [10, 20] }, { id: 'down', values: [-10, 5] }],
    }, options: { variant: 'bar', size: { width: 960, height: 540 } } } as never)));
    const widths = geometry.derived as unknown as { widths: Record<string, number> };
    expect(widths.widths.a).toBeGreaterThan(0);
    expect(widths.widths.a).toBeCloseTo(widths.widths.b!);
  });

  // The interaction records read a stacked bar mekko as a single series, so segments were 100% of their column and the Others segment of the second series had no value.
  it('reads every series of a stacked bar mekko, also in the Others column', () => {
    const request = resolveChartRequest({ type: 'mekko', data: {
      categories: ['a', 'b', 'c'].map((id) => ({ id })),
      series: [{ id: 'labor', values: [30, 20, 10] }, { id: 'material', values: [10, 20, 30] }],
    }, options: { variant: 'bar', topN: { n: 1, rest: true }, size: { width: 960, height: 540 } } } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
    const at = (categoryId: string, seriesId: string) => records.find((r) => r.target.owner?.categoryId === categoryId && r.target.owner?.seriesId === seriesId)!;
    expect(at('a', 'labor').share?.percent.raw).toBeCloseTo(75);
    expect(at('others', 'material').value.raw).toBe(50);
    expect(at('others', 'material').share?.percent.raw).toBeCloseTo(62.5);
  });

  // A several-series bar mekko with a width series folded Others by summing per-unit values, so Others read 62 where the width-weighted mean is 32.29.
  it('folds a several-series bar mekko with a width series as a width-weighted mean', () => {
    const request = resolveChartRequest({ type: 'mekko', data: {
      categories: ['a', 'b', 'c'].map((id) => ({ id })),
      series: [
        { id: 'units', role: 'reference', values: [240, 120, 90] },
        { id: 'labor', values: [34, 40, 22] },
        { id: 'material', values: [30, 34, 22] },
      ],
    }, options: { variant: 'bar', widthSeriesId: 'units', topN: { n: 1, rest: true }, size: { width: 960, height: 540 } } } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
    const others = (seriesId: string) => records.find((r) => r.target.owner?.categoryId === 'others' && r.target.owner?.seriesId === seriesId)!;
    expect(others('labor').value.raw).toBeCloseTo((40 * 120 + 22 * 90) / 210);
    expect(others('material').value.raw).toBeCloseTo((34 * 120 + 22 * 90) / 210);
    expect(geometry.derived).toMatchObject({ columnTotals: { others: expect.closeTo((40 * 120 + 22 * 90) / 210 + (34 * 120 + 22 * 90) / 210, 6) } });
  });

  // Mekko Others must convert percent cells to amounts and keep the present width values when one width is missing.
  it('pools equivalent Mekko amounts, percents and fractions through their category bases', () => {
    const bases = [5000, 1000, 100];
    const amounts = [[2500, 200, 80], [2500, 800, 20]];
    const draw = (kind: 'amount' | 'percent' | 'fraction', missing = false) => {
      const data = {
        categories: ['large', 'medium', 'small'].map((id, i) => ({ id, ...(kind === 'amount' ? {} : { total100: bases[i] }) })),
        series: amounts.map((values, si) => ({ id: `s${si}`, ...(kind === 'fraction' ? { valueKind: 'fraction' } : {}), values: values.map((v, ci) => missing && si === 0 && ci === 1 ? null : kind === 'amount' ? v : kind === 'percent' ? { pct: v / bases[ci]! * 100 } : v / bases[ci]!) })),
      };
      const request = resolveChartRequest({ type: 'mekko', data, options: { topN: { n: 1, rest: true }, size: { width: 960, height: 540 } } } as never);
      const geometry = requireGeometry(layoutResolvedRequest(request));
      const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).filter((r) => r.target.owner?.categoryId === 'others');
      return { geometry, records };
    };
    const absolute = draw('amount');
    expect(absolute.geometry.derived).toMatchObject({ columnTotals: { large: 5000, others: 1100 } });
    // Shares keep their full value until the format applies: 280/1100 and 820/1100.
    const othersShares = (absolute.geometry.derived as { shares: Record<string, Record<string, number>> }).shares.others!;
    expect(othersShares.s0).toBeCloseTo(25.4545454545, 9);
    expect(othersShares.s1).toBeCloseTo(74.5454545454, 9);
    for (const kind of ['percent', 'fraction'] as const) {
      const { geometry: g, records } = draw(kind);
      expect(g.derived).toEqual(absolute.geometry.derived);
      expect(g.marks).toEqual(absolute.geometry.marks);
      expect(records.map((r) => ({ value: r.value, share: r.share }))).toEqual(absolute.records.map((r) => ({ value: r.value, share: r.share })));
      expect(records.find((r) => r.target.owner?.seriesId === 's0')?.value.raw).toBe(280);
      const incomplete = draw(kind, true);
      expect(incomplete.geometry.warnings.some((w) => w.code === 'incomplete-composition')).toBe(true);
      expect(incomplete.records.every((r) => r.share?.percent.raw === null)).toBe(true);
    }

    for (const missingData of [false, true]) {
      const geometry = layoutComposition('mekko', {
        categories: ['big', 'm1', 'm2', 'm3'].map((id) => ({ id })),
        series: [
          { id: 'a', values: [50, 40, missingData ? null : 20, 30] },
          { id: 'b', values: [50, 60, 50, 70] },
          { id: 'w', values: [1000, 100, null, 100] },
        ],
      }, { widthSeriesId: 'w', topN: { n: 1, rest: true }, size: { width: 800, height: 500 } });
      const segments = geometry.scene.filter((n) => n.part === 'segment' && n.owner.categoryId === 'others' && n.id.startsWith('mark:'));
      expect(geometry.derived).toMatchObject({
        widths: { others: expect.closeTo(geometry.plot.w / 6, 2) },
        columnTotals: { others: missingData ? 180 : 270 },
        shares: { others: missingData ? { b: 100 } : { a: expect.closeTo(100 / 3, 9), b: expect.closeTo(200 / 3, 9) } },
      });
      expect(segments.map((n) => n.owner.seriesId).sort()).toEqual(missingData ? ['b'] : ['a', 'b']);
      for (const segment of segments) expect(segment).toMatchObject({ t: 'rect', rect: { w: expect.closeTo(geometry.plot.w / 6, 2) } });
      expect(geometry.warnings.some((w) => w.code === 'zero-weight-column')).toBe(false);
      expect(geometry.warnings.some((w) => w.code === 'incomplete-composition')).toBe(missingData);
    }
  });

  // The unit stood on the first total, also over a narrow column: the long text found no seat and every second total went with it.
  it('puts the unit of the mekko totals on the first column with room for it', () => {
    const geometry = layoutComposition('mekko', {
      categories: [{ id: 'narrow' }, { id: 'mid' }, { id: 'wide' }, { id: 'widest' }],
      series: [{ id: 'a', unit: 'USD bn', values: [0.4, 1.8, 4.2, 6.1] }, { id: 'b', unit: 'USD bn', values: [1.5, 4.7, 5.5, 7.8] }],
    }, { size: { width: 720 } });
    expect(geometry.labels.flatMap((label) => (label.kind === 'total' && !label.hidden ? [label.text] : [])).sort()).toEqual(['1.9', '13.9', '6.5 USD bn', '9.7']);
  });

  // One tail column without room for its total took the totals of all columns with it.
  it('keeps the totals of the wide percent mekko columns beside a narrow tail', () => {
    const geometry = layoutComposition('mekko', {
      categories: ['us', 'de', 'fr', 'es', 'be', 'at', 'pt', 'ie'].map((id) => ({ id })),
      series: [{ id: 'a', values: [2400, 420, 140, 60, 24, 18, 12, 9] }, { id: 'b', values: [2200, 480, 180, 70, 36, 24, 18, 11] }],
    }, { size: { width: 720 } });
    expect(geometry.labels.flatMap((label) => (label.kind === 'total' && !label.hidden ? [label.text] : []))).toEqual(expect.arrayContaining(['4,600', '900', '320']));
  });

  // Belgium's total stood without a name under the leader of Austria, and read as Austria's.
  it('prints no total of an unnamed percent mekko column beside the leaders of its neighbours', () => {
    const geometry = layoutComposition('mekko', {
      categories: ['United States', 'Germany', 'France', 'Spain', 'Belgium', 'Austria', 'Portugal', 'Ireland'].map((id) => ({ id })),
      series: [{ id: 'a', values: [2400, 420, 140, 60, 24, 18, 12, 9] }, { id: 'b', values: [1300, 300, 110, 40, 20, 14, 10, 7] }, { id: 'c', values: [900, 180, 70, 30, 16, 10, 8, 4] }],
    }, { size: { width: 720 } });
    const shown = (kind: string) => geometry.labels.flatMap((label) => (label.kind === kind && !label.hidden ? [label.owner.categoryId!] : []));
    expect(shown('category')).toContain('Austria');
    expect(shown('total').filter((id) => !shown('category').includes(id))).toEqual([]);
    expect(shown('total')).toEqual(expect.arrayContaining(['United States', 'Germany', 'France']));
  });

  // More totals of the wide columns cost the narrow last column its total, and a comparison the seat of its label.
  it('adds totals on a percent mekko only where the last total and the label of a comparison keep their seats', () => {
    const shown = (names: string[], values: number[][], options: Record<string, unknown>) => layoutComposition('mekko', {
      categories: names.map((id) => ({ id })), series: values.map((row, i) => ({ id: `s${i}`, values: row })),
    }, options).labels.flatMap((label) => (label.hidden ? [] : [label.text]));
    const five = ['United States', 'Germany', 'France', 'Spain', 'Belgium'];
    expect(shown(five, [[2400, 420, 140, 60, 24], [2200, 480, 180, 70, 36]], { size: { width: 480 } })).toEqual(expect.arrayContaining(['60', '320', '900', '4,600']));
    expect(shown([...five, 'Austria', 'Portugal', 'Ireland', 'Greece', 'Denmark'], [[52, 87, 160, 199, 238, 237, 276, 336, 404, 417], [57, 103, 176, 177, 304, 322, 341, 475, 474, 520]], {
      size: { width: 720 }, annotations: [{ kind: 'diff', id: 'd', from: { categoryId: 'United States' }, to: { categoryId: 'Denmark' } }],
    })).toEqual(expect.arrayContaining(['190', '937', '+760%']));
  });

  // Names too long for their columns went missing without a warning, the widest column's first.
  it('names every percent mekko column over the heads, and warns about a bar mekko name without room', () => {
    const names = (geometry: Geometry) => geometry.labels.flatMap((label) => (label.kind === 'category' && !label.hidden ? [label.owner.categoryId] : []));
    const named = (labels: string[]) => labels.map((label, i) => ({ id: `c${i}`, label }));
    const percent = layoutComposition('mekko', {
      categories: named(['Industrial automation and robotics', 'Consumer electronics and wearables', 'Healthcare diagnostics and laboratories', 'Logistics, warehousing and delivery', 'Energy equipment and grid services']),
      series: [{ id: 'a', values: [42, 30, 18, 16, 9] }, { id: 'b', values: [50, 45, 24, 23, 14] }],
    }, { size: { width: 480 } });
    expect(names(percent)).toHaveLength(5);

    const bar = layoutComposition('mekko', {
      categories: named(['United States', 'Germany', 'France', 'Spain', 'Belgium', 'Austria', 'Portugal', 'Ireland']),
      series: [{ id: 'margin', values: [12, 9, 9, 8, 14, 6, 11, 5] }, { id: 'width', role: 'reference', values: [2400, 420, 340, 260, 124, 118, 82, 69] }],
    }, { variant: 'bar', widthSeriesId: 'width', size: { width: 720 } });
    expect(names(bar)).toHaveLength(6);
    expect(bar.warnings.map((warning) => warning.code)).toContain('label-hidden');

    // On a fixed height the chart takes smaller type before it leaves a name out.
    const { data, options } = getFixtures('mekko').find((fixture) => fixture.id === 'dense-10-columns')!;
    expect(names(requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'mekko', data, options: { ...options, size: { width: 720, height: 320 } } } as never)) as never))).toHaveLength(10);
  });

  // Names under a stacked mekko took one long line where two short ones fit, so the card and its columns shrank and lost numbers.
  it('keeps the segment numbers of a stacked mekko on a phone card', () => {
    const geometry = layoutComposition('mekko', {
      categories: ['Industrial automation and robotics', 'Consumer electronics', 'Healthcare diagnostics', 'Logistics and warehousing', 'Energy equipment'].map((label, i) => ({ id: `c${i}`, label })),
      series: [{ id: 'a', label: 'Leader', values: [496, 371, 265, 212, 100] }, { id: 'b', label: 'Challenger', values: [321, 284, 199, 125, 72] }, { id: 'c', label: 'Others', values: [241, 188, 115, 92, 44] }],
    }, { title: 'Market map by segment', variant: 'stacked', size: { width: 340 } });
    expect(geometry.labels.filter((label) => label.kind === 'segment' && !label.hidden).map((label) => label.text)).toContain('115');
  });

  // Where not every name finds a seat, a name that one tier of names holds gave way to a wider column's.
  it('keeps the names that one tier over a percent mekko holds before it adds more', () => {
    const geometry = layoutComposition('mekko', {
      categories: ['United States', 'Germany', 'France', 'Spain', 'Belgium', 'Austria', 'Portugal', 'Ireland', 'Greece', 'Denmark'].map((id) => ({ id })),
      series: [{ id: 'a', values: [361, 268, 82, 41, 24, 23, 12, 10, 6, 6] }, { id: 'b', values: [618, 298, 102, 59, 38, 27, 18, 10, 10, 6] }],
    }, { size: { width: 960 } });
    expect(geometry.labels.flatMap((label) => (label.kind === 'category' && !label.hidden ? [label.text] : []))).toEqual(expect.arrayContaining(['Belgium', 'Ireland']));
  });

  // A column whose amounts cancel (0.1 + 0.2 - 0.3) must total exactly 0, not a 5.55e-17 residue that prints as a bound.
  it('cleans a Mekko column total at the size of its terms', () => {
    const geometry = layoutComposition('mekko', {
      categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      series: [
        { id: 's1', label: 'S1', values: [0.1, 5] },
        { id: 's2', label: 'S2', values: [0.2, 5] },
        { id: 's3', label: 'S3', values: [-0.3, 5] },
      ],
    }, { variant: 'stacked' });
    expect((geometry.derived as { columnTotals: Record<string, number> }).columnTotals.a).toBe(0);
  });

  it('suppresses the invalid stacked100-area category and leaves one claimed n.m. trace', () => {
    const geometry = layoutComposition('line', MIXED, { valueLabels: 'all' }) as Geometry & {
      marks: { series: { points: { categoryId: string }[] }[] };
    };

    expect(stateNodes(geometry).map((node) => [node.owner.categoryId, node.lines])).toEqual([
      ['a', ['n.m.']],
    ]);
    expect(
      geometry.marks.series.flatMap((series) => series.points).some((point) => point.categoryId === 'a'),
    ).toBe(false);
    expect(
      geometry.labels.some(
        (label) => label.owner.categoryId === 'a' && percentageValues(label.text).length > 0,
      ),
    ).toBe(false);
    expectSharesInRange(geometry, 'line mixed repro');
  });

  it('suppresses the invalid percent-mekko column, total, and derived shares', () => {
    const geometry = layoutComposition('mekko', MIXED) as Geometry & {
      marks: { columns: { categoryId: string; segments: unknown[] }[] };
      derived: { shares: Record<string, Record<string, number>> };
    };

    expect(stateNodes(geometry).map((node) => [node.owner.categoryId, node.lines])).toEqual([
      ['a', ['n.m.']],
    ]);
    expect(geometry.marks.columns.find((column) => column.categoryId === 'a')?.segments).toEqual([]);
    expect(geometry.labels.some((label) => label.id === 'total:a')).toBe(false);
    expect(geometry.derived.shares.a).toEqual({ s1: 0, s2: 0 });
    expectSharesInRange(geometry, 'mekko mixed repro');
  });

  it('marks all-zero categories n/a instead of presenting a composition', () => {
    const zero: ChartData = {
      categories: [
        { id: 'ok', label: 'OK' },
        { id: 'zero', label: 'Zero' },
      ],
      series: [
        { id: 's1', label: 'S1', values: [60, 0] },
        { id: 's2', label: 'S2', values: [40, 0] },
      ],
    };
    for (const type of ['line', 'mekko'] as const) {
      const geometry = layoutComposition(type, zero, { labels: false });
      expect(geometry.warnings.map((warning) => warning.code), type).toContain(
        'percent-basis-nonpositive',
      );
      // A mekko column as wide as its zero total has no place for a glyph;
      // zero-weight-column says it is suppressed.
      expect(stateNodes(geometry).map((node) => [node.owner.categoryId, node.lines]), type).toEqual(
        type === 'mekko' ? [] : [['zero', ['n/a']]],
      );
      if (type === 'mekko') expect(geometry.warnings.map((warning) => warning.code)).toContain('zero-weight-column');
      expectSharesInRange(geometry, `${type} zero basis`);
    }
  });

  it('keeps positive direct-share cells valid and fails negative direct shares closed', () => {
    const positivePct: ChartData = {
      categories: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      series: [
        { id: 's1', label: 'S1', values: [{ pct: 40 }, { pct: 30 }] },
        { id: 's2', label: 'S2', values: [{ pct: 60 }, { pct: 70 }] },
      ],
    };
    const negativePct: ChartData = {
      categories: [{ id: 'a', label: 'A' }],
      series: [
        { id: 's1', label: 'S1', values: [{ pct: 120 }] },
        { id: 's2', label: 'S2', values: [{ pct: -20 }] },
      ],
    };

    for (const type of ['line', 'mekko'] as const) {
      const positive = layoutComposition(type, positivePct, { valueLabels: 'all' });
      expect(stateNodes(positive), `${type}: positive direct shares`).toEqual([]);
      expectSharesInRange(positive, `${type} positive direct shares`);

      const negative = layoutComposition(type, negativePct, { valueLabels: 'all' });
      expect(negative.warnings.map((warning) => warning.code), type).toContain(
        'stacked100-mixed-signs',
      );
      expect(stateNodes(negative).map((node) => node.lines), type).toEqual([['n.m.']]);
      expectSharesInRange(negative, `${type} negative direct shares`);
    }
  });
  // A 100% column stack of percent cells has no absolute basis; its segments printed no share at all.
  it('prints the share of each percent cell on a 100% column stack', () => {
    const shares: ChartData = {
      categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      series: [
        { id: 's1', label: 'S1', values: [{ pct: 40 }, { pct: 30 }] },
        { id: 's2', label: 'S2', values: [{ pct: 60 }, { pct: 70 }] },
      ],
    };
    const texts = layoutComposition('column', shares).scene
      .flatMap((node) => (node.t === 'text' ? [(node.lines ?? []).join(' ')] : []));
    for (const share of ['40%', '30%', '60%', '70%']) expect(texts).toContain(share);
  });
});

describe('composition share invariant', () => {
  it('holds for every registered composition fixture', () => {
    let checked = 0;
    for (const type of ['column', 'bar', 'line', 'mekko'] as const) {
      const definition = getChart(type)!;
      for (const fixture of getFixtures(definition.type)) {
        const options = {
          ...definition.defaults,
          ...(fixture.options ?? {}),
          ...(fixture.annotations ? { annotations: fixture.annotations } : {}),
        };
        if (!isComposition(type, options)) continue;
        expectSharesInRange(
          requireGeometry(definition.layout(fixture.data, options)),
          `${type}/${fixture.id}`,
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(12);
  });

});

describe('bartable part values', () => {
  // A part value with a thousands comma or a dollar sign was missing from its bar, while the smaller 800 beside it printed.
  it.each([['1,234', ['9,400', '800']], ['$1,234', ['$9,400', '$800']]])('prints every part of %s on one line', (format, texts) => {
    const geometry = requireGeometry(getChart('bartable')!.layout({
      categories: [{ id: 'n', label: 'North' }], series: [{ id: 'run', label: 'Run' }, { id: 'grow', label: 'Grow' }],
      panels: [{ id: 'a', label: 'Revenue', format, values: { run: [9400], grow: [800] } }],
    } as BarTableData, { size: { width: 900 } }));
    const parts = geometry.labels.filter((label) => label.id.startsWith('part:'));
    expect(parts.map((label) => label.lines[0]).sort()).toEqual([...texts].sort());
    expect(new Set(parts.map((label) => label.rect.y)).size).toBe(1);
  });
});

describe('bartable Total row', () => {
  // On a narrow table the rule under the Total broke into dashes around the figures above it.
  const narrow = (height?: number) => {
    const spec = getFixtures('bartable').find((fixture) => fixture.id === 'columns-reordered')!;
    return requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'bartable', data: spec.data, options: { ...spec.options, size: { width: 340, height } } } as never)));
  };
  it('closes a narrow table with one unbroken rule', () => {
    const geometry = narrow();
    expect(geometry.scene.filter((node) => node.part === 'tableTotalRule').map((node) => node.t)).toEqual(['line', 'line']);
  });
  // The Total row of a narrow table read "Total 245 84": nothing said which measure each figure belongs to.
  it('names the measure of each total on a narrow table, and still draws at the smallest height', () => {
    const lineOf = (geometry: ReturnType<typeof narrow>, id: string) => geometry.labels.find((label) => label.id === id);
    const open = narrow();
    for (const [id, name] of [['sales', 'Sales, $m'], ['margin', 'Gross margin, $m']]) {
      expect(lineOf(open, `total:name:${id}`)?.lines).toEqual([name]);
      expect(lineOf(open, `total:name:${id}`)?.rect.y).toBeCloseTo(lineOf(open, `total:${id}`)!.rect.y, 0);
    }
    const pinned = narrow(open.sizing!.measuredMinHeight);
    expect(lineOf(pinned, 'total:margin')?.lines).toEqual(['84']);
  });

  // Three panels stood as three unnamed lines per row, and two of the three key marks were the same.
  it('names each bar line of a narrow table with three panels', () => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'bartable', data: {
      categories: [{ id: 'n', label: 'North' }], series: [{ id: 's' }],
      panels: [['a', 'Revenue', 65], ['b', 'Orders', 13], ['c', 'Members', 33]].map(([id, label, value]) => ({ id, label, unit: 'k', values: { s: [value] } })),
    }, options: { size: { width: 320 } } } as never)));
    for (const [id, name] of [['a', 'Revenue, k'], ['b', 'Orders, k'], ['c', 'Members, k']]) {
      const line = geometry.labels.find((label) => label.id === `line:${id}:n`)!;
      const value = geometry.labels.find((label) => label.id === `end:${id}:n`)!;
      expect(line.lines).toEqual([name]);
      expect(line.rect.y + line.rect.h / 2).toBeCloseTo(value.rect.y + value.rect.h / 2, 1);
    }
  });

  // An explicit rounding policy must disclose when there is no share calculation that can use it.
  it('warns when rounding nearest has no share calculation', () => {
    const bartable = getChart('bartable')!;
    const data = {
      categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's' }],
      panels: [{ id: 'p', values: { s: [1, 1, 1] } }],
    };
    const geometry = requireGeometry(bartable.layout(data, { rounding: 'nearest', size: { width: 900 } }));
    expect(geometry.warnings).toContainEqual(expect.objectContaining({
      code: 'bartable-rounding-ignored', severity: 'warn',
      message: expect.stringContaining('rounding'), suggest: expect.stringContaining('cascade'),
    }));
    const cascade = requireGeometry(bartable.layout(data, { variant: 'cascade', rounding: 'nearest', size: { width: 900 } }));
    expect(cascade.warnings.some(warning => warning.code === 'bartable-rounding-ignored')).toBe(false);
  });

  it('sums the number column and the ranges, and leaves a panel with a missing part open', () => {
    const bartable = getChart('bartable')!;
    const fixture = getFixtures('bartable').find((entry) => entry.id === 'impact-two-panels')!;
    const text = (geometry: Geometry, id: string) => geometry.labels.find((label) => label.id === id)?.text;
    const full = requireGeometry(bartable.layout(fixture.data, { ...bartable.defaults, ...fixture.options }));
    expect([text(full, 'total:n'), text(full, 'total:abs')]).toEqual(['256', '458\u2013766']);
    const gap = structuredClone(fixture.data);
    gap.panels[0].values.run[2] = null;
    const open = requireGeometry(bartable.layout(gap, { ...bartable.defaults, ...fixture.options }));
    expect([text(open, 'total:abs'), open.warnings.some((warning) => warning.code === 'incomplete-composition')]).toEqual(['\u2013', true]);
    const one = structuredClone(fixture.data);
    one.panels[0].ends = one.panels[0].ends.map((end: unknown, r: number) => (r === 0 ? end : null));
    // With one range the Total must not add Software's 140 (597), which its row does not print.
    expect(text(requireGeometry(bartable.layout(one, { ...bartable.defaults, ...fixture.options })), 'total:abs')).toBe('567\u2013617');
  });

  // Percent, multiple and rate figures do not add, yet the Total printed 30.5% for margins of 12.5, 8 and 10.
  it('leaves the Total empty for a percent, multiple or rate figure unless the author asks for a sum', () => {
    const bartable = getChart('bartable')!;
    const totals = (data: unknown, options: Record<string, unknown> = {}) => {
      const geometry = requireGeometry(bartable.layout(data as BarTableData, { size: { width: 900 }, ...options }));
      return { text: geometry.labels.filter((label) => label.id.startsWith('total:') && label.id !== 'total:label').map((label) => `${label.id}=${label.text}`), warnings: geometry.warnings.map((warning) => warning.code) };
    };
    const base = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 's' }] };
    const panel = (extra: object) => ({ id: 'p', label: 'Margin', values: { s: [12.5, 8, 10] }, ...extra });
    const column = (extra: object) => ({ id: 'c', label: 'Multiple', values: [2, 3, 4], ...extra });
    const sum = { text: ['total:p=30.5'], warnings: [] };
    expect(totals({ ...base, panels: [panel({})] })).toEqual(sum);
    expect(totals({ ...base, panels: [panel({ unit: '%' })] })).toEqual({ text: [], warnings: [] });
    expect(totals({ ...base, panels: [panel({})] }, { format: '1.1%' })).toEqual({ text: [], warnings: [] });
    expect(totals({ ...base, panels: [panel({ format: '1.1x' })] })).toEqual({ text: [], warnings: [] });
    expect(totals({ ...base, panels: [panel({ unit: '%', aggregate: 'sum' })] })).toEqual({ text: ['total:p=30.5'], warnings: ['aggregate-non-additive'] });
    // A column in a plain number format still adds; a multiple does not.
    expect(totals({ ...base, panels: [panel({})], columns: [column({ format: '1.0' }), { ...column({ format: '1.0x' }), id: 'm' }] }).text).toEqual(['total:c=9.0', 'total:p=30.5']);
    // A cascade splits its panel total, so a percent format there keeps the sum.
    expect(totals({ ...base, series: [{ id: 's' }], panels: [panel({ format: '1.0%' })] }, { variant: 'cascade' }).text).toEqual(['total:p=30.5%']);
    // The defaulted empty Total of a '%' unit must not drop the combined-share readout the author asked for.
    const shares = getChart('bartable')!.layout({ ...base, panels: [panel({ unit: '%', values: { s: [50, 30, 20] } })] } as BarTableData, { size: { width: 900 }, combinedShare: { rows: ['a', 'b'] } });
    expect(noteTexts(requireGeometry(shares)).join(' ')).toContain('80 of 100');
  });

  it('gives every printed Total a record, an open Total included', () => {
    const fixture = getFixtures('bartable').find((entry) => entry.id === 'impact-two-panels')!;
    const totals = (data: BarTableData) => {
      const request = resolveChartRequest({ type: 'bartable', data, options: fixture.options });
      const geometry = requireGeometry(layoutResolvedRequest(request));
      return interactionRecords({ request, geometry, scope: request.scope, claims: [] })
        .filter((record) => record.categoryLabel === 'Total')
        .map((record) => [record.target.owner.colId, record.value.state, record.value.raw]);
    };
    const gap = structuredClone(fixture.data) as BarTableData;
    gap.panels[0]!.values.run![2] = null;
    // The Total row was drawn as text only: no mark, no record, no table row.
    expect([totals(fixture.data as BarTableData), totals(gap)]).toEqual([
      [['n', 'value', 256], ['abs', 'value', '458\u2013766']],
      [['n', 'value', 256], ['abs', 'missing', null]],
    ]);
  });

  // The Total row added its rows with plain float sums, so its hover printed "Low: $0.4580000000000001bn".
  it('cleans float residue from the Total row sums', () => {
    const fixture = getFixtures('bartable').find((entry) => entry.id === 'impact-two-panels')!;
    const scaled = (value: unknown): unknown => typeof value === 'number' ? value / 1000
      : Array.isArray(value) ? value.map(scaled)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === 'weight' ? entry : scaled(entry)])) : value;
    const data = { ...fixture.data, columns: scaled(fixture.data.columns), panels: scaled(fixture.data.panels) };
    const request = resolveChartRequest({ type: 'bartable', data, options: fixture.options } as never);
    const totals = interactionRecords({ request, geometry: requireGeometry(layoutResolvedRequest(request)), scope: request.scope, claims: [] })
      .filter((record) => record.categoryLabel === 'Total')
      .map((record) => [record.target.owner.colId, record.value.raw, ...(record.fields ?? []).map((field) => field.value.raw)]);
    // Default number rule: before "0.46–0.77".
    expect(totals).toEqual([['n', 0.256], ['abs', '0.458–0.766', 0.458, 0.766]]);
  });
});

// A pareto tail joined to the authored rest printed its sum as the authored value ("Other 1.4000000000000000", "43" for an authored 30).
describe('pareto joined remainder record', () => {
  // Zero-valued folded causes must keep their membership and derived marker on the authored rest.
  it('records zero-valued causes folded into an authored rest', () => {
    const data = { items: [{ id: 'a', value: 10 }, { id: 'b', value: 0 }, { id: 'c', value: 0 }, { id: 'o', value: 5, rest: true }] };
    for (const n of [1, 3]) {
      const request = resolveChartRequest({ type: 'pareto', data, options: { topN: { n } } } as never);
      const geometry = requireGeometry(layoutResolvedRequest(request));
      const records = interactionRecords({ request, geometry, scope: request.scope, claims: [] });
      const column = records.find(record => record.target.owner?.categoryId === 'o' && record.target.owner.seriesId === 'pareto:value')!;
      expect(column.value.raw).toBe(5);
      expect(column.value.derived).toBe(n === 1 ? 'number' : undefined);
      for (const record of records.filter(record => record.target.owner?.categoryId === 'o')) {
        expect(record.members).toEqual(n === 1 ? [{ categoryId: 'b' }, { categoryId: 'c' }] : undefined);
      }
    }
  });

  it('records the joined column as a sum with the folded members', () => {
    const request = resolveChartRequest({ type: 'pareto', data: { items: [{ id: 'a', value: 10 }, { id: 'b', value: 5 }, { id: 'c', value: 0.2 }, { id: 'd', value: 0.1 }, { id: 'o', label: 'Other', value: 1.1, rest: true }] }, options: { topN: { n: 2 } } } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const column = interactionRecords({ request, geometry, scope: request.scope, claims: [] }).find((record) => record.target.owner?.categoryId === 'o' && record.target.owner.seriesId === 'pareto:value')!;
    expect(column.value).toMatchObject({ raw: 1.4, derived: 'number' });
    expect(column.members).toEqual([{ categoryId: 'c' }, { categoryId: 'd' }]);
  });

  it('prints the bucket in the authored scale', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, value: 600 }));
    const request = resolveChartRequest({ type: 'pareto', data: { items }, options: { format: '1.2k', topN: { n: 2 } } } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request));
    expect(geometry.labels.find((label) => label.id === 'grandTotal:rest')?.text).toBe('1.8k');
  });
});

// The changelog promises totalScale: false brings back the column-capped axis; no golden draws it.
describe('pareto total scale', () => {
  it('scales the left axis to the total when concentrated, unless the author turns it off', () => {
    const data = { items: [{ id: 'a', value: 80 }, { id: 'b', value: 5 }, { id: 'c', value: 5 }, { id: 'd', value: 5 }, { id: 'e', value: 5 }] };
    const top = (options: Record<string, unknown>) => {
      const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'pareto', data, options } as never)));
      return Math.max(...geometry.axes.find((axis) => axis.axis === 'y')!.ticks.map((tick) => Number(tick.at)));
    };
    expect(top({})).toBe(100);
    expect(top({ totalScale: false })).toBe(80);
  });
});

// A 100% stack with one series printed "100%" on each segment, while its records held only the raw value and no share.
// A share is recorded exactly where one prints: a percent value axis alone prints none.
it('records the printed share of a one-series 100% stack', () => {
  const shares = (type: string, options: Record<string, unknown>) => {
    const request = resolveChartRequest({ type, data: { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 'print', values: [60, 28] }] },
      options: { size: { width: 960, height: 480 }, ...options } } as never);
    return interactionRecords({ request, geometry: requireGeometry(layoutResolvedRequest(request)), scope: request.scope, claims: [] })
      .map((record) => record.share?.percent.raw);
  };
  for (const [type, variant] of [['column', 'stacked100'], ['bar', 'stacked100'], ['line', 'stacked100-area']] as const) {
    expect(shares(type, { variant }), type).toEqual([100, 100]);
  }
  expect(shares('column', { variant: 'stacked', shareLabels: {}, labelDensity: 'full' })).toEqual([100, 100]);
  expect(shares('column', { variant: 'stacked', shareLabels: { only: ['b'] }, labelDensity: 'full' })).toEqual([undefined, 100]);
  expect(shares('bar', { variant: 'grouped', valueAxis: { percent: true } })).toEqual([undefined, undefined]);
  // A percent value axis makes a one-series column or line chart print 100% on each mark, but its records held no share.
  for (const type of ['column', 'line']) expect(shares(type, { valueAxis: { percent: true } }), type).toEqual([100, 100]);
});

// A bar took labels.point and labels.segment only as on or off: it printed its default number for every listed part and gave no warning.
it('prints the listed parts of a bar value on one line, as column does on its lines', () => {
  const printed = (type: string, variant: string, parts: string[], extra: Record<string, unknown> = {}, values: (number | null)[] = [110, 120]) => {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type, data: { categories: [{ id: 'n', label: 'North' }], series: [{ id: 'a', label: 'Core', values: [values[0]] }, { id: 'b', label: 'New', values: [values[1]] }] },
      options: { variant, labels: { [variant === 'grouped' ? 'point' : 'segment']: parts }, size: { width: 720, height: 360 }, ...extra } } as never)));
    return [geometry.labels.filter((label) => /^(point|segment):/.test(label.id) && !label.hidden).map((label) => label.lines.join(' ')).sort(),
      geometry.warnings.map((warning) => warning.code).filter((code) => /label-part|mixed-signs/.test(code))];
  };
  for (const [variant, parts, texts] of [
    ['grouped', ['series', 'absolute'], ['Core 110', 'New 120']],
    ['stacked', ['absolute', 'percent'], ['110 48%', '120 52%']],
    ['stacked', ['percent'], ['48%', '52%']],
    ['stacked100', ['category', 'absolute'], ['North 110', 'North 120']],
  ] as const) for (const type of ['bar', 'column']) expect(printed(type, variant, [...parts]), `${type} ${variant} ${parts}`).toEqual([texts, []]);
  expect(printed('bar', 'grouped', ['absolute', 'percent'])).toEqual([['110', '120'], ['label-part-unavailable']]);
  expect(printed('bar', 'stacked', ['absolute', 'percent'], {}, [110, -20])).toEqual([['110', '\u221220'], ['segment-share-mixed-signs']]);
  // Where the parts do not fit, the number still prints.
  expect(printed('bar', 'stacked', ['absolute', 'percent'], {}, [600, 30])[0]).toEqual(['30', '600 95%']);
  expect(printed('bar', 'stacked100', ['absolute', 'percent'], {}, [600, 40])[0]).toEqual(['6%', '600 94%']);
});

// Long slice names took the width of a phone card and left a circle of 20 px beside cut names.
it('keeps a readable circle beside long slice names on a phone card', () => {
  const g = requireGeometry(getChart('pie')!.layout({
    categories: ['Commercial excellence and pricing programme', 'Procurement savings across all direct categories', 'Footprint consolidation in Central Europe',
      'Digital self-service for small accounts', 'Working capital release from slow movers', 'Shared services and back-office automation'].map((label, i) => ({ id: `c${i}`, label })),
    series: [{ id: 's', values: [40, 22, 14, 10, 8, 6] }],
  } as never, { size: { width: 360 } } as never));
  const slice = g.scene.find((node) => node.id === 'mark:s:c0') as { d: string };
  expect(Number(/A([\d.]+)/.exec(slice.d)![1])).toBeGreaterThanOrEqual(36);
  expect(g.labels.filter((label) => label.title !== undefined || label.text.includes('…'))).toEqual([]);
});

// Names wrapped narrower on a phone card took the seat of a comparison that the wider columns left free, or grew the card beside a 20 px circle.
it('keeps the comparison of a pie with long slice names on a phone card', () => {
  const names = ['Commercial excellence and pricing programme', 'Procurement savings across all direct categories', 'Footprint consolidation in Central Europe', 'Digital self-service for small accounts',
    'Working capital release from slow movers', 'Shared services and back-office automation', 'Warranty cost reduction', 'Energy efficiency measures'];
  const pie = (values: number[], options: object) => requireGeometry(getChart('pie')!.layout({
    categories: names.slice(0, values.length).map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 's', values }],
  } as never, { size: { width: 340 }, ...options } as never));
  const texts = (g: Geometry) => g.labels.flatMap((label) => (label.kind === 'annotation' && !label.hidden ? [label.text] : []));
  const four = pie([989, 535, 208, 100], { doughnut: 0.6, annotations: [{ kind: 'diff', id: 'd', from: { categoryId: 'c3' }, to: { categoryId: 'c1' } }] });
  expect(texts(four)).toEqual(['+435%']);
  expect(Number(/A([\d.]+)/.exec((four.scene.find((node) => node.id === 'mark:s:c0') as { d: string }).d)![1])).toBeGreaterThan(28);
  expect(texts(pie([926, 540, 211, 97, 59, 41, 27, 21], { annotations: [{ kind: 'diff', id: 'd', from: { categoryId: 'c1' }, to: { categoryId: 'c0' }, mode: 'both' }] }))).toEqual(['+386 (+71%)']);
});
