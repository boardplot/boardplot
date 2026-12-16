import { TEXT_ASCENT } from '../text';
import { hatchPatternId, hatchTile, isHatchPattern } from '../svgPath';
import { hatchGapFactor, hatchPaint, hatchStrokeWidthFor, PLAN_MUTED_PAINT, solidMutedPlan, strokeToken } from '../theme';
import type { Paint, SceneNode } from '../types/scene';
import type { Theme } from '../types/theme';

type PaintValue = (paint: Paint) => string;
type Pattern = ReturnType<typeof hatchTile> & { id: string; stroke: string; background: string };
export type HatchFills = ReadonlyMap<SceneNode, string>;

/** Compute each fill and its scoped reference together. Panels can have their own theme. */
export function sceneHatches(
  scene: readonly SceneNode[],
  context: (node: SceneNode) => { theme: Theme; paint: PaintValue },
  scope: (id: string) => string,
) {
  const patterns = new Map<string, Pattern>();
  let fills: Map<SceneNode, string> | undefined;
  for (const node of scene) {
    if ((node.t !== 'rect' && node.t !== 'path') || !isHatchPattern(node.pattern) || !node.fill) continue;
    const { theme, paint } = context(node);
    const ground = node.t === 'rect' ? node.hatchGround : undefined;
    const stroke = paint(hatchPaint(node.fill, theme, ground, node.hatch));
    const background = paint(ground ?? { token: 'background' });
    const width = hatchStrokeWidthFor(theme, node.hatch);
    const gap = theme.pattern.hatchGap * hatchGapFactor(node.hatch);
    const base = hatchPatternId(stroke, background, theme.pattern.hatchAngle, gap, width);
    const id = scope(node.pattern === 'hatch45' ? base : `${base}-${node.pattern}`);
    if (!patterns.has(id)) patterns.set(id, { id, stroke, background, ...hatchTile(gap, width, node.pattern) });
    (fills ??= new Map()).set(node, `url(#${id})`);
  }
  return { patterns, fills };
}

export function rectPaint(node: Extract<SceneNode, { t: 'rect' }>, theme: Theme, paint: PaintValue, fills?: HatchFills) {
  const hatch = fills?.get(node);
  if (hatch) return { fill: hatch, stroke: node.hatchEdge === false ? undefined : paint(node.fill), strokeWidth: strokeToken(theme, 'hair') };
  if (node.pattern === 'outline' && solidMutedPlan(theme)) return { fill: paint(PLAN_MUTED_PAINT) };
  if (node.pattern === 'outline' || node.pattern === 'hollow') {
    return { fill: paint({ token: 'background' }), stroke: paint(node.fill), strokeWidth: theme.pattern.outlineStrokeWidth };
  }
  return { fill: paint(node.fill), stroke: node.stroke && paint(node.stroke), strokeWidth: node.stroke && (node.strokeWidth ?? strokeToken(theme, 'mark')) };
}

export function textPlacement(node: Extract<SceneNode, { t: 'text' }>) {
  const { size, lineHeight, letterSpacing = 0 } = node.font;
  // Tracking adds space after the last glyph. Keep the end or middle anchor on its edge.
  const x = node.x + (node.align === 'end' ? letterSpacing : node.align === 'middle' ? letterSpacing / 2 : 0);
  return { x, baselineY: node.y + size * TEXT_ASCENT, lineH: size * (lineHeight ?? 1.2), letterSpacing };
}
