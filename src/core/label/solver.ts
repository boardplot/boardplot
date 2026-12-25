/**
 * The label solver. Charts declare a LabelPlan (which
 * strategies + slot generators per label kind), build LabelRequests, and the
 * solver places them against the shared OccupiedIndex.
 *
 * Normative behavior implemented here — charts never reimplement:
 * - candidate cascade: first non-colliding candidate wins (candidatesOccupied)
 * - backing rects (cascade step 2) via SlotCandidate.needsBacking
 * - leader lines (cascade step 4) via SlotCandidate.leaderFrom
 * - density gates: 'minimal' keeps totals/endpoints/highlights only
 * - pins are solved FIRST (they win contested space against free labels) but
 *   are collision-checked like everything else: a pin that cannot be honoured
 *   is refused out loud ('pin-blocked') and falls back to the cascade. The
 *   rule that a visible label never overlaps anything outranks a placement request,
 *   because a reader cannot see that a pin was involved.
 * - priority bands: grandTotal 900 · total 800 · valueLine 700 · endpoint 600
 *   · extreme 500 · interior 100 · +250 highlight (PRIORITY constants below)
 * - auto-ink via luminance against the slot's fill (inside slots)
 *
 * The 1-D strategies (sweepHide / spread1D from
 * ../collide) are candidate-generation helpers: charts use them to compute
 * slot positions for dense label rows, then feed the results here so every
 * label still registers into the one OccupiedIndex.
 */

import { maxOf, minOf } from '../arrays';
import type { Rect } from '../geometry';
import { boxGap, inflate, rectContains, rectsOverlap, sameRect, segmentHitsRect, type Point } from '../geometry';
import { labelTypeRole } from '../textRole';
import { LATE_SEAT, type LateSeated } from './lateSeat';
import { typeClassCap } from '../target';
import { pickInk } from '../color';
import { leaderPath } from '../svgPath';
import type { FontSpec, TextMeasurer } from '../text';
import type { Id, OwnerRef, SlotId } from '../types/cell';
import type { FocusInput, LabelDensity, LabelKind } from '../types/options';
import type { OccupiedRect, Paint, PlaceDecision, PlacedLabel, LintWarning, ShownTexts, TextRole } from '../types/scene';
import { createOccupiedIndex, type OccupiedClaim, type OccupiedIndex } from './occupied';
import { missesLabel } from './lost';
import { HOST_CLAIMS, requestClaims, type HostClaims } from '../claims/ids';
import { besideOtherPoint, leaderReadsAsOwn, pointOwnership, readsAsOwnPoint, type PointOwnership, type PointOwnershipInput } from './ownership';

/** Normative priority bands. */
/** The air between two side-by-side values of one series. */
export const SERIES_VALUE_GAP = 6;
export function valueLabelGap(width: number, fontSize: number, narrow = typeClassCap() === 'XS'): number {
  if (!narrow) return SERIES_VALUE_GAP;
  return width < 316 ? 4 : fontSize <= 11 ? 5 : SERIES_VALUE_GAP;
}
/** Column and stack totals: one row of values that keeps SERIES_VALUE_GAP between neighbours (type steps). */
const TOTAL_KINDS: ReadonlySet<string> = new Set(['total', 'grandTotal']);
export const TOTAL_PART = 'totalValue';
/** The part of an area fill's claims: a value of another series may sit wholly on that fill (SlotCandidate.onFill). */
export const AREA_FILL_PART = 'areaFill';

export const PRIORITY = {
  reference: 1500,
  grandTotal: 900,
  total: 800,
  valueLine: 700,
  endpoint: 600,
  extreme: 500,
  interior: 100,
  highlightBonus: 250,
} as const;

/**
 * the priority a focused owner's labels gain while the focus is active.
 * Deliberately the same weight as an authored `highlight` bonus, so a transient
 * focus and a permanent emphasis rank alike and neither invents a new band. The
 * bonus is applied to the SORT KEY only; `PlacedLabel.priority` keeps the
 * authored value so decisions, warnings and claims stay reproducible.
 */
const focusBonus = PRIORITY.highlightBonus;

/**
 * Whether `focus` selects the label `owner`. The DIRECTION is deliberate: the
 * label's owner must carry EVERY key the focus names, with the same defined
 * value, so the focus owner is a subset of the label owner.
 *
 * - series-only   { seriesId }             matches that series' points, totals,
 *                                          segments and endpoints
 * - category-only { categoryId }           matches every series in that category
 * - exact point   { seriesId, categoryId }  matches only labels carrying BOTH
 * - { seriesId } against a category-only total (no seriesId) does NOT match
 *
 * The reverse test would overmatch: an exact-point focus would also select that
 * series' totals and endpoints, which the reader did not point at. The
 * `!== undefined` guard keeps a focus key with an undefined value from matching
 * an owner that simply lacks that key.
 */
function focusMatches(owner: OwnerRef, focus: FocusInput): boolean {
  const keys = Object.keys(focus.owner) as (keyof OwnerRef)[];
  return keys.length > 0 && keys.every((key) => focus.owner[key] !== undefined && focus.owner[key] === owner[key]);
}

/**
 * Deterministic order: pinned first, then priority desc, then `order`, then id. A focused
 * owner's labels sort as if they carried `focusBonus`, and the bonus is confined
 * to this sort key. It never touches the density gate (which still reads the
 * authored priority) or collision testing, so a focused label that does not fit
 * is still hidden exactly as before.
 */
function labelOrder(pinOf: (request: LabelRequest) => SlotId | undefined, focus: FocusInput | null | undefined, useOrder = true) {
  const boost = (request: LabelRequest): number => (focus && focusMatches(request.owner, focus) ? focusBonus : 0);
  return (a: LabelRequest, b: LabelRequest): number => {
    const pa = pinOf(a) ? 1 : 0;
    const pb = pinOf(b) ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const sa = a.priority + boost(a);
    const sb = b.priority + boost(b);
    if (sa !== sb) return sb - sa;
    if (useOrder && a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

export interface SlotCandidate {
  slot: SlotId;
  rect: Rect;
  penalty: number;
  /** An authored bar position keeps clear of rules and its own whisker as well as other marks. */
  keepOffLines?: true;
  /** Optional multi-line text override for wrapped candidate slots. */
  lines?: string[];
  /** A deliberate gutter seat, such as a line endpoint. Canvas bounds still apply. */
  outsidePlot?: boolean;
  /** A seat nearer another mark than its own: kept for a value that must not be lost, not for an optional one. */
  lastResort?: true;
  needsBacking?: boolean;
  /** How a needsBacking slot gets its contrast: a halo (default) or an opaque box (map chips). */
  contrast?: 'halo' | 'box';
  /**
   * The slot may sit on column marks (parts 'segment' and 'bar') of any
   * series. Used with needsBacking: a line value whose point lies inside a
   * column is drawn at its point with a halo. Text and every other mark
   * still block.
   */
  overColumns?: boolean;
  /**
   * Air this seat keeps from a tick label column (a bare
   * value there reads as a tick). A line end past the plot's edge keeps a few
   * pixels; other seats only keep out of the column.
   */
  tickAir?: number;
  /**
   * A reference line (part 'referenceLine', such as an average marker) does
   * not block this slot; a label placed across one gets a halo. For the one
   * seat that keeps a row of values on one reading line: a value floated
   * above the line, or into its bar, breaks that line for the one bar that
   * reaches it. A claim of part CROSSABLE_RULE_PART (a gantt event or
   * today rule, which breaks around the label) does not block it either,
   * and gives no halo.
   */
  overRules?: boolean;
  /**
   * A value line (the annotation rule of an average, a target or a benchmark)
   * does not block this seat, and a label across one gets a halo. A series'
   * reference ticks still block it. For the seat a value keeps however the
   * rule runs: the rule breaks around the glyphs when the scene is built.
   */
  overValueLines?: boolean;
  /** A connector between two stacks does not block this seat, and a label across one gets a halo. */
  overConnectors?: boolean;
  /** The seat lies on the key line, right of its entries: the legend's whole-row claim does not block it (the chart checked the entries). */
  overLegend?: boolean;
  leaderFrom?: { x: number; y: number };
  /** One text line for a wrapped seat's leader gutter and minimum drawn run. */
  leaderLineHeight?: number;
  /**
   * When `leaderFrom` lies under the label's own span, draw the leader
   * from above or below (a callout over its slice). Without it such a seat
   * draws no leader, as a label touching its mark needs none.
   */
  leaderVertical?: boolean;
  /** A straight leader from `leaderFrom` to this point (a moved value's run from its own bar). */
  leaderTo?: Point;
  /** Upper bound for a custom leader, such as an annotation glyph connector. */
  leaderLengthBound?: number;
  /** How far, in px, a mark value's seat may stand from its natural seat, in place of the label-line steps. */
  reach?: number;
  /**
   * Collision pad for this slot alone, over the request's and the context's.
   * For an inside seat whose own geometry already keeps the air it needs.
   */
  pad?: number;
  /** Fill behind this slot (inside placements) — drives auto-ink. */
  insideFill?: string;
  /** Original fill recipe, retained for paint-only theme changes. */
  insidePaint?: Paint;
  /** The fills of the whole value matrix this seat belongs to (see the contrast-ink recipe). */
  insideMatrix?: Paint[];
  insidePattern?: import('../types/scene').HatchPattern | 'outline';
  /** Identity key box drawn with the label in this slot only (the request's swatch holds for every slot). */
  swatch?: Paint;
  /**
   * The seat lies wholly on another series' area fill, the pad under its top
   * edge and over its bottom edge (label/areaGround.ts): that fill's claims (part AREA_FILL_PART) do not
   * block it, and the text takes its ink against the fill, as an inside value
   * does. Ownership, other labels and every other mark still count.
   */
  onFill?: { seriesId: Id; fill: string; paint: Paint; pattern?: import('../types/scene').HatchPattern };
}

/** The seats of a label of this measured size, by slot, left edge, top and penalty; `lines` is its text where it wraps. */
export const seatsOf = ({ width: w, height: h, lines }: { width: number; height: number; lines?: string[] }) => (slot: string, x: number, y: number, penalty: number): SlotCandidate =>
  ({ slot, rect: { x, y, w, h }, penalty, ...(lines ? { lines } : {}) });

export interface RowPeak {
  plot: Rect;
  /** Only these ordinary values in the columns immediately beside the peak may yield. */
  neighbours: readonly Id[];
  /** A skipped value in this row leaves no label record. */
  omitYielded?: true;
}

export interface LabelRequest {
  id: Id;
  kind: LabelKind;
  owner: OwnerRef;
  text: string;
  lines: string[];
  font: FontSpec;
  priority: number;
  pinnedSlot?: SlotId;
  /** Seat order among equal priorities (a column's index), before the id. */
  order?: number;
  /** Degrees, clockwise, about the anchor: the candidate rects are then axis-aligned boxes. */
  rotate?: number;
  /** Collision pad for this request alone; the context pad otherwise. */
  pad?: number;
  /** Automatic placement limit in pixels. Collision-free authored pins retain precedence. */
  maxLeaderLength?: number;
  /** The seats that the tightest form of a comparison tries, in its order, where this form tries others or another order. */
  tightSeats?: readonly SlotId[];
  /** A computed value must keep its mark without a leader or an ambiguous fallback. */
  noLeader?: true;
  /** Candidates were checked against the exact own stroke; its coarse boxes need no extra air. */
  ownStrokeClear?: true;
  /** The drawn stroke of the value's own line: a seat added later (a flag seat) may not cross it. */
  ownStroke?: readonly { hits(rect: Rect, pad: number): boolean }[];
  /** This numeric label names a mark rather than a separate readout rail. false: a name or other text, never bound to the plot. */
  markAnchored?: boolean;
  /** Authored value text and a highlighted value stay eligible when the planner ranks engine values, and pass the 'minimal' density gate. */
  keepWhenDense?: true;
  /** An engine value outside the guaranteed set, or one its chart already reports lost: with no free seat it drops as `density` and the frame notes it. */
  quietWhenCrowded?: true;
  /**
   * Air to keep from another owner's label, beyond `pad`. Two names a line
   * apart read as one two-line name, so a seat closer than this to another
   * owner's label comes after the seats of its penalty that keep it. Seats
   * are then taken by penalty first; the crowded ones stay offered, so the
   * gap alone never hides a label.
   */
  labelGap?: number;
  /**
   * The values of one row without a series (variance deltas, one per category). They keep
   * SERIES_VALUE_GAP from each other like the values of one series: closer, two read as one
   * number. At the S widths, 12 px values fit 2 px apart.
   */
  valueRow?: true;
  /** Try the first seat before its ordinary neighbours, leaving a density drop in place if it fails. */
  rowPeak?: RowPeak;
  /** Without a seat, the label tries again once every other label has one: its own seats, then these, a leader among them only where no other mark crosses it. Lower `rank` first. An automatic seat on a leader needs every label of `over` in print. */
  late?: { rank: number; seats: SlotCandidate[]; over: Id[] };
  candidates: SlotCandidate[]; // ordered = the placement cascade for this kind
  /** Suppress instead of place (redundancy gates decided by the chart). */
  /**
   * The chart decided this label should not be drawn. `suppressedAs` says
   * WHY, because the reason is published in `hidden` and a reader (or an
   * agent) uses it to decide whether the omission is benign.
   *
   * 'redundant' means the information is on the canvas elsewhere — dropping
   * it costs nothing. 'density' means it did NOT fit — the reader has lost
   * something. Slope re-entered density drops through this flag and they
   * were published as redundant, which is how seven series ended up named
   * nowhere with the scene claiming their labels were surplus.
   */
  redundant?: boolean;
  suppressedAs?: 'redundant' | 'density';
  /**
   * Drop only when this replacement label was actually placed. The chart sets it where the
   * replacement prints the same value (a one-part stack and its total), whatever the format.
   */
  printedIn?: Id;
  /** The marks whose value this label prints (PlacedLabel.printsFor). */
  printsFor?: OwnerRef[];
  /** The record values this label prints, with their texts (PlacedLabel.shows). */
  shows?: ShownTexts;
  /** The claims whose number this label prints (src/core/claims/ids.ts). */
  claimIds?: readonly Id[];
  claimText?: string;
  noteText?: string;
  /** A reader loses this value when it is hidden: the note line names it (class 2), with `noteText`. */
  owed?: true;
  /** Identity key box carried onto the placed label (candidate rects must
   * already reserve its width). */
  swatch?: Paint;
  /**
   * The untruncated text, set by the chart when the drawn lines were cut.
   * It reaches the reader as the text node's `<title>`, so an ellipsis never
   * costs the name outright.
   */
  title?: string;
  /**
   * The one-step-smaller font the truncation policy chose for this label
   * (src/core/label/fitText.ts). The placed label carries it, and emission
   * draws it instead of the chart's label font.
   */
  fontStep?: FontSpec;
  /** Text role when the kind implies the wrong one (a scatter name, authored prose). */
  role?: TextRole;
  /** Each line centred in the label box (a multi-line value label) or set flush right in it ('end': a mirrored staircase name, a gap bracket caption); start-aligned otherwise. */
  align?: 'start' | 'middle' | 'end';
  /** Styled runs of a one-line label, carried onto its text node (a bar gap's regular word and bold number). */
  runs?: { text: string; weight?: number }[];
  /** The first this many lines print in `headWeight` and `headInk`, the rest in the label's font (a bar CAGR's series name over its rate). */
  headLines?: number;
  headWeight?: number;
  headInk?: Paint;
  /** Ink of the lines after the head lines (a tornado driver's muted input range). */
  bodyInk?: Paint;
  /** Font of the lines after the head lines, when it is smaller than the label's (a partial total's to-date words). */
  bodyFont?: FontSpec;
  /**
   * A label the exhibit cannot lose, such as a highlighted mark's value or a
   * flagged period's value. It is the last label to drop: the density gates
   * pass it, and when every candidate is blocked only by a reference line it
   * stands across that line on a halo.
   */
  protect?: boolean;
  /** A highlighted mark's label: drawn in the emphasis weight and the full ink (PlacedLabel.emphasis). */
  emphasis?: boolean;
  /**
   * The nearest-mark rule. The point or box this label names or
   * values: a line's endpoint, a dot, a bar. With it, a seat counts as
   * ambiguous when another owner's mark is nearer to the label box than the
   * anchor (a value 40 px over a step reads as the step's value). The cascade then takes the first free seat that is not ambiguous;
   * when every free seat is, it takes the first one and draws a leader from
   * the anchor. A seat whose own leader is drawn is never ambiguous.
   */
  anchor?: { x: number; y: number; w?: number; h?: number };
  /** The point on its mark a label's leader starts from once labelOffsets moves it, where the request has no anchor (a callout). Read by moves only. */
  movedLeaderFrom?: Point;
  /**
   * The label's drawn leader crosses no other label: a seat whose leader
   * would is passed over, and a placed leader claims its run, so no later
   * label sits on it (scatter names and values).
   */
  /** 'includingPins' also claims and checks pinned leaders. Legacy pins keep their old behavior. */
  leaderClear?: boolean | 'includingPins';
  /**
   * Like `leaderClear`, but leaders of such labels may share a run with each
   * other (a gantt lane fans out from one row): a seat whose leader would
   * cross a placed label is passed over, and no later label sits on a placed
   * leader.
   */
  leaderAvoidsLabels?: boolean;
  /** With `leaderAvoidsLabels`: the mark whose own value the leader may meet, since the annotation pass then starts the leader at that value's edge. */
  ownValue?: OwnerRef;
  /** With `leaderClear`: a seat whose leader crosses an axis tick label is passed over too, such as a rank number. */
  leaderClearsAxis?: boolean;
}

export type LabelOffset = { x?: number; y?: number };

export interface SolveCtx {
  /** Each request names one plain fixed cell, with no leader, mark anchor or series owner. */
  fixedCells?: true;
  /** Split a drawn leader into segments shared by private trials of this chart. */
  splitLeader?: typeof leaderPieces;
  /** Internal: a host chart names the claims of the labels (claims/ids.ts). */
  [HOST_CLAIMS]?: HostClaims;
  density: LabelDensity;
  pins: Record<Id, SlotId>;
  /** Authored moves by label id, in px (options.labelOffsets). A move that is blocked keeps the chosen seat and warns. */
  labelOffsets?: Record<Id, LabelOffset>;
  /** Internal: each label's seat without any offset. A move may not land on another label's seat, placed yet or not. */
  naturalSeats?: ReadonlyMap<Id, Rect>;
  measure: TextMeasurer;
  plot: Rect;
  /** Full canvas — candidates outside it are rejected. */
  canvas?: Rect;
  /** Ink tokens resolved by the caller's theme. */
  darkInk?: string;
  lightInk?: string;
  labelPad?: number;
  /**
   * Active-source focus. Labels whose owner is selected by the focus sort
   * as if they carried `focusBonus` more priority, and nothing else changes:
   * they are still collision-checked, still subject to the density gate and
   * still hidden when they do not fit. A focused label wins the contested
   * slot, never a free pass into an occupied one.
   */
  focus?: FocusInput | null;
  /**
   * Uniform outcome per series for these label kinds: when more
   * than `maxHiddenShare` (default 0.25) of a series' labels lose to
   * collisions, the whole series drops its labels with one warning instead
   * of leaving a scatter of survivors the reader cannot interpret.
   */
  seriesUniform?: { kinds: LabelKind[]; maxHiddenShare?: number };
  /**
   * Ordered computed rows: keep all, every second from the end when allowed, or none.
   * `keepEnds` makes a row that is omitted keep its first and last value.
   * `from` starts the row at a later step, for a chart whose floor the full row would put above the width.
   */
  valueRows?: { ids: readonly Id[]; alternate?: boolean; keepEnds?: boolean; from?: 'alternate' | 'none' }[];
  /**
   * A value of a `valueRows` row without a seat drops alone. The thinned row stays the least a chart prints:
   * where a free placement would lose one of its labels, the other values only fill the seats that row leaves.
   */
  rowsFill?: boolean;
  /**
   * The drawn line points of the plot. With it, a value
   * label on a line point takes a seat only where it reads as that point's
   * value (./ownership.ts); a seat that does not waits behind every seat that
   * does, with a leader to its point, or is dropped.
   */
  pointOwnership?: PointOwnershipInput;
}

/** What a chart's options say about its labels. */
interface LabelCtxOptions {
  focus?: FocusInput | null;
  labelDensity?: LabelDensity;
  labelPlacements?: Record<Id, SlotId>;
  labelOffsets?: Record<Id, LabelOffset>;
}

/**
 * A chart's solver context: the authored focus, density and pins, the canvas
 * of `size` and the theme's two inks. `rest` sets the measurer, the plot and
 * the label pad, and overrides any of the others.
 */
export function labelCtx(
  theme: { color: { ink: string; inkInverse: string } },
  size: { width: number; height: number },
  options: LabelCtxOptions,
  rest: Pick<SolveCtx, 'measure' | 'plot' | 'labelPad'> & Partial<SolveCtx>,
): SolveCtx {
  return {
    focus: options.focus,
    density: options.labelDensity ?? 'smart',
    pins: options.labelPlacements ?? {},
    labelOffsets: options.labelOffsets,
    canvas: { x: 0, y: 0, w: size.width, h: size.height },
    darkInk: theme.color.ink,
    lightInk: theme.color.inkInverse,
    // A host chart names the claims of this delegate's labels (claims/ids.ts).
    ...(HOST_CLAIMS in options ? { [HOST_CLAIMS]: (options as { [HOST_CLAIMS]?: HostClaims })[HOST_CLAIMS] } : {}),
    ...rest,
  };
}

export interface SolveResult {
  placed: PlacedLabel[];
  decisions: PlaceDecision[];
  warnings: LintWarning[];
  /** Line values whose seats ownership limited (some seat did not read as their own point's value). */
  ownershipLimited?: ReadonlySet<Id>;
}

const DENSITY_MIN_PRIORITY = PRIORITY.endpoint; // 'minimal' keeps >= endpoint band
const REQUIRED_VALUE_PRIORITY = PRIORITY.valueLine;

/**
 * Whether the value at `index` of a row that gave up its full set goes to the note. An
 * alternate row keeps every second value from the end. An omitted row keeps its first
 * and last value when it asks for that (`keepEnds`).
 */
function dropsFromRow(row: { mode: 'all' | 'alternate' | 'none'; eligible: Id[]; keepEnds?: boolean }, index: number): boolean {
  const last = row.eligible.length - 1;
  return row.mode === 'none' ? !(row.keepEnds && (index === 0 || index === last)) : (last - index) % 2 !== 0;
}

export function solveLabels(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx,
  /** A discarded chart trial can stop on a definitive hidden label. Row retries and natural-seat probes do not report misses. */
  onSinglePassHidden?: (label: PlacedLabel) => void,
  /** The caller owns its index and can replace it if a computed row needs a retry. */
  takeRowIndex?: (index: OccupiedIndex) => void,
): SolveResult {
  // An authored move must not take a later label's seat: solve once without offsets on a copy, and keep those seats.
  if (ctx.labelOffsets && !ctx.naturalSeats && Object.keys(ctx.labelOffsets).length > 0) {
    const probe = createOccupiedIndex(ctx.plot);
    probe.tickColumns = occupied.tickColumns;
    probe.eventBottom = occupied.eventBottom;
    for (const claim of occupied.snapshot(undefined, true)) probe.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
    const natural = solveLabels(requests, probe, { ...ctx, labelOffsets: undefined });
    ctx = { ...ctx, naturalSeats: new Map(natural.placed.flatMap((label) => label.hidden ? [] : [[label.id, label.rect] as const])) };
  }
  const seats = ownedSeats(requests, ctx);
  if (!ctx.valueRows?.length) return solveLabelPass(seats, occupied, ctx, onSinglePassHidden);
  const initial = occupied.snapshot(undefined, true);
  const pinned = new Set(requests.filter(req => req.pinnedSlot ?? ctx.pins[req.id]).map(req => req.id));
  // A row that gives up its full set keeps a pinned label, and under minimal density a label that density keeps (a highlighted value).
  const held = ctx.density === 'minimal' ? new Set([...pinned, ...requests.filter(req => req.keepWhenDense).map(req => req.id)]) : pinned;
  const rows = ctx.valueRows.map(row => ({ ...row, eligible: [] as Id[], mode: (row.from ?? 'all') as 'all' | 'alternate' | 'none', reason: '' }));
  const dropped = new Set<Id>();
  const byId = new Map(seats.requests.map(req => [req.id, req]));
  const eligibleOf = (row: { ids: readonly Id[] }) => row.ids.filter(id => {
    const req = byId.get(id);
    return req && !(req.redundant && req.suppressedAs !== 'density');
  });
  const drop = (row: typeof rows[number], why: string): void => {
    row.reason = `computed row ${row.mode === 'alternate' ? 'uses alternate values from the end' : 'omitted'}; ${why}`;
    row.eligible.forEach((id, index) => {
      if (held.has(id)) return;
      if (dropsFromRow(row, index)) dropped.add(id);
      else dropped.delete(id);
    });
  };
  const thin = (row: typeof rows[number], why: string): void => {
    row.mode = row.mode === 'all' && row.alternate ? 'alternate' : 'none';
    drop(row, why);
  };
  /** A kept label without a candidate fails its row before any pass. Ownership can only remove seats or add leaders to them. */
  const unseated = (row: typeof rows[number]): Id | undefined => row.eligible.find(id => !dropped.has(id) && !pinned.has(id) && byId.get(id)!.candidates.length === 0);
  for (const row of rows) if (row.mode !== 'all') {
    row.eligible = eligibleOf(row);
    drop(row, 'the full row needs a wider plot');
  }
  // With several rows, a failed pass can advance other rows too. Keep that order.
  // Without pins or replacement links, only the declared redundancy gate can
  // produce hidden='redundant'; density drops still count, exactly as in the pass.
  if (!ctx.rowsFill && rows.length === 1 && pinned.size === 0 && ctx.density !== 'minimal' && !ctx.seriesUniform && !requests.some(req => req.printedIn)) {
    const row = rows[0]!;
    if (byId.size === requests.length && new Set(row.ids).size === row.ids.length) {
      row.eligible = eligibleOf(row);
      while (row.mode !== 'none' && row.eligible.length >= 2) {
        const id = unseated(row);
        if (id === undefined) break;
        thin(row, `skipped ${row.mode}: no candidate for '${id}'`);
      }
    }
  }
  const freshIndex = (): OccupiedIndex => {
    const index = createOccupiedIndex(ctx.plot, 'short-label-pass');
    index.tickColumns = occupied.tickColumns;
    index.eventBottom = occupied.eventBottom;
    for (const claim of initial) index.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
    return index;
  };
  const finish = (index: OccupiedIndex, result: SolveResult): SolveResult => {
    if (takeRowIndex) takeRowIndex(index);
    else for (const claim of index.snapshot(undefined, true).slice(initial.length)) occupied.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
    return result;
  };
  /** Steps the rows on without a pass while the outcome is certain. Returns whether the free placement then holds every label of the thinned rows. */
  const freeHolds = (free: readonly PlacedLabel[]): boolean => {
    const printable = ({ id }: PlacedLabel) => {
      const req = byId.get(id)!;
      return !dropped.has(id) && (pinned.has(id) || !req.redundant && req.candidates.length > 0);
    };
    const unplaced = new Set<Id>();
    for (const label of free) if (label.hidden) unplaced.add(label.id);
    for (;;) {
      const open = rows.filter(row => row.mode !== 'none' && row.eligible.length >= 2);
      let failed = open.filter(row => unseated(row) !== undefined);
      if (open.length === 0 || failed.length < open.length) {
        // Up to the first seat that a left-out value took, a thinned pass places what the free one did.
        const taken = free.findIndex(label => !label.hidden && dropped.has(label.id));
        if (taken >= 0 && free.slice(taken).some(printable)) return open.length === 0 && !free.some(label => label.hidden && printable(label));
        failed = open.filter(row => row.eligible.some(id => !dropped.has(id) && unplaced.has(id)));
        if (failed.length === 0) return true;
      }
      for (const row of failed) thin(row, 'a kept value has no seat');
    }
  };
  let free: { index: OccupiedIndex; result: SolveResult } | undefined;
  // Each row can move only from all to alternate to none. Every retry starts
  // before any label claim, so dropped neighbours cannot block or move a kept label.
  let first = takeRowIndex ? occupied : undefined;
  for (;;) {
    const attempt = first ?? freshIndex();
    first = undefined;
    // A left-out value reports the seats it asked for, before ownership limits them.
    const result = solveLabelPass(dropped.size ? { ...seats, requests: seats.requests.map((req, i) => dropped.has(req.id)
      ? { ...requests[i]!, redundant: true, suppressedAs: 'density' as const } : req) } : seats, attempt, ctx);
    const placedById = new Map(result.placed.map(label => [label.id, label]));
    let retry = false;
    for (const row of rows) {
      if (row.mode === 'none') continue;
      if (row.mode === 'all') row.eligible = row.ids.filter(id => {
        const label = placedById.get(id);
        return label && label.hidden !== 'redundant' && !label.printedIn;
      });
      const failed = row.eligible.filter(id => !dropped.has(id) && placedById.get(id)?.hidden);
      if (row.eligible.length < 2 || failed.length === 0) continue;
      thin(row, `unplaced: ${failed.join(', ')}`);
      retry = true;
    }
    if (ctx.rowsFill) free ??= { index: attempt, result };
    if (retry) {
      if (free && freeHolds(free.result.placed)) return finish(free.index, free.result);
      continue;
    }
    if (free && dropped.size > 0) {
      const holds = (of: SolveResult) => !missesLabel(result.placed, of.placed);
      if (holds(free.result)) return finish(free.index, free.result);
      const index = freshIndex();
      const last = minOf(requests.map(req => req.priority)) - maxOf(requests.map(req => req.priority)) - 1;
      const filled = solveLabelPass({ ...seats, requests: seats.requests.map(req => dropped.has(req.id) ? { ...req, priority: req.priority + last } : req) }, index, ctx);
      for (const label of filled.placed) if (dropped.has(label.id)) label.priority -= last;
      if (holds(filled)) return finish(index, filled);
    }
    const decisionById = new Map<Id, PlaceDecision>();
    if (dropped.size > 0) for (const decision of result.decisions) {
      if (!decisionById.has(decision.labelId)) decisionById.set(decision.labelId, decision);
    }
    for (const row of rows) for (const id of row.eligible) if (dropped.has(id)) {
      const decision = decisionById.get(id);
      if (decision) decision.reason = row.reason;
    }
    return finish(attempt, result);
  }
}

/** Adjacent values keep a horizontal gap whenever their rows overlap. */
function rowValuesCrowd(a: Rect, b: Rect, pad: number, gap: number): boolean {
  return rectsOverlap(a, b, pad) || (a.y < b.y + b.h && b.y < a.y + a.h && rectsOverlap(a, b, gap));
}

function rankRowPeaks(order: LabelRequest[], peaks: LabelRequest[], pinOf: (req: LabelRequest) => SlotId | undefined, pad: number, width: number) {
  const ranked = order.filter(req => !req.rowPeak);
  const admitted = new Map<Id, readonly Id[]>();
  for (const peak of peaks) {
    const first = peak.candidates[0];
    const row = peak.rowPeak!;
    const eligible = first !== undefined && rectContains(row.plot, first.rect) && !pinOf(peak);
    const yields = (req: LabelRequest) => row.neighbours.includes(req.id) && !pinOf(req) && !req.redundant && !req.protect && !req.keepWhenDense;
    const brushes = (req: LabelRequest, seat: SlotCandidate) =>
      rowValuesCrowd(first!.rect, seat.rect, Math.max(first!.pad ?? peak.pad ?? pad, seat.pad ?? req.pad ?? pad), valueLabelGap(width, req.font.size));
    const before = eligible ? ranked.findIndex(req => yields(req) && req.candidates[0] && brushes(req, req.candidates[0])) : -1;
    // A neighbour may yield its natural seat. Its fallbacks can carry a leader around a mark.
    const reserved = before >= 0 && ranked.slice(before).some(req => !req.redundant
      && req.candidates.some((seat, index) => (index !== 0 || !yields(req)) &&
        (req.kind === peak.kind && req.owner.seriesId === peak.owner.seriesId
          ? brushes(req, seat)
          : rectsOverlap(first!.rect, seat.rect, Math.max(first!.pad ?? peak.pad ?? pad, seat.pad ?? req.pad ?? pad)))));
    if (eligible && !reserved) {
      admitted.set(peak.id, before < 0 ? [] : ranked.filter(yields).map(req => req.id));
      ranked.splice(before < 0 ? ranked.length : before, 0, peak);
    } else if (peak.redundant) ranked.push(peak);
  }
  return { ranked, admitted };
}

/** A scatter name's candidates already start with the lowest penalty. Within a tier,
 * the solver tries uncrowded seats first. Stop checking the gap when a seat is chosen. */
function* scatterSeatOrder(candidates: readonly SlotCandidate[], crowds: (seat: SlotCandidate) => boolean): Generator<number> {
  const crowded: number[] = [];
  let i = 0;
  while (i < candidates.length) {
    const penalty = candidates[i]!.penalty;
    do {
      const index = i++;
      if (crowds(candidates[index]!)) crowded.push(index);
      else yield index;
    } while (i < candidates.length && candidates[i]!.penalty === penalty);
    yield* crowded;
    crowded.length = 0;
  }
}

/** The requests with the seats that read as their own (withOwnedSeats). Every pass of one solve reads the same ones. */
interface OwnedSeats { requests: LabelRequest[]; ownership?: PointOwnership; limited: ReadonlySet<Id> }

function ownedSeats(requests: LabelRequest[], ctx: SolveCtx): OwnedSeats {
  // A value on a line point keeps to seats that read as its point's value.
  if (!ctx.pointOwnership) return { requests, limited: new Set() };
  const ownership = pointOwnership(ctx.pointOwnership);
  const owned = withOwnedSeats(requests, ownership, req => req.pinnedSlot ?? ctx.pins[req.id]);
  return { requests: owned, ownership, limited: new Set(owned.flatMap((req, i) => req === requests[i] ? [] : [req.id])) };
}

function solveLabelPass({ requests, ownership, limited: ownershipLimited }: OwnedSeats, occupied: OccupiedIndex, ctx: SolveCtx, onHidden?: (label: PlacedLabel) => void): SolveResult {
  const placed: PlacedLabel[] = [];
  /** The first drawn label of each id. */
  let drawn: Map<Id, PlacedLabel> | undefined;
  const decisions: PlaceDecision[] = [];
  const warnings: LintWarning[] = [];
  const hiddenWarningByLabel = ctx.seriesUniform && new Map<Id, LintWarning>();
  const peaks: LabelRequest[] = [];
  // Most charts pin nothing, and a lookup by a freshly built id costs as much as the rest of a hidden label.
  const anyPin = Object.keys(ctx.pins).length > 0;
  const pinOf = (r: LabelRequest): SlotId | undefined => r.pinnedSlot ?? (anyPin ? ctx.pins[r.id] : undefined);
  let authoredOrder = false;
  let simpleOrder = !ctx.focus;
  for (const req of requests) {
    if (req.rowPeak) peaks.push(req);
    if (req.printedIn) drawn ??= new Map();
    if (req.order !== undefined) authoredOrder = true;
    if (simpleOrder && (authoredOrder || pinOf(req))) simpleOrder = false;
  }
  // Two lines of a row stand exactly the pad apart: float rounding of that distance must not make them collide.
  const pad = Math.max(0, (ctx.labelPad ?? 2) - 1e-6);
  const darkInk = ctx.darkInk ?? '#111827';
  const lightInk = ctx.lightInk ?? '#ffffff';

  const ownedPoint = (req: LabelRequest): boolean => req.kind === 'point' && ownership?.pointOf(req.owner.seriesId, req.owner.categoryId) !== undefined;
  // Deterministic order: pinned first, then priority desc, then id.
  const baseOrder = [...requests].sort(simpleOrder
    ? (a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    : labelOrder(pinOf, ctx.focus));
  const width = ctx.canvas?.w ?? Infinity;
  const rowPeaks = peaks.length ? rankRowPeaks(baseOrder, peaks, pinOf, pad, width) : undefined;
  // A label with `late` seats, or a pin on a total that a thinned row leaves out, comes a second time behind every other label.
  const order = [...(rowPeaks?.ranked ?? baseOrder)];
  const again = new Map<Id, [NonNullable<PlacedLabel['hidden']>, string]>();
  const lateRank = (req: LabelRequest): number => req.late?.rank ?? -1;
  const comeAgain = (req: LabelRequest, hidden: NonNullable<PlacedLabel['hidden']>, why: string): void => {
    again.set(req.id, [hidden, why]);
    let at = order.length;
    while (at > requests.length && lateRank(order[at - 1]!) > lateRank(req)) at--;
    order.splice(at, 0, req);
  };
  const yieldingTo = rowPeaks && new Map<Id, { rect: Rect; owner: OwnerRef; pad: number; omitYielded?: true }>();

  // Placed leaders of leaderAvoidsLabels requests: no later label sits on one.
  const splitLeader = ctx.splitLeader ?? leaderPieces;
  const leaderRuns: [Point, Point][] = [];
  // An authored move must not push another label away. Its leader claims nothing until every label of the pass has a seat.
  const moved: PlacedLabel['id'][] = [];
  // The gutter boxes a moved label claims at its leader's end: its own leader may cross them.
  const ownRooms = new Map<PlacedLabel['id'], Rect>();
  const keepOffLeader = (label: PlacedLabel, req: LabelRequest): void => {
    if (req.leaderAvoidsLabels && label.leader && !moved.includes(label.id)) leaderRuns.push(...splitLeader(label.leader.d, 64));
  };
  const onLeader = (rect: Rect, padding: number): boolean => leaderRuns.some(([a, b]) => segmentHitsRect(a, b, rect, padding));
  for (const queued of order) {
    // Each request adds one label at most.
    const last = drawn && placed.at(-1);
    if (drawn && last && !last.hidden && !drawn.has(last.id)) drawn.set(last.id, last);
    const pin = pinOf(queued);
    const missed = again.size > 0 ? again.get(queued.id) : undefined;
    const seatedLate = (label: PlacedLabel): void => {
      delete label.owed;
      (label as LateSeated)[LATE_SEAT] = missed![0];
    };
    const peakNeighbours = missed ? undefined : rowPeaks?.admitted.get(queued.id);
    // A hidden label keeps its slot names and first rectangle. Adding a leader
    // changes neither, so only labels eligible to seat need the obstacle test.
    const pinOverDensity = queued.redundant === true && queued.suppressedAs === 'density' && pin !== undefined && (!queued.owed || TOTAL_KINDS.has(queued.kind));
    if (pinOverDensity && queued.owed && !missed) {
      comeAgain(queued, 'density', 'density gate');
      continue;
    }
    const redundant = queued.redundant && !pinOverDensity && !peakNeighbours && !missed;
    const runClear = (from: Point, to: number): boolean => leaderRunClear(occupied, queued, from, to);
    const late = missed && queued.late?.seats.filter((seat) => (!seat.leaderFrom || lateSeatClear(occupied, queued, seat))
      && (pin || !leaderFor(seat) || queued.late!.over.every((id) => placed.some((l) => l.id === id && (l.hidden === undefined || l.hidden === 'redundant')))));
    const req = redundant || queued.candidates.length === 0 ? queued : withLiftLeaders(late ? { ...queued, leaderClear: true, candidates: [...queued.candidates, ...late] } : queued, ownedPoint(queued), runClear);
    const first = req.candidates[0];
    const slots = first && queued.candidates.length === 1 ? [first.slot] : queued.candidates.map(c => c.slot);
    const markValue = isMarkValue(req);
    const peakAhead = yieldingTo?.get(req.id);
    const valueGap = valueLabelGap(width, req.font.size);
    const claimIds = requestClaims(req, ctx);
    const base: Omit<PlacedLabel, 'rect' | 'slot' | 'ink'> = {
      id: req.id,
      kind: req.kind,
      typeRole: labelTypeRole(req),
      owner: req.owner,
      text: req.text,
      lines: req.lines,
      slots,
      pinned: false,
      priority: req.priority,
    };
    if (claimIds?.length) { base.claimIds = claimIds; base.claimText = req.claimText; }
    if (req.noteText) base.noteText = req.noteText;
    if (req.printsFor) base.printsFor = req.printsFor;
    if (req.shows) base.shows = req.shows;
    if (req.owed) base.owed = true;
    if (req.swatch) base.swatch = req.swatch;
    if (req.title) base.title = req.title;
    if (req.fontStep) base.font = req.fontStep;
    const capHeight = ctx.measure.capHeight?.(req.fontStep ?? req.font);
    if (capHeight !== undefined) base.capHeight = capHeight;
    if (req.role) base.role = req.role;
    if (req.align) base.align = req.align;
    if (req.runs) base.runs = req.runs;
    if (req.emphasis) base.emphasis = true;
    if (req.headLines) {
      base.headLines = req.headLines;
      base.headWeight = req.headWeight;
      if (req.headInk) base.headInk = req.headInk;
      if (req.bodyInk) base.bodyInk = req.bodyInk;
      if (req.bodyFont) base.bodyFont = req.bodyFont;
    }

    const hide = (hidden: NonNullable<PlacedLabel['hidden']>, why: string) => {
      // A number that another label printed in the meantime is redundant, not missing.
      if (missed && hidden !== 'redundant' && (!pinOverDensity || queued.late)) [hidden, why] = missed;
      else if (queued.late && !pin && hidden !== 'redundant') return comeAgain(queued, hidden, why);
      const quiet = hidden === 'collision' && req.quietWhenCrowded === true;
      const reason = quiet ? 'density' : hidden;
      const decisionReason = quiet ? 'density=smart: no free seat' : why;
      const label = base as PlacedLabel;
      label.rect = first ? first.rect : { x: 0, y: 0, w: 0, h: 0 };
      label.slot = first ? first.slot : 'none';
      label.ink = { token: 'ink' };
      label.hidden = reason;
      if (markValue && reason === 'collision') label.owed = true;
      placed.push(label);
      onHidden?.(label);
      decisions.push({
        labelId: req.id,
        strategy: 'candidatesOccupied',
        tried: [],
        chose: 'hidden',
        reason: decisionReason,
      });
      if (reason === 'collision') {
        // Never advertise a slot a pin could not take. The old advice was
        // built from the very candidates that had just collided, so following
        // it produced a silent overlap. Offer only slots that pass the same
        // pad=0 test the pin will face; when there are none, say plainly that
        // pinning cannot help.
        const pinnable = slots.length > 0 ? pinnableSlots() : [];
        warnings.push({
          code: 'label-hidden',
          severity: req.priority >= REQUIRED_VALUE_PRIORITY ? 'warn' : 'info',
          message: `label '${req.id}' with text '${req.text}' (priority ${req.priority}, owner ${formatOwner(req.owner)}) was hidden: ${decisionReason}`,
          owner: req.owner,
          detail: { labelId: req.id },
          suggest:
            slots.length === 0
              ? 'increase chart size or provide a placement candidate'
              : pinnable.length > 0
                ? `increase chart size, or pin '${req.id}' to a slot a pin can actually take (${pinnable.join(', ')})` +
                  (pinnable.length < slots.length
                    ? ' — the other candidates are blocked by marks, annotations or the canvas edge, which pinning cannot move'
                    : '')
                : `increase chart size or lower label density — every candidate slot (${slots.join(', ')}) is blocked by marks, annotations or the canvas edge, which pinning cannot move`,
        });
        hiddenWarningByLabel?.set(req.id, warnings[warnings.length - 1]!);
      }
    };

    // Pins or cell priorities can put the segment first. Keep whichever
    // equivalent label actually placed first, and name it on the other. The value matches by
    // construction ("42.0" in a per-series format against the total "42"). A total that prints
    // the value alone links back to its segment; a named total ("Net −27") has no link and keeps its word.
    const replacement = req.printedIn !== undefined && drawn?.get(req.printedIn);
    if (replacement) {
      base.printedIn = replacement.id;
      hide('redundant', `printed in label '${replacement.id}'`);
      continue;
    }

    if (redundant) {
      const why = req.suppressedAs ?? 'redundant';
      hide(why, why === 'density' ? 'density gate' : 'redundancy gate');
      continue;
    }

    // Density gate — pins, the highlighted value and authored text (an
    // authored annotation, an authored cell label) are immune: optional
    // engine labels drop first.
    if (!pin && !req.protect && !req.keepWhenDense && ctx.density === 'minimal' && req.priority < DENSITY_MIN_PRIORITY) {
      hide('density', `density=minimal drops priority ${req.priority}`);
      continue;
    }

    // Without a pin, an empty seat list reaches the collision receipt directly.
    if (pin === undefined && first === undefined) {
      hide('collision', collisionReason(req, ownershipLimited));
      continue;
    }

    // A fixed cell whose sole seat is clear can claim it immediately. Keep the
    // full cascade for authored moves, occupied cells and tick columns.
    if (ctx.fixedCells && first && pin === undefined && !ctx.labelOffsets?.[req.id] && !occupied.tickColumns?.length
      && (!ctx.canvas || rectContains(ctx.canvas, first.rect, 0)) && !occupied.hits(first.rect, pad)) {
      placed.push(finalize(base, req, first, false, darkInk, lightInk));
      occupied.claim(first.rect, 'label', req.owner);
      decisions.push({ labelId: req.id, strategy: 'candidatesOccupied', tried: [first.slot], chose: first.slot, reason: 'first candidate free' });
      continue;
    }
    const naturals = markValue ? naturalSeats(req) : undefined;
    const withinMarkBand = (cand: SlotCandidate): boolean => {
      if (!markValue || cand.outsidePlot || (req.kind === 'point' && req.anchor && /^(right|left)(Step[+-]?\d+)?$/.test(cand.slot))) return true;
      const side = sideOf(cand.slot);
      const natural = side ? naturals?.get(side) : undefined;
      // Only a shifted seat has to stay near the plot. A natural seat touches
      // its mark: a mark that reaches the plot edge, or a bar with a value
      // reserve beside the plot, keeps it just past that edge. A shifted seat
      // may reach as far past the edge as the shifted seat of a mark on the
      // edge: two label lines and their gaps. A side seat is checked across
      // the plot only, as its reserve lies beside it.
      if (/Shifted|Step/.test(cand.slot)) {
        const slack = 2 * (cand.rect.h + 4);
        const inside = side === 'side'
          ? cand.rect.y >= ctx.plot.y - slack && cand.rect.y + cand.rect.h <= ctx.plot.y + ctx.plot.h + slack
          : rectContains({ x: ctx.plot.x, y: ctx.plot.y - slack, w: ctx.plot.w, h: ctx.plot.h + 2 * slack }, cand.rect, 0);
        if (!inside) return false;
      }
      // One line step from the natural seat; two for a seat on a leader to its mark. Inside seats keep their own fit rules.
      return !natural || Math.abs(cand.rect.y - natural.rect.y) <= (cand.reach ?? (cand.leaderFrom && cand.leaderVertical ? 2 : 1) * (natural.rect.h + 4)) + 1e-6;
    };

    // Why a candidate rect is unusable. Occupancy does not change while ONE
    // request is being solved (nothing claims until it places), so classifying
    // a candidate up front is equivalent to testing it inside the cascade.
    //   'label' — only other labels contest it. A pin can still win it: pins
    //             are solved before free labels, so re-ordering may free it.
    //   'hard'  — a mark, annotation, frame block, reservation or the canvas
    //             edge blocks it. Nothing an author can pin will move those,
    //             so such a slot must never be offered as advice.
    // TWO YARDSTICKS, and the difference is the whole point.
    //   pad>0 ('breathing') — what AUTOMATIC placement uses, unchanged: the
    //     cascade prefers slots with air around them, so it walks past a slot
    //     that merely crowds its neighbour.
    //   pad=0 ('touching')  — what a PIN and the pin ADVICE are judged by. A
    //     pin is an explicit instruction, not a preference; refusing one that
    //     provably does not overlap anything would delete a label the author
    //     asked for and then blame a "blocker" that never touches it. The
    //     no-overlap rule is stated as overlap, so refusal must mean overlap.
    const selfAnn = req.owner.annotationId;
    // Two values of one series side by side keep SERIES_VALUE_GAP between them, or read as one number.
    // Inside segment seats too where the two marks touch: adjacent mekko columns share an
    // edge, so their values stand 5.94 px apart. A page gap between two columns already parts their values.
    // A point inside its cell keeps the exemption: a cell grid fits each row itself (heatmap: a whole row or none).
    const crowdsSeriesValue = (cand: SlotCandidate): boolean => cand.insideFill === undefined ? crowdsSeries(cand.rect)
      : req.kind === 'segment' && crowdsSeries(cand.rect, true);
    /** Whether a mark fills the middle of the space between two labels side by side (touching columns). */
    const marksTouch = (a: Rect, b: Rect): boolean => {
      const [left, right] = a.x <= b.x ? [a, b] : [b, a];
      const x = (left.x + left.w + right.x) / 2;
      const y = (Math.max(a.y, b.y) + Math.min(a.y + a.h, b.y + b.h)) / 2;
      return occupied.some({ x: x - 0.5, y: y - 0.5, w: 1, h: 1 }, 0, (o) => o.kind === 'mark');
    };
    // A segment value outside its column stands in the gap to the next column; level with that
    // column's value it reads as a second number of it (ebit-bridge 400x300: '+38 +6'), whatever its series.
    const outsideSegment = (touching: boolean): boolean => req.kind === 'segment' && !touching;
    // Type steps: with 12 px values at the S widths a row of totals fits one by one; two totals
    // side by side keep the same gap as two values of a series, or read as one number.
    const crowdsTotal = (rect: Rect): boolean => TOTAL_KINDS.has(req.kind)
      && occupied.some(rect, valueGap, (o) => o.kind === 'label' && o.part === TOTAL_PART && o.owner.seriesId === req.owner.seriesId
        && o.owner.categoryId !== undefined && o.owner.categoryId !== req.owner.categoryId && o.owner !== peakAhead?.owner
        // Two totals on one row: their boxes share at least half of one line (0.1 px absorbs scale noise).
        // A total one stair step lower reads as its own number; the 6 px would hide it for nothing.
        // One line, not the box: a two-line total's second line beside the other's first reads as one number.
        && Math.min(o.rect.y + o.rect.h, rect.y + rect.h) - Math.max(o.rect.y, rect.y) >= rect.h / Math.max(1, req.lines.length) / 2 - 0.1);
    const crowdsSeries = (rect: Rect, touching = false): boolean => {
      if (crowdsTotal(rect)) return true;
      if (req.kind !== 'point' && req.kind !== 'segment' || req.owner.seriesId === undefined && !req.valueRow && !outsideSegment(touching)) return false;
      const crowds = (o: OccupiedClaim) => o.kind === 'label' && (outsideSegment(touching) || o.owner.seriesId === req.owner.seriesId)
        && o.owner.categoryId !== undefined && o.owner.categoryId !== req.owner.categoryId && o.owner !== peakAhead?.owner
        && Math.min(o.rect.y + o.rect.h, rect.y + rect.h) > Math.max(o.rect.y, rect.y) && (!touching || marksTouch(rect, o.rect));
      // marksTouch needs its own query, outside the index visitor.
      return touching ? occupied.hitsWhich(rect, valueGap).some(crowds) : occupied.some(rect, valueGap, crowds);
    };
    // A bare value in the tick label column reads as a tick; a name or a named reference ('50.0 Plan') does not.
    const inTickColumn = (rect: Rect, air = 0): boolean => ['point', 'segment', 'total', 'grandTotal'].includes(req.kind)
      && (occupied.tickColumns?.some((column) => rectsOverlap(column, rect, air)) ?? false);
    const blockOf = (cand: SlotCandidate, padding: number, isMoved = false): Block => {
      const { rect, overColumns, overRules, overLegend } = cand;
      let value: Block = 'free';
      if ((!isMoved && !withinMarkBand(cand)) || (ctx.canvas && !rectContains(ctx.canvas, rect, 0))) {
        value = 'hard';
      } else {
        // Hard when any counted hit is not a label, else label when any is: the order of hits does not matter.
        let sawLabel = false;
        const hard = occupied.some(rect, padding, (o) => {
          // A moved label leaves its annotation's drawing where it is, so a move onto that drawing is blocked. The claim of its own old seat blocks nothing.
          if (o.kind === 'annotation' && selfAnn && o.owner.annotationId === selfAnn && (!isMoved || o.part === 'bracketLabel' || !rectsOverlap(o.rect, rect, 0))) return false;
          if (overRules && (o.part === 'referenceLine' || o.part === CROSSABLE_RULE_PART)) return false;
          if (cand.overValueLines && isValueLine(o)) return false;
          if (cand.overConnectors && isConnector(o)) return false;
          if (overLegend && o.kind === 'legend') return false;
          // A slot over columns lies wholly on one column or clear of them:
          // a label across a fill edge is half on the page and half on the
          // fill, and no one paint reads on both.
          if (o.kind === 'mark' && ((isOwnMark(o.owner, req.owner, req.kind, o.part) && (!cand.keepOffLines || o.part === undefined || isColumnPart(o.part))) || (overColumns && isColumnPart(o.part) && rectContains(o.rect, rect, 0)))) return false;
          // A seat on another series' area fill, clear of its edges, reads on that fill.
          if (o.kind === 'mark' && o.part === AREA_FILL_PART && cand.onFill?.seriesId === o.owner.seriesId) return false;
          if (req.ownStrokeClear && o.kind === 'mark' && (o.part === undefined || o.part === AREA_FILL_PART) && !o.polygon && o.owner.seriesId === req.owner.seriesId && !rectsOverlap(o.rect, rect)) return false;
          // An inside seat needs no air from its own series' next piece (a stacked
          // band's slice of the next category): only an actual overlap blocks it there.
          // A seat inside a stacked area's band was cut clear of the band's drawn edges
          // (insideBandEdges); the edge claims are boxes around a slope and say no more.
          if (o.kind === 'mark' && req.owner.seriesId !== undefined && o.owner.seriesId === req.owner.seriesId
            && cand.slot.startsWith('inside') && (cand.slot.startsWith('insideBand') || !rectsOverlap(o.rect, rect, 0))) return false;
          // The same cut keeps it clear of the next band's edge, so a neighbour band's fill does not block it either.
          // Any inside seat reads on its own mark, which draws over an area fill (combo draws its columns in front).
          if (o.kind === 'mark' && o.part === AREA_FILL_PART && (cand.slot.startsWith('insideBand') || cand.insideFill !== undefined)) return false;
          if (o.kind === 'label') {
            if (o.owner === peakAhead?.owner) return false;
            sawLabel = true;
            return false;
          }
          return true;
        });
        if (hard) value = 'hard';
        else if (sawLabel) value = 'label';
        if (value !== 'hard' && inTickColumn(rect, cand.tickAir)) value = 'hard';
        // The tick labels themselves (axis claims with a text box, not a rule): the same air.
        const tickAir = cand.tickAir;
        if (value !== 'hard' && tickAir && occupied.some(rect, tickAir, (o) => o.kind === 'axis' && o.rect.w > 2 && o.rect.h > 2)) value = 'hard';
        if (value === 'free' && onLeader(rect, padding)) value = 'label';
        if (value === 'free' && isMoved && ctx.naturalSeats) {
          for (const [id, seat] of ctx.naturalSeats) if (id !== req.id && rectsOverlap(seat, rect, padding)) value = 'label';
        }
        // A pin is judged at pad 0 and keeps its seat by the author's word: the 6 px rule is for the cascade.
        if (value === 'free' && pin !== cand.slot && crowdsSeriesValue(cand)) value = 'label';
      }
      return value;
    };
    // Only the pin checks can revisit a seat. The cascade visits each index once.
    const blocks: Block[] = [];
    // The seats that only other labels block: such a seat crosses no line instead, and a pin could take it.
    const contested: boolean[] = [];
    const blockAt = (index: number, padding: number): Block => padding === 0
      ? blocks[index] ??= blockOf(req.candidates[index]!, 0) : blockOf(req.candidates[index]!, padding);
    // An authored move: the seat as chosen, shifted. Its text keeps the ink of a fill only while it lies wholly on its
    // own mark. Off that mark a white value would land on the page, so it takes page ink and a halo.
    const offset = ctx.labelOffsets?.[req.id];
    // The bar a value belongs to: its leader runs from that bar's end, and a move inside it keeps the inner padding.
    const ownBar = (cand: SlotCandidate): Rect | undefined => {
      if (!MOVED_VALUE_KINDS.has(req.kind)) return undefined;
      let best: OccupiedClaim | undefined;
      for (const o of occupied.hitsWhich(cand.rect, OWN_BAR_REACH)) {
        if (o.kind !== 'mark' || !isColumnPart(o.part) || !isOwnMark(o.owner, req.owner, req.kind, o.part)) continue;
        if (!best || boxGap(o.rect, cand.rect) < boxGap(best.rect, cand.rect)) best = o;
      }
      return best?.rect;
    };
    /** The seat as chosen, shifted, or why the move cannot be made. */
    const movedSeat = (cand: SlotCandidate, move: LabelOffset): SlotCandidate & { besideBar?: true } => {
      let rect = { ...cand.rect, x: cand.rect.x + (move.x ?? 0), y: cand.rect.y + (move.y ?? 0) };
      const bar = ownBar(cand);
      // A value that stays inside its bar keeps the inner padding the solver gives an inside seat.
      if (bar && (cand.insideFill !== undefined || cand.onFill) && rectContains(bar, rect, 0) && !rectContains(bar, rect, INSIDE_PAD)
        && rect.w <= bar.w - 2 * INSIDE_PAD && rect.h <= bar.h - 2 * INSIDE_PAD) {
        rect = { ...rect, x: Math.min(Math.max(rect.x, bar.x + INSIDE_PAD), bar.x + bar.w - INSIDE_PAD - rect.w), y: Math.min(Math.max(rect.y, bar.y + INSIDE_PAD), bar.y + bar.h - INSIDE_PAD - rect.h) };
      }
      const ownMarks = occupied.hitsWhich(rect, 0).filter((o) => o.kind === 'mark' && isOwnMark(o.owner, req.owner, req.kind, o.part));
      const seat: SlotCandidate & { besideBar?: true } = { ...cand, rect };
      if (cand.insideFill !== undefined || cand.onFill) {
        if (!ownMarks.some((o) => rectContains(o.rect, rect, 0))) {
          delete seat.insideFill;
          delete seat.insidePaint;
          delete seat.insideMatrix;
          delete seat.insidePattern;
          delete seat.onFill;
          seat.needsBacking = true;
        }
      } else if (ownMarks.length > 0) seat.needsBacking = true;
      // A move of about a line reads without a leader, and so does text still on its own mark.
      if (!seat.leaderFrom && !req.noLeader && Math.hypot(move.x ?? 0, move.y ?? 0) >= MOVED_LEADER_MIN && !ownMarks.some((o) => rectContains(o.rect, rect, 0))) {
        if (bar) {
          const run = movedValueRun(bar, rect);
          if (run === 'beside') seat.besideBar = true;
          else if (run !== 'over') {
            seat.leaderFrom = run.from;
            seat.leaderTo = run.to;
          }
        } else {
          seat.leaderFrom = req.anchor ? nearestPointOf(anchorBox(req.anchor), rect) : req.movedLeaderFrom ?? movedLeaderStart(cand.rect, move);
          seat.leaderVertical = true;
        }
      }
      return seat;
    };
    /** Whether a moved seat is free: clear of every claim and every other label's seat, with a leader that reads. */
    const moveIsFree = (seat: SlotCandidate & { besideBar?: true }, padding: number): boolean => !seat.besideBar && blockOf(seat, padding, true) === 'free';
    /** The seat a chosen candidate ends up in: moved where the move is free, otherwise as chosen, with a warning. */
    const settled = (cand: SlotCandidate, padding: number): SlotCandidate => {
      if (!offset) return cand;
      const seat = movedSeat(cand, offset);
      if (moveIsFree(seat, padding)) {
        moved.push(req.id);
        return seat;
      }
      warnings.push(offsetBlockedWarning(req, seat, occupied, padding, selfAnn, ctx));
      return cand;
    };
    /**
     * Slots an author could still plausibly pin — never the immovable ones.
     * Judged at pad=0, the same yardstick the pin itself will face, so every
     * slot named here is a slot a pin can actually take.
     */
    const pinnableSlots = (): SlotId[] =>
      req.candidates.flatMap((c, i) => (i >= slots.length || !contested[i] && blockAt(i, 0) === 'hard' ? [] : [c.slot]));

    // Pinned placement: a first-class placement REQUEST, not a licence to
    // overlap. It is solved first (so it wins contested space against free
    // labels) and collision-checked like everything else.
    let refusedPin: SlotId | undefined;
    if (pin) {
      const index = req.candidates.findIndex((c) => c.slot === pin);
      // both refusals name every slot this label has and, apart,
      // the ones nothing occupies now, so one CLI line is enough to re-pin.
      const free = req.candidates.flatMap((c, i) => (i < slots.length && c.slot !== pin && blockAt(i, 0) === 'free' ? [c.slot] : []));
      const choice = `valid slots: ${slots.join(', ') || 'none'}; free now: ${free.join(', ') || 'none'}`;
      if (index < 0) {
        warnings.push({
          code: 'unknown-slot',
          severity: 'warn',
          message: `label '${req.id}': unknown slot '${pin}' — using automatic placement; ${choice}`,
          owner: req.owner,
          suggest: slots.join(', '),
        });
      } else if (blockAt(index, 0) === 'free' && (req.leaderClear !== 'includingPins' || !leaderFor(req.candidates[index]!) ||
        !splitLeader(leaderFor(req.candidates[index]!)!.d).some(([a, b]) => occupied.hitsWhich(pieceBox(a, b), 0).some(o => o.kind === 'label' && segmentHitsRect(a, b, o.rect))))) {
        const cand = settled(req.candidates[index]!, 0);
        const label = finalize(base, req, cand, true, darkInk, lightInk);
        if (missed) seatedLate(label);
        placed.push(label);
        occupied.claim(cand.rect, 'label', req.owner, TOTAL_KINDS.has(req.kind) ? TOTAL_PART : undefined);
        if (req.leaderClear === 'includingPins' && label.leader && !moved.includes(req.id)) for (const [a, b] of splitLeader(label.leader.d)) occupied.claim(pieceBox(a, b), 'label', req.owner);
        keepOffLeader(label, req);
        decisions.push({
          labelId: req.id,
          strategy: 'candidatesOccupied',
          tried: [pin],
          chose: pin,
          reason: 'pinned',
        });
        continue;
      } else {
        // Honouring it here would put ink on top of ink with an empty
        // warnings array — the one outcome the engine promises cannot happen.
        // Refuse the slot, say why, and let the cascade try the rest.
        refusedPin = pin;
        // pad=0: name only what the slot ACTUALLY intersects. A message that
        // names a mark the pinned rect merely sits beside is a false statement
        // about the drawing, and the author cannot act on it.
        const blockers = describeBlockers(occupied.hitsWhich(req.candidates[index]!.rect, 0), req, selfAnn);
        const alternatives = pinnableSlots().filter((slot) => slot !== pin);
        warnings.push({
          code: 'pin-blocked',
          severity: 'warn',
          message: `label '${req.id}': pinned slot '${pin}' is occupied (${blockers}) — the no-overlap guarantee outranks the pin, so it was not honoured; using automatic placement; ${choice}`,
          owner: req.owner,
          suggest:
            alternatives.length > 0
              ? `pin '${req.id}' to ${alternatives.join(', ')} instead, or increase chart size`
              : 'increase chart size or lower label density — no candidate slot for this label is free',
        });
      }
    }
    // The pin did not hold: the chart's density drop stands.
    if (pinOverDensity && !(missed && req.late)) {
      hide('density', `density gate; pin '${pin}' not placed`);
      continue;
    }

    // candidatesOccupied: first non-colliding candidate wins. A label never
    // collides with its OWN mark (inside placements) or its own annotation's
    // arm/arrow claims — but always with everyone else's.
    const note = (reason: string): string =>
      refusedPin === undefined ? reason : `pin '${refusedPin}' blocked; ${reason}`;
    const tried: SlotId[] = [];
    let done = false;
    const crossesLabel = (leader: PlacedLabel['leader']): boolean => {
      if ((!req.leaderClear && !req.leaderAvoidsLabels) || !leader) return false;
      const pieces = splitLeader(leader.d, req.leaderAvoidsLabels ? 64 : 8);
      const obstacle = (claim: OccupiedClaim) => (claim.kind === 'label' && !(req.ownValue && sameOwner(claim.owner, req.ownValue))) || (req.leaderClearsAxis === true && claim.kind === 'axis');
      if (req.owner.pointId !== undefined && pieces.length > 1) {
        // A bubble leader often crosses empty space. Query its whole run once, then
        // check the same drawn pieces against the few label rectangles it can reach.
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const [a, b] of pieces) {
          left = Math.min(left, a.x, b.x); right = Math.max(right, a.x, b.x);
          top = Math.min(top, a.y, b.y); bottom = Math.max(bottom, a.y, b.y);
        }
        const near = occupied.hitsWhich({ x: left - 1, y: top - 1, w: right - left + 2, h: bottom - top + 2 }, 0, claim => !obstacle(claim));
        if (!near.length) return false;
        if (!near.some(claim => claim.polygon)) {
          return pieces.some(([a, b]) => near.some(claim => segmentHitsRect(a, b, claim.rect)));
        }
      }
      return pieces.some(([a, b]) => occupied.some(pieceBox(a, b), 0, claim => obstacle(claim) && segmentHitsRect(a, b, claim.rect)));
    };
    const claimLeader = (label: PlacedLabel): void => {
      if (req.leaderClear && label.leader && !moved.includes(req.id)) for (const [a, b] of splitLeader(label.leader.d)) occupied.claim(pieceBox(a, b), 'label', req.owner);
      keepOffLeader(label, req);
    };
    const crowds = (cand: SlotCandidate) => req.labelGap !== undefined &&
      occupied.some(cand.rect, req.labelGap, (o) => o.kind === 'label' && !sameOwner(o.owner, req.owner));
    const sortedScatter = req.owner.pointId !== undefined && req.labelGap !== undefined
      && req.candidates.every((candidate, i, seats) => !i || candidate.penalty >= seats[i - 1]!.penalty);
    let order: Iterable<number>;
    if (sortedScatter) {
      order = scatterSeatOrder(req.candidates, crowds);
    } else {
      const indices = req.candidates.map((_, i) => i);
      if (req.labelGap !== undefined) {
        const crowded = req.candidates.map(crowds);
        indices.sort((a, b) => req.candidates[a]!.penalty - req.candidates[b]!.penalty || Number(crowded[a]) - Number(crowded[b]) || a - b);
      }
      order = indices;
    }
    // With an anchor, a free seat nearer another owner's mark waits; the
    // first such seat takes a leader from the anchor if no clear seat is free.
    // A seat too near its anchor to draw a leader is kept as the last resort,
    // so the rule never hides a label the cascade can place.
    const ambiguous: SlotCandidate[] = [];
    const yieldsToPeak = (cand: SlotCandidate): boolean => {
      if (!peakAhead || !rowValuesCrowd(peakAhead.rect, cand.rect, Math.max(peakAhead.pad, cand.pad ?? req.pad ?? pad), valueGap)) return false;
      if (!peakAhead.omitYielded) {
        base.owed = true;
        hide('density', 'crowded by the highest column value');
      }
      return true;
    };
    const place = (cand: SlotCandidate, reason: string, leader?: PlacedLabel['leader']): void => {
      const label = finalize(base, req, cand, false, darkInk, lightInk);
      if (leader) label.leader = leader;
      if (cand.overRules && occupied.some(cand.rect, req.pad ?? pad, (o) => o.part === 'referenceLine')) label.halo = true;
      if (cand.overValueLines && occupied.some(cand.rect, req.pad ?? pad, isValueLine)) label.halo = true;
      if (missed) seatedLate(label);
      if (cand.overConnectors && occupied.some(cand.rect, req.pad ?? pad, isConnector)) label.halo = true;
      placed.push(label);
      occupied.claim(cand.rect, 'label', req.owner, TOTAL_KINDS.has(req.kind) ? TOTAL_PART : undefined);
      if (peakNeighbours?.length) {
        const peak = { rect: cand.rect, owner: req.owner, pad: cand.pad ?? req.pad ?? pad, omitYielded: req.rowPeak?.omitYielded };
        for (const neighbour of peakNeighbours) yieldingTo!.set(neighbour, peak);
      }
      claimLeader(label);
      decisions.push({ labelId: req.id, strategy: 'candidatesOccupied', tried, chose: cand.slot, reason: note(reason) });
    };
    if (peakNeighbours) {
      const seat = first!;
      if (!seat.leaderFrom && !req.anchor && blockAt(0, seat.pad ?? req.pad ?? pad) === 'free') {
        tried.push(seat.slot);
        delete base.owed;
        place(seat, 'first candidate free');
      } else if (req.redundant) hide('density', 'density gate');
      continue;
    }
    // A leaderAvoidsLabels label still takes a free seat whose leader crosses
    // a label when no other seat is free: a crossing reads, a dropped name does not.
    let crossing: SlotCandidate | undefined;
    for (const i of order) {
      const cand = req.candidates[i]!;
      tried.push(cand.slot);
      if (req.noLeader && cand.leaderFrom) continue;
      // A last-resort seat (a line end past the plot's edge) waits behind the fallback seat.
      if (cand.penalty >= LAST_RESORT_PENALTY && ambiguous.length > 0) continue;
      const block = leaderExceedsLimit(req, cand) ? 'hard' : blockAt(i, cand.pad ?? req.pad ?? pad);
      if (block === 'label' && cand.pad === undefined) contested[i] = true;
      if (block === 'free') {
        if (crossesLabel(leaderFor(cand))) {
          crossing ??= cand;
          continue;
        }
        if (req.anchor && nearerOtherMark(req, cand, occupied, ctx.pointOwnership !== undefined)) {
          // On another series' fill and nearer another mark, a value would read as that series'.
          if (!cand.onFill) ambiguous.push(cand);
          continue;
        }
        if (!yieldsToPeak(cand)) place(settled(cand, cand.pad ?? req.pad ?? pad), tried.length === 1 ? 'first candidate free' : `candidate ${tried.length} free`);
        done = true;
        break;
      }
    }
    if (done) continue;
    if (crossing && req.leaderAvoidsLabels) {
      place(settled(crossing, crossing.pad ?? req.pad ?? pad), 'every free seat draws its leader across a label');
      warnings.push({
        code: 'label-leader-crossing',
        severity: 'warn',
        message: `label '${req.id}': every free seat draws its leader across a label`,
        owner: req.owner,
        suggest: 'widen the chart or shorten the labels',
      });
      continue;
    }
    if (req.anchor && !req.noLeader && ambiguous.length > 0) {
      const box = anchorBox(req.anchor);
      const anchorFor = (rect: Rect) => ({ x: Math.max(box.x, Math.min(rect.x + rect.w / 2, box.x + box.w)), y: Math.max(box.y, Math.min(rect.y + rect.h / 2, box.y + box.h)) });
      const led = ambiguous.find((cand) => anchorLeader(cand.rect, anchorFor(cand.rect)) && !leaderExceedsLimit(req, { ...cand, leaderFrom: anchorFor(cand.rect) }) &&
        !crossesLabel(anchorLeader(cand.rect, anchorFor(cand.rect))));
      if (led) {
        const seat = settled(led, led.pad ?? req.pad ?? pad);
        const leader = anchorLeader(seat.rect, anchorFor(seat.rect)) ?? anchorLeader(led.rect, anchorFor(led.rect))!;
        place(seat, 'nearer another mark: leader from its anchor', leader);
        // The leader's end keeps its gutter clear: a later label touching it would read the leader as its minus sign.
        const [x, y] = leader.d.trim().split(/[\s,A-Za-z]+/).filter(Boolean).slice(-2).map(Number) as [number, number];
        const reach = LEADER_GUTTER_RATIO * led.rect.h;
        const room = { x: x - reach, y: y - reach, w: 2 * reach, h: 2 * reach };
        occupied.claim(room, 'label', req.owner);
        if (moved.includes(req.id)) ownRooms.set(req.id, room);
      }
      else place(settled(ambiguous[0]!, ambiguous[0]!.pad ?? req.pad ?? pad), 'nearer another mark; too close to its anchor for a leader');
      continue;
    }

    // The highlighted value crosses a reference line rather than vanish, and
    // any label crosses a scatter trend line or zero line: the halo is
    // what a label on the page gets where it crosses a line.
    {
      const across = req.candidates.findIndex((cand, i) =>
        !contested[i] && !cand.keepOffLines && !(req.noLeader && cand.leaderFrom) && withinMarkBand(cand) && !cand.insideFill && !leaderExceedsLimit(req, cand) && (!ctx.canvas || rectContains(ctx.canvas, cand.rect, 0)) && !onLeader(cand.rect, req.pad ?? pad) && !crowdsSeriesValue(cand) && !inTickColumn(cand.rect) &&
        !occupied.some(cand.rect, req.pad ?? pad, (o) => !(o.part === 'trendLine' || o.part === 'zeroLine' || (req.protect === true && o.part === 'referenceLine') || (o.kind === 'mark' && isOwnMark(o.owner, req.owner, req.kind, o.part)))) && !crossesLabel(leaderFor(cand))
        && !(req.noLeader && req.anchor && nearerOtherMark(req, cand, occupied, ctx.pointOwnership !== undefined)));
      if (across >= 0) {
        if (yieldsToPeak(req.candidates[across]!)) continue;
        const cand = settled(req.candidates[across]!, req.pad ?? pad);
        const label = finalize(base, req, cand, false, darkInk, lightInk);
        label.halo = true;
        placed.push(label);
        occupied.claim(cand.rect, 'label', req.owner, TOTAL_KINDS.has(req.kind) ? TOTAL_PART : undefined);
        claimLeader(label);
        decisions.push({ labelId: req.id, strategy: 'candidatesOccupied', tried, chose: cand.slot, reason: note(req.protect ? 'highlighted value crosses a reference line' : 'label crosses a trend or zero line') });
        continue;
      }
    }

    // Nothing fits where it stands: the first seat, moved, is the one more try an offset gets.
    if (offset && first && !(req.noLeader && first.leaderFrom)) {
      const seat = movedSeat(first, offset);
      if (moveIsFree(seat, first.pad ?? req.pad ?? pad)) {
        moved.push(req.id);
        place(seat, 'every seat is taken; the moved first seat is free');
        continue;
      }
    }

    // Nothing fits. The invariant always wins — hide, even at density=full
    // and even when the author pinned this label.
    hide('collision', note(collisionReason(req, ownershipLimited)));
  }

  // Every label has its seat now: a moved label's leader that would cross text goes, and the others claim their run.
  for (const id of moved) {
    const label = placed.find((entry) => entry.id === id);
    if (!label?.leader) continue;
    const pieces = splitLeader(label.leader.d);
    if (pieces.some(([a, b]) => occupied.hitsWhich(pieceBox(a, b), 0).some((o) => o.kind === 'label' && !sameRect(o.rect, label.rect) && !(ownRooms.has(id) && sameRect(o.rect, ownRooms.get(id)!)) && segmentHitsRect(a, b, o.rect)))) {
      delete label.leader;
      warnings.push({
        code: 'label-offset-blocked',
        severity: 'warn',
        message: `labelOffsets moves label '${id}' so that its leader would cross text, so the label draws no leader`,
        owner: label.owner,
        suggest: 'Use a smaller or another offset.',
      });
    } else for (const [a, b] of pieces) occupied.claim(pieceBox(a, b), 'label', label.owner);
  }

  if (ctx.seriesUniform) {
    const kinds = new Set(ctx.seriesUniform.kinds);
    const maxShare = ctx.seriesUniform.maxHiddenShare ?? 0.25;
    const groups = new Map<string, PlacedLabel[]>();
    for (const label of placed) {
      const seriesId = label.owner.seriesId;
      // An annotation's own label (a ratio-tier badge) is no value label of the series, so the series rule leaves it alone.
      if (!kinds.has(label.kind) || seriesId === undefined || label.owner.annotationId !== undefined) continue;
      const list = groups.get(seriesId) ?? [];
      list.push(label);
      groups.set(seriesId, list);
    }
    const emphasized = new Set(requests.filter((request) => request.protect).map((request) => request.id));
    for (const [seriesId, labels] of groups) {
      const collided = labels.filter((label) => label.hidden === 'collision');
      if (labels.length < 3 || collided.length === 0 || collided.length / labels.length <= maxShare) continue;
      const dropped = new Set<LintWarning>();
      for (const label of labels) {
        if (!label.hidden && !emphasized.has(label.id)) label.hidden = 'density';
        const trace = hiddenWarningByLabel?.get(label.id);
        if (trace) dropped.add(trace);
      }
      for (let i = warnings.length - 1; i >= 0; i--) if (dropped.has(warnings[i]!)) warnings.splice(i, 1);
      const kept = labels.filter((label) => !label.hidden).map((label) => `'${label.id}'`);
      warnings.push({
        code: 'value-labels-dropped-series',
        severity: 'warn',
        message: `value labels of series '${seriesId}' hidden: ${collided.length} of ${labels.length} could not be placed without overlap, so the series shows ${
          kept.length === 0 ? 'none' : `only its highlighted value${kept.length > 1 ? 's' : ''} (${kept.join(', ')})`} instead of a scatter`,
        owner: { seriesId },
        suggest: 'widen the chart, set labelDensity to "minimal", or read the series from its axis',
      });
    }
  }
  // `order` steers only which label claims a seat first; output keeps the id order, so paint order stays put.
  if (authoredOrder || rowPeaks || again.size) {
    const paintOrder = authoredOrder ? [...requests].sort(labelOrder(pinOf, ctx.focus, false)) : baseOrder;
    const rank = new Map(paintOrder.map((req, i) => [req.id, i]));
    const byRank = (a: Id, b: Id): number => (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
    placed.sort((a, b) => byRank(a.id, b.id));
    decisions.sort((a, b) => byRank(a.labelId, b.labelId));
  }
  // A 45° name claims only a square at its anchor (see rotatedClaimRect), so later labels, such as a callout, could seat on the name.
  // Once every label has its seat, claim the slanted box the text covers.
  for (const label of placed) {
    const req = label.hidden || label.rotate !== -45 ? undefined : requests.find(r => r.id === label.id);
    if (!req) continue;
    const lineH = req.font.size * (req.font.lineHeight ?? 1.2);
    const length = Math.max(...req.lines.map(line => ctx.measure(line, req.font).width));
    const end = { x: label.rect.x + label.rect.w, y: label.rect.y + (lineH * Math.SQRT1_2) / 2 };
    const reach = { x: -length * Math.SQRT1_2, y: length * Math.SQRT1_2 };
    const half = (lineH * Math.SQRT1_2) / 2;
    const polygon = [{ x: end.x - half, y: end.y - half }, { x: end.x + half, y: end.y + half }, { x: end.x + reach.x + half, y: end.y + reach.y + half }, { x: end.x + reach.x - half, y: end.y + reach.y - half }];
    const xs = polygon.map(p => p.x);
    const ys = polygon.map(p => p.y);
    occupied.claim({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }, 'label', label.owner, 'rotatedName', polygon);
  }
  return { placed, decisions, warnings, ...(ownershipLimited.size > 0 ? { ownershipLimited } : {}) };
}


/**
 * A mark belongs to another owner when it names a different series,
 * category, segment or point than the label (a series name: a different
 * series); a mark sharing no key (an axis,
 * an unowned band) belongs to nobody. A total owns only its own stack, so a
 * line point in the same category is another owner's.
 */
function isOtherOwners(mark: OwnerRef, label: OwnerRef, kind: LabelKind, part: string | undefined): boolean {
  // A series name names the whole series, wherever along it the mark is.
  for (const key of kind === 'series' ? (['seriesId'] as const) : (['seriesId', 'categoryId', 'segmentId', 'pointId'] as const)) {
    if (mark[key] !== undefined && label[key] !== undefined && mark[key] !== label[key]) return true;
  }
  return (kind === 'total' || kind === 'grandTotal') && label.seriesId === undefined && label.categoryId !== undefined &&
    mark.seriesId !== undefined && mark.categoryId === label.categoryId && !isColumnPart(part);
}

/** A drawn leader as straight pieces: a line as itself, a cubic in `steps` steps (64 where a leader keeps off labels). */
export function leaderPieces(d: string, steps = 8): [Point, Point][] {
  const n = d.trim().split(/[\s,A-Za-z]+/).filter(Boolean).map(Number);
  if (n.length < 8) return [[{ x: n[0]!, y: n[1]! }, { x: n[2]!, y: n[3]! }]];
  const at = (t: number): Point => {
    const u = 1 - t;
    const [a, b, c, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return { x: a * n[0]! + b * n[2]! + c * n[4]! + e * n[6]!, y: a * n[1]! + b * n[3]! + c * n[5]! + e * n[7]! };
  };
  return Array.from({ length: steps }, (_, i) => [at(i / steps), at((i + 1) / steps)] as [Point, Point]);
}

/** A leader moved with its label. */
export function translateLeaderPath(path: string, dx: number, dy: number): string {
  let coordinateIndex = 0;
  return path.replace(
    /-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi,
    (raw) => String(Number(raw) + (coordinateIndex++ % 2 === 0 ? dx : dy)),
  );
}

/** The box a leader piece runs through, at least a pixel thick. */
function pieceBox(a: Point, b: Point): Rect {
  const x = Math.min(a.x, b.x) - 0.5;
  const y = Math.min(a.y, b.y) - 0.5;
  return { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}

/** The anchor as a box: a point has no size. */
function anchorBox(anchor: NonNullable<LabelRequest['anchor']>): Rect {
  return { x: anchor.x, y: anchor.y, w: anchor.w ?? 0, h: anchor.h ?? 0 };
}

/**
 * Whether another owner's mark sits nearer to this seat than the label's
 * anchor, by more than a pixel. A mark that touches the anchor stands where
 * the label's own mark does (two lines through one point hold one value
 * there), so it rivals no seat. A seat that draws its own leader is never
 * ambiguous: the leader says whose it is.
 */
function nearerOtherMark(req: LabelRequest, cand: SlotCandidate, occupied: OccupiedIndex, ownsPoint = false): boolean {
  if (cand.leaderFrom && leaderFor(cand)) return false;
  const anchor = anchorBox(req.anchor!);
  // A label stacked on its own point's label (a name over its value, which is
  // already tied to the point) is as near its own as that label is.
  const ownLabels = req.owner.seriesId === undefined ? [] : occupied.hitsWhich(cand.rect, 6).filter((o) => o.kind === 'label' &&
    o.owner.seriesId === req.owner.seriesId && o.owner.categoryId === req.owner.categoryId);
  const own = Math.min(boxGap(cand.rect, anchor), ...ownLabels.map((o) => boxGap(cand.rect, o.rect)));
  // '__' owners are furniture claimed under an escape owner (an anomaly flag,
  // range whiskers, stack connectors) that belongs to a mark, not a rival.
  return occupied.some(cand.rect, Math.max(0, own - 1), (o) => o.kind === 'mark' && !o.owner.seriesId?.startsWith('__') &&
    // Point ownership already compares the actual points and category lanes.
    // A box around the same line's connecting stroke is not another value.
    !(ownsPoint && (req.noLeader || req.ownStrokeClear) && req.kind === 'point' && (o.part === undefined || o.part === AREA_FILL_PART) && o.owner.seriesId === req.owner.seriesId) &&
    // The fill a value sits on is its ground, not a rival value.
    !(o.part === AREA_FILL_PART && o.owner.seriesId === cand.onFill?.seriesId) &&
    isOtherOwners(o.owner, req.owner, req.kind, o.part) && boxGap(o.rect, anchor) > 1.5 && boxGap(cand.rect, o.rect) + 1 < own);
}

function collisionReason(req: LabelRequest, ownershipLimited: ReadonlySet<Id>): string {
  return req.candidates.length === 0 && ownershipLimited.has(req.id)
    ? "no seat reads as its own point's value"
    : `all ${req.candidates.length} candidates collide${req.maxLeaderLength === undefined ? '' : ' or exceed the leader limit'}`;
}

/**
 * Numeric labels tied to a mark stay in its plot band. Furniture has
 * other kinds; endpoint planners can explicitly offer gutter seats.
 */
function isMarkValue(req: LabelRequest): boolean {
  return ['point', 'segment', 'total', 'grandTotal'].includes(req.kind)
    && req.role !== 'category' && req.owner.annotationId === undefined && req.markAnchored !== false
    && (req.markAnchored === true || req.anchor !== undefined || req.candidates.some(c => /^(above|below|inside|outsideTop|outsideBottom)/.test(c.slot)));
}

function sideOf(slot: string): 'up' | 'down' | 'side' | undefined {
  return /^(above|outsideTop)/.test(slot) ? 'up' : /^(below|outsideBottom)/.test(slot) ? 'down'
    : /^(outside(Right|Left|End|High|Low)|right(?!Of)|left(?!Of))/.test(slot) ? 'side' : undefined;
}

/** The natural seat of each direction: the first one that is not shifted. */
function naturalSeats(req: LabelRequest): Map<string, SlotCandidate> {
  const naturals = new Map<string, SlotCandidate>();
  for (const c of req.candidates) {
    const side = sideOf(c.slot);
    if (side && !/Shifted|Step/.test(c.slot) && !naturals.has(side)) naturals.set(side, c);
  }
  return naturals;
}

/** The gap every natural seat over or under a mark keeps from it. */
const NATURAL_SEAT_GAP = 4;

/**
 * A mark's value lifted off its mark, over or under it, past its natural seat
 * (a shifted or lifted seat) gets a vertical leader from the mark, so it never
 * floats free of the column it values. The leader is drawn only where the run
 * is longer than a stub, and it may cross no label. Where another owner's mark
 * stands in the run (a line point, a reference tick), the seat keeps no leader
 * and its one-step limit, as the mark between reads as the step. A line point
 * keeps the ownership rule (withOwnedSeats) instead.
 */
function withLiftLeaders(req: LabelRequest, ownedPoint: boolean, runClear: (from: Point, to: number) => boolean): LabelRequest {
  if (ownedPoint || req.noLeader || !isMarkValue(req)) return req;
  const naturals = naturalSeats(req);
  let changed = false;
  const candidates = req.candidates.map((cand) => {
    const side = sideOf(cand.slot);
    const natural = side === 'up' || side === 'down' ? naturals.get(side) : undefined;
    if (!natural || natural === cand || cand.leaderFrom || cand.insideFill !== undefined) return cand;
    const up = side === 'up';
    const from = { x: natural.rect.x + natural.rect.w / 2, y: up ? natural.rect.y + natural.rect.h + NATURAL_SEAT_GAP : natural.rect.y - NATURAL_SEAT_GAP };
    if ((up ? cand.rect.y >= natural.rect.y : cand.rect.y <= natural.rect.y) || !runClear(from, up ? cand.rect.y + cand.rect.h : cand.rect.y)) return cand;
    changed = true;
    const { onFill: _onFill, ...base } = cand;
    return { ...base, leaderFrom: from, leaderVertical: true };
  });
  return changed ? { ...req, candidates, ...(req.leaderClear ? {} : { leaderClear: true }) } : req;
}

/** Whether no other owner's mark stands in the run of a vertical leader. */
const leaderRunClear = (occupied: OccupiedIndex, req: LabelRequest, from: Point, to: number): boolean =>
  !occupied.some({ x: from.x - 0.5, y: Math.min(from.y, to) + 0.5, w: 1, h: Math.max(0, Math.abs(to - from.y) - 1) }, 0,
    o => o.kind === 'mark' && !isOwnMark(o.owner, req.owner, req.kind, o.part));

/** Whether the leader of a seat over its mark crosses no other mark and keeps two pixels of air to the numbers beside it, and on request to the arrows and brackets of annotations. */
export const lateSeatClear = (occupied: OccupiedIndex, req: LabelRequest, { leaderFrom: from, rect }: SlotCandidate, offAnnotations = false): boolean =>
  leaderRunClear(occupied, req, from!, rect.y + rect.h)
  && !occupied.some({ x: from!.x - 2.5, y: rect.y + rect.h, w: 5, h: from!.y - rect.y - rect.h }, 0,
    o => o.kind === 'label' || (offAnnotations && o.kind === 'annotation' && !isValueLine(o)));

const isConnector = (claim: OccupiedClaim): boolean => claim.kind === 'mark' && claim.part === 'connector';
/** A claim of a value line: the annotation rule of an average, a target or a benchmark. */
const isValueLine = (claim: OccupiedClaim): boolean => claim.kind === 'annotation' && claim.part === 'referenceLine';

/** Penalty a seat with an added leader takes over the seats that read as their point's without one. */
const LED_PENALTY = 100;
/** A rule claim an overRules seat may cross; the rule breaks around the label, so the label needs no halo. */
export const CROSSABLE_RULE_PART = 'crossableRule';
/**
 * Penalty of a seat a chart offers only after every other (a line end past the plot's edge):
 * ownership keeps it behind the led seats too.
 */
export const LAST_RESORT_PENALTY = 200;

/**
 * Value ownership (./ownership.ts). Seats that read as the point's own keep
 * their order, and so does an authored pin. A seat that does not comes after
 * all of them as the same seat on a short leader from its point, when that
 * leader can be drawn and passes no other point; otherwise it is dropped. A
 * seat whose own leader passes another point is dropped. A request whose
 * seats all read as its own is returned unchanged, so its placement stays
 * byte-identical.
 */
function withOwnedSeats(requests: LabelRequest[], model: PointOwnership, pinOf: (request: LabelRequest) => SlotId | undefined): LabelRequest[] {
  return requests.map((req) => {
    if (req.kind !== 'point' || req.owner.annotationId !== undefined || req.rotate !== undefined) return req;
    const pin = pinOf(req);
    // The redundancy gate drops it before any seat is tried (a pin over a density drop still seats).
    if (req.redundant && !(req.suppressedAs === 'density' && !req.owed && pin !== undefined)) return req;
    const own = model.pointOf(req.owner.seriesId, req.owner.categoryId);
    if (!own) return req;
    const kept: SlotCandidate[] = [];
    const led: SlotCandidate[] = [];
    let changed = false;
    for (const cand of req.candidates) {
      // A seat inside a fill reads by that fill, not by distance. An authored pin keeps its seat.
      if (cand.insideFill !== undefined || cand.slot === pin) {
        kept.push(cand);
        continue;
      }
      const leader = cand.leaderFrom ? leaderFor(cand) : undefined;
      if (leader ? leaderReadsAsOwn(leader.d, own, model) && !besideOtherPoint(cand.rect, own, model, req.font.size) : readsAsOwnPoint(cand.rect, own, model, req.font.size)) {
        kept.push(cand);
        continue;
      }
      changed = true;
      if (leader || req.noLeader) continue;
      const spans = cand.rect.x <= own.x && own.x <= cand.rect.x + cand.rect.w;
      const from = spans ? { x: own.x, y: own.y } : { x: own.x + (cand.rect.x + cand.rect.w / 2 < own.x ? -LED_FROM_R : LED_FROM_R), y: own.y };
      // A led value stays off other fills: it reads by its leader, not beside its point.
      const { onFill: _onFill, ...base } = cand;
      const withLeader: SlotCandidate = { ...base, slot: `${cand.slot}Led`, leaderFrom: from, leaderVertical: true, penalty: cand.penalty + LED_PENALTY };
      const drawn = leaderFor(withLeader);
      if (drawn && leaderReadsAsOwn(drawn.d, own, model) && !besideOtherPoint(cand.rect, own, model, req.font.size)) led.push(withLeader);
    }
    // A leader this rule adds crosses no label, and no later label sits on it.
    const last = (cand: SlotCandidate) => cand.penalty >= LAST_RESORT_PENALTY;
    return changed ? { ...req, candidates: [...kept.filter((cand) => !last(cand)), ...led, ...kept.filter(last)], ...(led.length > 0 && !req.leaderClear ? { leaderClear: true } : {}) } : req;
  });
}

/** The point of `rect` nearest `other`: the middle of their overlap on an axis they share, else the near edge. */
function nearestPointOf(rect: Rect, other: Rect): Point {
  const nearest = (low: number, size: number, otherLow: number, otherSize: number): number => {
    const from = Math.max(low, otherLow);
    const to = Math.min(low + size, otherLow + otherSize);
    return from <= to ? (from + to) / 2 : otherLow > low ? low + size : low;
  };
  return { x: nearest(rect.x, rect.w, other.x, other.w), y: nearest(rect.y, rect.h, other.y, other.h) };
}

/** The shortest authored move that draws a leader back to the mark: about one text line. */
const MOVED_LEADER_MIN = 12;
/** Value labels whose leader, after a move, runs from their own bar. */
const MOVED_VALUE_KINDS = new Set<LabelKind>(['point', 'segment', 'total', 'grandTotal']);
/** How far from its seat a value's own bar may lie. */
const OWN_BAR_REACH = 8;
/** The air a value moved inside its bar keeps from the bar's edges. */
const INSIDE_PAD = 4;
/** A moved value's leader at least this steep (rise over run) reads as a pointer, not as a minus sign beside the number. */
const MOVED_LEADER_MIN_SLOPE = 0.5;

/**
 * A moved value's leader: straight from the nearest point of its own bar to the middle of the label's
 * bottom edge (top edge when the label sits lower than the bar's middle), so it never meets the side
 * of the number, where it would read as a minus sign. 'over': the label still stands over or under its
 * bar and needs no leader. 'beside': the run would be nearly level or too short, so the value would
 * read as a neighbour's and the move is not made.
 */
function movedValueRun(bar: Rect, rect: Rect): { from: Point; to: Point } | 'over' | 'beside' {
  const gutter = LEADER_GUTTER_RATIO * rect.h;
  const above = rect.y + rect.h / 2 < bar.y + bar.h / 2;
  const to = { x: rect.x + rect.w / 2, y: above ? rect.y + rect.h + gutter : rect.y - gutter };
  const from = { x: Math.min(Math.max(to.x, bar.x), bar.x + bar.w), y: Math.min(Math.max(to.y, bar.y), bar.y + bar.h) };
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  if (dy >= MOVED_LEADER_MIN_SLOPE * dx && Math.hypot(dx, dy) >= LEADER_MIN_DRAWN_RATIO * rect.h) return { from, to };
  return dx === 0 && dy < rect.h ? 'over' : 'beside';
}

/** The warning for a move that is not made, in plain words: what is in the way, and what to do. */
function offsetBlockedWarning(req: LabelRequest, seat: SlotCandidate & { besideBar?: true }, occupied: OccupiedIndex, padding: number, selfAnn: string | undefined, ctx: SolveCtx): LintWarning {
  const leave = 'so the label stays where the chart placed it';
  let what: string;
  let suggest = 'Use a smaller or another offset, or give the chart more room.';
  if (ctx.canvas && !rectContains(ctx.canvas, seat.rect, 0) || ctx.plot && !rectsOverlap(ctx.plot, seat.rect, 0)) {
    what = `would move label '${req.id}' off the chart`;
    suggest = 'Use a smaller offset.';
  } else if (seat.besideBar) {
    what = `would set value '${req.id}' beside its bar, where it reads as a neighbour's value`;
    suggest = 'Move it further up or down, so its leader can reach its bar.';
  } else {
    const hits = occupied.hitsWhich(seat.rect, padding).filter((o) => !(o.kind === 'annotation' && selfAnn && o.owner.annotationId === selfAnn && (o.part === 'bracketLabel' || !rectsOverlap(o.rect, seat.rect, 0)))
      && !(o.kind === 'mark' && isOwnMark(o.owner, req.owner, req.kind, o.part)));
    const other = [...(ctx.naturalSeats ?? [])].find(([id, rect]) => id !== req.id && rectsOverlap(rect, seat.rect, padding))?.[0];
    what = `would move label '${req.id}' onto ${plainBlockers(hits, other)}`;
  }
  return { code: 'label-offset-blocked', severity: 'warn', message: `labelOffsets ${what}, ${leave}`, owner: req.owner, suggest };
}

/** What a moved label would land on, in plain words. */
function plainBlockers(hits: OccupiedRect[], otherLabel: Id | undefined): string {
  const parts: string[] = [];
  const add = (text: string): void => {
    if (!parts.includes(text)) parts.push(text);
  };
  for (const o of hits) {
    const of = Object.keys(o.owner).length > 0 ? ` of ${formatOwner(o.owner)}` : '';
    if (o.kind === 'label') add(`the label${of}`);
    else if (o.kind === 'mark') add(`the mark${of}`);
    else if (o.kind === 'annotation') add(`the annotation${o.owner.annotationId ? ` '${o.owner.annotationId}'` : ''}`);
    else if (o.kind === 'axis') add('the axis labels');
    else if (o.kind === 'legend') add('the legend');
    else if (o.kind === 'frame') add('the title or the notes');
    else add(`the ${o.kind}${of}`);
  }
  if (otherLabel !== undefined) add(`the place of label '${otherLabel}'`);
  return parts.length > 0 ? parts.join('; ') : 'the space around another label';
}

/** Where a moved seat's leader starts with no anchor: the old seat's edge on the far side from the move, next to its mark. */
function movedLeaderStart(seat: Rect, move: LabelOffset): Point {
  const edge = (low: number, size: number, by = 0): number => (by > 0 ? low : by < 0 ? low + size : low + size / 2);
  return { x: edge(seat.x, seat.w, move.x), y: edge(seat.y, seat.h, move.y) };
}

/** A side leader starts at the marker's edge, as a line end's does. */
const LED_FROM_R = 3;

/** Why a candidate rect is unusable — see blockAt(). */
type Block = 'free' | 'label' | 'hard';

/** Human-readable list of what actually sits in a refused pin's slot. */
function describeBlockers(hits: OccupiedRect[], req: LabelRequest, selfAnn: string | undefined, none = 'the canvas edge'): string {
  const parts: string[] = [];
  for (const o of hits) {
    if (o.kind === 'annotation' && selfAnn && o.owner.annotationId === selfAnn) continue;
    if (o.kind === 'mark' && isOwnMark(o.owner, req.owner, req.kind, o.part)) continue;
    const label = `${o.kind}${o.part ? ` '${o.part}'` : ''} of ${formatOwner(o.owner)}`;
    if (!parts.includes(label)) parts.push(label);
  }
  return parts.length > 0 ? parts.join('; ') : none;
}

export function sameOwner(a: OwnerRef, b: OwnerRef): boolean {
  return (['seriesId', 'categoryId', 'segmentId', 'pointId', 'annotationId'] as const).every((key) => a[key] === b[key]);
}

function formatOwner(owner: OwnerRef): string {
  let text = '';
  for (const key of ['seriesId', 'categoryId', 'segmentId', 'pointId', 'valueLineId', 'annotationId'] as const) {
    if (owner[key] !== undefined) text += (text ? ', ' : '') + key + "='" + owner[key] + "'";
  }
  return text || 'unowned';
}

/**
 * A mark is "own" when every identity key it declares matches the label's
 * owner, and they share at least one defined key. A bar mark {categoryId}
 * owns segment labels {categoryId, segmentId}; a neighbor's mark does not.
 *
 * Totals own their whole stack: a total/grandTotal label owned only by a
 * category may sit inside that category's STACK marks (part 'segment'/'bar'
 * — the segments carry seriesIds the total deliberately doesn't have).
 * Marks of other parts (a line crossing the category) still block.
 *
 * Exported because this is the ONE authority on "may this label legally sit on
 * that mark?". The invariant suite asks the same question of this function,
 * so the guard fails wherever the solver would.
 */
/** Column marks a haloed `overColumns` slot may sit on. */
export function isColumnPart(part: string | undefined): boolean {
  return part === 'segment' || part === 'bar';
}

export function isOwnMark(mark: OwnerRef, label: OwnerRef, kind?: LabelKind, part?: string): boolean {
  if (
    (kind === 'total' || kind === 'grandTotal') &&
    label.categoryId !== undefined &&
    label.seriesId === undefined &&
    mark.categoryId === label.categoryId &&
    (part === 'segment' || part === 'bar')
  ) {
    return true;
  }
  const keys: (keyof OwnerRef)[] = ['seriesId', 'categoryId', 'segmentId', 'pointId'];
  let shared = 0;
  for (const k of keys) {
    if (mark[k] !== undefined) {
      if (label[k] === undefined || label[k] !== mark[k]) return false;
      shared++;
    }
  }
  return shared > 0;
}

/**
 * A LEADER THAT TOUCHES A NUMERAL IS A MINUS SIGN.
 *
 * A leader that ends at `cand.rect.x`, on the label's own edge, at
 * `rect.y + rect.h / 2` — the label's vertical centre — has the position AND
 * the height of a minus glyph: a horizontal 6-unit rule ending at gap 0.00
 * from a "7%", inside a 0-100% composition where a negative share is
 * impossible. A reader does not see a leader there. A reader sees minus
 * seven percent.
 *
 * Two rules, and the second is the one that matters:
 *
 * GUTTER. The terminus pulls back by a fraction of the label's own box height,
 * so it scales with type size instead of being a constant that is right at one
 * size and wrong at every other. The fraction is set above a hyphen's advance
 * width (~0.33 em in the humanist sans faces this ships with, ~0.24 of the
 * 1.35x line box) with margin, so the gap can never be read as a glyph.
 *
 * OMIT THE STUB. Applying the gutter to a short leader leaves a 0.6-unit
 * fragment, which is worse than either extreme. So below a minimum drawn
 * length the leader is not drawn at all — and that is the correct answer
 * independently of this defect: a six-unit rule between a mark and the label
 * touching it carries no information. Adjacency already says what the leader
 * was there to say. This is not a suppression that owes a trace: the
 * label is still placed, still visible, still bound to its mark by the
 * occupied index. Only a decoration is gone.
 */
const LEADER_GUTTER_RATIO = 0.4;
const LEADER_MIN_DRAWN_RATIO = 0.6;

/**
 * The gutter-adjusted point a leader stops at. EXPORTED because funnel's
 * re-routing pass re-derived the same terminus by hand
 * (`{ x: rect.x, y: rect.y + rect.h / 2 }`) and therefore kept the defect after
 * the solver was fixed — stale candidate positions still caused this failure:
 * one formula, two implementations, one of them undeclared. Import this; do not
 * write the arithmetic again.
 */
export function leaderTerminus(
  rect: { x: number; y: number; w: number; h: number },
  from: { x: number; y: number },
  lineHeight = rect.h,
): { x: number; y: number } {
  const gutter = LEADER_GUTTER_RATIO * lineHeight;
  const approachesFromLeft = from.x <= rect.x;
  const edgeX = approachesFromLeft ? rect.x : rect.x + rect.w;
  return {
    x: approachesFromLeft ? edgeX - gutter : edgeX + gutter,
    y: rect.y + rect.h / 2,
  };
}

/** The S-curve stays inside its control polygon, whose length is |dx| + |dy|. */
function leaderExceedsLimit(req: LabelRequest, cand: SlotCandidate): boolean {
  if (req.maxLeaderLength === undefined) return false;
  if (cand.leaderLengthBound !== undefined) return cand.leaderLengthBound > req.maxLeaderLength;
  if (!cand.leaderFrom || !leaderFor(cand)) return false;
  const { rect, leaderFrom: from } = cand;
  // A vertical leader (the anchor under the label's span) runs to the near edge.
  if (from.x > rect.x && from.x < rect.x + rect.w) return Math.max(rect.y - from.y, from.y - rect.y - rect.h) > req.maxLeaderLength;
  const end = leaderTerminus(cand.rect, cand.leaderFrom, leaderHeightOf(cand));
  const dx = Math.abs(end.x - cand.leaderFrom.x);
  const dy = Math.abs(end.y - cand.leaderFrom.y);
  const length = dx <= 8 || dy <= 8 ? Math.hypot(dx, dy) : dx + dy;
  return length > req.maxLeaderLength;
}

/**
 * The leader of a candidate. A wrapped seat that would draw no leader at its full height gets a second try at one
 * text line: a run is a stub next to one line, not next to four.
 */
export function leaderFor(cand: SlotCandidate): { d: string; curved: boolean } | undefined {
  const full = leaderAt(cand, cand.rect.h);
  return full ?? (cand.leaderLineHeight === undefined ? undefined : leaderAt(cand, cand.leaderLineHeight));
}

/** The height the candidate's leader is measured at: its full height, or one line when only that draws a leader. */
export function leaderHeightOf(cand: SlotCandidate): number {
  return cand.leaderLineHeight !== undefined && !leaderAt(cand, cand.rect.h) ? cand.leaderLineHeight : cand.rect.h;
}

function leaderAt(cand: SlotCandidate, lineHeight: number): { d: string; curved: boolean } | undefined {
  const from = cand.leaderFrom;
  if (!from) return undefined;
  if (cand.leaderTo) return { d: leaderPath(from, cand.leaderTo, Infinity), curved: false };
  const toEdge = sideLeaderEnd(cand.rect, from, lineHeight);
  if (toEdge === null) return cand.leaderVertical ? verticalLeader(cand.rect, from, cand.leaderLineHeight) : undefined;
  if (!toEdge) return undefined;
  const d = leaderPath(from, toEdge);
  return { d, curved: d.includes('C') };
}

/** A side leader's end, null if it points back across its anchor, undefined if too short. */
export function sideLeaderEnd(rect: Rect, from: Point, lineHeight = rect.h): Point | null | undefined {
  const minimum = LEADER_MIN_DRAWN_RATIO * lineHeight;
  const approachesFromLeft = from.x <= rect.x;
  const toEdge = leaderTerminus(rect, from, lineHeight);

  const dx = toEdge.x - from.x;
  const dy = toEdge.y - from.y;
  // The gutter can overshoot the anchor entirely on a short run; Math.hypot
  // catches that as well as the plain stub, because an inverted leader points
  // away from its own label.
  if (approachesFromLeft ? dx <= 0 : dx >= 0) return null;
  if (Math.hypot(dx, dy) < minimum) return undefined;

  return toEdge;
}

/** The leader a seat drawn from `from` takes, as the solver draws it (a seat handed to another label keeps one rule). */
export function seatLeader(rect: Rect, from: Point): PlacedLabel['leader'] {
  return leaderFor({ slot: 'seat', rect, penalty: 0, leaderFrom: from });
}

/**
 * An anchor under the label's own span (a value lifted straight over its
 * point, a callout above its slice) takes a leader from above or below, where
 * a side leader would double back. None when the run is a stub.
 */
function verticalLeader(rect: Rect, from: { x: number; y: number }, lineHeight = rect.h): PlacedLabel['leader'] {
  if (from.x < rect.x || from.x > rect.x + rect.w) return undefined;
  const gutter = LEADER_GUTTER_RATIO * lineHeight;
  const y = from.y > rect.y + rect.h ? rect.y + rect.h + gutter : from.y < rect.y ? rect.y - gutter : from.y;
  return Math.abs(y - from.y) < LEADER_MIN_DRAWN_RATIO * lineHeight ? undefined : { d: leaderPath(from, { x: from.x, y }), curved: false };
}

/** The leader from an anchor: from the side, or from above or below when the anchor lies under the label. */
function anchorLeader(rect: Rect, anchor: { x: number; y: number }): PlacedLabel['leader'] {
  return leaderFor({ slot: 'anchor', rect, penalty: 0, leaderFrom: anchor, leaderVertical: true });
}

function finalize(
  base: Omit<PlacedLabel, 'rect' | 'slot' | 'ink'>,
  _req: LabelRequest,
  cand: SlotCandidate,
  pinned: boolean,
  darkInk: string,
  lightInk: string,
): PlacedLabel {
  const fill = cand.insideFill ?? cand.onFill?.fill;
  const paint = cand.insidePaint ?? cand.onFill?.paint;
  const pattern = cand.insidePattern ?? cand.onFill?.pattern;
  const label: PlacedLabel = {
    ...base,
    ...(cand.lines ? { lines: cand.lines } : {}),
    ...(cand.swatch ? { swatch: cand.swatch } : {}),
    pinned,
    rect: cand.rect,
    slot: cand.slot,
    ...(_req.rotate ? { rotate: _req.rotate } : {}),
    // Halos and backing boxes use the page colour, so both need page ink.
    // Ordinary inside text chooses its ink against the mark itself.
    ink: { token: fill && !cand.needsBacking && pickInk(fill, darkInk, lightInk) === lightInk
      ? 'inkInverse' : 'ink' },
  };
  if (fill && paint && !cand.needsBacking && 'token' in label.ink) {
    label.ink = {
      ...label.ink,
      theme: {
        kind: 'contrast-ink',
        fill: paint,
        ...(pattern ? { pattern } : {}),
        ...(cand.insideMatrix ? { matrix: cand.insideMatrix } : {}),
      },
    };
  }
  // A label that needs contrast help gets a halo (paint-order stroke in the
  // page colour), not an opaque box: the mark stays visible through it and
  // the label reads as text, not as a sticker.
  if (cand.needsBacking) {
    if (cand.contrast === 'box') label.backing = inflate(cand.rect, 2);
    else label.halo = true;
  }
  if (cand.leaderFrom) {
    const leader = leaderFor(cand);
    if (leader) label.leader = leader;
  }
  return label;
}
