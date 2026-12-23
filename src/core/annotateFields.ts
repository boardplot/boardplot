/**
 * The target fields a LAYOUT fills in before the annotation pass runs, and
 * the two small readers beside them.
 *
 * A module of its own for the same reason as `annotateParts`: code splitting
 * works on whole modules, so a layout reading `categoryTargetFields` out of
 * `annotateTargets` pinned the whole corridor-and-attainment engine into its
 * bundle. The dependency runs one way — `annotateTargets` imports from here,
 * never back.
 */

import { rectContains, type Rect } from './geometry';
import type { Annotation } from './types/annotations';
import type { Id } from './types/cell';
import type { PlacedLabel, SceneNode } from './types/scene';
import type { TargetScaleInput } from './annotateTargets';
import { pushAll } from './arrays';
import { contrastInkPaint } from './theme';
import { defaultSetSpec, formatterFromExample, formatWithSpec, RULE_SET } from './formatSpec';

export type CategoryBand = { x: number; w: number } | { y: number; h: number };

export function categoryBandFromCenters(
  ids: Id[],
  plot: Rect,
  centerOf: (index: number) => number,
  axis: 'x' | 'y',
): (categoryId: Id) => CategoryBand | null {
  return (categoryId) => {
    const ci = ids.indexOf(categoryId);
    if (ci < 0) return null;
    if (axis === 'x') {
      const left = ci === 0 ? plot.x : (centerOf(ci - 1) + centerOf(ci)) / 2;
      const right = ci === ids.length - 1 ? plot.x + plot.w : (centerOf(ci) + centerOf(ci + 1)) / 2;
      return { x: left, w: right - left };
    }
    const top = ci === 0 ? plot.y : (centerOf(ci - 1) + centerOf(ci)) / 2;
    const bottom = ci === ids.length - 1 ? plot.y + plot.h : (centerOf(ci) + centerOf(ci + 1)) / 2;
    return { y: top, h: bottom - top };
  };
}

export function categoryTargetFields(
  ids: Id[],
  plot: Rect,
  centerOf: (index: number) => number,
  axis: 'x' | 'y',
): Pick<TargetScaleInput, 'categoryIds' | 'resolveCategoryBand' | 'bandPlot'> {
  return {
    categoryIds: ids,
    resolveCategoryBand: categoryBandFromCenters(ids, plot, centerOf, axis),
    bandPlot: plot,
  };
}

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
  const washes = fills.length === 0 ? [] : rest.flatMap((node, i) => node.t === 'rect' && WASHES.has(node.part ?? '') ? [{ i, rect: node.rect }] : []);
  const covers = (node: SceneNode) => node.t === 'rect' && washes.some((wash) => rectContains(node.rect, wash.rect, -1));
  const at = washes.length > 0 ? washes[washes.length - 1]!.i + 1 : 0;
  const marks = rest.filter((node) => node.part === 'bar' || node.part === 'segment');
  const stacked = new Set(marks.map((node) => node.part === 'segment' ? node.owner?.seriesId : undefined)).size > 1;
  const over = new Map<SceneNode, SceneNode>();
  for (const fill of stacked ? [] : fills) {
    if (fill.part !== 'attainment' || fill.t !== 'rect') continue;
    const mark = marks.find((node) => node.t === 'rect' && rectContains(node.rect, fill.rect, -0.5));
    if (!mark) continue;
    over.set(mark, fill);
    for (const label of labels) if (!label.hidden && rectContains(fill.rect, label.rect)) label.ink = contrastInkPaint(fill.fill);
  }
  const painted = new Set(over.values());
  const behind = fills.filter((node) => !painted.has(node));
  pushAll(nodes, behind.filter(covers));
  pushAll(nodes, rest.slice(0, at));
  pushAll(nodes, behind.filter((node) => !covers(node)));
  for (const node of rest.slice(at)) {
    nodes.push(node);
    const fill = over.get(node);
    if (fill) nodes.push(fill);
  }
  pushAll(nodes, annotationNodes.filter((node) => !isFill(node)));
}

export function isCategoryAlongY(band: CategoryBand): band is { y: number; h: number } {
  return !('x' in band);
}

export function valueLineHasTargetExtras(ann: Annotation): boolean {
  if (ann.kind !== 'valueLine') return false;
  return ann.tolerance !== undefined || ann.attainment !== undefined;
}

/**
 * A valueLine that bar and dot leave to the shared annotate pass, as column
 * draws it: one with a category span, a series scope, a tolerance or an
 * attainment. The pass clips the band to the span, warns on a span it cannot
 * resolve and omits a scoped line it cannot honour. Their own vertical
 * drawing knows none of this, so it takes only the plain line.
 */
export function valueLineNeedsSharedPass(ann: Annotation): boolean {
  if (ann.kind !== 'valueLine') return false;
  return valueLineHasTargetExtras(ann) || ann.from !== undefined || ann.to !== undefined || ann.seriesId !== undefined;
}

export function finitePair(low: unknown, high: unknown): { low: number; high: number } | null {
  if (typeof low !== 'number' || typeof high !== 'number') return null;
  if (!Number.isFinite(low) || !Number.isFinite(high) || low === high) return null;
  return { low, high };
}

/**
 * The bounds of a valueLine's tolerance band, or the reason it has none. A
 * layout reads them to size its value axis before the annotation pass loads,
 * so they stand here and not beside the pass that draws the band.
 */
export function toleranceBounds(
  value: number,
  tolerance: NonNullable<Extract<Annotation, { kind: 'valueLine' }>['tolerance']>,
): { low: number; high: number } | string {
  if (typeof tolerance === 'number') {
    if (!Number.isFinite(tolerance) || tolerance <= 0) {
      return 'tolerance must be a positive finite number';
    }
    return { low: value - tolerance, high: value + tolerance };
  }
  const pair = finitePair(tolerance.low, tolerance.high);
  if (!pair) return "tolerance bounds need finite, unequal 'low' and 'high'";
  return pair;
}

/** A bound as the chart prints its numbers: without a format a late value of the chart's levels, else a set of its own. The band's key prints the same text. */
export function bandBoundText(input: Pick<TargetScaleInput, 'format' | 'locale' | 'levelSpec'>, v: number): string {
  return input.format
    ? formatterFromExample(input.format, input.locale)(v)
    : formatWithSpec(v, { ...(input.levelSpec?.[RULE_SET]?.set.kind === 'number' ? input.levelSpec : defaultSetSpec([v], input.locale)), prefix: '', suffix: '' });
}

/** The fill of a value line's tolerance band, and of its key. */
export const TOLERANCE_FILL = { token: 'others', tint: 0.45 } as const;
