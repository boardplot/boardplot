import { describe, expect, it } from 'vitest';
import { measure } from '../src/cli/measure';
import { render } from '../src/cli/render';
import { describeType } from '../src/core/discovery';

interface Warned { code: string; path?: string }

function drawn(spec: unknown, width?: number) {
  const result = render({ spec, ...(width === undefined ? {} : { width }), return: ['svg'] });
  const body = result.body as { svg?: string; warnings?: Warned[]; errors?: unknown[] };
  return { svg: body.svg ?? '', errors: body.errors ?? [], warnings: body.warnings ?? [], codes: (body.warnings ?? []).map((warning) => warning.code) };
}

const rungTree = (rung: number) => ({
  type: 'table',
  data: {
    columns: [{ id: 'name', kind: 'rowLabel', label: 'Name' }, { id: 'v', kind: 'value', label: 'Value' }],
    rows: [{ id: 'Group', label: 'Group', rung: 1, children: [{ id: 'Detail', label: 'Detail', rung, cells: { v: 12 } }] }],
  },
});

const calloutCases = {
  column: { type: 'column', data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], series: [{ id: 's', label: 'Series', values: [1, 3, 2] }] } },
  heatmap: { type: 'heatmap', data: { categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], series: [{ id: 's', label: 'Series', values: [1, 3, 2] }, { id: 't', label: 'Other', values: [2, 1, 3] }] } },
};

const timeLine = (from: string, to: string, unit: string, step: number) => ({
  type: 'line',
  data: { x: [from, to], series: [{ id: 's', label: 'Series', values: [1, 3] }] },
  options: { xAxis: { type: 'time', tickStep: { unit, step } } },
});

const marks = (svg: string, id: string) => (svg.match(new RegExp(`data-id="${id}`, 'g')) ?? []).length;

describe('a value in the spec does not set the length of a layout loop', () => {
  // An anchor offset that spreads a plan over 50,000 years made the calendar head hold millions of cells, and the draw never ended.
  it('draws a gantt with a very large anchor offset', () => {
    const { svg } = drawn({
      type: 'gantt',
      data: {
        rows: [
          { id: 'plan', label: 'Plan', items: [{ id: 'scope', kind: 'bar', start: '2026-04-06', end: '2026-04-17', label: 'Scope' }] },
          { id: 'build', label: 'Build', items: [{ id: 'dev', kind: 'bar', start: '2026-04-20', end: '2026-05-22', label: 'Dev', anchor: { toItemId: 'scope', edge: 'end', offsetDays: 2_900_000 } }] },
        ],
      },
    });
    expect(svg).toContain('Dev');
  });

  // A column width of a billion pixels gave way one pixel at a time, and the draw never ended.
  it('draws a table with very wide columns inside its frame', () => {
    const ids = Array.from({ length: 24 }, (_, index) => `m${index + 1}`);
    const { svg } = drawn({
      type: 'table',
      data: {
        columns: [
          { id: 'name', kind: 'rowLabel', label: 'Name' },
          ...ids.map((id) => ({ id, kind: 'value', label: id, width: 1_000_000_000 })),
        ],
        rows: [{ id: 'north', label: 'North', cells: Object.fromEntries(ids.map((id, index) => [id, index])) }],
      },
    });
    expect(svg).toContain('North');
  });

  // A midpoint above 2^53 stops moving, so the search for the width to advise never ended and a draw held a server.
  it('refuses a tree at the largest rung through render', () => {
    const { svg, errors } = drawn(rungTree(Number.MAX_SAFE_INTEGER), 960);
    expect(svg).toBe('');
    expect(errors.length).toBeGreaterThan(0);
  });

  // The measure verb has its own search for the least width, and it held a server the same way.
  it('returns a tree at the largest rung through measure', () => {
    expect(measure({ spec: rungTree(Number.MAX_SAFE_INTEGER), width: 960 }).body).toBeDefined();
  });

  // A month step past the last date a Date holds never reached the end of the range, so the tick list grew until the array length ran out.
  it('draws a time axis with a month step longer than any date', () => {
    const { svg, codes } = drawn(timeLine('2026-01-01', '2026-01-03', 'month', Number.MAX_SAFE_INTEGER));
    expect(svg).not.toBe('');
    expect(codes).toContain('x-ticks-empty');
  });

  // An hour step longer than the range walked every day of that step, so a draw took 14 seconds and 3.8 GB.
  it('draws a time axis with an hour step longer than the range', () => {
    const { svg } = drawn(timeLine('2026-01-01', '2026-01-03', 'hour', 1_000_000_000_000));
    expect(svg).not.toBe('');
  });

  // A step longer than a day ticks at each midnight, so a range of many thousand years walked every day and the draw never ended.
  it('draws a time axis whose hour step would tick more days than the plot has pixels', () => {
    const { svg, warnings } = drawn(timeLine('0001-01-01', '9999-12-31', 'hour', 1_000_000_000_000), 960);
    expect(svg).not.toBe('');
    expect(warnings.some((warning) => warning.path === '/options/xAxis/tickStep')).toBe(true);
    expect(marks(svg, 'axis:x:scale')).toBeLessThanOrEqual(960);
  });

  // The same step over a range the automatic ticks can name takes them, so the axis stays readable.
  it('gives the axis its automatic ticks where such a step gives way', () => {
    const { svg, codes } = drawn(timeLine('2000-01-01', '2100-01-01', 'hour', 1_000_000), 960);
    expect(codes).toContain('x-tick-step-ignored');
    expect(codes).not.toContain('x-ticks-empty');
    expect(svg).toContain('>2040<');
  });

  // No lines gave a note a width of minus infinity, so the heatmap's search for a free seat filled the heap, and the fix must not take the arrow with it.
  it.each(['column', 'heatmap'] as const)('keeps the arrow of an empty callout on a %s', (type) => {
    const at = { categoryId: 'b', seriesId: 's' };
    const withArrow = drawn({ ...calloutCases[type], options: { annotations: [{ id: 'probe', at, kind: 'callout', text: '', arrow: true }] } }, 960);
    expect(withArrow.svg).toContain('data-id="ann:probe:arrow');
    expect(withArrow.codes).toContain('annotation-empty');
    const noArrow = drawn({ ...calloutCases[type], options: { annotations: [{ id: 'probe', at, kind: 'callout', text: '' }] } }, 960);
    expect(noArrow.svg).toContain('data-id="leader:annotation:probe');
    expect(noArrow.codes).toContain('annotation-empty');
  });
});

// A value line with axis 'x' drew across the y axis under its own label, and nothing said that the setting had no meaning.
it('warns about a value-line axis or side it does not know and still draws the line', () => {
  const scatter = (extra: object) => drawn({ type: 'scatter', data: { points: [{ id: 'a', x: 1, y: 20 }, { id: 'b', x: 4, y: 40 }] }, annotations: [{ kind: 'valueLine', value: 30, ...extra }] });
  const { svg, warnings } = scatter({ axis: 'x', side: 'top' });
  expect(svg).toContain('valueLine');
  const found = (warnings as { code: string; message: string; suggest: string }[]).filter((warning) => warning.code === 'annotation-value-unknown');
  expect(found.map(({ message, suggest }) => [message.split(' is not')[0], suggest])).toEqual([
    ["valueLine axis 'x'", expect.stringContaining('quadrants.x')], ["valueLine side 'top'", expect.stringContaining("'left' or 'right'")],
  ]);
  expect(scatter({ axis: 'primary', side: 'left' }).codes).not.toContain('annotation-value-unknown');
});

// The reference offered the mean as the default value of a line on chart types that compute none: the line never drew, and the warning named no way out.
it('says that a value line needs a number where the chart computes no mean', () => {
  const data: Record<string, unknown> = {
    bullet: { rows: [{ id: 'a', label: 'A', value: 40, target: 50 }, { id: 'b', label: 'B', value: 60, target: 50 }] },
    slope: { categories: ['2024', '2025'], series: [{ id: 'a', label: 'A', values: [10, 20] }, { id: 'b', label: 'B', values: [30, 25] }] },
    waterfall: { items: [{ id: 's', label: 'Start', value: 10, type: 'total' }, { id: 'd', label: 'More', value: 5 }] },
  };
  for (const [type, value] of Object.entries(data)) {
    const line = describeType(type, 'full').annotations as unknown as { kind: string; required: string[]; use: string }[];
    expect(line.find((entry) => entry.kind === 'valueLine'), type).toMatchObject({ required: ['value'], use: expect.not.stringContaining('mean') });
    const { warnings, errors } = drawn({ type, data: value, annotations: [{ kind: 'valueLine' }] });
    expect(errors, type).toEqual([]);
    expect(warnings.find((warning) => warning.code === 'no-mean'), type).toMatchObject({ suggest: expect.stringContaining('value: 40') });
  }
});
