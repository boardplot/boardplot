import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { layoutResolvedRequest, resolveChartRequest } from '../src/index';
import type { Geometry } from '../src/core/types/scene';

/** A grid that is laid out fewer times still names the sizes, keys and seats of the full search. */
type Extra = Record<string, unknown>;
const series = (values: (number | null)[], id = 's0', extra: Extra = {}) => ({ id, label: id, values, ...extra });
const panel = (id: string, type: string, rows: ReturnType<typeof series>[], options: Extra = {}, extra: Extra = {}, labels: string[] = []) =>
  ({ id, type, data: { categories: rows[0]!.values.map((_, i) => ({ id: `c${i}`, label: labels[i] ?? `c${i}` })), series: rows }, options, ...extra });
const draw = (panels: ReturnType<typeof panel>[], options: Extra) =>
  layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: { panels }, options } as never)) as Geometry;

describe('the unit line of a grid', () => {
  // A grid too small for its panels threw an error in place of its refusal.
  it('refuses a small tier grid with the size it needs', () => {
    const rows = (label: string) => [series([16.9, 45.4]), series([45.3, 23.7], 'pl', { role: 'reference', label })];
    expect(draw([
      panel('dabs', 'variance', rows('pl'), { variant: 'integrated', variance: { vs: 'pl' } }),
      panel('dabs2', 'variance', rows('pl'), { variant: 'absolute', variance: { vs: 'pl' } }),
      panel('col', 'column', rows('Plan')),
    ], {
      title: 'Every region grows in FY25, and the smallest regions grow the fastest of all',
      unit: 'pp', source: 'Illustrative', footnotes: ['One note about the data'], legend: 'right', size: { width: 507, height: 185 },
    }).refused).toBe(true);
  });

  // The key vanished under a unit line that the series names had made needless.
  it('keeps the key where the series names carry the unit', () => {
    const rows = [[320, 374, 325, 394], [408, 471, 381, 581], [217, 317, 319, 405], [120, 145, 149, 168]];
    const geo = draw(rows.map((values, i) => panel(`p${i}`, 'column', [
      series(values, 'rev', { label: 'Revenue in €' }), series(values.map((v) => v * 0.7), 'cost', { label: 'Cost in €' }),
    ], { title: `Region ${i + 1}`, variant: 'grouped' })), { sharedAxis: 'none', columns: 2, unit: '€', title: 'Every region grows', size: { width: 723, height: 324 } });
    const texts = geo.scene.flatMap((node) => node.t === 'text' && node.id.startsWith('frame:') ? node.lines : []);
    expect(texts).toEqual(expect.arrayContaining(['Revenue in €', 'Cost in €']));
    expect(texts).not.toContain('€');
  });

  // An empty band opened at the bottom of a grid with an open height.
  it('takes the height its panels need', () => {
    const cost = { label: 'Cost €m' };
    const margin = { label: 'Margin' };
    expect(draw([
      panel('p0', 'line', [series([100, null, 10, 1])], {}, {}, ['Enterprise accounts', 'Mid-market']),
      panel('p1', 'line', [series([100, 100, 10, 100]), series([100, 100, 100, 100], 's1', cost), series([100, 100, 100, 100], 's2', margin)]),
      panel('p2', 'column', [series([100, 100, 10, 10], 's1', cost), series([100, 100, 100, 100], 's2', margin)]),
    ], { sharedAxis: 'category', unit: '€m', target: 'dashboard', size: { width: 440 } }).size.height).toBe(378);
  });

  // The refusal of a grid that is too low named another height.
  it('names the height a low grid needs', () => {
    const years = ['FY20', 'FY21', 'FY22', 'FY23', 'FY24', 'FY25', 'FY26', 'FY27'];
    const year = { categoryAxis: { title: 'Year' } };
    const geo = draw([
      panel('p0', 'column', [series([-239.9, -114.3, -99.7, -598.3, 440.2, -54.4, -296.9, 475.9])], { ...year, title: 'Umsatz in €m' }, { title: 'Central and Eastern Europe including Turkey' }),
      panel('p1', 'column', [series([0, -154.1, 354.7, -70.4, -345.8, 410.5, 511.6, 443.8])], { ...year, title: 'UK' }, { caption: 'Share of the total in the year' }, years),
      panel('p2', 'column', [series([469.9, 361.2, 30.8, 3.4, 0, 266, -328, 425.1])], { ...year, title: 'India' }, { title: 'Nordics' }, years),
      panel('p3', 'column', [series([155.6, 389.2, 496.4, null, -54.7, 248.3, -280.8, 343.9])], { ...year, title: 'India' }, {}, years),
    ], { title: 'Revenue in $m grows', unit: '€', size: { width: 1100, height: 200 } });
    expect([geo.refused, geo.sizing!.minHeight]).toEqual([true, 910]);
  });
});

describe('rows of panels on one scale', () => {
  // A low plot drops the title of its category axis, so its room is not the same at every height.
  it('measures a category axis title at every height', () => {
    const title = { categoryAxis: { title: 'Year' } };
    const shown = { ...title, unit: 'k', valueAxis: { show: true } };
    expect(draw([
      panel('p0', 'column', [series([32e6, 10e6, 52e6])], { unit: 'k' }, { annotations: [{ kind: 'note', at: 'c0', text: 'New plant' }] }),
      panel('p1', 'column', [series([10e6, 37e6, 28e6])], { ...title, unit: 'k' }),
      panel('p2', 'column', [series([10e6, 10e6, 1e5])], shown, { caption: 'Share of the total in the year' }),
      panel('p3', 'column', [series([10e6, 10e6, 57e6])], shown),
      panel('p4', 'column', [series([10e6, 1e5, 1e6])], shown),
    ], { columns: 2, title: 'Every region grows', legend: 'bottom', size: { width: 410 } }).sizing!.fit).toBe('fill');
  });

  // The height search stopped 1 px short of the height at which the headings clear the plots.
  it('finds the height at which every heading clears its plot', () => {
    const weeks = ['W01', 'W02', 'W03', 'W04'];
    const one = (id: string, values: (number | null)[], options: Extra = {}, extra: Extra = {}, margin?: number[]) =>
      panel(id, 'column', [series(values, 's1', { label: 'Cost' }), ...(margin ? [series(margin, 's2', { label: 'Margin' })] : [])], options, extra, weeks);
    expect(draw([
      one('p0', [null, 52558.5, 31434.2, 31554.8]),
      one('p1', [36189, 21744.9, 52006.1, 22924.8], { title: 'Umsatz in €m' }, { title: 'North America' }),
      one('p2', [19719.3, 57685.6, 22357.7, 16025.4], { title: 'Middle East & Africa' }, { title: 'EU' }),
      one('p3', [26608.4, 53310.5, 58560.1, 11286.7]),
      one('p4', [2310, 13990.3, 37491.3, 59507.9]),
      one('p5', [55071.7, 38057.7, 48698, 39689.9], { title: 'Middle East & Africa' }, {}, [33800.5, 54918.8, 44260.8, 40992.3]),
      one('p6', [58843.5, 50339.1, 58941.8, 31259.2], { title: 'India' }, { caption: 'Share of the total in the year' }, [11332.5, 40030.1, 0, 58016.6]),
      one('p7', [20078.7, 17623.6, 50716.6, 10111.2]),
      one('p8', [48143.8, 58377, 23206.2, 32303.2], { title: 'EU' }, {}, [42525.7, 19291.7, 20269.7, 56278.5]),
    ], { columns: 4, unit: 'pp', size: { width: 325 } }).size.height).toBe(937);
  });
});
