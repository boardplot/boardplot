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
