import type { Geometry, SceneNode } from './types/scene';

/**
 * A value-axis break that a mark already shows as a cut is not drawn again on
 * the axis. The value axis draws no line, so its glyph would float beside the
 * cut as a second break. An axis glyph with no cut at its position (a break no
 * bar crosses, a line chart) stays. Each grid panel runs this on its own
 * layout; panels compare within their own offset.
 */
export function withoutRepeatedAxisBreaks(geometry: Pick<Geometry, 'scene' | 'axes'>): void {
  const centre = (node: Extract<SceneNode, { t: 'line' }>) => ({ x: (node.x1 + node.x2) / 2, y: (node.y1 + node.y2) / 2 });
  const panel = (node: SceneNode) => `${node.tx ?? 0},${node.ty ?? 0}`;
  if (!geometry.axes.some((axis) => axis.break !== undefined)) return;
  const cuts = geometry.scene.filter((node): node is Extract<SceneNode, { t: 'line' }> => node.t === 'line' && node.part === 'barBreak');
  if (cuts.length === 0) return;
  const drop = new Set<string>();
  for (const node of geometry.scene) {
    if (node.t !== 'line' || node.part !== 'axisBreak') continue;
    const orient = /axis:([xy]):break:\d+$/.exec(node.id)?.[1] as 'x' | 'y' | undefined;
    if (!orient) continue;
    const at = centre(node)[orient];
    if (cuts.some((cut) => panel(cut) === panel(node) && Math.abs(centre(cut)[orient] - at) <= 3)) drop.add(node.id);
  }
  if (drop.size === 0) return;
  geometry.scene = geometry.scene.filter((node) => !drop.has(node.id));
  for (const axis of geometry.axes) {
    if (axis.break) axis.break = { ...axis.break, nodeIds: axis.break.nodeIds.filter((id) => !drop.has(id)) };
  }
}
