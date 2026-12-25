import { describe, expect, it, vi } from 'vitest';
import * as labelSolver from '../src/core/label/solver';
import { layoutColumn } from '../src/core/charts/column/layout';
import '../src/core/geo/packs';
import { getFixtures } from '../src/fixtures';
import { canDraw, layoutResolvedRequest, renderSvg, resolveChartRequest } from '../src/index';
import { render } from '../src/cli/render';
import { contrastRatio } from '../src/core/color';
import { paintColor, resolveTheme } from '../src/core/theme';
import { measureText } from '../src/core/text';

/** Lay out a catalog fixture through the request path the CLI and React use. */
function layoutFixture(type: string, id: string, options: Record<string, unknown> = {}) {
  const fixture = getFixtures(type).find((f) => f.id === id);
  if (!fixture) throw new Error(`no fixture ${type}/${id}`);
  const request = { type, data: structuredClone(fixture.data), options: { ...structuredClone(fixture.options ?? {}), ...options }, ...(fixture.annotations ? { annotations: structuredClone(fixture.annotations) } : {}) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
}

describe('chart layout edge cases', () => {
  // Intermediate categories must not prevent a slope from drawing its two endpoint values.
  it('draws first versus last and names the omitted slope categories', () => {
    const spec = { type: 'slope', data: {
      categories: [{ id: 'start', label: '2023' }, { id: 'middle', label: '2024' }, { id: 'last', label: '2025' }],
      series: [{ id: 'north', label: 'North', values: [10, 900, 25] }],
    } };
    const body = render({ spec, return: ['svg', 'reading'] }).body as any;
    expect(body.ok).toBe(true);
    expect(body.warnings).toContainEqual(expect.objectContaining({ code: 'slope-too-many-points', severity: 'warn' }));
    expect(body.reading.notes).toContainEqual(expect.objectContaining({ kind: 'disclosure', inFrame: true, text: expect.stringContaining('2024') }));
    const geometry = layoutResolvedRequest(resolveChartRequest(spec as never)) as any;
    expect(geometry.derived.changes.north).toEqual({ abs: 15, pct: 150 });
    expect(geometry.labels.filter((label: { hidden?: boolean }) => !label.hidden).map((label: { text: string }) => label.text)).not.toContain('900');
  });
  // On a long line, valueLabels 'all' gave the whole row up and printed no end value, where 'last' prints both.
  it('a line with valueLabels all that cannot print every value keeps its end values (gap-bracket)', () => {
    const geometry = layoutFixture('line', 'gap-bracket', { valueLabels: 'all' });
    const shown = geometry.labels.filter((l: { id: string; hidden?: unknown }) => String(l.id).startsWith('point:') && !l.hidden).map((l: { text: string }) => l.text);
    expect(shown).toEqual(expect.arrayContaining(['25.0', '18.6']));
  });

  // The highest value shared a row with the lowest in the thinning sweep, so a wide high label took the room of the low and the low went missing.
  it('a line with valueLabels extremes prints its low (cycle-bands)', () => {
    const geometry = layoutFixture('line', 'cycle-bands', { valueLabels: 'extremes' });
    const shown = geometry.labels.filter((l: { id: string; hidden?: unknown }) => String(l.id).startsWith('point:') && !l.hidden).map((l: { text: string }) => l.text);
    expect(shown).toContain('−42');
  });

  // A narrow peak flagged down left the flag seat under the point on the line's way back, so the value 1,502 printed on the line.
  it('a flagged peak whose flag seat lies on its line keeps its value off the line (orders-strict-k at 320)', () => {
    const geometry = layoutFixture('line', 'orders-strict-k', { size: { width: 320, height: 386 } });
    const label = geometry.labels.find((l: { id: string }) => l.id === 'point:orders:w8');
    expect(!label || label.hidden).toBeTruthy();
  });

  // A point name that found no clear seat kept the places it had tried, and those blocked the free seats of other names.
  it('a scatter name takes no place beyond its own when it finds no clear seat (story-use-case-matrix)', () => {
    // Keep the original height. On a shorter card the name needs a leader whose segments also take space.
    const geometry = layoutFixture('scatter', 'story-use-case-matrix', { labels: { value: true }, trend: { label: 'Trend' }, size: { width: 318, height: 1148.1 } });
    // The name and the value.
    expect(geometry.debug.occupied.filter((claim: any) => claim.kind === 'label' && claim.owner.pointId === 'code-review')).toHaveLength(2);
  });
  // A name stood directly at another point that has no name there, so the reader gave that point the wrong name.
  it('a scatter name leaves the mark of a point that has no name beside it (score-vs-cost-frontier, story-use-case-matrix)', () => {
    const gap = (id: string, name: string, other: string) => {
      const geometry = layoutFixture('scatter', id, { size: { width: 480 } });
      const { rect } = geometry.labels.find((l: { id: string }) => l.id === `point:${name}`);
      const mark = geometry.marks.points.find((p: { id: string }) => p.id === other);
      return Math.hypot(Math.max(rect.x - mark.cx, 0, mark.cx - rect.x - rect.w), Math.max(rect.y - mark.cy, 0, mark.cy - rect.y - rect.h)) - mark.r;
    };
    expect(gap('score-vs-cost-frontier', 'f', 'g')).toBeGreaterThan(14);
    expect(gap('story-use-case-matrix', 'payment-reminders', 'expense-audit')).toBeGreaterThan(14);
    expect(gap('story-use-case-matrix', 'route-planning', 'ticket-triage')).toBeGreaterThan(14);
  });

  // A long name took the space above a smaller bubble and left that bubble without its own name.
  it('a bubble keeps its own name before a neighbour can take the same place', () => {
    const { labels, marks } = layoutFixture('scatter', 'story-use-case-matrix', { size: { width: 340 } });
    const bubble = marks.points.find((p: { id: string }) => p.id === 'expense-audit');
    const name = labels.find((l: { id: string }) => l.id === `point:${bubble.id}`);
    expect(name.hidden).toBeUndefined();
    expect(name.rect.x + name.rect.w / 2).toBeCloseTo(bubble.cx);
  });

  // A dot scatter lost two names with free room: a seat across the 2x2 divider was dropped
  // before its copy slid to the point's side, and a name ranked first kept the seat a later name needed.
  it('scatter keeps every point name where room is free (log-both-stores-revenue)', () => {
    const geometry = layoutFixture('scatter', 'log-both-stores-revenue');
    const hidden = geometry.labels.filter((l: { id: string; hidden?: unknown }) => String(l.id).startsWith('point:') && l.hidden).map((l: { id: string }) => l.id);
    expect(hidden).toEqual([]);
  });

  // Dense stacked columns with a negative part lost their 'Net' total: the only seats stood beside
  // the net tick, inside the next column, and the tick stayed without its label.
  it('a mixed-sign stack keeps its net total where the tick has no free side', () => {
    const cats = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, label: `C${i + 1}` }));
    const request = {
      type: 'column',
      data: { categories: cats, series: [
        { id: 'a', label: 'A', values: cats.map((_, i) => 6 + (i % 3)) },
        { id: 'b', label: 'B', values: cats.map((_, i) => (i % 4 === 1 ? -2 : 1)) },
      ] },
      options: { variant: 'stacked', title: 'T', size: { width: 480, height: 320 } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const nets = geometry.labels.filter((l: { id: string; text: string }) => String(l.id).startsWith('grandTotal:') && l.text.startsWith('Net'));
    expect(nets).toHaveLength(3);
    expect(nets.filter((l: { hidden?: unknown }) => l.hidden)).toEqual([]);
  });

  // methodNote: true printed no note: engine notes are hidden unless notes.show names them,
  // and a composing chart (cohort, pvm) dropped the option before its host's frame saw it.
  for (const [type, id, kind] of [['cohort', 'logo-retention-method-note', 'method']] as const) {
    it(`${type} prints the note methodNote asks for (${id})`, () => {
      const notes = layoutFixture(type, id).frame.noteList as { kind: string; inFrame: boolean }[];
      expect(notes.some((note) => note.kind === kind && note.inFrame)).toBe(true);
    });
  }

  // A slide-sized EU map with 27 values left labelled regions without a number anywhere on the page.
  it('an EU map without a value table prints a number on every region label that fits', () => {
    const ids = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
    const regions = ids.map((id, i) => ({ id, value: i + 1 }));
    const request = {
      type: 'choropleth',
      data: { pack: 'eu27', regions },
      options: { valueTable: false, format: '1', size: { width: 888, height: 396 } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    expect(geometry.refused).toBeFalsy();
    const labels = geometry.labels.filter((label: { id: string; hidden?: unknown; slot?: string }) => label.id.startsWith('category:') && !label.hidden && label.slot !== 'smallMember');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      const region = regions.find(({ id }) => id === label.owner.categoryId)!;
      expect(label.text).toBe(`${region.id} ${region.value}`);
    }
  });

  // A format coarser than the class width ('$0M' over 1.2M to 1.48M) rounded the class edges into one
  // value: the key printed '$1M to under $1M' and every region took the darkest class.
  for (const type of ['choropleth', 'tilemap'] as const) {
    it(`${type} classes keep apart when the format is coarser than the class width`, () => {
      const pack = 'eu27';
      const ids = ['DE', 'FR', 'IT', 'ES', 'PL', 'NL', 'SE', 'AT'];
      const request = { type, data: { pack, regions: ids.map((id, i) => ({ id, value: 1_200_000 + i * 40_000 })) }, options: { classes: 5, format: '$0M' } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
      const ticks = [...geometry.scene, ...geometry.labels]
        .filter((node: { id?: string }) => /^(legend-edge|legend:tickLabel):/.test(String(node.id)))
        .map((node: { text?: string; lines?: string[] }) => node.text ?? node.lines?.[0]);
      expect(ticks.length).toBeGreaterThanOrEqual(4);
      expect(new Set(ticks).size).toBe(ticks.length);
    });
  }

  // A fractional data max printed its end tick with the coarse format ('$1.43M' then '$1M'), and a region
  // exactly on a printed edge ('$8.3M') fell below it because the edge came out as 8300000.000000001.
  it('tilemap end ticks keep the lifted decimals and a value on a printed edge takes the class above', () => {
    const layout = (regions: Record<string, number>) => layoutResolvedRequest(resolveChartRequest({
      type: 'tilemap', data: { pack: 'eu27', regions: Object.entries(regions).map(([id, value]) => ({ id, value })) }, options: { classes: 5, format: '$0M' },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any) as any) as any;
    const ticksOf = (geometry: { scene: { id?: string; text?: string }[]; labels: { id?: string; text?: string; lines?: string[] }[] }) =>
      [...geometry.scene, ...geometry.labels].filter((node) => /^(legend-edge|legend:tickLabel):/.test(String(node.id)))
        .map((node) => (node as { text?: string; lines?: string[] }).text ?? (node as { lines?: string[] }).lines?.[0]);
    expect(ticksOf(layout({ DE: 1234567, FR: 1300000, IT: 1400000, ES: 1481234.5 })).at(-1)).toBe('$1.48M');
    const geometry = layout({ DE: 8100000, FR: 8200000, IT: 8300000, ES: 8400000, PL: 8500000, NL: 8600000 });
    const fill = (id: string) => JSON.stringify(geometry.scene.find((node: { id?: string }) => node.id === `tile:${id}`)?.fill);
    expect(fill('IT')).not.toBe(fill('FR'));
    expect(fill('IT')).not.toBe('undefined');
  });

  // The key said 'rise over 10%' while +7.1% drew the strong arrow: the cut was a share of the column's largest change.
  it('table arrows on a percent column cut the change itself, as the key says (fatigue-cell-encodings)', () => {
    const geometry = layoutFixture('table', 'fatigue-cell-encodings');
    const arrows = new Map(geometry.scene.filter((node: { part?: string }) => node.part === 'tableArrow')
      .map((node: { owner: { rowId?: string; colId?: string }; lines: string[] }) => [`${node.owner.rowId}:${node.owner.colId}`, node.lines[0]]));
    expect(arrows.get('lawn:dCtr')).toBe('↗');
    expect(arrows.get('advice:dCtr')).toBe('→');
    expect(arrows.get('advice:dCvr')).toBe('↘');
  });

  // A unit change keeps the relative cut, so its key must say the cut is a share of the largest change.
  it('table arrows on a unit column keep the relative cut and say so in the key', () => {
    const request = {
      type: 'table',
      data: {
        columns: [
          { id: 'label', kind: 'rowLabel', label: 'Store' },
          { id: 'a', kind: 'value', label: 'Before', format: '1' },
          { id: 'b', kind: 'value', label: 'After', format: '1' },
          { id: 'd', kind: 'computed', label: 'Change', calc: { op: 'delta', a: 'b', b: 'a' }, polarity: 'higherIsBetter', format: '+1' },
        ],
        rows: [
          { id: 'x', label: 'X', cells: { a: 100, b: 200 } },
          { id: 'y', label: 'Y', cells: { a: 100, b: 105 } },
        ],
      },
      options: { title: 'T', encodings: { d: 'arrow' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const texts = geometry.scene.flatMap((node: { t: string; lines?: string[] }) => node.t === 'text' ? node.lines ?? [] : []);
    // +100 is the largest change (↑); +5 is 5% of it (↗).
    expect(texts).toContain('rise over 2%, up to 10% of the largest change');
  });

  // The elapsed-era key swatch took the plot wash's 0.95 tint and read as an empty box on the card.
  it('the gantt elapsed key swatch reads as filled (status-gantt)', () => {
    const svg = renderSvg(layoutFixture('gantt', 'status-gantt'), resolveTheme());
    const swatches = [...svg.matchAll(/<rect data-id="frame:swatch:\d+" data-part="swatch"[^>]*fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1]!);
    expect(swatches.length).toBeGreaterThan(0);
    for (const fill of swatches) expect(contrastRatio(fill, '#ffffff')).toBeGreaterThan(1.25);
  });

  // A plan corridor drew as a four-sided outlined box across the plot and read as a frame.
  it('a plan corridor draws as a wash between two edges, not an outlined box (column/plan-corridor)', () => {
    const own = layoutFixture('column', 'plan-corridor').scene.filter((node: { owner?: { annotationId?: string } }) => node.owner?.annotationId === 'plan');
    expect(own.filter((node: { pattern?: string }) => node.pattern === 'outline')).toEqual([]);
    expect(own.filter((node: { id: string }) => node.id.includes(':edge:'))).toHaveLength(2);
  });

  // An abs callout on the tallest column printed its 900 a second time on a leader beside the value label.
  it('an abs callout without text is not drawn over a value the column already prints (shared-absolute-outlier)', () => {
    const geometry = layoutFixture('column', 'shared-absolute-outlier');
    expect(geometry.labels.some((label: { id: string; hidden?: unknown }) => label.id === 'label:point:revenue:global' || (String(label.id).includes('point') && String(label.id).includes('global') && !label.hidden))).toBe(true);
    expect(geometry.scene.filter((node: { id: string }) => node.id.includes('global-absolute'))).toEqual([]);
    // A point label that prints another text (an authored word) keeps the callout's number.
    const fixture = getFixtures('column').find((f) => f.id === 'shared-absolute-outlier')!;
    const data = structuredClone(fixture.data) as { series: { values: unknown[] }[] };
    data.series[0]!.values[4] = { number: 900, label: 'Record' };
    const worded = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, options: structuredClone(fixture.options ?? {}), annotations: structuredClone(fixture.annotations) } as never) as never) as { scene: { id: string }[] };
    expect(worded.scene.some((node) => node.id.includes('global-absolute'))).toBe(true);
  });

  // Quartile labels sat inside two boxes and under the other two, so the rows read differently.
  it('box quartile labels take the same seat on every row (cycle-time-by-team)', () => {
    const slots = layoutFixture('box', 'cycle-time-by-team').labels
      .filter((label: { id: string }) => /^stat:.*:q[13]$/.test(label.id)).map((label: { slot: string }) => label.slot);
    expect(slots.length).toBeGreaterThan(2);
    expect(new Set(slots).size).toBe(1);
  });

  // At rank 1 the line's value stood over the column on a leader that ran through the column
  // total's seat, so '40' moved off its column and the two numbers read as one pair.
  it('a line value inside its first column leaves the column total on its column (ranked-campaigns)', () => {
    const geometry = layoutFixture('combo', 'ranked-campaigns-key-shown');
    const total = geometry.labels.find((label: { id: string }) => label.id === 'grandTotal:c0');
    const column = geometry.scene.find((node: { id: string }) => node.id === 'mark:spend:c0').rect;
    expect(total.hidden).toBeFalsy();
    const mid = total.rect.x + total.rect.w / 2;
    expect(mid).toBeGreaterThan(column.x);
    expect(mid).toBeLessThan(column.x + column.w);
    expect(geometry.labels.find((label: { id: string }) => label.id === 'point:roas:c0').leader).toBeUndefined();
  });

  // "South target 70%" printed its 70 a second time under the name, and the two lines sat on the South line over its +2 point.
  it('a goal label prints its value once and keeps off its series\' points (regions-ramp-target)', () => {
    const geometry = layoutFixture('line', 'regions-ramp-target');
    const goal = geometry.labels.find((label: { id: string }) => label.id.startsWith('target-label:'));
    expect(goal.hidden).toBeFalsy();
    expect(goal.lines).toEqual(['South target 70%']);
    const points = geometry.scene.filter((node: { t: string; id: string; owner?: { seriesId?: string } }) => node.t === 'circle' && node.owner?.seriesId === 'south' && !node.id.startsWith('target'));
    expect(points.length).toBeGreaterThan(0);
    for (const point of points as { cx: number; cy: number; r: number }[]) {
      const clear = point.cx + point.r < goal.rect.x || point.cx - point.r > goal.rect.x + goal.rect.w || point.cy + point.r < goal.rect.y || point.cy - point.r > goal.rect.y + goal.rect.h;
      expect(clear).toBe(true);
    }
    // Only the value itself as a whole number drops the value line; an area's fill does not take the seats.
    const goalOf = (label: string, variant?: string, value = variant ? 40 : 20) => (layoutResolvedRequest(resolveChartRequest({ type: 'line',
      data: { categories: ['a', 'b', 'c'], series: [{ id: 's', label: 'S', values: variant ? [100, 100, 100] : [5, 10, 15] }] },
      options: { ...(variant ? { variant } : {}), size: { width: 640, height: 400 }, targets: [{ seriesId: 's', at: 'b', value, label }] } } as never) as never) as { labels: { id: string; lines: string[]; hidden?: unknown }[] })
      .labels.find((label) => label.id.startsWith('target-label:'))!;
    expect(goalOf('Improve from -20').lines).toHaveLength(2);
    expect(goalOf('Reach 20k').lines).toHaveLength(2);
    expect(goalOf('Improve from .20').lines).toHaveLength(2);
    expect(goalOf('Goal 20.').lines).toHaveLength(1);
    expect(goalOf('Goal by 20/11/2026').lines).toHaveLength(2);
    expect(goalOf('Q2 target', undefined, 2).lines).toHaveLength(2);
    expect(goalOf('Reduce from 1e2', undefined, 2).lines).toHaveLength(2);
    expect(goalOf('EU target 70%', undefined, 70).lines).toHaveLength(1);
    expect(goalOf('Reduce from 1 500', undefined, 500).lines).toHaveLength(2);
    expect(goalOf('Reduce from 1 500', undefined, 1500).lines).toHaveLength(2);
    expect(goalOf('Goal', 'area').hidden).toBeFalsy();
  });

  // Right-aligned names printed text-anchor start at edge - measured width: a viewer that swaps the
  // font (GitHub shows README SVGs in the reader's fonts) left their right ends ragged by 4 to 8 px.
  it('a right-aligned column of names prints anchored at its shared right edge (brand-share-bump)', () => {
    const geometry = layoutFixture('line', 'brand-share-bump');
    const starts = geometry.scene.filter((node: { t: string; id: string }) => node.t === 'text' && node.id.startsWith('label:series-start:'));
    // Seven brands start in the first period; Tarn starts later, alone beside its own line.
    const column = starts.filter((node: { align: string }) => node.align === 'end');
    expect(column).toHaveLength(7);
    expect(new Set(column.map((node: { x: number }) => node.x)).size).toBe(1);
  });

  // dimswitch/sheet wrapped its heads to "WEEK / 1" and cut them at the authored width while about 150 px of the card stayed bare.
  it('an authored column width that cuts its head takes free frame width first (dimswitch sheet)', () => {
    const geometry = layoutFixture('dimswitch', 'sheet');
    expect(geometry.warnings.map((warning: { code: string }) => warning.code)).not.toContain('table-column-clipped');
  });

  // On a broken value axis a phase area stopped at the axis floor and read as the value's size.
  it('phases on a broken axis draw as plot-height bands, not areas to the floor (option-phase-tones)', () => {
    const geometry = layoutFixture('line', 'option-phase-tones');
    const fills = geometry.scene.filter((node: { part?: string }) => node.part === 'phaseFill');
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      const ys = [...fill.d.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map((m) => Number(m[1]));
      expect(new Set(ys.map((y) => y.toFixed(1))).size).toBe(2);
    }
  });

  // Area fill On shrank the chart: the area's floor counted the CAGR band, header and category row as plot,
  // so its data plot was 37% shorter than the same chart drawn as lines.
  it('an area keeps the data plot height of its line (multiline-arr-endpoint-cagr)', () => {
    const fixture = getFixtures('line').find((f) => f.id === 'multiline-arr-endpoint-cagr')!;
    const dataPlot = (variant: string) => {
      const request = { type: 'line', data: structuredClone(fixture.data), options: { ...structuredClone(fixture.options ?? {}), variant, size: { width: 720 } } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
      return geometry.plot.h as number;
    };
    expect(Math.abs(dataPlot('area') / dataPlot('line') - 1)).toBeLessThanOrEqual(0.02);
  });

  // A slope's bracket ended 8 px under its run, as long as the arrow head, so the head stuck to the corner without a shaft.
  it('the ends of a slope growth bracket are 18 px long, and stay as they were where the canvas edge takes the room', () => {
    const ends = (options: Record<string, unknown>) => {
      const geometry = layoutFixture('slope', 'single-series-cagr', options);
      const label = geometry.labels.find((l: { id: string }) => l.id === 'annotation:cagr-1');
      const arm = geometry.scene.find((n: { id: string }) => n.id === 'ann:cagr-1:arm:0');
      const head = geometry.scene.find((n: { id: string }) => n.id === 'ann:cagr-1:arrowHead:1');
      const [start, run] = [...arm.d.matchAll(/[ML]\S+ ([\d.]+)/g)].map((point) => Number(point[1]));
      return { start: Math.round(start! - run!), arrow: Math.round(Number(/^M\S+ ([\d.]+)/.exec(head.d)![1]) - run!), onCanvas: label.rect.y >= 0 };
    };
    expect(ends({})).toEqual({ start: 18, arrow: 18, onCanvas: true });
    expect(ends({ title: undefined, subtitle: undefined, unit: undefined, margin: { top: 0 } })).toEqual({ start: 8, arrow: 8, onCanvas: true });
  });

  // A callout seat was measured in the regular face while variance, slope and waterfall drew it bold,
  // so the text ran past its seat and covered the neighbouring label (a minus sign lost under it).
  it('a callout seat holds the text as it is drawn', () => {
    const categories = ['North', 'South', 'East', 'West'].map((label) => ({ id: label.toLowerCase(), label }));
    const text = 'Largest step since the restatement';
    const specs = [
      { type: 'variance', data: { categories, series: [{ id: 'act', label: 'Actual', values: [120, 95, 140, 88] }, { id: 'ref', label: 'Reference', values: [100, 100, 100, 100] }] },
        options: { variant: 'integrated', variance: { of: 'act', vs: 'ref' }, size: { width: 480 } }, annotations: [{ kind: 'callout', at: { categoryId: 'north', seriesId: 'act' }, text }] },
      { type: 'slope', data: { categories: categories.slice(0, 2), series: [{ id: 'a', label: 'Alpha', values: [10, 14] }, { id: 'b', label: 'Beta', values: [12, 9] }] },
        options: { size: { width: 720 } }, annotations: [{ kind: 'callout', at: { categoryId: 'south', seriesId: 'a' }, text }] },
      { type: 'waterfall', data: { items: [{ id: 'a', label: 'Start', type: 'total', value: 100 }, { id: 'b', label: 'Gain', value: 30 }, { id: 'c', label: 'Loss', value: -20 }, { id: 'd', label: 'End', type: 'total', value: 110 }] },
        options: { size: { width: 480 } }, annotations: [{ kind: 'callout', at: 'b', text }] },
    ];
    const tooNarrow = specs.filter((spec) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest(spec as any) as any) as any;
      const label = geometry.labels.find((l: { id: string }) => l.id.startsWith('annotation:'));
      const node = geometry.scene.find((n: { id: string }) => n.id === `label:${label.id}`);
      const drawn = Math.max(...node.lines.map((line: string) => measureText(line, node.font).width));
      return label.rect.w + 0.5 < drawn;
    }).map((spec) => spec.type);
    expect(tooNarrow).toEqual([]);
  });

  // The bold seat measure also widened an arrow callout and the body under a headline, which print plain, so a callout that fits was moved to the notes.
  it('an arrow callout and a headline body keep the plain face and their seat', () => {
    const text = 'Restated after the audit of the Q3 numbers';
    const categories = ['North', 'South', 'East', 'West'].map((label) => ({ id: label.toLowerCase(), label }));
    const specs = [
      { type: 'variance', data: { categories, series: [{ id: 'act', label: 'Actual', values: [120, 95, 140, 88] }, { id: 'ref', label: 'Reference', values: [100, 100, 100, 100] }] },
        options: { variant: 'integrated', variance: { of: 'act', vs: 'ref' }, size: { width: 440 } }, annotations: [{ kind: 'callout', at: { categoryId: 'north', seriesId: 'act' }, text, arrow: true }] },
      { type: 'waterfall', data: { items: [{ id: 'a', label: 'Start', type: 'total', value: 100 }, { id: 'b', label: 'Gain', value: 30 }, { id: 'c', label: 'Loss', value: -20 }, { id: 'd', label: 'End', type: 'total', value: 110 }] },
        options: { title: 'Bridge', size: { width: 480 } }, annotations: [{ kind: 'callout', at: 'b', text, headline: 'Largest step ${value}' }] },
    ];
    const seen = specs.map((spec) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest(spec as any) as any) as any;
      const label = geometry.labels.find((l: { id: string }) => l.id.startsWith('annotation:'));
      const node = geometry.scene.find((n: { id: string }) => n.id === `label:${label.id}:body`) ?? geometry.scene.find((n: { id: string }) => n.id === `label:${label.id}`);
      return { type: spec.type, hidden: label.hidden, weight: node.font.weight };
    });
    expect(seen).toEqual([{ type: 'variance', hidden: undefined, weight: 400 }, { type: 'waterfall', hidden: undefined, weight: 400 }]);
  });

  // A callout seated in the strip under the axis, on top of the 45° names: a name claimed only a square at its anchor.
  it('a callout does not seat on a rotated category name', () => {
    const categories = ['Umsatzerlöse', 'Niedersachsen', 'Licence income', 'Abschreibungen'].map((label, i) => ({ id: `c${i}`, label }));
    const values = [[4.7, 4.4, null, 5.4], [2.7, -2.7, -2.7, 2.5], [3.1, 3.2, null, 2.8], [3.6, 3.5, 3.4, -3.3], [4.5, -4.7, -4.3, -4.7], [-3.2, 3.6, 3.4, 3.3], [6.3, -5.7, 5.6, 5.5], [2.5, 2.7, 3, 3.1]];
    const series = values.map((row, s) => ({ id: `s${s}`, label: `Series ${s}`, values: row }));
    const request = { type: 'column', data: { categories, series }, options: { title: 'Revenue by unit', subtitle: { measure: 'Revenue by unit', period: 'FY26' }, unit: 'pp', source: 'Invented data', locale: { language: 'de', decimal: ',', thousands: '.' }, variant: 'stacked', labelDensity: 'full', size: { width: 320 } },
      annotations: [{ kind: 'callout', at: { categoryId: 'c0', seriesId: 's0' }, text: 'Largest step since the restatement', preferSide: 'right' }] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const callout = geometry.labels.find((l: { id: string }) => l.id === 'annotation:callout-1');
    const onName = geometry.labels.filter((l: { kind: string; rotate?: number }) => l.kind === 'category' && l.rotate === -45).some((name: { id: string; rect: { x: number; y: number; w: number; h: number } }) => {
      const node = geometry.scene.find((n: { id: string }) => n.id === `label:${name.id}`);
      const length = Math.max(...node.lines.map((line: string) => measureText(line, node.font).width));
      const end = { x: name.rect.x + name.rect.w, y: name.rect.y + (node.font.size * 1.2 * Math.SQRT1_2) / 2 };
      return Array.from({ length: Math.ceil(length) }, (_, d) => ({ x: end.x - d * Math.SQRT1_2, y: end.y + d * Math.SQRT1_2 }))
        .some((p) => p.x > callout.rect.x && p.x < callout.rect.x + callout.rect.w && p.y > callout.rect.y && p.y < callout.rect.y + callout.rect.h);
    });
    expect(callout.hidden === undefined && onName).toBe(false);
  });

  // A callout on the last column took a free spot 4 px from a line's end value, and the two read as one label.
  it('a callout in a free spot keeps apart from a line end label', () => {
    const categories = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((label) => ({ id: label, label }));
    const request = { type: 'combo', data: { categories, series: [
      { id: 'orders', label: 'Orders', values: [120, 132, 128, 141, 150, 162] },
      { id: 'plan', label: 'Plan', kind: 'line', values: [125, 130, 135, 140, 145, 190] },
      { id: 'prior', label: 'Prior year', kind: 'line', values: [100, 105, 110, 118, 124, 180] }] },
      options: { unit: 'k', legend: 'auto', size: { width: 720 } },
      annotations: [{ kind: 'callout', at: 'Jun', text: 'Record month' }] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const labels = (layoutResolvedRequest(resolveChartRequest(request as any) as any) as any).labels as { id: string; hidden?: string; rect: { x: number; y: number; w: number; h: number } }[];
    const callout = labels.find((l) => l.id === 'annotation:callout-1')!;
    expect(callout.hidden).toBeUndefined();
    const air = (a: typeof callout.rect, b: typeof callout.rect) => Math.max(a.x - b.x - b.w, b.x - a.x - a.w, a.y - b.y - b.h, b.y - a.y - a.h);
    for (const end of labels.filter((l) => l.id.startsWith('point:') && l.id.endsWith(':Jun') && !l.hidden)) expect(air(callout.rect, end.rect)).toBeGreaterThanOrEqual(8);
  });

  // A callout on the first row of a narrow stacked bar was seated three rows down, with a long leader; it now sits within a row of its bar or goes to the notes.
  it('a bar callout seats within one row of its bar or goes to the notes', () => {
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];
    const categories = names.map((label) => ({ id: label, label }));
    const request = { type: 'bar', data: { categories, series: [
      { id: 'a', label: 'Filled', values: [310, 240, 190, 74, 38, 62, 45, 30, 12] },
      { id: 'b', label: 'Open', values: [32, 14, 9, 6, 5, 6, 7, 4, 3] }] },
      options: { variant: 'stacked', grandTotalLabels: true, size: { width: 480 } },
      annotations: [{ kind: 'callout', at: 'Alpha', text: '8 of the 12 positions open for over 90 days' }] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const byId = (id: string) => geometry.labels.find((l: { id: string }) => l.id === id);
    const callout = byId('annotation:callout-1');
    const [first, second] = [byId('category:Alpha'), byId('category:Bravo')];
    const pitch = second.rect.y - first.rect.y;
    const reach = callout.hidden === undefined ? Math.abs(callout.rect.y + callout.rect.h / 2 - (first.rect.y + first.rect.h / 2)) : 0;
    expect(reach).toBeLessThanOrEqual(pitch);
    // Beside a short bar with room to its right, the text wraps there and is drawn.
    const short = structuredClone(request);
    short.data.series[0]!.values = [20, 10, 20, 15, 38, 62, 45, 30, 100];
    short.options.size.width = 400;
    short.annotations[0]!.at = 'Bravo';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wrapped = (layoutResolvedRequest(resolveChartRequest(short as any) as any) as any).labels.find((l: { id: string }) => l.id === 'annotation:callout-1');
    expect(wrapped.hidden).toBeUndefined();
  });

  // A callout on the longest bar of a narrow chart sat beside the shorter bar of the next row and read as that row's note.
  it('a bar callout never sits nearer a neighbour row than its own', () => {
    const categories = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((label) => ({ id: label, label }));
    const request = { type: 'bar', data: { categories, series: [{ id: 'sales', label: 'Sales', values: [12, 35, 28, 49, 11] }] },
      options: { size: { width: 480 } },
      annotations: [{ kind: 'callout', at: { categoryId: 'Delta', seriesId: 'sales' }, text: 'Delta up 12% on a strong quarter', preferSide: 'right' }] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const labels = (layoutResolvedRequest(resolveChartRequest(request as any) as any) as any).labels as { id: string; hidden?: string; rect: { y: number; h: number } }[];
    const middle = (id: string) => { const { rect } = labels.find((l) => l.id === id)!; return rect.y + rect.h / 2; };
    const callout = labels.find((l) => l.id === 'annotation:callout-1')!;
    expect(callout.hidden).toBeUndefined();
    const own = Math.abs(middle('annotation:callout-1') - middle('category:Delta'));
    expect(own).toBeLessThanOrEqual(Math.min(...['Gamma', 'Epsilon'].map((id) => Math.abs(middle('annotation:callout-1') - middle(`category:${id}`)))));
  });

  // A tall canvas widened the rotated names until the row had no pitch left for a 45° line, so all but one name were dropped.
  it('a tall variance chart keeps its rotated category names at 400 px wide', () => {
    const names = ['Nordrhein-Westfalen (Rheinland)', 'Net revenue retention, enterprise', 'Sonstige betriebliche Aufwendungen', 'Zinsen und ähnliche Aufwendungen', 'Aufwendungen für bezogene Waren', 'Schleswig-Holstein und Hamburg', 'Pensionsrückstellungen, Inland', 'Research and development expenses', 'Sonstige betriebliche Erträge', 'Fremdleistungen Logistik Ausland', 'Instandhaltung und Reparaturen', 'Mecklenburg-Vorpommern'];
    const categories = names.map((label, i) => ({ id: `c${i}`, label }));
    const request = { type: 'variance', data: { categories, series: [
      { id: 'act', label: 'Actual', values: [178, 173.7, 182.1, 193.8, 204.9, 223.9, 243.9, 224.9, 200, 195.7, 190, 172.6] },
      { id: 'ref', label: 'Prior year', role: 'reference', values: [145.6, 190.1, 165.5, 215.2, 245.5, 201.3, 221, 242.1, 190, 168.3, 180, 164.5] }] },
      options: { variant: 'integrated', variance: { of: 'act', vs: 'ref' }, size: { width: 400, height: 560 } },
      annotations: [{ kind: 'callout', at: { categoryId: 'c0', seriesId: 'act' }, text: 'Largest step since the restatement', preferSide: 'right' }] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const drawn = geometry.labels.filter((l: { kind: string; hidden?: string }) => l.kind === 'category' && l.hidden === undefined).length;
    expect(drawn).toBe(names.length);
  });

  // A dot scatter reserved its y column for five round ticks but drew half-steps (5.5), so on a 280 pt slide the tick text started left of the canvas.
  it('scatter y ticks stay inside the canvas on a narrow slide', () => {
    const points = [[4, 3], [2, 5], [3, 5], [5, 2], [3, 4], [1, 5], [4, 4], [5, 1], [1, 3], [2, 2], [2, 4], [4, 1]]
      .map(([x, y], i) => ({ id: `p${i}`, label: `Risk ${i}`, x, y }));
    const request = {
      type: 'scatter',
      data: { points },
      options: { size: { width: 280, height: 396, unit: 'pt' }, title: 'T', unit: 'rating', axisTitles: { x: 'Likelihood', y: 'Impact' }, target: 'slide', quadrants: { x: { stat: 'median' }, y: { stat: 'median' } } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const ticks = geometry.scene.filter((node: { id?: string }) => String(node.id).startsWith('axis:y:tick:'));
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick.x).toBeGreaterThanOrEqual(0);
  });

  // One long first name set the rotated-name cap for the whole row, so a name that fits its own seat was cut with it.
  it('a rotated name that fits its seat is not cut for a long name elsewhere', () => {
    const names = ['Rhein0', 'Pensionsrückstellungen, Inland1', 'Nordrhein-Westfalen (Rheinland)2', 'Zinsen und ähnliche Aufwendungen3', 'Instandhaltung und Reparaturen4', 'Mecklenburg-Vorpommern5', 'Research and development expenses6', 'Fremdleistungen Logistik Ausland7', 'Zinsen und ähnliche Aufwendungen8', 'Aufwendungen für bezogene Waren9'];
    const request = { type: 'variance', data: { categories: names.map((label, i) => ({ id: `c${i}`, label })), series: [{ id: 'act', label: 'Actual', values: names.map((_, i) => 50 + i) }, { id: 'ref', label: 'Reference', role: 'reference', values: names.map(() => 52) }] },
      options: { variant: 'integrated', variance: { of: 'act', vs: 'ref' }, size: { width: 320, height: 480 } } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const node = geometry.scene.find((n: { id: string }) => n.id === 'label:category:c5');
    expect(node.lines).toEqual(['Mecklenburg-Vorpommern5']);
  });

  // A qualitative scatter wrapped its y title to four lines in a plot too short for it, so the title printed over the Higher and Lower end labels.
  it('a qualitative scatter plot too short for its y title drops the title and warns', () => {
    const points = [[4, 3], [2, 5], [3, 5], [5, 2]].map(([x, y], i) => ({ id: `p${i}`, label: `Case ${i}`, x, y }));
    const request = {
      type: 'scatter',
      data: { points },
      options: { size: { width: 300, height: 240, unit: 'pt' }, title: 'Cases that combine high value and low effort are the ones to start with now', subtitle: 'Matrix of use cases', qualitativeAxes: true, axisTitles: { x: 'Ease', y: 'Value impact of use case' }, footnotes: Array.from({ length: 4 }, (_, i) => `Note ${i + 1} is long enough to wrap onto several lines of the footer in a narrow chart.`), source: 'Illustrative data' },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const ids = geometry.scene.map((node: { id?: string }) => String(node.id));
    expect(geometry.plot.h).toBeLessThan(80);
    expect(ids).toContain('axis:y:high');
    expect(ids).not.toContain('axis:y:title');
    expect(geometry.warnings.map((w: { code: string }) => w.code)).toContain('axis-title-dropped');
  });

  // The y arrows are drawn from the plot centre toward Higher and Lower also when no y axis title is set.
  it('a tall qualitative scatter without a y title keeps both y arrows', () => {
    const points = [[4, 3], [2, 5], [3, 5], [5, 2]].map(([x, y], i) => ({ id: `p${i}`, label: `Case ${i}`, x, y }));
    const request = {
      type: 'scatter',
      data: { points },
      options: { size: { width: 400, height: 300, unit: 'pt' }, title: 'T', qualitativeAxes: true, axisTitles: { x: 'Ease' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const ids = geometry.scene.map((node: { id?: string }) => String(node.id));
    expect(ids).not.toContain('axis:y:title');
    expect(ids).toContain('axis:y:arrow-high');
    expect(ids).toContain('axis:y:arrow-low');
  });
  // A card that drops most value labels showed bare columns with no number and no scale to read them off.
  it('a column whose value labels drop draws the value axis unless valueAxis.show is false', () => {
    const cats = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, label: `Unit ${i + 1}` }));
    const request = (valueAxis?: { show: boolean }) => ({
      type: 'column',
      data: { categories: cats, series: [
        { id: 'a', label: 'North', values: cats.map((_, i) => (i % 4 === 1 ? 1000 : 750)) },
        { id: 'b', label: 'South', values: cats.map((_, i) => (i % 3 === 0 ? 1250 : 1500)) },
      ] },
      options: { target: 'dashboard', title: 'Revenue by unit', unit: 'EUR', format: '1.2bn', size: { width: 480 }, ...(valueAxis ? { valueAxis } : {}) },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ticks = (r: unknown) => (layoutResolvedRequest(resolveChartRequest(r as any) as any) as any).scene.filter((n: { id?: string }) => String(n.id).startsWith('axis:y:tick:')).length;
    expect(ticks(request())).toBeGreaterThan(1);
    expect(ticks(request({ show: false }))).toBe(0);
  });

  // A weekday name must not hide the selected peak's formatted value when the category axis shows months.
  it('prints the selected column peak value once with its weekday', () => {
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const spec = {
      type: 'column',
      data: {
        categories: Array.from({ length: 40 }, (_, i) => ({
          id: `d${i}`, date: new Date(Date.UTC(2026, 9, 18 + i)).toISOString().slice(0, 10), label: weekdays[i % 7],
        })),
        series: [{ id: 's', label: 'Revenue', format: '$1,234', values: [
          88, 116, 134, 131, 128, 84, 96, 87, 111, 128, 108, 110, 121, 104, 130, 93, 86, 111, 81, 137,
          133, 104, 107, 118, 128, 129, 80, 124, 260, 97, 126, 131, 94, 117, 140, 86, 137, 100, 81, 81,
        ] }],
      },
      options: { title: 'Daily orders', valueLabels: 'extremes', categoryAxis: { dateTicks: 'months' } },
    };
    const body = render({ spec, width: 420, return: ['svg'] }).body as { ok: boolean; svg: string };
    expect(body.ok).toBe(true);
    expect(Array.from(body.svg.matchAll(/>([^<>]*\$260)<\//g), match => match[1])).toEqual(['Sun $260']);
  });

  // The tallest stack printed its name with one segment's value ("W12 172") beside a total of 433.
  it('names the stack with the largest total and prints no segment value beside the name', () => {
    const week = (peak: number, single: number) => Array.from({ length: 20 }, (_, i) => (i === 11 ? peak : i === 4 ? single : 30 + (i % 7)));
    const spec = { type: 'column', data: { categories: Array.from({ length: 20 }, (_, i) => `W${i + 1}`), series: [
      { id: 'online', label: 'Online', values: week(165, 180) }, { id: 'stores', label: 'Stores', values: week(172, 1) }, { id: 'partners', label: 'Partners', values: week(96, 1) },
    ] }, options: { variant: 'stacked', size: { width: 340 } } };
    const labels = (layoutResolvedRequest(resolveChartRequest(spec as never)) as any).labels.filter((label: any) => !label.hidden);
    expect(labels.filter((label: any) => label.id.startsWith('extreme:')).map((label: any) => label.text)).toEqual(['W12']);
    expect(labels.find((label: any) => label.id === 'grandTotal:W12').text).toBe('433');
    // The largest stack last: its name stood where the latest plan value prints, and that value went missing.
    const last = { type: 'column', data: { categories: Array.from({ length: 16 }, (_, i) => `W${i + 1}`), series: [
      { id: 'a', label: 'A', values: [50, 82, 69, 62, 52, 52, 62, 79, 76, 90, 89, 79, 61, 66, 95, 94] }, { id: 'b', label: 'B', values: [58, 84, 83, 74, 55, 49, 50, 75, 89, 96, 94, 76, 64, 76, 81, 95] },
      { id: 'pl', label: 'Plan', role: 'reference', values: [111, 166, 149, 133, 101, 96, 113, 147, 170, 190, 185, 152, 131, 144, 182, { number: 180, label: '${value}' }] },
    ] }, options: { variant: 'stacked', size: { width: 340 } } };
    expect((layoutResolvedRequest(resolveChartRequest(last as never)) as any).labels.find((label: any) => label.id === 'tick:pl:W16').hidden).toBeUndefined();
  });

  // The highest column printed its name and hid its number, although lower columns printed theirs.
  it('prints the value of the most extreme column with its name', () => {
    const texts = (width: number, height: number, names: string[], values: number[], options = {}) => (layoutResolvedRequest(resolveChartRequest({ type: 'column',
      data: { categories: names, series: [{ id: 'orders', label: 'Orders', values }] }, options: { size: { width, height }, ...options } } as never)) as any).labels
      .filter((label: any) => !label.hidden && label.kind === 'annotation').map((label: any) => label.text);
    const week = (at: number) => Array.from({ length: 30 }, (_, i) => (i === at ? 146 : 60 + ((i * 17) % 50)));
    const weeks = week(0).map((_, i) => `W${i + 1}`);
    expect(texts(480, 320, weeks, week(27))).toEqual(['W28 146']);
    expect(texts(480, 320, weeks, week(29))).toEqual(['W30 146']);
  });

  // The key showed the series colour although each drawn column had its own fill, so no mark matched the key.
  it.each(['column', 'bar', 'combo'])('keys a series in the fill most of its marks wear when none wears the series colour (%s)', (type) => {
    const [grey, red] = ['#8a8f98', '#c0392b'];
    const keyFill = (fills: (string | undefined)[]) => {
      const layout = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: ['a', 'b', 'c', 'd'], series: [
        { id: 'net', label: 'Net', values: fills.map((fill, i) => ({ number: i + 2, ...(fill ? { fill } : {}) })) },
        { id: 'other', label: 'Other', values: [3, 5, 4, 6], ...(type === 'combo' ? { kind: 'line' } : {}) },
      ] }, options: { legend: 'top' } } as never)) as any;
      const { swatchNodeId } = layout.legend.items.find((item: any) => item.id === 'net');
      return layout.scene.find((node: any) => node.id === swatchNodeId).fill.css;
    };
    expect(keyFill([red, red, red, red])).toBe(red);
    expect(keyFill([red, grey, grey, red])).toBe(red);
    expect(keyFill([red, grey, grey, grey])).toBe(grey);
    expect(keyFill([red, red, red, undefined])).toBeUndefined();
  });

  // A fill that equals the series colour in the light theme only kept the series colour in the key after a repaint to dark.
  it.each(['column', 'bar', 'combo'])('keys a series in the same fill in a light and a dark theme (%s)', (type) => {
    const [first, red] = ['#075A8E', '#c0392b'];
    const keyFill = (theme: string) => {
      const layout = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: ['a', 'b', 'c', 'd'], series: [
        { id: 'net', label: 'Net', values: [first, red, red, red].map((fill, i) => ({ number: i + 2, fill })) },
        { id: 'other', label: 'Other', values: [3, 5, 4, 6], ...(type === 'combo' ? { kind: 'line' } : {}) },
      ] }, options: { legend: 'top' }, theme } as never)) as any;
      return layout.scene.find((node: any) => node.id === layout.legend.items.find((item: any) => item.id === 'net').swatchNodeId).fill.css;
    };
    expect([keyFill('standard'), keyFill('standard-dark')]).toEqual([red, red]);
  });

  // A series with values only in the running month had a hatched key beside the hatched key of that month.
  it.each(['column', 'bar'])('keys a series of the running period alone without that period\'s hatch (%s)', (type) => {
    const layout = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: [{ id: 'jan' }, { id: 'feb' }, { id: 'mar', partial: true }], series: [
      { id: 'core', label: 'Core', values: [40, 45, 20] }, { id: 'new', label: 'New line', values: [null, null, 12] },
    ] }, options: { variant: 'stacked', legend: 'top' } } as never)) as any;
    const key = layout.legend.items.find((item: any) => item.id === 'new');
    expect(layout.scene.find((node: any) => node.id === key.swatchNodeId).pattern).toBeUndefined();
  });

  // A highlighted column of a dense chart printed no value beside a taller column, while plain columns printed theirs.
  it.each([[1, 14], [-1, 18]])('raises a highlighted value clear of a much taller neighbour on a leader (sign %i)', (sign, at) => {
    const values = [80, 99, 104, 91, 71, 58, 63, 83, 102, 106, 93, 73, 60, 66, 85, 104, 109, 95, 75, 63, 69, 88, 107, 111, 97, 77, 65, 71, 91, 109, 113].map((v) => v * sign);
    const labels = (options: object) => (layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: values.map((_, i) => `D${i + 1}`), series: [{ id: 'a', label: 'Orders', values }] }, options: { ...options, size: { width: 480 } } } as never)) as any).labels.filter((l: any) => l.kind === 'point' && !l.hidden);
    const value = labels({ highlight: [`D${at + 1}`] }).find((l: any) => l.owner.categoryId === `D${at + 1}`);
    expect(value?.leader).toBeDefined();
  });

  // A crowded stack prints every second total by position, so the highest, first or last total went missing though the space over its column was free,
  // and a pin on a missing total did nothing and said nothing.
  it('prints the highest and first total of a thinned stack and answers a pin on a total it leaves out', () => {
    const own = [20, 22, 21, 25, 24, 23, 26, 30, 28, 27, 26, 25, 30, 32, 50, 29, 31, 33, 30, 28];
    const draw = (options: object) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: own.map((_, i) => `d${i + 1}`), series: [
      { id: 'a', label: 'a', values: own }, { id: 'b', label: 'b', values: own.map(() => 5) },
    ] }, options: { variant: 'stacked', size: { width: 420, height: 260 }, ...options } } as never)) as any;
    const printed = (layout: any) => layout.labels.filter((l: any) => l.kind === 'grandTotal' && !l.hidden).map((l: any) => l.owner.categoryId);
    const plain = printed(draw({}));
    expect(plain).toEqual(expect.arrayContaining(['d1', 'd15', 'd20']));
    expect(plain).not.toContain('d3');
    // A target line keeps its caption and the highest total.
    const target = draw({ annotations: [{ kind: 'valueLine', value: 33, label: 'Target' }] });
    expect(printed(target)).toContain('d15');
    expect(target.labels.some((l: any) => /^Target/.test(l.text) && !l.hidden)).toBe(true);
    expect(printed(draw({ labelPlacements: { 'grandTotal:d3': 'aboveStack' } }))).toEqual(expect.arrayContaining([...plain, 'd3']));
    const wrong = draw({ labelPlacements: { 'grandTotal:d3': 'nowhere' } });
    expect(wrong.warnings).toContainEqual(expect.objectContaining({ code: 'unknown-slot' }));
  });

  // The plot edge pushed the first and last total of a narrow stack between two columns, so a reader could not tell which column each belongs to.
  it.each(['column', 'combo'])('leads a total that the plot edge moves off its column back to it (%s)', (type) => {
    const own = [9120, 4380, 8720, 3910, 6650, 9840, 3630, 6990, 3570, 6210, 3880, 4020, 6340, 8960, 4210, 6950];
    const layout = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: own.map((_, i) => `d${i + 1}`), series: [
      { id: 'a', label: 'a', values: own }, { id: 'b', label: 'b', values: own.map(() => 4020) },
    ] }, options: { size: { width: 340 }, ...(type === 'column' ? { variant: 'stacked' } : {}) } } as never)) as any;
    for (const id of ['d1', 'd16']) {
      const total = layout.labels.find((l: any) => l.id === `grandTotal:${id}`);
      const column = layout.scene.find((n: any) => n.t === 'rect' && n.owner?.categoryId === id && n.owner.seriesId === 'b').rect;
      const center = column.x + column.w / 2;
      expect(total.hidden).toBeUndefined();
      expect(Math.abs(total.rect.x + total.rect.w / 2 - center)).toBeGreaterThan(column.w / 2);
      expect(total.leader?.d.match(/-?[\d.]+/g).map(Number)).toEqual([expect.closeTo(center, 1), expect.closeTo(column.y, 1), expect.closeTo(center, 1), expect.any(Number)]);
    }
  });

  // The line to the last column ran up through the arrow of a difference that ends on that column, and the total stood above the arrow.
  it.each(['column', 'combo'])('keeps a shifted total under the arrow that ends on its column (%s)', (type) => {
    const own = [9120, 4380, 8720, 3910, 6650, 9840, 3630, 6990, 3570, 6210, 3880, 4020, 6340, 8960, 4210, 6950];
    const layout = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: own.map((_, i) => `d${i + 1}`), series: [
      { id: 'a', label: 'a', values: own }, { id: 'b', label: 'b', values: own.map(() => 4020) },
    ] }, annotations: [{ kind: 'diff', from: 'd1', to: 'd16' }], options: { size: { width: 390, height: 300 }, ...(type === 'column' ? { variant: 'stacked' } : {}) } } as never)) as any;
    const total = layout.labels.find((l: any) => l.id === 'grandTotal:d16');
    const head = layout.debug.occupied.find((o: any) => o.part === 'arrowHead').rect;
    expect(total.hidden).toBeUndefined();
    expect(total.leader).toBeUndefined();
    expect(total.rect.y).toBeGreaterThanOrEqual(head.y + head.h);
  });

  // One plan value of twelve printed left of the first column and read as a number of the axis.
  it('prints all values of a plan series on a column chart or none', () => {
    const plan = [820, 860, 910, 940, 1000, 1020, 1050, 1100, 1140, 1170, 1220, 1250];
    const printed = (width: number, options: object = {}, first: unknown = 820) => (layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: plan.map((_, i) => `m${i + 1}`), series: [
      { id: 'ac', label: 'Actual', values: [840, 870, 900, 950, 980, 1010, 1060, 1090, 1130, 1180, 1210, 1260] }, { id: 'pl', label: 'Plan', role: 'reference', values: [first, ...plan.slice(1)] },
    ] }, options: { title: 'T', size: { width }, ...options } } as never)) as any).labels.filter((l: any) => l.id.startsWith('tick:pl:') && !l.hidden).map((l: any) => l.owner.categoryId);
    expect(printed(720)).toEqual([]);
    expect(printed(1300)).toHaveLength(12);
    // A value the author pins or words stays.
    expect(printed(720, { labelPlacements: { 'tick:pl:m1': 'leftOfTick' } })).toEqual(['m1']);
    expect(printed(720, {}, { number: 820, label: '${value}' })).toEqual(['m1']);
  });

  // The total 37 stood on a long leader over the next column of 54 and read as its value.
  it('leaves out a total that would stand on a leader over a taller column without a total', () => {
    const twenty = [20, 22, 21, 25, 24, 23, 26, 30, 28, 27, 26, 25, 30, 32, 29, 29, 31, 33, 30, 28];
    const draw = (values: number[], rest: number, size: object, options: object = {}) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: values.map((_, i) => `d${i + 1}`), series: [
      { id: 'a', label: 'a', values }, { id: 'b', label: 'b', values: values.map(() => rest) },
    ] }, options: { variant: 'stacked', size, ...options } } as never)) as any;
    const total = (layout: any, day: string) => layout.labels.find((l: any) => l.id === `grandTotal:${day}`);
    const days = [...twenty.slice(0, 14), 50, ...twenty.slice(15), ...twenty, ...twenty];
    const daily = draw(days, 5, { width: 420, height: 260 });
    expect(total(daily, 'd14')).toMatchObject({ text: '37', hidden: expect.any(String) });
    expect(total(daily, 'd15').hidden).toBeUndefined();
    // An authored pin keeps the seat.
    expect(total(draw(days, 5, { width: 420, height: 260 }, { labelPlacements: { 'grandTotal:d14': 'aboveNeighbours' } }), 'd14').hidden).toBeUndefined();
    // The last total comes back after the others: it takes no such seat either.
    const last = draw([...twenty.slice(0, 18), 45, 28].map(value => value * 10), 50, { width: 380, height: 260 });
    expect(total(last, 'd19').hidden).toBeUndefined();
    expect(total(last, 'd20').hidden).toBe('collision');
  });

  // A last week with one known part has the same number for the part and the total: the chart did not draw at all.
  it('draws a crowded stack whose last column has one known part', () => {
    const labels = (layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: Array.from({ length: 16 }, (_, i) => `W${i + 1}`), series: [
      { id: 'on', label: 'Online', values: [292, 358, 451, 337, 321, 286, 308, 435, 550, 462, 473, 401, 320, 323, 458, null] }, { id: 'st', label: 'Stores', values: [392, 611, 722, 590, 434, 375, 410, 579, 708, 778, 594, 652, 539, 607, 653, 930] },
      { id: 'pl', label: 'Plan', role: 'reference', values: [686, 984, 1203, 958, 804, 642, 741, 1071, 1293, 1172, 1136, 1120, 799, 978, 1157, 872] },
    ] }, options: { variant: 'stacked', labelDensity: 'full', size: { width: 340 } } } as never)) as any).labels;
    expect(labels.some((label: any) => label.owner.categoryId === 'W16' && label.text === '930')).toBe(true);
  });

  // The change arrow over a net total made the plot smaller, and a value then too thin for its segment was lost.
  it('a net total takes no room that costs a segment its value', () => {
    const { data } = getFixtures('column').find((f) => f.id === 'net-ticks-on-core')!;
    const { labels } = layoutResolvedRequest(resolveChartRequest({ type: 'column', data, annotations: [{ kind: 'diff', from: { categoryId: 'q1' }, to: { categoryId: 'q5' } }],
      options: { variant: 'stacked', netLine: { seriesId: 'core', connectors: false }, size: { width: 380, height: 280 } } } as never)) as any;
    expect(labels.find((label: { id: string }) => label.id === 'segment:headwinds:q4').hidden).toBeUndefined();
  });

  // "Net 4.9" stood over the next column and hid that column's own total, so it read as its value.
  it.each(['column', 'combo'])('a net total in narrow gaps stands over its own column (%s)', (type) => {
    const base = [15, 12, 9, 6, 5.4, 5.8, 3.9, 3.6, 3.4, 3.5, 2.9, 2.3];
    const spec = { type, data: { categories: base.map((_, i) => `T${i + 1}`), series: [
      { id: 'a', label: 'Own', values: base }, { id: 'b', label: 'Change', values: base.map((_, i) => (i === 5 ? -0.9 : 0.3)) },
      ...(type === 'combo' ? [{ id: 'l', label: 'Rate', kind: 'line', values: base.map(() => 0.5) }] : []),
    ] }, options: { ...(type === 'column' ? { variant: 'stacked' } : {}), size: { width: 560 } } };
    const labels = (layoutResolvedRequest(resolveChartRequest(spec as never)) as any).labels;
    const at = (id: string) => labels.find((label: any) => label.id === id && !label.hidden).rect;
    const middle = (id: string) => at(id).x + at(id).w / 2;
    const pitch = middle('category:T7') - middle('category:T6');
    expect(Math.abs(middle('grandTotal:T6') - middle('category:T6'))).toBeLessThan(pitch / 4);
    expect(Math.abs(middle('grandTotal:T7') - middle('category:T7'))).toBeLessThan(pitch / 4);
  });

  // A grouped chart with thinned values needs no discarded label solve before it draws its axis.
  it('solves thinned grouped values only with the fallback axis', () => {
    const data = {
      categories: Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, label: `Category ${i + 1}` })),
      series: ['a', 'b', 'c', 'd'].map((id, i) => ({ id, values: Array.from({ length: 12 }, (_, j) => 20 + i + j) })),
    };
    const solve = vi.spyOn(labelSolver, 'solveLabels');
    try {
      const options = { title: 'Values by category', size: { width: 480, height: 320 } };
      layoutColumn(data, { ...options, valueAxis: { show: true } });
      const withAxis = solve.mock.calls.length;
      solve.mockClear();
      const automatic = layoutColumn(data, options);
      expect(automatic.scene.some(node => node.id?.startsWith('axis:y:tick:'))).toBe(true);
      expect(solve.mock.calls.length).toBe(withAxis);
    } finally {
      solve.mockRestore();
    }
  });

  // Eight diverging panels on a wide slide sent five net scores to a note: "Netto +20,9 (+7,9)" was wider than a panel.
  it('a diverging slope prints every net score and defines the net once in the key', () => {
    const names = ['Subscription revenue, annual plans', 'Professional services, fixed price', 'Training and certification', 'Other revenue abroad',
      'Consulting and implementation', 'Maintenance and repair', 'Managed services and support', 'Enterprise software licences'];
    const series = names.map((label, i) => ({ id: `g${i}`, label, values: [53.85 - i * 4.3, 58.54 - i * 4.9], negative: [6.697 + i * 2.1, 16.82 + i * 1.7] }));
    const request = {
      type: 'slope',
      data: { categories: [{ id: 'fy24', label: 'FY24' }, { id: 'fy26', label: 'FY26' }], series },
      options: { title: 'T', target: 'slide', size: { width: 888, height: 396, unit: 'pt' }, locale: { language: 'de' }, variant: 'diverging', diverging: { labels: { positive: 'Besser', negative: 'Schlechter' } } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const nets = geometry.labels.filter((l: { id: string }) => /^total:g\d:net$/.test(l.id));
    expect(nets.filter((l: { hidden?: unknown }) => !l.hidden)).toHaveLength(8);
    const key = geometry.labels.find((l: { id: string }) => l.id === 'legend:net:0');
    expect(key && !key.hidden).toBe(true);
  });

  // A diverging slope hatched a small-base panel and said why only in a hidden note, so the hatch had no key.
  it('a diverging slope keys its hatched low-base panel, and only when one is drawn', () => {
    const lay = (n: number) => layoutResolvedRequest(resolveChartRequest({
      type: 'slope',
      data: { categories: [{ id: 'a', label: 'Wave 1' }, { id: 'b', label: 'Wave 2' }], series: [{ id: 'g', label: 'Group', values: [60, 55], negative: [15, 22], n: [n, n] }] },
      options: { variant: 'diverging', diverging: { minBase: 30 } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any) as any) as any;
    const keyed = (g: { labels: { id: string; text?: string; hidden?: unknown }[] }) => g.labels.find((l) => l.id === 'series:n < 30');
    expect(keyed(lay(18))?.hidden).toBeFalsy();
    expect(keyed(lay(18))?.text).toBe('n < 30');
    expect(keyed(lay(120))).toBeUndefined();
  });

  // The area key does not wrap, so with two long area names the low-base key ran past the card edge and its label was hidden.
  it('a diverging slope with long area names keeps its low-base key inside the card', () => {
    const request = {
      type: 'slope',
      data: { categories: [{ id: 'a', label: 'Wave 1' }, { id: 'b', label: 'Wave 2' }], series: [{ id: 'g', label: 'Group', values: [60, 55], negative: [15, 22], n: [18, 18] }] },
      options: { variant: 'diverging', diverging: { minBase: 30, labels: { positive: 'Very favourable respondents', negative: 'Very unfavourable respondents' } } },
      size: { width: 400, height: 500 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lay = layoutResolvedRequest(resolveChartRequest(request) as any) as any;
    const key = lay.labels.find((l: { id: string }) => l.id === 'series:n < 30');
    expect(key?.hidden).toBeFalsy();
    const swatch = lay.scene.find((n: { id?: string }) => n.id === 'legend:lowBase');
    expect(swatch.rect.x + swatch.rect.w).toBeLessThanOrEqual(400);
    expect(key.rect.x + key.rect.w).toBeLessThanOrEqual(400);
  });

  // With the low-base key on its own row and the period key still beside the areas, the net definition sat on the low-base row and the solver hid the hatch key as a collision.
  it('a diverging slope seats the net definition below an own-row low-base key', () => {
    const request = {
      type: 'slope',
      data: { categories: [{ id: 'a', label: '1' }, { id: 'b', label: '2' }], series: [{ id: 'g', label: 'Group', values: [60, 55], negative: [15, 22], n: [18, 18] }] },
      options: { variant: 'diverging', diverging: { minBase: 1000, labels: { positive: 'Favourable responses', negative: 'Unfavourable responses' } } },
      size: { width: 400, height: 500 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lay = layoutResolvedRequest(resolveChartRequest(request) as any) as any;
    const key = lay.labels.find((l: { id: string }) => l.id === 'series:n < 1,000');
    const net = lay.labels.find((l: { id: string }) => l.id === 'legend:net:0');
    expect(key.hidden).toBeFalsy();
    expect(net.rect.y).toBeGreaterThanOrEqual(key.rect.y + key.rect.h);
  });

  // At 320 px the period key with two long names did not wrap, so the second name ran past the plot and was dropped.
  it('a diverging slope stacks a period key too wide for its row, and keeps both names', () => {
    const request = {
      type: 'slope',
      data: { categories: [{ id: 'a', label: 'Fiscal year 2025 second half' }, { id: 'b', label: 'Fiscal year 2026 second half' }],
        series: [{ id: 'g', label: 'Group', values: [60, 55], negative: [15, 22] }, { id: 'h', label: 'Other group', values: [50, 58], negative: [20, 12] }] },
      options: { variant: 'diverging', size: { width: 320, height: 600 } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lay = layoutResolvedRequest(resolveChartRequest(request) as any) as any;
    for (const id of ['legend:period:0', 'legend:period:1']) {
      const label = lay.labels.find((l: { id: string }) => l.id === id);
      expect(label?.hidden, id).toBeFalsy();
      expect(label.rect.x + label.rect.w, id).toBeLessThanOrEqual(320);
    }
  });

  // An unsized sparkline with a title kept its 176 px card on slide, so the title wrapped one word a line and was cut.
  it('an unsized sparkline on slide is as wide as its title and keeps 320 px for a short one', () => {
    const request = (title: string) => ({
      type: 'sparkline',
      data: { values: [11.2, 11.6, 11.1, 12, 12.4, 12.1, 12.9, 13.4, 13.1] },
      options: { title, target: 'slide' },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lay = (title: string) => layoutResolvedRequest(resolveChartRequest(request(title) as any) as any) as any;
    const long = lay('Orders climb into August and ease to 13.1k in September');
    expect(long.size.width).toBeGreaterThan(176);
    expect(long.frame.titleLines).toBe(1);
    expect(long.warnings.some((w: { code: string }) => w.code === 'frame-title-truncated')).toBe(false);
    expect(lay('Orders').size.width).toBe(320);
  });

  // At 176 px a framed sparkline wrapped its title and source word by word and its two end names touched; on a
  // 480 px dashboard card the line stayed in the 36 px tile band and read flat.
  it('a framed sparkline defaults to 320 px and a framed card from 320 px draws the scaled line band', () => {
    const request = (options: object) => ({
      type: 'sparkline',
      data: { values: [15.9, 14.5, 13.9, 13.4, 13.9, 14.2, 15.4, 16.1, 15.7, 15.4, 14.8, 15], labels: ['Jan 24', 'Feb 24', 'Mar 24', 'Apr 24', 'May 24', 'Jun 24', 'Jul 24', 'Aug 24', 'Sep 24', 'Oct 24', 'Nov 24', 'Dec 24'] },
      options: { endLabels: 'ends', valueLabel: 'last', ...options },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lay = (options: object) => layoutResolvedRequest(resolveChartRequest(request(options) as any) as any) as any;
    expect(lay({ source: 'Invented data' }).size.width).toBe(320);
    expect(lay({}).size.width).toBe(176);
    const card = lay({ title: 'Trend', target: 'dashboard', size: { width: 480 } });
    const old = lay({ title: 'Trend', target: 'dashboard', size: { width: 480, height: 158 } });
    expect(card.size.height).toBeGreaterThan(old.size.height + 40);
    expect(old.size.height).toBe(158);
  });

  // A framed sparkline has no axis, so it printed only its last value and its high: a line that fell below zero
  // never said so. valueLabel 'last' also prints the low, the first value and the reference; 'last-and-high' keeps the old pair.
  it('a framed sparkline names its low, first value and reference, and last-and-high keeps the old pair', () => {
    const request = (valueLabel: string) => ({
      type: 'sparkline',
      data: { values: [-2.7, 2.6, -2.5, 2.55, 2.7, 2.9, 2.7, 2.6, -2.7, 3.0, -2.9, 2.88] },
      options: { title: 'Trend', size: { width: 520 }, valueLabel, reference: 1 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ids = (valueLabel: string) => (layoutResolvedRequest(resolveChartRequest(request(valueLabel) as any) as any) as any).labels
      .filter((l: { hidden?: unknown }) => !l.hidden).map((l: { id: string }) => l.id);
    expect(ids('last')).toEqual(expect.arrayContaining(['spark:last', 'spark:high', 'spark:low', 'spark:first', 'spark:referenceValue']));
    expect(ids('last-and-high')).toEqual(expect.arrayContaining(['spark:last', 'spark:high']));
    expect(ids('last-and-high').some((id: string) => /low|first|referenceValue/.test(id))).toBe(false);
  });

  // A bar row name stopped at three lines and was cut with an ellipsis although its row held a fourth line.
  it('a bar name that would be cut at three lines takes a fourth when the row holds it', () => {
    const request = {
      type: 'bar',
      data: { categories: [
        { id: 'a', label: 'Customers who cancelled within the first ninety days after a price change and who named the new billing cycle as the main reason' },
        { id: 'b', label: 'Renewals' },
        { id: 'c', label: 'New sign-ups' },
      ], series: [{ id: 's', label: 'Share', values: [32, 51, 44] }] },
      options: { title: 'Cancellation reasons', size: { width: 360, height: 300, unit: 'pt' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const name = geometry.labels.find((l: { id: string }) => l.id === 'category:a');
    expect(name.title).toBeUndefined();
    expect(name.lines).toHaveLength(4);
  });

  // The fourth line counted a row as the canvas over the row count, but a gap after a row takes steps of its own,
  // so the chart minimum passed the pinned height and the size was refused where the chart drew before.
  it('a fourth name line does not push a chart with gapAfter rows over its pinned height', () => {
    const long = 'Customers who cancelled within the first ninety days after a price change and who named the new billing cycle as the main reason';
    const request = {
      type: 'bar',
      data: { categories: [
        { id: 'a', label: long, gapAfter: true },
        { id: 'b', label: 'Renewals', gapAfter: true },
        { id: 'c', label: 'New sign-ups', gapAfter: true },
        { id: 'd', label: 'Upgrades' },
      ], series: [{ id: 's', label: 'Share', values: [32, 51, 44, 27] }] },
      options: { title: 'Cancellation reasons', size: { width: 360, height: 260, unit: 'pt' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(canDraw(request as any)).toMatchObject({ ok: true });
  });

  // A fixed 28 px row floor refused a 12-row board on a full slide, where a row name needs about 24 px.
  it('a 12-row status board draws on a full slide', () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(i + 1));
    const request = {
      type: 'status',
      data: {
        rows: ids.map((id) => ({ id: `r${id}`, label: `Workstream ${id}` })),
        columns: ids.map((id) => ({ id: `c${id}`, label: `Week ${id}` })),
        cells: ids.flatMap((r) => ids.map((c) => ({ row: `r${r}`, col: `c${c}`, state: (Number(r) + Number(c)) % 3 ? 'g' : 'r' }))),
      },
      options: { title: 'Delivery status', states: [{ id: 'g', label: 'On track', tone: 'good' }, { id: 'r', label: 'Off track', tone: 'bad' }], target: 'slide', size: { width: 888, height: 396, unit: 'pt' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(canDraw(request as any)).toMatchObject({ ok: true });
  });

  // The pyramid charged every row a full line box for names and values, so a 21-band pyramid
  // was refused on a full slide. A pinned row now charges the ink of its text and steps its type once.
  it('a 21-band pyramid draws every label on a full slide', () => {
    const bands = Array.from({ length: 21 }, (_, i) => ({ id: `b${i}`, from: i * 5, to: i * 5 + 5, label: `${i * 5}-${i * 5 + 4}` }));
    const request = {
      type: 'pyramid',
      data: {
        bands,
        groups: [
          { id: 'a', label: 'Men', values: bands.map((_, i) => 1000 + i * 20) },
          { id: 'b', label: 'Women', values: bands.map((_, i) => 1500 + i * 30) },
        ],
      },
      options: { title: 'Structure by band', target: 'slide', size: { width: 888, height: 396, unit: 'pt' } },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(canDraw(request as any)).toMatchObject({ ok: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    expect(geometry.labels.filter((l: { hidden?: unknown }) => l.hidden !== undefined)).toEqual([]);
  });
  // labelDensity 'full' on a status board dropped every cell name without a word at phone width, so the
  // reader got a board that ignored the request. The names now step down the type scale first, and
  // names that still do not fit warn and appear in the omissions.
  it('a status board with labelDensity full steps its names down, then names the ones it cannot draw', () => {
    const board = (id: string, width: number) => {
      const fixture = getFixtures('status').find((f) => f.id === id)!;
      const spec = { type: 'status', data: structuredClone(fixture.data), options: { ...structuredClone(fixture.options ?? {}), labelDensity: 'full', target: 'dashboard', size: { width } } };
      const body = render({ spec, return: ['reading'] }).body as { warnings: { code: string; severity: string }[]; reading: { omissions: { labelId: string }[] } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest(spec as any) as any) as any;
      return { body, geometry };
    };
    const narrow = board('programme-rollout-rag', 358);
    expect(narrow.body.reading.omissions.map((o) => o.labelId).sort()).toEqual(['stateName:amber', 'stateName:green', 'stateName:red']);
    expect(narrow.body.warnings.some((w) => w.code === 'label-hidden' && w.severity === 'warn')).toBe(true);
    // A width where the full-size names do not fit but the one smaller type step does.
    const stepped = board('programme-rollout-rag', 500);
    expect(stepped.body.reading.omissions).toEqual([]);
    expect(stepped.geometry.labels.filter((l: { id: string; hidden?: unknown }) => l.id.startsWith('state:') && !l.hidden).length).toBeGreaterThan(0);
    // A board of hundreds of cells reports one entry per state, not one per cell: a request per cell cost five times the layout time.
    const wide = board('central-bank-decisions', 1000);
    expect(wide.body.reading.omissions.map((o) => o.labelId).filter((id) => id.startsWith('stateName:')).sort()).toEqual(['stateName:cut', 'stateName:hike', 'stateName:hold']);
  });

  // A zero actual against a negative reference kept a solid cap that read as filled from zero to the reference, though the actual fills none of it.
  it('an integrated variance zero actual draws an outline cap against a reference on either side', () => {
    const request = { type: 'variance', data: { categories: [{ id: 'up', label: 'Up' }, { id: 'down', label: 'Down' }], series: [
      { id: 'act', label: 'Actual', values: [0, 0] }, { id: 'ref', label: 'Plan', role: 'reference', values: [100, -100] }] },
      options: { variant: 'integrated', variance: { of: 'act', vs: 'ref' } } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const geometry = layoutResolvedRequest(resolveChartRequest(request as any) as any) as any;
    const caps = geometry.scene.filter((node: { part?: string }) => node.part === 'cap').map((node: { id: string; pattern?: string }) => [node.id, node.pattern]);
    expect(caps).toEqual([['mark:cap:up', 'hollow'], ['mark:cap:down', 'hollow']]);
  });

  // `labels: false` took the only scale with the value labels: histogram bin edges, bullet band names
  // and edge numbers, and every number of a pyramid. A pinned pyramid height that holds the rows but not
  // the axis under them still draws, without the axis and with a warning that names the height that keeps it.
  it('labels false keeps histogram bin edges, bullet band names and a pyramid value axis', () => {
    const draw = (type: string, id: string, size?: { width: number; height: number }) => {
      const fixture = getFixtures(type).find((f) => f.id === id)!;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const geometry = layoutResolvedRequest(resolveChartRequest({ type, data: structuredClone(fixture.data), options: { ...structuredClone(fixture.options ?? {}), labels: false, ...(size ? { size } : {}) } } as any) as any) as any;
      const texts: string[] = geometry.scene.flatMap((node: { t: string; lines?: string[] }) => (node.t === 'text' ? node.lines ?? [] : []));
      return { geometry, texts, shown: geometry.labels.filter((l: { hidden?: unknown }) => !l.hidden).map((l: { text: string }) => l.text) };
    };
    expect(draw('histogram', 'cycle-time-days').shown).toEqual(expect.arrayContaining(['1', '7', '13']));
    expect(draw('bullet', 'four-band-neutral-ladder').shown).toEqual(expect.arrayContaining(['Poor', 'Leading', '$0', '$50']));
    const pyramid = draw('pyramid', 'workforce-tenure-gender');
    expect(pyramid.geometry.axes.filter((axis: { axis: string }) => axis.axis === 'x')).toHaveLength(2);
    expect(pyramid.texts).toContain('10%');
    const tight = draw('pyramid', 'workforce-tenure-gender', { width: 900, height: 240 });
    expect(tight.geometry.warnings.map((w: { code: string }) => w.code)).toContain('value-axis-dropped');
    expect(tight.geometry.axes.filter((axis: { axis: string }) => axis.axis === 'x')).toHaveLength(0);
    expect(tight.geometry.scene.length).toBeGreaterThan(0);
    const keep = Number(/at least (\d+)px/.exec(tight.geometry.warnings.find((w: { code: string }) => w.code === 'value-axis-dropped').suggest)![1]);
    expect(draw('pyramid', 'workforce-tenure-gender', { width: 900, height: keep }).geometry.axes.filter((axis: { axis: string }) => axis.axis === 'x')).toHaveLength(2);
  });

  // A measure that says "percent" or "percentage" already names the % unit, so the subtitle must not add " in %".
  it('adds no unit clause after a measure that names the unit as a word', () => {
    const subtitle = (measure: string, unit: string) => {
      const spec = { type: 'column', data: {
        categories: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }],
        series: [{ id: 's', label: 'Rate', values: [10.5, 12] }],
      }, options: { title: 'Sales', unit, subtitle: { measure } } };
      const svg = (render({ spec, return: ['svg'] }).body as any).svg as string;
      return svg.match(/data-part="subtitle"[^>]*>(.*?)<\/text>/)![1]!.replace(/<[^>]*>/g, '').replace(/\u00A0/g, ' ');
    };
    expect(subtitle('Conversion percentage', '%')).toBe('Conversion percentage');
    expect(subtitle('Retention percent', '%')).toBe('Retention percent');
    expect(subtitle('Revenue in euros', 'EUR')).toBe('Revenue in euros');
    expect(subtitle('Conversion', '%')).toBe('Conversion in %');
  });

  // A callout or abs annotation that prints a point's value labels that point, so the reading must not list it as unlabelled.
  it('does not list a point as unlabelled when an annotation prints its value', () => {
    const omitted = (annotation: object) => {
      const spec = { type: 'line', data: {
        categories: [{ id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }, { id: 'wed', label: 'Wed' }],
        series: [{ id: 'north', label: 'North', values: [10, 12, 16] }, { id: 'south', label: 'South', values: [8, 11, 14] }],
      }, annotations: [annotation], options: { title: 'Daily visits', valueLabels: 'none', seriesLabels: 'key' } };
      const body = render({ spec, return: ['reading'] }).body as any;
      return body.reading.omissions.map((item: any) => item.labelId).filter((id: string) => id.endsWith(':wed'));
    };
    const at = { categoryId: 'wed', seriesId: 'north' };
    expect(omitted({ kind: 'callout', id: 'latest', at, headline: '${value}', text: 'Latest' })).toEqual(['point:south:wed']);
    expect(omitted({ kind: 'abs', id: 'latest', at })).toEqual(['point:south:wed']);
    // Words without the value leave the point unlabelled.
    expect(omitted({ kind: 'callout', id: 'latest', at, text: 'Latest' })).toEqual(['point:north:wed', 'point:south:wed']);
    // A scatter point's label is its name: an annotation that prints its y value leaves the name omitted.
    const spec = { type: 'scatter', data: { points: [{ id: 'a', label: 'Brand A', x: 1.2, y: 2.1 }, { id: 'b', label: 'Brand B', x: 2.4, y: 3.5 }] },
      annotations: [{ kind: 'abs', id: 'top', at: { pointId: 'a' } }], options: { title: 'Share against growth', labels: { point: false } } };
    const scatter = (render({ spec, return: ['reading'] }).body as any).reading.omissions.map((item: any) => item.labelId);
    expect(scatter).toEqual(['point:a', 'point:b']);
  });

  // The plot edge pushed the last value over the taller column beside it, so 251 read as the peak and the peak itself, 256, printed no value.
  it('keeps the last value over its own column in the margin beside the plot, and prints the taller neighbour', () => {
    const values = [120, 139, 142, 129, 113, 111, 126, 147, 156, 146, 129, 122, 133, 154, 168, 163, 146, 135, 141, 161, 178, 179, 164, 149, 150, 167, 187, 193, 181, 165, 160, 174, 195, 206, 199, 181, 172, 181, 202, 217, 215, 199, 186, 189, 208, 227, 230, 216, 201, 199, 215, 235, 244, 234, 217, 210, 222, 243, 256, 251];
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: values.map((_, i) => `${2023 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`), series: [{ id: 'a', label: 'Orders', values }] },
      options: { title: 'Orders', size: { width: 720 } } } as never)) as any;
    const printed = geometry.labels.filter((label: any) => !label.hidden);
    const last = printed.find((label: any) => label.owner.categoryId === '2027-12');
    const column = geometry.marks.bars.find((bar: any) => bar.categoryId === '2027-12').rect;
    expect(Math.abs(last.rect.x + last.rect.w / 2 - column.x - column.w / 2)).toBeLessThan(1);
    expect(last.rect.x + last.rect.w).toBeLessThanOrEqual(geometry.size.width);
    expect(printed.some((label: any) => label.kind === 'point' && label.owner.categoryId === '2027-11')).toBe(true);
  });

  // The shorter column's value was lifted onto the seat of its taller neighbour or took it first, so one value of the pair was missing though there was room over it.
  it.each([[['a', 'b']], [['b', 'a']]])('prints the value of the taller column of a pair under the lifted value of the shorter one (ids %j)', (ids) => {
    const draw = (ids: string[], values: number[][]) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: {
      categories: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6'],
      series: values.map((row, i) => ({ id: ids[i], label: `Part ${i + 1}`, values: row })),
    }, options: { title: 'Orders by part', variant: 'grouped', size: { width: 320 } } } as never)) as any;
    const geometry = draw(ids, [[95, 89, 107, 123, 99, 114], [94, 104, 95, 103, 111, -136]]);
    const points = geometry.labels.filter((label: any) => label.kind === 'point');
    expect(points.filter((label: any) => label.hidden).map((label: any) => label.text)).toEqual([]);
    const at = (text: string) => points.find((label: any) => label.text === text);
    expect(at('123').rect.y).toBeGreaterThanOrEqual(at('103').rect.y + at('103').rect.h);
    expect(at('103').leader).toBeDefined();
  });

  // The first prior-year value stood in the column of the axis numbers, so the axis seemed to step 0, 20, 30, 40.
  it('stands the first reference value close to its tick', () => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: Array.from({ length: 12 }, (_, i) => `M${i + 1}`), series: [
      { id: 'a', label: 'Actual', values: [40, 47, 54, 61, 45, 52, 59, 43, 50, 57, 41, 48] }, { id: 'b', label: 'Plan', scenario: 'PL', values: [35, 42, 49, 56, 40, 47, 54, 38, 45, 52, 36, 43] },
      { id: 'p', label: 'Prior year', scenario: 'PY', role: 'reference', values: [{ number: 30, label: '${value}' }, 37, 44, 51, 35, 42, 49, 33, 40, 47, 31, 38] },
    ] }, options: { title: 'Orders', variant: 'grouped', size: { width: 343 } } } as never)) as any;
    const at = (id: string) => geometry.scene.find((node: any) => node.id === id).x;
    expect(at('label:tick:p:M1')).toBeGreaterThan(at('axis:y:tick:1') + 4);
    // Where the column's own value takes that seat, the value stands further out: it went missing.
    const plan = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: Array.from({ length: 12 }, (_, i) => `Q${(i % 4) + 1} ${24 + Math.floor(i / 4)}`), series: [
      { id: 'a', label: 'Online', values: [701815, 955434, 1098267, 966161, 673177, 636987, 849295, 839515, 1094757, 1373039, 1168640, 901304] },
      { id: 'pl', label: 'Plan', role: 'reference', values: [{ number: 679416, label: '${value}' }, 928907, 1161566, 980659, 654677, 671427, 883808, 890835, 1049638, 1319189, 1189073, 859834] },
    ] }, options: { size: { width: 480 } } } as never)) as any;
    expect(plan.labels.find((label: any) => label.id === 'tick:pl:Q1 24').hidden).toBeUndefined();
  });

  // Half of a range lies inside its own bar, where the whisker had the colour of the bar: 16 to 21 around 18 read as "plus 3" only.
  it.each(['column', 'bar'])('draws the half of a range inside its bar in a colour that reads there (%s)', (type) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: ['A', 'B'], series: [{ id: 'a', label: 'Index', values: [{ number: 18, range: { low: 16, high: 21 } }, { number: 14, range: { low: 12, high: 17 } }] }] },
      options: { title: 'Index', size: { width: 480 } } } as never)) as any;
    for (const name of ['bridge', 'bridge-dark'] as const) {
      const theme = resolveTheme(name);
      const fill = paintColor(theme, geometry.scene.find((node: any) => node.t === 'rect' && node.owner?.categoryId === 'A').fill);
      const low = geometry.scene.find((node: any) => node.id === 'range:a:A:low');
      expect(contrastRatio(paintColor(theme, low.stroke), fill)).toBeGreaterThan(4.5);
    }
  });

  // The cut of an axis break ran through the only seat of the largest segment, so the chart left out its largest value.
  it.each(['column', 'bar', 'waterfall', 'waterfall horizontal'])('prints the value of a stacked segment beside the break that cuts it (%s)', (name) => {
    const [type, variant = 'stacked'] = name.split(' ');
    const parts = (base: number, added: number) => [{ id: 'base', label: 'Base', value: base }, { id: 'new', label: 'New', value: added }];
    const geometry = layoutResolvedRequest(resolveChartRequest({ type,
      data: type === 'waterfall'
        ? { items: [{ id: 'a', label: '2023', type: 'total', segments: parts(800, 100) }, { id: 'b', label: 'Growth', segments: parts(20, 20) }, { id: 'c', label: '2024', type: 'total', segments: parts(820, 120) }] }
        : { categories: ['a', 'c'], series: [{ id: 'base', label: 'Base', values: [800, 820] }, { id: 'new', label: 'New', values: [20, 40] }] },
      options: { title: 'Revenue', valueAxis: { break: { from: 50, to: type === 'waterfall' ? 680 : 760 } }, size: { width: 720 }, ...(name === 'waterfall' ? {} : { variant }) } } as never)) as any;
    const cut = geometry.scene.find((node: any) => node.part === 'barBreak');
    const side = (label: any) => name === 'column' || name === 'waterfall' ? (cut.y1 + cut.y2) / 2 - label.rect.y : label.rect.x - (cut.x1 + cut.x2) / 2;
    for (const text of ['800', '820']) expect(side(geometry.labels.find((label: any) => label.text === text && !label.hidden))).toBeGreaterThan(0);
  });

  // The axis was rounded before the break cut it, so half of the plot stood empty over the longest mark, with steps of 200 and 500 on one scale.
  it.each(['column', 'bar'])('ends a broken axis close to the largest value (%s)', (type) => {
    const spec = (show: boolean) => layoutResolvedRequest(resolveChartRequest({ type, data: { categories: ['A', 'B', 'C', 'D', 'E'], series: [{ id: 's', label: 'Sales', values: [5200, 310, 280, 190, 120] }] },
      options: { valueAxis: { show, break: { from: 400, to: 5000 } }, size: { width: 560 } } } as never)) as any;
    for (const show of [false, true]) {
      const { marks, plot, labels, warnings } = spec(show);
      const [rect] = type === 'column' ? [marks.bars[0].rect] : [marks.rows[0].bars[0].rect];
      expect(type === 'column' ? rect.h / plot.h : rect.w / plot.w).toBeGreaterThan(0.75);
      expect(labels.filter((label: any) => !label.hidden && label.text === '5,200').length).toBe(1);
      expect(warnings.map((warning: any) => warning.code)).not.toContain('ink-envelope');
    }
  });

  // The hidden axis ended on a round step below the columns, which left an empty strip between the category names and the key.
  it('seats the category names of columns below zero as close to the key as without them', () => {
    const layout = (low: number[], show = false) => layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: ['A', 'B', 'C'],
      series: [{ id: 'a', label: 'Core', values: [40, 35, 44] }, { id: 'b', label: 'Other', values: low }] },
      options: { variant: 'stacked', legend: 'bottom', valueAxis: { show }, size: { width: 480, height: 400 } } } as never)) as any;
    const names = (geometry: any) => geometry.labels.find((label: any) => label.kind === 'category').rect.y;
    expect(names(layout([-8, -5, -12]))).toBeCloseTo(names(layout([8, 5, 12])), 0);
    expect(layout([-8, -5, -12], true).labels.map((label: any) => label.text).concat(layout([-8, -5, -12], true).scene.flatMap((node: any) => node.lines ?? []))).toContain('\u221220');
  });

  // The digits of the lowest thin segment counted room for descenders they do not have, and cut a hole into the zero line under the bar.
  it('keeps the zero line whole under the digits of the lowest thin segment', () => {
    const { data, options } = getFixtures('waterfall').find((fixture) => fixture.id === 'interview-status-buildup')! as any;
    const { scene } = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data, options: { ...options, size: { width: 340 } } } as never)) as any;
    expect(scene.filter((node: any) => node.part === 'baseline').map((node: any) => node.t)).toEqual(['line']);
  });

  // A leader that passed a number was cut into strokes that floated between the value and its column, or bent over the next column.
  it('draws the leader of a lifted value whole and straight over its own column', () => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'], series: [
      { id: 'a', label: 'Orders', values: [50400, 8900, 11100, 700, 700, 5300, 300, 700, 400] }, { id: 'b', label: 'Returns', values: [52000, 12400, 15500, 268, 917, 5600, 217, 453, 458] },
    ] }, options: { variant: 'grouped', valueLabels: 'all', labelDensity: 'full', size: { width: 395 } } } as never)) as any;
    const led = geometry.labels.filter((label: any) => label.kind === 'point' && !label.hidden && label.leader);
    expect(led.length).toBeGreaterThan(5);
    for (const label of led) {
      const column = geometry.marks.bars.find((bar: any) => bar.seriesId === label.owner.seriesId && bar.categoryId === label.owner.categoryId).rect;
      const [x, , x2] = /^M(-?[\d.]+) (-?[\d.]+)L(-?[\d.]+) (-?[\d.]+)$/.exec(label.leader.d)!.slice(1).map(Number) as number[];
      expect(x2).toBe(x);
      expect(x! > column.x && x! < column.x + column.w).toBe(true);
    }
  });

  // A small compact card dropped the rebase note to keep its plot, so two undrawn series left no trace on the page or in the reading.
  it('lists the series a rebase leaves undrawn in the notes of a small compact card', () => {
    const spec = { type: 'line', data: {
      categories: [{ id: 'q1', label: 'Q1' }, { id: 'q2', label: 'Q2' }, { id: 'q3', label: 'Q3' }, { id: 'q4', label: 'Q4' }],
      series: [{ id: 'us', label: 'Our company', values: [80, 90, 100, 110] }, { id: 'north', label: 'North peer', values: [null, 200, 210, 220] },
        { id: 'south', label: 'South peer', values: [0, 40, 45, 50] }],
    }, options: { rebase100: true, title: 'We beat both peers by 40 points since Q1 last year', subtitle: { measure: 'Total return' }, source: 'Invented', size: { width: 320, height: 240 } } };
    const body = render({ spec, return: ['reading'] }).body as any;
    expect(body.reading.mode).toBe('compact');
    const notes = body.reading.notes.map((note: any) => note.text).join(' ');
    expect(notes).toContain('North peer not shown');
    expect(notes).toContain('South peer not shown');
  });
});

// The key of a plan or forecast group showed a filled mark while every point of the group is hollow, so key and point looked like two things.
it('keys a scatter group of hollow points with a hollow mark in each shape', () => {
  const shapes = ['circle', 'triangle', 'diamond'] as const;
  const { scene } = layoutResolvedRequest(resolveChartRequest({ type: 'scatter', data: {
    groups: [{ id: 'actual', label: 'Actual' }, ...shapes.map(marker => ({ id: marker, label: `Plan ${marker}`, marker }))],
    points: [{ id: 'a', x: 1, y: 1, group: 'actual' }, ...shapes.map((group, i) => ({ id: `p${i}`, x: i + 2, y: i + 2, group, scenario: 'PL' }))],
  }, options: { size: { width: 480 } } } as never)) as unknown as { scene: { part: string; owner: { seriesId?: string; pointId?: string }; fill?: unknown; stroke?: unknown }[] };
  shapes.forEach((shape, i) => {
    const key = scene.find(node => node.part === 'swatch' && node.owner.seriesId === shape)!;
    const point = scene.find(node => node.part === 'point' && node.owner.pointId === `p${i}`)!;
    expect([key.fill, key.stroke], shape).toEqual([{ token: 'background' }, point.stroke]);
  });
  expect(scene.find(node => node.part === 'swatch' && node.owner.seriesId === 'actual')!.fill).not.toEqual({ token: 'background' });
});
