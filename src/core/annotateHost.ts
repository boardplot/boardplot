/**
 * What a chart asks about its annotations once it has some. Only a chart with annotations needs an answer, so this
 * module loads with the engine, and a layout calls it through `core/annotatePass`.
 */

import { pushAll, maxOf } from './arrays';
import { NO_ARROW_SEAT } from './annotateParts';
import { rectContains } from './geometry';
import { contrastInkPaint } from './theme';
import type { Annotation } from './types/annotations';
import type { Id } from './types/cell';
import type { PlacedLabel, SceneNode } from './types/scene';

/** Washes a chart lays behind its marks: a target band draws over them, or an opaque wash would hide it. */
const WASHES = new Set(['highlightBand', 'rowTint', 'quadrantTint', 'strategyZoneCell']);

/**
 * Puts the band and attainment fills of the annotation pass behind the chart's marks, gridlines and
 * lines, and the other annotation nodes on top. A fill that would cover a wash whole, as an era shade
 * over a highlighted category does, goes behind the washes. The part of a column or bar past its target
 * is painted on it, right after it: a fill as wide as the column would hide behind it. On a stack
 * every fill stays behind the segments. A value of `labels` that stands on the painted part takes the ink that reads on it.
 */
export function spliceAnnotationNodes(nodes: SceneNode[], annotationNodes: SceneNode[], labels: readonly PlacedLabel[] = []): void {
  const isFill = (node: SceneNode) => node.part === 'band' || node.part === 'attainment';
  const fills = annotationNodes.filter(isFill);
  const rest = nodes.splice(0);
  const washes = rest.flatMap((node, i) => node.t === 'rect' && WASHES.has(node.part ?? '') ? [{ i, rect: node.rect }] : []);
  const covers = (node: SceneNode) => node.t === 'rect' && washes.some((wash) => rectContains(node.rect, wash.rect, -1));
  const at = washes.length > 0 ? washes[washes.length - 1]!.i + 1 : 0;
  const marks = rest.filter((node) => node.part === 'bar' || node.part === 'segment');
  const stacked = new Set(marks.map((node) => node.part === 'segment' ? node.owner?.seriesId : undefined)).size > 1;
  const over = new Map<SceneNode, SceneNode[]>();
  for (const fill of stacked ? [] : fills) {
    if (fill.part !== 'attainment' || fill.t !== 'rect') continue;
    const mark = marks.find((node) => node.t === 'rect' && rectContains(node.rect, fill.rect, -0.5));
    if (!mark) continue;
    over.set(mark, [...over.get(mark) ?? [], fill]);
    for (const label of labels) if (!label.hidden && rectContains(fill.rect, label.rect)) label.ink = contrastInkPaint(fill.fill);
  }
  const painted = new Set([...over.values()].flat());
  const behind = fills.filter((node) => !painted.has(node));
  pushAll(nodes, behind.filter(covers));
  pushAll(nodes, rest.slice(0, at));
  pushAll(nodes, behind.filter((node) => !covers(node)));
  for (const node of rest.slice(at)) {
    nodes.push(node);
    pushAll(nodes, over.get(node) ?? []);
  }
  pushAll(nodes, annotationNodes.filter((node) => !isFill(node)));
}

/**
 * A `diff` or `delta` between the totals of two columns that are not neighbours: a total difference. It draws as the growth bracket over the columns, as a `cagr` does, with the
 * difference for its label. A `diff` between any two columns does so where its arrow has no room. `placement: 'label'` keeps the arrow between the columns.
 */
export function bracketsOverColumns(annotation: Annotation, domain: { cats: readonly { id: Id }[]; dataSeries: readonly { id: Id }[]; variant?: string }): boolean {
  if ((annotation.kind !== 'diff' && annotation.kind !== 'delta') || annotation.placement === 'label') return false;
  const seatless = NO_ARROW_SEAT in annotation;
  const [from, to] = annotation.kind === 'diff' ? [annotation.from, annotation.to] : [annotation.vs, annotation.at];
  // A column's total: the category itself, or the one series a single-series chart stacks. Over a stack, the bracket
  // of one segment would read as the change of the total; a grouped column stands on its own.
  const index = (ref: unknown) => {
    const { categoryId, seriesId } = typeof ref === 'string' ? { categoryId: ref } as { categoryId: Id; seriesId?: Id }
      : ref !== null && typeof ref === 'object' && 'categoryId' in ref ? ref as { categoryId: Id; seriesId?: Id } : {};
    const own = seriesId === undefined || (domain.dataSeries.length === 1 || seatless && domain.variant === 'grouped') && domain.dataSeries.some(({ id }) => id === seriesId);
    return own && categoryId !== undefined ? domain.cats.findIndex((cat) => cat.id === categoryId) : -1;
  };
  const [i, j] = [index(from), index(to)];
  return i >= 0 && j >= 0 && Math.abs(i - j) > (seatless ? 0 : 1);
}

/**
 * The lines a valueLine label takes in a side gutter: it wraps before it
 * widens, into two lines split at the space that leaves the narrower block,
 * so "Before 5.5%" takes the width of "Before", not of the whole line. The
 * first line only grows as the split moves right, so a binary search finds
 * the split in a few measurements, however long the label.
 */
export function lineLabelGutterLines(text: string, drawnWidth: (text: string) => number): string[] {
  const spaces: number[] = [];
  for (let i = text.indexOf(' '); i > 0; i = text.indexOf(' ', i + 1)) spaces.push(i);
  const split = (i: number) => [text.slice(0, i).trimEnd(), text.slice(i + 1).trimStart()];
  // The first space whose first line is at least as wide as its second.
  let lo = 0;
  let hi = spaces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = split(spaces[mid]!);
    if (drawnWidth(a!) >= drawnWidth(b!)) hi = mid;
    else lo = mid + 1;
  }
  let best = [text];
  let bestW = drawnWidth(text);
  for (const k of [lo - 1, lo]) {
    if (k < 0 || k >= spaces.length) continue;
    const lines = split(spaces[k]!);
    const w = Math.max(...lines.map(drawnWidth));
    if (w < bestW) [best, bestW] = [lines, w];
  }
  return best;
}

/**
 * The right margin a right-side valueLine label needs at its line end, where
 * the first pass found no free seat on its line inside the plot: its gutter
 * width (lineLabelGutterLines) in the font it is drawn with, the 4 px gap and
 * `air` px to the canvas edge (labelEdgeAir). 0 when every such label was placed, so a chart whose label had
 * a seat keeps its geometry.
 */
export function hiddenValueLineReserve(labels: readonly PlacedLabel[], drawnWidth: (text: string) => number, canvasWidth = Infinity, air = 4): number {
  const right = labels.filter((label) => label.kind === 'valueLine' && label.slots.includes('insideEnd'));
  const hidden = right.filter((label) => label.hidden === 'collision');
  // Two or more right labels can share the gutter (one placed inside may
  // move there in the next pass): their two-line boxes could stack into
  // each other, so the gutter keeps one-line room for each.
  const width = (text: string) => right.length > 1 ? drawnWidth(text) : Math.max(...lineLabelGutterLines(text, drawnWidth).map(drawnWidth));
  // A label that needs more than 60% of the canvas would leave no plot: it gets no seat and goes to the note.
  return Math.max(0, maxOf(hidden
    .map((label) => ({ whole: Math.ceil(label.rect.w), least: Math.ceil(width(label.text)) }))
    .filter(({ least }) => least + 8 <= canvasWidth * 0.6)
    // A label at most 4 px wider on one line stays on one line.
    .map(({ whole, least }) => (whole <= least + 4 ? whole : least) + 4 + air)));
}
