// @vitest-environment jsdom
/**
 * The zoom prop on a prepared chart: the zoomed view is a new request, so the client lays it out.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import '../src/core/charts';
import { LineChart } from '../src/react/charts/line';
import { prepareChart } from '../src/react/prepare';
import { BoardplotTheme } from '../src/react/BoardplotTheme';

const DAY = 86_400_000;
const x = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2025, 0, 1) + i * DAY).toISOString().slice(0, 10));
const data = { x, series: [{ id: 'units', label: 'Units', values: x.map(() => 1) }] };
const options = { xAxis: { type: 'time' as const } };

describe('zoom on a prepared chart', () => {
  // The server prepared the whole range; the weekly view must draw, not throw "does not match".
  it('lays out the bucketed view on the client', async () => {
    const prepared = await prepareChart({ type: 'line', data, options: { ...options, size: { width: 700, height: 400 } } });
    const html = renderToStaticMarkup(<LineChart data={data} {...options} size={{ width: 700, height: 400 }} prepared={prepared} zoom={{ aggregate: 'sum' }} />);
    expect(html).toContain('Weekly sums');
  });

  // A reset after a resize matches neither the zoomed view nor the server's size: the client keeps laying out.
  it('does not attach the prepared layout again after a zoom', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const prepared = await prepareChart({ type: 'line', data, options: { ...options, size: { width: 700, height: 400 } } });
    const root = createRoot(document.createElement('div'));
    const draw = (width: number, range?: [string, string]) => act(() => root.render(
      <LineChart data={data} {...options} size={{ width, height: 400 }} deferLayout={false} prepared={prepared} zoom={{ range }} />));
    await draw(700, ['2025-03-01', '2025-06-01']);
    await draw(800, ['2025-03-01', '2025-06-01']);
    await expect(draw(800)).resolves.toBeUndefined();
    act(() => root.unmount());
  });

  // A provider's locale may be a plain tag: the bucket note must follow it.
  it('writes the bucket note in the provider language', () => {
    const html = renderToStaticMarkup(<BoardplotTheme locale="de"><LineChart data={data} {...options} size={{ width: 700, height: 400 }} deferLayout={false} zoom={{ aggregate: 'sum' }} /></BoardplotTheme>);
    expect(html).toContain('Wöchentliche Summen');
  });

  // The series names move beside the plot between two steps and the plot gets wider: the day under the pointer slid away by weeks.
  it('keeps the day under the pointer when the plot changes its width', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const categories = x.map((date) => ({ id: date, date }));
    const series = ['Organic', 'Paid'].map((label, s) => ({ id: label, label, values: x.map((_, i) => 500 + 200 * s + (i % 7) * 20) }));
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const plots: { x: number; w: number }[] = [], ranges: string[][] = [];
    await act(() => root.render(<LineChart data={{ categories, series }} size={{ width: 800, height: 400 }} deferLayout={false}
      onGeometry={(geometry) => { const [first, last] = [geometry.axes[0]!.ticks[0]!.pos, geometry.axes[0]!.ticks.at(-1)!.pos]; plots.push({ x: first, w: last - first }); }} zoom={{ onZoom: (change) => ranges.push(change.range as string[]) }} />));
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 400));
    const pointer = 500;
    const wheel = () => act(async () => {
      host.querySelector('svg')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100, clientX: pointer }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    const under = (range: string[], { x, w }: { x: number; w: number }) => { const [from, to] = range.map(Date.parse) as [number, number]; return (from + (pointer - x) / w * (to - from)) / DAY; };
    const before = under([x[0]!, x[x.length - 1]!], plots[0]!);
    for (let i = 0; i < 6; i++) await wheel();
    expect(new Set(plots.map(({ w }) => Math.round(w))).size).toBeGreaterThan(1);
    expect(Math.abs(under(ranges.at(-1)!, plots.at(-1)!) - before)).toBeLessThan(3);
    box.mockRestore();
    act(() => root.unmount());
  });
});
