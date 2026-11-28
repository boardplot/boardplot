import type { ReactElement } from 'react';
import type { Theme } from '../core/types/theme';
import type { Rect } from '../core/geometry';
import type { RenderGeometry } from './prepared';
import { SceneRenderer } from './SceneRenderer';

/** Room above and below the plot for a tick label that reaches past its edge. */
const REACH = 14;

/**
 * A drawing that scrolls sideways keeps what lies left of its plot in view: the value-axis labels of a
 * vertical chart, the names of a horizontal one. A second copy of the drawing, clipped to that strip and
 * to the plot's rows, sticks to the left edge of the scroll box. It is hidden from assistive technology
 * (the chart under it is the one that is read), takes the pointer so the plot below opens no card for a
 * mark the reader cannot see, and takes no room, so it does not move the drawing.
 */
export default function PinnedGutter({ geometry, plot, theme }: { geometry: RenderGeometry; plot: Rect; theme: Theme }): ReactElement | null {
  const { size } = geometry;
  if (plot.x < 1) return null;
  const top = Math.max(0, plot.y - REACH);
  const height = Math.min(size.height, plot.y + plot.h + REACH) - top;
  return (
    <div aria-hidden="true" data-bp-gutter="" style={{ position: 'sticky', left: 0, zIndex: 1, width: 0, height: 0 }}>
      <div style={{ position: 'absolute', top, left: 0, width: plot.x, height, overflow: 'hidden' }}>
        <div style={{ marginTop: -top }}>
          <SceneRenderer geometry={geometry} theme={theme} responsive={false} background="theme" />
        </div>
      </div>
    </div>
  );
}
