import { hasLabelPosition, positionBarLabel } from '../band/labelPosition';
/**
 * Combo phase 3: mark geometry in, label requests out. Axis titles,
 * segment values, grand totals, line end labels and category names, in the
 * order the solver takes them. Two steps then read the committed claims: the
 * grand-total rhythm and the pairing of end labels with totals. They get the
 * run's index as an `OccupiedView`, which cannot claim.
 */

import { drawnStroke } from '../../curve';
import { linePlans } from './marks';
import { hasCompleteTextWidths } from '../../fontMetrics/injected';
import { HOST_CLAIMS } from '../../claims/ids';
import { rectContains, rectsOverlap, sideAwayFrom, type Rect } from '../../geometry';
import { preparePolyline, type PolylineQueries } from '../../polyline';
import { categoryLineAlign, placeCategoryTitle, rotatedNameRect, verticalNameRect, yearRowRequests } from '../../label/categoryRow';
import { seatValuesOnGround } from '../../label/areaGround';
import { shadesFills } from '../line/shared';
import { pointOwnership, readsAsOwnPoint } from '../../label/ownership';
import type { OccupiedClaim, OccupiedIndex } from '../../label/occupied';
import { isColumnPart, PRIORITY, sameOwner, solveLabels, valueLabelGap, type LabelRequest, type SlotCandidate, type SolveCtx, type SolveResult } from '../../label/solver';
import type { LabelContent } from '../../types/options';
import type { LintWarning, Paint, PlacedLabel, ShownTexts } from '../../types/scene';
import { isIncomplete } from '../../dataGaps';
import { fitsInside, segmentLabelCandidates, linesSize, valueRowCrowded, valueShareLines, warnShareParts } from '../band/labels';
import { DIGIT_SEAT, type DigitSeated } from '../../sizing';
import { stepDownFont } from '../../label/rowFit';
import { textScaleOf } from '../../typeFloors';
import { anchorComboAxisTitles } from './axisTitles';
import { clearLift, clearOfStrokes, comboEndpointRequest, comboValueLabels, drawsShares, markerGap, nearerOwnLine, withinOneFill } from './endpoints';
import { MARKER_R, type ComboArea, type ComboDomain, type ComboEnv, type ComboMarkGeometry, type ComboPaints } from './model';
import { composeParts, composeWithShows, contentOf, growthLine, lineOfNets, netInsideStack, toDateOnTotals } from './plot';
import { NET_TICK_REACH } from '../column/netTick';
import { netTotalCandidates } from '../band/netTotals';
import { toDateLabel } from '../../partialPeriod';
import { namesOnly } from '../../markVisibility';
import { composedTextRole } from '../../textRole';
import { ownReferenceFirst, REFERENCE_MARKER_R } from '../band/ticks';
import { tickKeyed } from '../column/model';
import { REFERENCE_SEATS, REFERENCE_YIELDS, type ReferenceSeats } from './domain';
import { rankValueLabels } from '../band/valueDensity';
import { lineBox } from '../../label/fitText';
import { canTryRowPeak, lateTotals, planCrowdedRow, triesLateTotals } from '../band/crowdedRow';
import { noteName } from '../../calendarData';
import { chartString } from '../../strings';
import { maxOf, minOf, pushAll } from '../../arrays';

/** Every drawn line run as the path it takes, for the stroke test. */
function comboStrokes(geometry: ComboMarkGeometry) {
  return geometry.plans.flatMap((plan) => plan.runs.filter((run) => run.length > 1).map((run) => drawnStroke(run, plan.interpolation)));
}

/** Half the line claim's stroke allowance plus the solver's label air. */
const STROKE_CLEAR = 1.5 + 2;
/** The least air between two totals side by side (the solver's series value gap). */
const SHIFTED_TOTAL_GAP = 6;

/** The air between a line point and the bottom of the value box above it. */
export const ABOVE_POINT_GAP = 5;

/** Segments shorter than this auto-hide their label (unless density=full). */
const SLIVER_MIN_H = 8;

/** Segment values; single-segment stacks never print segment value + identical total. */
function segmentLabels(env: ComboEnv, domain: ComboDomain, area: ComboArea, geometry: ComboMarkGeometry, paints: ComboPaints, requests: LabelRequest[], warnings: LintWarning[]): void {
  if (domain.columns.length < 2) return;
  const content = contentOf(domain, 'segment', ['absolute']);
  if (!content) return;
  // A total that prints the value alone can carry a segment's authored text.
  const totalValueAlone = domain.columnsAdd && contentOf(domain, 'grandTotal', ['absolute'])?.join() === 'absolute';
  const { labelFont, band, y0 } = area;
  // A segment's share of its stack, where the stack is a whole: no
  // negative part, no missing part, a positive total.
  const shareAsked = content.includes('percent');
  const mixedSigns: string[] = [];
  const unavailable: string[] = [];
  const shareBasis = domain.cats.map((c, ci) => {
    if (!shareAsked || !domain.anyByCat[ci]) return 0;
    const name = c.label ?? c.id;
    if (domain.negBot[ci]! < 0) mixedSigns.push(name);
    else if (domain.posTop[ci]! <= 0 || isIncomplete(domain.columns.map((s) => s.vals[ci]!.v))) unavailable.push(name);
    else return domain.posTop[ci]!;
    return 0;
  });
  warnShareParts(warnings, mixedSigns, unavailable);
  // Segment values print in every column or in none: where one is wider than
  // its column, none prints, and the note line names them (layout.ts).
  let tooWide = false;
  const first = requests.length;
  for (const { s, si, ci, v, rect } of geometry.segments) {
    const c = domain.cats[ci]!;
    const val = s.vals[ci]!;
    const share = shareBasis[ci]! > 0 ? (v / shareBasis[ci]!) * 100 : null;
    const composed = composeParts(domain, content, { abs: v, isPct: val.isPct, share, shareText: domain.shareTexts.get(`${c.id}\0${s.id}`) }, c.label ?? c.id, s.label, domain.valueFmtOf(s, val));
    let lines = valueShareLines(composed.parts);
    let text = lines.join(' ');
    // An authored text prints the values where it says `${value}`.
    const shows = val.labelOverride === false || (typeof val.labelOverride === 'string' && !val.labelOverride.includes('${value}')) ? undefined : composed.shows;
    // The drawn part itself: a zero cell beside it is not the stack's one part.
    const single = v !== 0 && domain.totalColumns[ci] === s;
    const printed = val.isPct || share !== null ? content : content.filter((part) => part !== 'percent');
    if (typeof val.labelOverride === 'string') {
      text = val.labelOverride.replace(/\$\{value\}/g, text);
      lines = [text];
    }
    if (!text && val.labelOverride !== false) continue;
    const tsize = linesSize(lines, labelFont, env.measure);
    const fits = tsize.height + 2 <= rect.h && tsize.width + 4 <= band.bandwidth;
    const sliver = env.density !== 'full' && rect.h < SLIVER_MIN_H;
    const hl = env.highlights.has(c.id) || env.highlights.has(s.id);
    const priority = val.priority ?? PRIORITY.interior + Math.min(99, Math.abs(v)) + (hl ? PRIORITY.highlightBonus : 0);
    if (typeof val.labelOverride !== 'string' && val.labelOverride !== false && !sliver && !single && env.density !== 'full' && tsize.width > rect.w) tooWide = true;
    requests.push({
      id: `segment:${s.id}:${c.id}`,
      kind: 'segment',
      ...namesOnly(printed, val.labelOverride),
      // A label that prints more than the value (a name, a share) keeps its seat. An authored text
      // yields only to a total that carries it: one that prints the value alone, for this column's cell.
      ...(single && printed.length === 1 && printed[0] === 'absolute' && (typeof val.labelOverride !== 'string' || totalValueAlone)
        ? { printedIn: `grandTotal:${c.id}` } : {}),
      owner: { seriesId: s.id, categoryId: c.id },
      text,
      ...(shows ? { shows } : {}),
      lines,
      ...(lines.length > 1 ? { align: 'middle' as const } : {}),
      typeRole: 'label', font: labelFont,
      priority,
      // A highlighted value passes the minimal density gate.
      ...(hl ? { keepWhenDense: true as const } : {}),
      redundant: val.labelOverride === false || sliver,
      // A value prints inside its own segment or nowhere. Beside the column
      // the value would stand in the gap between two stacks, as near the next
      // one, with no leader at that distance. A value its segment cannot hold
      // is named in the note line (layout.ts), and so is a value that fits its
      // segment but loses its seat to another label.
      ...(val.labelOverride !== false ? { noteText: `${s.label} ${text} (${noteName(c)})` } : {}),
      candidates: fits || fitsInside(rect, tsize, 0)
        ? insideSeats(segmentLabelCandidates('vertical', rect, tsize, paints.inside(s, val, c, si), { fits, baseline: y0, insideOnly: true }), rect, tsize.height)
          .map(candidate => ({ ...candidate, insidePaint: paints.cell(s, val, c, si), insidePattern: paints.pattern(s, val, c) }))
        : [],
    });
  }
  if (tooWide) for (const request of requests.slice(first)) {
    const ci = domain.cats.findIndex((c) => c.id === request.owner.categoryId);
    const cell = domain.columns.find((column) => column.id === request.owner.seriesId)?.vals[ci];
    if (typeof cell?.labelOverride !== 'string') request.redundant = true;
  }
}

/** Air between a segment edge and a value seated against it, clear of the baseline's ink and the solver's pad. */
const SEGMENT_EDGE_AIR = 3;

/**
 * a segment value's seats, all inside its own segment: the cascade's
 * inside seats, then, where the segment holds the value with room to spare,
 * the same seat against its top and its foot, for a centre a line or a total
 * crosses.
 */
function insideSeats(inside: SlotCandidate[], rect: Rect, labelH: number): SlotCandidate[] {
  const centre = inside.find((candidate) => candidate.slot === 'insideCenter');
  if (!centre) return inside;
  const edges = [
    { ...centre, slot: 'insideUpper', rect: { ...centre.rect, y: rect.y + SEGMENT_EDGE_AIR }, penalty: centre.penalty + 1 },
    { ...centre, slot: 'insideLower', rect: { ...centre.rect, y: rect.y + rect.h - labelH - SEGMENT_EDGE_AIR }, penalty: centre.penalty + 1.5 },
  ].filter((seat) => Math.abs(seat.rect.y - centre.rect.y) >= 1 && seat.rect.y >= rect.y && seat.rect.y + labelH <= rect.y + rect.h);
  return [...inside, ...edges];
}

function grandTotalRow(env: ComboEnv, domain: ComboDomain, area: ComboArea, gtContent: NonNullable<ReturnType<typeof contentOf>>) {
  const { posTop, negBot } = domain;
  const { y, band, strongFont } = area;
  const authored = new Set<string>();
  const bare = new Set<string>();
  // Each total's composed text and the values it prints: the stack's total, which is a single column's own value.
  const totals = domain.cats.map((c, ci) => {
    if (!domain.anyByCat[ci]) return null;
    const cell = domain.totalColumns[ci]?.vals[ci];
    return composeWithShows(cell?.labelOverride, domain, gtContent, { abs: domain.stackTotals[c.id]!, isPct: cell?.isPct ?? false }, c.label ?? c.id, '', domain.totalFmtOf(ci));
  });
  const totalShows = totals.map((total) => total?.shows);
  const nets = new Set(domain.cats.flatMap((_, ci) => netInsideStack(domain, ci) ? [ci] : []));
  const texts = domain.cats.map((c, ci) => {
    if (!domain.anyByCat[ci]) return null;
    const single = domain.totalColumns[ci];
    const cell = single?.vals[ci];
    const composed = totals[ci]!.text;
    // A single column's total is its value: an authored cell label speaks for it.
    const override = cell?.labelOverride;
    if (override === false) return null;
    if (typeof override === 'string') authored.add(c.id);
    if (namesOnly(cell?.isPct ? gtContent : gtContent.filter((part) => part !== 'percent'), override).printsFor) bare.add(c.id);
    const text = typeof override === 'string' ? override.replace(/\$\{value\}/g, composed) : composed;
    if (!text) return null;
    // A net inside its stack is named, and stands by the tick that marks it (marks.ts), as on column.
    return nets.has(ci) ? `${chartString(domain.options, 'net')} ${text}` : text;
  });
  // The anatomy's column value sits inside the column top at the label size,
  // bold in the on-fill ink. Only a reference mark moves it: a value the
  // line covers is dropped.
  // A stack keeps its segment values, so its total keeps the seats above it.
  const anatomyFont = domain.anatomy && domain.columns.length === 1 ? { ...strongFont } : undefined;
  // A value wider than its column would run onto the page in the on-fill ink,
  // white on white, or into its neighbour, which drops it. Where one value is
  // too wide, the whole row takes the outer seats, so the values read as one
  // class.
  const insideFont = anatomyFont && texts.every((text) => text === null || env.measure(text, anatomyFont).width + 4 <= band.bandwidth)
    ? anatomyFont : undefined;
  // Totals that would stand closer than the neighbour gap at their
  // seats over the columns take one font step down, as a row.
  // A running category's total says "to date" under the value.
  const toDateIds = insideFont ? new Set<string>() : toDateOnTotals(env, domain);
  const toDate = domain.options.strings?.toDate ?? chartString(domain.options, 'toDate');
  const wordsAt = (ci: number, text: string, font: typeof strongFont) => toDate && toDateIds.has(domain.cats[ci]!.id)
    ? toDateLabel(text, font, toDate, env.theme, env.measure) : undefined;
  /** Where a stack's total stands: over a positive top, else under the negative bottom. */
  const stackEnd = (ci: number) => {
    const above = posTop[ci]! > 0 || negBot[ci]! === 0;
    return { above, edgeY: y(above ? posTop[ci]! : negBot[ci]!) };
  };
  const outerSeat = (font: typeof strongFont) => (text: string | null, ci: number): Rect | null => {
    if (text === null || nets.has(ci)) return null;
    const size = wordsAt(ci, text, font)?.size ?? env.measure(text, font);
    const { above, edgeY } = stackEnd(ci);
    return { x: band.center(ci) - size.width / 2, y: above ? edgeY - size.height - 4 : edgeY + 4, w: size.width, h: size.height };
  };
  const rowFont = !insideFont && valueRowCrowded(texts.map(outerSeat(strongFont)), env.size.width, strongFont.size)
    ? stepDownFont(env.theme, strongFont, 'label', domain.options.target, textScaleOf(domain.options)) : undefined;
  const outerFont = rowFont ?? strongFont;
  // A stack still crowded at the step: every second total prints, counted back from
  // the latest column; the notes list names the others.
  const crowded = !insideFont && valueRowCrowded(texts.map(outerSeat(outerFont)), env.size.width, outerFont.size);
  const thinned = crowded && domain.columns.length > 1;
  const skips = (ci: number) => thinned && !nets.has(ci) && ci % 2 !== (domain.cats.length - 1) % 2 && !env.highlights.has(domain.cats[ci]!.id);
  const beside = (ci: number): Rect[] => domain.cats.flatMap((_, n) => {
    const seat = n === ci || skips(n) ? null : outerSeat(outerFont)(texts[n]!, n);
    return n === ci ? [] : [
      { x: band.position(n), y: y(posTop[n]!), w: band.bandwidth, h: y(negBot[n]!) - y(posTop[n]!) },
      ...(seat ? [{ ...seat, x: seat.x - 4, w: seat.w + 8 }] : []),
    ];
  });
  return { texts, stackEnd, totalShows, skips, nets, beside, authored, bare, wordsAt, insideFont, outerFont, rowFont, crowded, thinned, toDateIds };
}

/** The existing total-row rule omits alternating crowded stack totals. When no
 * single segment can print an omitted total, a hidden axis must come back. */
export function stackNeedsTotalsAxis(env: ComboEnv, domain: ComboDomain, area: ComboArea): boolean {
  const content = domain.columnsAdd && contentOf(domain, 'grandTotal', ['absolute']);
  if (!content || domain.columns.length < 2) return false;
  const { texts, skips } = grandTotalRow(env, domain, area, content);
  return texts.some((text, ci) => text !== null && skips(ci) && (domain.totalColumns[ci]?.vals[ci]?.v ?? 0) === 0);
}

/** Grand totals, signed: above a positive top, below a negative bottom. */
function grandTotalLabels(env: ComboEnv, domain: ComboDomain, area: ComboArea, paints: ComboPaints, requests: LabelRequest[], lineYs: (ci: number) => number[], strokes: readonly PolylineQueries[], referenceTicks: ComboMarkGeometry['marks']['referenceTicks']): void {
  const gtContent = domain.columns.length > 0 && domain.columnsAdd ? contentOf(domain, 'grandTotal', ['absolute']) : null;
  if (!gtContent) return;
  const { posTop, negBot } = domain;
  const { y, band } = area;
  const netLine = lineOfNets(domain);
  const { texts, stackEnd, totalShows, skips, nets, beside, authored, bare, wordsAt, insideFont, outerFont, rowFont, crowded, thinned, toDateIds } =
    grandTotalRow(env, domain, area, gtContent);
  // A one-part stack's segment names its total (printedIn). A total that prints the value alone
  // names the segment back, so a pinned segment placed first takes the value whatever its format.
  const linked = new Map(requests.flatMap((req) => req.printedIn ? [[req.printedIn, req.id] as const] : []));
  const valueAlone = gtContent.join() === 'absolute';
  const shares = drawsShares(domain.options);
  const backLink = (id: string, words?: unknown) => !words && valueAlone && linked.has(id) ? { printedIn: linked.get(id) } : {};
  // A reference rule does not move a total: it crosses the rule on a halo, as on column.
  const crossesRules = domain.averageMarkerId !== undefined || (domain.options.annotations ?? []).some(annotation => annotation.kind === 'valueLine');
  const idAt = (ci: number) => `grandTotal:${domain.cats[ci]!.id}`;
  const latest = thinned ? texts.reduce((last, text, ci) => text === null ? last : ci, -1) : -1;
  const protectedAt = (ci: number) => {
    const c = domain.cats[ci]!;
    return ci === latest || texts[ci] == null || nets.has(ci) || negBot[ci]! < 0 || env.highlights.has(c.id) || domain.options.focus?.owner.categoryId === c.id
      || c.partial === true || toDateIds.has(c.id) || authored.has(c.id) || domain.options.labelPlacements?.[idAt(ci)] !== undefined
      || (domain.totalColumns[ci]?.vals[ci]?.v ?? 0) !== 0;
  };
  const peak = thinned && canTryRowPeak(domain.options) && texts.filter((text, ci) => text && skips(ci)).length > 1
    ? planCrowdedRow(texts.map((text, ci) => text ? posTop[ci] : null), area.plot,
      ci => !skips(ci), protectedAt, idAt, domain.options.labelDensity) : undefined;
  const late = thinned && triesLateTotals(domain.options, !!domain.options.annotations?.length)
    ? lateTotals(texts.map((text, ci) => text && !nets.has(ci) ? posTop[ci] : null), posTop, band, idAt) : undefined;
  // Under a floated line the columns keep a short band and the value row is
  // their only scale reading: where neighbour totals crowd, the tallest and the
  // lowest stack keep their value before the others.
  const drawnTotals = domain.cats.flatMap((c, ci) => (texts[ci] === null || texts[ci] === undefined || nets.has(ci) ? [] : [{ ci, v: domain.stackTotals[c.id] ?? 0 }]));
  const extremeTotals = new Set(!crowded || !domain.lineFloat || drawnTotals.length < 3 ? [] : [
    drawnTotals.reduce((a, b) => (b.v > a.v ? b : a)).ci, drawnTotals.reduce((a, b) => (b.v < a.v ? b : a)).ci]);
  // The line claims its segments as boxes, which over-claim the corners of a steep
  // segment. A shifted seat the drawn line clears by its half stroke and the label
  // air needs no further pad (on pareto at 320 a box corner would hide the first total, 8 px off
  // its line). A neighbour total closer than 6 px keeps the pad, so two totals on one row never
  // touch (pareto torture-pareto-flat at 320 would read '2525').
  // Only a neighbour whose own shifted seat stands on the same row counts (equal stack tops).
  const shiftedTop = (ci: number) => {
    const { above, edgeY } = stackEnd(ci);
    const h = env.measure(texts[ci]!, outerFont).height;
    return above ? edgeY - 2 * h - 8 : edgeY + h + 8;
  };
  const apart = (ci: number) => [ci - 1, ci + 1].every((n) => {
    const other = texts[n];
    if (other === null || other === undefined) return true;
    const own = env.measure(texts[ci]!, outerFont);
    if (Math.abs(shiftedTop(n) - shiftedTop(ci)) >= own.height) return true;
    const gap = Math.abs(band.center(n) - band.center(ci)) - (env.measure(other, outerFont).width + own.width) / 2;
    return gap >= SHIFTED_TOTAL_GAP;
  });
  const clears = (seat: SlotCandidate) => strokes.every(stroke => !stroke.hits(seat.rect, STROKE_CLEAR));
  const shiftedClear = (seat: SlotCandidate, ci: number): SlotCandidate => strokes.length > 0 && apart(ci) && clears(seat) ? { ...seat, pad: 0 } : seat;
  domain.cats.forEach((c, ci) => {
    const text = texts[ci];
    if (text === null || text === undefined) return;
    if (nets.has(ci)) {
      netTotalRequest(env, domain, area, requests, ci, text, totalShows[ci], beside(ci), netLine?.at.has(ci) ? netLine.id : undefined);
      return;
    }
    const words = wordsAt(ci, text, outerFont);
    const tsize = words?.size ?? env.measure(text, insideFont ?? outerFont);
    const { above, edgeY } = stackEnd(ci);
    const cx = band.center(ci);
    const at = (slot: string, ry: number, penalty: number) =>
      ({ slot, rect: { x: Math.max(area.plot.x, Math.min(cx - tsize.width / 2, area.plot.x + area.plot.w - tsize.width)), y: ry, w: tsize.width, h: tsize.height }, penalty });
    // the note names a total by its one column series ("Daily count 8,721 (2 Sep)"; a Pareto's
    // bars by their unit or value name), else as the stack's total ("Total 60 (Jan)").
    // The inside end is offered only when one fill holds the full label.
    const insideDepth = tsize.width + 4 > band.bandwidth ? 0 : (() => {
      const top = [...domain.columns].reverse().find(s => { const v = s.vals[ci]!.v; return v !== null && (above ? v > 0 : v < 0); });
      return top === undefined ? 0 : Math.abs(y(top.vals[ci]!.v!) - y(0));
    })();
    const inside = (dy: number, slot: string) => insideDepth >= tsize.height + dy
      ? { ...at(slot, above ? edgeY + dy : edgeY - tsize.height - dy, 2), ...paints.top(ci, above) } : undefined;
    // A line just under the column top: its slice boxes over-claim the lowered seat, and how deep the marker
    // sits changes with the plot height. The seat steps down, at most one line, to the first depth the drawn
    // strokes clear, and there it needs no pad, so a total that seats at one height seats at a taller one.
    // Where the strokes block the inside end, the further depths that clear them follow, for a solver that refuses the first.
    const lowered = (insideEnd: SlotCandidate | undefined): SlotCandidate[] => {
      const seats: SlotCandidate[] = [];
      const further = insideEnd !== undefined && !clears(insideEnd);
      if (strokes.length > 0) for (let dy = 12; dy <= 12 + tsize.height; dy++) {
        const seat = inside(dy, 'insideEndLowered');
        if (!seat) break;
        if (!clears(seat)) continue;
        seats.push({ ...seat, pad: 0 });
        if (!further) break;
      }
      if (seats.length > 0) return seats;
      const seat = inside(12, 'insideEndLowered');
      return seat ? [seat] : [];
    };
    // Type steps: a line that rises from this column's top runs right of its centre;
    // the total then stands left of the line's start, level with its usual seat (pareto at 320: '120').
    // Only the first column (left of any other the total would stand over its neighbour), and only
    // one too narrow to hold its total inside. A total that a thinned row leaves out stays away: it would read
    // as an axis number there. Where a Pareto curve starts on that column's top
    // (scaled to its total), the seat clears the marker and comes before the seat two rows up,
    // which would leave the total floating over the curve's first point.
    const curveStartsOnTop = ci === 0 && shares && lineYs(ci).some((ly) => Math.abs(ly - edgeY) < 0.5);
    const insideEnd = inside(8, 'insideEnd');
    const leftX = cx - LEFT_SEAT_AIR - (curveStartsOnTop ? MARKER_R : 0) - tsize.width;
    const leftSeat = ci === 0 && !skips(ci) && tsize.width + 4 > band.bandwidth && strokes.length > 0 && above && leftX >= LEFT_SEAT_MIN_X
      ? [{ slot: 'aboveStackLeft', rect: { x: leftX, y: edgeY - tsize.height - 4, w: tsize.width, h: tsize.height }, penalty: 2 }] : [];
    // Over that first point, the total lifts only as far as the rising curve and its marker need,
    // short of the seat two rows up. The curve's slice boxes over-claim, so a few steps follow the first lift.
    const lift = curveStartsOnTop && above ? clearLift({ ...at('aboveStack', edgeY - tsize.height - 4, 0).rect }, strokes, 2 * tsize.height + 4) : undefined;
    const liftedSeats: SlotCandidate[] = [];
    if (lift !== undefined && lift >= MARKER_R) for (let dy = lift + 2; dy === lift + 2 || dy < tsize.height + 4; dy += 2) liftedSeats.push({ ...at('aboveStackLifted', edgeY - tsize.height - 4 - dy, 1), pad: 0 });
    const insideTop = insideFont && above && edgeY + 4 + tsize.height <= y(0);
    // A reference mark across the column top takes that seat: once every other label has its seat, the value stands under the mark, or over its column.
    let under = edgeY + 4;
    if (insideTop) for (const { rect } of referenceTicks.filter((mark) => mark.categoryId === c.id).sort((a, b) => a.rect.y - b.rect.y))
      if (rect.y < under + tsize.height + 2 && rect.y + rect.h > under - 2) under = rect.y + rect.h + 3;
    requests.push({
      id: idAt(ci),
      noteText: `${domain.columns.length === 1 ? noteName(domain.columns[0]!) : chartString(domain.options, 'total')} ${text}${words ? ` ${words.lines[1]}` : ''} (${noteName(c)})`,
      // The total prints the stack's sum, so its request names that claim (claims/browser.ts stackTotalClaims).
      claimIds: [`stack:total:${c.id}`],
      kind: 'grandTotal',
      ...(authored.has(c.id) ? { keepWhenDense: true as const } : {}),
      ...(bare.has(c.id) ? { printsFor: [] } : {}),
      ...backLink(idAt(ci), words),
      owner: { categoryId: c.id },
      text,
      ...(totalShows[ci] ? { shows: totalShows[ci] } : {}),
      lines: words?.lines ?? [text],
      ...words?.request,
      typeRole: 'label', font: insideTop ? insideFont : outerFont,
      ...(insideTop ? { fontStep: insideFont } : rowFont ? { fontStep: rowFont } : {}),
      ...(skips(ci) ? { redundant: true, suppressedAs: 'density' as const, owed: true as const } : {}),
      ...(peak?.index === ci ? { rowPeak: peak.seat } : {}),
      ...(above && late?.(ci, at('aboveStack', edgeY - tsize.height - 4, 0), 4 * lineBox(outerFont) + 2 * 4)),
      ...(under > edgeY + 4 ? { late: { rank: ci, over: [], seats: [
        ...(under + tsize.height <= y(0) ? [{ ...at('insideUnderReference', under, 1), ...paints.top(ci, true), overValueLines: true }] : []),
        at('aboveReference', edgeY - tsize.height - 4, 2),
      ] } } : {}),
      priority: PRIORITY.grandTotal + (env.highlights.has(c.id) ? PRIORITY.highlightBonus : 0) + (extremeTotals.has(ci) ? EXTREME_TOTAL_BONUS : 0),
      candidates: insideTop ? [{ ...at('insideTop', edgeY + 4, 0), ...paints.top(ci, true), overValueLines: true }] : nearestOwnMarkFirst([
        // An average marker across this seat does not move the total: it
        // crosses the rule on a halo, as on column.
        { ...at(above ? 'aboveStack' : 'belowStack', above ? edgeY - tsize.height - 4 : edgeY + 4, 0), ...(crossesRules ? { overRules: true } : {}) },
        ...(curveStartsOnTop ? [...leftSeat, ...liftedSeats] : []),
        { ...shiftedClear(at(above ? 'aboveStackShifted' : 'belowStackShifted', above ? edgeY - 2 * tsize.height - 8 : edgeY + tsize.height + 8, 1), ci), ...(crossesRules ? { overRules: true } : {}) },
        ...(curveStartsOnTop ? [] : leftSeat),
      ], edgeY, lineYs(ci), insideEnd,
      domain.columns.length > 1,
      // Last of all, one step further in: a line marker just inside the column top blocks the inside end by a fraction of a pixel.
      lowered(insideEnd), domain.columns.length > 1 || domain.options.labelPosition === 'outsideEnd'),
    });
  });
}

/** A net total beside its tick, with the column family's seats: right of the tick, then above or below it, then over the stack. */
function netTotalRequest(env: ComboEnv, domain: ComboDomain, area: ComboArea, requests: LabelRequest[], ci: number, text: string, shows: ShownTexts | undefined, beside: readonly Rect[], line: string | undefined): void {
  const { y, band, strongFont } = area;
  const c = domain.cats[ci]!;
  requests.push({
    id: `grandTotal:${c.id}`,
    kind: 'grandTotal',
    // The total prints the stack's sum, so its request names that claim (claims/browser.ts stackTotalClaims).
    claimIds: [`stack:total:${c.id}`],
    role: 'category',
    owner: { categoryId: c.id },
    text,
    ...(shows ? { shows } : {}),
    lines: [text],
    typeRole: 'label', font: strongFont,
    // A line that carries the net prints it. Only where that value finds no seat does the net take its own, so it ranks after it, also as the highest value of a dense row.
    ...(line === undefined ? {} : { printedIn: `point:${line}:${c.id}` }),
    priority: PRIORITY.grandTotal - (line === undefined ? 0 : 50) + (env.highlights.has(c.id) ? PRIORITY.highlightBonus : 0),
    candidates: netTotalCandidates(domain.options, env.measure(text, strongFont), band.position(ci) + band.bandwidth + NET_TICK_REACH + 3, y(domain.stackTotals[c.id]!),
      { center: band.center(ci), top: y(domain.posTop[ci]!) }, ci + 1 < domain.cats.length ? band.position(ci + 1) : undefined, beside)
      .filter(({ slot }) => line === undefined || slot !== 'aboveNetRaised'),
  });
}

/** The lead the tallest and the lowest column total take over a crowding neighbour; under the next priority band. */
const EXTREME_TOTAL_BONUS = 50;

/** Air between a column and the reference value beside it. */
const TICK_LEAD = 5;

/** Air between a left-standing total and the line's start point, and the leftmost x it may take. */
const LEFT_SEAT_AIR = 6;
const LEFT_SEAT_MIN_X = 8;

/**
 * Every reference prints its value and name beside its mark, as
 * on bar and column ("54.0 Plan"), in the seat the column values leave. As on
 * column, the values of the only reference drop a name that the key has where
 * the gap between two columns cannot hold it.
 */
export function referenceLabels(env: ComboEnv, domain: ComboDomain, area: ComboArea, geometry: ComboMarkGeometry, paints: ComboPaints, requests: LabelRequest[]): void {
  const content = contentOf(domain, 'tick', ['absolute', 'series']);
  if (!content) return;
  const { band, y, tickFont } = area;
  const marker = domain.options.referenceStyle === 'marker';
  const gap = band.step - band.bandwidth;
  const named = (domain.options as { [REFERENCE_SEATS]?: ReferenceSeats })[REFERENCE_SEATS] === 'named';
  for (const s of domain.refs) {
    const compose = (ci: number, parts: LabelContent) => {
      const val = s.vals[ci]!, c = domain.cats[ci]!;
      return composeWithShows(val.labelOverride, domain, typeof val.labelOverride === 'string' ? ['absolute'] : parts, { abs: val.v!, isPct: val.isPct }, c.label ?? c.id, s.label, domain.valueFmtOf(s, val));
    };
    const nameless = !named && domain.refs.length === 1 && content.includes('series') && tickKeyed(domain.options as Parameters<typeof tickKeyed>[0], area.frame.legend, s.id)
      && domain.cats.some((_, ci) => ci < domain.cats.length - 1 && s.vals[ci]!.v !== null && s.vals[ci]!.labelOverride === undefined
        && TICK_LEAD + env.measure(compose(ci, content).text, tickFont).width > gap);
    const parts = nameless ? content.filter((part) => part !== 'series') : content;
    domain.cats.forEach((c, ci) => {
      const val = s.vals[ci]!;
      if (val.v === null) return;
      const composed = compose(ci, parts);
      // An authored text prints as written, its `${value}` as the plain value.
      const text = typeof val.labelOverride === 'string' ? val.labelOverride.replace(/\$\{value\}/g, composed.text) : composed.text;
      if (!text) return;
      const { width: w, height: h } = env.measure(text, tickFont);
      const ry = (s.axis === 'secondary' ? area.y2 : y)(val.v);
      const seat = (slot: string, x: number, top: number, penalty: number): SlotCandidate => ({ slot, rect: { x, y: top, w, h }, penalty });
      const cx = band.center(ci);
      const left = band.position(ci);
      const right = left + band.bandwidth + TICK_LEAD;
      const owner = { seriesId: s.id, categoryId: c.id };
      const id = `tick:${s.id}:${c.id}`;
      // On its column the value takes the ink that reads on the fill, as a segment value does.
      const onColumn = (slot: string, top: number, penalty: number): SlotCandidate => {
        const place = seat(slot, cx - w / 2, top, penalty);
        const ground = geometry.segments.find((segment) => segment.ci === ci && rectContains(segment.rect, place.rect, 0));
        if (!ground) return { ...place, overColumns: true, needsBacking: true };
        const cell = ground.s.vals[ci]!, pattern = paints.pattern(ground.s, cell, c);
        return { ...place, overColumns: true, onFill: { seriesId: ground.s.id, fill: paints.inside(ground.s, cell, c, ground.si), paint: paints.cell(ground.s, cell, c, ground.si), ...(pattern && pattern !== 'outline' ? { pattern } : {}) } };
      };
      const seats = [
        ...(marker ? [seat('rightOfMarker', cx + REFERENCE_MARKER_R + 4, ry - h / 2, 0), seat('leftOfMarker', cx - REFERENCE_MARKER_R - 4 - w, ry - h / 2, 0.5)] : []),
        seat('rightOfTick', right, ry - h / 2, 1),
        seat('rightOfTickAbove', right, ry - h - 4, 2),
        seat('rightOfTickBelow', right, ry + 4, 3),
        seat('leftOfTick', left - 7 - w, ry - h / 2, 4),
        // Where the gaps are taken, on the column above or below its tick.
        onColumn('aboveTickOnColumn', ry - h - 3, 5),
        onColumn('belowTickOnColumn', ry + 3, 6),
      ];
      requests.push({
        id,
        kind: 'tick',
        owner,
        text, ...(composed.shows ? { shows: composed.shows } : {}), lines: [text], typeRole: 'label', font: tickFont,
        priority: (domain.options as { [REFERENCE_YIELDS]?: ReadonlySet<string> })[REFERENCE_YIELDS]?.has(id) ? PRIORITY.interior - 1 : PRIORITY.reference,
        redundant: val.labelOverride === false,
        candidates: named ? seats : ownReferenceFirst(seats, owner, geometry.marks.referenceTicks, ({ slot, rect }) => {
          // Left of its tick, between two ticks of its series, or centred over a neighbour's column, a value reads as the neighbour's.
          // A seat past the frame's left edge breaks the edge that the title and the key keep.
          const mid = rect.x + rect.w / 2;
          return (slot === 'leftOfTick' && ci > 0 && s.vals[ci - 1]!.v !== null) || rect.x < area.frame.plot.x
            || (ci > 0 && mid < left - gap) || (ci < domain.cats.length - 1 && mid > left + band.step);
        }),
      });
    });
  }
}

/**
 * A total reads as its column's only while it sits nearer the
 * column end than any line mark in that category. Outer seats that do take
 * their turn first; the seat inside the column end comes next; outer seats
 * nearer a line mark stay as the last resort, so a total is never lost. The
 * solver still keeps every outer seat inside the plot and one step from the first.
 */
function nearestOwnMarkFirst(outer: SlotCandidate[], edgeY: number, lineYs: number[], inside: SlotCandidate | undefined, stacked: boolean, insideLast: readonly SlotCandidate[] = [], outerFirst = stacked): SlotCandidate[] {
  const own = (c: SlotCandidate) => {
    const cy = c.rect.y + c.rect.h / 2;
    // A line point on the column top (within half a pixel) is a tie: the column's own mark where
    // the columns stack, else a rival, never decided by float noise (a total-scaled Pareto starts its curve there).
    return lineYs.every((ly) => Math.abs(ly - edgeY) < 0.5 ? stacked : Math.abs(cy - ly) > Math.abs(cy - edgeY));
  };
  const far = outer.filter((c) => !own(c)).map(c => ({ ...c, lastResort: true as const }));
  // Inside a stack a deep total reads as a segment's value; in a single column it reads as the column's,
  // unless the value was asked for outside.
  return [...outer.filter(own), ...(inside ? [inside] : []), ...(outerFirst ? [...far, ...insideLast] : [...insideLast, ...far])].map((c, penalty) => ({ ...c, penalty }));
}

/**
 * Category names in one row under the band, under the lowest column and the
 * total hanging under it: a negative column's name never hops above
 * the baseline. A rotated row gets one rotated slot.
 */
function categoryLabels(domain: ComboDomain, area: ComboArea, requests: LabelRequest[]): void {
  const { catPlan, band, gtH, dateNumericTicks } = area;
  const rotated = catPlan.rotation !== 0;
  domain.cats.forEach((c, ci) => {
    const info = catPlan.infos[ci]!;
    const at = (slot: string, ry: number, penalty: number) =>
      ({ slot, rect: { x: catPlan.x(ci), y: ry, w: info.w, h: info.h }, penalty });
    requests.push({
      id: `category:${c.id}`,
      kind: 'category',
      owner: { categoryId: c.id },
      text: c.label ?? c.id,
      lines: info.lines,
      ...categoryLineAlign(catPlan, ci),
      ...(info.title !== undefined ? { title: info.title } : {}),
      typeRole: catPlan.typeRole, font: catPlan.font,
      priority: PRIORITY.endpoint,
      // A stride-hidden date label is the row's decision (one info lint), not a loss.
      redundant: !catPlan.keep[ci],
      ...(rotated ? { rotate: catPlan.rotation === 90 ? -90 : -45 } : {}),
      candidates: catPlan.rotation === 90
        ? [{ slot: 'below', rect: verticalNameRect(band.center(ci), area.catRowY, info.w, catPlan.font, info.lines.length), penalty: 0 }]
        : rotated
        ? [{ slot: 'below', rect: rotatedNameRect(band.center(ci), area.catRowY, info.h), penalty: 0 }]
        : [
            at('below', area.catRowY + 6, 0),
            // A date/numeric tick row is ONE row, never the stagger tier.
            ...(dateNumericTicks ? [] : [at('belowShifted', area.catRowY + 6 + gtH + 4, 1)]),
          ],
    });
  });
  pushAll(requests, yearRowRequests(catPlan, area.catRowY + 6));
}

function appendEndpointRequests(
  env: ComboEnv, domain: ComboDomain, area: ComboArea, plans: ComboMarkGeometry['plans'], requests: LabelRequest[],
  strokes: readonly PolylineQueries[], fills: readonly Rect[], segmentSeats: readonly Rect[], totalSeats: readonly Rect[],
  yields?: ComboMarkGeometry['segmentYields'],
): void {
  const { frame, labelFont, strongFont, band } = area;
  const rightAxisActive = domain.rightTicks.length > 0;
  const shares = drawsShares(domain.options);
  const netLine = lineOfNets(domain);
  for (const { s, pts } of plans) {
    for (const endpoint of [
      { point: pts[pts.length - 1]!, end: area.last.get(s.id), first: false },
      { point: pts[0]!, end: area.first.get(s.id), first: true },
    ]) {
      if (endpoint.end === undefined) continue;
      const net = netLine?.id === s.id && netLine.at.has(endpoint.point.ci);
      const input = { s, last: endpoint.point, lastCat: domain.cats[endpoint.point.ci]!,
        text: endpoint.end.text, ...(endpoint.end.shows ? { shows: endpoint.end.shows } : {}), labelFont: net ? strongFont : labelFont, measure: env.measure, MARKER_R, hasColumns: domain.columns.length > 0, band,
        adjacentAxisActive: endpoint.first ? domain.showPrimaryAxis : rightAxisActive, highlights: env.highlights, first: endpoint.first, shares,
        allowOnColumn: !domain.lineBand,
        bounds: s.kind === 'line' && !shares ? { x0: area.plot.x, x1: area.plot.x + area.plot.w, y0: area.plot.y, y1: area.plot.y + area.plot.h } : { x0: frame.plot.x, x1: frame.plot.x + frame.plot.w, y1: area.plot.y + area.plot.h }, strokes, fills, segmentSeats, totalSeats, anatomy: domain.anatomy };
      const request = { ...(net ? { fontStep: strongFont } : {}), ...comboEndpointRequest(input) };
      requests.push(request);
      if (segmentSeats.length > 0) yields?.set(request.id, () => comboEndpointRequest({ ...input, segmentSeats: [] }).candidates);
    }
  }
}

/** Without marks or occupied seats, the Pareto's possible curve seats include every seat the final solver can use. */
export function paretoCurveFitsWithoutGutters(env: ComboEnv, domain: ComboDomain, area: ComboArea): boolean {
  const plans = linePlans(domain, area);
  const requests: LabelRequest[] = [];
  appendEndpointRequests(env, domain, area, plans, requests, [], [], [], []);
  linePointLabels(env, domain, area, { plans }, requests, [], []);
  return requests.every(request => request.candidates.every(({ rect }) =>
    (!area.gutters.first || rect.x >= area.plot.x - 0.5)
    && (!area.gutters.last || rect.x + rect.w <= area.plot.x + area.plot.w + 0.5)));
}

/**
 * A combo line's interior points. An authored `label` string is drawn
 * where it was written in every mode; `valueLabels: 'all'` adds the value of
 * every point between the ends and 'extremes' each series' minimum and
 * maximum, as on the line chart. Each goes through the solver with the
 * above/below/aboveShifted cascade a line point label uses, below first
 * where the other lines leave more air there, and never nearer
 * another line than its own.
 */
function linePointLabels(env: ComboEnv, domain: ComboDomain, area: ComboArea, geometry: Pick<ComboMarkGeometry, 'plans'> & Partial<Pick<ComboMarkGeometry, 'valueLifts'>>, requests: LabelRequest[], strokes: readonly PolylineQueries[], fills: readonly Rect[]): void {
  const { labelFont, frame } = area;
  const labelH = env.measure('0', labelFont).height;
  const mode = comboValueLabels(domain.options, domain.anatomy, domain.cats.length, domain.lineFloat !== undefined);
  const content = mode === 'all' || mode === 'extremes' ? contentOf(domain, 'point', ['absolute']) : null;
  // A point options.anomaly flagged prints its value in every mode, as a flagged column does.
  const flaggedContent = contentOf(domain, 'point', ['absolute']);
  const netLine = lineOfNets(domain);
  const anomaly = domain.anomaly;
  const flaggedAt = (s: { id: string }, ci: number) => anomaly?.seriesId === s.id && anomaly.model.flagByCategory.has(domain.cats[ci]!.id);
  // A one-point run stays: its point is the distance an isolated value keeps to its own series.
  const strokesOf = new Map(geometry.plans.map((plan) => [plan.s.id, plan.runs.filter((run) => run.length > 0).map((run) => drawnStroke(run, plan.interpolation))] as const));
  const queriesOf = new Map([...strokesOf.values()].flat().map(stroke => [stroke, preparePolyline(stroke)]));
  for (const { s, pts } of geometry.plans) {
    const own = strokesOf.get(s.id)!;
    const others = [...strokesOf].flatMap(([id, runs]) => (id === s.id ? [] : runs));
    const ownQueries = own.map(stroke => queriesOf.get(stroke)!);
    const otherQueries = others.map(stroke => queriesOf.get(stroke)!);
    const values = pts.map((point) => s.vals[point.ci]!.v!);
    const [min, max] = [minOf(values), maxOf(values)];
    for (const point of pts) {
      // The ends are the endpoint pass's; this is what sits between them.
      if (area.first.get(s.id)?.ci === point.ci || area.last.get(s.id)?.ci === point.ci) continue;
      const cell = s.vals[point.ci]!;
      const override = cell.labelOverride;
      const extreme = cell.v === min || cell.v === max;
      const flagged = flaggedContent !== null && override === undefined && flaggedAt(s, point.ci);
      const net = netLine?.id === s.id && netLine.at.has(point.ci);
      const engine = (content !== null && override === undefined && (mode === 'all' || extreme)) || flagged || net;
      if (typeof override !== 'string' && !engine) continue;
      const category = domain.cats[point.ci]!;
      const valueFmt = domain.valueFmtOf(s, cell);
      const { text: composed, shows } = typeof override === 'string'
        ? composeWithShows(override, domain, ['absolute'], { abs: cell.v ?? 0, isPct: cell.isPct }, category.label ?? category.id, s.label, valueFmt)
        : composeWithShows(override, domain, (content ?? flaggedContent)!, { abs: cell.v, isPct: cell.isPct }, category.label ?? category.id, s.label, valueFmt);
      const text = typeof override === 'string' ? override.replace(/\$\{value\}/g, composed) : composed;
      if (!text) continue;
      // A net keeps the weight of a total, so it stands apart from the values of the parts around it.
      const font = net ? area.strongFont : labelFont;
      const size = env.measure(text, font);
      const below = sideAwayFrom(point, others) === 'below';
      const centeredX = Math.max(frame.plot.x, Math.min(point.x - size.width / 2, frame.plot.x + frame.plot.w - size.width));
      const aboveY = point.y - labelH - ABOVE_POINT_GAP;
      // Every anatomy value keeps one small offset over its point. Where the rising line clips the seat by a pixel or two, the
      // value lifts by just that much instead of a whole row (aboveShifted).
      const lift = domain.anatomy ? clearLift({ x: centeredX, y: aboveY, w: size.width, h: labelH }, strokes, labelH) : undefined;
      const free = [
        { slot: 'above', y: aboveY, penalty: below ? 1 : 0 },
        ...(lift ? [{ slot: 'aboveLifted', y: aboveY - lift, penalty: (below ? 1 : 0) + 0.25 }] : []),
        { slot: 'below', y: point.y + 5, penalty: below ? 0 : 1 },
        { slot: 'leftRaised', x: point.x - MARKER_R - 5 - size.width, y: point.y - labelH / 2 - 8, penalty: 1.5 },
        { slot: 'rightRaised', x: point.x + MARKER_R + 5, y: point.y - labelH / 2 - 8, penalty: 1.5 },
        { slot: 'aboveShifted', y: point.y - 2 * labelH - 9, penalty: 2 },
      ].sort((a, b) => a.penalty - b.penalty).flatMap(({ slot, x = centeredX, y, penalty }) => {
        return x >= frame.plot.x && x + size.width <= frame.plot.x + frame.plot.w && y >= frame.plot.y && y + labelH <= frame.plot.y + frame.plot.h
          ? [{ slot, rect: { x, y, w: size.width, h: labelH }, penalty }]
          : [];
      });
      const clear = nearerOwnLine(clearOfStrokes(free, strokes), ownQueries, otherQueries);
      // A line over columns has no free air above its interior points, so the
      // same on-column fallback the end labels use follows the free slots:
      // the label lands on the column with a backing rather than nowhere.
      const slots = domain.columns.length > 0
        ? [...clear, ...clear.map((candidate) => ({ ...candidate, slot: `${candidate.slot}OnColumn`, penalty: candidate.penalty + 10, needsBacking: true, overColumns: true }))]
        : clear;
      const lifts: SlotCandidate[] = [];
      for (let dy = 0; dy < labelH + 4; dy += 2) lifts.push({ slot: 'aboveLifted', rect: { x: centeredX, y: aboveY - dy, w: size.width, h: labelH }, penalty: 0 });
      geometry.valueLifts?.set(`point:${s.id}:${category.id}`, () => nearerOwnLine(clearOfStrokes(lifts, strokes), ownQueries, otherQueries));
      requests.push({
        id: `point:${s.id}:${category.id}`,
        kind: 'point',
        role: composedTextRole(text),
        owner: { seriesId: s.id, categoryId: category.id },
        text,
        ...(shows ? { shows } : {}),
        lines: [text],
        typeRole: 'label', font, ...(net ? { fontStep: font } : {}),
        priority: cell.priority ?? (net ? PRIORITY.grandTotal : engine && extreme ? PRIORITY.extreme : PRIORITY.interior) + (env.highlights.has(s.id) || env.highlights.has(category.id) ? PRIORITY.highlightBonus : 0),
        ...(env.highlights.has(s.id) || env.highlights.has(category.id) ? { keepWhenDense: true as const } : {}),
        candidates: withinOneFill(slots, fills),
      });
    }
  }
}

/**
 * A value the solver seated a whole row over its point comes down to the least lift that is free. It moves
 * after every label has its seat, so no other label loses one.
 */
export function lowerLiftedValues(solved: SolveResult, geometry: ComboMarkGeometry, occupied: OccupiedIndex, ctx: SolveCtx, fontSize: number): void {
  const raised = solved.placed.filter((label) => label.hidden === undefined && !label.pinned && label.slot.startsWith('aboveShifted')
    && geometry.valueLifts.has(label.id) && ctx.labelOffsets?.[label.id] === undefined);
  if (raised.length === 0) return;
  const model = pointOwnership(ctx.pointOwnership!);
  for (const label of raised) {
    const own = model.pointOf(label.owner.seriesId, label.owner.categoryId)!;
    const gap = valueLabelGap(ctx.canvas!.w, fontSize) - 2;
    const mine = (claim: OccupiedClaim) => claim.kind === 'label' && sameOwner(claim.owner, label.owner);
    const blocks = (rect: Rect) => (claim: OccupiedClaim) => !mine(claim) && !(claim.kind === 'mark'
      && (claim.owner.seriesId === label.owner.seriesId || label.slot.includes('OnColumn') && isColumnPart(claim.part) && rectContains(claim.rect, rect, 0)));
    const seat = geometry.valueLifts.get(label.id)!().find(({ rect }) => readsAsOwnPoint(rect, own, model, fontSize)
      && !occupied.some(rect, 2, blocks(rect))
      && !occupied.some({ ...rect, x: rect.x - gap, w: rect.w + 2 * gap }, 2, (claim) => claim.kind === 'label' && !mine(claim)));
    if (!seat) continue;
    moveLabel(occupied, label, seat.rect, { ...label.rect, h: own.y - label.rect.y });
    label.slot = label.slot.replace(/^aboveShifted/, seat.slot).replace(/Led$/, '');
  }
}

/** Takes the claims of a placed label back. */
function releaseLabel(occupied: OccupiedIndex, label: PlacedLabel, held = label.rect): void {
  for (const claim of occupied.hitsWhich(held, 0)) if (claim.kind === 'label' && sameOwner(claim.owner, label.owner)) occupied.release!(claim);
}

/** Moves a placed label from the room it holds to a free one. */
function moveLabel(occupied: OccupiedIndex, label: PlacedLabel, rect: Rect, held?: Rect): void {
  releaseLabel(occupied, label, held);
  occupied.claim(rect, 'label', label.owner);
  label.rect = rect;
  delete label.leader;
}

/** Seats a few labels again among the labels already placed. It keeps the new seats only when none of the labels is lost, and `wanted` prints. */
function reseat(solved: SolveResult, requests: LabelRequest[], occupied: OccupiedIndex, ctx: SolveCtx, wanted?: string): boolean {
  const ids = new Set(requests.map((request) => request.id));
  const before = solved.placed.filter((label) => ids.has(label.id));
  const printed = before.filter((label) => label.hidden === undefined);
  if (printed.some((label) => label.pinned || label.leader)) return false;
  for (const label of printed) releaseLabel(occupied, label);
  const again = solveLabels(requests, occupied, ctx);
  const after = new Map(again.placed.map((label) => [label.id, label] as const));
  if (printed.some((label) => after.get(label.id)?.hidden !== undefined) || (wanted !== undefined && after.get(wanted)?.hidden !== undefined)) {
    for (const label of again.placed) if (label.hidden === undefined) releaseLabel(occupied, label);
    for (const label of printed) occupied.claim(label.rect, 'label', label.owner);
    return false;
  }
  // The height searches still see a value gained here as hidden, so it never makes the chart shorter.
  for (const label of before) if (label.hidden !== undefined && after.get(label.id)!.hidden === undefined)
    (after.get(label.id) as DigitSeated)[DIGIT_SEAT] = { ...(label.kind === 'point' ? { noted: false, hidden: true } : { noted: label.hidden !== 'redundant' || label.owed === true }), lineH: label.rect.h };
  solved.placed = solved.placed.map((label) => after.get(label.id) ?? label);
  solved.decisions = [...solved.decisions.filter((decision) => !ids.has(decision.labelId)), ...again.decisions];
  solved.warnings = solved.warnings.filter((warning) => warning.code !== 'label-hidden' || after.get(String(warning.detail?.labelId))?.hidden !== undefined || !after.has(String(warning.detail?.labelId)));
  return true;
}

/**
 * A line value without a seat takes the seat of a segment value in its column when that value fits elsewhere in its
 * segment. It moves after every label has its seat, so no other value is lost.
 */
export function seatLineValuesOverSegments(solved: SolveResult, requests: LabelRequest[], geometry: ComboMarkGeometry, occupied: OccupiedIndex, ctx: SolveCtx): void {
  const placed = new Map(solved.placed.map((label) => [label.id, label] as const));
  for (const request of requests) {
    if (request.kind !== 'point' || placed.get(request.id)?.hidden !== 'collision' || ctx.labelOffsets?.[request.id] !== undefined) continue;
    const values = requests.filter((other) => other.kind === 'segment' && !other.redundant && other.owner.categoryId === request.owner.categoryId);
    if (values.length === 0) continue;
    const candidates = geometry.segmentYields.get(request.id)?.() ?? request.candidates;
    if (!values.some((value) => value.candidates.length > 1 && candidates.some((seat) => rectsOverlap(seat.rect, placed.get(value.id)!.rect, 2)))) continue;
    const first = { ...request, candidates, priority: maxOf(values.map((value) => value.priority)) + 1 };
    if (reseat(solved, [first, ...values], occupied, ctx, request.id)) solved.placed.find((label) => label.id === request.id)!.priority = request.priority;
  }
}

/** The least air between the figures of a stack total and its column, a line or a line point. */
const TIGHT_TOTAL_GAP = 2;

/**
 * A stack total inside its top part reads as that part's value. Where a line leaves less room over the stack than
 * the usual seat needs, the total stands closer over it, measured on its figures, and the part takes its seat back.
 * It moves after every label has its seat, so no label is lost, and it stays inside where the figures do not fit either.
 */
export function raiseStackTotals(solved: SolveResult, requests: LabelRequest[], domain: ComboDomain, area: ComboArea, geometry: ComboMarkGeometry, occupied: OccupiedIndex, ctx: SolveCtx): void {
  if (domain.columns.length < 2 || hasLabelPosition(domain.options)) return;
  const inside = solved.placed.filter((label) => label.id.startsWith('grandTotal:') && label.hidden === undefined && !label.pinned
    && label.slot.startsWith('insideEnd') && label.lines.length === 1 && ctx.labelOffsets?.[label.id] === undefined);
  if (inside.length === 0) return;
  const strokes = comboStrokes(geometry).map(preparePolyline);
  const points = geometry.plans.flatMap((plan) => plan.pts);
  for (const label of inside) {
    const ci = domain.cats.findIndex((c) => c.id === label.owner.categoryId);
    if (domain.totalColumns[ci] || domain.posTop[ci]! <= 0) continue;
    const top = area.y(domain.posTop[ci]!);
    const font = label.font ?? area.labelFont;
    const cap = ctx.measure!.capHeight?.(font) ?? font.size * 0.72;
    // The figures stand in the middle of their line box.
    const air = (label.rect.h - cap) / 2;
    // On or over a reference mark, the total would read as the reference value.
    const under = maxOf(geometry.marks.referenceTicks.flatMap(({ categoryId, rect }) => categoryId === label.owner.categoryId && rect.y < top ? [rect.y + rect.h] : []));
    for (let gap = air + 3; gap >= TIGHT_TOTAL_GAP; gap -= 0.5) {
      const rect = { ...label.rect, y: top - gap - cap - air };
      const figures = { ...rect, y: top - gap - cap, h: cap };
      if (figures.y < under + TIGHT_TOTAL_GAP || strokes.some((stroke) => stroke.hits(figures, TIGHT_TOTAL_GAP))
        || points.some((point) => markerGap(figures, point, MARKER_R) < TIGHT_TOTAL_GAP)
        || occupied.some(figures, 2, (claim) => claim.kind !== 'mark' && !(claim.kind === 'label' && sameOwner(claim.owner, label.owner)))) continue;
      moveLabel(occupied, label, rect);
      label.slot = 'aboveStackTight';
      label.ink = { token: 'ink' };
      delete label.backing;
      reseat(solved, requests.filter((request) => request.kind === 'segment' && request.owner.categoryId === label.owner.categoryId), occupied, ctx);
      break;
    }
  }
}

/**
 * A column value over a reference mark above its column reads as the reference value, so it goes into its column.
 * It moves after every label has its seat, so no label is lost, and it stays where the column has no free seat.
 */
export function seatColumnValuesUnderReferences(solved: SolveResult, requests: LabelRequest[], domain: ComboDomain, area: ComboArea, geometry: ComboMarkGeometry, occupied: OccupiedIndex, ctx: SolveCtx): void {
  if (domain.columns.length !== 1 || hasLabelPosition(domain.options)) return;
  for (const { categoryId, rect } of geometry.marks.referenceTicks) {
    const label = solved.placed.find((placed) => placed.id === `grandTotal:${categoryId}`);
    if (label?.slot !== 'aboveStackShifted' || label.hidden !== undefined || ctx.labelOffsets?.[label.id] !== undefined) continue;
    const middle = rect.y + rect.h / 2;
    if (middle < label.rect.y + label.rect.h || middle > area.y(domain.posTop[domain.cats.findIndex((c) => c.id === categoryId)]!)) continue;
    const request = requests.find((other) => other.id === label.id)!;
    reseat(solved, [{ ...request, candidates: request.candidates.filter((seat) => seat.slot.startsWith('insideEnd')) }], occupied, ctx);
  }
}

const growthBlockHeight = (oneLine: boolean, lineH: number): number => oneLine ? lineH : lineH + 2 + lineH;

/** Whether the statements of percent columns need more height than the plot has. */
export function growthOverflows(env: ComboEnv, area: ComboArea): boolean {
  const growth = area.growth;
  if (!growth?.items.some((item) => item.level !== undefined)) return false;
  const n = growth.items.length;
  return n * growthBlockHeight(growth.oneLine, env.measure('0', growth.font).height) + (n - 1) * 4 > area.plot.h;
}

/**
 * The growth of both series beyond the right ticks, each statement level
 * with its series' last value. Figure and name stand on one line ("+128% Units sold") where it fits; otherwise the name
 * goes under the figure. Blocks that would touch
 * are pushed apart downward in value order, keeping 4px. Those of percent columns move up again where the last would end under the plot.
 */
function growthLabels(env: ComboEnv, area: ComboArea, requests: LabelRequest[]): void {
  const growth = area.growth;
  if (!growth) return;
  const lineH = env.measure('0', growth.font).height;
  // The solver keeps 2px between labels, so the name sits 2px under its figure.
  const blockH = growthBlockHeight(growth.oneLine, lineH);
  const placed = growth.items
    .map((item) => ({ item, y: (item.axis === 'secondary' ? area.y2 : area.y)(item.level ?? item.last) - lineH / 2 }))
    .sort((a, b) => a.y - b.y);
  let floor = -Infinity;
  for (const entry of placed) {
    entry.y = Math.max(entry.y, floor);
    floor = entry.y + blockH + 4;
  }
  // Only the statements of percent columns move up: they fit the plot (growthOverflows), and a pair keeps its places.
  let ceiling = area.plot.y + area.plot.h;
  for (const entry of growth.items.some((item) => item.level !== undefined) ? [...placed].reverse() : []) {
    entry.y = Math.min(entry.y, ceiling - blockH);
    ceiling = entry.y - 4;
  }
  for (const { item, y } of placed) {
    const text = growth.oneLine ? growthLine(item) : item.text;
    const valueW = env.measure(text, growth.font).width;
    requests.push({
      // A figure with its name is prose; the figure alone a value.
      id: `growth:${item.seriesId}`, claimIds: [`growth:${item.seriesId}`], kind: 'annotation', role: growth.oneLine ? composedTextRole(text) : 'value', owner: { seriesId: item.seriesId },
      text, lines: [text], typeRole: 'label', font: growth.font, fontStep: growth.font, priority: PRIORITY.grandTotal,
      candidates: [{ slot: 'growth', rect: { x: growth.x, y, w: valueW, h: lineH }, penalty: 0 }],
    });
    // A statement without a text twin keeps the full name; one with a text twin takes the short one.
    const name = item.textPaint ? item.short : item.name;
    if (growth.oneLine || !name) continue;
    const nameW = env.measure(name, growth.font).width;
    requests.push({
      id: `growth:${item.seriesId}:name`, kind: 'annotation', owner: { seriesId: item.seriesId },
      text: name, lines: [name], typeRole: 'label', font: growth.font, fontStep: growth.font, priority: PRIORITY.grandTotal,
      candidates: [{ slot: 'growthName', rect: { x: growth.x, y: y + lineH + 2, w: nameW, h: lineH }, penalty: 0 }],
    });
  }
}

/**
 * The growth statements take their series' text twin, figure
 * and name alike. Without one (a multi-column stack) the
 * figure takes the ink role and the name under it the muted ink.
 */
export function applyGrowthInk(labels: PlacedLabel[], area: ComboArea): void {
  const items = area.growth?.items ?? [];
  const twinOf = new Map<string, Paint>(items.flatMap((item) => (item.textPaint ? [[item.seriesId, item.textPaint] as const] : [])));
  const inkOf = new Map<string, 'ink' | 'inkMuted'>(items.map((item) => [`growth:${item.seriesId}`, item.ink]));
  for (const label of labels) {
    if (!label.id.startsWith('growth:')) continue;
    const twin = label.owner?.seriesId !== undefined ? twinOf.get(label.owner.seriesId) : undefined;
    label.ink = twin ?? { token: inkOf.get(label.id) ?? 'inkMuted' };
  }
}

/** Phase 3: every label request in solver order, then the two steps that read the committed claims. */
export function planComboLabels(
  env: ComboEnv,
  domain: ComboDomain,
  area: ComboArea,
  geometry: ComboMarkGeometry,
  paints: ComboPaints,
  warnings: LintWarning[],
  probeEndpoints?: (requests: LabelRequest[]) => boolean,
): LabelRequest[] | undefined {
  const { frame, band } = area;
  const rightAxisActive = domain.rightTicks.length > 0;
  // Each authored title sits over its own tick column.
  const anchored = anchorComboAxisTitles(area.axisTitles, {
    left: Number.isFinite(geometry.leftTickX) ? geometry.leftTickX : undefined,
    right: rightAxisActive ? area.rightTickX + area.rightAxisReserve - 10 : undefined,
    rightStart: rightAxisActive ? area.rightTickX : undefined,
  }, frame.plot);
  // Under a floated line the left ticks stop at the column band, so the left
  // title without a swatch sits over the band's top tick, not over the line.
  const bandTop = domain.lineFloat && domain.showPrimaryAxis ? area.y(domain.pticks[domain.pticks.length - 1]!) - env.measure('0', area.tickFont).height / 2 : undefined;
  const requests = anchored.map((request) => {
    const first = request.candidates[0];
    if (bandTop === undefined || request.id !== 'axis:primary:title' || area.axisTitles.swatches.has(request.id) || !first) return request;
    return { ...request, candidates: [{ ...first, slot: 'overBand', rect: { ...first.rect, y: bandTop - 4 - first.rect.h } }, ...request.candidates] };
  });
  segmentLabels(env, domain, area, geometry, paints, requests, warnings);
  // the drawn lines and column fills every line value keeps off or inside.
  const strokes = comboStrokes(geometry).map(preparePolyline);
  let lineYsByCat: number[][] | undefined;
  const lineYsAt = (ci: number): number[] => {
    if (!lineYsByCat) {
      lineYsByCat = domain.cats.map(() => []);
      for (const plan of geometry.plans) for (const point of plan.pts) lineYsByCat[point.ci]!.push(point.y);
    }
    return lineYsByCat[ci]!;
  };
  grandTotalLabels(env, domain, area, paints, requests, lineYsAt, strokes, geometry.marks.referenceTicks);
  // A total omitted by the row cannot state the scale. Select the visible axis
  // before planning line labels, unless an earlier staircase or period retry can win.
  if (!domain.showPrimaryAxis && domain.options.valueAxis?.show === undefined
    && domain.options.categoryLabels !== 'staircase' && !domain.cats.some(category => category.partial)
    && !(HOST_CLAIMS in domain.options) && hasCompleteTextWidths(env.measure)
    // Under annotations a left-out total that tries again after the other labels can still print.
    && requests.some(request => request.kind === 'grandTotal' && request.redundant
      && request.suppressedAs === 'density' && request.owed && !request.printedIn
      && (!domain.options.annotations?.length || !request.late && !request.rowPeak && !domain.options.labelPlacements?.[request.id]))) return undefined;

  if (hasLabelPosition(domain.options)) for (let i = 0; i < requests.length; i++) {
    const request = requests[i]!;
    const first = request.candidates[0];
    if (!first || !/^(segment|grandTotal):/.test(request.id)) continue;
    const ci = domain.cats.findIndex(cat => cat.id === request.owner.categoryId);
    const total = request.id.startsWith('grandTotal:');
    const single = total ? domain.totalColumns[ci] : undefined;
    const place = geometry.segments.find(segment => segment.ci === ci && segment.s.id === (total ? single?.id : request.owner.seriesId));
    if (!place) continue;
    const { s, si, v, rect } = place;
    const c = domain.cats[ci]!;
    const val = s.vals[ci]!;
    const positioned = positionBarLabel(request, domain.options, {
      rect, size: { width: first.rect.w, height: first.rect.h }, orientation: 'vertical', endPositive: v >= 0, zero: v === 0,
      edgeGap: total ? first.slot === 'insideTop' ? 4 : 8 : 4, fallback: total ? undefined : 'stack', muted: request.bodyInk !== undefined,
      insideFill: paints.inside(s, val, c, si), insidePaint: paints.cell(s, val, c, si), insidePattern: paints.pattern(s, val, c),
    });
    requests[i] = positioned === request ? request : { ...positioned, candidates: clearOfStrokes(positioned.candidates, strokes) };
  }

  const fills = geometry.segments.map((segment) => segment.rect);
  const segmentSeats = requests.flatMap((r) =>
    r.kind === 'segment' && !r.redundant && r.candidates[0]?.slot === 'insideCenter' ? [r.candidates[0].rect] : []);
  // End labels leave the total's first seat clear before the solver ranks them.
  const totalSeats = requests.flatMap((r) =>
    r.kind === 'grandTotal' && !r.redundant && r.candidates[0] ? [r.candidates[0].rect] : []);
  appendEndpointRequests(env, domain, area, geometry.plans, requests, strokes, fills, segmentSeats, totalSeats, geometry.segmentYields);
  const interiorAt = requests.length;
  // Only points in the latest category get the compact priority bonus. When
  // the endpoint pass owns all such points, interiors cannot change this probe.
  const latest = domain.cats.length - 1;
  const deferInterior = probeEndpoints !== undefined && (domain.options.mode !== 'compact'
    || domain.cats.findIndex(category => category.id === domain.cats[latest]?.id) === latest
      && geometry.plans.every(plan => plan.pts.at(-1)?.ci !== latest
        || area.last.get(plan.s.id)?.ci === latest || area.first.get(plan.s.id)?.ci === latest));
  if (!deferInterior) linePointLabels(env, domain, area, geometry, requests, strokes, fills);
  // A value may sit on an area where it clears that fill's edges by the solver's pad; another series' value keeps off a shaded one.
  seatValuesOnGround(requests, geometry.areaGrounds, 2, (ground) => paints.css(ground.paint), !shadesFills(domain.options.annotations ?? []), ['point', 'grandTotal']);
  referenceLabels(env, domain, area, geometry, paints, requests);
  growthLabels(env, area, requests);
  if (area.showCatTickRow) categoryLabels(domain, area, requests);
  placeCategoryTitle(area.catPlan, area.plot.x + area.plot.w, area.catRowY + 6, requests);
  rankValueLabels(requests, request => request.kind === 'grandTotal' && request.owner.categoryId !== undefined
    ? domain.stackTotals[request.owner.categoryId] : undefined, env.density, domain.options.labelPlacements,
    { categories: domain.cats.length, last: domain.options.mode === 'compact' ? domain.cats.at(-1)?.id : undefined, pitch: band.step, orientation: 'vertical', measure: env.measure });
  // Deferred interior points have
  // no density rank or fill treatment, so they can rejoin at their original position.
  if (probeEndpoints && !probeEndpoints(requests) && deferInterior) {
    const interior: LabelRequest[] = [];
    linePointLabels(env, domain, area, geometry, interior, strokes, fills);
    return [...requests.slice(0, interiorAt), ...interior, ...requests.slice(interiorAt)];
  }
  return requests;
}
