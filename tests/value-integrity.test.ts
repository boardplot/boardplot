/**
 * A number the engine changed, or one that is incomplete, says so on the
 * chart itself, since its engine note does not print by default.
 */
import { describe, expect, it } from 'vitest';
import { getFixtures } from '../src/fixtures';
import { resolveTable } from '../src/core/charts/table';
import { getChart } from '../src/core/registry';
import type { Fixture } from '../src/core/registry';
import type { TableData } from '../src/core/types/table';
import { renderGolden } from './golden/render';
import { saysToDate } from '../src/core/partialPeriod';
import { render } from '../src/cli/render';
import { measure } from '../src/index';
import { boxGap } from '../src/core/geometry';
import { defaultMeasurer } from '../src/core/text';

const texts = (type: string, data: unknown, options: Record<string, unknown>): string[] => {
  const svg = renderGolden(getChart(type)! as never, { id: 'probe', data, options } as Fixture, 'authored').output;
  return [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
};

describe('value integrity on the chart', () => {
  // A styled KPI eyebrow must keep a metric's authored case, including names such as eTest and YoY.
  it('keeps authored metric names under the house eyebrow style', () => {
    const fixture = getFixtures('kpi').find((item) => item.id === 'house-eyebrow')!;
    const data = { ...(fixture.data as object), label: 'eTest YoY' };
    expect(texts('kpi', data, fixture.options as Record<string, unknown>)).toContain('eTest YoY');
  });

  // A data id named like an Object.prototype member read ID-keyed records through the prototype: wrong numbers
  // ('n.m.', '+n/a'), dropped labels, a lost table cell, or a refusal with a wrong cause.
  it('draws data ids named __proto__ or constructor like any other id', () => {
    const rename = (value: unknown, from: string, to: string): unknown => Array.isArray(value) ? value.map((item) => rename(item, from, to))
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key === from ? to : key, rename(item, from, to)]))
      : value === from ? to : value;
    const cases = [
      ['waterfall', 'ebit-bridge', 'fy21'], ['pareto', 'defect-causes', 'misprint'], ['pie', 'doughnut-device-revenue', 'mobile'],
      ['funnel', 'lead-funnel', 'leads'], ['bullet', 'four-band-neutral-ladder', 'coverage'], ['box', 'cycle-time-by-team', 'platform'],
      ['table', 'steering-monthly', 'actual'], ['dimswitch', 'statement-plain', 'orders'],
    ];
    for (const [type, fixtureId, dataId] of cases) {
      const fixture = getFixtures(type!).find((item) => item.id === fixtureId)!;
      // The control renames the id to a name of the same length, so both draw at the same text widths.
      const drawn = (to: string) => texts(type!, rename(fixture.data, dataId!, to), rename(fixture.options ?? {}, dataId!, to) as Record<string, unknown>)
        .map((text) => text.split(to).join(dataId!)).sort();
      for (const [name, control] of [['__proto__', '__qroto__'], ['constructor', 'constructer']]) {
        expect(drawn(name!), `${type} ${name}`).toEqual(drawn(control!));
      }
    }
  });

  // A restating total that equals the sum of the siblings it can see read as complete when one sibling is missing.
  it('a total that equals a partial sibling sum prints marked partial, with or without disclosures', () => {
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', format: '0' }],
      rows: [{ id: 'a', cells: { v: 10 } }, { id: 'b', cells: {} }, { id: 'total', role: 'total', cells: { v: 10 } }],
    };
    for (const options of [{}, { notes: { show: ['note', 'disclosure'] as const } }]) {
      const total = resolveTable(data, options as never).table.rows.find((row) => row.id === 'total')!;
      expect(total.cells.v!.displayed).toBe('10 (partial)');
    }
  });

  // A series rebase100 could not index was left out with nothing on the chart saying so.
  it('a series left out by rebase100 is named in the key, unless its disclosure prints', () => {
    const data = {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }, { id: 'q3', label: 'Q3' }],
      series: [{ id: 'a', label: 'Alpha', values: [null, 12, 13] }, { id: 'b', label: 'Beta', values: [20, 21, 22] }],
    };
    const options = { variant: 'stacked-area', rebase100: true };
    expect(texts('line', data, options)).toContain('Alpha not shown: missing base at Q1');
    expect(texts('line', data, { ...options, notes: { show: ['note', 'disclosure'] } }).filter((text) => text.startsWith('Alpha not shown'))).toEqual(['Alpha not shown: missing base at Q1.']);
  });

  // A plain line with no index base was left out with only a warning.
  it('a plain line series left out by rebase100 is named in the key', () => {
    const data = {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }, { id: 'q3', label: 'Q3' }],
      series: [{ id: 'a', label: 'Alpha', values: [0, 12, 13] }, { id: 'b', label: 'Beta', values: [20, 21, 22] }],
    };
    expect(texts('line', data, { rebase100: true })).toContain('Alpha not shown: zero or negative base at Q1');
  });

  // A negative base made rebase100 divide by it, so a series from -50 to 80 drew 100, -120, -140, -160 with no warning.
  it('a series with a negative rebase100 base is left out, never flipped', () => {
    const data = {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }, { id: 'q3', label: 'Q3' }],
      series: [{ id: 'a', label: 'Alpha', values: [-50, 60, 80] }, { id: 'b', label: 'Beta', values: [20, 21, 22] }],
    };
    expect(texts('line', data, { rebase100: true })).toContain('Alpha not shown: zero or negative base at Q1');
  });

  // At the compact plot floor the series' own filled key entry came back as if it were drawn.
  it('compact mode keeps the left-out series key entry, never a filled one', () => {
    const data = {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }, { id: 'q3', label: 'Q3' }],
      series: [{ id: 'a', label: 'Alpha', values: [null, 12, 13] }, { id: 'b', label: 'Beta', values: [20, 21, 22] }],
    };
    const shown = texts('line', data, { variant: 'stacked-area', rebase100: true, mode: 'compact', legend: 'top', size: { width: 320, height: 180 } });
    expect(shown).not.toContain('Alpha');
    expect(shown).toContain('Alpha not shown: missing base at Q1');
  });

  // A column too thin to draw had a note but no key entry: one rule (the drawn width) names both.
  it('a mekko column too thin to draw is named in the key', () => {
    const data = {
      categories: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }, { id: 't', label: 'Tiny' }],
      series: [{ id: 'a', label: 'A', values: [600, 500, 0.0001] }, { id: 'b', label: 'B', values: [400, 500, 0.0001] }],
    };
    expect(texts('mekko', data, {})).toContain('Not drawn (total 0 or too thin): Tiny');
  });

  // A point with no x or y was dropped with only a warning.
  it('scatter names points with no x or y in the key', () => {
    const data = { points: [{ id: 'p', label: 'P', x: 1, y: 2 }, { id: 'q', label: 'Q', x: 3, y: 4 }, { id: 'g', label: 'Ghost', x: 5, y: null }] };
    expect(texts('scatter', data, {})).toContain('1 point with no x or y not drawn: Ghost');
  });

  // A bar row for a running period drew hatched with no word, where a column says "to date".
  it('a bar chart running period says "to date" on its value', () => {
    const data = { categories: [{ id: 'w1', label: 'W1' }, { id: 'w2', label: 'W2' }, { id: 'w3', label: 'W3', partial: true }], series: [{ id: 's', label: 'Orders', values: [3, 4, 2] }] };
    expect(texts('bar', data, {})).toEqual(expect.arrayContaining(['W3', '2', 'to date']));
  });

  // A negative stage drawn at zero printed "0", a value the data does not hold.
  it('a funnel stage drawn at zero prints its true value', () => {
    const data = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], series: [{ id: 's', label: 'Deals', values: [100, 40, -5] }] };
    expect(texts('funnel', data, {})).toContain('−5');
  });

  // An unkeyed running period read as a full one, and a label that already said so got the words twice.
  it('a running period without a key says "to date" once, on a line under its axis name', () => {
    const series = [{ id: 's', label: 'Orders', values: [3, 4, 2] }];
    const cats = (last: string) => [{ id: 'w1', label: 'W1' }, { id: 'w2', label: 'W2' }, { id: 'w3', label: last, partial: true }];
    const shown = texts('line', { categories: cats('W3'), series }, {});
    expect(shown).toContain('W3');
    expect(shown).toContain('to date');
    const already = texts('line', { categories: cats('W3 to date'), series }, {});
    expect(already).toContain('W3 to date');
    expect(already.filter((text) => /to date/i.test(text))).toHaveLength(1);
  });

  // A two-line partial-period label thinned the whole axis: the second line must cost no name.
  it('the "to date" line drops no axis name the row draws without it', () => {
    const categories = Array.from({ length: 13 }, (_, i) => ({ id: `w${i + 27}`, label: `W${i + 27}` }));
    const series = [{ id: 's', label: 'Orders', values: categories.map((_, i) => 10 + i) }];
    const names = (partial: boolean) => texts('column', { categories: categories.map((c, i) => (partial && i === 12 ? { ...c, partial: true } : c)), series }, { size: { width: 480 } })
      .filter((text) => /^W\d+$/.test(text));
    expect(names(true)).toEqual(names(false));
  });

  // Mixed-case and English words under another locale already say it: a second cue repeated them.
  it('saysToDate reads any case and the English words under any locale', () => {
    expect(saysToDate('Sep To Date', 'to date')).toBe(true);
    expect(saysToDate('Sep to date', 'bis heute')).toBe(true);
    expect(saysToDate('Sep MTD', 'to date')).toBe(true);
    expect(saysToDate('Sep', 'bis heute')).toBe(false);
  });

  // A centered funnel printed "0%" cumulative beside a stage whose data value is negative.
  it('a funnel stage drawn at zero has no cumulative conversion', () => {
    const data = { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], series: [{ id: 's', label: 'Deals', values: [100, 40, -5] }] };
    const shown = texts('funnel', data, { variant: 'centered', totalCvr: 'column' });
    expect(shown).toContain('40%');
    expect(shown).not.toContain('0%');
  });

  // A bn-scale total restating a partial sum differs from it by float noise, not by a real gap.
  it('a bn-scale total that restates a partial sum prints marked partial', () => {
    const data: TableData = {
      columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'v', kind: 'value', format: '0' }],
      rows: [{ id: 'a', cells: { v: 1234567890.12 } }, { id: 'b', cells: { v: 9876543210.98 } }, { id: 'c', cells: {} }, { id: 'total', role: 'total', cells: { v: 11111111101.1 } }],
    };
    const total = resolveTable(data, {} as never).table.rows.find((row) => row.id === 'total')!;
    expect(total.cells.v!.displayed).toMatch(/\(partial\)$/);
  });

  // "n.m. (+9)" in a percent chart read as +9 %, while it is an absolute change in the measure's unit.
  it('a suppressed percent change prints its absolute change with its unit', () => {
    const data = {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }],
      series: [{ id: 'ac', label: 'AC', values: [14, 7] }, { id: 'py', label: 'PY', role: 'reference', scenario: 'PY', values: [10, 0] }],
    };
    expect(texts('variance', data, { variant: 'relative', variance: { of: 'ac', vs: 'py' }, unit: '€k' })).toContain('n.m. (+€7k)');
    // The relative chart's own unit '%' names the change, not the measure: the absolute change prints bare.
    expect(texts('variance', data, { variant: 'relative', variance: { of: 'ac', vs: 'py' }, unit: '%' })).toContain('n.m. (+7)');
  });

  // Four quarters without a positive base printed "n.m. (+$12k)" over each other at 480 px.
  it('keeps neighbouring n.m. marks apart and prints every absolute change', () => {
    const data = {
      categories: Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, label: `Q${i % 4 + 1} ${24 + Math.floor(i / 4)}` })),
      series: [{ id: 'ac', values: [12, 18, 24, 31, 40, 47, 55, 61] }, { id: 'py', role: 'reference', scenario: 'PY', values: [0, 0, 0, 0, 12, 18, 24, 31] }],
    };
    for (const width of [340, 480, 640]) {
      const geometry = getChart('variance')!.layout(data, { variant: 'relative', variance: { vs: 'py' }, unit: '$k', size: { width } } as any) as any;
      const marks = geometry.scene.filter((node: any) => node.part === 'nmMarker').map((node: any) => {
        const size = node.lines.map((line: string) => defaultMeasurer(line, node.font));
        const w = Math.max(...size.map((line: any) => line.width));
        return { text: node.lines.join(' '), x: node.x - w / 2, y: node.y, w, h: size.reduce((sum: number, line: any) => sum + line.height, 0) };
      });
      expect(marks.map((mark: any) => mark.text)).toEqual(['n.m. (+$12k)', 'n.m. (+$18k)', 'n.m. (+$24k)', 'n.m. (+$31k)']);
      marks.forEach((a: any, i: number) => marks.slice(i + 1).forEach((b: any) => expect(boxGap(a, b), `${width}: ${a.text} ${b.text}`).toBeGreaterThan(0)));
    }
  });

  // A crowded metric stack used to hide its tallest column when the week fell between the retained values.
  it('keeps the tallest column value in a crowded metric stack', () => {
    const categories = Array.from({ length: 60 }, (_, i) => ({
      id: `W${String(i + 1).padStart(2, '0')}`, label: `W${i + 1}`,
    }));
    const values = categories.map((_, i) => i === 6 ? 34456 : i === 5 ? 33472 : 18000 + i * 130);
    const data = {
      categories,
      measures: [
        { id: 'units', label: 'Units', values },
        { id: 'orders', label: 'Orders', values: values.map(value => Math.round(value * 0.03)) },
      ],
      panels: [
        { id: 'counts', type: 'column', title: 'Units', unit: 'units', measure: { sum: ['units'] }, readout: 'change' },
        { id: 'rate', type: 'line', title: 'Rate', unit: '%', measure: { numerator: ['orders'], denominator: 'units' }, readout: 'change' },
      ],
      windows: { grain: 'week', base: { from: 'W01', to: 'W04', label: 'Base' }, compare: { from: 'W55', to: 'W58', label: 'Compare' } },
    };
    const result = measure({ type: 'grid', data, options: {
      stack: {}, sharedAxis: 'category', size: { width: 1440 }, labelDensity: 'full',
    } } as never);
    const peak = result.geometry?.labels.find(label => label.id === 'counts:value:W07' && !label.hidden);
    expect(peak?.text).toBe('34,456');
  });

  // A metric stack neighbour that gives its seat to the tallest column stays out of the hidden-label note.
  it('omits the displaced metric stack value like other skipped columns', () => {
    const categories = Array.from({ length: 30 }, (_, i) => ({
      id: `W${String(i + 1).padStart(2, '0')}`, label: `W${i + 1}`,
    }));
    const values = categories.map((_, i) => i === 5 ? 34000 : i === 6 ? 34500 : i === 7 ? 28500 : 12000 + i % 5 * 800);
    const data = {
      categories,
      measures: [
        { id: 'orders', label: 'Orders', values },
        { id: 'completed', label: 'Completed', values: values.map((value, i) => Math.round(value * (0.12 + i % 6 * 0.01))) },
      ],
      panels: [
        { id: 'orders', type: 'column', title: 'Weekly orders', unit: 'orders', measure: { sum: ['orders'] }, readout: 'change' },
        { id: 'rate', type: 'line', title: 'Completion rate', unit: '%', measure: { numerator: ['completed'], denominator: 'orders' }, readout: 'change' },
      ],
      windows: { base: { from: 'W01', to: 'W04', label: 'Base' }, compare: { from: 'W27', to: 'W30', label: 'Latest' } },
    };
    const { geometry } = measure({ type: 'grid', data, options: {
      stack: {}, sharedAxis: 'category', labelDensity: 'full', title: 'Weekly totals', size: { width: 1000 },
    } } as never);
    expect(geometry?.labels.find(label => label.id === 'orders:value:W07' && !label.hidden)?.text).toBe('34,500');
    expect(geometry?.labels.find(label => label.id === 'orders:value:W06')).toBeUndefined();
  });

  // With footnotes off no value carries a marker, so a numbered engine state note pointed at nothing.
  it('metric stack: footnotes off leaves no numbered engine note without its mark', () => {
    const definition = getChart('grid')!;
    const fixture = getFixtures('grid').find((f) => f.id === 'metric-stack-steps')!;
    const data = structuredClone(fixture.data) as { states?: { partial?: { footnote?: string }; maturing?: { footnote?: string } } };
    delete data.states?.partial?.footnote;
    delete data.states?.maturing?.footnote;
    const options = { ...definition.defaults, ...fixture.options, footnotes: false, notes: { show: ['note', 'disclosure'] } };
    const geometry = definition.layout(definition.normalize!(data), options as never) as { frame?: { noteList?: { text: string; ref?: number }[] } };
    expect(geometry.frame?.noteList?.filter((note) => note.ref !== undefined) ?? []).toEqual([]);
  });

  // Percent cells printed "70" on bar, dot and funnel and bare ticks on a line axis, so a share read as a count.
  it('percent cells keep their percent sign on value labels and value axis ticks', () => {
    const data = { categories: [{ id: 'B' }, { id: 'A' }], series: [{ id: 'v', values: [{ pct: 30 }, { pct: 70 }] }] };
    for (const type of ['bar', 'dot', 'funnel', 'line']) expect(texts(type, data, {}), type).toContain('70%');
    expect(texts('line', data, {})).toContain('50%');
    expect(texts('bar', data, { format: '0.0' })).toContain('70.0');
  });

  // A percent mekko of authored shares printed a total of 0 over each column, since shares alone carry no amount.
  it('mekko shares without an amount print no column total', () => {
    const data = { categories: [{ id: 'B' }, { id: 'A' }], series: [{ id: 'v', values: [{ pct: 30 }, { pct: 70 }] }, { id: 'w', values: [{ pct: 70 }, { pct: 30 }] }] };
    const printed = texts('mekko', data, {});
    expect(printed).toContain('70%');
    expect(printed).not.toContain('0');
  });

  // A whole-number format printed the column totals 0.4 and 0.2 as a false 0 over their columns.
  // A mekko column total under a whole-number format printed decimals its example does not show (0.4 under '1,234').
  // A stacked column on a phone card printed its totals as 10.1k where the full width prints 10,080.
  it('a stacked column total prints its full text at every width, and one with no room goes to the note with it', () => {
    const data = { categories: Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `M${i + 1}` })),
      series: [{ id: 'a', label: 'New', values: Array.from({ length: 12 }, (_, i) => 1200 + i * 431) }, { id: 'b', label: 'Kept', values: Array.from({ length: 12 }, (_, i) => 800 + i * 377) }] };
    const totals = (width: number) => measure({ type: 'column', data, options: { variant: 'stacked', size: { width } } } as never).geometry!.labels
      .filter((label) => label.id.startsWith('grandTotal:'));
    const wide = new Map(totals(960).map((label) => [label.id, label.text]));
    expect(wide.get('grandTotal:m10')).toBe('10,080');
    for (const width of [400, 320]) {
      const narrow = totals(width);
      expect(narrow.filter((label) => !label.hidden).length).toBeGreaterThan(0);
      for (const label of narrow) {
        expect(label.text).toBe(wide.get(label.id));
        if (label.hidden) expect(label.noteText).toContain(wide.get(label.id));
      }
    }
  });

  it('a mekko column total prints in the decimals of its authored format', () => {
    const data = { categories: [{ id: 'A' }, { id: 'B' }], series: [{ id: 'v', values: [0.28, 0.14] }, { id: 'w', values: [0.12, 0.06] }] };
    const printed = texts('mekko', data, { format: '1,234' });
    expect(printed).not.toEqual(expect.arrayContaining(['0.4']));
    expect(printed).not.toEqual(expect.arrayContaining(['0.2']));
    // A total the format can show keeps the authored digits.
    expect(texts('mekko', { ...data, series: [{ id: 'v', values: [1200.4, 14] }] }, { format: '1,234' })).toContain('1,200');
  });

  // A few narrow bar-mekko columns made the value row go all, alternate, then none, so a slide with twelve columns printed no value at all.
  it('a bar mekko keeps the value of every column that has a seat', () => {
    const widths = [58.5, 20.57, 9.951, 6.47, 8.079, 47.97, 27.21, 10.79, 72.21, 10.48, 86.2, 21.05];
    const margins = [12.7, 14.9, 9.72, 14.6, -2.2, 0.377, 14.3, 1.11, 0.879, 13.1, 9.46, 2.73];
    const data = {
      categories: widths.map((_, i) => ({ id: `c${i}`, label: `Segment ${i + 1}` })),
      series: [{ id: 'w', role: 'reference', values: widths }, { id: 'm', values: margins.map((pct) => ({ pct })) }],
    };
    const printed = new Set(texts('mekko', data, { variant: 'bar', widthSeriesId: 'w', unit: '%', size: { width: 888, height: 396 } }));
    // Default number rule: before "13%", "15%", "14%", "9%", "3%".
    expect(['12.7%', '14.9%', '14.3%', '9.5%', '2.7%'].filter((v) => printed.has(v)).length).toBeGreaterThanOrEqual(4);
  });

  // A centered funnel and a bar Rest built from percent cells still printed bare numbers ("70", "30") after the main paths kept their '%'.
  it('a centered funnel and a bar Rest of percent cells keep their percent sign', () => {
    const data = { categories: [{ id: 'B' }, { id: 'A' }], series: [{ id: 'v', values: [{ pct: 30 }, { pct: 70 }] }] };
    expect(texts('funnel', data, { variant: 'centered' })).toContain('70%');
    const three = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], series: [{ id: 'v', values: [{ pct: 70 }, { pct: 20 }, { pct: 10 }] }] };
    expect(texts('bar', three, { topN: { n: 1 } })).toContain('30%');
  });

  // The value axis ticks of column, bar and dot charts of percent cells read as counts, with no '%'.
  it('a value axis of percent cells prints percent ticks; an authored format keeps winning', () => {
    const ticks = (type: string, values: unknown[], options: Record<string, unknown>): string[] => {
      const svg = renderGolden(getChart(type)! as never, { id: 'probe', data: { categories: [{ id: 'B' }, { id: 'A' }], series: [{ id: 'v', values }] }, options: { valueAxis: { show: true }, ...options } } as Fixture, 'authored').output;
      return [...svg.matchAll(/<text[^>]*data-id="axis:[xy]:tick:[^"]*"[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
    };
    const pct = [{ pct: 30 }, { pct: 70 }];
    expect(ticks('column', pct, {})).toContain('20%');
    expect(ticks('bar', pct, {})).toContain('20%');
    expect(ticks('dot', pct, {})).toContain('40%');
    expect(ticks('dot', [{ pct: 1.5 }, { pct: 2.5 }], { locale: { decimal: ',', thousands: '.' } })).toContain('1,6%');
    expect(ticks('column', pct, { format: '0.0' })).toEqual(['0', '20', '40', '60', '80']);
    expect(ticks('column', [30, 70], {})).toEqual(['0', '20', '40', '60', '80']);
  });
});

// An inside actual label wider than its variance column read across the neighbouring columns.
it('keeps variance actual labels within their own column or reports their omission', () => {
  const data = {
    categories: Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, label: `C${i}` })),
    series: [{ id: 'ac', label: 'AC', values: Array.from({ length: 12 }, (_, i) => 10000 + i * 123) },
      { id: 'py', role: 'reference' as const, scenario: 'PY' as const, values: Array.from({ length: 12 }, () => 9000) }],
  };
  const geometry = getChart('variance')!.layout(data, {
    variant: 'integrated', variance: { of: 'ac', vs: 'py' }, format: '1,000', size: { width: 480 },
  }) as any;
  for (const label of geometry.labels.filter((label: any) => label.kind === 'total' && !label.hidden)) {
    const bar = geometry.marks.bars.find((bar: any) => bar.categoryId === label.owner.categoryId);
    expect(label.rect.x).toBeGreaterThanOrEqual(bar.rect.x);
    expect(label.rect.x + label.rect.w).toBeLessThanOrEqual(bar.rect.x + bar.rect.w);
  }
  // A missing seat must use the existing omission warning.
  expect(geometry.warnings.map((warning: any) => warning.code)).toContain('label-hidden');
});

// The largest variance sat in a valley between taller columns: both seats over its cap were blocked, and it lost
// its value while smaller variances kept theirs.
it('labels the largest integrated variance when smaller ones keep their labels', () => {
  const actual = [25.08, 25.84, 28.19, 30.78, 30.7, 34.36, 35.23, 33.29, 32.01, 29.62, 29.31, 30.37, 33.64, 32.08, 34.02, 33.79, 35.62, 34.52, 36.14, 36.62, 38.86, 39.96, 44.46, 43.21];
  const plan = [22.54, 27.99, 27.22, 29.82, 36.46, 31.24, 35.08, 29.59, 26.9, 29.47, 29.28, 34.64, 39.88, 31.23, 33.88, 38.69, 40.31, 28.98, 30.62, 39.26, 46.27, 32.04, 40.42, 48.86];
  const geometry = getChart('variance')!.layout({
    categories: actual.map((_, i) => ({ id: `m${i}`, label: `M${i + 1}` })),
    series: [{ id: 'ac', label: 'Actual', values: actual }, { id: 'pl', role: 'reference' as const, scenario: 'PL' as const, values: plan }],
  }, { variant: 'integrated', variance: { of: 'ac', vs: 'pl' }, target: 'dashboard', size: { width: 480 } }) as any;
  const points = geometry.labels.filter((label: any) => label.kind === 'point');
  expect(points.some((label: any) => !label.hidden)).toBe(true);
  // M22: actual 39.96 against plan 32.04, the largest variance of the chart.
  expect(points.find((label: any) => label.owner.categoryId === 'm21').hidden).toBeUndefined();
});

// Two years of monthly variances with a spike each December were refused at 720 px: 'Jan 24' beside the zero line met the December column.
it('names the months of a two-year variance chart in one row under the plot', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const year = [-3, -4, -3, 4, 3, 2, 1, 2, -2, -1, -5, 31];
  const deltas = [...year, ...year];
  const data = { categories: deltas.map((_, i) => ({ id: `m${i}`, label: `${months[i % 12]} ${23 + Math.floor(i / 12)}` })),
    series: [{ id: 'ac', values: deltas.map((d) => 100 + d) }, { id: 'py', role: 'reference', scenario: 'PY', values: deltas.map(() => 100) }] };
  for (const variant of ['absolute', 'relative']) for (const width of [560, 720, 960]) {
    const geometry = getChart('variance')!.layout(data, { variant, variance: { vs: 'py' }, title: 'Revenue', size: { width } } as any) as any;
    expect(geometry.refused, `${variant} ${width}`).toBeUndefined();
    const names = geometry.labels.filter((label: any) => label.kind === 'category' && label.hidden !== 'redundant');
    expect(names.every((label: any) => label.hidden === undefined), `${variant} ${width}`).toBe(true);
    expect(names.some((label: any) => label.text === 'Jan 24'), `${variant} ${width}`).toBe(true);
    if (width < 960) expect(new Set(names.map((label: any) => label.rect.y)).size, `${variant} ${width}`).toBe(1);
  }
});

// At a narrow height the lifted seats of the two larger variances ran into the key, so +22.6 and -17.2 lost
// their values while +8.1 kept its own.
it('gives a larger integrated variance a value row over the key instead of dropping it', () => {
  const names = ['North region (coastal)', 'Recurring revenue, enterprise', 'Other operating expenses', 'Interest and similar expenses',
    'Purchased goods and services', 'Western region and harbour', 'Pension provisions, home', 'Research and development expenses',
    'Other operating income', 'Logistics services abroad', 'Maintenance and repairs', 'Eastern region'];
  const geometry = getChart('variance')!.layout({
    categories: names.map((label, i) => ({ id: `c${i}`, label })),
    series: [
      { id: 'ac', label: 'Maintenance', values: [178, 173.7, 182.1, 193.8, 204.9, 223.9, 243.9, 224.9, null, 195.7, null, 172.6] },
      { id: 'py', label: 'Prior year', role: 'reference' as const, scenario: 'PY' as const, values: [145.6, 190.1, 165.5, 215.2, 245.5, 201.3, 221, 242.1, null, 168.3, null, 164.5] },
    ],
  }, { title: 'Actual against reference', subtitle: { measure: 'Actual against reference', period: 'FY26' }, unit: 'EUR m',
    variant: 'integrated', variance: { of: 'ac', vs: 'py' }, target: 'slide', size: { width: 576, height: 528 } } as any) as any;
  const drawn = (id: string) => geometry.labels.find((label: any) => label.kind === 'point' && label.owner.categoryId === id).hidden === undefined;
  expect(drawn('c11')).toBe(true); // +8.1
  expect(drawn('c5')).toBe(true); // +22.6
  expect(drawn('c7')).toBe(true); // -17.2
});

// A last value with a key of names could take a shifted seat two rows away from its point.
it('keeps last line values next to their own point', () => {
  const geometry = getChart('line')!.layout({
    categories: ['a', 'b', 'c'].map(id => ({ id })),
    series: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, label: `Series ${i}`,
      values: [20 + i * 10, 50 + i * 10, { number: 100 + i, label: '${value}' }] })),
  }, { seriesLabels: 'key', size: { width: 680 } }) as any;
  for (const label of geometry.labels.filter((label: any) => label.kind === 'point' && !label.hidden)) {
    const point = geometry.marks.series.find((series: any) => series.seriesId === label.owner.seriesId).points.at(-1);
    const gap = Math.max(label.rect.y - point.y, point.y - label.rect.y - label.rect.h, 0);
    expect(gap, label.id).toBeLessThanOrEqual(label.rect.h);
  }
});

// Authored end names and an authored key must both draw, with a repair for their repeated names.
it('keeps authored stacked-area end names and key and offers a repair for the repeat', () => {
  const data = { categories: ['a', 'b', 'c'].map(id => ({ id })), series: [
    { id: 'a', label: 'Alpha', values: [30, 40, 50] }, { id: 'b', label: 'Beta', values: [20, 30, 40] },
  ] };
  const options = { variant: 'stacked-area', seriesLabels: 'end', legend: 'top', size: { width: 960 } };
  const geometry = getChart('line')!.layout(data, options) as any;
  expect(geometry.scene.filter((node: any) => node.part === 'legendLabel').map((node: any) => node.lines.join(' '))).toEqual(['Alpha', 'Beta']);
  expect(geometry.labels.filter((label: any) => label.kind === 'series' && !label.hidden).map((label: any) => label.text)).toEqual(['Alpha', 'Beta']);
  const shown = texts('line', data, options);
  expect(shown).toContain('50');
  expect(shown).toContain('40');
  const body = render({ spec: { type: 'line', data, options }, return: ['svg'] }).body as { warnings: { code: string; message: string; fix?: unknown[] }[] };
  const repeats = body.warnings.filter(warning => warning.code === 'legend-redundant');
  expect(repeats).toHaveLength(1);
  expect(repeats[0]!.message).toContain('options.legend');
  expect(repeats[0]!.message).toContain('options.seriesLabels');
  expect(repeats[0]!.fix).toEqual([{ op: 'remove', path: '/options/legend' }]);
  const repaired = getChart('line')!.layout(data, { ...options, legend: undefined }) as any;
  expect(repaired.legend).toBeUndefined();
});

// Automatic step numbers sorted by id while the steps drew in source order, so Review left of Deliver printed 2 and 1.
it('numbers linear-process steps in drawn order, with and without order', () => {
  const step = (id: string, order?: number) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id, ...(order === undefined ? {} : { order }) });
  for (const nodes of [[step('review'), step('deliver')], [step('review'), step('deliver', 10), step('archive')]]) {
    const geometry = getChart('diagram')!.layout({ nodes }, { variant: 'linear-process', size: { width: 800, height: 350 } }) as any;
    const badges = geometry.labels.filter((label: any) => label.id.startsWith('badge-label:')).sort((a: any, b: any) => a.rect.x - b.rect.x);
    expect(badges.map((label: any) => label.text)).toEqual(nodes.map((_, index) => String(index + 1)));
  }
});

// Layout stored round2 of a value or difference and the format rounded that again: a gap of 0.003 read as "on target", 2.3456 printed +2.4, -1.25 printed -1.2.
it('a derived value reaches the format unrounded', () => {
  const layout = (type: string, data: unknown, options: Record<string, unknown>) => getChart(type)!.layout(data as never, options as never) as any;
  const bullet = layout('bullet', { rows: [{ id: 'a', label: 'A', value: 0.012, target: 0.015 }, { id: 'b', label: 'B', value: 12.3456, target: 10 }] }, { format: '0.123' });
  expect(bullet.derived.deltaVsTarget).toEqual({ a: -0.003, b: 2.3456 });
  expect(texts('bullet', { rows: [{ id: 'b', label: 'B', value: 12.3456, target: 10 }] }, { format: '1.1' })).toContain('+2.3');
  const mekko = layout('mekko', { categories: [{ id: 'A' }, { id: 'B' }], series: [{ id: 'x', values: [0.003, 0.004] }, { id: 'y', values: [0.004, 0.008] }] }, { variant: 'stacked', format: '0.000' });
  expect(mekko.derived.columnTotals).toEqual({ A: 0.007, B: 0.012 });
  const variance = layout('variance', { categories: ['A', 'B'], series: [{ id: 'ac', values: [0.006, 79] }, { id: 'py', role: 'reference', values: [0.002, 80] }] }, { variant: 'absolute', variance: { vs: 'py' } });
  expect(variance.derived.deltaAbs).toEqual({ A: 0.004, B: -1 });
  const relative = texts('variance', { categories: ['A', 'B'], series: [{ id: 'ac', values: [79, 120] }, { id: 'py', role: 'reference', values: [80, 100] }] }, { variant: 'relative', variance: { vs: 'py' } });
  expect(relative).toContain('−1.3%');
  const slope = layout('slope', { categories: ['a', 'b'], series: [{ id: 's', values: [23.4, 19.2] }, { id: 't', values: [0.001, 0.005] }] }, {});
  expect(slope.derived.changes.s.pct).toBeCloseTo(-17.9487, 3);
  expect(slope.derived.changes.t.abs).toBe(0.004);
  // Equal values are on target whatever float noise their difference holds, and a 14-digit total keeps its last digits.
  const equal = layout('bullet', { rows: [{ id: 'a', label: 'A', value: 0.30000000000000004, target: 0.3 }, { id: 'b', label: 'B', value: 0.3, target: 0.30000000000000004 }] }, { format: '0.00' });
  expect(equal.derived.deltaVsTarget).toEqual({ a: 0, b: 0 });
  const big = layout('mekko', { categories: [{ id: 'A' }], series: [{ id: 'x', values: [12345678901234] }, { id: 'y', values: [1] }] }, { variant: 'stacked', format: '1,234' });
  expect(big.derived.columnTotals).toEqual({ A: 12345678901235 });
  // A printed share and an index are not rounded to two places before the format rounds them.
  const share = layout('mekko', { categories: [{ id: 'A' }], series: [{ id: 'x', values: [12.449] }, { id: 'y', values: [87.551] }] }, { variant: 'stacked', format: '0.0%' });
  expect(share.derived.shares.A.x).toBe(12.449);
  expect(texts('line', { categories: ['a', 'b', 'c'], series: [{ id: 's', values: [50, 51, 52.2245] }] }, { rebase100: true, format: '0.0' })).toContain('104.4');
  // 100.35 − 100 is 0.3499999999999943 in float: the gap is 0.35 and prints 0.4, not 0.3.
  const noisy = layout('variance', { categories: ['A'], series: [{ id: 'ac', values: [100.35] }, { id: 'py', role: 'reference', values: [100] }] }, { variant: 'absolute', variance: { vs: 'py' }, format: '1.1' });
  expect(noisy.derived.deltaAbs.A).toBe(0.35);
});

// Amounts that cancel (0.1 + 0.2 - 0.3) kept a 5.55e-17 residue: a total printed a bound ("<0.1", ">−0.1", "<1") and a ratio or share over it printed a 17-digit number.
it('a sum of cancelling amounts is exactly 0 on a table, a bridge, a stack and a switch', () => {
  const noise = /&[lg]t;|\d{9,}/;
  const leaf = (id: string, p: number) => ({ id, label: id, cells: { a: 1, p } });
  const tableData = {
    columns: [
      { id: 'label', kind: 'rowLabel', label: 'Row' }, { id: 'a', kind: 'value', label: 'Act', format: '1,234.5' }, { id: 'p', kind: 'value', label: 'Plan', format: '1,234.5' },
      { id: 'r', kind: 'computed', label: 'a/p', calc: { op: 'div', a: { ref: 'a' }, b: { ref: 'p' } }, format: '0.00' },
      { id: 's', kind: 'computed', label: 'share', calc: { op: 'share', of: 'p' }, format: '0.0%' },
    ],
    rows: [{ id: 'tot', label: 'Total', role: 'total', totalPolicy: 'derive', cells: {}, children: [leaf('x', 0.1), leaf('y', 0.2), leaf('z', -0.3)] }],
  };
  const table = texts('table', tableData, {});
  expect(table.filter((text) => noise.test(text))).toEqual([]);
  expect(table).toContain('n.m.');
  const bridge = texts('waterfall', { items: [{ id: 'open', label: 'Open', type: 'total', value: 10.1 }, { id: 'up', label: 'Up', value: 3.3 }, { id: 'down', label: 'Down', value: -13.4 }, { id: 'close', label: 'Close', type: 'total' }] }, {});
  expect(bridge.filter((text) => noise.test(text))).toEqual([]);
  const stack = { categories: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }], series: [{ id: 'a', label: 'A', values: [0.1, 1] }, { id: 'b', label: 'B', values: [0.2, 1] }, { id: 'c', label: 'C', values: [-0.3, 1] }] };
  for (const type of ['bar', 'column']) expect(texts(type, stack, { variant: 'stacked', grandTotalLabels: true }).filter((text) => noise.test(text))).toEqual([]);
  const facts = ['m1', 'm2', 'm3'].flatMap((memberId, i) => ['range', 'prior', 'w1'].map((periodId) => ({ memberId, periodId, sums: { o: [0.1, 0.2, -0.3][i]!, s: 100 } })));
  const dimswitch = texts('dimswitch', {
    dimension: { label: 'Ch', total: { id: 'total', label: 'Total' }, members: ['m1', 'm2', 'm3'].map((id) => ({ id, label: id })), headline: ['orders'], sums: true },
    measures: [{ id: 'orders', scale: 'count', label: 'Net orders', value: { field: 'o' } }, { id: 'cac', scale: 'perUnit', label: 'Spend per net order', value: { op: 'div', a: { field: 's' }, b: { field: 'o' } }, format: '1.2' }],
    periods: [{ id: 'range', label: 'Range', kind: 'range' }, { id: 'prior', label: 'Prior', kind: 'prior' }, { id: 'w1', label: 'W1' }], facts,
  }, {});
  expect(dimswitch.filter((text) => noise.test(text))).toEqual([]);
  expect(dimswitch).toContain('n.m.');
  const combo = { ...stack, series: [...stack.series.map((s) => ({ ...s, kind: 'column' })), { id: 'l', label: 'Line', kind: 'line', values: [1, 2] }] };
  expect(texts('combo', combo, { unit: 'EUR m' }).filter((text) => noise.test(text))).toEqual([]);
  // topN folds C, D and E into Others; their sum cancels.
  const topN = { categories: ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, label: id })), series: [{ id: 's', label: 'S', values: [50, 40, 0.1, 0.2, -0.3] }] };
  for (const type of ['bar', 'column']) expect(texts(type, topN, { unit: 'EUR m', topN: { n: 2, rest: true } }).filter((text) => noise.test(text))).toEqual([]);
});

// Two-line n.m. marks took the height of a grid tier, and the percentages of every other period went.
it('keeps the percentages of a grid tier beside its n.m. marks', () => {
  const data = { categories: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8'].map((id) => ({ id, label: id })), series: [{ id: 'ac', label: 'Actual', values: [122, 104, 38, 51, 73, 112, 52, 77] },
    { id: 'py', label: 'Prior year', scenario: 'PY', role: 'reference', values: [0, 0, 0, 48, 60, 115, 45, 78] }] };
  const geometry = getChart('grid')!.layout({ panels: [{ id: 'rev', type: 'column', data, options: { unit: '$m' } },
    { id: 'growth', type: 'variance', data, options: { variant: 'relative', variance: { vs: 'py' }, unit: '$m' } }] },
  { sharedAxis: 'category', legend: 'top', title: 'Revenue against prior year', size: { width: 480 } } as never) as any;
  const shown = geometry.labels.filter((label: any) => label.hidden === undefined).map((label: any) => label.text);
  expect(shown).toEqual(expect.arrayContaining(['+6.3%', '+21.7%', '+15.6%']));
  const marks = geometry.scene.filter((node: any) => /nm:Q\d$/.test(node.id));
  expect(marks.map((node: any) => node.lines)).toEqual([['n.m.'], ['n.m.'], ['n.m.']]);
});

// A column's growth against PY was n.m. where the PY reference prints as 0 (0.4 under '1'), though the reference is above zero.
it('gives an integrated column growth figure wherever the received reference is above zero', () => {
  const growth = (py: number) => {
    const geometry = getChart('column')!.layout({
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }],
      series: [{ id: 'online', label: 'Online', values: [0.3, 2.4] }, { id: 'retail', label: 'Retail', values: [0.2, 1.6] },
        { id: 'py', label: 'PY', scenario: 'PY', role: 'reference', values: [py, 3.5] }],
    }, { variant: 'stacked', format: '1', title: 'T', size: { width: 480 } } as never) as any;
    return [geometry.labels.find((label: any) => label.id === 'annotation:integratedVariance:py:q1')?.text,
      geometry.warnings.some((warning: any) => warning.code === 'ref-nonpositive')];
  };
  expect(growth(0.4)).toEqual(['+25.0%', false]);
  // A reference of zero or below has no growth figure.
  expect(growth(0)).toEqual(['n.m.', true]);
  expect(growth(-0.4)).toEqual(['n.m.', true]);
});

// One large month made the other columns too short for their value, and an integrated chart dropped every one of those actuals.
it('prints the actual of a short integrated column outside it, under its variance', () => {
  const geometry = getChart('variance')!.layout({
    categories: ['jan', 'feb', 'mar', 'apr'].map((id) => ({ id, label: id })),
    series: [{ id: 'ac', label: 'Actual', values: [52, 48, 961, -60] }, { id: 'pl', label: 'Plan', role: 'reference', values: [50, 52, 58, -55] }],
  }, { variant: 'integrated', variance: { vs: 'pl' }, title: 'T', size: { width: 480, height: 300 } } as never) as any;
  const at = (id: string) => geometry.labels.find((label: any) => label.id === id && label.hidden === undefined);
  expect(['jan', 'feb', 'mar', 'apr'].map((id) => at(`total:${id}`)?.text)).toEqual(['52', '48', '961', '−60']);
  for (const id of ['jan', 'feb']) expect(at(`point:${id}`).rect.y + at(`point:${id}`).rect.h).toBeLessThanOrEqual(at(`total:${id}`).rect.y);
  // Below zero the variance hangs under the column, so the actual stands over the baseline.
  expect(at('point:apr').rect.y).toBeGreaterThan(at('total:apr').rect.y + at('total:apr').rect.h);
});
