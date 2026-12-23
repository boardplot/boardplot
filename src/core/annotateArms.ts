import { emphasisWeight, strokeToken, dashToken } from './theme';
/**
 * CAGR liftArm (columns/lines) and shiftCapsule (horizontal bars), plus
 * level-difference arrows in both orientations. Arithmetic stays in the
 * annotate pass; this module only places engine-computed text.
 */

import { rectsOverlap, type Point, type Rect } from './geometry';
import { PRIORITY, SERIES_VALUE_GAP, type LabelRequest } from './label/solver';
import { arrowLook, type ArrowLook } from './annotationArrow';
import { anchorValueBox } from './annotateCallout';
import { tightForm } from './annotateParts';
import { computedTextRole } from './textRole';
import type { OccupiedIndex } from './label/occupied';
import type { Id, OwnerRef } from './types/cell';
import type { AnnotationDerivation, PlacedAnnotation, SceneNode } from './types/scene';
import type { Theme } from './types/theme';
import type { TextMeasurer, FontSpec } from './text';
import type { AnchorResolution, AnnotatePassInput } from './annotate';
import { maxOf, minOf, pushAll } from './arrays';
import { fmtPathNumber as fmt } from './curve';

const ARM_CLEARANCE = 10;
const ARM_STEP = 8;
const MAX_LIFTS = 40;
/** A bracket's or a difference's head under `marks.arrow.style: 'compact'`. */
const ARM_ARROW = 5;
/** The arrow look of a bracket or a difference. */
const armLook = (theme: Theme): ArrowLook => arrowLook(theme, { size: ARM_ARROW });
const ARM_START_GAP = 12;
/** Radius of a line point's marker, where a difference arrow runs to the point itself. */
const LEVEL_POINT_R = 3;
const ARM_END_GAP = 12;
/** A growth bracket with its label on the run: the arrow stops this far over the end label. */
const ARM_END_GAP_ON_ARM = 4;
/** The air the run leaves beside a label seated on it (REFERENCE_LABEL_CLEARANCE). */
const ON_ARM_CLEARANCE = 3;
/** The start leg of a bracket that floats over a line. */
const STUB = 10;
/** The shortest run that still reads as a line on each side of a label seated on it. */
const MIN_RUN_BESIDE_LABEL = 8;
/**
 * The highest a run with its label on it sits: this far under the top of the
 * frame's plot area (the end of the header), so the label keeps clear air
 * under the subtitle (the run sits 38.5 px under the subtitle baseline at
 * 400 to 960 px; the plot area starts about 5.5 px under it).
 */
const ON_ARM_TOP = 41;
const MIN_LEG = 16;
/** Bar inset (AnnotatePassInput.barInset): the arm stands this far right of the bars it spans. */
const INSET_ARM = 22;
/** Bar inset: air between a bar end and the arm's leg or arrow tip, and between the arm and its label. */
const INSET_GAP = 6;
/** Bar inset: the shortest leg shaft beside the arrowhead. */
const INSET_MIN_LEG = 4;
/** Bar inset: the arrow of a gap stops this far from the shorter bar's end. */
const INSET_TIP_GAP = 4;
/** A straight growth arrow's head, larger than a bracket's: it closes a long slanted line. */
const STRAIGHT_ARROW_HEAD = 10;
/** A straight arrow is tested for clear air every this many px; a probe covers 6. */
const STRAIGHT_ARROW_PROBE = 4;
/** The oval's half axes over the rate's size, so the corners of the text stay inside it. */
const OVAL_RX = 0.72;
const OVAL_RY = 1;

/** Parts of a computed comparison text, so a bar can style its lead apart from its number. */
interface ComparisonParts {
  lead: string;
  value: string;
}

export interface ArmDrawPass {
  input: AnnotatePassInput;
  nodes: SceneNode[];
  labelRequests: LabelRequest[];
  placed: PlacedAnnotation[];
  nid: (part: string) => Id;
  priority?: number;
  /** The unit a difference between two levels gives up where no seat takes its whole text. */
  spareUnit?: string;
  addLegDeficit: (pixels: number) => void;
  /**
   * Arrow heights for a level difference, in the chart's order of preference.
   * The funnel names its own, because the gaps between its rows hold the step
   * captions. Absent, the generic heights apply.
   */
  diffHeights?: readonly number[];
  /**
   * Append a warning to the run's log, owned by the annotation being drawn.
   * A comparison hook that drops furniture rather than drawing it says so
   * here; the pass owns the log, so the hook never touches it directly.
   */
  warn?: (code: string, message: string, suggest?: string) => void;
}

function ownAnchorMark(occupiedOwner: OwnerRef, occupiedKind: string, occupiedPart: string | undefined, anchorOwner: OwnerRef): boolean {
  const sameCategory =
    anchorOwner.categoryId !== undefined && occupiedOwner.categoryId === anchorOwner.categoryId;
  return (
    occupiedKind === 'mark' &&
    sameCategory &&
    ((anchorOwner.seriesId === undefined && occupiedOwner.seriesId === undefined) ||
      ((occupiedPart === 'segment' || occupiedPart === 'bar') &&
        (anchorOwner.seriesId === undefined || occupiedOwner.seriesId === anchorOwner.seriesId)))
  );
}

function claimSegment(
  occupied: OccupiedIndex,
  annId: Id,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  part: 'arm' | 'leg',
): void {
  occupied.claim(
    {
      x: Math.min(x0, x1) - 3,
      y: Math.min(y0, y1) - 3,
      w: Math.abs(x1 - x0) + 6,
      h: Math.abs(y1 - y0) + 6,
    },
    'annotation',
    { annotationId: annId },
    part,
  );
}

/** The head's own box under the standard (it points along `angle`); a 10 px square round the tip under 'compact'. */
function claimArrowHead(occupied: OccupiedIndex, annId: Id, x: number, y: number, look: ArrowLook, angle: number): void {
  if (!look.standard) {
    occupied.claim({ x: x - 5, y: y - 5, w: 10, h: 10 }, 'annotation', { annotationId: annId }, 'arrowHead');
    return;
  }
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const bx = x - ux * look.depth;
  const by = y - uy * look.depth;
  const xs = [x, bx - uy * look.half, bx + uy * look.half];
  const ys = [y, by + ux * look.half, by - ux * look.half];
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  occupied.claim({ x: x0 - 1, y: y0 - 1, w: Math.max(...xs) - x0 + 2, h: Math.max(...ys) - y0 + 2 }, 'annotation', { annotationId: annId }, 'arrowHead');
}

/**
 * A slanted line claims its own strip, not the box around it, so the marks
 * under it keep their labels. It follows the data, so it is no 'arm': the
 * headroom lint reads an arm as furniture pinned to the top of the plot.
 */
function claimSlantedLine(occupied: OccupiedIndex, annId: Id, p: Point, q: Point): void {
  const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  const nx = ((q.y - p.y) / length) * 3;
  const ny = ((p.x - q.x) / length) * 3;
  occupied.claim(
    { x: Math.min(p.x, q.x) - 3, y: Math.min(p.y, q.y) - 3, w: Math.abs(q.x - p.x) + 6, h: Math.abs(q.y - p.y) + 6 },
    'annotation',
    { annotationId: annId },
    'slantedArrow',
    [{ x: p.x + nx, y: p.y + ny }, { x: q.x + nx, y: q.y + ny }, { x: q.x - nx, y: q.y - ny }, { x: p.x - nx, y: p.y - ny }],
  );
}

function measureArmLabel(input: { theme: Theme; measure: TextMeasurer }, text: string) {
  const font = { family: input.theme.type.family, ...input.theme.type.label, weight: emphasisWeight(input.theme) };
  return { font, tsize: input.measure(text, font) };
}

function laneTop(occupied: OccupiedIndex, plotY: number, x: number, anchorY: number, anchorOwner: OwnerRef, ceiling = -Infinity): number {
  let top = anchorY;
  for (const o of occupied.snapshot()) {
    const r = o.rect;
    if (ownAnchorMark(o.owner, o.kind, o.part, anchorOwner) || (o.kind !== 'label' && r.y + r.h <= plotY) || r.y + r.h <= ceiling) continue;
    if (x >= r.x - 3 && x <= r.x + r.w + 3 && r.y < anchorY) top = Math.min(top, r.y);
  }
  return top;
}

/** The horizontal twin of laneTop: the right edge of what stands in a bar's lane. */
function laneRight(occupied: OccupiedIndex, plotRight: number, y: number, anchorX: number, anchorOwner: OwnerRef): number {
  let right = anchorX;
  for (const o of occupied.snapshot()) {
    const r = o.rect;
    if (ownAnchorMark(o.owner, o.kind, o.part, anchorOwner) || (o.kind !== 'label' && r.x >= plotRight)) continue;
    if (y >= r.y - 3 && y <= r.y + r.h + 3 && r.x + r.w > anchorX) right = Math.max(right, r.x + r.w);
  }
  return right;
}

/**
 * An anchor under another series' mark: a middle layer of a stack, or a line
 * point below another line. The lane's top is then that other mark, so a leg
 * from there would read as the growth of the total or of the other series.
 */
function buried(occupied: OccupiedIndex, anchor: AnchorResolution): boolean {
  const own = anchor.series?.id;
  if (own === undefined && anchor.underLines !== true) return false;
  const over = occupied.snapshot().filter(({ rect }) => anchor.x >= rect.x && anchor.x <= rect.x + rect.w && rect.y < anchor.y - 1);
  // Over a column total that a shorter bracket reaches, the longer one ends above that bracket, as on column.
  if (own === undefined && over.some(({ part }) => part === 'arrowHead' || part === 'leg')) return false;
  return over.some(({ kind, owner }) => kind === 'mark' && owner.seriesId !== undefined && owner.seriesId !== own);
}

/**
 * Where a leg into a stack runs: beside the value labels of the column above
 * the anchor, on the given side, while that stays inside the column. A line
 * point keeps its x, and a leg that finds no room crosses at the centre.
 */
function besideLabels(input: AnnotatePassInput, anchor: AnchorResolution, side: number): number {
  if (anchor.lineAnchored) return anchor.x;
  const lane = input.occupied.snapshot().filter(({ rect }) =>
    anchor.x >= rect.x - 1 && anchor.x <= rect.x + rect.w + 1 && rect.y < anchor.y - 1 && rect.y >= input.plot.y);
  const labels = lane.filter(({ kind }) => kind === 'label').map(({ rect }) => rect);
  const column = lane.filter(({ kind, owner }) => kind === 'mark' && owner.seriesId !== anchor.series?.id).map(({ rect }) => rect);
  if (labels.length === 0 || column.length === 0) return anchor.x;
  const x = side < 0 ? minOf(labels.map((r) => r.x)) - 4 : maxOf(labels.map((r) => r.x + r.w)) + 4;
  return column.every((r) => x >= r.x + 3 && x <= r.x + r.w - 3) ? x : anchor.x;
}

/**
 * The stretches of a vertical leg at x, top to bottom, that cross no text
 * and, on a line, no other series' point or stroke. A leg down to a buried
 * anchor passes the marks above it; it breaks where it would strike a label.
 */
function legRuns(occupied: OccupiedIndex, x: number, top: number, bottom: number, anchor: AnchorResolution): [number, number][] {
  const cuts = occupied.snapshot()
    .filter(({ kind, owner, rect }) =>
      (kind === 'label' || (anchor.lineAnchored === true && kind === 'mark' && owner.seriesId !== anchor.series?.id)) &&
      x >= rect.x - 1 && x <= rect.x + rect.w + 1 && rect.y - 2 > top && rect.y < bottom)
    .map(({ rect }) => [rect.y - 2, rect.y + rect.h + 2] as const)
    .sort((p, q) => p[0] - q[0]);
  const runs: [number, number][] = [];
  let y = top;
  for (const [from, to] of cuts) {
    if (from > y) runs.push([y, Math.min(from, bottom)]);
    y = Math.max(y, to);
  }
  if (y < bottom) runs.push([y, bottom]);
  return runs;
}

function pushCagrPlacement(
  pass: ArmDrawPass,
  annId: Id,
  text: string,
  computed: string,
  font: FontSpec,
  candidates: LabelRequest['candidates'],
  nodeIds: Id[],
  derivation?: AnnotationDerivation,
  kind: 'cagr' | 'diff' | 'delta' = 'cagr',
): void {
  pass.labelRequests.push({
    id: `annotation:${annId}`,
    kind: 'annotation',
    role: computedTextRole(text, computed),
    owner: { annotationId: annId },
    text,
    lines: [text],
    typeRole: 'label', font,
    priority: pass.priority ?? PRIORITY.valueLine,
    candidates,
  });
  pass.placed.push({
    id: annId,
    kind,
    computedText: computed,
    nodeIds,
    labelId: `annotation:${annId}`,
    ...(derivation ? { derivation } : {}),
  });
}

function drawLiftedCagrArm(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
  kind: 'cagr' | 'diff' | 'delta' = 'cagr',
): void {
  const { input, nodes, nid } = pass;
  const { font, tsize } = measureArmLabel(input, text);
  const tight = tightForm(input.annotations);
  // In its tightest form a growth rate of the columns ends over the line: a leg down to them takes the seat of a change of the line.
  if (tight && kind === 'cagr') [a, b] = [{ ...a, underLines: false }, { ...b, underLines: false }];
  // An anchor inside a stack or under another line gets a leg down to itself;
  // in a stack the leg steps beside the labels above it, the start leftward, the arrow rightward.
  const buriedA = buried(input.occupied, a);
  const buriedB = buried(input.occupied, b);
  const outward = a.x <= b.x ? 1 : -1;
  if (buriedA) a = { ...a, x: besideLabels(input, a, -outward) };
  if (buriedB) b = { ...b, x: besideLabels(input, b, outward) };
  const leftAnchor = a.x <= b.x ? a : b;
  const rightAnchor = a.x <= b.x ? b : a;
  const spanX0 = leftAnchor.x;
  const spanX1 = rightAnchor.x;
  const look = armLook(input.theme);
  // A difference drawn as the growth bracket prints on its run too, as on column.
  const compact = input.cagrLabelOnArm === true || kind !== 'cagr';
  const earlier = tight ? [] : pass.labelRequests;
  // The text of a shorter bracket under this one has no box yet: a leg stops above the seat it takes on its run.
  // Two brackets from one column share the start leg, which breaks around text on the run instead.
  const sharedStart = (id: Id | undefined) => input.occupied.some({ x: a.x, y: input.plot.y, w: 0, h: input.plot.h }, 1, ({ owner, part, rect }) =>
    part === 'leg' && owner.annotationId === id && Math.abs(rect.x + rect.w / 2 - a.x) < 1);
  const armTop = (input.bandCeiling ?? input.plot.y) + ON_ARM_TOP;
  const topAt = (x: number, anchor: AnchorResolution) => {
    const top = laneTop(input.occupied, input.plot.y, x, anchor.y, anchor.owner, input.laneCeiling);
    const shared = (id: Id | undefined) => anchor !== b && sharedStart(id);
    return Math.min(top, ...earlier.flatMap(({ candidates, owner }) => candidates.filter(({ slot, rect: r }, i) =>
      // Text over a run moves a shared leg only where the chart has the room; without it, that text takes the run.
      (slot === 'onArm' ? !shared(owner.annotationId) : compact && i === 0 && slot === 'aboveArm' && (!shared(owner.annotationId) || r.y - ARM_START_GAP - MIN_LEG >= armTop))
      && x >= r.x - look.half - 2 && x <= r.x + r.w + look.half + 2).map(({ rect }) => rect.y)));
  };
  const startY = topAt(spanX0, leftAnchor);
  const endY = topAt(spanX1, rightAnchor);
  const direction = a.x <= b.x ? 1 : -1;
  const fromY = direction === 1 ? startY : endY;
  const toY = direction === 1 ? endY : startY;
  // Over a run too short to show on both sides of it, the label stands above the run.
  const onArm = compact && (tight || (spanX1 - spanX0 - tsize.width) / 2 - ON_ARM_CLEARANCE >= MIN_RUN_BESIDE_LABEL);
  const endGap = compact ? ARM_END_GAP_ON_ARM : ARM_END_GAP;
  const endpointCeiling = Math.min(startY, endY) - ARM_CLEARANCE - 8;
  const labelX = (spanX0 + spanX1) / 2 - tsize.width / 2;
  const labelAt = (y: number): Rect => onArm
    ? { x: labelX, y: y - tsize.height / 2, w: tsize.width, h: tsize.height }
    : { x: labelX, y: y - 4 - tsize.height, w: tsize.width, h: tsize.height };
  const armFloor = compact
    ? Math.max(input.plot.y + (onArm ? tsize.height / 2 : tsize.height + 4) + 2, armTop)
    : input.plot.y + tsize.height + 6;
  let armY = Math.max(endpointCeiling, armFloor);
  let bandOvershoot = 0;
  // Floating stubs keep a line's arm off the plot frame; an arm that names
  // one series of several runs its legs to that series' points instead,
  // unless a leg would pass another series' point on the way.
  const stubs = a.lineAnchored && b.lineAnchored && (!a.series && !b.series || buriedA || buriedB);
  // The rate over an earlier bracket has no box yet either: this bracket keeps off that seat, also with the arrowhead and the stub of a run over a line.
  const seats = earlier.flatMap(({ candidates }) => candidates.slice(0, 1).filter(({ slot }) => slot === 'aboveArm').map(({ rect }) => rect));
  for (let i = 0; i < MAX_LIFTS; i++) {
    const armRect: Rect = { x: spanX0, y: armY - 3, w: spanX1 - spanX0, h: 6 };
    const labelRect: Rect = labelAt(armY);
    const blocked = input.occupied.hits(armRect, 2) || input.occupied.hits(labelRect, 2)
      || seats.some((seat) => rectsOverlap(seat, armRect, stubs ? 4 : 2) || rectsOverlap(seat, labelRect, 2)
        || stubs && rectsOverlap(seat, { x: a.x - 3, y: armY - 3, w: 6, h: STUB + 6 }, 2));
    if (armY <= endpointCeiling && !blocked) break;
    // A blocked label that has left the band over the plot runs
    // into the header. Report the overshoot, so a chart that can grow its band
    // (column CAGR_PAD) makes the room instead of lifting the label off the canvas.
    if (blocked && bandOvershoot === 0 && labelRect.y < input.plot.y) bandOvershoot = input.plot.y - labelRect.y;
    armY -= ARM_STEP;
  }
  if (bandOvershoot > 0 && labelAt(armY).y < input.plot.y) pass.addLegDeficit(bandOvershoot);
  if (!stubs) {
    // A leg keeps 16 px past the shaft's end in either look (the arm carries the length): the larger
    // head of the standard takes it from the shaft, so a bracket asks no more room than before.
    const legFloor = Math.min(fromY - ARM_START_GAP, toY - endGap - look.shaftEnd) - MIN_LEG;
    if (armY > legFloor) {
      const candidate = Math.max(legFloor, armFloor);
      const candidateArm: Rect = { x: spanX0, y: candidate - 3, w: spanX1 - spanX0, h: 6 };
      const candidateLabel: Rect = labelAt(candidate);
      if (
        candidate < armY &&
        candidate <= endpointCeiling &&
        !input.occupied.hits(candidateArm, 2) &&
        !input.occupied.hits(candidateLabel, 2)
      ) {
        armY = candidate;
      }
      // A difference's run lifted above its floor cannot take a seat over it: its legs need the floor to clear them.
      if (armY > legFloor) pass.addLegDeficit((kind === 'cagr' ? armY : Math.max(armY, armFloor)) - legFloor);
    }
  }

  const pathId = nid('arm');
  const headId = nid('arrowHead');
  if (stubs) {
    const armEnd = b.x - direction * look.shaftEnd;
    nodes.push({
      t: 'path', id: pathId, d: `M${a.x} ${armY + STUB}L${a.x} ${armY}L${armEnd} ${armY}`,
      stroke: { token: 'ink' }, width: look.stroke, owner: { annotationId: annId }, part: 'arm',
    });
    nodes.push({
      t: 'path', id: headId, d: look.head({ x: b.x, y: armY }, direction === 1 ? 0 : Math.PI),
      fill: { token: 'ink' }, owner: { annotationId: annId }, part: 'arrowHead',
    });
    claimSegment(input.occupied, annId, a.x, armY + STUB, a.x, armY, 'leg');
    claimSegment(input.occupied, annId, a.x, armY, armEnd, armY, 'arm');
    claimArrowHead(input.occupied, annId, b.x, armY, look, direction === 1 ? 0 : Math.PI);
  } else {
    // A buried anchor's leg runs down to the segment edge, or to the point; a value printed right over it
    // (a column's, under a line) keeps the gap it has on a column that nothing stands over. A leader is no value.
    const reach = (anchor: AnchorResolution, valueGap: number) => {
      const value = anchor.lineAnchored ? undefined : input.occupied.hitsWhich({ x: anchor.x - look.half, y: anchor.y - 8, w: look.half * 2, h: 7 }, 0)
        .find(({ kind, rect }) => kind === 'label' && rect.w > look.half && rect.y + rect.h <= anchor.y)
        // A chart that seats its values with its brackets has not placed this one yet: the leg leaves its first seat free.
        ?? (anchor.underLines ? input.labelRequests?.find((request) => request.kind === 'grandTotal' && !request.redundant && request.owner.categoryId === anchor.owner.categoryId)?.candidates[0] : undefined);
      return value && value.rect.y < anchor.y ? value.rect.y - valueGap : anchor.y - (anchor.lineAnchored ? 6 : 4);
    };
    const legStartY = buriedA ? reach(a, ARM_START_GAP) : fromY - ARM_START_GAP;
    const tipY = buriedB ? reach(b, endGap) : toY - endGap;
    const legEndY = tipY - look.shaftEnd;
    const up = legRuns(input.occupied, a.x, armY, legStartY, a).reverse()
      .map(([top, bottom]) => `M${a.x} ${bottom}L${a.x} ${top}`).join('');
    const down = legRuns(input.occupied, b.x, armY, legEndY, b)
      .map(([top, bottom], index) => `${index === 0 ? '' : `M${b.x} ${top}`}L${b.x} ${bottom}`).join('');
    nodes.push({
      t: 'path', id: pathId,
      d: `${up}L${b.x} ${armY}${down}`,
      stroke: { token: 'ink' }, width: look.stroke, owner: { annotationId: annId }, part: 'arm',
    });
    nodes.push({
      t: 'path', id: headId,
      d: look.head({ x: b.x, y: tipY }, Math.PI / 2),
      fill: { token: 'ink' }, owner: { annotationId: annId }, part: 'arrowHead',
    });
    claimSegment(input.occupied, annId, a.x, legStartY, a.x, armY, 'leg');
    if (onArm) {
      // The run is claimed either side of the label's seat; the label takes the seat, the run breaks there.
      const seat0 = labelX - ON_ARM_CLEARANCE;
      const seat1 = labelX + tsize.width + ON_ARM_CLEARANCE;
      if (seat0 > Math.min(a.x, b.x)) claimSegment(input.occupied, annId, Math.min(a.x, b.x), armY, seat0, armY, 'arm');
      if (seat1 < Math.max(a.x, b.x)) claimSegment(input.occupied, annId, seat1, armY, Math.max(a.x, b.x), armY, 'arm');
    } else claimSegment(input.occupied, annId, a.x, armY, b.x, armY, 'arm');
    claimSegment(input.occupied, annId, b.x, armY, b.x, legEndY, 'leg');
    // A head 4 px over the end label claims its own box (it points down, 4.5 px tall), not a square past its tip.
    if (compact) {
      input.occupied.claim(look.standard ? { x: b.x - look.half, y: tipY - look.depth, w: look.half * 2, h: look.depth } : { x: b.x - 3, y: tipY - 5, w: 6, h: 5 },
        'annotation', { annotationId: annId }, 'arrowHead');
    } else claimArrowHead(input.occupied, annId, b.x, tipY, look, Math.PI / 2);
  }

  pushCagrPlacement(pass, annId, text, computed, font, [
    ...(onArm && !stubs ? [{ slot: 'onArm', rect: labelAt(armY), penalty: 0 }] : []),
    { slot: 'aboveArm', rect: { x: labelX, y: armY - 4 - tsize.height, w: tsize.width, h: tsize.height }, penalty: onArm ? 1 : 0 },
    // Under a run as short as the label, the label would stand on both legs.
    ...(compact && !onArm && !stubs ? [{ slot: 'onArm', rect: { x: labelX, y: armY - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 1 }]
      : [{ slot: 'belowArm', rect: { x: labelX, y: armY + 4, w: tsize.width, h: tsize.height }, penalty: onArm ? 2 : 1 }]),
  ], [pathId, headId], derivation, kind);
}

/**
 * The growth arrow: one straight line from over the
 * first anchor to over the last, the rate in an oval on its middle. The line
 * lifts away from the plot until it clears what stands under it; at the edge of
 * the plot an end stops and the line flattens. Where no line clears the chart
 * this reports the room it lacks, so a chart that can grow its band makes it,
 * and returns false: the bracket draws, and says why.
 */
function drawStraightCagrArrow(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
): boolean {
  const { input, nodes, nid } = pass;
  const horizontal = input.valueAxis === 'horizontal';
  const giveWay = (reason: string): false => {
    pass.warn?.('cagr-arrow-no-room', `cagr '${annId}': ${reason}, so it draws as a bracket`, "keep shape 'arrow' for a span with room over its marks, or leave it out for the bracket");
    return false;
  };
  // A line from over the column would read as the growth of the whole stack.
  // A slanted arrow runs over the lines of a combo.
  if (!horizontal && [a, b].some((anchor) => buried(input.occupied, { ...anchor, underLines: false }))) return giveWay('an anchor sits under another series');
  if (a.row) a = { ...a, y: a.row.y + a.row.h / 2 };
  if (b.row) b = { ...b, y: b.row.y + b.row.h / 2 };
  const { font, tsize } = measureArmLabel(input, text);
  const plotRight = input.plot.x + input.plot.w;
  // A top legend claims labels too. The line stays in the plot, so it starts below them.
  const ceiling = Math.max(input.laneCeiling ?? -Infinity, input.plot.y);
  const clearOf = (anchor: AnchorResolution, gap: number): Point => horizontal
    ? { x: laneRight(input.occupied, plotRight, anchor.y, anchor.x, anchor.owner) + gap, y: anchor.y }
    : { x: anchor.x, y: laneTop(input.occupied, input.plot.y, anchor.x, anchor.y, anchor.owner, ceiling) - gap };
  const from = clearOf(a, ARM_START_GAP);
  const to = clearOf(b, ARM_END_GAP);
  const lifted = (p: Point, by: number): Point => horizontal ? { x: p.x + by, y: p.y } : { x: p.x, y: p.y - by };
  const edge = horizontal ? plotRight - 3 : input.cagrLabelOnArm === true
    ? Math.max(input.plot.y + tsize.height / 2 + 2, (input.bandCeiling ?? input.plot.y) + ON_ARM_TOP)
    : input.plot.y + tsize.height + 6;
  const within = (p: Point): Point => horizontal ? { x: Math.min(p.x, edge), y: p.y } : { x: p.x, y: Math.max(p.y, edge) };
  const middle = (p: Point, q: Point): Point => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const rx = tsize.width * OVAL_RX;
  const ry = tsize.height * OVAL_RY;
  const ovalRect = (centre: Point): Rect => ({ x: centre.x - rx, y: centre.y - ry, w: rx * 2, h: ry * 2 });
  // A value line spans the plot, so crossing it is unavoidable.
  const free = (rect: Rect) => !input.occupied.hits(rect, 2, (claim) => claim.part === 'referenceLine');
  const open = (p: Point, q: Point): boolean => {
    const steps = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / STRAIGHT_ARROW_PROBE);
    // Endpoint labels often block the line. Keep the first probe, then check the same samples from the tip.
    const fromTip = Number.isSafeInteger(steps);
    for (let i = 0; i <= steps; i++) {
      const sample = fromTip && i > 0 ? steps - (i - 1) : i;
      const t = steps === 0 ? 0 : sample / steps;
      if (!free({ x: p.x + (q.x - p.x) * t - 1, y: p.y + (q.y - p.y) * t - 1, w: 2, h: 2 })) return false;
    }
    return free(ovalRect(middle(p, q)));
  };
  // Each end stops at the plot edge, so the slope flattens before the line leaves the plot.
  let route: [Point, Point] | undefined;
  for (let i = 0; i < MAX_LIFTS && !route; i++) {
    const p = within(lifted(from, i * ARM_STEP));
    const q = within(lifted(to, i * ARM_STEP));
    if (open(p, q)) route = [p, q];
    // Further lifts would clamp both endpoints to this same rejected line.
    else if (horizontal ? p.x === edge && q.x === edge : p.y === edge && q.y === edge) break;
  }
  if (!route) {
    pass.addLegDeficit(ry * 2);
    return giveWay('no straight line clears the marks');
  }
  const [p, q] = route;
  // The oval sits on the middle of the line and hides what lies under it, the head included.
  const look = arrowLook(input.theme, { size: STRAIGHT_ARROW_HEAD });
  if (Math.hypot(q.x - p.x, q.y - p.y) / 2 < rx + (look.standard ? look.depth + look.minShaft / 2 : STRAIGHT_ARROW_HEAD)) return giveWay('the span is too short for the oval');
  const width = look.stroke;
  const angle = Math.atan2(q.y - p.y, q.x - p.x);
  const shaftEnd = look.shaftEnd;
  const centre = middle(p, q);
  const owner = { annotationId: annId };
  const lineId = nid('arm');
  const headId = nid('arrowHead');
  const ovalId = nid('oval');
  nodes.push({
    t: 'line', id: lineId, x1: p.x, y1: p.y, x2: q.x - Math.cos(angle) * shaftEnd, y2: q.y - Math.sin(angle) * shaftEnd,
    stroke: { token: 'ink' }, width, owner, part: 'arm',
  });
  nodes.push({ t: 'path', id: headId, d: look.head(q, angle), fill: { token: 'ink' }, owner, part: 'arrowHead' });
  nodes.push({ t: 'path', id: ovalId, d: ovalPath(centre, rx, ry), fill: { token: 'background' }, stroke: { token: 'ink' }, width, owner, part: 'oval' });
  claimSlantedLine(input.occupied, annId, p, q);
  claimArrowHead(input.occupied, annId, q.x, q.y, look, angle);
  input.occupied.claim(ovalRect(centre), 'annotation', owner, 'oval');
  pushCagrPlacement(pass, annId, text, computed, font, [
    { slot: 'onArm', rect: { x: centre.x - tsize.width / 2, y: centre.y - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 0, overRules: true },
  ], [lineId, headId, ovalId], derivation);
  return true;
}

/**
 * Bar inset: the series name in the label's regular weight and muted ink over
 * the bold rate, both flush right against the arm, between the bars it spans.
 * A label with no free seat there stands right of the arm.
 */
function pushInsetCagrPlacement(
  pass: ArmDrawPass,
  annId: Id,
  text: string,
  computed: string,
  font: FontSpec,
  armX: number,
  midY: number,
  parts: ComparisonParts | undefined,
  nodeIds: Id[],
  derivation?: AnnotationDerivation,
  span?: readonly [number, number],
): void {
  const { input } = pass;
  const regular: FontSpec = { family: input.theme.type.family, ...input.theme.type.label };
  const lines = parts ? [parts.lead, parts.value] : [text];
  const lineH = font.size * (font.lineHeight ?? 1.2);
  const w = Math.max(...lines.map((line, i) => input.measure(line, parts && i === 0 ? regular : font).width));
  const h = lines.length === 1 ? input.measure(text, font).height : lines.length * lineH;
  pass.labelRequests.push({
    id: `annotation:${annId}`,
    kind: 'annotation',
    role: computedTextRole(text, computed),
    owner: { annotationId: annId },
    text,
    lines,
    typeRole: 'label', font,
    priority: pass.priority ?? PRIORITY.valueLine,
    align: 'end',
    ...(parts ? { headLines: 1, headWeight: regular.weight, headInk: { token: 'inkMuted' as const } } : {}),
    candidates: [
      { slot: 'leftArm', rect: { x: armX - INSET_GAP - w, y: midY - h / 2, w, h }, penalty: 0 },
      // Type steps: inside the arm the label may slide up or down to the gap between two rows.
      ...(span ? [0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1].flatMap((k, i) => {
        const y = midY - h / 2 + k * h;
        return y >= span[0] && y + h <= span[1] ? [{ slot: `leftArm:${i}`, rect: { x: armX - INSET_GAP - w, y, w, h }, penalty: 0.1 + i * 0.1 }] : [];
      }) : []),
      { slot: 'rightArm', rect: { x: armX + 4, y: midY - h / 2, w, h }, penalty: 1 },
    ],
  });
  pass.placed.push({
    id: annId,
    kind: 'cagr',
    computedText: computed,
    nodeIds,
    labelId: `annotation:${annId}`,
    ...(derivation ? { derivation } : {}),
  });
}

function drawShiftedCagrArm(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
  parts?: ComparisonParts,
): void {
  const { input, nodes, nid } = pass;
  const inset = input.barInset !== undefined;
  const { font, tsize } = measureArmLabel(input, text);
  const startGap = inset ? INSET_GAP : ARM_START_GAP;
  const endGap = inset ? INSET_GAP : ARM_END_GAP;
  // An anchor that names its row gets its leg at the row's middle, so the
  // arrow ends on the row and not on its edge with the next one.
  if (a.row) a = { ...a, y: a.row.y + a.row.h / 2 };
  if (b.row) b = { ...b, y: b.row.y + b.row.h / 2 };
  const topAnchor = a.y <= b.y ? a : b;
  const botAnchor = a.y <= b.y ? b : a;
  const spanY0 = topAnchor.y;
  const spanY1 = botAnchor.y;
  const plotRight = input.plot.x + input.plot.w;
  const startX = laneRight(input.occupied, plotRight, spanY0, topAnchor.x, topAnchor.owner);
  const endX = laneRight(input.occupied, plotRight, spanY1, botAnchor.x, botAnchor.owner);
  const fromX = a.y <= b.y ? startX : endX;
  const toX = a.y <= b.y ? endX : startX;
  // Inset: the arm stands just right of the bars, and its label inside it.
  const endpointFloor = Math.max(startX, endX) + (inset ? INSET_ARM : ARM_CLEARANCE + 8);
  let armX = inset ? endpointFloor : Math.min(endpointFloor, plotRight - tsize.width - 6);
  // The text of a comparison inside this bracket has no box yet: the arm keeps off the seat it takes.
  const seats = !input.innerFirst ? [] : pass.labelRequests.flatMap(({ owner, candidates }) =>
    candidates.find(({ rect }) => input.occupied.hitsWhich(rect, 2).every((claim) => claim.owner.annotationId === owner.annotationId))?.rect ?? []);
  for (let i = 0; i < MAX_LIFTS; i++) {
    const armRect: Rect = { x: armX - 3, y: spanY0, w: 6, h: Math.max(spanY1 - spanY0, 1) };
    const labelRect: Rect = {
      x: armX + 4,
      y: (spanY0 + spanY1) / 2 - tsize.height / 2,
      w: tsize.width,
      h: tsize.height,
    };
    const legsReachClearEndpoints = armX >= endpointFloor;
    if (legsReachClearEndpoints && !input.occupied.hits(armRect, 2) && !seats.some((seat) => rectsOverlap(seat, armRect, 2)) && (inset || !input.occupied.hits(labelRect, 2))) break;
    armX += ARM_STEP;
  }
  const look = armLook(input.theme);
  const legFloor = Math.max(fromX + startGap, toX + endGap + look.shaftEnd) + (inset ? INSET_MIN_LEG : MIN_LEG);
  if (armX < legFloor) {
    // The arm moves out to the minimum shaft; its label takes whichever side
    // of it is free (pushCagrPlacement offers both).
    const candidate = Math.min(legFloor, plotRight - 3);
    const candidateArm: Rect = { x: candidate - 3, y: spanY0, w: 6, h: Math.max(spanY1 - spanY0, 1) };
    const labelAt = (x: number): Rect => ({ x, y: (spanY0 + spanY1) / 2 - tsize.height / 2, w: tsize.width, h: tsize.height });
    const labelFree = (rect: Rect) => rect.x >= input.plot.x && rect.x + rect.w <= plotRight && !input.occupied.hits(rect, 2);
    if (
      candidate > armX &&
      candidate >= endpointFloor &&
      !input.occupied.hits(candidateArm, 2) &&
      (labelFree(labelAt(candidate + 4)) || labelFree(labelAt(candidate - 4 - tsize.width)))
    ) {
      armX = candidate;
    }
    if (armX < legFloor) pass.addLegDeficit(legFloor - armX);
  }

  const pathId = nid('arm');
  const headId = nid('arrowHead');
  const legEndX = toX + endGap + look.shaftEnd;
  const d = `M${fromX + startGap} ${a.y}L${armX} ${a.y}L${armX} ${b.y}L${legEndX} ${b.y}`;
  nodes.push({
    t: 'path', id: pathId, d, stroke: { token: 'ink' }, width: look.stroke,
    owner: { annotationId: annId }, part: 'arm',
  });
  nodes.push({
    t: 'path',
    id: headId,
    d: look.head({ x: toX + endGap, y: b.y }, Math.PI),
    fill: { token: 'ink' },
    owner: { annotationId: annId },
    part: 'arrowHead',
  });
  claimSegment(input.occupied, annId, fromX + startGap, a.y, armX, a.y, 'leg');
  claimSegment(input.occupied, annId, armX, a.y, armX, b.y, 'arm');
  claimSegment(input.occupied, annId, armX, b.y, legEndX, b.y, 'leg');
  claimArrowHead(input.occupied, annId, toX + endGap, b.y, look, Math.PI);

  const midY = (spanY0 + spanY1) / 2;
  if (inset) {
    pushInsetCagrPlacement(pass, annId, text, computed, font, armX, midY, parts, [pathId, headId], derivation, [spanY0, spanY1]);
    return;
  }
  // An arm beyond the canvas gets no label on its left, so the bracket goes whole.
  const canvas = input.solveCtx.canvas ?? input.plot;
  pushCagrPlacement(pass, annId, text, computed, font, [
    { slot: 'rightArm', rect: { x: armX + 4, y: midY - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 0 },
    ...(armX + look.stroke > canvas.x + canvas.w ? [] : [{ slot: 'leftArm', rect: { x: armX - 4 - tsize.width, y: midY - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 1 }]),
  ], [pathId, headId], derivation);
}

function drawVerticalLevelDiff(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
): void {
  const { input, nodes, labelRequests, placed, nid } = pass;
  const y0 = a.y;
  const y1 = b.y;
  const gap = Math.max(14, input.plot.w * 0.05);
  // The tightest form keeps the arrow in free room, with its number at its middle, over it or under it.
  const roomy = !tightForm(input.annotations);
  const candidatesX = [
    (a.x + b.x) / 2,
    Math.max(a.x, b.x) + gap,
    Math.min(a.x, b.x) - gap,
    input.plot.x + input.plot.w - 8,
  ];
  // A value line spans the plot: crossing it is unavoidable, as on the horizontal arrow. Where the values
  // still wait for their seats, a strip that looks free may be the seat of one.
  const stripFree = (sx: number) =>
    input.occupied.hitsWhich(
      { x: sx - 3, y: Math.min(y0, y1), w: 6, h: Math.max(Math.abs(y1 - y0), 1) }, 2,
    ).every((claim) => (roomy && claim.part === 'referenceLine' && !input.labelRequests) || [a, b].some((anchor) =>
      anchor.lineAnchored && Math.abs(sx - anchor.x) < 0.5 &&
      claim.kind === 'mark' && !claim.polygon && claim.owner.seriesId === anchor.owner.seriesId &&
      anchor.x >= claim.rect.x - 2 && anchor.x <= claim.rect.x + claim.rect.w + 2 &&
      anchor.y >= claim.rect.y - 2 && anchor.y <= claim.rect.y + claim.rect.h + 2,
    ));
  const x = candidatesX.find(stripFree) ?? (a.x + b.x) / 2;
  const lineId = nid('diffLine');
  pushGuide(pass, 'leader0', annId, { x: a.x, y: y0 }, { x, y: y0 });
  pushGuide(pass, 'leader1', annId, { x: b.x, y: y1 }, { x, y: y1 });
  // The tip touches the level guide; one that runs down to the point itself stops off the point's marker.
  const look = armLook(input.theme);
  const onPoint = look.standard && b.lineAnchored && Math.abs(x - b.x) < 0.5;
  const headTipY = y1 + (y1 > y0 ? -1 : 1) * (onPoint ? (b.markerRadius ?? LEVEL_POINT_R) + look.tipGap : 1);
  // The shaft stops inside the head, short of the tip.
  const shaftEndY = headTipY - (y1 > y0 ? 1 : -1) * look.shaftEnd;
  nodes.push({
    t: 'line', id: lineId, x1: x, y1: y0 + (look.standard && a.lineAnchored && Math.abs(x - a.x) < 0.5 ? (y1 > y0 ? 1 : -1) * ((a.markerRadius ?? LEVEL_POINT_R) + look.tipGap) : 0), x2: x, y2: shaftEndY,
    stroke: { token: 'ink' }, width: look.stroke, owner: { annotationId: annId }, part: 'diffArrow',
  });
  const headId = nid('arrowHead');
  const angle = y1 > y0 ? Math.PI / 2 : -Math.PI / 2;
  nodes.push({
    t: 'path',
    id: headId,
    d: look.head({ x, y: headTipY }, angle),
    fill: { token: 'ink' },
    owner: { annotationId: annId },
    part: 'arrowHead',
  });
  input.occupied.claim(
    { x: x - 2, y: Math.min(y0, y1), w: 4, h: Math.abs(y1 - y0) },
    'annotation',
    { annotationId: annId },
  );

  const { font, tsize } = measureArmLabel(input, text);
  const midY = (y0 + y1) / 2;
  // A value line at the arrow's middle takes both seats there: the label then stands on that line.
  const line = !roomy || input.labelRequests ? undefined : input.occupied.hitsWhich({ x: x - 3, y: midY - tsize.height / 2, w: 6, h: tsize.height }, 2).find(({ part }) => part === 'referenceLine');
  const seats = (w: number) => [
    { slot: 'right', rect: { x: x + 6, y: midY - tsize.height / 2, w, h: tsize.height }, penalty: 0, needsBacking: true },
    { slot: 'left', rect: { x: x - 6 - w, y: midY - tsize.height / 2, w, h: tsize.height }, penalty: 1, needsBacking: true },
    { slot: 'above', rect: { x: x - w / 2, y: Math.min(y0, y1) - tsize.height - 4, w, h: tsize.height }, penalty: 2 },
    { slot: 'aboveLeft', rect: { x: x - 6 - w, y: Math.min(y0, y1) - tsize.height - 4, w, h: tsize.height }, penalty: 3 },
    { slot: 'belowRight', rect: { x: x + 6, y: Math.max(y0, y1) + 4, w, h: tsize.height }, penalty: 4 },
  ];
  // A change in points without room for its unit prints the number alone.
  const short = pass.spareUnit === undefined ? text : text.replace(computed, computed.replace(pass.spareUnit, ''));
  labelRequests.push({
    id: `annotation:${annId}`,
    kind: 'annotation',
    role: computedTextRole(text, computed),
    owner: { annotationId: annId },
    text,
    lines: [text],
    typeRole: 'label', font,
    priority: pass.priority ?? PRIORITY.valueLine,
    // Closer to a value on its line than two values stand, the two read as one number: such a seat comes last.
    candidates: [
      ...seats(tsize.width),
      // Between two line points: right over the arrow, one row higher, over the value the upper point prints, or under the lower point.
      ...(roomy && a.lineAnchored && b.lineAnchored ? [
        { slot: 'below', rect: { x: Math.min(x + 6, input.plot.x + input.plot.w - tsize.width), y: Math.max(y0, y1) + 6, w: tsize.width, h: tsize.height }, penalty: 7 },
        { slot: 'aboveRight', rect: { x, y: Math.min(y0, y1) - tsize.height - 4, w: tsize.width, h: tsize.height }, penalty: 5 },
        ...(x - tsize.width < input.plot.x ? [] : [{ slot: 'aboveValue', rect: { x: x - tsize.width, y: Math.min(y0, y1) - tsize.height * 2 - 10, w: tsize.width, h: tsize.height }, penalty: 6 }]),
      ] : []),
      ...(line ? [x + 6, x - 6 - tsize.width].map((left, i) => ({ slot: i === 0 ? 'rightOverLine' : 'leftOverLine', rect: { x: left, y: line.rect.y - 4 - tsize.height, w: tsize.width, h: tsize.height }, penalty: 8 + i, needsBacking: true })) : []),
    ].map((seat) => (roomy && input.occupied.some({ ...seat.rect, y: seat.rect.y + tsize.height / 2, h: 0 }, SERIES_VALUE_GAP, ({ kind }) => kind === 'label')
      ? { ...seat, penalty: seat.penalty + 10 } : seat)).sort((p, q) => p.penalty - q.penalty)
      .concat(short === text ? [] : seats(input.measure(short, font).width).map((seat) => ({ ...seat, lines: [short], penalty: seat.penalty + 20 }))),
  });
  placed.push({
    id: annId, kind: 'diff', computedText: computed,
    tone: computed.startsWith('−') || computed.startsWith('-') ? 'bad' : 'neutral',
    nodeIds: [lineId, headId], labelId: `annotation:${annId}`,
    ...(derivation ? { derivation } : {}),
  });
}

/**
 * The stretches of an axis-aligned level guide from p to q that
 * cross no placed label (a series name at a line's end). Stubs under 4 px go.
 */
function guideRuns(occupied: OccupiedIndex, p: Point, q: Point): [Point, Point][] {
  const horizontal = Math.abs(q.y - p.y) < Math.abs(q.x - p.x);
  const at = horizontal ? p.y : p.x;
  const [lo, hi] = horizontal ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)];
  const cuts = occupied.snapshot()
    .filter(({ kind, rect }) => kind === 'label' && (horizontal
      ? at >= rect.y - 1 && at <= rect.y + rect.h + 1
      : at >= rect.x - 1 && at <= rect.x + rect.w + 1))
    .map(({ rect }) => (horizontal ? [rect.x - 2, rect.x + rect.w + 2] : [rect.y - 2, rect.y + rect.h + 2]) as [number, number])
    .filter(([c0, c1]) => c1 > lo && c0 < hi)
    .sort((u, v) => u[0] - v[0]);
  const runs: [number, number][] = [];
  let from = lo;
  for (const [c0, c1] of cuts) {
    if (c0 > from) runs.push([from, c0]);
    from = Math.max(from, c1);
  }
  if (from < hi) runs.push([from, hi]);
  // Each stretch runs from p toward q, in the direction of the guide line.
  const forward = (horizontal ? p.x : p.y) <= (horizontal ? q.x : q.y);
  const kept = runs.filter(([u, v]) => v - u >= 4).map(([u, v]) => (forward ? [u, v] : [v, u]));
  return (forward ? kept : kept.reverse())
    .map(([u, v]) => (horizontal ? [{ x: u!, y: at }, { x: v!, y: at }] : [{ x: at, y: u! }, { x: at, y: v! }]));
}

/** A dashed level guide, drawn only where it crosses no label. */
function pushGuide(pass: ArmDrawPass, key: string, annId: Id, p: Point, q: Point): void {
  for (const [from, to] of guideRuns(pass.input.occupied, p, q)) {
    pass.nodes.push({
      t: 'line', id: pass.nid(key), x1: from.x, y1: from.y, x2: to.x, y2: to.y,
      stroke: { token: 'leader' }, width: strokeToken(pass.input.theme, 'rule'), dash: dashToken(pass.input.theme, 'dotted'), lineCap: 'round' as const, owner: { annotationId: annId }, part: 'leader',
    });
  }
}

/** Joint solves place chart labels after arm planning. Trim their guides after placement too. */
export function trimAnnotationGuides(nodes: SceneNode[], occupied: OccupiedIndex): void {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (node.t !== 'line' || node.part !== 'leader' || !node.dash || !node.owner.annotationId) continue;
    const runs = guideRuns(occupied, { x: node.x1, y: node.y1 }, { x: node.x2, y: node.y2 });
    const pieces = runs.map(([a, b], n) => ({ ...node, id: n === 0 ? node.id : `${node.id}:${n}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y }));
    const after = nodes.splice(i + 1);
    nodes.length = i;
    pushAll(nodes, pieces);
    pushAll(nodes, after);
  }
}

export function drawHorizontalLevelDiff(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
): void {
  const { input, nodes, labelRequests, placed, nid } = pass;
  const x0 = a.x;
  const x1 = b.x;
  const gap = Math.max(14, input.plot.h * 0.05);
  const candidatesY = pass.diffHeights ?? [
    (a.y + b.y) / 2,
    Math.max(a.y, b.y) + gap,
    Math.min(a.y, b.y) - gap,
    // At the top of the plot the arrow would cross the leg of a bracket beside the rows.
    ...(input.innerFirst ? [] : [input.plot.y + 8]),
  ].filter((y) => !input.innerFirst || y < input.plot.y + input.plot.h);
  // A value line spans every row. Crossing it is unavoidable, but the
  // anchored dots and their connector still block the comparison arm.
  const stripFree = (sy: number) =>
    input.occupied.hitsWhich(
      { x: Math.min(x0, x1), y: sy - 3, w: Math.max(Math.abs(x1 - x0), 1), h: 6 }, 2,
    ).every((claim) => claim.part === 'referenceLine');
  const y = candidatesY.find(stripFree) ?? (a.y + b.y) / 2;
  const lineId = nid('diffLine');
  pushGuide(pass, 'leader0', annId, { x: x0, y: a.y }, { x: x0, y });
  pushGuide(pass, 'leader1', annId, { x: x1, y: b.y }, { x: x1, y });
  const look = armLook(input.theme);
  const onPoint = look.standard && b.lineAnchored && Math.abs(y - b.y) < 0.5;
  const headTipX = x1 + (x1 > x0 ? -1 : 1) * (onPoint ? (b.markerRadius ?? LEVEL_POINT_R) + look.tipGap : 1);
  const shaftEndX = headTipX - (x1 > x0 ? 1 : -1) * look.shaftEnd;
  nodes.push({
    t: 'line', id: lineId, x1: x0 + (look.standard && a.lineAnchored && Math.abs(y - a.y) < 0.5 ? (x1 > x0 ? 1 : -1) * ((a.markerRadius ?? LEVEL_POINT_R) + look.tipGap) : 0), y1: y, x2: shaftEndX, y2: y,
    stroke: { token: 'ink' }, width: look.stroke, owner: { annotationId: annId }, part: 'diffArrow',
  });
  const headId = nid('arrowHead');
  const angle = x1 > x0 ? 0 : Math.PI;
  nodes.push({
    t: 'path',
    id: headId,
    d: look.head({ x: headTipX, y }, angle),
    fill: { token: 'ink' },
    owner: { annotationId: annId },
    part: 'arrowHead',
  });
  input.occupied.claim(
    { x: Math.min(x0, x1), y: y - 2, w: Math.abs(x1 - x0), h: 4 },
    'annotation',
    { annotationId: annId },
  );

  const { font, tsize } = measureArmLabel(input, text);
  const midX = (x0 + x1) / 2;
  labelRequests.push({
    id: `annotation:${annId}`,
    kind: 'annotation',
    role: computedTextRole(text, computed),
    owner: { annotationId: annId },
    text,
    lines: [text],
    typeRole: 'label', font,
    priority: pass.priority ?? PRIORITY.valueLine,
    candidates: [
      { slot: 'above', rect: { x: midX - tsize.width / 2, y: y - tsize.height - 6, w: tsize.width, h: tsize.height }, penalty: 0, needsBacking: true },
      { slot: 'below', rect: { x: midX - tsize.width / 2, y: y + 6, w: tsize.width, h: tsize.height }, penalty: 1, needsBacking: true },
      { slot: 'right', rect: { x: Math.max(x0, x1) + 6, y: y - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 2 },
      // Past the values that both rows print beside their bars, before a bracket stands there.
      ...(!input.innerFirst ? [] : [{ slot: 'rightArm', rect: { x: Math.max(...[a, b].map((end) => laneRight(input.occupied, input.plot.x + input.plot.w, end.y, end.x, end.owner))) + 6, y: y - tsize.height / 2, w: tsize.width, h: tsize.height }, penalty: 3 }]),
    ],
  });
  placed.push({
    id: annId, kind: 'diff', computedText: computed,
    tone: computed.startsWith('−') || computed.startsWith('-') ? 'bad' : 'neutral',
    nodeIds: [lineId, headId], labelId: `annotation:${annId}`,
    ...(derivation ? { derivation } : {}),
  });
}

/** The bar a bar anchor stands on: its own series' mark in its category. */
function anchorBar(occupied: OccupiedIndex, anchor: AnchorResolution): Rect | undefined {
  return occupied.snapshot().find(({ kind, owner, part, rect }) => kind === 'mark' && part === 'bar' &&
    owner.categoryId === anchor.owner.categoryId && owner.seriesId === anchor.owner.seriesId &&
    anchor.y >= rect.y - 0.5 && anchor.y <= rect.y + rect.h + 0.5)?.rect;
}

/**
 * A difference on horizontal bars, drawn in the shorter bar's row: a dotted
 * drop runs from the longer bar's end into that row, and an arrow runs between
 * the drop and the shorter bar's end with its label on a plate in a break of
 * the shaft, in the row of the gap it measures. Two bars of one category
 * (`parts`, "gap +103") point at the shorter bar; two categories point at the
 * `to` end. Returns false when the bars do not allow it (a negative value, a
 * bar the drop would cross, no room for the label and some shaft), and the
 * level arrow draws.
 */
function drawInsetBarGap(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  parts: ComparisonParts | undefined,
  derivation?: AnnotationDerivation,
): boolean {
  const { input, nodes, labelRequests, placed, nid } = pass;
  if (a.value < 0 || b.value < 0 || Math.abs(a.x - b.x) < 1) return false;
  const [short, long] = a.x < b.x ? [a, b] : [b, a];
  const longBar = anchorBar(input.occupied, long);
  const shortBar = anchorBar(input.occupied, short);
  if (!longBar || !shortBar) return false;
  const y = short.y;
  const dropFrom = long.y < y ? longBar.y + longBar.h : longBar.y;
  // A mark between the two rows that reaches the longer bar's end would be crossed by the drop.
  const dropStrip: Rect = { x: long.x - 1, y: Math.min(dropFrom, y) + 1, w: 2, h: Math.max(Math.abs(y - dropFrom) - 2, 0) };
  const own = (owner: OwnerRef) => [short, long].some((end) => owner.categoryId === end.owner.categoryId && owner.seriesId === end.owner.seriesId);
  if (dropStrip.h > 0 && input.occupied.hitsWhich(dropStrip, 0).some((claim) => claim.kind === 'mark' &&
    (parts ? claim.owner.seriesId !== short.owner.seriesId : !own(claim.owner)))) return false;
  const look = armLook(input.theme);
  // Two categories ride a row only from the bars' far ends: an end on a bar's start edge would run the arrow through that bar.
  const atEnd = (end: AnchorResolution, bar: Rect) => Math.abs(end.x - (bar.x + bar.w)) < 1;
  if (!parts && (!atEnd(short, shortBar) || !atEnd(long, longBar))) return false;
  // A value printed past the shorter bar's end stays clear: the arrow stops off that value instead.
  const shortValue = parts ? undefined : anchorValueBox(input.occupied, { x: short.x, y: short.y - 1, w: 0, h: 2 }, short.owner, 24);
  const shortEdge = shortValue && shortValue.x >= short.x - 2 ? shortValue.x + shortValue.w : short.x;
  // Two categories: the head points at `to`, at its bar's end or touching the drop.
  const towardLong = !parts && b === long;
  const shortX = shortEdge + (look.standard && !parts ? look.tipGap : INSET_TIP_GAP);
  const tipX = towardLong ? long.x - 1 : shortX;
  const tailX = towardLong ? shortX : long.x;
  const regular: FontSpec = { family: input.theme.type.family, ...input.theme.type.label };
  const font: FontSpec = { ...regular, weight: emphasisWeight(input.theme) };
  const runs = parts ? [{ text: `${parts.lead}\u00A0` }, { text: parts.value, weight: font.weight }] : [{ text, weight: font.weight }];
  const w = parts ? input.measure(`${parts.lead}\u00A0`, regular).width + input.measure(parts.value, font).width : input.measure(text, font).width;
  const h = input.measure(text, font).height;
  // The label needs the arrow's middle and some shaft on both sides.
  // Signed: a long value past the shorter bar can push the arrow's start beyond the longer bar's end.
  if (long.x - shortX < w + (look.standard ? 2 * look.depth + 8 : 4 * ARM_ARROW)) return false;
  // A row another annotation already runs along would merge two arrows into one, and a mark in the
  // row (a range whisker) would sit under the shaft.
  if (!parts && input.occupied.hitsWhich({ x: shortX, y: y - 4, w: long.x - shortX, h: 8 }, 0)
    .some((claim) => claim.kind === 'mark' || (claim.kind === 'annotation' && claim.owner.annotationId !== annId))) return false;
  pushGuide(pass, 'leader0', annId, { x: long.x, y: dropFrom }, { x: long.x, y });
  const lineId = nid('diffLine');
  const direction = Math.sign(tipX - tailX);
  nodes.push({
    t: 'line', id: lineId, x1: tailX, y1: y, x2: tipX - direction * look.shaftEnd, y2: y,
    stroke: { token: 'ink' }, width: look.stroke, owner: { annotationId: annId }, part: 'diffArrow',
  });
  const headId = nid('arrowHead');
  const angle = direction > 0 ? 0 : Math.PI;
  nodes.push({
    t: 'path', id: headId, d: look.head({ x: tipX, y }, angle),
    fill: { token: 'ink' }, owner: { annotationId: annId }, part: 'arrowHead',
  });
  const [left, right] = [Math.min(tipX, tailX), Math.max(tipX, tailX)];
  const midX = (left + right) / 2;
  const seat: Rect = { x: midX - w / 2, y: y - h / 2, w, h };
  // The arrow claims its run either side of the label's seat, so the label can sit on it.
  input.occupied.claim({ x: left, y: y - 2, w: Math.max(seat.x - 2 - left, 0), h: 4 }, 'annotation', { annotationId: annId });
  input.occupied.claim({ x: seat.x + seat.w + 2, y: y - 2, w: Math.max(right - seat.x - seat.w - 2, 0), h: 4 }, 'annotation', { annotationId: annId });
  claimArrowHead(input.occupied, annId, tipX, y, look, angle);
  labelRequests.push({
    id: `annotation:${annId}`,
    kind: 'annotation',
    role: computedTextRole(text, computed),
    owner: { annotationId: annId },
    text,
    lines: [text],
    runs,
    typeRole: 'label', font: regular,
    priority: pass.priority ?? PRIORITY.valueLine,
    candidates: [
      { slot: 'onArrow', rect: seat, penalty: 0, needsBacking: true, contrast: 'box' },
      { slot: 'above', rect: { ...seat, y: y - h - 6 }, penalty: 1, needsBacking: true },
      { slot: 'below', rect: { ...seat, y: y + 6 }, penalty: 2, needsBacking: true },
    ],
  });
  placed.push({
    id: annId, kind: 'diff', computedText: computed,
    tone: (parts?.value ?? computed).startsWith('−') || (parts?.value ?? computed).startsWith('-') ? 'bad' : 'neutral',
    nodeIds: [lineId, headId], labelId: `annotation:${annId}`,
    ...(derivation ? { derivation } : {}),
  });
  return true;
}

/** A difference between two column totals drawn as the growth bracket over the columns, as a total difference. */
export function drawSpanBracket(pass: ArmDrawPass, a: AnchorResolution, b: AnchorResolution, text: string, annId: Id,
  kind: 'diff' | 'delta', computed: string, derivation?: AnnotationDerivation): void {
  drawLiftedCagrArm(pass, a, b, text, annId, computed, derivation, kind);
}

export function drawCagrArm(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
  parts?: ComparisonParts,
  shape?: 'bracket' | 'arrow',
): void {
  if (pass.input.comparisonLayout) {
    if (shape === 'arrow') pass.warn?.('cagr-arrow-no-room', `cagr '${annId}': this chart lays out its comparisons itself, so it keeps its own form`);
    pass.input.comparisonLayout.draw(pass, a, b, text, annId, 'cagr', computed, derivation);
    return;
  }
  if (shape === 'arrow' && drawStraightCagrArrow(pass, a, b, text, annId, computed, derivation)) return;
  if (pass.input.valueAxis === 'horizontal') {
    drawShiftedCagrArm(pass, a, b, text, annId, computed, derivation, parts);
    return;
  }
  drawLiftedCagrArm(pass, a, b, text, annId, computed, derivation);
}

export function drawDiffArm(
  pass: ArmDrawPass,
  a: AnchorResolution,
  b: AnchorResolution,
  text: string,
  annId: Id,
  computed: string,
  derivation?: AnnotationDerivation,
  parts?: ComparisonParts,
  placement?: 'auto' | 'label' | 'bracket',
): void {
  if (pass.input.comparisonLayout) {
    pass.input.comparisonLayout.draw(pass, a, b, text, annId, 'diff', computed, derivation);
    return;
  }
  if (pass.input.valueAxis === 'horizontal') {
    // placement 'label' keeps the arrow off the rows with its label beside it, the layout before the row form.
    if ((parts || placement !== 'label') && drawInsetBarGap(pass, a, b, text, annId, computed, parts, derivation)) return;
    drawHorizontalLevelDiff(pass, a, b, text, annId, computed, derivation);
    return;
  }
  drawVerticalLevelDiff(pass, a, b, text, annId, computed, derivation);
}

/** An ellipse as a closed path; the scene has no ellipse node. */
export function ovalPath(centre: Point, rx: number, ry: number): string {
  const arc = (x: number) => `A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(x)} ${fmt(centre.y)}`;
  return `M${fmt(centre.x - rx)} ${fmt(centre.y)}${arc(centre.x + rx)}${arc(centre.x - rx)}Z`;
}
