/** The page-colour edge of a drawn line, where it crosses another line. */
import { pointSegmentDistance, type Point } from '../../geometry';
import { linePath } from '../../svgPath';
import type { Id } from '../../types/cell';
import type { SceneNode } from '../../types/scene';

/** The gaps in b where a crosses it. Both polylines run left to right. */
function crossings(a: readonly Point[], b: readonly Point[], clear: number, most: number): string {
  if (a.length < 2 || b.length < 2) return '';
  const from = Math.max(a[0]!.x, b[0]!.x), last = Math.ceil(most);
  const yAt = (p: Point | undefined, q: Point, x: number) => q.x === x ? q.y : p!.y + (q.y - p!.y) * (x - p!.x) / (q.x - p!.x);
  const path: Point[] = [];
  let i = 0, j = 0, side = 0, d = '';
  let lastX = from, lastY = 0, lastGap = 0;

  function close(p: Point, k: number): boolean {
    const u = b[k - 1]!, v = b[k]!, dx = v.x - u.x, dy = v.y - u.y;
    return pointSegmentDistance(p.x, p.y, u, dx, dy, dx * dx + dy * dy) < clear;
  }
  function standsClear(p: Point): boolean {
    for (let k = j; k > 0 && b[k]!.x > p.x - clear; k--) if (close(p, k)) return false;
    for (let k = j + 1; k < b.length && b[k - 1]!.x < p.x + clear; k++) if (close(p, k)) return false;
    return true;
  }
  function walk(at: Point, step: 1 | -1): boolean {
    let start = at, gone = 0;
    for (let k = step === 1 ? i : i - 1; k >= 0 && k < a.length; k += step) {
      const to = a[k]!, dx = to.x - start.x, dy = to.y - start.y, length = Math.hypot(dx, dy);
      const point = (t: number) => ({ x: start.x + dx * t / length, y: start.y + dy * t / length });
      // Distance to the crossed segment is convex along a straight line. If the last step
      // is still too close, every earlier step from the crossing is too close as well.
      const end = start === at && length >= last && point(last);
      if (end && b[j]!.x > end.x - clear && close(end, j)) return false;
      for (let t = 0; t < length;) {
        t = Math.min(t + 1, length);
        if (gone + t >= clear) {
          const p = point(t);
          if (standsClear(p)) { path.push(p); return true; }
        }
        if (gone + t >= most) return false;
      }
      gone += length;
      path.push(to);
      start = to;
    }
    return true;
  }

  // A vertical step has two vertices at the same x. Visit them one at a time.
  while (i < a.length && j < b.length) {
    const p = a[i]!, q = b[j]!, x = Math.min(p.x, q.x);
    if (x >= from) {
      const y = yAt(b[j - 1], q, x), gap = yAt(a[i - 1], p, x) - y;
      const now = Math.sign(gap);
      if (now * side < 0) {
        const share = lastGap / (lastGap - gap);
        const at = { x: lastX + (x - lastX) * share, y: lastY + (y - lastY) * share };
        path.length = 0;
        if (walk(at, -1)) {
          path.reverse().push(at);
          if (walk(at, 1)) d += linePath(path);
        }
      }
      side = now || side;
      lastX = x;
      lastY = y;
      lastGap = gap;
    }
    if (p.x === x) i++;
    if (q.x === x) j++;
  }
  return d;
}

export interface LineStroke { width: number; edged: boolean; runs: Point[][] }

export function lineCasing(id: Id, d: string, width: number, seriesId: Id, over: boolean): SceneNode {
  return { t: 'path', id, d, stroke: { token: 'background' }, width, owner: { seriesId }, part: 'lineCasing', ...(over ? { overFills: true } : {}) };
}

/** Full edges go under every line and the axis so they cannot erase a neighbouring stroke. */
export function lineLayers(nodes: readonly SceneNode[], axis: readonly SceneNode[] = []): SceneNode[] {
  const full = (node: SceneNode) => node.part === 'lineCasing' && node.id.startsWith('casing:');
  return [...nodes.filter(full), ...axis, ...nodes.filter(node => !full(node))];
}

/** Only at clear crossings does the edge cover the lines below it. */
export function edgesAtCrossings(nodes: readonly SceneNode[], strokes: ReadonlyMap<Id, LineStroke>, casing: number, over: boolean): SceneNode[] {
  const below = new Set<LineStroke>(), drawn: SceneNode[] = [];
  for (const node of nodes) {
    const id = node.owner.seriesId;
    const own = node.part === 'line' && id !== undefined && strokes.get(id);
    if (own && !below.has(own)) {
      let d = '';
      if (own.edged) for (const line of own.runs) for (const other of below) {
        for (const beneath of other.runs) d += crossings(line, beneath, (casing + other.width) / 2, 2 * casing);
      }
      if (d) drawn.push(lineCasing(`casing:cross:${id}`, d, casing, id!, over));
      below.add(own);
    }
    drawn.push(node);
  }
  return drawn;
}
