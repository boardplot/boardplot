/**
 * The four drawing annotations: text, line, arrow and box. A point comes from
 * the data, never from pixels, so a drawing stays on its data at every size.
 * A stroke claims only its own ink, so a label inside a box stays free, and a
 * stretch that would cross a label placed earlier is cut around it: no line crosses text.
 */

import type { AnnotatePassInput } from './annotate';
import { isCategoryAlongY } from './annotateFields';
import { valueMapper } from './annotateTargets';
import { boxGap, rectsOverlap, type Point, type Rect } from './geometry';
import type { OccupiedIndex } from './label/occupied';
import type { SlotCandidate } from './label/solver';
import { arrowLook, type ArrowLook } from './annotationArrow';
import { dashToken, strokeToken } from './theme';
import type { Annotation, DrawingPoint } from './types/annotations';
import type { Id, OwnerRef } from './types/cell';
import type { LintWarning, PlacedAnnotation, SceneNode } from './types/scene';
import type { Theme } from './types/theme';

/** Size of a drawn arrow's head under `marks.arrow.style: 'compact'`. */
const DRAWING_ARROW_HEAD = 6;
/** Radius of a line point's marker: an arrow's tip keeps its gap from the marker's edge. */
const POINT_MARKER_R = 3;
/** Air between a drawn stroke and a label it is cut around. */
const CUT_CLEARANCE = 2;
/** Half the width of a stroke's claim. */
const CLAIM_HALF = 1;
/** A stretch shorter than this, left between two cuts, goes. */
const MIN_STRETCH = 4;
/** Distance of a text annotation's seats from its point. */
const TEXT_GAP = 8;
/** How far from a mark's end its value may stand to count as printed there. */
const VALUE_REACH = 12;
/** Air between a text and the value it stands over. */
const VALUE_GAP = 4;

/** Arrow shafts by node id: the head, the tip its shaft points to, and the arrow's look. */
export type DrawingCuts = Map<Id, { headId: Id; tip: Point; look: ArrowLook }>;

/**
 * A resolved point. `band` is the span of its category along the category axis, for a point given as { categoryId, value }.
 * `mark` is the radius of the mark the point sits on (0 for a bar end) and `owner` its data, for a point given by a data anchor; `seriesId` is the series that anchor names.
 */
type Resolved = (Point & { band?: [number, number]; mark?: number; owner?: OwnerRef; value?: number; seriesId?: Id }) | { error: string };

/** The air a box keeps outside a category band, the solver's label pad. */
const BOX_BAND_PAD = 2;
/** The air a box keeps past the bars and values it wraps. */
const BOX_VALUE_PAD = 4;

/** The point in the plot, or why there is none. A value never extends the axis. */
export function resolveDrawingPoint(input: AnnotatePassInput, point: DrawingPoint): Resolved {
  if (typeof point !== 'object' || point === null || !('value' in point)) {
    const found = input.resolve(point as never);
    return found ? { x: found.x, y: found.y, mark: found.lineAnchored ? found.markerRadius ?? POINT_MARKER_R : 0, owner: found.owner, ...(typeof point === 'object' && point !== null && 'seriesId' in point ? { seriesId: point.seriesId as Id } : {}) } : { error: 'unresolvable anchor' };
  }
  const mapper = valueMapper(input);
  if (!mapper) return { error: `this chart has no value scale, so it has no place for value ${point.value}` };
  const mapped = mapper.scale(point.value);
  const plot = input.bandPlot ?? input.plot;
  const [low, high] = mapper.axis === 'y' ? [plot.y, plot.y + plot.h] : [plot.x, plot.x + plot.w];
  if (!Number.isFinite(mapped) || mapped < low - 0.5 || mapped > high + 0.5) return { error: `value ${point.value} lies outside the plot; a drawing does not extend the axis` };
  const category = categoryPosition(input, point.categoryId);
  if (category === undefined) return { error: 'unresolvable category' };
  const band = categorySpan(input, point.categoryId);
  return { ...(mapper.axis === 'y' ? { x: category, y: mapped } : { x: mapped, y: category }), value: point.value, ...(band ? { band } : {}) };
}

/** A category's band along its axis, where the chart gives bands. */
function categorySpan(input: AnnotatePassInput, categoryId: Id): [number, number] | undefined {
  const band = (input.resolveCategoryBand ?? input.drawingCategoryBand)?.(categoryId);
  if (!band) return undefined;
  return isCategoryAlongY(band) ? [band.y, band.y + band.h] : [band.x, band.x + band.w];
}

/** Whether a box end takes its place from what is drawn there: a data anchor without a value. */
const wrapsCategory = (point: Resolved): boolean => !('error' in point) && point.value === undefined && point.owner?.categoryId !== undefined;

/** Whether a box waits until every label has its place: it wraps marks and values, so nothing gives way to it. */
export function boxWraps(from: Resolved, to: Resolved): boolean {
  return !('error' in from) && !('error' in to) && (wrapsCategory(from) || wrapsCategory(to));
}

/**
 * A box's two corners. An end given by category spans that category's whole band, so
 * the box wraps whole bars, their values and line markers; both ends on one category wrap that category.
 * Along the value axis an end with a value keeps it. Without a value it takes the edge of the marks and
 * values drawn in the box's categories; ends that name one series wrap that series only.
 */
export function boxCorners(input: AnnotatePassInput, from: Resolved, to: Resolved): [Resolved, Resolved] {
  if ('error' in from || 'error' in to) return [from, to];
  const alongX = valueMapper(input)?.axis === 'y';
  const ends = [from, to].map((point) => wrapsCategory(point)
    ? { ...point, wraps: true, band: slotOf(input, point.owner!.categoryId!) } : { ...point, wraps: false });
  if (!ends.some((end) => end.band)) return [from, to];
  const spans = ends.map((end): [number, number] => {
    const at = alongX ? end.x : end.y;
    // Beside a wrapped category the edge keeps the middle of the gap, clear of the next bar and of a label past the plot.
    const pad = end.wraps ? 0 : BOX_BAND_PAD;
    return end.band ? [end.band[0] - pad, end.band[1] + pad] : [at, at];
  });
  const span: [number, number] = [Math.min(spans[0]![0], spans[1]![0]), Math.max(spans[0]![1], spans[1]![1])];
  let [a, b] = [from, to].map((point) => alongX ? point.y : point.x) as [number, number];
  const series = ends.map((end) => end.wraps ? end.seriesId : undefined);
  const drawn = ends.some((end) => end.wraps && end.band) ? drawnReach(input, span, alongX, series.includes(undefined) ? undefined : series as Id[]) : undefined;
  if (drawn) {
    const far = (at: number): number => Math.abs(drawn[0] - at) > Math.abs(drawn[1] - at) ? drawn[0] : drawn[1];
    if (ends[0]!.wraps && ends[1]!.wraps) [a, b] = drawn;
    else if (ends[0]!.wraps) a = far(b);
    else b = far(a);
  }
  // On a plot that fills the canvas the outer edge keeps its whole stroke.
  const canvas = input.solveCtx.canvas;
  const hold = ({ x, y }: Point): Point => canvas ? { x: Math.max(canvas.x + 1, Math.min(x, canvas.x + canvas.w - 1)), y: Math.max(canvas.y + 1, Math.min(y, canvas.y + canvas.h - 1)) } : { x, y };
  return alongX ? [hold({ x: span[0], y: a }), hold({ x: span[1], y: b })] : [hold({ x: a, y: span[0] }), hold({ x: b, y: span[1] })];
}

/** The span of a box's category: its band, or on a continuous axis, where a period has no width, its slot. */
function slotOf(input: AnnotatePassInput, categoryId: Id): [number, number] | undefined {
  const band = categorySpan(input, categoryId);
  if (!band || band[1] - band[0] >= 1) return band;
  const slot = input.resolvePeriodSlot?.(categoryId);
  return slot && 'x' in slot ? [slot.x, slot.x + slot.w] : band;
}

/**
 * How far the marks and values of the categories inside `span` reach along the value axis, with air on a side that is
 * no baseline. A text that runs past the plot widens the span, and an edge moves out past a text or value line it would meet.
 */
function drawnReach(input: AnnotatePassInput, span: [number, number], alongX: boolean, series?: readonly Id[]): [number, number] | undefined {
  const { plot, bandPlot = plot } = input;
  const across = (rect: Rect): [number, number] => alongX ? [rect.x, rect.x + rect.w] : [rect.y, rect.y + rect.h];
  const along = (rect: Rect): [number, number] => alongX ? [rect.y, rect.y + rect.h] : [rect.x, rect.x + rect.w];
  const [start, end] = across(plot);
  const [low, high] = span;
  const inside = (at: number): boolean => at >= low && at <= high;
  const claims = input.occupied.snapshot();
  const cuts = ([from, to]: [number, number], at: number): boolean => from < at + CUT_CLEARANCE && to > at - CUT_CLEARANCE;
  let [near, far] = [Infinity, -Infinity];
  for (const { rect, kind, owner } of claims) {
    if (kind !== 'mark' && kind !== 'label') continue;
    const { annotationId, categoryId, seriesId } = owner;
    if (annotationId === undefined && series && !(seriesId !== undefined && series.includes(seriesId))) continue;
    const [from, to] = across(rect);
    // A name at the end of a line has no category.
    const slot = categoryId === undefined || annotationId !== undefined ? undefined : slotOf(input, categoryId);
    const own = inside(slot ? (slot[0] + slot[1]) / 2 : (from + to) / 2);
    const [near0, far0] = along(rect);
    // A category name or an axis title stands outside the plot.
    const [top, bottom] = along(slot ? plot : bandPlot);
    if (near0 >= bottom || far0 <= top) continue;
    if (kind === 'label' && (own || (slot === undefined && annotationId === undefined && seriesId !== undefined))
      && ((cuts([from, to], high) && to > end - CUT_CLEARANCE) || (cuts([from, to], low) && from < start + CUT_CLEARANCE))) {
      span[0] = Math.min(span[0], from - BOX_VALUE_PAD);
      span[1] = Math.max(span[1], to + BOX_VALUE_PAD);
    } else if (!own || slot === undefined) continue;
    if (annotationId !== undefined) continue;
    near = Math.min(near, near0);
    far = Math.max(far, far0);
  }
  if (near > far) return undefined;
  // Rows with a scale each have no common baseline.
  const base = valueMapper(input)?.scale(0) ?? NaN;
  const texts = claims.flatMap(({ rect, kind, part }) => {
    const [from, to] = across(rect);
    return (kind === 'label' && inside((from + to) / 2)) || (part === 'referenceLine' && from < high && to > low) ? [along(rect)] : [];
  });
  const edge = (at: number, out: -1 | 1): number => {
    if (Math.abs(at - base) < 1) return base;
    let reach = at + out * BOX_VALUE_PAD;
    for (let text; (text = texts.find((span) => cuts(span, reach)));) reach = text[out < 0 ? 0 : 1] + out * BOX_VALUE_PAD;
    return reach;
  };
  return [edge(near, -1), edge(far, 1)];
}

/** A category's position along its axis: the middle of its band where the chart gives bands, else its anchor. */
function categoryPosition(input: AnnotatePassInput, categoryId: Id): number | undefined {
  const axis = valueMapper(input)!.axis;
  if (input.resolveCategoryBand) {
    const band = input.resolveCategoryBand(categoryId);
    if (!band) return undefined;
    return isCategoryAlongY(band) ? band.y + band.h / 2 : band.x + band.w / 2;
  }
  const found = input.resolve(categoryId);
  return found ? (axis === 'y' ? found.x : found.y) : undefined;
}

/** Why a line, arrow or box has nothing to draw, or undefined when it has. */
export function drawingFailure(kind: 'line' | 'arrow' | 'box', from: Resolved, to: Resolved): string | undefined {
  if ('error' in from) return `from: ${from.error}`;
  if ('error' in to) return `to: ${to.error}`;
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  if (kind === 'box' ? dx < 1 || dy < 1 : Math.hypot(dx, dy) < 1) return kind === 'box' ? 'from and to must differ in both directions to make a box' : 'from and to are one point';
  return undefined;
}

/** The seats of a text annotation, in order: on the point, above, below, right, left. */
export function textSeats(at: Point, size: { w: number; h: number }): SlotCandidate[] {
  // Text may sit inside a bar, with a halo for contrast. It never straddles a bar's edge: that seat is blocked.
  const seat = (slot: string, x: number, y: number, penalty: number): SlotCandidate => ({ slot, rect: { x, y, w: size.w, h: size.h }, penalty, overColumns: true, needsBacking: true });
  const { w, h } = size;
  return [
    seat('at', at.x - w / 2, at.y - h / 2, 0),
    seat('above', at.x - w / 2, at.y - h - TEXT_GAP, 1),
    seat('below', at.x - w / 2, at.y + TEXT_GAP, 2),
    seat('right', at.x + TEXT_GAP, at.y - h / 2, 3),
    seat('left', at.x - w - TEXT_GAP, at.y - h / 2, 4),
  ];
}

/** How far over its first place a text on a mark rises to clear what stands there, such as the climb of a line, in text heights. */
const TEXT_RISE = 2;

/**
 * The last seat of a text on a mark: past the value printed there, on the side that value stands on, and raised
 * until it clears the lines and labels under it. Without it the value holds the seat above and the text has none.
 */
export function textSeatPastValue(input: AnnotatePassInput, at: Point & { owner?: OwnerRef }, size: { w: number; h: number }): SlotCandidate[] {
  if (at.owner === undefined) return [];
  const { occupied, plot } = input;
  // The mark's own value or total: the label nearest the point that starts in the plot, where no category name stands.
  const { categoryId, seriesId } = at.owner;
  const near = { x: at.x - VALUE_REACH, y: at.y - VALUE_REACH, w: 2 * VALUE_REACH, h: 2 * VALUE_REACH };
  const value = occupied.hitsWhich(near, 0)
    .filter(({ kind, owner, rect }) => kind === 'label' && owner.annotationId === undefined && owner.categoryId === categoryId
      && (seriesId === undefined || owner.seriesId === seriesId) && rectsOverlap(rect, plot))
    .sort((a, b) => boxGap(a.rect, { ...at, w: 0, h: 0 }) - boxGap(b.rect, { ...at, w: 0, h: 0 }))[0]?.rect;
  const seat = (slot: string, x: number, y: number): SlotCandidate[] => [{ slot, rect: { x, y, w: size.w, h: size.h }, penalty: 5, needsBacking: true }];
  if (value && value.y <= at.y && value.y + value.h >= at.y) {
    return value.x >= at.x ? seat('rightOfValue', value.x + value.w + TEXT_GAP, at.y - size.h / 2) : seat('leftOfValue', value.x - TEXT_GAP - size.w, at.y - size.h / 2);
  }
  // Between two rows of a bar or dot chart a text belongs to neither.
  if (valueMapper(input)?.axis === 'x') return [];
  const x = Math.max(plot.x, Math.min(at.x - size.w / 2, plot.x + plot.w - size.w));
  // Under a negative column the text stands between its value and the category names, so it may leave the plot.
  if (value && value.y > at.y) return seat('belowValue', x, value.y + value.h + VALUE_GAP).map((below) => ({ ...below, outsidePlot: true }));
  const first = (value ? value.y - VALUE_GAP : at.y - TEXT_GAP) - size.h;
  let y = first;
  while (first - y < size.h * TEXT_RISE && occupied.hitsWhich({ x, y, w: size.w, h: size.h }, CUT_CLEARANCE).length > 0) y -= CUT_CLEARANCE;
  return seat('aboveValue', x, y);
}

/** Claims one straight stroke: its thin box, or on a diagonal its bounding rect with the polygon of the stroke. */
function claimStroke(occupied: OccupiedIndex, a: Point, b: Point, id: Id): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const box: Rect = { x: Math.min(a.x, b.x) - CLAIM_HALF, y: Math.min(a.y, b.y) - CLAIM_HALF, w: Math.abs(dx) + 2 * CLAIM_HALF, h: Math.abs(dy) + 2 * CLAIM_HALF };
  if (Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) {
    occupied.claim(box, 'annotation', { annotationId: id }, 'drawing');
    return;
  }
  const length = Math.hypot(dx, dy);
  const nx = (-dy / length) * CLAIM_HALF;
  const ny = (dx / length) * CLAIM_HALF;
  occupied.claim(box, 'annotation', { annotationId: id }, 'drawing', [
    { x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny },
    { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny },
  ]);
}

/**
 * Draws the nodes of a line, an arrow or a box and claims its strokes. Returns the node ids.
 * `toMark` is the radius of the mark under an arrow's end: the tip stops the
 * theme's tip gap off its edge. `short` hears of a shaft under the theme's shortest.
 */
export function drawDrawing(
  ann: Extract<Annotation, { kind: 'line' | 'arrow' | 'box' }>,
  id: Id,
  from: Point,
  to: Point,
  theme: Theme,
  occupied: OccupiedIndex,
  nodes: SceneNode[],
  nid: (part: string) => Id,
  cuts: DrawingCuts,
  toMark?: number,
  short?: (shaft: number, minimum: number, dropped: boolean) => void,
): Id[] {
  const look = ann.kind === 'arrow' ? arrowLook(theme, { size: DRAWING_ARROW_HEAD }) : undefined;
  const width = look?.stroke ?? strokeToken(theme, 'rule');
  const owner = { annotationId: id };
  const paint = { stroke: { token: 'ink' } as const, width, owner, part: 'drawing', ...(ann.dashed ? { dash: dashToken(theme, 'reference') } : {}) };
  const run = (a: Point, b: Point): Id => {
    const nodeId = nid('drawing');
    nodes.push({ t: 'line', id: nodeId, x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...paint });
    return nodeId;
  };
  if (ann.kind === 'box') {
    const [left, right] = [Math.min(from.x, to.x), Math.max(from.x, to.x)];
    const [top, bottom] = [Math.min(from.y, to.y), Math.max(from.y, to.y)];
    // The two level edges reach over the corners, so the corners close.
    const cap = width / 2;
    const edges: [Point, Point][] = [
      [{ x: left - cap, y: top }, { x: right + cap, y: top }],
      [{ x: right, y: top }, { x: right, y: bottom }],
      [{ x: right + cap, y: bottom }, { x: left - cap, y: bottom }],
      [{ x: left, y: bottom }, { x: left, y: top }],
    ];
    return edges.map(([a, b]) => {
      claimStroke(occupied, a, b, id);
      return run(a, b);
    });
  }
  if (!look) {
    claimStroke(occupied, from, to, id);
    return [run(from, to)];
  }
  const full = Math.hypot(to.x - from.x, to.y - from.y);
  const ux = (to.x - from.x) / full;
  const uy = (to.y - from.y) / full;
  // The tip stops short of the mark it points at; a point in open plot keeps it.
  const pull = look.standard && toMark !== undefined ? Math.min(toMark + look.tipGap, full / 2) : 0;
  const tip = { x: to.x - ux * pull, y: to.y - uy * pull };
  const length = full - pull;
  if (look.standard && length - look.depth < look.minShaft) {
    // An arrow with no shaft left is not drawn: its head would reach behind its tail.
    short?.(Math.max(0, length - look.depth), look.minShaft, length - look.depth < 1);
    if (length - look.depth < 1) return [];
  }
  claimStroke(occupied, from, tip, id);
  const shaft = Math.min(look.shaftEnd, length);
  const shaftId = run(from, { x: tip.x - ux * shaft, y: tip.y - uy * shaft });
  const headId = nid('drawingHead');
  nodes.push({ t: 'path', id: headId, d: look.head(tip, Math.atan2(uy, ux)), fill: { token: 'ink' }, owner, part: 'drawing' });
  cuts.set(shaftId, { headId, tip, look });
  return [shaftId, headId];
}

/** The stretches of the run from `a` to `b` that clear every label, in order. Undefined when no label is in the way. */
function stretchesClearOfText(occupied: OccupiedIndex, a: Point, b: Point, air = CUT_CLEARANCE): [Point, Point][] | undefined {
  const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  const spans = occupied.hitsWhich(box, air)
    .filter((claim) => claim.kind === 'label')
    .flatMap((claim) => {
      const span = segmentSpanInRect(a, b, claim.rect, air);
      return span ? [span] : [];
    })
    .sort((u, v) => u[0] - v[0]);
  if (spans.length === 0) return undefined;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const at = (t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const stretches: [Point, Point][] = [];
  let from = 0;
  for (const [t0, t1] of spans) {
    if (t0 > from && (t0 - from) * length >= MIN_STRETCH) stretches.push([at(from), at(t0)]);
    from = Math.max(from, t1);
  }
  if (from < 1 && (1 - from) * length >= MIN_STRETCH) stretches.push([at(from), b]);
  return stretches;
}

/**
 * After the solve: each drawn run breaks around every label it crosses, with a
 * warning that names the annotation. The rest of the drawing stays. An arrow
 * whose tip lies on a label, or lost its shaft to one, ends before that label
 * with its head there. It loses its head only when no run is left for a head and a shaft.
 */
export function cutDrawingsAroundText(nodes: SceneNode[], placed: PlacedAnnotation[], occupied: OccupiedIndex, warnings: LintWarning[], cuts: DrawingCuts): void {
  const warned = new Set<Id>();
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (node.t !== 'line' || node.part !== 'drawing') continue;
    const a = { x: node.x1, y: node.y1 };
    let b = { x: node.x2, y: node.y2 };
    let stretches = stretchesClearOfText(occupied, a, b);
    const arrow = cuts.get(node.id);
    const headOnText = arrow !== undefined && (stretchesClearOfText(occupied, b, arrow.tip) !== undefined);
    if (!stretches && !headOnText) continue;
    let headless = arrow !== undefined && (headOnText || (stretches !== undefined && stretches.at(-1)?.[1] !== b));
    if (arrow && headless) {
      const { look } = arrow;
      const run = stretchesClearOfText(occupied, a, arrow.tip, CUT_CLEARANCE + look.half)
        ?.filter(([p, q]) => Math.hypot(q.x - p.x, q.y - p.y) >= look.depth + look.minShaft).at(-1);
      const head = nodes.find((entry) => entry.id === arrow.headId);
      if (run && head?.t === 'path') {
        const tip = run[1];
        const angle = Math.atan2(tip.y - a.y, tip.x - a.x);
        head.d = look.head(tip, angle);
        b = { x: tip.x - Math.cos(angle) * look.shaftEnd, y: tip.y - Math.sin(angle) * look.shaftEnd };
        stretches = stretchesClearOfText(occupied, a, b);
        headless = false;
      }
    }
    const id = node.owner.annotationId!;
    const record = placed.find((entry) => entry.id === id);
    const pieces = (stretches ?? [[a, b] as [Point, Point]]).map(([p, q], n) => ({ ...node, id: n === 0 ? node.id : `${node.id}:${n}`, x1: p.x, y1: p.y, x2: q.x, y2: q.y }));
    const after = nodes.splice(i + 1);
    nodes.length = i;
    nodes.push(...pieces, ...after);
    if (record) record.nodeIds = record.nodeIds.filter((nodeId) => nodeId !== node.id).concat(pieces.map((piece) => piece.id));
    if (arrow && headless) {
      const headAt = nodes.findIndex((entry) => entry.id === arrow.headId);
      if (headAt >= 0) nodes.splice(headAt, 1);
      if (record) record.nodeIds = record.nodeIds.filter((nodeId) => nodeId !== arrow.headId);
    }
    if (!warned.has(id)) {
      warned.add(id);
      warnings.push({
        code: 'draw-crosses-text',
        severity: 'warn',
        message: `${record?.kind ?? 'drawing'} '${id}' would cross text, so it breaks around the label there`,
        owner: { annotationId: id },
        suggest: 'Move the drawing to other points, or move the label with labelOffsets.',
      });
    }
  }
}

/**
 * Whether the segment a-b passes through `rect` grown by `pad` on every side
 * (Liang-Barsky clipping). A label box tested with the stroke's half width
 * plus its air as `pad` touches the drawn line exactly when this is true.
 */
/** The part of the segment from `a` to `b` inside `rect` grown by `pad`, as fractions [t0, t1] of it, or undefined when it misses. */
export function segmentSpanInRect(a: Point, b: Point, rect: Rect, pad = 0): [number, number] | undefined {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    return t0 <= t1;
  };
  return clip(-dx, a.x - rect.x + pad) && clip(dx, rect.x + rect.w + pad - a.x)
    && clip(-dy, a.y - rect.y + pad) && clip(dy, rect.y + rect.h + pad - a.y) ? [t0, t1] : undefined;
}
