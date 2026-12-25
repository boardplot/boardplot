import { a11yDescription } from '../../a11yDescription';
import { withLeaderPathNumbers } from '../../svgPath';
import { chartString } from '../../strings/scatter';
import type { Theme } from '../../types/theme';
import { structureCount } from '../../structureCounts';
/**
 * Scatter / bubble — position-encoded points over two value
 * axes (both shown by default), optional bubble sizing (∝ area default,
 * ∝ diameter option), group color/marker schemes, and the spiral point
 * labeler: 8 offset directions × 2 rings with leader
 * lines on the outer ring, auto-off above `maxPointLabels` points.
 * Smaller bubbles draw LAST so they stay clickable in front.
 *
 * `layoutScatter` runs five phases, each a function from typed
 * structs to one new struct:
 *   1. domain and scales: `resolveScatterDomain` (domain.ts, quadrants.ts),
 *      then `solveScatterFrame` and `scatterPlotArea` (plot.ts);
 *   2. mark geometry: `layoutScatterMarks` (marks.ts, zones.ts);
 *   3. label planning: `planScatterLabels` (labels.ts), then `solveLabels`;
 *   4. annotations: `runAnnotatePass`;
 *   5. geometry assembly: `assembleScatterGeometry`.
 * Phases 1 to 3 never touch the run's OccupiedIndex. The frame and the marks
 * claim into fresh indexes of their own; this function commits their
 * snapshots in order, so the solver and the annotation pass read an index
 * that no earlier phase can still change. The one thing every phase shares is
 * the warnings log, and a phase only appends to it.
 */

import type { AnchorResolution, AnnotatePassResult } from '../../annotate';
import { emptyAnnotatePass, runAnnotatePass, spliceAnnotationNodes } from '../../annotatePass';
import { type FrameResult, type LegendItemInput } from '../../frame';
import { staticFrame, storyFrameFit } from '../../footer';
import { currentSmallValues, formatScopeKey, withSmallValues } from '../../formatPrecision';
import { deferLayout, requestMemo } from '../../layoutPlan';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { atHardMinimum, sameContent } from '../../sizing';
import { layoutStepKey, spaceTokens, emphasisWeight, strokeToken, dashToken } from '../../theme';
import { LATE_SEAT, type LateSeated } from '../../label/lateSeat';
import { labelsToNodes } from '../../label/emit';
import { createOccupiedIndex, type OccupiedClaim, type OccupiedIndex } from '../../label/occupied';
import { PRIORITY, leaderPieces, solveLabels, type LabelRequest, type SlotCandidate, type SolveCtx, type SolveResult } from '../../label/solver';
import { resolveSize } from '../../normalize/shared';
import { defaultMeasurer, isCachedTextMeasurer } from '../../text';
import { defaultAnnotationId, type AnchorRef, type Annotation } from '../../types/annotations';
import { rectsOverlap, type Rect } from '../../geometry';
import type { Id } from '../../types/cell';
import type { ScatterData } from '../../types/data';
import type { Geometry, LintWarning, Paint, PlacedLabel, SceneNode } from '../../types/scene';
import { pointCountText } from '../clamp';
import { inView, resolveScatterDomain, resolveScatterEnv } from './domain';
import { NAME_GAP, misplacedBubbleNames, planScatterLabels, scatterSolveCtx } from './labels';
import type { NameMark } from '../../label/ownership';
import { DENSE_POINTS, layoutScatterMarks, quadrantBoxRect, sizeMarkerOf, type ScatterMarkGeometry } from './marks';
import { plotSizeKey, sizeKeyForm, sizeKeyTitleExceedsPlot, sizeKeyItems, type PlotSizeKey } from './sizeKey';
import { QUADRANT_BOXES, quadrantBoxName, type ScatterDerived, type ScatterDomain, type ScatterEnv, type ScatterPaints, type ScatterMarks, type ScatterPlotArea } from './model';
import { type ScatterFrameMeasurements, scatterDotRadius, scatterPaints, scatterPlotArea, solveScatterFrame } from './plot';
import { gridZones, zoneKeyItems } from './zones';
import type { ScatterStrategyOptions } from './types';
import { caveatsShown, disclosureNote, disclosuresShown, withEngineNotes } from '../../notes';
import { withUnprintedClaims } from '../../claims/ids';
import { omittedKey } from '../../seriesIdentity';
import { maxOf, pushAll } from '../../arrays';
import { ruleFormatter } from '../../ruleFormatter';

export { type ScatterDerived, type ScatterMarks } from './model';

/**
 * Callouts that print as a bold second line under their point's name
 * ("TransArc" over "Divestment candidate"). A
 * plain callout (no headline, arrow, glyph or live value) on a
 * drawn, named point. The rest keep their annotation, with an explicit id so
 * their ids stay as authored.
 */
function nameCallouts(env: ScatterEnv, domain: ScatterDomain, geometry: ScatterMarkGeometry): { callouts: Map<Id, string>; annotations: Annotation[] } {
  const callouts = new Map<Id, string>();
  const { options } = env;
  if (options.labels === false || options.labels?.point === false) return { callouts, annotations: domain.annotations };
  const named = new Set(geometry.placed.filter((e) => !!e.p.label).map((e) => e.p.id));
  const annotations = domain.annotations.flatMap((ann, index) => {
    if (ann.kind === 'callout' && !ann.headline && !ann.arrow && !ann.icon && !ann.status && ann.text && !ann.text.includes('${')) {
      const at = typeof ann.at === 'string' ? ann.at : 'pointId' in ann.at ? ann.at.pointId : undefined;
      if (at !== undefined && named.has(at) && !callouts.has(at)) {
        callouts.set(at, ann.text);
        return [];
      }
    }
    return [{ ...ann, id: defaultAnnotationId(ann, index) } as Annotation];
  });
  return callouts.size ? { callouts, annotations } : { callouts, annotations: domain.annotations };
}

/** Phase 4: annotations. A bare id resolves to a pointId on scatter. */
function annotateScatter(
  env: ScatterEnv,
  domain: ScatterDomain,
  area: ScatterPlotArea,
  geometry: ScatterMarkGeometry,
  occupied: OccupiedIndex,
  solveCtx: SolveCtx,
): AnnotatePassResult {
  const ptById = new Map(geometry.placed.map((e) => [e.p.id, e] as const));
  const resolveAnchor = (ref: AnchorRef): AnchorResolution | null => {
    const norm = typeof ref === 'string' ? { pointId: ref } : ref;
    if (!('pointId' in norm)) return null;
    const e = ptById.get(norm.pointId);
    if (!e) return null;
    // anchor at the top of the mark so callout leaders never start under it;
    // a callout rings the whole bubble and leads from its edge
    return { x: e.cx, y: e.cy - e.r - 1, value: e.p.y, owner: { pointId: e.p.id },
      markBox: { x: e.cx - e.r, y: e.cy - e.r, w: 2 * e.r, h: 2 * e.r } };
  };
  return runAnnotatePass({
    target: env.options.target,
    annotations: domain.annotations,
    resolve: resolveAnchor,
    occupied,
    plot: area.plot,
    theme: env.theme,
    measure: env.measure,
    format: env.options.axisFormat?.y ?? env.options.format,
    locale: env.options.locale?.language,
    levelSpec: env.axisSpec.y,
    strings: env.options.strings,
    valueLinePercentLevels: env.options.unit === '%' || domain.pts.length > 0 && domain.pts.every(point => point.yIsPct),
    solveCtx,
    yScale: area.y,
    meanValue: domain.meanY,
    calloutLeaderClear: true,
  });
}

/**
 * Quadrant captions leave the solver in the default ink; they are region
 * furniture, so they carry the muted ink the rest of the repo's furniture uses.
 * Done here rather than in the solver because ink is the solver's contrast
 * decision for INSIDE placements, and a caption has no fill under it.
 */
function scatterLabels(
  theme: Theme,
  area: ScatterPlotArea,
  solved: SolveResult,
  annotated: AnnotatePassResult,
  /** Label ids set bold: the highlighted dots' names. */
  boldIds: ReadonlySet<Id> = new Set(),
): { labels: PlacedLabel[]; nodes: SceneNode[] } {
  const { fonts } = area;
  const isQuadrantCaption = (id: Id): boolean => String(id).startsWith('quadrant:caption:');
  const isZoneLabel = (id: Id): boolean => String(id).startsWith('zone:');
  const isZoneBandLabel = (id: Id): boolean =>
    String(id).startsWith('zone:x-band:') || String(id).startsWith('zone:y-band:');
  const labels: PlacedLabel[] = [
    ...solved.placed.map((l) =>
      isQuadrantCaption(l.id) || isZoneLabel(l.id)
        ? { ...l, ink: { token: 'inkMuted' } as Paint }
        : l,
    ),
    ...annotated.labels,
  ];
  const nodes = labelsToNodes(theme, labels, (l) =>
    isQuadrantCaption(l.id)
      ? fonts.caption
      : isZoneBandLabel(l.id)
        ? fonts.tick
        : isZoneLabel(l.id)
          ? fonts.caption
      : l.kind === 'annotation' || l.kind === 'valueLine' || boldIds.has(l.id) || l.headLines !== undefined
        ? { ...fonts.label, weight: emphasisWeight(theme) }
        : fonts.label,
  );
  return { labels, nodes };
}

/** Phase 5: the scene in paint order, the derived record and the accessible description. */
function assembleScatterGeometry(input: {
  env: ScatterEnv;
  domain: ScatterDomain;
  frame: FrameResult;
  area: ScatterPlotArea;
  geometry: ScatterMarkGeometry;
  solved: SolveResult;
  annotated: AnnotatePassResult;
  occupied: OccupiedIndex;
  warnings: LintWarning[];
}): Geometry<ScatterMarks, ScatterDerived> {
  const { env, domain, frame, geometry, solved, annotated } = input;
  const { bubbleMode, pts, xMin, xMax, yMin, yMax, sizeMax, clamp, dropped } = domain;
  const quadrants = domain.quadrants.derived;
  const zonesDerived = geometry.zones.derived;
  // A highlighted bubble's name is bold on a strategy grid; elsewhere a bubble keeps its ring alone.
  const boldIds = new Set<Id>(bubbleMode && !gridZones(env.options) ? [] : pts.filter((p) => env.highlights.has(p.id) || (p.group !== undefined && env.highlights.has(p.group))).map((p) => `point:${p.id}`));
  const emitted = scatterLabels(input.env.theme, input.area, solved, annotated, boldIds);
  const typeName = chartString(env.options, bubbleMode ? 'bubbleName' : 'scatterName');

  const scene = [...frame.nodes, ...geometry.nodes];
  spliceAnnotationNodes(scene, annotated.nodes);
  pushAll(scene, emitted.nodes);
  return {
    type: 'scatter',
    size: env.size,
    plot: input.area.plot,
    scene,
    labels: emitted.labels,
    axes: geometry.axes,
    annotations: annotated.placed,
    legend: frame.legend,
    frame: frame.frame,
    marks: geometry.marks,
    derived: {
      xExtent: [xMin, xMax],
      yExtent: [yMin, yMax],
      ...(sizeMax !== undefined ? { sizeMax } : {}),
      ...(quadrants ? { quadrants } : {}),
      ...(geometry.cutTicks.x || geometry.cutTicks.y ? { cutTickNodeIds: geometry.cutTicks } : {}),
      ...(zonesDerived ? { zones: zonesDerived } : {}),
      ...(clamp && clamp.records.length > 0 ? { clipped: clamp.records } : {}),
      ...(dropped ? { dropped } : {}),
      ...(domain.trends.length > 0 ? { trends: domain.trends } : {}),
      ...(domain.frontier ? { frontier: domain.frontier } : {}),
    },
    a11y: a11yDescription(env.options, [`${typeName} chart`, `${typeName}diagramm`], [structureCount('points', pts.length, undefined, env.options)], {
      counts: [structureCount('points', pts.length, undefined, env.options),
        ...(domain.shownGroups.length ? [structureCount('groups', domain.shownGroups.length, chartString(env.options, 'groupsCount', { v1: domain.shownGroups.length, v2: domain.shownGroups.length === 1 ? '' : 's' }))] : []),
        ...(quadrants ? QUADRANT_BOXES.map(box => structureCount('points', quadrants.counts[box], `${quadrantBoxName(box, env.options)} ${quadrants.counts[box]}`)) : []),
        ...(zonesDerived ? [zonesDerived.kind === 'grid' ? structureCount('cells', zonesDerived.cellCount!, chartString(env.options, 'gridCellsCount', { v1: zonesDerived.cellCount })) : structureCount('regions', zonesDerived.regionCount!, chartString(env.options, 'authoredRegionsCount', { v1: zonesDerived.regionCount }))] : []),
        ...(clamp?.records ?? []).map(record => structureCount('points', record.count, pointCountText(env.options, record.count))),
        ...(dropped ? [structureCount('points', dropped.count, pointCountText(env.options, dropped.count))] : []),
        ...domain.trends.map(fit => structureCount('points', fit.n, undefined, env.options)),
        ...(domain.frontier ? [structureCount('points', domain.frontier.ids.length, undefined, env.options)] : [])],
    }),
    warnings: input.warnings,
    debug: {
      occupied: input.occupied.snapshot(),
      decisions: [...solved.decisions, ...annotated.decisions],
    },
  };
}

/**
 * The claims no text of the chart prints: a trend's intercept, its slope and r² when no key
 * entry prints them, the cut point of a divider that is not drawn, the count of a box without a caption, a note that stays off the canvas
 * and the real value of a clipped point without a name.
 */
function unprintedScatterClaims(env: ScatterEnv, domain: ScatterDomain, named: ReadonlySet<Id>, keyed: ReadonlySet<Id>): Id[] {
  const q = domain.quadrants;
  const captions = env.options.quadrants?.labels ?? {};
  const clippingNote = caveatsShown(env.options.notes?.show);
  return [
    ...domain.trends.flatMap((fit) => [`scatter:trend:${fit.id}:intercept`, ...(keyed.has(`trend:${fit.id}`) ? [] : [`scatter:trend:${fit.id}:slope`, `scatter:trend:${fit.id}:r2`])]),
    ...(q.derived ? [
      ...(q.drawX ? [] : ['scatter:quadrant:x']),
      ...(q.drawY ? [] : ['scatter:quadrant:y']),
      ...QUADRANT_BOXES.filter((box) => !captions[box] || q.voidBoxes.has(box)).map((box) => `scatter:quadrant:count:${box}`),
    ] : []),
    ...(domain.clamp?.records ?? []).flatMap((record) => [
      ...(clippingNote ? [] : [`scatter:clipped:${record.axis}:${record.bound}`]),
      ...record.points.filter((point) => !named.has(point.id)).map((point) => `scatter:clipped:${record.axis}:${record.bound}:${point.id}`),
    ]),
    ...(domain.dropped && !disclosuresShown(env.options) && env.options.legend === 'none' ? ['scatter:dropped'] : []),
  ];
}

/** Replays a phase's claims, in claim order, into the run's index. */
/** Rounds of seat removal that keep two point names off one line. */
const NAME_APART_ROUNDS = 3;

/**
 * Two names of different points on one line, closer than two label heights,
 * read as one name ("Charlie Bravo" on a strategy grid at 400 px). The solver's
 * name gap is soft, so a probe solve finds such a pair and the lower-ranked
 * name loses that seat; it then takes another seat or goes to the note.
 */
/** Two name boxes on one line, closer than two label heights. */
function readsAsOne(a: Rect, b: Rect): boolean {
  const h = Math.min(a.h, b.h);
  const sameLine = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > h / 2;
  const gap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  return sameLine && gap < 2 * h;
}

/** A solve on a copy of the claims: its result and the copy, which then holds the labels' claims too. */
interface ProbeSolve {
  result: SolveResult;
  index: OccupiedIndex;
}

function probeSolveOn(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, size: { width: number; height: number }, onHidden?: (label: PlacedLabel) => void): ProbeSolve {
  const index = copyOccupied(occupied, size);
  return { result: solveLabels(requests, index, ctx, onHidden), index };
}

/** The accepted probe also holds the exact claims of its solved labels. */
function keepNamesApart(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, size: { width: number; height: number }, start: ProbeSolve): ProbeSolve {
  const names = new Map(requests.filter((r) => String(r.id).startsWith('point:')).map((r) => [r.id, r] as const));
  if (names.size < 2) return start;
  const original = new Map<string, LabelRequest['candidates']>();
  let trial = start;
  let all = start.result.placed.filter((l) => names.has(l.id));
  const hiddenAtStart = all.filter((l) => l.hidden).length;
  for (let round = 0; round < NAME_APART_ROUNDS; round++) {
    const placed = all.filter((l) => !l.hidden);
    const losers = new Set<string>();
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!, b = placed[j]!;
        if (!readsAsOne(a.rect, b.rect)) continue;
        const ra = names.get(a.id)!, rb = names.get(b.id)!;
        const [label, request, other] = ra.priority < rb.priority || (ra.priority === rb.priority && a.id > b.id) ? [a, ra, b] : [b, rb, a];
        if (losers.has(label.id) || request.candidates.length < 2) continue;
        losers.add(label.id);
        if (!original.has(label.id)) original.set(label.id, request.candidates);
        // Every seat that would read as one name with the other goes, not only this one:
        // a slid or shifted copy of it sits on the same line.
        request.candidates = request.candidates.filter((c) => c.slot !== label.slot && !readsAsOne(c.rect, other.rect));
      }
    }
    if (losers.size === 0) break;
    trial = retrySeparatedNames(requests, occupied, ctx, size, trial, losers);
    all = trial.result.placed.filter((l) => names.has(l.id));
  }
  if (original.size === 0) return start;
  // A name that reads apart but is gone is worse than a tight pair: when the
  // moves hide more names than before, every name keeps its first seats.
  if (all.filter((l) => l.hidden).length > hiddenAtStart) {
    for (const [id, candidates] of original) names.get(id)!.candidates = candidates;
    return start;
  }
  return isCachedTextMeasurer(ctx.measure) ? trial : probeSolveOn(requests, occupied, ctx, size);
}

/** Earlier greedy seats keep their claims when only a later point loses candidates. */
function retrySeparatedNames(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx,
  size: { width: number; height: number }, previous: ProbeSolve, changed: ReadonlySet<Id>): ProbeSolve {
  const first = previous.result.placed.findIndex(label => changed.has(label.id));
  if (first <= 0 || ctx.measure !== defaultMeasurer || ctx.labelOffsets
    || requests.some(r => r.order !== undefined || r.rowPeak || r.leaderAvoidsLabels || r.printedIn || r.rotate || r.pinnedSlot || ctx.pins[r.id]
      || !(r.id === `point:${r.owner.pointId}` || r.id.startsWith('quadrant:')))) {
    return probeSolveOn(requests, occupied, ctx, size);
  }
  return solveAfterPrefix(requests, occupied, ctx, size, previous, first, previous.index.snapshot().slice(occupied.snapshot().length), owner => owner)
    ?? probeSolveOn(requests, occupied, ctx, size);
}

/**
 * Keeps the first `count` placements of `previous` and their `claims`, and solves only the other requests on a
 * copy of `occupied`. `key` matches a placement, its claims and its request. Undefined when the keys do not match.
 */
function solveAfterPrefix(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, size: { width: number; height: number }, previous: ProbeSolve,
  count: number, claims: readonly OccupiedClaim[], key: (owner: PlacedLabel['owner']) => unknown, onHidden?: (label: PlacedLabel) => void): ProbeSolve | undefined {
  const prefix = previous.result.placed.slice(0, count);
  const owners = new Set(prefix.map(label => key(label.owner)));
  const suffix = requests.filter(request => !owners.has(key(request.owner)));
  // A result restored from another draw can have cloned owners. Only reuse this pass's claims.
  if (suffix.length + count !== requests.length) return undefined;
  const index = copyOccupied(occupied, size);
  for (const claim of claims) if (owners.has(key(claim.owner))) index.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
  const result = solveLabels(suffix, index, ctx, onHidden);
  const ids = new Set(prefix.map(label => label.id));
  return { index, result: { ...result,
    placed: [...prefix.map(label => ({ ...label })), ...result.placed],
    decisions: [...previous.result.decisions.filter(decision => ids.has(decision.labelId)), ...result.decisions],
    warnings: [...previous.result.warnings.filter(warning => warning.owner && owners.has(key(warning.owner))), ...result.warnings],
  } };
}

const failedNameRepair = Symbol();

/**
 * Names come first (a bubble chart at 320 px): the solver seats names greedily,
 * by rank, so a higher name can take the one seat a lower name had
 * (CupriCo over RailBridge's leader seat). For each lost name, a seat that
 * only other names block is freed: those names lose every seat that meets
 * it, when they still find another seat and no name is lost on the way.
 */
function seatLostNames(requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, size: { width: number; height: number }, initial: ProbeSolve, dots = false): ProbeSolve | undefined {
  const names = new Map(requests.filter((r) => String(r.id).startsWith('point:')).map((r) => [r.id, r] as const));
  let all = initial.result.placed;
  // The last probe that seated a lost name: its candidates are the ones the requests keep.
  let seated: ProbeSolve | undefined;
  if (names.size < 2 || seatProbe.left <= 0) return undefined;
  const pad = ctx.labelPad ?? 2;
  const canReject = ctx.measure === defaultMeasurer;
  // Without a reordered painting pass these labels remain in greedy placement order.
  const ordered = canReject && !ctx.labelOffsets && !requests.some(request => request.order !== undefined || request.rowPeak);
  // The plain scatter name pass keeps all past seats and leaders in the occupied index.
  // No value, rotated name, ordered label or authored move participates in this projection.
  const prefixSafe = ordered && requests.every(request => request.kind === 'point'
    && request.id === `point:${request.owner.pointId}` && request.role === 'category'
    && !request.leaderAvoidsLabels && !request.printedIn && !request.rotate && !request.pinnedSlot && !ctx.pins[request.id]);
  let previous = initial;
  const fixedCount = prefixSafe ? occupied.snapshot().length : 0;
  let placedClaims = prefixSafe ? initial.index.snapshot().slice(fixedCount) : [];
  const lostNames = (placed: PlacedLabel[]) => placed.filter((l) => l.hidden && names.has(l.id));
  lost: for (const lost of lostNames(all)) {
    const request = names.get(lost.id)!;
    const hiddenBefore = lostNames(all).length;
    // A different seat can leave the same alternatives for the same blockers.
    // The other requests and initial claims stay fixed until this name wins a repair.
    const failed: [LabelRequest, LabelRequest['candidates']][][] | undefined = isCachedTextMeasurer(ctx.measure) ? [] : undefined;
    for (const seat of request.candidates) {
      // Only seats that nothing but names blocks: marks, axes and frame stay.
      const hard = occupied.some(seat.rect, seat.pad ?? pad, (o) => !(seat.overRules && o.part === 'referenceLine')
        && !(o.kind === 'mark' && o.owner.pointId === request.owner.pointId));
      if (hard) continue;
      const blockers = all.filter((l) => !l.hidden && names.has(l.id) && l.id !== lost.id && rectsOverlap(l.rect, seat.rect, pad));
      if (blockers.length === 0 || blockers.length > 2) continue;
      const saved = blockers.map((l) => [names.get(l.id)!, names.get(l.id)!.candidates] as const);
      for (const [other] of saved) other.candidates = other.candidates.filter((c) => !rectsOverlap(c.rect, seat.rect, pad));
      // A dot chart probes only where each displaced name has a free seat to move to: in a dense lattice
      // (dense-40-thinning) the displaced name had none, and the probe was a full solve that seated nobody.
      const free = (other: LabelRequest) => other.candidates.some((c) => !occupied.some(c.rect, c.pad ?? pad, (o) => !(o.kind === 'mark' && o.owner.pointId === other.owner.pointId))
        && !all.some((l) => !l.hidden && names.has(l.id) && l.id !== other.id && rectsOverlap(l.rect, c.rect, pad)));
      if (saved.every(([other]) => other.candidates.length > 0 && (!dots || free(other)))) {
        if (seatProbe.left <= 0) {
          for (const [other, candidates] of saved) other.candidates = candidates;
          break lost;
        }
        seatProbe.left--;
        const repeated = failed?.some(attempt => attempt.length === saved.length && attempt.every(([previous, seats], i) => {
          const [other] = saved[i]!;
          return previous === other && seats.length === other.candidates.length
            && seats.every((candidate, j) => candidate === other.candidates[j]);
        }));
        if (!repeated) {
          // A later blocker cannot give a seat to an earlier missing name.
          const target = all.findIndex(label => label.id === lost.id);
          const earlier = !ordered || !all[target]?.hidden || blockers.some(label => all.indexOf(label) < target);
          if (earlier) {
            let hidden = 0;
            const reject = (label: PlacedLabel) => {
              if (label.id === lost.id || names.has(label.id) && ++hidden >= hiddenBefore) throw failedNameRepair;
            };
            try {
              const firstChanged = prefixSafe ? Math.min(...blockers.map(label => all.indexOf(label))) : 0;
              hidden = all.slice(0, firstChanged).filter(label => label.hidden).length;
              let probe = firstChanged > 0 ? solveAfterPrefix(requests, occupied, ctx, size, previous, firstChanged, placedClaims, owner => owner.pointId, reject) : undefined;
              if (!probe) {
                hidden = 0;
                probe = probeSolveOn(requests, occupied, ctx, size, canReject ? reject : undefined);
              }
              const next = probe.result.placed;
              if (lostNames(next).length < hiddenBefore && !next.find((l) => l.id === lost.id)?.hidden) {
                previous = probe;
                all = next;
                seated = probe;
                if (prefixSafe) placedClaims = probe.index.snapshot().slice(fixedCount);
                break;
              }
            } catch (error) {
              if (error !== failedNameRepair) throw error;
            }
          }
          failed?.push(saved.map(([other]) => [other, other.candidates]));
        }
      }
      for (const [other, candidates] of saved) other.candidates = candidates;
    }
  }
  return seated;
}

/** A seat where a name stands clear of other marks, and the claims in its way. */
type ClearSeat = { seat: SlotCandidate; hits: () => OccupiedClaim[] };

/**
 * The last step on a finished plot: a name that stands beside another point's mark moves to a free seat that
 * stands clear, on a leader if needed. With no such seat the name stays, so the step never costs a name.
 */
function clearOtherMarks(result: SolveResult, index: OccupiedIndex, requests: LabelRequest[], nameSeats: ScatterMarkGeometry['nameSeats'], bubbles: boolean, ctx: SolveCtx, keys: readonly Rect[]): SolveResult {
  const byId = new Map(requests.map((request) => [request.id, request]));
  const seatsOf = (label: PlacedLabel) => nameSeats?.get(label.owner.pointId!);
  const isName = (label: PlacedLabel) => !label.hidden && String(label.id).startsWith('point:');
  const names = new Map<NameMark['id'], PlacedLabel>(result.placed.filter(isName).map(label => [label.owner.pointId!, label]));
  const updated = new Map<Id, SolveResult['decisions'][number]>();
  const movable = (label: PlacedLabel) => !ctx.pins[label.id] && !ctx.labelOffsets?.[label.id];
  const pad = ctx.labelPad ?? 2;
  const own = (label: PlacedLabel, seat: SlotCandidate) => (claim: OccupiedClaim) => claim.owner === label.owner || (claim.kind === 'mark' && claim.owner.pointId === label.owner.pointId)
    || (seat.overRules === true && claim.part === 'referenceLine');
  /** Whether any seat round the point is free, or would be once other names moved: the cheap test before the seats are sorted out. */
  const anyFree = (label: PlacedLabel, others: boolean, allowed: (seat: SlotCandidate) => boolean = () => true, short = false) => seatsOf(label)!.all(short).some((seat) => {
    const mine = own(label, seat);
    return allowed(seat) && !index.some(seat.rect, seat.pad ?? pad, (claim) => !mine(claim) && !(others && (claim.kind === 'label' || claim.part === 'trendLine' || claim.part === 'zeroLine')));
  });
  /** The seats where each name stands clear, with the claims in the way of each. */
  const looked = new Map<PlacedLabel, ClearSeat[]>();
  const withHits = (label: PlacedLabel, seats: SlotCandidate[]) => seats.map((seat): ClearSeat => {
    let hits: OccupiedClaim[] | undefined;
    return { seat, hits: () => (hits ??= index.hitsWhich(seat.rect, seat.pad ?? pad, own(label, seat))) };
  });
  const clearSeats = (label: PlacedLabel): ClearSeat[] => {
    let seats = looked.get(label);
    if (!seats) looked.set(label, seats = !anyFree(label, true) ? [] : withHits(label, seatsOf(label)!.clear()));
    return seats;
  };
  /** Seats the names anew, all or none. */
  const reseat = (moves: Map<PlacedLabel, ClearSeat[]>): boolean => {
    const owners = new Set([...moves.keys()].map((label) => label.owner));
    // A name whose every seat meets a claim that stays finds none, so nothing is solved. The solver may cross a trend or zero line.
    const open = ({ hits }: ClearSeat) => hits().every((claim) => (claim.kind === 'label' && owners.has(claim.owner)) || claim.part === 'trendLine' || claim.part === 'zeroLine');
    const moving: LabelRequest[] = [];
    for (const [label, seats] of moves) {
      if (!seats.some(open)) return false;
      // A name that could read as part of this one lies within two heights of its box.
      const apart = seats.filter(({ seat: { rect } }) => !keys.some((key) => rectGap(rect, key) < KEY_LABEL_GAP)
        && !index.some(rect, 2 * rect.h + pad, claim => {
          const other = claim.kind === 'label' && names.get(claim.owner.pointId!);
          return !!other && !moves.has(other) && readsAsOne(rect, other.rect);
        }));
      if (!apart.some(open)) return false;
      // The drawn label can come from another solve with its own owner objects: one object per name, so that a failed try gives back its claims.
      moving.push({ ...byId.get(label.id)!, owner: label.owner, candidates: apart.map(({ seat }) => seat) });
    }
    const releaseNames = () => index.hitsWhich({ x: -1e6, y: -1e6, w: 2e6, h: 2e6 }, 0, (claim) => claim.kind !== 'label' || !owners.has(claim.owner)).map((claim) => index.release!(claim));
    const restore = releaseNames();
    const { placed, decisions } = solveLabels(moving, index, { ...ctx, labelOffsets: undefined });
    if (placed.some((label, i) => label.hidden || placed.some((other, j) => j < i && readsAsOne(label.rect, other.rect)))) {
      releaseNames();
      for (const claimAgain of restore) claimAgain();
      return false;
    }
    for (const label of placed) names.set(label.owner.pointId!, label);
    for (const decision of decisions) updated.set(decision.labelId, decision);
    looked.clear();
    return true;
  };
  const bare = ({ id }: NameMark) => !names.has(id) || !!names.get(id)!.leader;
  // Replacing a name preserves its turn. A later name can already have moved to make room.
  for (const label of names.values()) {
    if (!movable(label)) continue;
    const away = seatsOf(label)?.astray(label), beside = away ?? (label.leader ? undefined : seatsOf(label)?.astray(label, bare));
    if (!beside) continue;
    // Beside a point that prints no name of its own, the name is read as that point's: then any leader is better, and
    // up to two other names make room. Beside a named point it is only hard to pair, and so is a name that stands next to
    // its own mark too: no other name moves for it, and it takes no long leader, except a dot's name that already has one.
    const wrong = !!away && (!away.length || away.some((mark) => !names.has(mark.id)));
    const short = !wrong && (!label.leader || bubbles);
    const allowed = ({ rect, slot, leaderFrom }: SlotCandidate) => !!leaderFrom || !seatsOf(label)!.astray({ ...label, rect, slot, leader: undefined }, bare);
    const seats = !wrong && !anyFree(label, false, allowed, short) ? []
      : (short ? withHits(label, seatsOf(label)!.clear('short')) : clearSeats(label)).filter(({ seat }) => allowed(seat));
    if (seats.some(({ hits }) => !hits().length) && reseat(new Map([[label, seats]]))) continue;
    if (away && !wrong) continue;
    // Where one line fits nowhere, a bubble's name may take two. Close over or under another name they read as one text.
    const others = [...names.values()].filter(other => other !== label);
    const twoLine = seatsOf(label)!.twoLine().filter(seat => allowed(seat) && !others.some(other =>
      rectsOverlap({ ...seat.rect, y: seat.rect.y - NAME_GAP, h: seat.rect.h + 2 * NAME_GAP }, other.rect)));
    if (twoLine.length && reseat(new Map([[label, withHits(label, twoLine)]]))) continue;
    if (wrong) for (const at of seats) {
      const { seat } = at, hits = at.hits();
      const blockers = others.filter((other) => movable(other) && hits.some((claim) => claim.kind === 'label' && claim.owner === other.owner));
      if (blockers.length > 2 || hits.some((claim) => !blockers.some((other) => other.owner === claim.owner))) continue;
      if (reseat(new Map([[label, [at]], ...blockers.map((other) => [other, clearSeats(other)
        .filter((c) => !rectsOverlap(c.seat.rect, seat.rect, pad))] as [PlacedLabel, ClearSeat[]])]))) break;
    }
  }
  return updated.size ? { ...result, placed: result.placed.map(label => isName(label) ? names.get(label.owner.pointId!)! : label),
    decisions: result.decisions.map(entry => updated.get(entry.labelId) ?? entry) } : result;
}

/** The shared commitClaims without the tick columns: the solver keeps point names out of them. */
function commitClaims(occupied: OccupiedIndex, phase: OccupiedIndex): void {
  phase.copyTo!(occupied);
}

/** A fresh index with the claims and tick columns of `occupied`: a solve on it leaves `occupied` as it was. */
function copyOccupied(occupied: OccupiedIndex, size: { width: number; height: number }): OccupiedIndex {
  const copy = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }, 'scatter-label-pass');
  commitClaims(copy, occupied);
  if (occupied.tickColumns) copy.tickColumns = [...occupied.tickColumns];
  return copy;
}

/**
 * The size key ring's ceiling: its diameter is at most this share of the
 * card's height (90 px on a 720 px card, 50 px on 405), and never less than
 * one key row. A ring is drawn at the plot's scale, so the key's two rings
 * need room up to about the largest bubble.
 */
const SIZE_KEY_MAX_SHARE = 0.125;

/**
 * The key row beside the groups: the zones
 * keyed there (labelAt), the Pareto line, each trend line with its slope and
 * r², and the bubble sizes at the radius the plot draws them. Without a plot yet, the size rings wait for the next pass.
 */
function scatterKeyItems(env: ScatterEnv, domain: ScatterDomain, paints: ReturnType<typeof scatterPaints>, area: ScatterPlotArea | undefined, warnings: LintWarning[], sizesInRow = true): LegendItemInput[] {
  const items: LegendItemInput[] = [];
  items.push(...zoneKeyItems(env.options));
  if (domain.frontier) {
    items.push({ id: 'frontier', label: env.options.frontier?.label ?? chartString(env.options, 'paretoLine'), paint: { token: 'ink' }, key: 'line', dash: dashToken(env.theme, 'dotted'), lineCap: 'round' as const, width: strokeToken(env.theme, 'rule') });
  }
  const trend = env.options.trend;
  const named = typeof trend === 'object' && trend.label ? trend.label : chartString(env.options, 'linearTrend');
  // The r² values of one chart form one set.
  const r2Text = ruleFormatter(domain.trends.flatMap((fit) => (fit.r2 === null ? [] : [fit.r2])), env.options.locale?.language);
  for (const fit of domain.trends) {
    const group = fit.group === undefined ? '' : `, ${domain.groups.get(fit.group)?.label ?? fit.group}`;
    const slope = domain.trendRates.get(fit.id)!;
    const r2 = fit.r2 === null ? 'undefined' : r2Text(fit.r2);
    items.push({
      id: `trend:${fit.id}`,
      // The fit's own numbers, printed where the line is keyed.
      label: chartString(env.options, 'trendFitLabel', { v1: named, v2: group, v3: slope, v4: r2 }),
      paint: fit.group === undefined ? { token: 'ink' } : paints.group(fit.group),
      key: 'line', dash: dashToken(env.theme, 'reference'), width: strokeToken(env.theme, 'rule'),
    });
  }
  // Points minCount left out, or with no x or y, draw nothing; when their disclosure does not print, the key names them.
  if (domain.omitted.length > 0 && !disclosuresShown(env.options)) items.push(omittedKey('__omitted', domain.omitted.join(' ')));
  if (sizesInRow && area && domain.bubbleMode && domain.sizeMax && env.options.sizeLegend !== false) {
    // The key row grows to its largest ring, up to SIZE_KEY_MAX_SHARE of the
    // card.
    const rowH = spaceTokens(env.theme, env.size.width).legendRowH;
    const maxRadius = Math.max(rowH, SIZE_KEY_MAX_SHARE * env.size.height) / 2;
    const sizeMin = domain.pts.reduce((min, p) => (p.size !== null && p.size > 0 ? Math.min(min, p.size) : min), Infinity);
    items.push(...sizeKeyItems(env, sizeMin, domain.sizeMax, (size) => area.radiusOf({ size }), maxRadius, warnings));
  }
  return items;
}

/**
 * Whether the size key tries a free plot corner before the key row.
 * A 2x2 tries a free box side under
 * its caption; a strategy grid keeps the key row.
 */
function sizeKeyInPlot(env: ScatterEnv, domain: ScatterDomain): boolean {
  const { options } = env;
  return domain.bubbleMode && domain.sizeMax !== undefined && domain.sizeMax > 0 && options.sizeLegend !== false && options.legend !== 'none'
    && options.zones === undefined;
}

/** Notes the plot owes its reader once the plot is known. */
function scatterLateNotes(env: ScatterEnv, domain: ScatterDomain, area: ScatterPlotArea): string[] {
  const notes: string[] = [];
  if (domain.bubbleMode) {
    const drawn = domain.pts.filter((p) => inView(env.options, domain.dx, domain.dy, p) && p.marker !== 'none');
    const names = (pick: (p: (typeof drawn)[number]) => boolean) => drawn.filter(pick).map((p) => p.label).join(', ');
    const parts = [
      [chartString(env.options, 'sizeZeroRing'), names((p) => sizeMarkerOf(p) === 'zero')],
      [chartString(env.options, 'sizeAbsentPlus'), names((p) => sizeMarkerOf(p) === 'missing')],
      [chartString(env.options, 'sizeInvalidCross'), names((p) => sizeMarkerOf(p) === 'invalid')],
      [chartString(env.options, 'minimumDotSize'), names((p) => sizeMarkerOf(p) === undefined && (p.size ?? 0) > 0 && area.radiusOf(p) <= area.radiusOf({ size: 0 }) + 1e-9)],
    ].filter(([, who]) => who).map(([what, who]) => `${what} (${who})`);
    if (parts.length) notes.push(disclosureNote(chartString(env.options, 'notDrawnScale', { v1: parts.join('; ') })));
  }
  return notes;
}

/** The least room between a plot size key and a point name beside it (8 px read as one block at 400 px). */
const KEY_LABEL_GAP = 12;

/** The gap between two rects: 0 when they touch or overlap. */
function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
}

/**
 * The seat probes (seatLostNames) one scatter layout may spend, over all its
 * runs (note runs, key row). Each probe is one more label solve. The repair
 * runs on the final solve of a run only, never in the value-tier probes, and
 * the catalog bubble charts need at most 8; a crowded demo at a small size (portfolio-bubbles at 400 x 300)
 * spends them all. Once the budget is spent, a lost name stays in the note.
 */
const SEAT_PROBE_BUDGET = 8;
/** The seat probes a dot chart may spend per layout: the one a lone pushed-out name needs (log-both-stores-revenue). */
const DOT_SEAT_PROBES = 1;
const seatProbe = { left: SEAT_PROBE_BUDGET, dotLeft: DOT_SEAT_PROBES, depth: 0 };

/** The size key settles against the frame before any mark or label is placed. */
function scatterFrame(
  env: ScatterEnv, domain: ScatterDomain, paints: ScatterPaints, warnings: LintWarning[],
  sizeKeyInRow: boolean, measurements?: ScatterFrameMeasurements,
) {
  let area: ScatterPlotArea | undefined;
  let solvedFrame: ReturnType<typeof solveScatterFrame> | undefined;
  let ringRow = 0;
  const keyInPlot = !sizeKeyInRow && sizeKeyInPlot(env, domain);
  for (let pass = 0; pass < 6; pass++) {
    const passWarnings: LintWarning[] = [];
    const keyed = scatterKeyItems(env, domain, paints, area, passWarnings, !keyInPlot);
    ringRow = Math.max(pass >= 2 ? ringRow : 0, maxOf(keyed.map((item) => (item.key === 'sizes' ? Math.ceil(2 * Math.max(0.5, ...(item.radii ?? []))) : 0))));
    const items = keyed.map((item) => (item.key === 'sizes' ? { ...item, ringRow } : item));
    solvedFrame = solveScatterFrame(env, domain, paints, items, area ? scatterLateNotes(env, domain, area) : [], measurements);
    const next = scatterPlotArea(env, domain, solvedFrame.frame, passWarnings);
    // The first pass has no late notes or size entries. If neither would be
    // added for this plot, the second pass would repeat the same frame.
    const fixedFrame = pass === 0 && isCachedTextMeasurer(env.measure)
      && (keyInPlot || !domain.bubbleMode || !domain.sizeMax || env.options.sizeLegend === false)
      && scatterLateNotes(env, domain, next).length === 0;
    const stable = fixedFrame || area !== undefined && next.plot.w === area.plot.w && next.plot.h === area.plot.h;
    area = next;
    if (stable || pass === 5) {
      pushAll(warnings, passWarnings);
      break;
    }
  }
  return { ...solvedFrame!, area: area!, keyInPlot };
}

/** The data, available paints and numeric formats stay fixed during a note or key retry. */
function scatterInputs(data: ScatterData, options: ScatterStrategyOptions) {
  const warnings: LintWarning[] = [];
  const env = resolveScatterEnv(options, warnings, data);
  const domain = resolveScatterDomain(data, env, warnings);
  if (env.options.legend === 'none' && domain.bubbleMode && domain.sizeMax && env.options.sizeLegend !== false) {
    const sizeKey = typeof env.options.sizeLegend === 'object' && env.options.sizeLegend.label ? env.options.sizeLegend.label : 'bubble size';
    warnings.push({
      code: 'legend-off',
      severity: 'info',
      message: `legend: 'none' left the size key off: ${sizeKey}. Set legend to a value that shows it, or set sizeLegend: false to drop it on purpose.`,
    });
  }
  const paints = scatterPaints(env, domain.groups, domain.pts, domain.bubbleMode ? undefined : scatterDotRadius(env, domain));
  const frameWidths: ScatterFrameMeasurements | undefined = isCachedTextMeasurer(env.measure) ? { keys: [] } : undefined;
  return { env, domain, paints, warnings, frameWidths, ...retryStore() };
}

/** What the retries of one size share: the label seats and paints by plot, and the finished layouts with the size key in its row. */
const retryStore = () => ({
  seats: new Map<string, Pick<ScatterMarkGeometry, 'seatMemo' | 'paintMemo'>>(),
  keyRows: new Map<string, { geometry: Geometry<ScatterMarks, ScatterDerived>; left: number; dotLeft: number }>(),
});

/** Automatic height trials share data, formatting and the width-dependent header. */
function scatterHeightInputs(data: ScatterData, options: ScatterStrategyOptions & TargetSizeOptions) {
  const target = options[TARGET_SIZE];
  if (!target?.fixed.width || target.fixed.height || !data || typeof data !== 'object'
    || (options.measure ?? defaultMeasurer) !== defaultMeasurer) {
    return scatterInputs(data, options);
  }
  const { size: dimensions, ...settings } = options;
  const size = resolveSize(dimensions);
  const { pinned, countable, live } = staticFrame;
  const key = JSON.stringify(['scatter-preparation', size.width, layoutStepKey(), pinned, countable, live,
    currentSmallValues(), formatScopeKey(options)]);
  const plans = requestMemo(data, key, () => [] as { settings: typeof settings; inputs: ReturnType<typeof scatterInputs> }[]);
  const previous = plans.find(plan => sameContent(plan.settings, settings))?.inputs;
  if (previous) return {
    ...previous, ...retryStore(), env: { ...previous.env, options, size },
    // Ring radii and key rows depend on the smaller plot dimension.
    frameWidths: { keys: [], header: previous.frameWidths?.header },
  };
  const inputs = scatterInputs(data, options);
  plans.push({ settings, inputs });
  return inputs;
}

export function layoutScatter(...args: Parameters<typeof layoutScatterRun>): ReturnType<typeof layoutScatterRun> {
  const outer = seatProbe.depth === 0;
  if (outer) {
    seatProbe.left = SEAT_PROBE_BUDGET;
    seatProbe.dotLeft = DOT_SEAT_PROBES;
    sizeKeyForm.taller = false;
    args[7] ??= scatterHeightInputs(args[0], args[1] ?? {});
  }
  // The key row holds no nested rings, so both forms of the key share its layout.
  const keyRows = args[3] ? args[7]?.keyRows : undefined;
  const rowKey = JSON.stringify([args[2], args[4], [...args[5] ?? []], args[6], seatProbe.left, seatProbe.dotLeft]);
  const known = sizeKeyForm.tight ? keyRows?.get(rowKey) : undefined;
  if (known) {
    seatProbe.left = known.left;
    seatProbe.dotLeft = known.dotLeft;
    return known.geometry;
  }
  seatProbe.depth++;
  let geometry: ReturnType<typeof layoutScatterRun>;
  try {
    geometry = withLeaderPathNumbers(() => layoutScatterRun(...args));
  } finally {
    seatProbe.depth--;
  }
  keyRows?.set(rowKey, { geometry, left: seatProbe.left, dotLeft: seatProbe.dotLeft });
  if (!outer || !sizeKeyForm.taller || sizeKeyForm.tight) return geometry;
  // The taller size key took room: where that costs any text, the chart keeps the tight key.
  sizeKeyForm.tight = true;
  if (!isCachedTextMeasurer(args[7]!.env.measure)) args[7] = undefined;
  try {
    const tight = layoutScatter(...args);
    const left = printedTexts(geometry);
    return printedTexts(tight).every((text) => left.includes(text) && left.splice(left.indexOf(text), 1)) ? geometry : tight;
  } finally {
    sizeKeyForm.tight = false;
  }
}

const printedTexts = (geometry: Pick<Geometry, 'scene'>): string[] => geometry.scene.flatMap((node) => (node.t === 'text' ? [node.lines.join(' ')] : []));

function layoutScatterRun(
  data: ScatterData,
  options: ScatterStrategyOptions = {},
  /** The bubble values this layout prints (ScatterEnv.valueTier). */
  valueTier: 0 | 1 | 2 = 0,
  /** The size key goes to the key row: no plot corner was free for it. */
  sizeKeyInRow = false,
  /**
   * Callouts print under their point's name (ScatterEnv.callouts): on one line,
   * wrapped to the name's width when that found no seat, else ('off') as
   * annotations again.
   */
  calloutMode: 'line' | 'wrap' | 'off' = 'line',
  /** The points whose value prints only inside its bubble (ScatterEnv.valueInsideOnly). */
  valueInsideOnly?: ReadonlySet<Id>,
  /** The plot key stays in the plot: the key row lost more (see the crowding check). */
  keepKeyInPlot = false,
  prepared?: ReturnType<typeof scatterInputs>,
): Geometry<ScatterMarks, ScatterDerived> {
  const inputs = prepared ?? scatterHeightInputs(data, options);
  const { domain, paints } = inputs;
  const env: ScatterEnv = { ...inputs.env, valueTier, valueInsideOnly };
  // Without quadrant boxes the title alone can rule out every plot corner before drawing marks.
  if (!sizeKeyInRow && env.measure === defaultMeasurer && !domain.quadrants.derived && sizeKeyInPlot(env, domain)
      && sizeKeyTitleExceedsPlot(env)) sizeKeyInRow = true;
  const warnings = inputs.warnings.slice();
  const retryInputs = isCachedTextMeasurer(env.measure) ? inputs : undefined;
  let occupied = createOccupiedIndex({ x: 0, y: 0, w: env.size.width, h: env.size.height });
  // The size rings take the radius the plot draws, and the plot is what the
  // frame and its key row leave: solve again until the plot stops moving.
  // The first rings come from a plot without them, so they run large; from
  // the third pass on the key row never shrinks (ringRow), the plot then only
  // shrinks, the rings with it, and the loop settles with the rings at the
  // final plot's scale.
  const { frame, claims, area, keyInPlot } = scatterFrame(env, domain, paints, warnings, sizeKeyInRow, inputs.frameWidths);
  // Soft labels only change hidden-label notes here. With those notes off
  // the canvas, either size-key position has the frame's measured floor.
  const legendPosition = typeof options.legend === 'object' ? options.legend.position : options.legend;
  const engineNotes = options.notes?.show?.some(kind => kind !== 'note');
  if (options.story && staticFrame.pinned && !staticFrame.live && legendPosition !== 'right'
    && !engineNotes && !options.unit && !options.annotations?.length && !options.labelPlacements
    && (!options.measure || options.measure === defaultMeasurer)) {
    atHardMinimum(options); // The answer below depends on it, so the two checks draw apart.
    storyFrameFit.set(frame.frame, (bottom, width) => {
      const counted = staticFrame.countable;
      const probe = { ...env, options: { ...options, margin: { ...options.margin, bottom } } };
      try {
        return withSmallValues(options.smallValues, () => withEngineNotes(() => [false, true].every(inRow => {
          const at = scatterFrame(probe, domain, paints, [], inRow);
          const floor = Math.max(at.frame.frame.minHeight ?? 0, at.frame.frame.plotMinHeight ?? 0);
          return at.area.plot.w === width && Math.ceil(floor) < env.size.height;
        }), true));
      } finally { staticFrame.countable = counted; }
    });
  }
  commitClaims(occupied, claims);
  const geometry = layoutScatterMarks(env, domain, area!, paints, warnings);
  if (retryInputs) {
    const plot = JSON.stringify([area!.plot, area!.inner]);
    const shared = inputs.seats.get(plot);
    if (shared) Object.assign(geometry, shared);
    else inputs.seats.set(plot, { seatMemo: geometry.seatMemo = new Map(), paintMemo: geometry.paintMemo = new Map() });
  }
  if (geometry.densePoints) {
    warnings.push({
      code: 'scatter-dense-paths',
      severity: 'info',
      message: `${geometry.densePoints} of ${geometry.placed.length} points are drawn as one path per colour (more than ${DENSE_POINTS}): dots carry no outline, so overlaps cannot be counted, and these points have no SVG element of their own`,
      suggest: 'aggregate the points (a heatmap or histogram of the two values) where the reader must see how many overlap',
    });
  }
  // The nested size key in a free plot corner, else the key row.
  let plotKey: PlotSizeKey | undefined;
  if (keyInPlot) {
    const sizeMin = domain.pts.reduce((min, p) => (p.size !== null && p.size > 0 ? Math.min(min, p.size) : min), Infinity);
    const boxes = domain.quadrants.derived
      ? (['tr', 'br', 'tl', 'bl'] as const).filter((box) => !domain.quadrants.voidBoxes.has(box)).map((box) => quadrantBoxRect(box, area!.plot, geometry.split))
      : [];
    plotKey = plotSizeKey(env, area!, sizeMin, domain.sizeMax!, geometry.claims, warnings, boxes);
    if (!plotKey) return layoutScatter(data, options, valueTier, true, calloutMode, valueInsideOnly, false, retryInputs);
    // A 2x2 box is small: a key that costs a point its name goes to the key row instead.
    if (domain.quadrants.derived) {
      const lostWith = (rects: Rect[]): number => {
        const probe = createOccupiedIndex({ x: 0, y: 0, w: env.size.width, h: env.size.height });
        commitClaims(probe, occupied);
        commitClaims(probe, geometry.claims);
        for (const rect of rects) probe.claim(rect, 'legend', {}, 'sizeKey');
        if (occupied.tickColumns) probe.tickColumns = [...occupied.tickColumns];
        const tried = solveLabels(planScatterLabels(env, domain, area!, geometry, paints, []), probe, scatterSolveCtx(env, area!));
        return tried.placed.filter((label) => label.hidden && String(label.id).startsWith('point:')).length;
      };
      if (lostWith(plotKey.rects) > lostWith([])) return layoutScatter(data, options, valueTier, true, calloutMode, valueInsideOnly, false, retryInputs);
    }
    geometry.nodes.push(...plotKey.nodes);
    for (const rect of plotKey.rects) geometry.claims.claim(rect, 'legend', {}, 'sizeKey');
  }
  commitClaims(occupied, geometry.claims);
  const solveCtx = scatterSolveCtx(env, area!);
  const merged = calloutMode !== 'off' ? nameCallouts(env, domain, geometry) : { callouts: new Map<Id, string>(), annotations: domain.annotations };
  env.callouts = merged.callouts;
  env.calloutWrap = calloutMode === 'wrap';
  let annotated: AnnotatePassResult;
  if (!merged.annotations.length && isCachedTextMeasurer(env.measure)) {
    annotated = emptyAnnotatePass();
  } else {
    // Authored annotations (callouts, value lines) are solved first, so they
    // keep their seats and the point labels take the room they leave.
    // An annotation's text may stand across a zero line, in front
    // of it with a halo, as point names may.
    const isZero = (c: { kind: string; part?: string }) => c.kind === 'axis' && c.part === 'referenceLine';
    const annIndex = createOccupiedIndex({ x: 0, y: 0, w: env.size.width, h: env.size.height });
    for (const c of occupied.snapshot()) if (!isZero(c)) annIndex.claim(c.rect, c.kind, c.owner, c.part, c.polygon);
    if (occupied.tickColumns) annIndex.tickColumns = [...occupied.tickColumns];
    const claimedBefore = annIndex.snapshot().length;
    annotated = annotateScatter(env, { ...domain, annotations: merged.annotations }, area!, geometry, annIndex, solveCtx);
    for (const c of annIndex.snapshot().slice(claimedBefore)) occupied.claim(c.rect, c.kind, c.owner, c.part, c.polygon);
    const zeros = occupied.snapshot().filter(isZero);
    for (const label of annotated.labels) if (!label.hidden && zeros.some((z) => rectsOverlap(z.rect, label.rect))) label.halo = true;
    // Their leaders are claimed too, so no point name is set across one.
    for (const label of annotated.labels) {
      if (label.hidden || !label.leader) continue;
      for (const [a, b] of leaderPieces(label.leader.d, 16)) {
        occupied.claim({ x: Math.min(a.x, b.x) - 1, y: Math.min(a.y, b.y) - 1, w: Math.abs(b.x - a.x) + 2, h: Math.abs(b.y - a.y) + 2 }, 'annotation', label.owner, 'leader');
      }
    }
  }
  // A value goes in the note only for a point that needs it to.
  // Each point that loses its name or its value keeps its value only inside
  // its bubble. The rest still print theirs.
  // A lost name does not take the joined value of its nearest neighbour:
  // with names held to seats that read as their own, that would move
  // neighbours' values into the note for nothing.
  // Probe solves for the value tiers, one per tier and value set in this run
  // (the plot and the claims stay fixed until the final solve). The seat
  // repair (seatLostNames) runs on the final solve only.
  const probes = new Map<string, ProbeSolve>();
  /** The points a tier drops the value of: all that tells two tiers apart, once the labels were planned. */
  const droppedAt = (tier: 0 | 1 | 2, insideOnly?: ReadonlySet<Id>): Id[] => [...geometry.paintMemo ?? []].flatMap(([id, { valueInside }]) =>
    (valueInside !== undefined && (tier === 2 || (!valueInside && (tier === 1 || insideOnly?.has(id)))) ? [id] : []));
  const probeKey = (tier: 0 | 1 | 2, insideOnly?: ReadonlySet<Id>) => droppedAt(tier, insideOnly).join('\u0000');
  const probeAt = (tier: 0 | 1 | 2, insideOnly?: ReadonlySet<Id>): PlacedLabel[] => {
    let probe = geometry.paintMemo && probes.get(probeKey(tier, insideOnly));
    if (!probe) {
      probe = probeSolveOn(planScatterLabels({ ...env, valueTier: tier, valueInsideOnly: insideOnly }, domain, area!, geometry, paints, []), occupied, solveCtx, env.size);
      probes.set(probeKey(tier, insideOnly), probe);
    }
    return probe.result.placed;
  };
  // A name with no seat at all (every seat reads as another
  // point's label, nameReading.ts) goes to the note whatever the values do:
  // it costs no value its seat and does not count as a loss between tiers.
  const seatless = (label: PlacedLabel) => label.hidden !== undefined && label.slot === 'none' && String(label.id).startsWith('point:');
  const demoteValues = (start: ReadonlySet<Id> | undefined): Set<Id> => {
    const insideOnly = new Set<Id>(start);
    for (let round = 0; round < 4; round++) {
      const before = insideOnly.size;
      for (const label of probeAt(0, insideOnly)) {
        const id = label.owner.pointId;
        if (!label.hidden || id === undefined || !/^(point|value):/.test(String(label.id)) || seatless(label)) continue;
        insideOnly.add(id);
      }
      if (insideOnly.size === before) break;
    }
    return insideOnly;
  };
  // A point name outranks every bubble value. When the
  // first layout loses a name or a value, it tries fewer values on the same
  // plot: only the values that sit inside their bubble, then none, and keeps
  // the tier that places the most names, then hides the fewest values (the
  // fewer values on a tie). A value left off the plot is named in the page note (nothing is hidden without its name on the page).
  // The bubble and the size key still carry each size.
  // For speed, run 0 only; the note runs keep its choice (passed on as
  // valueTier and valueInsideOnly). A choice in each later run would make
  // measure() of the portfolio-bubbles demo run 17 layouts instead of 4.
  if (valueTier < 2 && domain.bubbleMode && options.labels !== false && options.labels?.value === true) {
    const lostAt = (tier: 0 | 1 | 2, insideOnly?: ReadonlySet<Id>): number => {
      const placed = probeAt(tier, insideOnly);
      // A hidden value would go to the note: it counts as a loss too, below any name.
      const hidden = (prefix: string) => placed.filter((label) => label.hidden && String(label.id).startsWith(prefix) && !seatless(label)).length;
      return 1000 * hidden('point:') + hidden('value:');
    };
    let best: { tier: 0 | 1 | 2; lost: number; insideOnly?: ReadonlySet<Id> } = { tier: valueTier, lost: lostAt(valueTier, valueInsideOnly), insideOnly: valueInsideOnly };
    if (valueTier === 0 && best.lost > 0) {
      const insideOnly = demoteValues(valueInsideOnly);
      const lost = lostAt(0, insideOnly);
      if (lost < best.lost) best = { tier: 0, lost, insideOnly };
    }
    for (let tier = valueTier + 1; tier <= 2 && best.lost > 0; tier++) {
      // Each dropped value is a loss.
      if (droppedAt(tier as 1 | 2).length > best.lost) break;
      // Values that tier 1 seats after the last name move no name, so without them only the values are lost.
      if (tier === 2 && !solveCtx.labelOffsets) {
        const ids = probeAt(1).map((label) => (label.hidden && String(label.id).startsWith('value:') ? '' : String(label.id).slice(0, 6)));
        if (ids.indexOf('value:') > ids.lastIndexOf('point:')) break;
      }
      const lost = lostAt(tier as 1 | 2);
      // On a tie the fewer values win: the notes of later runs take plot height, and a name needs the room more than a value.
      if (lost <= best.lost) best = { tier: tier as 1 | 2, lost };
    }
    env.valueTier = best.tier;
    env.valueInsideOnly = best.insideOnly;
  }
  let requests = planScatterLabels(env, domain, area!, geometry, paints, warnings);
  const named = new Set(requests.flatMap((request) => (request.id.startsWith('point:') && request.owner.pointId !== undefined ? [request.owner.pointId] : [])));
  const before = occupied;
  const first = probes.get(probeKey(env.valueTier ?? 0, env.valueInsideOnly)) ?? probeSolveOn(requests, before, solveCtx, env.size);
  const apart = keepNamesApart(requests, before, solveCtx, env.size, first);
  let solved = apart.result;
  occupied = apart.index;

  // Only where a name is lost, free its seat (seatLostNames): the probe that
  // seated it, on the claims from before the first solve, is the final solve.
  // Dots too: a name ranked first can take the seat a later name needed (log-both-stores-revenue: Company H over Company I).
  // A dot chart repairs one lost name only: on a crowded card (score-vs-cost-frontier at 320 px)
  // the repair spent the probes the note runs needed, and a name the plain layout drew went to the note.
  // It spends at most DOT_SEAT_PROBES: a dense dot chart (dense-40-thinning) spent all eight on a name no seat frees.
  const lostPoints = solved.placed.filter((label) => label.hidden && String(label.id).startsWith('point:')).length;
  const spare = domain.bubbleMode ? 0 : Math.max(0, seatProbe.left - seatProbe.dotLeft);
  seatProbe.left -= spare;
  const leftBefore = seatProbe.left;
  const seated = lostPoints > 0 && (domain.bubbleMode || lostPoints === 1)
    ? seatLostNames(requests, before, solveCtx, env.size, apart, !domain.bubbleMode) : undefined;
  if (!domain.bubbleMode) seatProbe.dotLeft -= leftBefore - seatProbe.left;
  seatProbe.left += spare;
  if (seated) {
    solved = seated.result;
    occupied = seated.index;
  }
  // Give a name between bubbles its usual chance to move clear. If it still
  // takes a missing name's place, release that seat before counting omissions.
  const clearNames = () => clearOtherMarks(solved, occupied, requests, geometry.nameSeats, domain.bubbleMode, solveCtx, plotKey?.rects ?? []);
  let namesCleared = false;
  if (domain.bubbleMode && lostPoints > 0) {
    const taken = () => misplacedBubbleNames(requests, solved.placed, geometry.marks.points, solveCtx);
    while (taken().length) {
      solved = clearNames();
      const blocked = taken();
      if (!blocked.length) { namesCleared = true; break; }
      for (const { request, label } of blocked) request.candidates = request.candidates.filter(c => c.rect !== label.rect);
      const retry = probeSolveOn(requests, before, solveCtx, env.size);
      const next = keepNamesApart(requests, before, solveCtx, env.size, retry);
      solved = next.result;
      occupied = next.index;
    }
  }
  // The name of a clipped point is the only place that prints its true value: where it found no seat, the clipped points
  // go before the other names, on a longer leader if needed. LATE_SEAT stops the height search from picking a lower chart for it.
  const isClipped = ({ id, owner }: { id: Id; owner: PlacedLabel['owner'] }) => id.startsWith('point:') && domain.clamp?.clipped.has(owner.pointId!) === true;
  const lostNames = ({ placed }: SolveResult) => placed.filter((label) => label.hidden && isClipped(label));
  const lostClipped = lostNames(solved);
  if (lostClipped.length) {
    const retried = requests.map((request) => (isClipped(request)
      ? { ...request, priority: Math.max(request.priority, PRIORITY.extreme - 1), candidates: [...request.candidates, ...geometry.nameSeats!.get(request.owner.pointId!)!.clear('long')] }
      : { ...request }));
    const kept = keepNamesApart(retried, before, solveCtx, env.size, probeSolveOn(retried, before, solveCtx, env.size));
    // The probes this retry spends stay free for the names of a later run.
    const { left } = seatProbe;
    const retry = seatLostNames(retried, before, solveCtx, env.size, kept, !domain.bubbleMode) ?? kept;
    seatProbe.left = left;
    if (lostNames(retry.result).length < lostClipped.length) {
      for (const label of retry.result.placed) {
        const was = !label.hidden && lostClipped.find(({ id }) => id === label.id);
        if (was) (label as LateSeated)[LATE_SEAT] = was.hidden;
      }
      requests = retried;
      solved = retry.result;
      occupied = retry.index;
    }
  }
  // A plot key that crowds a point name (closer than
  // KEY_LABEL_GAP) reads as part of the plot and goes to the key row
  // (seen on a quadrant chart at 400 px).
  const lostIn = (labels: readonly { id: Id; hidden?: unknown }[]) => labels.reduce((sum, label) => sum
    + (!label.hidden ? 0 : String(label.id).startsWith('point:') ? 1000 : String(label.id).startsWith('value:') ? 1 : 0), 0);
  let rowAlternative: { geo: Geometry<ScatterMarks, ScatterDerived>; lost: number } | undefined;
  if (plotKey && !sizeKeyInRow && !keepKeyInPlot
    && solved.placed.some((label) => !label.hidden && String(label.id).startsWith('point:') && plotKey!.rects.some((rect) => rectGap(rect, label.rect) < KEY_LABEL_GAP))) {
    // Names come first: the key row takes plot height from the names
    // (VoltStream and CupriCo left the plot at 320 px).
    // A bubble chart (no 2x2) keeps the key in the plot when the row costs
    // a name; a value it costs counts too, below any name (it goes to the note).
    const inRow = layoutScatter(data, options, valueTier, true, calloutMode, valueInsideOnly, false, retryInputs);
    if (!domain.bubbleMode || domain.quadrants.derived || lostIn(inRow.labels) < 1000) return inRow;
    // Else this layout goes on with the key in the plot, and its result is
    // taken when it loses less (one layout less, the same choice).
    rowAlternative = { geo: inRow, lost: lostIn(inRow.labels) };
  }
  const keepKey = keepKeyInPlot || rowAlternative !== undefined;
  const pick = (inPlot: Geometry<ScatterMarks, ScatterDerived>): Geometry<ScatterMarks, ScatterDerived> => {
    return !rowAlternative || lostIn(inPlot.labels) < rowAlternative.lost ? inPlot : rowAlternative.geo;
  };
  // A name that carries a callout and finds no seat gives the callout back to the annotation pass.
  if (merged.callouts.size > 0 && solved.placed.some((label) => label.hidden && String(label.id).startsWith('point:') && merged.callouts.has(label.owner.pointId!))) {
    return pick(layoutScatter(data, options, valueTier, sizeKeyInRow, calloutMode === 'line' ? 'wrap' : 'off', valueInsideOnly, keepKey, retryInputs));
  }
  const notedIds = new Set(solved.placed.filter(label => label.noted).map(label => label.id));
  pushAll(warnings, solved.warnings.map(warning => warning.code === 'label-hidden'
    && notedIds.has(String(warning.detail?.labelId)) ? { ...warning, severity: 'info' as const } : warning));
  pushAll(warnings, annotated.warnings);
  const parts = { env, domain, frame, area, geometry, solved, annotated, occupied, warnings };
  const drawn = withUnprintedClaims(assembleScatterGeometry(parts),
    unprintedScatterClaims(env, domain, named, new Set(frame.legend?.items.map((item) => item.id))));
  if (namesCleared) return pick(drawn);
  // Otherwise only the size the search picks needs the move off other marks.
  return pick(deferLayout(drawn, () => withLeaderPathNumbers(() => {
    const cleared = clearNames();
    return { ...(cleared === solved ? drawn : assembleScatterGeometry({ ...parts, solved: cleared })), warnings: [] };
  }), 0));
}
