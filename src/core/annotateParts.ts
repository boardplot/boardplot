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
import { maxOf } from './arrays';
import type { AnnotatePassResult } from './annotate';
import { LATE_SEAT } from './label/lateSeat';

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
export function keepsLabels(before: readonly PlacedLabel[], after: readonly PlacedLabel[]): boolean {
  const key = (label: PlacedLabel) => `${label.id}\n${label.text}`;
  const drawn = new Set(after.filter((label) => label.hidden === undefined).map(key));
  return before.every((label) => label.hidden !== undefined || drawn.has(key(label)));
}

/** Internal geometry key: px of top headroom a growth bracket lacks whose label found no seat. */
const BRACKET_ROOM = Symbol('bracketRoom');

/** The room a pass reports for a bracket it lost, as fields for its geometry. The tightest form asks for none. */
export function lostBracketRoom({ labels, legDeficit }: Pick<AnnotatePassResult, 'labels' | 'legDeficit'>, annotations: readonly Annotation[] = []): object {
  return legDeficit > 0 && !tightForm(annotations) && labels.some(({ hidden, slot }) => hidden === 'collision' && (slot === 'onArm' || slot === 'aboveArm')) ? { [BRACKET_ROOM]: legDeficit } : {};
}

/** Whether a label that the first layout draws is not drawn in the second. A name or value that the second prints in its key is drawn. */
export function losesLabel(before: { labels: PlacedLabel[] }, after: { labels: PlacedLabel[]; legend?: LegendGeometry; scene?: SceneNode[] }): boolean {
  const drawn = new Set(after.labels.filter(({ hidden }) => !hidden).map(({ id }) => id));
  const keyed = (label: PlacedLabel) => after.legend?.items.some(({ id, labelId }) => id === label.owner.seriesId
    && after.scene?.some((node) => node.id === labelId && node.t === 'text' && node.lines.join(' ').includes(label.text)));
  return before.labels.some((label) => !label.hidden && !drawn.has(label.id) && !keyed(label));
}

/** Lays a chart out again with more room over the plot until a lost growth bracket draws; keeps the first layout when no room seats it, another label pays for it or no more labels draw. */
export function withBracketRoom<G extends { labels: PlacedLabel[] }>(geometry: G, layout: (pad: number) => G): G {
  const room = (g: G) => (g as { [BRACKET_ROOM]?: number })[BRACKET_ROOM] ?? 0;
  // A value that took its seat behind every other label is extra, so it does not hold the bracket back.
  const first = { labels: geometry.labels.filter((label) => !(LATE_SEAT in label)) };
  let next = geometry;
  let paid = false;
  // One round makes some 8 px, a third bracket on one span needs seven.
  for (let round = 0, pad = 0; round < 8 && room(next) > 0 && !paid; round++) {
    pad += Math.ceil(room(next)) + 2;
    next = layout(pad);
    paid = losesLabel(first, next);
  }
  const kept = room(next) > 0 || paid || !losesLabel(next, geometry) ? geometry : next;
  delete (kept as { [BRACKET_ROOM]?: number })[BRACKET_ROOM];
  return kept;
}

/** Internal mark on a `diff` whose number found no seat beside its arrow (bracketLostArrows). Authored JSON cannot set it. */
const NO_ARROW_SEAT = Symbol('noArrowSeat');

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

/** The annotations, each `diff` that a layout lost marked to draw as the bracket over its columns; undefined where none is lost. */
export function bracketLostArrows(annotations: readonly Annotation[] | undefined, labels: readonly PlacedLabel[]): Annotation[] | undefined {
  // Events draw in a lane of their own, so the pass numbers the others without them.
  const drawn = annotations?.filter(({ kind }) => kind !== 'event');
  let marked = false;
  const next = annotations?.map((ann) => {
    if (ann.kind !== 'diff' || ann.placement === 'label' || NO_ARROW_SEAT in ann || TIGHT_FORM in ann) return ann;
    if (labels.find(({ id }) => id === `annotation:${defaultAnnotationId(ann, drawn!.indexOf(ann))}`)?.hidden !== 'collision') return ann;
    marked = true;
    return { ...ann, [NO_ARROW_SEAT]: true } as Annotation;
  });
  return marked ? next : undefined;
}

/** Internal mark on the annotations of the layout that draws brackets and arrows in their tightest form (inTightForm). Authored JSON cannot set it. */
const TIGHT_FORM = Symbol('tightForm');

/** Whether these annotations draw in their tightest form. */
export function tightForm(annotations: readonly Annotation[]): boolean {
  return annotations.some((annotation) => TIGHT_FORM in annotation);
}

/**
 * The annotations of a column, combo or line layout, marked to take the least room: a growth rate in its run however short that is, brackets
 * in list order, and on a combo a difference as the arrow between its columns. Undefined where that form cannot print more than this layout:
 * every label reads somewhere, or the only comparison is a growth rate with room in its run.
 * Room for a comparison beside the marks can cost category names, and room over them can refuse a chart of a fixed height.
 */
export function inTightForm(annotations: readonly Annotation[] | undefined, layout: { refused?: false; labels: readonly PlacedLabel[]; annotations: readonly PlacedAnnotation[] } | { refused: true }, host: 'column' | 'combo' | 'line'): Annotation[] | undefined {
  const isDifference = ({ kind }: { kind: string }) => kind === 'diff' || kind === 'delta';
  const comparisons = annotations?.filter((ann) => ann.kind === 'cagr' || isDifference(ann)) ?? [];
  if (comparisons.length === 0 || annotations!.some((ann) => TIGHT_FORM in ann || NO_ARROW_SEAT in ann)) return undefined;
  const onCombo = host === 'combo' && comparisons.some(isDifference);
  const marked = () => annotations!.map((ann) => ({ ...ann, [TIGHT_FORM]: true, ...(onCombo && isDifference(ann) ? { placement: 'label' } : {}) }) as unknown as Annotation);
  if (layout.refused) return marked();
  const { labels, annotations: placed } = layout;
  const overRun = labels.some(({ slots }) => slots[0] === 'aboveArm');
  if (comparisons.length === 1 && comparisons[0]!.kind === 'cagr' && !overRun) return undefined;
  const brackets = new Set(onCombo ? placed.flatMap((ann) => (isDifference(ann) ? ann.labelId ?? [] : [])) : []);
  // A redundant label reads elsewhere on the chart, so a form that seats it prints no more.
  const lost = labels.filter(({ hidden }) => hidden && hidden !== 'redundant');
  if (!lost.some(({ kind, hidden }) => hidden === 'collision' || kind === 'category') && !(lost.length && labels.some(({ id, slots }) => brackets.has(id) && slots.includes('aboveArm')))) return undefined;
  return marked();
}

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
