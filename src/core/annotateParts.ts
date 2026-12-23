/**
 * The annotation furniture a LAYOUT needs without running the placement
 * pass: the rect an edge-period "100%" label reserves, and the prune that
 * drops an indicator whose text the solver hid.
 *
 * A module of its own for one reason: code splitting works on whole modules,
 * so leaving these in `annotate.ts` pinned the whole 39 KB placement engine
 * into every layout that reads one of them (see `core/annotatePass`). The
 * dependency runs one way — `annotate.ts` imports from here, never back.
 */

import type { Rect } from './geometry';
import { defaultAnnotationId, type Annotation } from './types/annotations';
import type { Id } from './types/cell';
import type { LegendGeometry, PlacedAnnotation, PlacedLabel, SceneNode } from './types/scene';
import { missesLabel } from './label/lost';
import type { AnnotatePassResult } from './annotate';
import { LATE_SEAT } from './label/lateSeat';
import { tightAsked } from './sizing';

/** Room each side of a bracket's leg: half its arrowhead and 2 px of air. */
export const LEG_ROOM = 6;
/** Room a bracket's arrowhead takes over the value it points at: the gaps on both sides of that value, and the head. */
export const HEAD_ROOM = 16;

/** Bracket ticks hang this far down from the bracket's run. */
export const BRACKET_TICK = 5;
/** Air between a bracket's ticks and the bars and values it stands over. */
export const BRACKET_GAP = 4;

/** Shared with layouts that reserve space for edge-period value labels. */
export function indicator100LabelRect(plot: Rect, y: number, size: { width: number; height: number }, side: 'left' | 'right'): Rect {
  return { x: side === 'left' ? plot.x - 14 - size.width : plot.x + plot.w + 14,
    y: y - size.height / 2, w: size.width, h: size.height };
}

/**
 * An arm whose label lost placement drops its lines and heads too.
 * The hidden label and derivation remain available to the footnote. The
 * solver's label-hidden lint already reports the loss (severity follows the
 * request's priority, so engine-added indicators inform instead of warn).
 * Charts that place indicator100 locally (bar) call this on their own lists.
 */
export function pruneOrphanAnnotationArms(
  nodes: SceneNode[],
  placed: PlacedAnnotation[],
  labels: PlacedLabel[],
): void {
  const hiddenIds = new Set(labels.filter((l) => l.hidden).map((l) => l.id));
  for (let i = placed.length - 1; i >= 0; i--) {
    const ann = placed[i]!;
    if (!ann.labelId || !hiddenIds.has(ann.labelId)) continue;
    const armKinds = ['indicator100', 'diff', 'cagr', 'callout', 'note', 'delta', 'abs', 'bracket'];
    const bracket = nodes.some((node) => node.owner.annotationId === ann.id && node.part === 'bandBracket');
    if (!armKinds.includes(ann.kind) && !bracket) continue;
    const drop = new Set(nodes.filter((node) => node.owner.annotationId === ann.id).map((node) => node.id));
    for (let n = nodes.length - 1; n >= 0; n--) {
      if (drop.has(nodes[n]!.id)) nodes.splice(n, 1);
    }
    ann.nodeIds = [];
    if (ann.kind === 'indicator100') placed.splice(i, 1);
  }
}

/**
 * Internal option: px of right margin a second pass keeps for a
 * right-side valueLine label the first pass had to hide. Authored JSON cannot set it.
 */
export const VALUE_LINE_RESERVE = Symbol('valueLineReserve');

/** Internal option: px a second line pass adds to the right margin for gap brackets (annotateGapBracket). Authored JSON cannot set it. */
export const GAP_BRACKET_RESERVE = Symbol('gapBracketReserve');

/** Internal option and geometry key: annotation ids whose bracket number found no seat, refused the bracket on the next pass. */
export const GAP_BRACKET_REFUSED = Symbol('gapBracketRefused');

/** Internal option: px of top headroom a second pass reserves for era band labels that could not fit on the first pass. Authored JSON cannot set it. */
export const BAND_PAD = Symbol('bandPad');

/** Internal geometry key: px of top headroom a tolerance band lacks (AnnotatePassResult.toleranceNeed). */
export const TOLERANCE_NEED = Symbol('toleranceNeed');

/** Whether a chart laid out again still draws every label it drew before, in the same words. */
export const keepsLabels = (before: readonly PlacedLabel[], after: readonly PlacedLabel[]): boolean =>
  !missesLabel(before, after, undefined, ({ id, text }) => `${id}\n${text}`);

/** Internal geometry key: px of top headroom a growth bracket lacks whose label found no seat. */
const BRACKET_ROOM = Symbol('bracketRoom');

/** The room a pass reports for a bracket it lost, as fields for its geometry. The tightest form asks for none. `full`: the plot has no room to give, so 0. */
export function lostBracketRoom({ labels, legDeficit }: Pick<AnnotatePassResult, 'labels' | 'legDeficit'>, annotations: readonly Annotation[] = [], full = false): object {
  return legDeficit > 0 && labels.some(({ hidden, slot }) => hidden === 'collision' && (slot === 'onArm' || slot === 'aboveArm')) && !tightForm(annotations) ? { [BRACKET_ROOM]: full ? 0 : legDeficit } : {};
}

/** Whether a label that the first layout draws is not drawn in the second. A name or value that the second prints in its key is drawn. */
export function losesLabel(before: { labels: PlacedLabel[] }, after: { labels: PlacedLabel[]; legend?: LegendGeometry; scene?: SceneNode[] }): boolean {
  const keyed = (label: PlacedLabel) => after.legend?.items.some(({ id, labelId }) => id === label.owner.seriesId
    && after.scene?.some((node) => node.id === labelId && node.t === 'text' && node.lines.join(' ').includes(label.text)));
  return missesLabel(before.labels.filter((label) => !keyed(label)), after.labels);
}

/** Lays a chart out again with more room over the plot until a lost growth bracket draws; keeps the first layout when no room seats it, another label pays for it or no more labels draw. */
export function withBracketRoom<G extends { labels: PlacedLabel[] }>(geometry: G, layout: (pad: number) => G): G {
  if (!(BRACKET_ROOM in geometry)) return geometry;
  const first = { labels: geometry.labels.filter(label => !(LATE_SEAT in label)) };
  let next: G = geometry;
  for (let round = 0, pad = 0; round < 8; round++) {
    const room = (next as G & { [BRACKET_ROOM]: number })[BRACKET_ROOM];
    if (!room) break;
    pad += Math.ceil(room) + 2;
    next = layout(pad);
    if (losesLabel(first, next)) break;
    if (!(BRACKET_ROOM in next)) {
      if (losesLabel(next, geometry)) return next;
      break;
    }
  }
  delete (geometry as { [BRACKET_ROOM]?: number })[BRACKET_ROOM];
  return geometry;
}

/** Internal mark on a `diff` whose number found no seat beside its arrow (bracketLostArrows). Authored JSON cannot set it. */
export const NO_ARROW_SEAT = Symbol('noArrowSeat');

/**
 * The series pairs a delta or diff compares at the last category, where the
 * line draws a gap bracket (gapBracketApplies: asked for, or 'auto' over a
 * gap wash between the same two series): their end values then sit clear of
 * the bracket's guides.
 */
export function gapBracketPairs(annotations: readonly Annotation[], lastCategoryId: Id, washed?: readonly Id[], refused: readonly Id[] = []): [Id, Id][] {
  return annotations.flatMap((ann, index): [Id, Id][] => {
    if ((ann.kind !== 'delta' && ann.kind !== 'diff') || ann.placement === 'label' || refused.includes(defaultAnnotationId(ann, index))) return [];
    const [a, b] = ann.kind === 'delta' ? [ann.at, ann.vs] : [ann.from, ann.to];
    if (typeof a !== 'object' || typeof b !== 'object' || !('categoryId' in a) || !('categoryId' in b)) return [];
    if (a.categoryId !== lastCategoryId || b.categoryId !== lastCategoryId || !a.seriesId || !b.seriesId || a.seriesId === b.seriesId) return [];
    const asked = ann.placement === 'bracket' || (washed?.includes(a.seriesId) === true && washed.includes(b.seriesId));
    return asked ? [[a.seriesId, b.seriesId]] : [];
  });
}

/**
 * A named reference line prints its value, "Target 90". The
 * name may place it with `${value}`; a name that already carries the number
 * ("Target 30", pareto's "95%"), and the average marker, which composes its
 * own ("Ø 42.1"), stay as written. A name ending in a figure takes a colon,
 * "Median 2024: 22.1".
 */
export function namedLineText(label: string, value: string, v: number, id: string): string {
  if (label.includes('${value}')) return label.replace(/\$\{value\}/g, value);
  if (holdsFigure(label, value) || id.startsWith('averageMarker') || carriesNumber(label, v)) return label;
  return /\d$/.test(label) ? `${label}: ${value}` : `${label} ${value}`;
}

/** True when `value` stands in the text as its own number: 20 is not in "120", "20.5" or "from -20". */
function holdsFigure(text: string, value: string): boolean {
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
    if (!LONGER_BEFORE.test(text.slice(0, at)) && !/^[.,]?\d/.test(text.slice(at + value.length))) return true;
  }
  return false;
}

/** The end of a text that makes the number after it another number: a digit, or a minus sign that is no hyphen. */
const LONGER_BEFORE = /(?:\d[.,]?|(?<![\p{L}\p{N}])[-\u2212])$/u;

/** True when a figure in the text is `v` at the decimals it is written with. A written minus is part of the figure; a name of 20 may stand for a line at -20. */
function carriesNumber(text: string, v: number): boolean {
  return [...text.matchAll(/((?<![\p{L}\p{N}])[-\u2212])?(\d+(?:[.,]\d+)?)/gu)].some(([, minus, figure]) => {
    const decimals = figure!.split(/[.,]/)[1]?.length ?? 0;
    return Math.abs(Number(figure!.replace(',', '.')) - (minus ? -v : Math.abs(v))) <= 0.5 * 10 ** -decimals;
  });
}

/** Internal mark on the annotations of the layout that draws brackets and arrows in their tightest form (inTightForm). Authored JSON cannot set it. */
export const TIGHT_FORM = Symbol('tightForm');

/** Whether these annotations draw in their tightest form, for a place that asks (tightForm) once it knows that its drawing depends on the answer. */
export const drawsTight = (annotations: readonly Annotation[]): boolean => annotations.some((annotation) => TIGHT_FORM in annotation);

/** Whether these annotations draw in their tightest form. */
export function tightForm(annotations: readonly Annotation[]): boolean {
  tightAsked.times++;
  return drawsTight(annotations);
}
