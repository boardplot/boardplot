import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import type { Theme } from '../core/types/theme';
import type { Rect } from '../core/geometry';
import type { RenderGeometry } from './prepared';
import { SceneRenderer } from './SceneRenderer';

/** Room above and below the plot for a tick label that reaches past its edge, and the room the edge may move to find a gap between two lines of text. */
const REACH = 8;
const REACHES = [8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 2, 1, 0];
/** Bands and rules that run on under the plot: they may cross the edge of the strip, as the canvas does. */
const RUNS_ON = new Set(['rowTint', 'colTint', 'rowRule', 'band', 'axisLine', 'tick', 'tickMark', 'gridline', 'grid', 'zeroLine']);
const DRAWN = 'text, rect, line, path, circle, ellipse, polygon, polyline, image';

/**
 * A drawing that scrolls sideways keeps what lies left of its plot in view: the value-axis labels of a
 * vertical chart, the names of a horizontal one. A second copy of the drawing, clipped to that strip and
 * to the plot's rows, sticks to the left edge of the scroll box. It is hidden from assistive technology
 * (the chart under it is the one that is read), takes the pointer so the plot below opens no card for a
 * mark the reader cannot see, and takes no room, so it does not move the drawing. A text stands in the
 * strip whole or not at all, and no piece of a mark of the plot shows: what the strip's edge would cut
 * is hidden in the copy (the chart under it keeps it).
 */
export default function PinnedGutter({ geometry, plot, theme }: { geometry: RenderGeometry; plot: Rect; theme: Theme }): ReactElement | null {
  const { size } = geometry;
  const strip = useRef<HTMLDivElement>(null);
  const [reach, setReach] = useState<{ top: number; bottom: number }>({ top: REACH, bottom: REACH });
  // An edge that crosses a line of text of the scrolled drawing cuts that line: each edge moves to the nearest gap between lines
  // (the box of a flat text is taller than its ink, so the ink is taken as the middle of it; a turned text keeps its box).
  useLayoutEffect(() => {
    const host = strip.current;
    const svg = host?.querySelector('svg');
    if (!svg) return;
    const origin = svg.getBoundingClientRect().top;
    const lines = [...svg.querySelectorAll('text')].map(node => node.getBoundingClientRect()).map(r => (r.height < r.width ? [r.top - origin + r.height * 0.2, r.bottom - origin - r.height * 0.15] : [r.top - origin, r.bottom - origin]) as readonly [number, number]);
    const cuts = (y: number) => lines.filter(([a, b]) => a < y - 0.5 && b > y + 0.5).length;
    const best = (at: (r: number) => number) => REACHES.reduce((a, r) => (cuts(at(r)) < cuts(at(a)) ? r : a), REACH);
    const next = { top: best(r => plot.y - r), bottom: best(r => plot.y + plot.h + r) };
    setReach(was => (was.top === next.top && was.bottom === next.bottom ? was : next));
  }, [geometry, plot.y, plot.h]);
  useLayoutEffect(() => {
    const host = strip.current;
    if (!host) return undefined;
    const apply = () => {
      const box = host.getBoundingClientRect();
      for (const node of host.querySelectorAll<SVGGraphicsElement>(DRAWN)) {
        if (node.closest('defs, pattern, clipPath, mask')) continue;
        const r = node.getBoundingClientRect();
        const apart = r.right <= box.left || r.left >= box.right || r.bottom <= box.top || r.top >= box.bottom;
        const whole = r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
        const part = node.closest('[data-part]')?.getAttribute('data-part');
        const keep = node.tagName === 'text' ? false : part === null || part === undefined || RUNS_ON.has(part);
        node.style.visibility = !apart && !whole && !keep ? 'hidden' : '';
      }
    };
    apply();
    // A web font that arrives later changes the width of a text.
    void document.fonts?.ready.then(apply);
    return undefined;
  });
  if (plot.x < 1) return null;
  const top = Math.max(0, plot.y - reach.top);
  const height = Math.min(size.height, plot.y + plot.h + reach.bottom) - top;
  return (
    <div aria-hidden="true" data-bp-gutter="" style={{ position: 'sticky', left: 0, zIndex: 1, width: 0, height: 0 }}>
      <div ref={strip} style={{ position: 'absolute', top, left: 0, width: plot.x, height, overflow: 'hidden' }}>
        <div style={{ marginTop: -top }}>
          <SceneRenderer geometry={geometry} theme={theme} responsive={false} background="theme" />
        </div>
      </div>
    </div>
  );
}
