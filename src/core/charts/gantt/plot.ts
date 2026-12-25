import { chartString } from '../../strings/gantt';
/**
 * Gantt phase 1, second half: the frame, the vertical band (marker
 * strip, two header tiers, rows) and the horizontal body (left label band,
 * metadata columns, timeline scale, milestone lane). The frame is solved
 * here, before the scale, because the plot rect comes out of it.
 */

import { spread1DResult } from '../../collide';
import { authoredNotes, frameTextOptions, normalizeLegendOption, solveFrame, type FrameInput, type FrameResult, type FrameWidthMeasurements, type LegendItemInput, numberedFootnotesWith } from '../../frame';
import { SWATCH_RESERVE } from '../../label/emit';
import { separationStroke } from '../../markVisibility';
import { fitText } from '../../label/fitText';
import { createOccupiedIndex, type OccupiedIndex } from '../../label/occupied';
import { PRIORITY, type LabelRequest } from '../../label/solver';
import { requestMemo } from '../../layoutPlan';
import { defaultMeasurer, type FontSpec, type TextMeasurer } from '../../text';
import { strokeToken, canvasMargin } from '../../theme';
import type { RenderTarget } from '../../types/options';
import type { Id } from '../../types/cell';
import type { GanttCell } from '../../types/data';
import type { LintWarning, Paint } from '../../types/scene';
import { GANTT_ROW_PITCH, MAX_COLS, ganttItemPrintsName } from './domain';
import { barSurfaces, cadenceRowPaint, drawsWeekends, milestonePaints } from './marks';
import { badgeStrip, markerBand } from './events';
import { LABEL_PAD, laneTop, MIN_ROW_H, NO_LANE, rowTextFloor, RULE_LABEL_GAP, type GanttBand, type GanttBody, type GanttDomain, type GanttEnv, type GanttPaints, type MetadataColumns, type NormItem, type NormRow, type RowLabel, type RowNames } from './model';
import { maxOf, minOf, pushAll } from '../../arrays';
import { sideKeyOff } from '../../sizing';
import { alignedX, columnPlan, type AuthoredWidths, type GanttColumnSettings } from './columns';
import { surfaceFloorPaint, ganttRowPaint } from '../../paints/surface';

/** The palest tint a wash swatch in the key takes, so a 12 px swatch reads as filled. */
const KEY_WASH_TINT = 0.8;

const INDENT_PX = 12;
/** A stacked row's lane pitch: its bars are 18 px at the default band fraction. */
const STACKED_LANE_PITCH = 30;
/** A stacked row's name line: its text and this much air (a 46 px row of name and bar). */
const STACKED_NAME_AIR = 2;
/** The narrowest stacked lane a fixed height may squeeze a row to (layout.ts minimumRowsH). */
export const STACKED_LANE_FLOOR = 22;
/** The stacked form is chosen when the table form leaves the timeline less than this share of the plot. */
const STACKED_TIMELINE_SHARE = 0.5;

/** One metadata cell on a stacked name line: the drawn line carries the separator ("Operations ·"). */
interface StackedCell { k: number; text: string; tone?: GanttCell['tone']; line: string; w: number }

/** A row's cells on its stacked name line, in column order, with their drawn widths. */
export function stackedCells(env: GanttEnv, row: NormRow): StackedCell[] {
  const cells = row.cols.slice(0, MAX_COLS).map((cell, k) => ({ k, ...cell })).filter((cell) => cell.text);
  return cells.map((cell, i) => {
    const line = i < cells.length - 1 ? `${cell.text} ·` : cell.text;
    return { ...cell, line, w: (cell.tone ? SWATCH_RESERVE : 0) + env.measure(line, env.fonts.label).width };
  });
}

/** The stacked column-header line: the headers of displayed columns, in order, with their drawn widths. */
function stackedHeaders(env: GanttEnv, rows: readonly NormRow[]): { k: number; text: string; line: string; w: number }[] {
  const count = Math.min(MAX_COLS, Math.max(0, maxOf(rows.map((row) => row.cols.length))));
  const headers = Array.from({ length: count }, (_, k) => ({ k, text: env.columns.headers?.[k]?.trim() ?? '' }))
    .filter((header) => header.text && rows.some((row) => row.cols[header.k]?.text));
  return headers.map((header, i) => {
    const line = i < headers.length - 1 ? `${header.text} ·` : header.text;
    return { ...header, line, w: env.measure(line, env.fonts.headerMajor).width };
  });
}

/** Gap between a stacked row's name and its cells, and between two cells. */
export function stackedGap(env: GanttEnv): { name: number; cell: number } {
  return { name: 12, cell: env.measure(' ', env.fonts.label).width };
}

/**
 * The stacked form: on the report targets, when the table form would drop a
 * metadata column or leave the timeline less than half the plot, and every
 * row's name and cells fit on one line across the plot. Returns the widest
 * name line, or undefined for the table form.
 */
function stackedLineWidth(env: GanttEnv, domain: GanttDomain, plotW: number): number | undefined {
  const { options, fonts, measure } = env;
  const rows = domain.rows.filter((row) => !row.shared);
  const gap = stackedGap(env);
  // The sublabel follows the name on its name line, after the name gap.
  const nameW = (r: NormRow) => singleLineNameW(env, r) + (r.sublabel ? gap.name + measure(r.sublabel, fonts.label).width : 0);
  const lineW = Math.max(0, maxOf(rows.map((row) => {
    const cells = stackedCells(env, row);
    return nameW(row) + (cells.length ? gap.name + cells.reduce((sum, cell) => sum + cell.w, 0) + (cells.length - 1) * gap.cell : 0);
  })), stackedHeaders(env, domain.rows).reduce((sum, header) => sum + header.w, 0) + stackedNameHeadW(env));
  if (lineW > plotW) return undefined;
  if (columnPlan(options)?.stacked) return lineW;
  // Compact mode still counts the 30 px cap here: a plot that cuts a column stacks the cells on the name lines.
  const columns = planMetadataColumns(domain.rows, env.columns.headers, 0, options.mode === 'compact' ? COMPACT_COLUMN_CAP : fullColumnCap(env), 0, 0, fonts.label, fonts.headerMajor, measure, options.target);
  const count = Math.min(MAX_COLS, Math.max(0, maxOf(domain.rows.map((row) => row.cols.length))));
  const tableTimeline = plotW - Math.max(0, maxOf(rows.map(nameW))) - 12
    - columns.colWs.reduce((sum, width) => sum + width, 0) - (columns.colWs.length ? 4 : 0);
  if (columns.colWs.length >= count && tableTimeline >= STACKED_TIMELINE_SHARE * plotW) return undefined;
  // An authored width, alignment or order asks for columns: the table form draws wherever they fit.
  return env.columns.layoutAuthored && authoredColumnsFit(env, domain, plotW) ? undefined : lineW;
}

/**
 * The colour key: when bars and chevrons differ in colour, one entry per
 * colour, named by the first colorLabel its items declare; a bar in the
 * outline's own colour is named Workstream or Task. A colour nobody
 * names gets no entry and an info lint; under legend 'none' no key is drawn.
 */
function colorKey(env: GanttEnv, domain: GanttDomain, paints: GanttPaints, warnings: LintWarning[]): FrameInput['legend'] {
  const byColor = new Map<string, { paint: Paint; first: NormItem; ids: string[]; label?: string; authored?: true }>();
  for (const row of domain.rows) {
    for (const it of row.items) {
      if (it.kind !== 'bar' && it.kind !== 'chevron') continue;
      // A bar in its row's status colour is keyed by the status column.
      if (it.tone && !it.colorRole) continue;
      const paint = paints.item(it);
      const entry = byColor.get(paints.css(paint)) ?? { paint, first: it, ids: [] };
      if (it.colorLabel && !entry.authored) Object.assign(entry, { label: it.colorLabel, authored: true });
      const outline = !it.colorRole && !env.highlights.has(it.id) && !env.highlights.has(it.rowId);
      if (outline) entry.label ??= row.indent === 0 ? chartString(env.options, 'workstream') : chartString(env.options, 'task');
      entry.ids.push(it.id);
      byColor.set(paints.css(paint), entry);
    }
  }
  const entries = [...byColor.values()];
  const legend = env.options.legend;
  if (legend === 'none') return undefined;
  const encodings = encodingKey(env, domain, paints);
  const colourKeyed = entries.length >= 2 && entries.some((entry) => entry.label);
  if (!colourKeyed && encodings.length === 0) return undefined;
  for (const { first, label } of colourKeyed ? entries : []) {
    if (label) continue;
    warnings.push({
      code: 'gantt-color-unnamed',
      severity: 'info',
      message: `the colour of '${first.id}' differs from the other bars and no item of that colour declares a colorLabel, so the colour key cannot name it`,
      owner: { categoryId: first.rowId, segmentId: first.id },
      suggest: 'add colorLabel to one item of that colour, or give the item a named colour',
    });
  }
  // One name on two colours prints two key entries the reader cannot tell
  // apart, so the layout warns.
  const byLabel = new Map<string, string[]>();
  for (const { label, ids } of colourKeyed ? entries : []) if (label) byLabel.set(label, [...byLabel.get(label) ?? [], ...ids]);
  for (const [label, ids] of byLabel) {
    if (entries.filter((entry) => entry.label === label).length < 2) continue;
    warnings.push({
      code: 'gantt-color-label-duplicate',
      severity: 'warn',
      message: `colorLabel '${label}' names ${entries.filter((entry) => entry.label === label).length} different colours, so the colour key shows the same name more than once; items: ${ids.join(', ')}`,
      suggest: 'give items of one colour one colorLabel and a different colorLabel to each other colour, or give these items the same colorRole',
      field: ['data'],
    });
  }
  const options = normalizeLegendOption(legend === undefined || legend === 'auto' ? 'top' : legend);
  // legend.order names item ids: an entry ranks by the earliest of its items' ids there.
  const rank = new Map((options.order ?? []).map((id, i) => [id, i]));
  const rankOf = (ids: string[]) => Math.min(Number.MAX_SAFE_INTEGER, minOf(ids.map((id) => rank.get(id) ?? Number.MAX_SAFE_INTEGER)));
  const outlineRank = (entry: { label?: string; authored?: true }) => (entry.authored ? 2 : entry.label === 'Workstream' ? 0 : 1);
  // A swatch carries the outline its bars take on a tinted row (marks.ts separatedFill).
  const outline = (paint: Paint) => (env.options.rowTint
    ? separationStroke(paints.css(paint), paints.css(ganttRowPaint()), env.theme, true)?.stroke : undefined);
  return {
    options,
    items: [
      // legend.order first, then the outline's own colours (Workstream, Task), then the authored ones.
      ...(colourKeyed ? entries.filter((entry) => entry.label).sort((a, b) => rankOf(a.ids) - rankOf(b.ids) || outlineRank(a) - outlineRank(b))
        .map((entry) => {
          // The swatch takes its bars' fill, which separates without an outline (marks.ts barSurfaces).
          const paint = surfaceFloorPaint(entry.paint, barSurfaces(env, domain));
          const stroke = outline(paint);
          // The swatch carries its bars' separation rule, so it takes their edge with them.
          const backing: Paint = env.options.rowTint ? ganttRowPaint() : { token: 'background' };
          return { id: entry.first.id, label: entry.label!, paint, ...(stroke ? { stroke } : {}), separation: { fill: paint, backing, surface: true as const, grounds: barSurfaces(env, domain) } };
        }) : []),
      ...encodings,
    ],
  };
}

/**
 * The encodings the chart itself draws, keyed above the plot:
 * the workstream and task colours of an outline without authored colour
 * names, the weekend and elapsed bands. Marks named where they stand (a
 * cadence row's markers, a labelled milestone) need no entry.
 */
function encodingKey(env: GanttEnv, domain: GanttDomain, paints: GanttPaints): LegendItemInput[] {
  const keyed: LegendItemInput[] = [];
  // Diamond cadence markers in one colour are keyed as recurring events; a
  // row name says which cadence each row is, and a triangle's row names it.
  const cadenceRows = domain.rows.filter((row) => row.cadence?.marker === 'diamond');
  const cadencePaints = cadenceRows.map((row) => cadenceRowPaint(env, row));
  if (cadencePaints.length > 0 && new Set(cadencePaints.map((paint) => paints.css(paint))).size === 1) {
    keyed.push({ id: 'key:cadence', label: chartString(env.options, 'recurringEvent'), paint: cadencePaints[0]!, key: 'diamond' });
  }
  // The key uses the exact fill and separating edge resolved for the mark.
  const items = domain.rows.flatMap((row) => row.items);
  for (const row of domain.rows) for (const it of row.items.filter(it => it.kind === 'milestone')) {
    const resolved = milestonePaints(env, paints, row, it);
    const baseId = resolved.backing && paints.css(resolved.stroke.stroke) !== paints.css(resolved.paint)
      ? 'key:milestone-on-bar' : 'key:milestone';
    const id = keyed.some(item => item.id === baseId) ? `${baseId}:${it.id}` : baseId;
    const label = baseId === 'key:milestone-on-bar' ? chartString(env.options, 'milestoneOnBar') : chartString(env.options, 'milestone');
    const same = keyed.find(item => item.label === label && paints.css(item.paint) === paints.css(resolved.paint) &&
      item.stroke && paints.css(item.stroke) === paints.css(resolved.stroke.stroke));
    if (same) continue;
    const existing = keyed.find(item => item.label === label);
    const distinctLabel = existing ? `${label}: ${it.label || row.label || it.id}` : label;
    keyed.push({ id, label: keyed.some(item => item.label === distinctLabel) ? `${distinctLabel} (${it.id})` : distinctLabel, paint: resolved.paint,
      stroke: resolved.stroke.stroke, width: resolved.stroke.strokeWidth, key: 'diamond',
      separation: { fill: resolved.paint, backing: resolved.backing ?? { token: 'background' }, fallback: resolved.fallback } });
  }
  // A diamond that carries its own name needs no key to say what it is. An authored legend position keeps the key.
  const milestones = items.filter(it => it.kind === 'milestone');
  const autoKey = env.options.legend === undefined || env.options.legend === 'auto';
  if (autoKey && milestones.length > 0 && milestones.every(it => ganttItemPrintsName(it, env))) {
    for (let i = keyed.length - 1; i >= 0; i--) if (keyed[i]!.id.startsWith('key:milestone')) keyed.splice(i, 1);
  }
  const milestoneKeys = keyed.filter(item => item.id.startsWith('key:milestone'));
  if (milestoneKeys.length === 1) milestoneKeys[0]!.label = chartString(env.options, 'milestone');
  if (items.some((it) => it.kind === 'bracket' && !it.label)) {
    keyed.push({ id: 'key:bracket', label: chartString(env.options, 'overallSpan'), paint: { token: 'markInk' }, key: 'bracket', width: strokeToken(env.theme, 'rule') });
  }
  // A wash at its plot tint vanishes in a 12 px swatch and the key reads as empty: the swatch takes a stronger tint of the same hue.
  if (drawsWeekends(env, domain)) {
    keyed.push({ id: 'key:weekend', label: chartString(env.options, 'weekend'), paint: ganttRowPaint('key') });
  }
  // The today line prints its date, which says what the wash before it means.
  if (domain.todayDay !== null && env.options.elapsed !== false && !(autoKey && env.labelOn('valueLine'))) {
    keyed.push({ id: 'key:elapsed', label: chartString(env.options, 'elapsedToday'), paint: { token: 'focus', tint: Math.min(env.surface.elapsedTint, KEY_WASH_TINT) } });
  }
  return keyed;
}

/**
 * Stacked: whether a shared milestone's label has no seat beside its diamond
 * (another shared diamond, a today or event rule, or the timeline edge in the
 * way on both sides). Then the shared row gets a label line, as the other rows
 * have, so the label is printed there and not moved to a note.
 */
function sharedLabelsNeedLine(domain: GanttDomain, plot: { x: number; w: number }): boolean {
  const shared = domain.rows.find((row) => row.shared);
  if (!shared) return false;
  const x = (day: number) => plot.x + ((day - domain.d0Day) / (domain.d1Day - domain.d0Day)) * plot.w;
  const rr = 8;
  const blockers = [
    ...shared.items.map((item) => ({ x: x(item.startDay + 0.5), half: rr })),
    ...domain.events.map((event) => ({ x: x(event.ruleDay), half: 6 })),
    ...(domain.todayDay === null ? [] : [{ x: x(domain.todayDay + 0.5), half: 3 }]),
  ];
  // A seat needs the label solver's clearance to a blocker (3 px, as a seat
  // past a rule keeps); a seat closer than that is not free, because the
  // solver would hide the label placed there.
  const clear = 3;
  const free = (from: number, to: number) => from >= plot.x && to <= plot.x + plot.w
    && blockers.every((blocker) => blocker.x + blocker.half + clear <= from || blocker.x - blocker.half - clear >= to);
  return shared.items.some((item) => {
    const entry = domain.milestones.byId.get(item.id);
    if (!entry) return false;
    const cx = x(item.startDay + 0.5);
    return !free(cx + rr + 4, cx + rr + 4 + entry.size.width) && !free(cx - rr - 4 - entry.size.width, cx - rr - 4);
  });
}

export interface GanttFrameMeasurements extends FrameWidthMeasurements {
  colorKey?: { legend: FrameInput['legend']; warnings: LintWarning[] };
}

/**
 * The frame (title, subtitle, source, footnotes and the colour key measured
 * FIRST; it claims into an index of its own), then the vertical band: marker
 * strip, header (2 tiers), rows.
 */
export function ganttFrame(
  env: GanttEnv,
  domain: GanttDomain,
  paints: GanttPaints,
  warnings: LintWarning[],
  milestoneKey: string[] = [],
  heightOpen = true,
  /** Key entries the frame lists but does not number (the key does not print). */
  listedKey: string[] = [],
  /** The milestone key prints as a numbered disclosure (notes.show lists 'disclosure'). */
  keyDisclosed = false,
  measurements?: GanttFrameMeasurements,
): { frame: FrameResult; claims: OccupiedIndex; band: GanttBand } {
  const { size, theme, options, measure, fonts } = env;
  const claims = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const numbered = numberedFootnotesWith(options, [...domain.eventFootnotes, ...milestoneKey]);
  // Rows, item paints and authored legend options stay fixed during this height search.
  const keyWarnings: LintWarning[] = [];
  const key = measurements?.colorKey ?? { legend: colorKey(env, domain, paints, keyWarnings), warnings: keyWarnings };
  if (measurements) measurements.colorKey = key;
  pushAll(warnings, key.warnings);
  const frame = solveFrame(
    {
      size,
      margin: { ...canvasMargin(theme, size.width), ...options.margin },
      ...frameTextOptions(options),
      // the event legend's entries are what its badges point at,
      // and they follow the author's own notes.
      footnotes: [...authoredNotes(options), ...domain.eventFootnotes, ...milestoneKey, ...listedKey, ...domain.itemLabelNotes],
      numberedFootnotes: numbered,
      numberedDisclosures: keyDisclosed ? milestoneKey.map((_, i) => numbered.length - milestoneKey.length + i + 1) : [],
      pointedNotes: [...frameTextOptions(options).pointedNotes ?? [], ...domain.eventFootnotes, ...milestoneKey],
      legend: key.legend,
      ...(sideKeyOff(options) ? { sideKeyGivesWay: true } : {}),
      theme,
      measure,
    },
    claims, measurements,
  );
  const plot0 = frame.plot;
  const headerRowH = measure('Q1 2026', fonts.headerMajor).height + 6;
  const headerH = 2 * headerRowH;
  const markerLabelH = Math.max(measure(chartString(env.options, 'today'), fonts.strong).height, measure(chartString(env.options, 'eventName'), fonts.tick).height);
  const markerStrip = markerBand(domain, markerLabelH) + badgeStrip(env, domain);
  const headerTop = plot0.y + markerStrip;
  const lineW = perRows(env, domain.rows, `line:${plot0.w}`, () => stackedLineWidth(env, domain, plot0.w));
  // A fixed height keeps the table form when the stacked rows, at their floor, would not fit it.
  const stackedFloor = domain.rows.length * STACKED_LANE_FLOOR + domain.rows.filter((row) => !row.shared).length * (measure('Hg', fonts.strong).height + STACKED_NAME_AIR)
    + measure('Hg', fonts.headerMajor).height + 6;
  const stackedLineW = lineW !== undefined && (heightOpen || plot0.h - markerStrip - headerH >= stackedFloor) ? lineW : undefined;
  const stacked = stackedLineW !== undefined;
  const n = domain.rows.length;
  const sharedLine = stacked && sharedLabelsNeedLine(domain, plot0);
  const named = domain.rows.filter((row) => !row.shared || sharedLine).length;
  const nameLineH = stacked ? measure('Hg', fonts.strong).height + STACKED_NAME_AIR : 0;
  const colHeaderH = stacked && (stackedHeaders(env, domain.rows).length > 0 || stackedNameHeadW(env) > 0) ? measure('Hg', fonts.headerMajor).height + 6 : 0;
  const rowsTop = headerTop + headerH + colHeaderH;
  const bodyH = Math.max(10, plot0.y + plot0.h - rowsTop);
  // A milestone cluster can only make a lane taller.
  const lanePitch = stacked ? (domain.milestones.clusterRowH > GANTT_ROW_PITCH ? domain.milestones.clusterRowH : STACKED_LANE_PITCH) : domain.milestones.clusterRowH;
  // A row with stacked milestone flags takes the height its flags need; the others keep the common pitch.
  // A wrapped name, with or without a sublabel, can need more than the common pitch: that row grows. A row whose text needs no more than the per-row minimum keeps the common pitch.
  const names = stacked ? undefined : rowNames(env, domain, plot0.w, false);
  const floors = domain.rows.map((_, i) => { const floor = names ? rowTextFloor(names.rowLabels[i]!) : 0; return floor > MIN_ROW_H ? floor : 0; });
  const pitches = floors.map((floor) => Math.max(lanePitch, floor > 0 ? floor + LABEL_PAD : 0));
  // On a fixed height a flag row grows only into the height the other rows leave free.
  let free = heightOpen ? Infinity : bodyH - named * nameLineH - pitches.reduce((sum, pitch) => sum + pitch, 0);
  domain.rows.forEach((row, i) => {
    const grow = (domain.milestones.flagPitch.get(row.id) ?? 0) - pitches[i]!;
    if (grow > 0 && grow <= free) { pitches[i]! += grow; free -= grow; }
  });
  const extra = pitches.reduce((sum, pitch) => sum + pitch - lanePitch, 0);
  // A short canvas squeezes the rows by the same factor, except that a row never goes below its text floor (its pitch less one label gap).
  const squeezed = squeezeRows(pitches, floors, Math.max(6 * n, bodyH - named * nameLineH));
  // Rows differ in height when one grows or a text floor holds one above the common squeeze.
  const uneven = extra > 0 || squeezed.pinned;
  const rowH = uneven ? lanePitch * squeezed.scale : Math.min(lanePitch, Math.max(6, (bodyH - named * nameLineH) / n));
  const rowHs = uneven ? squeezed.heights : pitches.map(() => rowH);
  const rowY = [rowsTop];
  for (let i = 0; i < n; i++) rowY.push(stacked ? rowY[i]! + rowHs[i]! + (domain.rows[i]!.shared && !sharedLine ? 0 : nameLineH) : uneven ? rowY[i]! + rowHs[i]! : rowsTop + (i + 1) * rowH);
  const band: GanttBand = {
    headerRowH, headerH, markerLabelH, markerStrip, headerTop, rowsTop, bodyH, rowH, rowHs, rowsBottom: stacked || uneven ? rowY[n]! : rowsTop + rowH * n,
    rowY, stacked, nameLineH, sharedLine, colHeaderH, stackedLineW: stackedLineW ?? 0, lanePitch, naturalRowsH: n * lanePitch + extra + named * nameLineH,
    ...(names ? { names } : {}),
  };
  return { frame, claims, band };
}

/**
 * Shrinks the pitches by one common factor to fit the budget. A row stops at its floor and the
 * others take the rest. Heights add up to more than the budget only when the floors do.
 */
function squeezeRows(pitches: readonly number[], floors: readonly number[], budget: number): { heights: number[]; scale: number; pinned: boolean } {
  const pinned = pitches.map(() => false);
  let scale = 1;
  for (let again = true; again;) {
    let fixed = 0;
    let free = 0;
    pitches.forEach((pitch, i) => { if (pinned[i]) fixed += floors[i]!; else free += pitch; });
    scale = free > 0 ? Math.max(0, Math.min(1, (budget - fixed) / free)) : 1;
    again = false;
    pitches.forEach((pitch, i) => { if (!pinned[i] && pitch * scale < floors[i]!) { pinned[i] = true; again = true; } });
  }
  return { heights: pitches.map((pitch, i) => (pinned[i] ? floors[i]! : pitch * scale)), scale, pinned: pinned.some(Boolean) };
}

const rowFont = (env: GanttEnv, row: NormRow): FontSpec => (row.indent === 0 ? env.fonts.strong : env.fonts.label);

/** What the rows and the width settle, once for every height, flag row and lane a request tries. A custom measurer keeps its calls. */
function perRows<V>(env: GanttEnv, rows: readonly NormRow[], key: string, compute: () => V): V {
  return env.measure === defaultMeasurer ? requestMemo(rows, key, compute) : compute();
}

/** Every row's narrowest complete name, and the least and the natural width of the band that holds the names of the rows with one. */
function completeNames(env: GanttEnv, rows: readonly NormRow[]): { names: RowLabel[]; narrowest: number; natural: number } {
  return perRows(env, rows, 'names', () => {
    const { fonts, measure } = env;
    const names = rows.map((row) => completeRowName(row, rowFont(env, row), measure, fonts.label));
    return { names, narrowest: Math.max(0, maxOf(names.filter((_, i) => !rows[i]!.shared).map(nameBandW))),
      natural: Math.max(0, maxOf(rows.filter((row) => !row.shared).map((row) => Math.min(row.indent, 6) * INDENT_PX
        + Math.max(measure(row.label, rowFont(env, row)).width, row.sublabel ? measure(row.sublabel, fonts.label).width : 0)))) };
  });
}

/** The narrowest complete two-line name; a word is never split or cut. The sublabel is one line in the label font. */
function completeRowName(row: NormRow, font: FontSpec, measure: TextMeasurer, subFont: FontSpec): RowLabel {
  const words = row.label.trim().split(/\s+/).filter(Boolean);
  let lines = [words.join(' ')];
  let width = measure(lines[0]!, font).width;
  for (let split = 1; split < words.length; split++) {
    const pair = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
    const needed = Math.max(...pair.map(line => measure(line, font).width));
    if (needed < width) { width = needed; lines = pair; }
  }
  return { lines, w: width, h: (lines.length - 1) * font.size * (font.lineHeight ?? 1.2) + font.size,
    indentPx: Math.min(row.indent, 6) * INDENT_PX, font, baseFont: font,
    ...(row.sublabel ? { sub: { text: row.sublabel, w: measure(row.sublabel, subFont).width, h: subFont.size } } : {}) };
}

function planMetadataColumns(
  rows: readonly NormRow[], headers: readonly string[] | undefined, startX: number,
  cap: number, headerY: number, headerH: number, font: FontSpec, headerFont: FontSpec,
  measure: TextMeasurer, target: RenderTarget | undefined,
  /** The authored settings per column, the widths they resolved to, and whether the block ends at the plot edge. */
  authored?: { overrides: GanttColumnSettings['meta']; widths: readonly (number | undefined)[]; flushEnd: boolean; keepAll: boolean },
): MetadataColumns {
  const count = Math.min(MAX_COLS, Math.max(0, maxOf(rows.map((row) => row.cols.length))));
  // One line per cell: place, then cut with the full text kept for <title>.
  // A column with an authored width, or any column where keepAll holds, shows its values in full at any length.
  const fitCell = (text: string, cellFont: FontSpec, k: number, reserve = 0) => {
    const fitted = fitText(text, cellFont, (authored?.keepAll || authored?.widths[k] !== undefined ? AUTHORED_CAP : cap) - reserve, 1, measure, { target, typeRole: cellFont === headerFont ? 'axis' : 'label' });
    return { text: fitted.lines[0] ?? '', ...(fitted.title ? { title: fitted.title } : {}) };
  };
  // A toned cell draws its marker before the text: the marker's width is reserved.
  const allTexts: MetadataColumns['colTexts'] = rows.map((row) => row.cols.slice(0, count).map((cell, k) =>
    cell.tone ? { ...fitCell(cell.text, font, k, SWATCH_RESERVE), tone: cell.tone } : fitCell(cell.text, font, k)));
  const allHeaders = Array.from({ length: count }, (_, index) => fitCell(headers?.[index] ?? '', headerFont, index));
  // A column shows its values in full, or it goes with its
  // header and the note line names each value (row) it held. A one-letter stub
  // with an ellipsis tells the reader nothing.
  const shown = allHeaders.flatMap((header, index) => (header.title === undefined && allTexts.every((row) => row[index]?.title === undefined) ? [index] : []));
  const colTexts = allTexts.map((row) => shown.flatMap((index) => (row[index] ? [row[index]!] : [])));
  const headerCells = shown.map((index) => allHeaders[index]!);
  const dropped: LabelRequest[] = rows.flatMap((row) => row.cols.slice(0, count).flatMap((cell, index) => (shown.includes(index) || !cell.text ? [] : [{
    id: `col:${row.id}:hidden${index}`, kind: 'activity' as const, typeRole: 'label' as const, owner: { categoryId: row.id }, text: cell.text, lines: [cell.text],
    font, priority: PRIORITY.extreme, redundant: true, suppressedAs: 'density' as const, owed: true, noteText: `${cell.text} (${row.label})`, candidates: [],
  }])));
  const headerTexts = headerCells.map((cell) => cell.text);
  const contentWs = headerTexts.map((text, index) => Math.max(
    12, measure(text, headerFont).width,
    maxOf(colTexts.map((row) => row[index]?.text ? measure(row[index]!.text, font).width + (row[index]!.tone ? SWATCH_RESERVE : 0) : 0)),
  ));
  // A width under the content stops at the content and a small gap: a value is never cut for it.
  const widthOf = (index: number) => authored?.widths[shown[index]!];
  const colWs = contentWs.map((content, index) => {
    const width = widthOf(index);
    if (width !== undefined) return Math.max(width, content + AUTHORED_MIN_GAP);
    return authored?.flushEnd && index === contentWs.length - 1 ? content : content + 10;
  });
  const aligned = !authored ? undefined : colWs.map((width, index) => ({
    inner: authored.flushEnd && index === colWs.length - 1 ? width : Math.max(contentWs[index]!, width - 10),
    ...(authored.overrides[shown[index]!]?.align ? { align: authored.overrides[shown[index]!]!.align } : {}),
  }));
  const colXs: number[] = [];
  const headerRequests: LabelRequest[] = [];
  let x = startX;
  headerTexts.forEach((text, index) => {
    colXs.push(x);
    if (text) {
      const size = measure(text, headerFont);
      const override = authored?.overrides[shown[index]!];
      const headAlign = override?.headAlign ?? override?.align;
      headerRequests.push({
        id: 'colHeader:' + index, kind: 'activity', owner: {}, text, lines: [text],
        ...(headerCells[index]!.title ? { title: headerCells[index]!.title } : {}),
        font: headerFont, typeRole: 'axis', priority: PRIORITY.total,
        candidates: [{
          slot: 'columnHeader', penalty: 0,
          rect: { x: headAlign ? alignedX(x, aligned![index]!.inner, size.width, headAlign) : x, y: headerY + (headerH - size.height) / 2, w: size.width, h: size.height },
        }],
      });
    }
    x += colWs[index]!;
  });
  return {
    colTexts, colWs, colXs, headerRequests: [...headerRequests, ...dropped],
    ...(authored ? { aligned: aligned!, shown, floors: contentWs.map((content) => content + AUTHORED_MIN_GAP) } : {}),
  };
}

/**
 * The stacked form's metadata: every cell in full on its row's name line
 * (labels.ts places them flush right), and one header line above the rows.
 */
function stackedColumns(env: GanttEnv, rows: readonly NormRow[], band: GanttBand, left: number, right: number): MetadataColumns {
  const headers = stackedHeaders(env, rows);
  return {
    colTexts: rows.map((row) => stackedCells(env, row).map((cell) => ({ text: cell.text, ...(cell.tone ? { tone: cell.tone } : {}) }))),
    colWs: [],
    colXs: [],
    headerRequests: [...(stackedNameHeadW(env) > 0 ? [nameHeadRequest(env, env.columns.name!.label!.trim(), { x: left, w: 0 }, band.rowsTop - band.colHeaderH, band.colHeaderH, left)] : []),
      ...(headers.length === 0 ? [] : stackedHeaderRequests(env, headers, band, right))],
  };
}

/** The stacked header line, flush right: one request per header, so each keeps its column's id. */
function stackedHeaderRequests(env: GanttEnv, headers: ReturnType<typeof stackedHeaders>, band: GanttBand, right: number): LabelRequest[] {
  const font = env.fonts.headerMajor;
  const gap = stackedGap(env).cell;
  let x = right;
  return [...headers].reverse().map((header) => {
    x -= header.w;
    const size = env.measure(header.line, font);
    const rect = { x, y: band.rowsTop - band.colHeaderH + (band.colHeaderH - size.height) / 2, w: header.w, h: size.height };
    x -= gap;
    return {
      id: 'colHeader:' + header.k, kind: 'activity' as const, owner: {}, text: header.text, lines: [header.line],
      font, typeRole: 'axis' as const, priority: PRIORITY.total,
      candidates: [{ slot: 'columnHeader', penalty: 0, rect }],
    };
  }).reverse();
}


/** The room a name head takes on the stacked header line: the head and the name gap. */
function stackedNameHeadW(env: GanttEnv): number {
  const label = env.columns.name?.label?.trim();
  return label ? env.measure(label, env.fonts.headerMajor).width + stackedGap(env).name : 0;
}

/** The head of the name column. */
function nameHeadRequest(env: GanttEnv, text: string, band: { x: number; w: number }, y: number, h: number, x?: number): LabelRequest {
  const font = env.fonts.headerMajor;
  const size = env.measure(text, font);
  const align = env.columns.name?.headAlign ?? env.columns.name?.align;
  return {
    id: 'colHeader:name', kind: 'activity', owner: {}, text, lines: [text], font, typeRole: 'axis', priority: PRIORITY.total,
    candidates: [{ slot: 'columnHeader', penalty: 0, rect: { x: x ?? (align ? alignedX(band.x, band.w, size.width, align) : band.x), y: y + (h - size.height) / 2, w: size.width, h: size.height } }],
  };
}

/** The widest a metadata cell draws before it is cut, at the 13 px label. */
export const COLUMN_CAP = 90;
/** The cap grows with the larger type of a slide. */
const fullColumnCap = (env: GanttEnv) => (columnPlan(env.options)?.smallCap ? COLUMN_CAP : COLUMN_CAP * Math.max(1, env.fonts.label.size / 13));
/** The cap of compact mode on a plot too narrow to give the timeline half its width. */
const COMPACT_COLUMN_CAP = 30;
/** Past any cell: a column with an authored width is never cut. */
const AUTHORED_CAP = 1e6;
/** The least air after a column's content when an authored width is narrower. */
const AUTHORED_MIN_GAP = 4;
/** The least timeline an authored width may leave. */
export const MINIMUM_TIMELINE = 80;
const NO_AUTHORED_WIDTHS: AuthoredWidths = { meta: [], keepAll: false, floored: [], capped: [] };

/** The narrowest band that holds every complete name and the name head. */
function nameFloorW(env: GanttEnv, rows: readonly NormRow[]): number {
  return Math.max(completeNames(env, rows).narrowest, nameHeadW(env));
}

/** The px the columns may take beside the names: the plot less the gaps, the least timeline and the milestone lane. */
function columnRoom(env: GanttEnv, domain: GanttDomain, plotW: number, hasColumns: boolean): number {
  const laneReserve = domain.milestones.laneLabelW && env.options.mode !== 'compact' ? 12 + domain.milestones.laneLabelW : 0;
  return plotW - 12 - (hasColumns ? (env.columns.metaAfter ? 12 : 4) : 0) - Math.max(MINIMUM_TIMELINE, columnPlan(env.options)?.minimumTimeline ?? 0) - laneReserve;
}

/** Whether the columns fit in the table form at their authored widths, and every other column at its full text. */
function authoredColumnsFit(env: GanttEnv, domain: GanttDomain, plotW: number): boolean {
  const { name, meta } = env.columns;
  const { rows } = domain;
  const plan = planMetadataColumns(rows, env.columns.headers, 0, COLUMN_CAP, 0, 0, env.fonts.label, env.fonts.headerMajor, env.measure, env.options.target,
    { overrides: meta, widths: meta.map((column) => column?.width), flushEnd: false, keepAll: true });
  const used = plan.colWs.reduce((sum, width) => sum + width, 0) + Math.max(name?.width ?? 0, nameFloorW(env, rows));
  return used <= columnRoom(env, domain, plotW, plan.colWs.length > 0);
}

/**
 * What the authored widths resolve to on a plot of this width. A width under
 * the content stops there, and a width that leaves less than the least timeline
 * gives way, last column first. Both warn. Where the content alone leaves no
 * timeline, the metadata widths stand down, so an authored width never refuses.
 */
function authoredWidths(env: GanttEnv, domain: GanttDomain, plotW: number): AuthoredWidths {
  const { name, meta } = env.columns;
  if (!env.columns.layoutAuthored) return NO_AUTHORED_WIDTHS;
  const { fonts, measure, options } = env;
  const { rows } = domain;
  const nameFloor = nameFloorW(env, rows);
  const widths = meta.map((column) => column?.width);
  const plan = planMetadataColumns(rows, env.columns.headers, 0, columnCap(env, rows, plotW), 0, 0, fonts.label, fonts.headerMajor, measure, options.target,
    { overrides: meta, widths, flushEnd: false, keepAll: true });
  const floored = [
    ...(name?.width !== undefined && name.width < nameFloor ? ['name'] : []),
    ...plan.shown!.flatMap((k, index) => (widths[k] !== undefined && widths[k]! < plan.floors![index]! ? [`meta${k}`] : [])),
  ];
  const drawn = plan.colWs.slice();
  const room = columnRoom(env, domain, plotW, drawn.length > 0);
  const stepW = name?.width === undefined ? undefined : steppedNameW(env, domain, plotW, Math.max(name.width, nameFloor), room - drawn.reduce((sum, width) => sum + width, 0));
  let nameW = name?.width === undefined ? undefined : stepW ?? Math.max(name.width, nameFloor);
  let excess = drawn.reduce((sum, width) => sum + width, 0) + (nameW ?? nameFloor) - room;
  const capped: string[] = [];
  for (let index = drawn.length - 1; index >= 0 && excess > 0; index--) {
    const k = plan.shown![index]!;
    if (widths[k] === undefined) continue;
    const cut = Math.min(excess, drawn[index]! - plan.floors![index]!);
    if (cut <= 0) continue;
    drawn[index]! -= cut;
    widths[k] = drawn[index]!;
    excess -= cut;
    capped.push(`meta${k}`);
  }
  if (excess > 0 && nameW !== undefined && nameW > nameFloor) {
    const cut = Math.min(excess, nameW - nameFloor);
    nameW -= cut;
    excess -= cut;
    capped.push('name');
  }
  if (excess > 0) {
    meta.forEach((column, k) => { if (column?.width !== undefined && !capped.includes(`meta${k}`)) capped.push(`meta${k}`); widths[k] = undefined; });
  }
  return { ...(nameW === undefined ? {} : { name: nameW }), ...(stepW === undefined ? {} : { nameGaveWay: true as const }), meta: widths, keepAll: excess <= 0,
    floored: stepW === undefined ? floored : floored.filter((id) => id !== 'name'), capped };
}

const oneLine = (row: NormRow): string => row.label.trim().split(/\s+/).join(' ');

/** The width that holds each row's name on one line, with the row's indent. */
const singleLineNameW = (env: GanttEnv, row: NormRow): number => Math.min(row.indent, 6) * INDENT_PX
  + env.measure(oneLine(row), rowFont(env, row)).width;

/** The width the plan's name step picks: of the widths over `from` that unwrap a row, within what the names get by default. */
function steppedNameW(env: GanttEnv, domain: GanttDomain, plotW: number, from: number, available: number): number | undefined {
  const step = columnPlan(env.options)?.nameStep;
  if (step === undefined) return undefined;
  const budget = defaultNameBudget(env, domain.rows, plotW, available);
  const steps = [...new Set(domain.rows.map((row) => singleLineNameW(env, row)))].filter((width) => width > from && width <= budget).sort((a, b) => a - b);
  return steps[Math.min(step, steps.length - 1)];
}

/** The width the names get with no authored width. */
function defaultNameBudget(env: GanttEnv, rows: readonly NormRow[], plotW: number, available: number): number {
  const { narrowest, natural } = completeNames(env, rows);
  return Math.max(narrowest, Math.min(natural, plotW * 0.3, available));
}

/** The width a name head asks of the name band. */
function nameHeadW(env: GanttEnv): number {
  const label = env.columns.name?.label?.trim();
  return label ? env.measure(label, env.fonts.headerMajor).width : 0;
}

/** The authored settings a table-form plan reads; undefined without overrides, so a plain chart takes the old path. */
function authoredPlan(env: GanttEnv, widths: AuthoredWidths, flushEnd: boolean) {
  return env.columns.authored || env.columns.layoutAuthored ? { overrides: env.columns.meta, widths: widths.meta, flushEnd, keepAll: widths.keepAll } : undefined;
}

/**
 * Both modes keep the full cap while the timeline keeps at least half the
 * plot beside the names and the columns: a tight height
 * removes no column that only needs width, and a narrow plot gives the same
 * drawing in either mode. On a narrower plot the columns go.
 */
function columnCap(env: GanttEnv, rows: readonly NormRow[], plotW: number): number {
  return perRows(env, rows, `cap:${plotW}`, () => {
    const { fonts, measure } = env;
    // A cap that leaves too little timeline steps down.
    for (const cap of new Set([fullColumnCap(env), COLUMN_CAP])) {
      const colWs = planMetadataColumns(rows, env.columns.headers, 0, cap, 0, 0, fonts.label, fonts.headerMajor, measure, env.options.target).colWs;
      const timeline = plotW - defaultNameBudget(env, rows, plotW, Infinity) - 12 - colWs.reduce((sum, width) => sum + width, 0) - 4;
      if (colWs.length === 0 || timeline >= STACKED_TIMELINE_SHARE * plotW) return cap;
    }
    return COMPACT_COLUMN_CAP;
  });
}

/** The name band holds the wider of the name and its sublabel, which is never wrapped or cut. */
const nameBandW = (name: RowLabel) => name.indentPx + Math.max(name.w, name.sub?.w ?? 0);

/** The row names as drawn on a plot of this width, and the narrowest band that holds every complete name. The frame needs their heights for the row floors, the body for their widths. */
function rowNames(env: GanttEnv, domain: GanttDomain, plotW: number, stacked: boolean): RowNames {
  return perRows(env, domain.rows, `bands:${plotW}:${stacked}`, () => {
    const { fonts, measure } = env;
    const { rows, milestones } = domain;
    const widths = authoredWidths(env, domain, plotW);
    const measuredColumns = planMetadataColumns(
      rows, env.columns.headers, 0, columnCap(env, rows, plotW), 0, 0, fonts.label, fonts.headerMajor, measure, env.options.target, authoredPlan(env, widths, env.columns.metaAfter),
    ).colWs;
    const { names, narrowest } = completeNames(env, rows);
    const minimumTimeline = 80;
    const laneLabelW = milestones.laneLabelW;
    const laneReserve = laneLabelW && env.options.mode !== 'compact' ? 12 + laneLabelW : 0;
    const availableNames = plotW - 12 - measuredColumns.reduce((sum, width) => sum + width, 0)
      - (measuredColumns.length ? (env.columns.metaAfter ? 12 : 4) : 0) - minimumTimeline - laneReserve;
    const nameBudget = widths.name ?? defaultNameBudget(env, rows, plotW, availableNames);
    const rowLabels = names.map((name, i) => {
      const text = oneLine(rows[i]!);
      const width = measure(text, name.font).width;
      return stacked || width + name.indentPx <= nameBudget ? { ...name, lines: [text], w: width, h: name.font.size } : name;
    });
    return { rowLabels, minimumLabelBandW: narrowest };
  });
}

/** Horizontal layout: row labels (indented) and up to three measured text columns, then the timeline. */
export function ganttBody(
  env: GanttEnv,
  domain: GanttDomain,
  frame: FrameResult,
  band: GanttBand,
  warnings: LintWarning[],
): GanttBody {
  const { fonts, measure } = env;
  const { rows, milestones, d0Day, d1Day } = domain;
  const plot0 = frame.plot;
  const metaAfter = env.columns.metaAfter && !band.stacked;
  const widths = band.stacked ? NO_AUTHORED_WIDTHS : authoredWidths(env, domain, plot0.w);
  const planColumns = (startX: number) => planMetadataColumns(
    rows, env.columns.headers, startX, columnCap(env, rows, plot0.w), band.headerTop, band.headerH, fonts.label, fonts.headerMajor, measure, env.options.target, authoredPlan(env, widths, metaAfter),
  );
  const laneLabelW = milestones.laneLabelW;
  const { rowLabels, minimumLabelBandW } = band.names ?? rowNames(env, domain, plot0.w, band.stacked);
  const namesW = Math.max(0, maxOf(rowLabels.filter((_, i) => !rows[i]!.shared).map(nameBandW)));
  const labelBandW = band.stacked || !env.columns.name ? namesW : Math.max(namesW, widths.name ?? 0, nameHeadW(env));
  // Stacked: names and cells sit on the rows' name lines, and the timeline takes the full plot width.
  const plotRight = plot0.x + plot0.w;
  const metaW = (plan: MetadataColumns) => plan.colWs.reduce((sum, width) => sum + width, 0);
  const columns = band.stacked ? stackedColumns(env, rows, band, plot0.x, plotRight)
    : metaAfter ? planColumns(plotRight - metaW(planColumns(0))) : planColumns(plot0.x + labelBandW + 12);
  const colCount = columns.colWs.length;
  const metaGap = colCount > 0 ? (metaAfter ? 12 : 4) : 0;
  const trailing = metaAfter ? metaW(columns) + metaGap : 0;
  const bodyX = band.stacked ? plot0.x : metaAfter ? plot0.x + labelBandW + 12 : plot0.x + labelBandW + 12 +
    columns.colWs.reduce((sum, width) => sum + width, 0) + (colCount > 0 ? 4 : 0);
  const availableBodyW = Math.max(40, plotRight - bodyX - trailing);
  const nameLabel = env.columns.name?.label?.trim();
  if (nameLabel && !band.stacked) columns.headerRequests.push(nameHeadRequest(env, nameLabel, { x: plot0.x, w: labelBandW }, band.headerTop, band.headerH));
  const laneGap = 12;
  const laneEnabled = !band.stacked && !(env.options as { [NO_LANE]?: true })[NO_LANE] && laneLabelW > 0 && env.options.mode !== 'compact' && availableBodyW >= 80 + laneGap + laneLabelW;
  if (laneLabelW > 0 && !laneEnabled && !band.stacked && !(env.options as { [NO_LANE]?: true })[NO_LANE]) {
    warnings.push({
      code: 'milestone-lane-overflow',
      severity: 'warn',
      message: 'milestone labels cannot reserve a shared leader lane at this canvas width',
      suggest: 'increase chart width or shorten milestone labels',
    });
  }
  const bodyW = Math.max(40, availableBodyW - (laneEnabled ? laneGap + laneLabelW : 0));
  // An edge marker's room in days follows from the body width: r px at that edge.
  const { start: rL, end: rR } = domain.edgeR;
  const dayW = (bodyW - rL - rR) / (d1Day - d0Day);
  const dayFrom = d0Day - rL / dayW;
  const dayTo = d1Day + rR / dayW;
  const x = rL || rR ? (day: number): number => bodyX + (day - dayFrom) * dayW : (day: number): number => bodyX + ((day - d0Day) / (d1Day - d0Day)) * bodyW;
  const ruleClaims = [
    ...domain.events.map((event) => ({ x: x(event.ruleDay), halfWidth: 4, gap: RULE_LABEL_GAP.eventRule })), // a slide seat keeps 7 px off an event rule
    ...(domain.todayDay === null ? [] : [{ x: x(domain.todayDay + 0.5), halfWidth: 1, gap: RULE_LABEL_GAP.todayLine }]),
  ].sort((a, b) => a.x - b.x);
  // Where each clustered milestone label centres in the lane: spread over its rows.
  const clusteredLabelY = new Map<Id, number>();
  for (const group of domain.milestones.clusters) {
    const minRow = minOf(group.map((entry) => entry.rowIndex));
    const maxRow = maxOf(group.map((entry) => entry.rowIndex));
    const spread = spread1DResult(
      group.map((entry) => ({
        desired: band.stacked ? laneTop(band, rows, entry.rowIndex) + 0.5 * band.rowHs[entry.rowIndex]! : band.rowY[entry.rowIndex]! + 0.5 * band.rowHs[entry.rowIndex]!,
        size: entry.size.height,
      })),
      band.stacked ? [laneTop(band, rows, minRow), laneTop(band, rows, maxRow) + band.rowHs[maxRow]!]
        : [band.rowY[minRow]!, band.rowY[maxRow + 1]!],
      3,
    );
    const centers = spread.positions;
    group.forEach((entry, index) => clusteredLabelY.set(entry.item.id, centers[index]!));
  }
  return {
    inner: plot0,
    plot: { x: bodyX, y: band.headerTop, w: bodyW, h: band.rowsBottom - band.headerTop },
    rowLabels,
    labelBandW: band.stacked ? 0 : labelBandW,
    minimumLabelBandW,
    columns,
    metaGap,
    rowsRight: metaAfter ? plotRight : bodyX + bodyW,
    timelineRight: plotRight - trailing,
    authoredWidths: widths,
    bodyX,
    bodyW,
    laneGap,
    laneEnabled,
    laneX: bodyX + bodyW + laneGap,
    x,
    dayFrom,
    dayTo,
    ruleClaims,
    clusteredLabelY,
  };
}
