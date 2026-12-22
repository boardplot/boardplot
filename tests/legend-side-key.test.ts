import { expect, it } from 'vitest';
import '../src/core/charts';
import { render } from '../src/cli/render';
import { getFixtures } from '../src/fixtures';

// A key named at 'right' or 'left' was refused on every type. It must draw beside the plot when the
// width holds it, and stay in the row above the plot, with a warning, when the width does not.
const spec = (legend: unknown, width: number) => ({
  type: 'column',
  data: { categories: [{ id: 'a', label: 'FY25' }, { id: 'b', label: 'FY26' }], series: [
    { id: 'one', label: 'Subscriptions', values: [10, 12] }, { id: 'two', label: 'Professional services', values: [7, 8] }] },
  options: { title: 'Subscriptions lead', legend, size: { width, height: 400 } },
});
const drawn = (legend: unknown, width: number) => {
  const result = render({ spec: spec(legend, width), return: ['svg'] }) as unknown as { body: { ok: boolean; warnings: { code: string }[]; svg: string } };
  expect(result.body.ok).toBe(true);
  return result.body;
};
const keyX = (svg: string) => Number(/data-part="legendLabel"[^>]* x="([\d.]+)"/.exec(svg)?.[1]);

it('draws a named side key beside the plot, and keeps the row above the plot on a narrow chart', () => {
  const codes = (legend: unknown, width: number) => drawn(legend, width).warnings.map(w => w.code);
  expect(codes('right', 900)).toContain('legend-beside-plot');
  expect(codes({ position: 'left' }, 900)).toContain('legend-beside-plot');
  expect(codes('right', 360)).toContain('legend-side-fallback');
  expect(keyX(drawn('left', 900).svg)).toBeLessThan(keyX(drawn('right', 900).svg));
});

// A line chart whose end names do not fit draws the engine's end-name key beside the plot: an authored
// 'left' must keep that key on the left, not move it to the right.
it('keeps an authored left key on the left of a line chart whose end names do not fit', () => {
  const cats = ['2020', '2021', '2022', '2023'].map(id => ({ id, label: id }));
  const names = ['Recurring subscription revenue', 'Professional services revenue', 'Hardware and licence revenue'];
  const lineSpec = (legend: string) => ({
    type: 'line',
    data: { categories: cats, series: names.map((label, i) => ({ id: `s${i}`, label, values: [10 + i, 14 + i, 13 + 2 * i, 18 + i] })) },
    options: { title: 'Subscriptions lead', seriesLabels: 'end', legend, size: { width: 720, height: 420 } },
  });
  const at = (legend: string) => {
    const result = render({ spec: lineSpec(legend), return: ['svg'] }) as unknown as { body: { ok: boolean; warnings: { code: string }[]; svg: string } };
    expect(result.body.ok).toBe(true);
    return { codes: result.body.warnings.map(w => w.code), x: keyX(result.body.svg) };
  };
  const left = at('left');
  expect(left.codes).toContain('line-end-label-key');
  expect(left.x).toBeLessThan(at('right').x);
});

// On a narrow card the caption of a size key ended one key row and its circles started the next one.
it('starts a new key row at the caption of a size key, not after it', () => {
  const fixture = getFixtures('scatter').find((entry) => entry.id === 'portfolio-nine-box')!;
  const { body } = render({ spec: { type: 'scatter', data: fixture.data, options: { ...(fixture.options as object), size: { width: 340 } } }, return: ['svg'] }) as unknown as { body: { svg: string } };
  const row = (part: string, text: string) => Number(new RegExp(`data-part="${part}"[^>]* y="([\\d.]+)"[^>]*><tspan[^>]*>${text}<`).exec(body.svg)?.[1]);
  expect(row('legendHeading', 'Revenue')).toBe(row('legendLabel', '90'));
  expect(row('legendHeading', 'Revenue')).toBeGreaterThan(row('legendLabel', 'Selective bets'));
});

// One key the labels do not cover (a gap wash) made the automatic key repeat every series name printed at the line ends.
it("lists only the washes under legend 'auto' when the line ends name the series", () => {
  const { body } = render({ spec: {
    type: 'line',
    data: { categories: ['Q1', 'Q2', 'Q3'], series: [{ id: 'cost', label: 'Cost', values: [22, 28, 24] }, { id: 'budget', label: 'Budget', values: [25, 25, 27] }] },
    options: { title: 'Cost passes budget', legend: 'auto', seriesLabels: 'end', gapFill: { between: ['cost', 'budget'] }, size: { width: 720 } },
  }, return: ['svg'] }) as unknown as { body: { svg: string } };
  const texts = (part: string) => [...body.svg.matchAll(new RegExp(`data-part="${part}"[^>]*><tspan[^>]*>([^<]*)<`, 'g'))].map((match) => match[1]);
  expect(texts('series').sort()).toEqual(['Budget', 'Cost']);
  expect(texts('legendLabel')).toEqual(['Cost above Budget', 'Cost below Budget']);
});

// A long caption took the first circle of a size key with it and left the second circle on the next row.
it('keeps the circles of a size key together where its caption is too long for one row', () => {
  const fixture = getFixtures('scatter').find((entry) => entry.id === 'story-use-case-matrix')!;
  const { body } = render({ spec: { type: 'scatter', data: fixture.data, options: { ...(fixture.options as object), size: { width: 320 } } }, return: ['svg'] }) as unknown as { body: { svg: string } };
  const rows = [...body.svg.matchAll(/data-part="legendLabel"[^>]* y="([\d.]+)"/g)].map((match) => match[1]);
  expect(rows.at(-1)).toBe(rows.at(-2));
});

// legend 'auto' reached a waffle as a key position somebody wrote, so the sum beside its grid was gone.
it("draws the same waffle with legend 'auto' as with no legend set, its subtotal included", () => {
  const { data, options } = getFixtures('waffle').find(fixture => fixture.id === 'stacked-segments')!;
  const svg = (legend?: string) => (render({ spec: { type: 'waffle', data, options: { ...options, ...(legend && { legend }) } }, return: ['svg'] }).body as { svg: string }).svg;
  expect(svg('auto')).toContain('>68.7%<');
  const drawing = (text: string) => text.replace(/bp-[\w-]+/g, '');
  expect(drawing(svg('auto'))).toBe(drawing(svg()));
});
// Hatched forecast bars and their range whiskers had no key on a bar chart; on a canvas without room for the key the chart must still draw.
it('keys the forecast and the range of a one-series bar chart, and gives the row back on a low canvas', () => {
  const keys = (height?: number) => {
    const result = render({ spec: { type: 'bar',
      data: { categories: ['Q1', 'Q2', 'Q3'], series: [{ id: 'r', label: 'Revenue', values: [84, 91, { number: 96, scenario: 'FC', range: { low: 89, high: 104 } }] }] },
      options: { title: 'Revenue', size: { width: 480, ...(height ? { height } : {}) } } }, return: ['svg'] }) as unknown as { body: { ok: boolean; svg: string } };
    expect(result.body.ok).toBe(true);
    return [...result.body.svg.matchAll(/data-part="legendLabel"[^>]*>(?:<tspan[^>]*>)?([^<]+)/g)].map(match => match[1]);
  };
  expect(keys()).toEqual(['FC', 'Range, low to high']);
  expect(keys(150)).toEqual([]);
});