import { a11yDescription } from '../../a11yDescription';
import { chartString } from '../../strings/gantt';
import { defaultMeasurer, isCachedTextMeasurer } from '../../text';
import { structureCount } from '../../structureCounts';
import { withUnprintedClaims } from '../../claims/ids';
import { requestMemo } from '../../layoutPlan';
import { hasCompleteTextWidths } from '../../fontMetrics/injected';
import { currentSmallValues, formatScopeKey } from '../../formatPrecision';
import { staticFrame } from '../../footer';
/**
 * Gantt / timeline — consulting Gantt layout: a two-tier calendar header
 * chosen by span (years+quarters / quarters+months / months+ISO weeks),
 * activity rows with bars, chevrons, milestones, brackets, and shades, a
 * measured left label band with up to three text columns, anchor-resolved
 * item starts, optional weekend shading, and a dashed 'today' line.
 *
 * Slot vocabulary:
 *   activity (row labels + text columns): 'left'
 *   item bar/chevron/shade: 'insideCenter' → 'insideSlide:*' →
 *                           'insideStart' → 'insideEnd' → 'outsideRight' → 'outsideLeft'
 *                           (→ 'insideBacked' when the text never fit)
 *   item milestone: 'above' → 'below' within its row, then side seats,
 *                   'clusterLane' or 'milestoneLane'; crowded rows retry with
 *                   stacked flags before keeping a numbered key
 *   item bracket: 'above' → 'right' → 'belowInside'
 *   valueLine (today): 'aboveLine' → 'aboveLineLeft' → 'aboveLineRight'
 *
 * `layoutGantt` runs five phases, each a function from typed structs
 * to one new struct:
 *   1. domain and scales: `resolveGanttDomain` (domain.ts), then
 *      `ganttFrame` and `ganttBody` (plot.ts);
 *   2. mark geometry: `layoutGanttMarks` (marks.ts);
 *   3. label planning: `planGanttLabels` (labels.ts);
 *   4. annotations: `layoutGanttAnnotations` (events.ts), the event rules and
 *      the today line gantt draws itself; then `solveLabels`;
 *   5. geometry assembly: `assembleGanttGeometry`.
 * No phase touches the run's OccupiedIndex. The frame, the marks and the
 * annotations claim into fresh indexes of their own; this function commits
 * them in order before the solver reads the run's index.
 */

import { labelsToNodes } from '../../label/emit';
import { commitClaims, createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import { leaderPieces, solveLabels, type SolveResult } from '../../label/solver';
import { authoredFootnoteCount, type FrameResult, type InternalFootnoteOptions } from '../../frame';
import { disclosureNote, disclosuresShown } from '../../notes';
import { rectContains, rectsOverlap, segmentHitsRect, type Rect } from '../../geometry';
import { resolveSize } from '../../normalize/shared';
import { rowDrivenHeight } from '../../rowCanvas';
import { ACCEPTANCE_PROBE, CARD_HEIGHT_MEMO, cardReferenceHeight, fitsSize, FORCE_COMPACT, heightOmitted, rowSizing, sameContent, sideKeyGivesWay } from '../../sizing';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { getChart } from '../../registry';
import { AUTO_LEGEND } from '../../legendPolicy';
import { contrastInkPaint, layoutStepKey, panelTypeClass } from '../../theme';
import type { Id } from '../../types/cell';
import type { GanttData, GanttItem } from '../../types/data';
import type { BaseOptionsFor, LabelKind, LabelContent } from '../../types/options';
import type { Geometry, LintWarning, PlacedLabel, SceneNode } from '../../types/scene';
import { dayNum } from './calendar';
import { resolveGanttDomain, resolveGanttEnv } from './domain';
import { badgeFill, badgeLevels, layoutGanttAnnotations, ruleNodes, type GanttAnnotationLayer } from './events';
import { flagRowPitch, ganttSpanBlockers, planGanttLabels, planRowFlags, runsAlongBar } from './labels';
import { flagRowItems, ganttPaints, layoutGanttMarks, type GanttMarkGeometry } from './marks';
import { COLUMN_PLAN, columnPlan, ganttColumnWarnings, resolveGanttColumns, type GanttColumnOverride, type GanttColumnPlan } from './columns';
import { BADGE_LEVELS, LABEL_PAD, MIN_ROW_H, NO_LANE, NO_YEARS, rowTextFloor, RULE_LABEL_GAP, YEAR_DAYS, type GanttBand, type GanttBody, type GanttDomain, type GanttEnv } from './model';
import { COLUMN_CAP, ganttBody, ganttFrame, type GanttFrameMeasurements, MINIMUM_TIMELINE, STACKED_LANE_FLOOR } from './plot';
import { maxOf, pushAll } from '../../arrays';

/** Per-chart options, declared through optionsSchema. */
export interface GanttOptions extends Omit<BaseOptionsFor<'gantt'>, 'labels' | 'format'> {
  /** Gantt formats calendar dates through its date options. */
  format?: never;
  /** Item category selects its name; absolute (or legacy value) selects its date. */
  labels?: false | (Partial<Record<Exclude<LabelKind, 'item'>, boolean | LabelContent>> & {
    item?: boolean | (LabelContent[number] | 'value')[];
  });
  /** ISO date — dashed vertical 'today' line with a label on top. */
  today?: string;
  /** Tint the elapsed era from the visible start through today. Default true when today renders. */
  elapsed?: boolean;
  /** Sat/Sun background bands; only rendered at week granularity. Default false. */
  weekends?: boolean;
  /** Alternate-row faint background tint. Default false. */
  rowTint?: boolean;
  /** Headers for the existing cols positions, up to three. Extra headers without a column are ignored. */
  colHeaders?: string[];
  /** Per-column settings: `name`, `meta0`, `meta1`, `meta2`. The stacked form reads only `label`. */
  columnOverrides?: Record<string, GanttColumnOverride>;
  /** Order of the `meta` and `plot` blocks; the name column stays first. The stacked form ignores it. */
  columnOrder?: string[];
  /** Calendar head and span. */
  calendar?: {
    /** 'isoWeek' (default): week cells read "W11". 'startDay': the day of the month each week cell starts on. Week granularity only. */
    weeks?: 'isoWeek' | 'startDay';
    /** 'periods' (default): whole calendar periods. 'data': from the first item to the later of the last item end and today. */
    span?: 'periods' | 'data';
  };
}

/** Minor calendar unit of the header (major is derived from it). */
export type GanttGranularity = 'weeks' | 'months' | 'quarters';

export interface GanttMarks {
  rows: {
    id: Id;
    y: number;
    h: number;
    itemNodes: { id: Id; kind: GanttItem['kind']; nodeId: Id; rect: Rect; start: string; end: string }[];
    cadenceNodes: { date: string; marker: 'diamond' | 'triangle'; nodeId: Id; rect: Rect }[];
  }[];
  headerRect: Rect;
}

export interface GanttDerived {
  /** Rendered (padded) calendar span, ISO dates, end inclusive. */
  span: { start: string; end: string };
  granularity: GanttGranularity;
}

/** Placed labels to text nodes, each in the font its request was measured in. */
function labelNodes(env: GanttEnv, domain: GanttDomain, labels: PlacedLabel[]) {
  const { strong, tick, headerMajor, label } = env.fonts;
  const rowIndent = new Map(domain.rows.map((r) => [r.id, r.indent]));
  // A row's sublabel prints muted under (or after) its name.
  const badges = new Map(domain.events.filter((event) => event.badge).map((event) => [`event:${event.id}`, badgeFill(event)]));
  const nodes = labelsToNodes(env.theme, labels, (l) =>
    l.kind === 'valueLine' || badges.has(l.id)
      ? strong
      : l.id.startsWith('event:')
        ? tick
      : l.id.startsWith('colHeader:')
        ? headerMajor
      : l.kind === 'activity' && !l.id.startsWith('col:') && !l.id.startsWith('sublabel:')
          ? (rowIndent.get(l.owner.categoryId ?? '') ?? 0) === 0
            ? strong
            : label
          : label,
  );
  // A rule's label is muted like the rule it names.
  const rules = new Set(domain.rows.flatMap((row) => row.items.filter((it) => it.kind === 'rule').map((it) => it.id)));
  // A badge label reads on its filled circle.
  return nodes.map((node) => node.t !== 'text' ? node
    : badges.has(node.id.replace(/^label:/, '')) ? { ...node, ink: contrastInkPaint(badges.get(node.id.replace(/^label:/, ''))!) }
    : node.id.startsWith('label:sublabel:') || (node.part === 'item' && rules.has(node.owner.segmentId ?? '')) ? { ...node, ink: { token: 'inkMuted' as const } } : node);
}

const spills = (label: PlacedLabel, bar: Rect): boolean => label.slot === 'insideBacked' && !rectContains(bar, label.rect);

/** The draws in the stacked form: layoutAuthoredColumns reads which form the spec without its settings takes. */
const stackedForms = new WeakSet<Geometry<GanttMarks, GanttDerived>>();
/** The table-form draws with a column that only larger type lets past the cap of small type. */
const wideColumnForms = new WeakSet<Geometry<GanttMarks, GanttDerived>>();
// Internal trials compare labels, widths and warnings. Only the selected trial exports a scene.
const trialScenes = new WeakMap<Geometry<GanttMarks, GanttDerived>, () => SceneNode[]>();
// The height the rows of a layout take on an open canvas of a given height.
const rowHeights = new WeakMap<Geometry<GanttMarks, GanttDerived>, (height: number) => number | undefined>();
// The draw that lists the hidden milestone names of a layout in its notes.
const unlistedNames = new WeakMap<Geometry<GanttMarks, GanttDerived>, () => Geometry<GanttMarks, GanttDerived>>();

/** Phase 5: the scene in paint order, the sizing record, the axis ticks and the accessible description. */
function assembleGanttGeometry(input: {
  env: GanttEnv;
  domain: GanttDomain;
  frame: FrameResult;
  band: GanttBand;
  body: GanttBody;
  geometry: GanttMarkGeometry;
  annotated: GanttAnnotationLayer;
  solved: SolveResult;
  occupied: OccupiedIndex;
  warnings: LintWarning[];
  keyRowHeight: number;
  cardHeight?: number;
  flagRows: ReadonlySet<string>;
}): Geometry<GanttMarks, GanttDerived> {
  const { env, domain, frame, band, body } = input;
  let { solved } = input;
  const { size, options } = env;
  // Keep the selected layout and every other label seat. Retry an arrow
  // name with no seat as well as a span name that touches a diamond or tip,
  // or crowds an outside name.
  const spans = new Map(input.geometry.rows.flatMap(row => {
    return row.items.filter(item => ['bar', 'chevron', 'shade'].includes(item.it.kind))
      .map(item => [item.it.id, { row, item }] as const);
  }));
  const unsafe = new Set(solved.placed.filter(label => {
    const span = spans.get(label.owner.segmentId ?? '');
    if (label.pinned || !span) return false;
    // Keep milestone flag selection unchanged: this retry uses a row with no milestones.
    // A span name that an event or today rule hid retries inside its mark, across the rule.
    if (label.hidden) return label.hidden === 'collision' && ((span.item.it.kind === 'chevron'
      && !span.row.items.some(item => item.it.kind === 'milestone')) || body.ruleClaims.length > 0);
    // A name backed over a bar it is wider than spills past it: it retries for a seat beside the bar. So does a name left of the timeline, where it reads as a part of the row name.
    return spills(label, span.item.rect) || label.rect.x < body.bodyX || ganttSpanBlockers(span.row, { id: span.item.it.id, rect: label.rect })
      .some(rect => rectsOverlap(label.rect, rect, 2)) || (!rectContains(span.item.rect, label.rect)
        && solved.placed.some(other => other !== label && !other.hidden && other.kind === 'item'
          && other.owner.categoryId === label.owner.categoryId
          && label.rect.y < other.rect.y + other.rect.h && label.rect.y + label.rect.h > other.rect.y
          && rectsOverlap(label.rect, other.rect, 12)));
  }).map(label => label.id));
  if (unsafe.size) {
    const owners = new Set(solved.placed.filter(label => unsafe.has(label.id)).map(label => label.owner.segmentId));
    const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }, 'gantt-label-pass');
    for (const claim of input.occupied.snapshot()) {
      if (claim.kind === 'label' && owners.has(claim.owner.segmentId)) continue;
      occupied.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
    }
    const kept = solved.placed.filter(label => !label.hidden && !unsafe.has(label.id));
    const leaders = kept.flatMap(label => label.leader ? leaderPieces(label.leader.d, 64) : []);
    const requests = planGanttLabels(env, domain, band, body, input.geometry, ganttPaints(env, domain.rows), new Map(), input.flagRows, kept.map(label => label.rect), true, env.measure === defaultMeasurer ? unsafe : undefined)
      .filter(request => unsafe.has(request.id)).map(request => ({ ...request,
        candidates: request.candidates.filter(candidate => !leaders.some(([a, b]) => segmentHitsRect(a, b, candidate.rect, 2))),
      }));
    const repair = solveLabels(requests, occupied, {
      focus: options.focus, density: 'full', pins: {}, measure: env.measure, plot: body.plot,
      canvas: { x: 0, y: 0, w: size.width, h: size.height }, darkInk: env.theme.color.ink, lightInk: env.theme.color.inkInverse, labelPad: LABEL_PAD,
    });
    // A hidden arrow name that still finds no seat stays hidden, and a backed name keeps its seat; neither undoes the other repairs.
    const retried = new Set(solved.placed.filter(label => unsafe.has(label.id) && (label.hidden || label.rect.x < body.bodyX || spills(label, spans.get(label.owner.segmentId ?? '')!.item.rect))).map(label => label.id));
    if (repair.placed.length === unsafe.size && repair.placed.every(label => !label.hidden || retried.has(label.id))) {
      const moved = new Map(repair.placed.filter(label => !label.hidden).map(label => [label.id, label]));
      solved = { ...solved, placed: solved.placed.map(label => moved.has(label.id) ? { ...label, halo: undefined, ...moved.get(label.id)!, hidden: undefined } : label),
        decisions: [...solved.decisions.filter(decision => !moved.has(decision.labelId)),
          ...repair.decisions.filter(decision => moved.has(decision.labelId))] };
      input.occupied = occupied;
      input.warnings.push(...repair.warnings);
    }
  }
  for (const label of solved.placed) {
    if (label.hidden !== 'collision' || spans.get(label.owner.segmentId ?? '')?.item.it.kind !== 'chevron') continue;
    input.warnings.push({ code: 'gantt-arrow-label-hidden', severity: 'warn', owner: label.owner,
      message: `Arrow name '${label.text}' has no clear label seat at this size`,
      suggest: 'increase chart width or shorten the arrow name' });
  }
  const { rows, granularity, d0Day, d1Day, milestones } = domain;
  const n = rows.length;
  const { colWs } = body.columns;
  const laneLabelW = milestones.laneLabelW;
  // The elapsed band is a wash with no label: it prints no text. Neither does a today line or event whose label a switch turned off.
  const drawScene = () => [...frame.nodes, ...gridAroundLabels([...input.geometry.nodes, ...input.annotated.nodes], solved.placed, spans), ...labelNodes(env, domain, solved.placed)];
  const assembled: Geometry<GanttMarks, GanttDerived> = withUnprintedClaims<Geometry<GanttMarks, GanttDerived>>({
    type: 'gantt',
    size,
    sizing: rowSizing('gantt', size, {
      chromeH: size.height - band.bodyH,
      minimumRowsH: band.stacked
        ? n * Math.max(STACKED_LANE_FLOOR, input.keyRowHeight) + rows.filter((row) => !row.shared || band.sharedLine).length * band.nameLineH
        : body.rowLabels.reduce((sum, label) => sum + Math.max(MIN_ROW_H, input.keyRowHeight, rowTextFloor(label)), 0),
      naturalRowsH: Math.max(band.naturalRowsH, (input.cardHeight ?? 0) - (size.height - band.bodyH)),
      minWidth: band.stacked ? size.width - body.inner.w + Math.max(80, band.stackedLineW) : size.width - body.inner.w + body.minimumLabelBandW + 12 + colWs.reduce((sum, width) => sum + width, 0) + (colWs.length ? body.metaGap : 0) + 80 + (laneLabelW && options.mode !== 'compact' ? body.laneGap + laneLabelW : 0),
    }),
    plot: body.plot,
    scene: env.measure === defaultMeasurer ? [] : drawScene(),
    labels: solved.placed,
    axes: [
      {
        axis: 'x',
        ticks: domain.minorStarts.map((s) => ({
          at: env.formatDate(Math.max(dayNum(s), d0Day), 'yyyy-MM-dd'),
          pos: body.x(Math.max(dayNum(s), d0Day)),
        })),
      },
    ],
    annotations: [...input.geometry.elapsed, ...input.annotated.placed],
    legend: frame.legend,
    frame: frame.frame,
    marks: input.geometry.marks,
    derived: {
      span: {
        start: env.formatDate(d0Day, 'yyyy-MM-dd'),
        end: env.formatDate(d1Day - 1, 'yyyy-MM-dd'),
      },
      granularity,
    },
    a11y: a11yDescription(env.options, 'Gantt', [structureCount('activities', rows.filter(row => !row.shared).length, undefined, env.options)], {
      counts: [...domain.rows.flatMap(row => row.cadence ? [structureCount('events', row.cadence.events.length, chartString(options, 'cadenceEvents', { v1: row.cadence.events.length }))] : [])],
      titleCounts: [structureCount('activities', rows.filter(row => !row.shared).length, undefined, env.options)],
    }),
    warnings: input.warnings,
    debug: { occupied: input.occupied.snapshot(), decisions: solved.decisions },
  }, [...input.geometry.elapsed, ...input.annotated.placed.filter((annotation) => !annotation.labelId)].map((annotation) => `annotation:${annotation.id}`));
  if (env.measure === defaultMeasurer) trialScenes.set(assembled, drawScene);
  if (band.stacked) stackedForms.add(assembled);
  else if (env.fonts.label.size > 13 && maxOf(colWs) > COLUMN_CAP + 10) wideColumnForms.add(assembled);
  return assembled;
}

/**
 * A line never touches text. A calendar gridline or today line passes a
 * drawn label (a status word, a row name, an owner) with a gap, as the today line passes the
 * period names of the head (ruleNodes). The shared pass in markVisibility breaks only a line
 * that runs through the glyphs; a line within 2 px of a label's edge breaks here.
 */
function gridAroundLabels(nodes: readonly SceneNode[], placed: SolveResult['placed'], spans: ReadonlyMap<string, { item: { rect: Rect } }>): SceneNode[] {
  const labels = placed.filter((label) => !label.hidden);
  if (labels.length === 0) return [...nodes];
  const grid = labels.map((label) => label.rect);
  // An event or today rule breaks over the whole mark a name sits in (a dash
  // left above or below the text reads as a speck), else 2 px above and below the name.
  const rules = labels.map((label) => {
    const mark = spans.get(label.owner.segmentId ?? '')?.item.rect;
    return mark && rectContains(mark, label.rect) ? { ...label.rect, y: mark.y, h: mark.h } : { ...label.rect, y: label.rect.y - 1, h: label.rect.h + 2 };
  });
  return nodes.flatMap((node) => {
    if (node.t !== 'line' || (node.part !== 'grid' && node.part !== 'todayLine' && node.part !== 'eventRule') || node.x1 !== node.x2) return [node];
    const { x1, y1, y2, id, t: _t, x2: _x2, ...style } = node;
    // The snapshot rule needs visible air beside a name, including after a
    // line-on-fill repaint. Grid rules keep their existing gap.
    const gap = node.part === 'grid' ? 2 : RULE_LABEL_GAP[node.part];
    const near = (node.part === 'grid' ? grid : rules).filter((rect) => x1 >= rect.x - gap && x1 <= rect.x + rect.w + gap && rect.y < Math.max(y1, y2) && rect.y + rect.h > Math.min(y1, y2));
    if (!near.length) return [node];
    const pieces = ruleNodes(id, x1, Math.min(y1, y2), Math.max(y1, y2), near.map(rect => ({ ...rect, x: rect.x - gap + 2, w: rect.w + 2 * (gap - 2) })), style);
    return node.part === 'grid' ? pieces : pieces.map((piece, index) => index ? { ...piece, id: `${id}:label:${index}` } : piece);
  });
}

// The registry tries full before compact. Keep that full context so a wider
// reference does not inherit compact spacing or minimal label density.
const fullCardOptions = new WeakMap<GanttData, GanttOptions>();

/** Rows that retry with stacked milestone flags; the lane height each needs, whether unused flag height is already trimmed, whether the rows keep their height, and whether the milestone lane stays or goes. */
interface FlagPass { rows: ReadonlySet<string>; pitch?: ReadonlyMap<string, number>; trimmed?: boolean; flat?: boolean; lane?: boolean | 'off' }

interface GanttPreparation {
  frameMeasurements?: GanttFrameMeasurements;
  env: GanttEnv;
  domain: GanttDomain;
  warnings: LintWarning[];
}

function prepareGantt(data: GanttData, options: GanttOptions): GanttPreparation {
  const warnings: LintWarning[] = [];
  const env = resolveGanttEnv(options, warnings);
  return { env, domain: resolveGanttDomain(data, env, warnings), warnings };
}

function prepareHeightProbe(data: GanttData, options: GanttOptions & TargetSizeOptions & {
  [ACCEPTANCE_PROBE]?: boolean; [CARD_HEIGHT_MEMO]?: unknown;
}): GanttPreparation {
  if (!options[ACCEPTANCE_PROBE] || !options[TARGET_SIZE]?.fixed.height || !data || typeof data !== 'object'
    || !hasCompleteTextWidths(options.measure ?? defaultMeasurer)) return prepareGantt(data, options);
  // The calendar and milestone plan read the width. The pass supplies its own height and row flags.
  const { size, [CARD_HEIGHT_MEMO]: _call, ...settings } = options;
  const { pinned, countable, live } = staticFrame;
  const key = JSON.stringify(['gantt', resolveSize(size).width, pinned, countable, live,
    layoutStepKey(), currentSmallValues(), formatScopeKey(options)]);
  const plans = requestMemo(data, key, () => [] as { settings: typeof settings; prepared: GanttPreparation }[]);
  const found = plans.find(plan => sameContent(plan.settings, settings));
  if (found) return found.prepared;
  const prepared = prepareGantt(data, options);
  plans.push({ settings, prepared });
  return prepared;
}

function layoutGanttPass(data: GanttData, options: GanttOptions, prepared: GanttPreparation | undefined, keyed: ReadonlySet<string> = new Set(), autoHeight = heightOmitted(options.size), flags: FlagPass = { rows: new Set() }): Geometry<GanttMarks, GanttDerived> {
  if (data && typeof data === 'object' && options.mode !== 'compact' && !(options as { [FORCE_COMPACT]?: boolean })[FORCE_COMPACT]) {
    const { [CARD_HEIGHT_MEMO]: _call, ...full } = options as GanttOptions & { [CARD_HEIGHT_MEMO]?: unknown };
    fullCardOptions.set(data, full);
  }
  // These retries change height, flags, badges or the label lane. The rows, calendar,
  // fonts and width-dependent milestone plan stay the same within one labelled layout.
  const pass = prepared ?? prepareGantt(data, options);
  const env = prepared ? { ...pass.env, options, size: resolveSize(options.size) } : pass.env;
  const domain = prepared ? { ...pass.domain, milestones: { ...pass.domain.milestones, flagPitch: new Map<string, number>() } } : pass.domain;
  const warnings = prepared ? [...pass.warnings] : pass.warnings;
  const heightOpen = autoHeight || (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false;
  if (flags.pitch) for (const [id, pitch] of flags.pitch) domain.milestones.flagPitch.set(id, pitch);
  const keyEntries = [...domain.milestones.byId.values()].filter(entry => keyed.has(entry.item.id));
  // Under footnotes: false there is no key: a milestone that needs it
  // keeps its diamond, its label is reported as hidden, and the frame names its key
  // entry in the footnotes-off lint with the other notes it left off.
  // The key is engine text: it prints only where `notes.show` lists
  // 'disclosure'. Else the milestones take the same path, and the key
  // entries stay in the notes list as unnumbered disclosures.
  const footnotesOff = (options as InternalFootnoteOptions).footnotesOff === true || options.footnotes === false;
  const notesOff = footnotesOff || !disclosuresShown(options);
  const keyNumbers = new Map(notesOff ? [] : keyEntries.map((entry, i) => [entry.item.id, authoredFootnoteCount(options) + domain.eventFootnotes.length + i + 1]));
  const keyText = keyEntries.map(entry => `${entry.text} (${domain.rows[entry.rowIndex]!.label})`);
  const milestoneKey = notesOff && !footnotesOff ? [] : keyText;
  const listedKey = notesOff && !footnotesOff ? keyText.map(text => disclosureNote(text)) : [];
  const keyRowHeight = keyEntries.length && !notesOff ? 32 + 2 * maxOf(keyEntries.map(entry => entry.size.height)) : 0;
  if (keyEntries.length && !notesOff) {
    domain.milestones.clusterRowH = Math.max(domain.milestones.clusterRowH, keyRowHeight);
    warnings.push({ code: 'milestone-numbered-key', severity: 'info',
      message: `Milestones use a numbered key where labels or leaders have no clear seat: ${keyEntries.map(entry => entry.text).join('; ')}` });
  }
  const { size } = env;
  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }, 'gantt-label-pass');
  const paints = ganttPaints(env, domain.rows);
  // A fixed height keeps the table form when the stacked rows would not fit it.
  const { frame, claims, band } = ganttFrame(env, domain, paints, warnings, milestoneKey, heightOpen, listedKey, !notesOff, keyed.size ? undefined : prepared?.frameMeasurements);
  commitClaims(occupied, claims);
  // A row's natural pitch is its cap: 40 px, or what a milestone cluster
  // needs. Brackets and cluster leaders sit inside it.
  const rowsAt = (height: number) => rowDrivenHeight({ options: { ...options, size: undefined }, width: size.width, height, chromeH: size.height - band.bodyH, rowsH: band.naturalRowsH });
  const grow = autoHeight || options.size === undefined ? rowsAt(size.height) : undefined;
  const grown = () => layoutGanttPass(data, { ...options, size: { width: size.width, height: grow! } }, prepared, keyed, autoHeight, flags);
  // The flag plan reads the rows at their natural height: extra canvas height does not change it.
  const planning = flags.rows.size > 0 && !flags.pitch;
  if (grow !== undefined && !(planning && grow < size.height)) return grown();
  const body = ganttBody(env, domain, frame, band, warnings);
  // Badges that crowd on the drawn timeline stack up: lay the chart out again with the strip they need.
  const badgeLevelCount = 1 + Math.max(0, ...badgeLevels(env, domain, body.x).values());
  if (badgeLevelCount > ((options as { [BADGE_LEVELS]?: number })[BADGE_LEVELS] ?? 1)) {
    return layoutGanttPass(data, { ...options, [BADGE_LEVELS]: badgeLevelCount } as GanttOptions, prepared, keyed, autoHeight, flags);
  }
  // Plan the flag levels on the drawn timeline, then lay the chart out with those row heights.
  // A flag row on a fixed height grows only into free height: rows that fill it draw the same at every flag height.
  const canGrow = heightOpen || band.naturalRowsH <= band.bodyH;
  if (planning) {
    // Preserve the drawing's callback order when the caller measures text.
    const rows = env.measure === defaultMeasurer
      ? domain.rows.filter(row => flags.rows.has(row.id)).map(row => ({ row, items: flagRowItems(env, band, body, row) }))
      : layoutGanttMarks(env, domain, band, body, paints, warnings).rows.filter(place => flags.rows.has(place.row.id));
    const pitch = new Map(rows
      .map(place => [place.row.id, flagRowPitch(planRowFlags(env, domain, body, place))] as const).filter(([, pitch]) => pitch > band.lanePitch));
    flags = { rows: flags.rows, pitch, lane: flags.lane };
    if (pitch.size && canGrow) return layoutGanttPass(data, options, prepared, keyed, autoHeight, flags);
    // With no row to grow this pass is the draw.
    if (grow !== undefined) return grown();
  }
  const geometry = layoutGanttMarks(env, domain, band, body, paints, warnings);
  commitClaims(occupied, geometry.claims);
  const requests = planGanttLabels(env, domain, band, body, geometry, paints, keyNumbers, flags.rows)
    .map(request => (notesOff && request.kind === 'item' && keyed.has(request.owner.segmentId ?? '') ? { ...request, candidates: [] } : request));
  const annotated = layoutGanttAnnotations(env, domain, band, body, geometry.headNames);
  commitClaims(occupied, annotated.claims);
  const solved = solveLabels([...requests, ...annotated.requests], occupied, {
    focus: options.focus,
    density: options.labelDensity ?? 'smart',
    pins: options.labelPlacements ?? {},
    labelOffsets: options.labelOffsets,
    measure: env.measure,
    plot: body.plot,
    canvas: { x: 0, y: 0, w: size.width, h: size.height },
    darkInk: env.theme.color.ink,
    lightInk: env.theme.color.inkInverse,
    labelPad: LABEL_PAD,
  });
  // Check the actual shared-solver path, including its curve. A leader may
  // leave its own bar, but cannot pass another diamond or another row's mark.
  const nextKey = new Set(keyed);
  for (const label of solved.placed) {
    const id = label.owner.segmentId;
    if (!id || keyed.has(id) || !domain.milestones.byId.has(id)) continue;
    const row = geometry.rows.find(row => row.items.some(item => item.it.id === id))!;
    const origin = row.items.find(item => item.it.id === id)!;
    const anchor = { x: origin.cx, y: origin.rect.y + origin.rect.h / 2, w: 0, h: 0 };
    const crossed = label.leader && leaderPieces(label.leader.d, 64).some(([a, b]) =>
      geometry.marks.rows.some(row => [...row.itemNodes, ...row.cadenceNodes.map(mark => ({ ...mark, id: mark.nodeId }))].some(mark => mark.id !== id
        && !(row.id === label.owner.categoryId && rectContains(mark.rect, anchor))
        && segmentHitsRect(a, b, mark.rect))));
    if (crossed) nextKey.add(id);
  }
  if (nextKey.size > keyed.size) return layoutGanttPass(data, options, prepared, nextKey, autoHeight, flags);
  // A flag the solver could not seat gives its height back. A squeezed probe
  // canvas seats fewer flags than the natural height, so it trims nothing.
  if (canGrow && flags.pitch && !flags.trimmed && (!heightOpen || domain.rows.every((row, i) => band.rowHs[i]! >= (flags.pitch!.get(row.id) ?? 0) - 0.5))) {
    const used = new Map<string, number>();
    for (const place of geometry.rows) {
      if (!flags.pitch.has(place.row.id)) continue;
      const seated = solved.placed.filter(label => !label.hidden && /^flag|Bar$/.test(label.slot ?? '') && place.items.some(item => item.it.id === label.owner.segmentId));
      const pitch = flagRowPitch(planRowFlags(env, domain, body, place), seated.map(label => label.owner.segmentId!));
      if (pitch > 0) used.set(place.row.id, pitch);
    }
    if ([...flags.pitch].some(([id, pitch]) => (used.get(id) ?? 0) < pitch - 0.5)) return layoutGanttPass(data, options, prepared, keyed, autoHeight, { ...flags, pitch: used, trimmed: true });
  }
  // The report targets give the milestone lane back to the timeline when
  // the lane does not pay: the chart is laid out again without it, and that
  // run stands when it hides fewer labels, or as many while no item label
  // sat in the lane.
  if (body.laneEnabled && flags.lane !== true && !(options as { [NO_LANE]?: true })[NO_LANE]) {
    const hidden = solved.placed.filter((label) => label.hidden).length;
    // A bar name that runs past the plot is no use of the lane: the wider timeline holds it.
    const laneUsed = solved.placed.some((label) => label.kind === 'item' && !label.hidden && domain.milestones.laneIds.has(label.owner.segmentId ?? '') && label.rect.x + label.rect.w > body.bodyX + body.bodyW + 0.5);
    // Without the lane the timeline is wider: the flags and the key are planned again.
    const wide = layoutGanttPass(data, { ...options, [NO_LANE]: true } as GanttOptions, prepared, flags.rows.size ? new Set() : keyed, autoHeight, flags.flat ? flags : { rows: flags.rows });
    const wideHidden = wide.refused ? Infinity : wide.labels.filter((label) => label.hidden).length;
    const flagsFit = (): boolean => {
      if (!flags.rows.size) return false;
      const unread = unreadItems(wide, options).size;
      return !unread || unread < unreadItems({ labels: solved.placed, marks: geometry.marks, warnings: [...warnings, ...solved.warnings] }, options).size;
    };
    if (flags.lane === 'off' || wideHidden < hidden || (wideHidden === hidden && (!laneUsed || flagsFit()))) return wide;
  }
  // The chosen layout is drawn once more to list the milestone names without a clear seat with the key entries.
  const unseated = !notesOff ? [] : solved.placed.flatMap(({ owner: { segmentId: id }, hidden }) => (hidden === 'collision' && id && !keyed.has(id) && domain.milestones.byId.has(id) ? [id] : []));
  pushAll(warnings, solved.warnings);
  pushAll(warnings, ganttColumnWarnings(env, domain.rows, band.stacked, body.authoredWidths));
  // Content sizing needs the same card-height rule as fill sizing. Compare
  // with the registered wider form, including its key and composed notes.
  let cardHeight: number | undefined;
  if (heightOpen && size.width < 480 && panelTypeClass(options) === undefined
    && !(options as { [ACCEPTANCE_PROBE]?: boolean })[ACCEPTANCE_PROBE]) {
    const host = (options as { [FORCE_COMPACT]?: boolean })[FORCE_COMPACT] ? fullCardOptions.get(data) ?? options : options;
    const internal = host as GanttOptions & InternalFootnoteOptions;
    // Engine note and key markers belong to the current drawing. A wider
    // reference must not mark its hidden labels as already disclosed here.
    const wider = { ...Object.fromEntries(Object.entries(host)) as GanttOptions, size: { width: size.width < 400 ? 400 : 480 },
      footnotes: internal.footnotesOff ? false as const : internal.authoredFootnotes ?? host.footnotes };
    // A hidden-label retry records an empty list where the author supplied no footnotes.
    // The wider Gantt reads both forms as zero authored notes. Keep custom measurement order.
    if (Array.isArray(wider.footnotes) && wider.footnotes.length === 0 && env.measure === defaultMeasurer) wider.footnotes = undefined;
    delete (wider as TargetSizeOptions)[TARGET_SIZE];
    delete (wider as GanttOptions & { [FORCE_COMPACT]?: boolean })[FORCE_COMPACT];
    delete (wider as GanttOptions & InternalFootnoteOptions).authoredFootnotes;
    delete (wider as GanttOptions & InternalFootnoteOptions).footnotesOff;
    if (AUTO_LEGEND in host) { delete wider.mode; wider.legend = 'auto'; }
    cardHeight = cardReferenceHeight(data, options, wider, at => getChart('gantt')!.layout(data, at), () => {
      // A real wider draw leaves its full-mode context for a later compact
      // pass. A memo hit must leave the same context.
      const full = fullCardOptions.get(data);
      return () => { if (full) fullCardOptions.set(data, full); else fullCardOptions.delete(data); };
    });
  }
  const assembled = assembleGanttGeometry({ env, domain, frame, band, body, geometry, annotated, solved, occupied, warnings, keyRowHeight, cardHeight, flagRows: flags.rows });
  rowHeights.set(assembled, rowsAt);
  // A start height below the natural height is drawn again, so its list is not needed. Flag rows can settle below their natural height.
  if (unseated.length && !(heightOpen && !flags.rows.size && assembled.sizing!.naturalHeight > size.height + 0.5)) unlistedNames.set(assembled, () => layoutGanttPass(data, options, prepared, new Set([...keyed, ...unseated]), autoHeight, { ...flags, lane: true }));
  return assembled;
}

/** The labels a column setting must not hide: metadata cells, bar and milestone labels, row names. A stacked cell carries its separator. */
const printedKey = (label: PlacedLabel): string => `${label.owner.categoryId}|${label.owner.segmentId}|${label.text.replace(/ ·$/, '')}`;
const isPrinted = (label: PlacedLabel): boolean => !label.hidden && /^(item|col|activity|sublabel):/.test(label.id);
/** A numbered key's number stands for a milestone label. Printing that label in full loses nothing. */
const isKeyNumber = (label: PlacedLabel): boolean => label.id.startsWith('item:') && /^\d+$/.test(label.text);

/**
 * A spec with a column width, alignment or order. Those settings never cost
 * the reader: the draw must print every label the spec without them prints,
 * and must fit wherever that spec fits. A setting that fails gives way.
 */
function layoutAuthoredColumns(data: GanttData, options: GanttOptions): Geometry<GanttMarks, GanttDerived> {
  const draw = (plan: GanttColumnPlan): Geometry<GanttMarks, GanttDerived> => layoutGanttLabelled(data, { ...options, [COLUMN_PLAN]: plan } as GanttOptions);
  const plain = columnsOrNames(data, { ...options, [COLUMN_PLAN]: { plain: true } } as GanttOptions);
  const authored = draw({});
  const fixedHeight = !heightOmitted(options.size) && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height !== false;
  const fitsHeight = (geo: Geometry<GanttMarks, GanttDerived>): boolean => !fixedHeight || geo.size.height >= geo.sizing!.minHeight;
  const fits = (geo: Geometry<GanttMarks, GanttDerived>): boolean => !geo.refused && geo.size.width >= geo.sizing!.minWidth && fitsHeight(geo);
  if (!fits(plain)) return authored;
  const printed = plain.labels.filter((label) => isPrinted(label) && !isKeyNumber(label)).map(printedKey);
  const keeps = (geo: Geometry<GanttMarks, GanttDerived>): boolean => {
    const drawn = new Set(geo.labels.filter(isPrinted).map(printedKey));
    return !geo.refused && printed.every((key) => drawn.has(key));
  };
  const stands = (geo: Geometry<GanttMarks, GanttDerived>): boolean => fits(geo) && keeps(geo);
  if (stands(authored)) return authored;
  /** The least value in (low, high] whose draw passes; `high` passed already. */
  const narrowest = (low: number, high: number, plan: (value: number) => GanttColumnPlan, passes: (geo: Geometry<GanttMarks, GanttDerived>) => boolean, last: Geometry<GanttMarks, GanttDerived>): Geometry<GanttMarks, GanttDerived> => {
    let best = last;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      const geo = draw(plan(middle));
      if (passes(geo)) { high = middle; best = geo; } else low = middle;
    }
    return best;
  };
  const isStacked = stackedForms.has(plain);
  // Wrapped names miss a fixed height: the narrowest width that unwraps enough rows, then the stacked form, then the default band.
  if (options.columnOverrides?.name?.width !== undefined && !fitsHeight(authored)) {
    const lastStep = data.rows.length - 1;
    const widest = draw({ nameStep: lastStep });
    if (fitsHeight(widest)) {
      const step = narrowest(-1, lastStep, (nameStep) => ({ nameStep }), fitsHeight, widest);
      if (stands(step)) return step;
    }
    if (isStacked) return plain;
    const stacked = draw({ stacked: true });
    return stands(stacked) ? stacked : plain;
  }
  // The stacked form draws all of it: the table form stands only if it hides nothing.
  if (isStacked) return plain;
  // A table that hides a label: the widths give way until the timeline holds every label.
  const widest = draw({ minimumTimeline: authored.size.width });
  if (!keeps(widest)) return plain;
  const capped = narrowest(MINIMUM_TIMELINE, authored.size.width, (minimumTimeline) => ({ minimumTimeline }), keeps, widest);
  return stands(capped) ? capped : plain;
}

/**
 * The items whose label does not name its mark: a hidden name, a key number, a
 * leader across another label, or a milestone label away from its diamond that
 * has no leader or whose way there runs along a bar of the row.
 */
function unreadItems(geo: Pick<Geometry<GanttMarks, GanttDerived>, 'labels' | 'marks' | 'warnings'>, options: GanttOptions): Set<Id> {
  const labels = new Map(geo.labels.filter(label => label.kind === 'item').map(label => [label.owner.segmentId, label]));
  const crossings = new Set(geo.warnings.filter(warning => warning.code === 'label-leader-crossing').map(warning => warning.owner?.segmentId));
  const keyed = geo.warnings.some(warning => warning.code === 'milestone-numbered-key');
  return new Set(geo.marks.rows.flatMap(row => row.itemNodes.filter(mark => {
    const label = labels.get(mark.id);
    if (!label) return false;
    // labelDensity: 'minimal' drops a label on request; flags would only add empty height.
    if (label.hidden) return label.hidden !== 'density' || options.labelDensity !== 'minimal';
    if (mark.kind !== 'milestone') return false;
    const gap = Math.max(label.rect.x - mark.rect.x - mark.rect.w, mark.rect.x - label.rect.x - label.rect.w);
    return crossings.has(mark.id) || (keyed && isKeyNumber(label)) || (!label.pinned && gap > label.rect.h && (!label.leader
      || runsAlongBar(mark.rect, label.rect, row.itemNodes.filter(item => item.kind === 'bar' || item.kind === 'chevron').map(item => item.rect))));
  }).map(mark => mark.id)));
}

const inLane = (geo: Geometry<GanttMarks, GanttDerived>) => geo.labels.some(label => !label.hidden && label.slot?.endsWith('Lane'));

/** What the item names lose for room: a hidden or unread item, and a bar name across its bar's edge, left of the timeline, or outside a bar that `more` px of timeline would let hold it. */
function crampedNames(geo: Geometry<GanttMarks, GanttDerived>, options: GanttOptions, more: number): Set<string> {
  const cramped = new Set<string>(unreadItems(geo, options));
  const spans = new Map(geo.marks.rows.flatMap((row) => row.itemNodes.filter((mark) => mark.kind === 'bar' || mark.kind === 'chevron').map((mark) => [mark.id, mark.rect])));
  for (const label of geo.labels) {
    const id = label.owner.segmentId ?? '';
    const span = spans.get(id);
    if (label.hidden) cramped.add(`hidden:${id}`);
    else if (span && !rectContains(span, label.rect)) {
      if (label.rect.w <= span.w * (1 + more / geo.plot.w)) cramped.add(`outside:${id}`);
      if (rectsOverlap(label.rect, span)) cramped.add(`across:${id}`);
      if (label.rect.x < geo.plot.x) cramped.add(`left:${id}`);
    }
  }
  return cramped;
}

type GanttDraw = (data: GanttData, options: GanttOptions) => Geometry<GanttMarks, GanttDerived>;

/**
 * Draws `other` where the look of `options` costs an item name its place or the chart its width. `applies` says whether the two can differ,
 * and `lost` names what a drawing loses, at first only what the other look can mend.
 */
function lookOrNames(key: string, data: GanttData, options: GanttOptions, other: GanttOptions, draw: GanttDraw, applies: (geo: ReturnType<GanttDraw>) => boolean, lost: (geo: ReturnType<GanttDraw>, first?: true) => Set<string>): Geometry<GanttMarks, GanttDerived> {
  const open = heightOmitted(options.size) || (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false;
  // Every start height of one call takes the same choice.
  const { size, [CARD_HEIGHT_MEMO]: scope, ...settings } = options as GanttOptions & { [CARD_HEIGHT_MEMO]?: object };
  const choices = scope && open ? requestMemo(scope, `gantt-${key}:${resolveSize(size).width}`, () => [] as { data: GanttData; settings: typeof settings; look: boolean }[]) : undefined;
  const known = choices?.find((choice) => choice.data === data && sameContent(choice.settings, settings));
  const geo = draw(data, known?.look === false ? other : options);
  if (known || geo.refused || !applies(geo)) return geo;
  const narrow = (form: typeof geo): boolean => form.size.width < form.sizing!.minWidth;
  const cramped = (form: typeof geo): boolean => narrow(form) || (!(options as { [ACCEPTANCE_PROBE]?: boolean })[ACCEPTANCE_PROBE] && lost(form, true).size > 0);
  if (!cramped(geo)) return geo;
  // The draws that compare leave no context behind.
  const full = fullCardOptions.get(data);
  const { countable } = staticFrame;
  const keep = (): typeof geo => {
    if (full) fullCardOptions.set(data, full);
    staticFrame.countable = countable;
    return geo;
  };
  // An open height is judged at the height each form asks for.
  const settled = (form: typeof geo, own: GanttOptions): typeof geo => {
    const drawn = open && form.sizing!.naturalHeight > form.size.height + 0.5 ? draw(data, { ...own, size: { width: form.size.width, height: form.sizing!.naturalHeight } }) : form;
    return drawn.refused ? form : drawn;
  };
  const wanted = settled(geo, options);
  if (!cramped(wanted)) return keep();
  const plain = draw(data, other);
  if (plain.refused) return keep();
  const before = lost(settled(plain, other));
  const look = !(narrow(geo) && !narrow(plain)) && [...lost(wanted)].every((name) => before.has(name));
  choices?.push({ data, settings, look });
  return look ? keep() : plain;
}

/** Columns wider than small type takes stand unless they cost an item its name. */
const columnsOrNames: GanttDraw = (data, options) => lookOrNames('columns', data, options, { ...options, [COLUMN_PLAN]: { ...columnPlan(options), smallCap: true } } as GanttOptions, layoutGanttLabelled,
  (geo) => wideColumnForms.has(geo), (geo) => unreadItems(geo, options));

const layoutGanttForm: GanttDraw = (data, options) => (resolveGanttColumns(options).layoutAuthored ? layoutAuthoredColumns : columnsOrNames)(data, options);

/** On a calendar longer than a year the item dates print their year, unless that costs an item name its place or the chart its width. */
const yearsOrNames: GanttDraw = (data, options) => lookOrNames('years', data, options, { ...options, [NO_YEARS]: true } as GanttOptions, layoutGanttForm,
  // Only a milestone and a selected label part print a date.
  (geo) => (Date.parse(geo.derived.span.end) - Date.parse(geo.derived.span.start)) / 86_400_000 >= YEAR_DAYS
    && ((options.labels && Array.isArray(options.labels.item)) || geo.marks.rows.some((row) => row.itemNodes.some((mark) => mark.kind === 'milestone'))),
  // The year widens the milestone lane by less than 40 px.
  (geo, first) => crampedNames(geo, options, !first ? Infinity : inLane(geo) ? 40 : 0));

export function layoutGantt(data: GanttData, options: GanttOptions = {}): Geometry<GanttMarks, GanttDerived> {
  const plain = yearsOrNames(data, options);
  const geo = unlistedNames.get(plain)?.() ?? plain;
  if (geo !== plain) geo.sizing!.naturalHeight = Math.max(geo.sizing!.naturalHeight, plain.sizing!.naturalHeight);
  const chosen = sideKeyGivesWay(options, geo, (keyAbove) => layoutGantt(data, keyAbove));
  const scene = trialScenes.get(chosen);
  if (scene) {
    chosen.scene = scene();
    trialScenes.delete(chosen);
  }
  return chosen;
}

/** Keep clear layouts unchanged; retry only rows with a milestone whose final layout loses the name of a milestone, a bar or an arrow. */
function layoutGanttLabelled(data: GanttData, options: GanttOptions = {}): Geometry<GanttMarks, GanttDerived> {
  // A custom measurer can change between calls. Keep its full callback sequence.
  const measure = options.measure ?? defaultMeasurer;
  const plan = isCachedTextMeasurer(measure) ? prepareHeightProbe(data, options) : undefined;
  // A labelled layout varies height, row pitch and lanes at one fixed width.
  // The footer and plot still run at every height, including numbered milestone keys.
  const prepared = plan && measure === defaultMeasurer ? { ...plan, frameMeasurements: {} } : plan;
  const first = layoutGanttPass(data, options, prepared);
  if (options.labels === false || options.labels?.item === false) return first;
  // This open-height probe reads only width acceptance, not the repaired labels or height.
  if ((options as { [ACCEPTANCE_PROBE]?: boolean })[ACCEPTANCE_PROBE]
    && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false && first.size.width >= first.sizing!.minWidth) return first;
  // A set height that is too low for the rows refuses the chart, whatever a retry does for its labels.
  const openHeight = heightOmitted(options.size) || (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false;
  if (!openHeight && panelTypeClass(options) === undefined && !fitsSize(first.size, first.sizing!)) return first;
  if (!unreadItems(first, options).size) return first;
  const { env } = prepared ?? prepareGantt(data, options);
  const autoHeight = heightOmitted(options.size);
  // A constrained canvas must not lose a bar name or another full label to make room for flags.
  const dropped = (before: Geometry<GanttMarks, GanttDerived>, after: Geometry<GanttMarks, GanttDerived>): PlacedLabel[] => {
    const kept = new Map(after.labels.filter(label => !label.hidden).map(label => [label.id, label.text]));
    return before.labels.filter(label => !label.hidden && kept.get(label.id) !== label.text && !(isKeyNumber(label) && kept.has(label.id)));
  };
  // Open height: the sizing code lays a chart out at a first card height and
  // then at the natural height it reports. Judge both layouts at the height
  // they settle at, so every probe and the final size take the same choice.
  const settle = (geo: Geometry<GanttMarks, GanttDerived>, flags: FlagPass): Geometry<GanttMarks, GanttDerived> => {
    for (let round = 0; round < 3 && !geo.refused && geo.sizing && geo.sizing.naturalHeight > geo.size.height + 0.5; round++) {
      // Rows that have their height take it again: another round draws the same.
      if (rowHeights.get(geo)!(geo.sizing.naturalHeight) === geo.size.height) break;
      geo = layoutGanttPass(data, { ...options, size: { width: geo.size.width, height: geo.sizing.naturalHeight } }, prepared, new Set(), true, flags);
    }
    return geo;
  };
  // A custom measurer can change between calls, so keep its original draw order.
  let before = openHeight && isCachedTextMeasurer(env.measure) ? settle(first, { rows: new Set() }) : undefined;
  if (before?.refused) before = undefined;
  // The rows to retry are those that lose a name at the height the chart settles at.
  const lost = unreadItems(before ?? first, options);
  const flagRows = new Set(first.marks.rows.filter(row => row.itemNodes.some(mark => lost.has(mark.id))
    && row.itemNodes.some(mark => mark.kind === 'milestone')).map(row => row.id));
  if (!flagRows.size) return first;
  // A retry must show more names at their marks: one that only moves labels could still take more height.
  // It draws at the settled height first: most retries end there.
  const base = before ?? (openHeight ? settle(first, { rows: new Set() }) : first);
  const unread = unreadItems(base, options).size;
  // The final size must hold the rows the comparison settled at.
  const hold = (retry: Geometry<GanttMarks, GanttDerived>, natural: number) => {
    if (!retry.refused) retry.sizing!.naturalHeight = Math.max(retry.sizing!.naturalHeight, natural);
    return retry;
  };
  // Every start height of one call that settles at the same height takes the same choice.
  type Trial = { data: GanttData; options: GanttOptions; flags?: FlagPass; natural: number; full?: GanttOptions; countable: boolean };
  const scope = (options as { [CARD_HEIGHT_MEMO]?: object })[CARD_HEIGHT_MEMO];
  const laned = inLane(first);
  const settledOptions = { ...options, size: base.size };
  const trials = scope && openHeight && !base.refused && env.measure === defaultMeasurer
    ? requestMemo(scope, JSON.stringify(['settled-gantt-flags', [...flagRows], laned, staticFrame.pinned, staticFrame.live, staticFrame.countable,
      layoutStepKey(), currentSmallValues(), formatScopeKey(options)]), () => [] as Trial[]) : undefined;
  const known = trials?.find(trial => trial.data === data && sameContent(trial.options, settledOptions));
  if (known) {
    const chosen = known.flags ? hold(layoutGanttPass(data, options, prepared, new Set(), autoHeight, known.flags), known.natural) : first;
    if (known.full) fullCardOptions.set(data, known.full);
    staticFrame.countable = known.countable;
    return chosen;
  }
  let lostRows = new Set<Id | undefined>();
  let retryLaned = false;
  let left = Infinity;
  // Where every taller form costs one name, the form that prints the most names stands.
  let most: { left: number; take: () => Geometry<GanttMarks, GanttDerived> } | undefined;
  const attempt = (flags: FlagPass): Geometry<GanttMarks, GanttDerived> | undefined => {
    const early = base.size.height > first.size.height + 0.5 ? undefined : layoutGanttPass(data, options, prepared, new Set(), autoHeight, flags);
    const after = openHeight ? settle(early ?? layoutGanttPass(data, { ...options, size: base.size }, prepared, new Set(), true, flags), flags) : early!;
    const lostLabels = after.refused ? [] : dropped(base, after);
    lostRows = new Set(lostLabels.map(label => label.owner.categoryId));
    retryLaned = !after.refused && inLane(after);
    left = after.refused ? Infinity : unreadItems(after, options).size;
    if (left >= unread) return undefined;
    const trial: Trial = { data, options: settledOptions, flags, natural: after.sizing!.naturalHeight, full: fullCardOptions.get(data), countable: staticFrame.countable };
    const take = () => {
      if (trial.full) fullCardOptions.set(data, trial.full);
      staticFrame.countable = trial.countable;
      // First, because the form taken last is the choice of this call.
      trials?.unshift(trial);
      // The sizing code reads only the height from a start height that is too low, so the settled draw answers it.
      return openHeight ? hold(early ?? after, trial.natural) : early!;
    };
    if (!lostRows.size) return take();
    if (openHeight && left < (most?.left ?? unread) && lostLabels.every(label => label.kind === 'item')) most = { left, take };
    return undefined;
  };
  // The lane goes only where that costs no name.
  let cost = false;
  for (const lane of [false, 'off', true] as const) {
    if (lane && !cost) break;
    if (lane && !(lane === 'off' ? retryLaned : laned)) continue;
    const tried = new Set(flagRows);
    // A row that loses a name in the retry joins it once, and leaves it when it loses the name there too.
    for (let rows = flagRows; rows.size;) {
      const retry = attempt({ rows, lane });
      if (retry) return retry;
      cost ||= lostRows.size > 0;
      const joined = first.marks.rows.filter(row => lostRows.has(row.id) && !tried.has(row.id) && row.itemNodes.some(mark => mark.kind === 'milestone')).map(row => row.id);
      const next = new Set([...[...rows].filter(id => !lostRows.has(id)), ...joined]);
      if (next.size === rows.size && !joined.length) break;
      for (const id of joined) tried.add(id);
      rows = next;
    }
  }
  // The timeline that took the lane's room was chosen before the bar names had their last seats: the lane can print more names.
  if (!laned) { const retry = attempt({ rows: new Set(), lane: true }); if (retry) return retry; }
  // Without taller rows a label away from its diamond can still get a leader.
  const led = openHeight && !cost ? undefined : attempt({ rows: flagRows, pitch: new Map(), flat: true });
  if (most && !(led && left <= most.left)) return most.take();
  if (!led) trials?.push({ data, options: settledOptions, natural: 0, full: fullCardOptions.get(data), countable: staticFrame.countable });
  return led ?? first;
}
