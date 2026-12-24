import { chartString } from './strings/eventLane';
/**
 * The event lane (column, combo, line): dated events set in a band between
 * the header and the plot, each a block of group and date, title and detail,
 * with a thin pole down to the data. An event that does not fit keeps a
 * numbered marker on its pole and an entry in the event key, which the frame
 * draws above the footnotes. Periods draw a thin bar in the lane.
 *
 * Pure and chart-agnostic: `settleEventLane` reads the annotations against
 * the categories, measures and packs the blocks and sizes the lane and the
 * key with the chart's own frame and plot functions, and `emitEventLane`
 * draws what was packed once the data is on the canvas. Both load with the
 * annotation engine (core/annotateEngine); layouts reach them through
 * core/annotatePass, so a chart without an event never fetches this module.
 *
 * The engine prints the authored strings, the authored date as day and month and
 * the marker numbers; it composes nothing else. A pole never appears without
 * its text or its number: an event whose text the solver hides loses its
 * pole with it. Design basis: newspaper chart style guides (event labels in a band
 * with thin rules, thin period bars, numbered key on narrow screens), numbered
 * comments in chart notation, web chart tools (ranges behind, lines above).
 */

import type { InteractionEvent } from './a11y/types';
import { eventReading } from './eventReading';
import { hasCompleteTextWidths } from './fontMetrics/injected';
import { requestMemo } from './layoutPlan';
import { LANE_ROOM, recordFreedChrome, recordPartNeed } from './footer';
import { wrapFootnote, type FrameBand, type FrameResult, type LegendItemInput } from './frame';
import { round2 as r2, unionRect, type Point, type Rect, type Size } from './geometry';
import { parseISODate } from './isoDate';
import { parseTimeText } from './isoTime';
import { spread1DResult } from './collide';
import type { OccupiedClaim, OccupiedIndex } from './label/occupied';
import { PRIORITY, solveLabels, type LabelRequest, type SolveCtx } from './label/solver';
import { NormalizeError } from './normalize/shared';
import { isRefused } from './schema/refusals';
import { heightOmitted } from './sizing';
import { laneForm, raiseLaneGap, TARGET_SIZE, withLaneForm, type LaneForm, type TargetSizeOptions } from './target';
import { isCachedTextMeasurer, wrapText, type FontSpec, type TextMeasurer } from './text';
import { colorblindPaint, microType, panelTypeClass, typeWidthClass, emphasisWeight, strokeToken, dashToken } from './theme';
import { annotationRef, defaultAnnotationId, type Annotation, type EventGlyph, type EventOptions, type EventTone } from './types/annotations';
import type { Id, OwnerRef } from './types/cell';
import type { Geometry, LayoutResult, LintWarning, Paint, PlacedAnnotation, PlacedLabel, SceneNode } from './types/scene';
import type { Theme } from './types/theme';
import { maxOf, minOf, pushAll } from './arrays';
import { dayText } from './dayText';

type EventAnnotation = Extract<Annotation, { kind: 'event' }>;

/** An event resolved against the categories; the chart supplies x later. */
interface LaneEvent {
  id: Id;
  order: number;
  ci: number;
  /** Time position in category units: category index plus the fraction of its period. */
  pos: number;
  date?: string;
  group?: string;
  /** The group's glyph, or a dot for an ungrouped event with a tone. */
  glyph?: EventGlyph;
  paint: Paint;
  title: string;
  detail: string[];
  /** Further changes on this date: the lane and the key draw a "+N" after the title, the reading lists them. */
  more: number;
  /** The event in full, for the SVG title and description, the records and the hover card. */
  reading: InteractionEvent;
  priority: number;
  placement: 'auto' | 'key' | 'inline';
  /** A period in category units; `open` when it runs past the last category. */
  period?: { from: number; to: number; open: boolean };
}

const GLYPHS: EventGlyph[] = ['dot', 'triangle', 'diamond', 'square'];
const DAY_MS = 864e5;

const byTime = (a: LaneEvent, b: LaneEvent) => a.pos - b.pos || a.order - b.order;

/** The title as the lane and the key set it: with a compact +N when more changes share the date. */
const shownTitle = (ev: LaneEvent) => (ev.more > 0 ? `${ev.title} +${ev.more}` : ev.title);
/** The one line a marker request holds for an event. */
const plainTitle = (ev: LaneEvent) => shownTitle(ev).replace(/\n/g, ' ');
const detailLines = (detail: string | string[] | undefined): string[] => (detail === undefined ? [] : Array.isArray(detail) ? detail : [detail]);

/** The events of an annotation list, placed on the categories; everything else stays with the annotation pass. */
function resolveEvents(input: {
  annotations: readonly Annotation[];
  categories: readonly { id: Id; label?: string; date?: string }[];
  events?: EventOptions;
  language?: string;
  colorblindSafe?: boolean;
  /** Line charts honour `labelPlacement: 'inline'`. */
  inline: boolean;
  scale?: LaneScale;
  warnings: LintWarning[];
}): LaneEvent[] {
  const { categories: cats, warnings } = input;
  const n = cats.length;
  const catIndex = new Map(cats.map((c, i) => [c.id, i] as const));
  const days = cats.map((c) => (c.date ? parseISODate(c.date) : null));
  const dated = n > 0 && days.every((d) => d !== null);
  const dayOf = (d: Date) => Math.round(d.getTime() / DAY_MS);
  const catDays = dated ? days.map((d) => dayOf(d!)) : [];
  const spanEnd = dated ? catDays[n - 1]! + (n > 1 ? catDays[n - 1]! - catDays[n - 2]! : 1) : 0;
  /** Category position of a day, or null outside the span. */
  const posOfDay = (day: number): number | null => {
    if (day < catDays[0]! || day >= spanEnd) return null;
    let ci = 0;
    for (let i = 0; i < n; i++) if (catDays[i]! <= day) ci = i;
    const next = ci < n - 1 ? catDays[ci + 1]! : spanEnd;
    return ci + (day - catDays[ci]!) / Math.max(1, next - catDays[ci]!);
  };
  const groups = new Map((input.events?.groups ?? []).map((g, i) => [g.id, { ...g, glyph: g.glyph ?? GLYPHS[i % GLYPHS.length]! }] as const));
  const paintOf = (tone: EventTone): Paint =>
    tone === 'neutral' ? { token: 'inkMuted' } : input.colorblindSafe ? colorblindPaint(tone) : { token: tone };
  const out: LaneEvent[] = [];
  input.annotations.forEach((annotation, index) => {
    if (annotation.kind !== 'event') return;
    const ann = annotation as EventAnnotation;
    const id = defaultAnnotationId(ann, index);
    const ref = annotationRef(annotation, index, `options.annotations[${index}]`);
    const warn = (code: string, message: string, suggest?: string) =>
      warnings.push({ code, severity: 'warn', message, owner: { annotationId: id }, ...(suggest ? { suggest } : {}) });
    let pos: number;
    let date: string | undefined;
    let when: Pick<InteractionEvent, 'date' | 'dateText' | 'place'>;
    let period: LaneEvent['period'];
    if (ann.date !== undefined && input.scale) {
      // A continuous axis: the position is the x value itself, between readings or on one.
      const scale = input.scale;
      const x = scale.read(ann.date, `options.annotations[${index}].date`, false);
      if (x < scale.lo || x > scale.hi) {
        warn('event-out-of-range', `event '${id}' at ${ann.date} lies outside the chart's x range — not drawn`);
        return;
      }
      pos = x;
      date = scale.short(x);
      when = { date: ann.date, dateText: scale.full(x) };
      if (ann.end !== undefined) {
        const end = scale.read(ann.end, `options.annotations[${index}].end`, true);
        if (end < x) warn('bad-anchor', `event '${id}': its end lies before its date — drawn without its period`);
        else period = { from: x, to: Math.min(scale.hi, end), open: end > scale.hi };
      }
    } else if (ann.date !== undefined) {
      if (!dated) {
        throw new NormalizeError('event-date-unresolvable', `${ref.name}.date`,
          `event '${id}' has a date, but not every category carries an ISO date to place it by`,
          "give each category an ISO 'date', or anchor the event to a category with 'at'", undefined, ref.segments.length ? [...ref.segments, 'date'] : []);
      }
      const parsed = parseISODate(ann.date);
      if (!parsed && parseTimeText(ann.date)) {
        throw new NormalizeError('event-time-needs-x-axis', `${ref.name}.date`,
          `event '${id}' gives a time of day, and the categories are days, so the time has no place`,
          "give the day only (yyyy-mm-dd), or draw the readings on a continuous axis: data.x with options.xAxis: { type: 'time' }", undefined, ref.segments.length ? [...ref.segments, 'date'] : []);
      }
      const at = parsed ? posOfDay(dayOf(parsed)) : null;
      if (at === null) {
        warn('event-out-of-range', `event '${id}' on ${ann.date} lies outside the chart's categories — not drawn`);
        return;
      }
      pos = at;
      date = dayText(parsed!, input.language, false);
      when = { date: ann.date, dateText: dayText(parsed!, input.language) };
      const end = ann.end ? parseISODate(ann.end) : null;
      if (end) {
        const endDay = dayOf(end) + 1;
        period = { from: pos, to: Math.min(n, posOfDay(endDay) ?? n), open: endDay > spanEnd };
      }
    } else {
      const catId = typeof ann.at === 'string' ? ann.at : ann.at && 'categoryId' in ann.at ? ann.at.categoryId : undefined;
      const ci = catId === undefined ? undefined : catIndex.get(catId);
      if (ci === undefined) {
        warn('bad-anchor', `event '${id}': unresolvable category`);
        return;
      }
      pos = ci;
      const place = cats[ci]!.label ?? catId!;
      when = { place: place.replace(/\n/g, ' ') };
      if (ann.to !== undefined) {
        const to = catIndex.get(ann.to);
        if (to === undefined || to < ci) warn('bad-anchor', `event '${id}': 'to' names no category at or after '${catId}' — drawn without its period`);
        else period = { from: ci, to: to + 1, open: false };
      }
    }
    const group = ann.group === undefined ? undefined : groups.get(ann.group);
    if (ann.group !== undefined && !group) {
      warn('event-group-unknown', `event '${id}' names group '${ann.group}', which options.events.groups does not declare — drawn without a kind`,
        `declare { id: '${ann.group}', label } in options.events.groups`);
    }
    const tone = ann.tone ?? group?.tone ?? 'neutral';
    const items = [{ label: ann.label, detail: ann.detail }, ...(ann.items ?? [])]
      .map((item) => ({ title: item.label.replace(/\n/g, ' '), detail: detailLines(item.detail) }));
    out.push({
      id,
      order: index,
      ci: input.scale ? pos : Math.floor(pos),
      pos,
      ...(date ? { date } : {}),
      ...(group ? { group: group.label } : {}),
      // An ungrouped event with a tone still shows it: a dot in the tone.
      ...(group ? { glyph: group.glyph } : tone !== 'neutral' ? { glyph: 'dot' as const } : {}),
      paint: paintOf(tone),
      title: ann.label,
      detail: detailLines(ann.detail),
      more: ann.items?.length ?? 0,
      reading: { ...when!, ...(group ? { group: group.label } : {}), ...(input.scale ? {} : { categoryId: cats[Math.floor(pos)]!.id }), ...(date ? { day: date } : {}), items },
      priority: ann.priority ?? 0,
      placement: input.inline && ann.labelPlacement === 'inline' ? 'inline' : ann.placement ?? input.events?.placement ?? 'auto',
      ...(period ? { period } : {}),
    });
  });
  return out;
}

/** One numbered entry of the event key, in time order. */
interface EventKeyEntry {
  /** The event's annotation id, the owner of its nodes. */
  id: Id;
  n: number;
  paint: Paint;
  glyph?: EventGlyph;
  /** The authored date, formatted. */
  date?: string;
  group?: string;
  title: string;
  detail?: string;
  /** The event in full, the `<title>` of its title line. */
  reading: string;
}

interface EventKeyInput {
  entries: EventKeyEntry[];
  /** Entries packed into as many columns as shorten the key, where every title sets in this many lines at most. */
  dense?: number;
  /** Every column keeps the same width. */
  even?: true;
  title?: string;
}

/** The shape that tells an event kind apart without colour; `s` scales it with the type. */
function eventGlyphNode(glyph: EventGlyph, cx: number, cy: number, s: number, paint: Paint, id: Id, owner: OwnerRef, part: string): SceneNode {
  if (glyph === 'dot') return { t: 'circle', id, cx: r2(cx), cy: r2(cy), r: r2(3.1 * s), fill: paint, owner, part };
  const pts = glyph === 'triangle'
    ? [[-3.6, -2.6], [3.6, -2.6], [0, 3.4]]
    : glyph === 'diamond' ? [[0, -3.8], [3.8, 0], [0, 3.8], [-3.8, 0]] : [[-3, -3], [3, -3], [3, 3], [-3, 3]];
  const d = `${pts.map(([dx, dy], i) => `${i === 0 ? 'M' : 'L'}${r2(cx + dx! * s)} ${r2(cy + dy! * s)}`).join('')}Z`;
  return { t: 'path', id, d, fill: paint, owner, part };
}

/** The numbered ring of an event marker; the number is drawn by the caller. */
function eventRingNode(theme: Theme, cx: number, cy: number, r: number, paint: Paint, id: Id, owner: OwnerRef, part: string, title?: string, focusStop?: true): SceneNode {
  return { t: 'circle', id, cx: r2(cx), cy: r2(cy), r: r2(r), fill: { token: 'background' }, stroke: paint, strokeWidth: strokeToken(theme, 'mark'), ...(title ? { title } : {}), ...(focusStop ? { focusStop } : {}), owner, part };
}

/** Air between two event markers side by side, past their ring strokes. */
const MARKER_GAP = 5;

/** Type of the event lane and key: header and detail in the footnote role, titles in the axis role, numbers in micro. */
function eventFonts(theme: Theme) {
  const family = theme.type.family;
  const note: FontSpec = { family, ...theme.type.footnote };
  const title: FontSpec = { family, ...theme.type.axis, weight: emphasisWeight(theme) };
  const num: FontSpec = { ...microType(theme) };
  return {
    note,
    title,
    num,
    noteLH: note.size * (note.lineHeight ?? 1.3),
    titleLH: title.size * (title.lineHeight ?? 1.2),
    glyphS: note.size / 9,
    ringR: num.size * 0.8125,
  };
}

/** The renderers' ascent fraction: a text node's y is the top of its line box, the baseline sits this far below. */
const EVENT_TEXT_ASCENT = 0.88;
const KEY_COL_MIN = 380;
const KEY_COL_GAP = 28;
/** The compact key tries up to this many columns, none narrower than this. */
const KEY_PACK_MAX = 6;
const KEY_PACK_COL_MIN = 146;
const KEY_ENTRY_GAP = 4;

/**
 * The event key: numbered entries in time order, one or two columns (two
 * when the content width holds two of 380px). Each column aligns its own
 * dates right and its own kind labels; the title and the detail run as one
 * flow with a hanging indent. Nothing is cut.
 */
function keyBand(key: EventKeyInput, x0: number, width: number, theme: Theme, measure: TextMeasurer) {
  const f = eventFonts(theme);
  const n = key.entries.length;
  // Two columns when the width holds two of 380px, or when every entry fits
  // one line of a half column (a titles-only key on a narrow canvas).
  const half = (width - KEY_COL_GAP) / 2;
  const titleWidth = (e: EventKeyEntry) => maxOf(e.title.split('\n').map((line) => measure(line, f.title).width));
  const groupWidth = (e: EventKeyEntry) => (e.group ? measure(e.group, f.note).width : 0) + (e.glyph ? 11 * f.glyphS : 0);
  const oneLine = (e: EventKeyEntry) => 2 * f.ringR + 5 + (e.date ? measure(e.date, f.note).width + 8 : 0)
    + (e.group ? groupWidth(e) + 8 : 0) + titleWidth(e)
    + (e.detail ? 6 + measure(e.detail, f.note).width : 0);
  const firstH = Math.max(f.titleLH, 2 * f.ringR + 1);
  const titleH = key.title ? f.noteLH + 2 : 0;
  const build = (cols: number) => {
    const colW = (width - (cols - 1) * KEY_COL_GAP) / cols;
    const perCol = Math.ceil(n / cols);
    const parts = Array.from({ length: cols }, (_, c) => {
      const entries = key.entries.slice(c * perCol, (c + 1) * perCol);
      const dateW = Math.max(0, maxOf(entries.map((e) => (e.date ? measure(e.date, f.note).width : 0))));
      const groupW = Math.max(0, maxOf(entries.map(groupWidth)));
      const dateX = 2 * f.ringR + 5;
      const groupX = dateX + (dateW > 0 ? dateW + 8 : 0);
      const textX = groupX + groupW + (entries.some((e) => e.group) ? 8 : 0);
      return { entries, dateX, dateW, groupX, textX, need: textX + Math.max(0, maxOf(entries.map(titleWidth))) };
    });
    // Where a title of a packed key wraps in an even column, the columns that have air give it their room.
    const spare = (width - (cols - 1) * KEY_COL_GAP - parts.reduce((sum, part) => sum + part.need, 0)) / cols;
    const share = key.dense && !key.even && spare >= 0 && parts.some((part) => part.need > colW);
    let nextX = 0;
    const columns = parts.map(({ entries, need, ...at }) => {
      const x = nextX;
      const w = share ? need + spare : colW;
      nextX += w + KEY_COL_GAP;
      const textW = Math.max(40, w - at.textX);
      let y = 0;
      const rows = entries.map((e) => {
        const titleW = titleWidth(e);
        // An authored line break stays, and each line wraps on its own.
        const titleLines = e.title.split('\n').flatMap((line) => (measure(line, f.title).width <= textW ? [line] : wrapFootnote(line, f.title, textW, measure)));
        let first = '';
        let rest = e.detail ?? '';
        if (rest && titleLines.length === 1) {
          const words = rest.split(' ');
          const room = textW - titleW - 6;
          let k = 0;
          while (k < words.length && measure(words.slice(0, k + 1).join(' '), f.note).width <= room) k++;
          // No single-word widow on the next line: it takes two words at least.
          if (k === words.length - 1 && k > 1) k--;
          // A break prefers the authored separator, which the break replaces.
          const dot = k < words.length ? words.slice(0, k + 1).lastIndexOf('·') : -1;
          const cut = dot > 0 ? dot : k;
          first = words.slice(0, cut).join(' ');
          rest = words.slice(words[cut] === '·' ? cut + 1 : cut).join(' ');
        }
        const restLines = rest ? wrapFootnote(rest, f.note, textW, measure) : [];
        const h = firstH + (titleLines.length - 1) * f.titleLH + restLines.length * f.noteLH;
        const row = { e, y, titleW, titleLines, first, restLines, h };
        y += h + KEY_ENTRY_GAP;
        return row;
      });
      return { ...at, x, rows, h: Math.max(0, y - KEY_ENTRY_GAP) };
    });
    return { cols, colW, columns, h: titleH + Math.max(...columns.map((column) => column.h)) };
  };
  // One or two columns. A dense key packs its entries into as few lines as the width allows: the column
  // count with the lowest key. The compact key wraps a title for it, the full key keeps each on its line.
  const plain = () => build(n > 1 && (width >= 2 * KEY_COL_MIN + KEY_COL_GAP || key.entries.every((e) => oneLine(e) <= half)) ? 2 : 1);
  const { columns, h } = Array.from({ length: key.dense ? Math.min(n, KEY_PACK_MAX) : 0 }, (_, i) => build(i + 1))
    .filter((layout) => layout.colW >= KEY_PACK_COL_MIN && layout.columns.every((column) => column.rows.every((row) => row.titleLines.length <= key.dense!)))
    .reduce<ReturnType<typeof build> | undefined>((best, layout) => (best === undefined || layout.h < best.h ? layout : best), key.dense === 1 ? plain() : undefined) ?? plain();
  const draw = (top: number, nid: (part: string) => Id): SceneNode[] => {
    const nodes: SceneNode[] = [];
    const text = (x: number, y: number, lines: string[], font: FontSpec, ink: Paint, owner: OwnerRef, align: 'start' | 'middle' | 'end' = 'start', role: 'note' | 'value' = 'note', title?: string) =>
      nodes.push({ t: 'text', id: nid('eventKey'), x: r2(x), y: r2(y), lines, align, typeRole: font === f.num ? 'micro' : font === f.title ? 'axis' : 'footnote', font, ink, ...(title ? { title } : {}), owner, part: 'eventKey', role });
    if (key.title) text(x0, top, [key.title], f.note, { token: 'inkMuted' }, {});
    columns.forEach((column) => {
      const cx0 = x0 + column.x;
      for (const row of column.rows) {
        const owner = { annotationId: row.e.id };
        const rowTop = top + titleH + row.y;
        const titleTop = rowTop + (firstH - f.titleLH) / 2;
        const base = titleTop + f.title.size * EVENT_TEXT_ASCENT;
        const at = (font: FontSpec) => base - font.size * EVENT_TEXT_ASCENT;
        const midY = base - 0.35 * f.title.size;
        nodes.push(eventRingNode(theme, cx0 + f.ringR, midY, f.ringR, row.e.paint, nid('eventKey'), owner, 'eventKey'));
        text(cx0 + f.ringR, midY - 0.53 * f.num.size, [String(row.e.n)], f.num, { token: 'ink' }, owner, 'middle', 'value');
        if (row.e.date) text(cx0 + column.dateX + column.dateW, at(f.note), [row.e.date], f.note, { token: 'inkMuted' }, owner, 'end');
        // Without its kind label an entry keeps the glyph, ahead of the title: the key row names the shape.
        if (row.e.glyph || row.e.group) {
          let gx = cx0 + column.groupX;
          if (row.e.glyph) {
            nodes.push(eventGlyphNode(row.e.glyph, gx + 3.6 * f.glyphS, base - 0.35 * f.note.size, f.glyphS, row.e.paint, nid('eventKey'), owner, 'eventKey'));
            gx += 11 * f.glyphS;
          }
          if (row.e.group) text(gx, at(f.note), [row.e.group], f.note, { token: 'inkMuted' }, owner);
        }
        text(cx0 + column.textX, titleTop, row.titleLines, f.title, { token: 'ink' }, owner, 'start', 'note', row.e.reading);
        if (row.first) text(cx0 + column.textX + row.titleW + 6, at(f.note), [row.first], f.note, { token: 'inkMuted' }, owner);
        if (row.restLines.length) {
          text(cx0 + column.textX, rowTop + firstH + (row.titleLines.length - 1) * f.titleLH, row.restLines, f.note, { token: 'inkMuted' }, owner);
        }
      }
    });
    return nodes;
  };
  return { h, draw };
}

/** The event key as a frame band, with the key-row entries its marks need when the key does not name them. */
function eventKeyBand(key: EventKeyInput, theme: Theme, measure: TextMeasurer, legend: LegendItemInput[] = [], besideSeries: FrameBand['legendBesideSeries'] = 'all'): FrameBand {
  const make = (): FrameBand => {
    const layout: FrameBand['layout'] = (x, width) => keyBand(key, x, width, theme, measure);
    return { layout, ...(legend.length > 0 ? { legend, legendBesideSeries: besideSeries } : {}) };
  };
  if (!hasCompleteTextWidths(measure)) return make();
  // The key wraps at the available width. Its draw function takes the final top and node IDs.
  const signature = JSON.stringify([key, legend, besideSeries, eventFonts(theme), strokeToken(theme, 'mark')]);
  return requestMemo(measure, 'event-key:' + signature, () => {
    const fresh = make();
    return { ...fresh, layout: (x: number, width: number) => requestMemo(fresh, `${x}:${width}`, () => fresh.layout(x, width)) };
  });
}

/** The legend key of each event glyph. */
const GLYPH_KEYS: Record<EventGlyph, Partial<LegendItemInput>> = {
  triangle: { key: 'triangle', down: true }, dot: { key: 'marker', radius: 4 }, diamond: { key: 'diamond' }, square: { key: 'box', radius: 4 },
};

/**
 * One row above the plot says what each event colour and each
 * period bracket means, with or without the key's detail lines: the kind's
 * glyph where the event key draws it, else its ring, and the bracket as a bar.
 */
function eventLegendItems(events: readonly LaneEvent[], glyphs: boolean, language?: string): LegendItemInput[] {
  const items: LegendItemInput[] = [];
  const seen = new Set<string>();
  for (const ev of [...events].sort(byTime)) {
    if (!ev.group) continue;
    if (!seen.has(ev.group)) {
      seen.add(ev.group);
      items.push({ id: `__event:${ev.group}`, label: ev.group, ...(glyphs ? { paint: ev.paint, ...GLYPH_KEYS[ev.glyph ?? 'dot'] } : { paint: { token: 'background' }, stroke: ev.paint, key: 'marker' }) });
    }
    if (ev.period && !seen.has(`${ev.group}:period`)) {
      seen.add(`${ev.group}:period`);
      items.push({ id: `__eventPeriod:${ev.group}`, label: chartString({ locale: { language } }, 'eventPeriod', { v1: ev.group }), paint: ev.paint, key: 'bracket', width: 2 });
    }
  }
  return items;
}

type Fonts = ReturnType<typeof eventFonts>;

/** A measured block: header (glyph, group, date), title lines, detail lines. */
interface Block {
  ev: LaneEvent;
  w: number;
  h: number;
  headerW: number;
  /** Room for the glyph before the title when there is no header to carry it. */
  lead: number;
  title: string[];
  titleW: number;
  detail: string[];
  detailW: number;
}

/** Holds the words of a bracketed group together through a wrap; measured as a space. */
const JOIN = '\u2060';

/**
 * Greedy wrap, then the narrowest width that keeps the same line count:
 * lines of even length. A bracketed group such as "(2 sizes)" stays on one
 * line when it fits one.
 */
function balancedWrap(text: string, font: FontSpec, maxW: number, maxLines: number, measure: TextMeasurer) {
  const joined = text.replace(/\([^()]*\)/g, (group) => (measure(group, font).width <= maxW ? group.replace(/ /g, JOIN) : group));
  const spaced: TextMeasurer = (t, f) => measure(t.replaceAll(JOIN, ' '), f);
  const wrap = (w: number) => {
    const r = wrapText(joined, font, w, maxLines, spaced);
    return { ...r, lines: r.lines.map((line) => line.replaceAll(JOIN, ' ')) };
  };
  const first = wrap(maxW);
  if (first.truncated || first.lines.length < 2) return first;
  let lo = 0;
  let hi = maxW;
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2;
    const r = wrap(mid);
    if (!r.truncated && r.lines.length === first.lines.length) hi = mid;
    else lo = mid;
  }
  return wrap(hi);
}

const width = (lines: string[], font: FontSpec, measure: TextMeasurer) => Math.max(0, ...lines.map((l) => measure(l, font).width));

/** The header runs: the group, then the date. */
function headerRuns({ group, date }: LaneEvent): { text: string }[] {
  return [...(group ? [{ text: group }] : []), ...(date ? [{ text: group ? ` · ${date}` : date }] : [])];
}

function measureHeader(ev: LaneEvent, f: Fonts, measure: TextMeasurer): number {
  const runs = headerRuns(ev);
  if (runs.length === 0) return 0;
  return (ev.glyph ? 11 * f.glyphS : 0) + runs.reduce((w, r) => w + measure(r.text, f.note).width, 0);
}

/** Title at most two lines, detail at most three, both never cut; null when the block cannot be set inline. */
function measureBlock(ev: LaneEvent, maxW: number, f: Fonts, measure: TextMeasurer): Block | null {
  if (!hasCompleteTextWidths(measure)) return wrapEventBlock(ev, maxW, f, measure);
  const key = JSON.stringify([maxW, f, ev.title, ev.more, ev.detail, ev.group, ev.date, ev.glyph]);
  const block = requestMemo(measure, 'event-block:' + key, () => wrapEventBlock(ev, maxW, f, measure));
  return block && { ...block, ev };
}

function wrapEventBlock(ev: LaneEvent, maxW: number, f: Fonts, measure: TextMeasurer): Block | null {
  const title: string[] = [];
  for (const line of shownTitle(ev).split('\n')) {
    const r = balancedWrap(line, f.title, maxW, 2 - title.length, measure);
    if (r.truncated) return null;
    title.push(...r.lines);
  }
  const detail: string[] = [];
  for (const line of ev.detail) {
    const r = balancedWrap(line, f.note, maxW, 3 - detail.length, measure);
    if (r.truncated) return null;
    detail.push(...r.lines);
  }
  const headerW = measureHeader(ev, f, measure);
  const lead = headerW === 0 && ev.glyph ? 11 * f.glyphS : 0;
  const titleW = width(title, f.title, measure) + lead;
  const detailW = width(detail, f.note, measure);
  return {
    ev, headerW, lead, title, titleW, detail, detailW,
    w: Math.ceil(Math.max(headerW, titleW, detailW)),
    h: (headerW > 0 ? f.noteLH : 0) + title.length * f.titleLH + detail.length * f.noteLH,
  };
}

/**
 * A continuous x axis (line xAxis): an event's date and end read as x
 * values, the visible range, and the texts of an x. The lane then keeps the
 * x itself as an event's position, and the axis maps it to pixels.
 */
export interface LaneScale {
  /** The x of a date or end text; an end that names a day only ends with that day. Refuses text it cannot read. */
  read: (text: string, path: string, end: boolean) => number;
  lo: number;
  hi: number;
  /** The header date of an event block and the key. */
  short: (x: number) => string;
  /** The full time, for the reading. */
  full: (x: number) => string;
}

/** Where the chart puts its categories: pole x per category and x of a time position. */
interface LaneAxis {
  /** Pole x of a position: a category index, or on a continuous axis an x value. */
  x: (ci: number) => number;
  step: number;
  plot: Rect;
  /** A continuous axis: positions are x values, and `x` places them exactly. */
  continuous?: boolean;
}

function xAt(axis: LaneAxis, pos: number, count: number): number {
  const ci = Math.min(count - 1, Math.max(0, Math.floor(pos)));
  const x = axis.continuous ? axis.x(pos) : axis.x(ci) + (pos - ci - 0.5) * axis.step;
  return Math.min(axis.plot.x + axis.plot.w, Math.max(axis.plot.x, x));
}

/** Text starts this far from its pole. */
const TEXT_GAP = 4;
/** Horizontal air between blocks in one row. */
const GUTTER = 14;
const ROW_GAP = 6;
const TRACK = 6;

interface Placed { block: Block; row: number; side: 'right' | 'left' }

interface LanePlan {
  events: LaneEvent[];
  count: number;
  rows: number;
  rowH: number;
  placed: Placed[];
  /** Numbered markers with key entries, in time order. */
  keyed: LaneEvent[];
  strip: MarkerStrip;
  /** Under `footnotes: false`: the events that needed the key, left off the canvas. */
  keyOff: LaneEvent[];
  inline: Block[];
  trackOf: Map<Id, number>;
  tracks: number;
  height: number;
  fonts: Fonts;
}

/** Where the numbered rings stand: how far each is off its pole, in one row or alternating between two. */
interface MarkerStrip {
  dx: Map<Id, number>;
  rows: number;
  /** A ring gave way to the ring of another period: every ring then has a leader down to its own pole. */
  fan: boolean;
  /** The strip with the air under it, down to the lane's bottom edge. */
  h: number;
  /** In the plain lane: the strip of the 'held' lane, where that spreads the rings further. */
  held?: MarkerStrip;
}

/** Vertical air between two rows of rings. */
const MARKER_ROW_GAP = 3;

/**
 * Rings in time order, each as near its pole as a clear gap to the next ring allows, and clear of the
 * poles of the text blocks where they leave room. More rings than one row holds stand in two rows.
 */
function markerStrip(keyed: LaneEvent[], placed: Placed[], axis: LaneAxis, bounds: [number, number], f: Fonts, leaderRoom: boolean): MarkerStrip {
  const d = 2 * f.ringR;
  const spread = (list: LaneEvent[], lo: number, hi: number, gap = MARKER_GAP) => {
    const { positions, fits } = spread1DResult(list.map((ev) => ({ desired: axis.x(ev.ci), size: d })), [lo, hi], gap);
    // A ring a hair off its pole stays on it: its leader would only look bent.
    return { fits, positions: positions.map((x, i) => (Math.abs(x - axis.x(list[i]!.ci)) < 0.3 * gap ? axis.x(list[i]!.ci) : x)) };
  };
  // A ring may stand on the plot's edge, half outside it.
  const ends: [number, number] = [Math.min(bounds[0], axis.plot.x - f.ringR), Math.max(bounds[1], axis.plot.x + axis.plot.w + f.ringR)];
  const poles = placed.map((p) => p.block.ev.ci).filter((ci) => !keyed.some((ev) => ev.ci === ci)).map(axis.x).sort((a, b) => a - b);
  const parts = [...poles, Infinity].map((pole, i) => spread(keyed.filter((ev) => axis.x(ev.ci) < pole && !(axis.x(ev.ci) < poles[i - 1]!)),
    i > 0 ? poles[i - 1]! + 2 : ends[0], pole < Infinity ? pole - 2 : ends[1]));
  let rows = 1;
  let xs = parts.flatMap((part) => part.positions);
  if (!parts.every((part) => part.fits)) {
    // A full row first tightens its gaps, then the rings alternate between two rows.
    let whole = spread(keyed, ...ends);
    if (!whole.fits) whole = spread(keyed, ...ends, 2);
    if (!whole.fits) {
      rows = 2;
      whole = spread(keyed, ...ends, (MARKER_GAP - d) / 2);
    }
    xs = whole.positions;
  }
  const poleOf = (ci: number) => {
    const own = xs.filter((_, i) => keyed[i]!.ci === ci);
    return own.reduce((sum, x) => sum + x, 0) / own.length;
  };
  const strip = (at: number[], rows: number, fan: boolean): MarkerStrip => ({
    dx: new Map(keyed.map((ev, i) => [ev.id, at[i]! - axis.x(ev.ci)])), rows, fan,
    h: keyed.length ? rows * d + (rows - 1) * MARKER_ROW_GAP + 5 + (Number(fan && (leaderRoom || !laneForm())) + Number(laneForm() === 'air')) * f.ringR : 0,
  });
  const fan = rows > 1 || keyed.some((ev) => Math.abs(poleOf(ev.ci) - axis.x(ev.ci)) > 0.5);
  if (!laneForm()) {
    // The plain lane spreads the rings of one period only.
    const own = keyed.map((ev) => {
      const same = keyed.filter((other) => other.ci === ev.ci);
      return axis.x(ev.ci) + (same.indexOf(ev) - (same.length - 1) / 2) * (d + MARKER_GAP);
    });
    if (fan || own.some((x, i) => Math.abs(x - xs[i]!) > 1e-6)) return { ...strip(own, 1, false), held: strip(xs, rows, fan) };
  }
  return strip(xs, rows, fan);
}

function extent(p: { block: Block; side: 'right' | 'left' }, x: number): [number, number] {
  return p.side === 'right' ? [x - 1, x + TEXT_GAP + p.block.w] : [x - TEXT_GAP - p.block.w, x + 1];
}

/**
 * Pack blocks by priority, then time: rows nearest the plot first, right of
 * the pole, then left. A block stays inside its bounds, keeps a gutter to its
 * row, its pole crosses no block below it, and it covers no pole above it.
 * A second event on a category, and every block that fits nowhere, goes to
 * the key. With no key (`footnotes: false`) such an event is left off: a
 * numbered marker would point at a key that is not there.
 */
function planLane(events: LaneEvent[], axis: LaneAxis, count: number, rows: number, bounds: [number, number], f: Fonts, measure: TextMeasurer, noKey: boolean, leaderRoom: boolean): LanePlan {
  const maxW = Math.min(230, axis.plot.w / 3.6);
  const placed: Placed[] = [];
  const keyed: LaneEvent[] = [];
  const inline: Block[] = [];
  const poleAt = new Set<number>();
  const order = [...events].sort((a, b) => b.priority - a.priority || byTime(a, b));
  const clashes = (others: Placed[], { block, row, side }: Placed): boolean => {
    const x = axis.x(block.ev.ci);
    const [x0, x1] = extent({ block, side }, x);
    if (x0 < bounds[0] || x1 > bounds[1]) return true;
    return others.some((p) => {
      const px = axis.x(p.block.ev.ci);
      const [p0, p1] = extent(p, px);
      if (p.row === row) return x0 < p1 + GUTTER && x1 + GUTTER > p0;
      if (p.row > row) return px > x0 - 6 && px < x1 + 6;
      return x > p0 - 6 && x < p1 + 6;
    });
  };
  const slot = (others: Placed[], block: Block): Placed | undefined => {
    for (let row = 0; row < rows; row++) {
      for (const side of ['right', 'left'] as const) if (!clashes(others, { block, row, side })) return { block, row, side };
    }
    return undefined;
  };
  for (const ev of order) {
    const block = ev.placement === 'key' || (ev.placement === 'auto' && (rows === 0 || poleAt.has(ev.ci))) ? null : measureBlock(ev, maxW, f, measure);
    if (block && ev.placement === 'inline') {
      inline.push(block);
      continue;
    }
    let spot = block ? slot(placed, block) : undefined;
    // A block that fits nowhere may fit once one placed block turns to the other side of its pole.
    // Only one placed block is turned, and only once. Turning several blocks together is not tried.
    for (const [i, p] of placed.entries()) {
      if (!block || spot) break;
      const turned: Placed = { ...p, side: p.side === 'right' ? 'left' : 'right' };
      const others = placed.filter((_, j) => j !== i);
      if (clashes(others, turned)) continue;
      spot = slot([...others, turned], block);
      if (spot) placed[i] = turned;
    }
    if (spot) {
      placed.push(spot);
      poleAt.add(ev.ci);
    } else keyed.push(ev);
  }
  keyed.sort(byTime);
  const keyOff = noKey ? keyed.splice(0) : [];
  const drawn = noKey ? events.filter((ev) => !keyOff.includes(ev)) : events;
  // Period bars: stacked tracks, earliest first, a new track where one overlaps.
  const trackEnds: number[] = [];
  const trackOf = new Map<Id, number>();
  for (const ev of [...drawn].filter((e) => e.period).sort(byTime)) {
    const x0 = xAt(axis, ev.period!.from, count);
    let t = trackEnds.findIndex((end) => end + 3 < x0);
    if (t < 0) t = trackEnds.push(0) - 1;
    trackEnds[t] = xAt(axis, ev.period!.to, count);
    trackOf.set(ev.id, t);
  }
  const usedRows = placed.length ? maxOf(placed.map((p) => p.row)) + 1 : 0;
  const rowH = Math.max(0, maxOf(placed.map((p) => p.block.h)));
  const tracks = trackEnds.length;
  const strip = markerStrip(keyed, placed, axis, bounds, f, leaderRoom);
  const height = usedRows * (rowH + ROW_GAP) + (tracks ? tracks * TRACK + 2 : 0) + strip.h;
  return { events: drawn, count, rows: usedRows, rowH, placed, keyed, strip, keyOff, inline, trackOf, tracks, height: height > 0 ? height + 2 : 0, fonts: f };
}

/** The key entries: the numbered events in time order. */
function keyInput(plan: LanePlan, form: { detail: boolean; group: boolean; glyph: boolean; dates: boolean; dense: number }, title?: string, nameOf = laneForm() ? shownTitle : plainTitle): EventKeyInput | undefined {
  const { detail, group, glyph, dates, dense } = form;
  if (plan.keyed.length === 0) return undefined;
  return {
    entries: plan.keyed.map((ev, i) => ({
      id: ev.id,
      n: i + 1,
      paint: ev.paint,
      ...(dates && ev.date ? { date: ev.date } : {}),
      ...(group && ev.group ? { group: ev.group } : {}),
      ...(glyph && ev.group && ev.glyph ? { glyph: ev.glyph } : {}),
      title: nameOf(ev),
      reading: eventReading(ev.reading),
      ...(detail && ev.detail.length ? { detail: ev.detail.join(' · ') } : {}),
    })),
    ...(dense ? { dense } : {}),
    ...(title ? { title } : {}),
  };
}

/** The plot band left under the lane keeps at least this share of the canvas height, or a lane row gives way. */
const LANE_PLOT_FLOOR = 0.4;
/** A plot under this height is a strip: the lane gives up its text blocks, then the key its dates (the compact plot floor of core/sizing). */
const COMPACT_PLOT_FLOOR = 80;
/** The plot height under which 'plot-under-min' warns: here a second line of the key row costs too much. */
const LOW_PLOT = 120;
/** The floor a frame band with a key is held to (the demoted floor: legend or notes of two lines and more). */
const KEY_BAND_FLOOR = 0.5;

export interface SettledLane<F, A> {
  framed: F;
  area: A;
  lane?: { plan: LanePlan; top: number };
}

export interface LaneSettleInput<F, A> {
  annotations: readonly Annotation[];
  categories: readonly { id: Id; date?: string }[];
  events?: EventOptions;
  language?: string;
  colorblindSafe?: boolean;
  /** Line charts honour `labelPlacement: 'inline'`. */
  inline: boolean;
  /** `footnotes: false`: no event key, and the events that needed it are left off. */
  footnotesOff?: boolean;
  /** The chart's options, for the canvas. */
  options: TargetSizeOptions & { size?: unknown };
  /** A continuous x axis; its axis function then sets `continuous`. */
  scale?: LaneScale;
  theme: Theme;
  measure: TextMeasurer;
  size: Size;
  compact: boolean;
  solve: (key: FrameBand | undefined, warnings: LintWarning[]) => F;
  area: (framed: F, warnings: LintWarning[]) => A;
  axis: (area: A) => LaneAxis;
  warnings: LintWarning[];
  /** The date check and final draw use the same plot calculation and frame. */
  reuseDateArea?: boolean;
  keyHeights?: () => Map<FrameBand, number> | undefined;
}

/** The heights of a lane's parts from its top: the text rows, the period tracks, the centre line of each marker. */
function laneRows(plan: LanePlan, top: number, axis: LaneAxis) {
  const tracksTop = top + plan.rows * (plan.rowH + ROW_GAP);
  const r = plan.fonts.ringR;
  const stripY = tracksTop + (plan.tracks ? plan.tracks * TRACK + 2 : 0) + r + 1;
  const markerY = (index: number) => stripY + (index % plan.strip.rows) * (2 * r + MARKER_ROW_GAP);
  return {
    rowTop: (row: number) => top + (plan.rows - 1 - row) * (plan.rowH + ROW_GAP),
    tracksTop,
    markerY,
    /** The number and the centre of each ring. */
    rings: new Map(plan.keyed.map((ev, i) => [ev.id, { n: i + 1, x: axis.x(ev.ci) + plan.strip.dx.get(ev.id)!, y: markerY(i) }] as const)),
  };
}

const SEAT = 'eventSeat';

/**
 * The lane draws last, and its texts and markers have one seat each. Holding the seats in the
 * frame's claims makes a value or a band name find another one; `emitEventLane` gives them back.
 */
function holdLaneSeats(claims: OccupiedIndex, plan: LanePlan, top: number, axis: LaneAxis, measure: TextMeasurer): void {
  const f = plan.fonts;
  const { rowTop, tracksTop, rings } = laneRows(plan, top, axis);
  // The plain lane holds none, and notes whether one was in the way of anything.
  const rects: Rect[] = [];
  if (!laneForm()) claims.seats = { rects, met: () => { raiseLaneGap(Infinity); rects.length = 0; } };
  const hold = (ev: LaneEvent, rect: Rect, outline?: Point[]) => claims.seats ? void rects.push(rect) : claims.claim(rect, 'annotation', { annotationId: ev.id }, SEAT, outline);
  for (const { block, row, side } of plan.placed) {
    for (const line of blockLines(block, axis.x(block.ev.ci), rowTop(row), side, f)) hold(block.ev, line.rect);
  }
  // The number's seat and the round of the ring, less the 2px the label solver adds: a value may stand close under a ring.
  const r = f.ringR - 3.5;
  for (const ev of plan.keyed) {
    const { n, x, y } = rings.get(ev.id)!;
    const w = measure(String(n), f.num).width;
    hold(ev, { x: x - w / 2, y: y - r - 2, w, h: 2 * r + 2 });
    hold(ev, { x: x - r, y: y - r, w: 2 * r, h: 2 * r }, Array.from({ length: 16 }, (_, k) => ({ x: x + r * Math.sin(k * Math.PI / 8), y: y - r * Math.cos(k * Math.PI / 8) })));
  }
  for (const ev of plan.events) {
    const track = plan.trackOf.get(ev.id);
    if (track !== undefined) hold(ev, periodRect(plan, ev, axis, tracksTop, track));
  }
}

/** A period bar with its end ticks. */
function periodRect(plan: LanePlan, ev: LaneEvent, axis: LaneAxis, tracksTop: number, track: number): Rect {
  const x = xAt(axis, ev.period!.from, plan.count);
  return { x, y: tracksTop + track * TRACK, w: Math.max(1, xAt(axis, ev.period!.to, plan.count) - x), h: 6 };
}

/**
 * Size the lane and the key with the chart's own frame and plot functions.
 * The first frame and plot give the category positions; the key changes the
 * frame height only, so the positions hold in every later pass. Rows follow
 * the width class unless authored; a row gives way while the plot band left
 * under the lane keeps less than 40% of the canvas height (0 rows draws
 * markers only), and while a key pushes the frame band under the key-band
 * floor the key drops its detail, then its kind labels. Compact mode draws
 * markers and a titles-only key.
 */
export function settleEventLane<F extends { frame: FrameResult; claims: OccupiedIndex }, A>(input: LaneSettleInput<F, A>): SettledLane<F, A> {
  const s = { ...input, events: resolveEvents(input), count: input.categories.length };
  if (s.events.length === 0) {
    const framed = s.solve(undefined, s.warnings);
    return { framed, area: s.area(framed, s.warnings) };
  }
  const f = eventFonts(s.theme);
  const firstWarnings: LintWarning[] = [];
  const first = s.solve(undefined, firstWarnings);
  const keyHeights = s.keyHeights?.();
  let axis = s.axis(s.area(first, []));
  const boundsOf = (band: Rect): [number, number] => [Math.max(band.x, axis.plot.x - 20), Math.min(band.x + band.w, axis.plot.x + axis.plot.w + 20)];
  let bounds = boundsOf(first.frame.plot);
  let moved = false;
  // The compact form: one row of numbered markers, a key of "n date title" packed into few lines.
  const lean = s.compact;
  let rows: number = s.compact ? 0 : input.events?.rows ?? { S: 1, M: 1, L: 2 }[typeWidthClass(s.size.width)];
  let detail = !s.compact;
  let group = !s.compact;
  let dates = true;
  // The title lines of a packed key: the compact key packs, and so does a full key where the packed form then gives the plot its floor.
  let dense = lean ? 2 : 0;
  const form = laneForm();
  // An automatic height grows to the plain key instead.
  const pinned = input.options[TARGET_SIZE]?.fixed.height ?? !heightOmitted(input.options.size);
  let mayPack = !lean && pinned;
  // The slanted leaders of spread rings take a little more height, which a short plot takes back first.
  let leaderRoom = !!form && form !== 'spare';
  // On a compact card the ring of a kind names its colour, so a kind's period bar needs no entry of its own beside the series.
  let kinds: FrameBand['legendBesideSeries'] = lean ? leaderRoom ? 'markers' : 'none' : 'all';
  const stableMetrics = isCachedTextMeasurer(s.measure);
  let plan: LanePlan | undefined;
  let framed!: typeof first;
  const underLane = ({ height }: LanePlan): F => (height > 0
    ? { ...framed, frame: { ...framed.frame, plot: { ...framed.frame.plot, y: framed.frame.plot.y + height, h: framed.frame.plot.h - height } } } : framed);
  let frameWarnings: LintWarning[];
  let dateArea: A | undefined;
  let dateAreaWarnings: LintWarning[] = [];
  const dropped: string[] = [];
  let hasKinds = false;
  // The plot band the full key leaves, measured before the key drops a part.
  let fullBand: number | undefined;
  for (;;) {
    // Shortening the key leaves the events in the same rows on the same axis.
    if (!plan || !stableMetrics) plan = planLane(s.events, axis, s.count, rows, bounds, f, s.measure, s.footnotesOff === true, leaderRoom);
    const key = keyInput(plan, { detail, group, glyph: form && kinds !== 'none' ? true : group, dates, dense }, input.events?.keyTitle);
    frameWarnings = key ? [] : firstWarnings;
    // The key row explains the event colours and brackets whether or not the key keeps its detail lines.
    const keyBand = key && eventKeyBand(form ? key : { ...key, even: true }, s.theme, s.measure, group ? [] : eventLegendItems(plan.keyed, !!form, s.language), kinds);
    const knownHeight = keyBand && keyHeights?.get(keyBand);
    const drawKey = () => keyBand ? s.solve(keyBand, frameWarnings) : first;
    if (knownHeight === undefined) framed = drawKey();
    const bandH = knownHeight ?? framed.frame.plot.h;
    if (keyBand && knownHeight === undefined) keyHeights?.set(keyBand, bandH);
    const canDropRoom: boolean = leaderRoom && plan.strip.fan;
    if (plan.rows > 0 && bandH - plan.height < LANE_PLOT_FLOOR * s.size.height) {
      if (!canDropRoom) rows = plan.rows - 1;
      leaderRoom &&= !canDropRoom;
      plan = undefined;
      continue;
    }
    const { held } = plan.strip;
    // With an open height the higher strip only makes the canvas higher.
    if (held && (pinned || panelTypeClass(input.options) || plan.rows > 0 && bandH - plan.height - held.h + plan.strip.h < LANE_PLOT_FLOOR * s.size.height)) raiseLaneGap(Infinity);
    if (key && bandH < KEY_BAND_FLOOR * s.size.height) {
      const drop = detail && key.entries.some((entry) => entry.detail) ? 'detail lines'
        : group && key.entries.some((entry) => entry.group) ? 'kind labels' : undefined;
      if (drop) {
        fullBand ??= bandH;
        if (drop === 'detail lines') detail = false;
        else group = false;
        dropped.push(drop);
        continue;
      }
      if (mayPack) {
        mayPack = false;
        if (form) {
          dense = 1;
          continue;
        }
        raiseLaneGap(Infinity);
      }
    }
    // The compact form may not leave the plot under its floor: its key then shortens to "n title". Full mode keeps its own ladder
    // (rows, detail, kind labels): its size floor is measured with the full lane, and a pinned canvas that lacks room draws compact.
    if (knownHeight !== undefined) framed = drawKey();
    const canDropDates = key && dates && key.entries.some((entry) => entry.date);
    const seriesKey = !!framed.frame.legend?.items.some((item) => !item.id.startsWith('__event'));
    hasKinds = lean && (keyBand?.legend?.length ?? 0) > 0 && seriesKey;
    const canDropKinds = hasKinds && kinds !== 'none';
    // A custom measurer can change on each call. Keep its original plot trial.
    if ((form ? key : canDropDates) || !stableMetrics) {
      const shifted = underLane(plan);
      dateAreaWarnings = [];
      const checked = s.area(shifted, dateAreaWarnings);
      const plotH = s.axis(checked).plot.h;
      const short = plotH < COMPACT_PLOT_FLOOR;
      if (short && canDropRoom) {
        leaderRoom = false;
        plan = undefined;
        continue;
      }
      if (dense && !lean && (short || (seriesKey && plotH < LOW_PLOT && framed.frame.legend!.rect.h > 1.5 * f.noteLH))) {
        // Two title lines may still make the room. Else the key packs no further, and a canvas that lacks room
        // draws compact. Beside a series key that form keeps more of a low plot: its key row holds in one line.
        dense = dense === 1 && !seriesKey ? 2 : 0;
        continue;
      }
      if (short && (canDropKinds || canDropDates)) {
        if (canDropKinds) kinds = 'none';
        else dates = false;
        continue;
      }
      // A key beside the plot narrows it: the rings stand over the periods where they end up.
      const settled = s.axis(checked);
      if (form && !moved && [0, s.count - 1].some((ci) => Math.abs(settled.x(ci) - axis.x(ci)) > 0.5)) {
        moved = true;
        axis = settled;
        bounds = boundsOf(framed.frame.plot);
        plan = undefined;
        continue;
      }
      if (s.reuseDateArea) dateArea = checked;
    }
    break;
  }
  const compacted = [...(dates ? [] : ['dates']), ...(kinds === 'none' && hasKinds ? ['kind names'] : [])];
  if (compacted.length) {
    s.warnings.push({
      code: 'event-lane-compact',
      severity: 'info',
      message: `the compact event key left out its ${compacted.join(' and ')}: with them the plot would fall under ${COMPACT_PLOT_FLOOR}px or lose a label. Every event stays whole in the SVG title and description, the interaction records and the hover card`,
      suggest: 'draw the chart taller, or set fewer events',
    });
  }
  if (dropped.length) {
    s.warnings.push({
      code: 'event-key-detail-omitted',
      severity: 'info',
      message: `the event key left out its ${dropped.join(' and ')}: with them the plot band fell under ${KEY_BAND_FLOOR * 100}% of the canvas height. The full date, title and detail of every event stay in the SVG title and description, the interaction records and the hover card`,
      suggest: 'draw the chart taller, or set fewer events',
    });
  }
  if (plan.keyOff.length) {
    // Listed where the frame lists the notes it left off, in the one footnotes-off lint.
    const left = plan.keyOff.map((ev) => [ev.date, plainTitle(ev), ...ev.detail].filter(Boolean).join(' · ')).join(' | ');
    const off = frameWarnings.find((warning) => warning.code === 'footnotes-off');
    if (off) off.message = `${off.message} | ${left}`;
    else frameWarnings.push({ code: 'footnotes-off', severity: 'info', message: `footnotes: false left these notes off: ${left}` });
  }
  pushAll(s.warnings, frameWarnings);
  const top = framed.frame.plot.y;
  const shifted = underLane(plan);
  // An automatic height grows to the canvas whose plot band holds the full key at its floor; the frame around the band keeps its height.
  if (fullBand !== undefined) recordPartNeed(framed.frame.frame, Math.ceil((s.size.height - fullBand) / (1 - KEY_BAND_FLOOR) - 1e-6));
  if (form && !pinned && plan.keyed.length) {
    // The kind names, an authored line break and the clear rings add their height to an automatic canvas, not to the plot's cost.
    const plainKey = group && !plan.keyed.some((ev) => ev.title.includes('\n')) ? undefined
      : keyInput(plan, { detail, group, glyph: group && kinds !== 'none', dates, dense }, input.events?.keyTitle, plainTitle);
    const plainH = plainKey ? s.solve(eventKeyBand({ ...plainKey, even: true }, s.theme, s.measure, eventLegendItems(plan.keyed, true, s.language), lean ? 'none' : 'all'), []).frame.plot.h : framed.frame.plot.h;
    recordFreedChrome(framed.frame.frame, LANE_ROOM, framed.frame.plot.h - plainH - (plan.strip.h - 2 * f.ringR - 5));
  }
  if (dateArea !== undefined) pushAll(s.warnings, dateAreaWarnings);
  const area = dateArea ?? s.area(shifted, s.warnings);
  const settled = s.axis(area), { held } = plan.strip;
  if (held) raiseLaneGap(settled.plot.h - held.h + plan.strip.h < COMPACT_PLOT_FLOOR ? Infinity : Math.max(held.h - plan.strip.h, 1e-6));
  if (!form && ([0, s.count - 1].some((ci) => Math.abs(settled.x(ci) - axis.x(ci)) > 0.5)
    || plan.keyed.some((ev) => lean || (ev.group && !group) || ev.title.includes('\n')))) raiseLaneGap(Infinity);
  if (held) holdLaneSeats(shifted.claims, { ...plan, strip: held }, top - held.h + plan.strip.h, settled, s.measure);
  else if (form !== 'spare') holdLaneSeats(shifted.claims, plan, top, settled, s.measure);
  return { framed: shifted, area, lane: { plan, top } };
}

/** What a drawn chart prints: its words with their count, the names of the events beside their poles, and the numbered rings. */
function printedText(geometry: Geometry<object, object>): Map<string, number> {
  const printed = new Map<string, number>();
  const add = (key: string) => printed.set(key, (printed.get(key) ?? 0) + 1);
  // The label of the highest column holds its name, its value or both, so it counts once, as an event text does.
  const lane = new Set(geometry.labels.filter((label) => /(^|\/)(event|extreme):/.test(label.id)).map((label) => label.nodeId));
  for (const node of geometry.scene) {
    if (node.part === 'eventMarker') add(node.id);
    else if (node.t === 'text' && !lane.has(node.id)) for (const word of node.lines.join(' ').split(/\s+/)) add(word);
  }
  for (const label of geometry.labels) if (!label.hidden && lane.has(label.nodeId) && label.slot !== 'marker') add(label.id);
  return printed;
}

/** The first form of the lane that prints every value, name and ring of the plain chart, else the plain chart. */
export function fullestLane<M extends object, DV extends object>(plain: Geometry<M, DV>, draw: () => LayoutResult<M, DV>): Geometry<M, DV> {
  const needed = printedText(plain);
  for (const form of ['held', 'air', 'spare'] satisfies LaneForm[]) {
    const next = withLaneForm(form, draw);
    if (next.refused || isRefused(next)) continue;
    const printed = printedText(next);
    if ([...needed].some(([key, count]) => (printed.get(key) ?? 0) < count)) continue;
    // The plain lane still draws at its own smaller minimum.
    if (next.sizing && plain.sizing) next.sizing = { ...next.sizing, minWidth: plain.sizing.minWidth, minHeight: plain.sizing.minHeight };
    return next;
  }
  return plain;
}

export interface EmittedLane {
  /** Drawn on top of the chart. */
  nodes: SceneNode[];
  /** Line charts: the dotted rules, drawn behind the marks and above the gridlines. */
  behind: SceneNode[];
  labels: PlacedLabel[];
  placed: PlacedAnnotation[];
  warnings: LintWarning[];
}

/**
 * Draw the packed lane once the data, its labels and the other annotations
 * are on the canvas. Poles stop 3px above the first mark or label below the
 * lane ('stop': column, combo, area) or run on as dotted hairlines behind the
 * data to the baseline ('through': line). Every line of text and every
 * marker number is a label request with one fixed slot; an event whose text
 * or number is hidden draws neither its pole nor its marker.
 */
export function emitEventLane(theme: Theme, input: {
  plan: LanePlan;
  top: number;
  axis: LaneAxis;
  mode: 'stop' | 'through';
  baseline: number;
  occupied: OccupiedIndex;
  solveCtx: SolveCtx;
}): EmittedLane {
  const { plan, top, axis, occupied } = input;
  const f = plan.fonts;
  const laneBottom = top + plan.height;
  const { rowTop, tracksTop, markerY, rings } = laneRows(plan, top, axis);
  if (occupied.seats) occupied.seats.rects.length = 0;
  for (const seat of occupied.hitsWhich({ x: -1e6, y: top, w: 2e6, h: plan.height })) if (seat.part === SEAT) occupied.release!(seat);
  // The runs of a pole from y1: it stops 3px above the first mark or label under the lane. A series name
  // (a key row or an axis title over the plot) is no stop: the pole breaks around it, 3px clear, and runs on to the data.
  const poleRuns = (x: number, y1: number): [number, number][] => {
    if (input.mode === 'through') return laneBottom > y1 ? [[y1, laneBottom]] : [];
    const hits = occupied.hitsWhich({ x: x - 1, y: laneBottom, w: 2, h: Math.max(0, input.baseline - laneBottom) })
      .filter((o) => o.kind === 'mark' || o.kind === 'label');
    const seriesName = (o: OccupiedClaim) => o.kind === 'label' && o.owner.seriesId !== undefined && o.owner.categoryId === undefined && o.owner.annotationId === undefined;
    const end = Math.min(input.baseline, minOf(hits.filter((o) => !seriesName(o)).map((o) => o.rect.y))) - 3;
    const runs: [number, number][] = [];
    let from = y1;
    for (const name of hits.filter((o) => seriesName(o) && o.rect.y < end).sort((a, b) => a.rect.y - b.rect.y)) {
      if (name.rect.y - 3 > from) runs.push([from, name.rect.y - 3]);
      from = Math.max(from, name.rect.y + name.rect.h + 3);
    }
    if (end > from) runs.push([from, end]);
    return runs;
  };
  const requests: LabelRequest[] = [];
  const fixed = (id: string, evId: Id, text: string, lines: string[], font: FontSpec, rect: Rect, slot: string, role: 'note' | 'value' = 'note') =>
    requests.push({ id, kind: 'annotation', owner: { annotationId: evId }, text, lines, typeRole: font === f.num ? 'micro' : font === f.title ? 'axis' : 'footnote', font, priority: PRIORITY.valueLine, pad: 0, candidates: [{ slot, rect, penalty: 0 }], role });
  for (const p of plan.placed) {
    const slot = `lane-${p.row}-${p.side}`;
    for (const line of blockLines(p.block, axis.x(p.block.ev.ci), rowTop(p.row), p.side, f)) {
      fixed(line.id, p.block.ev.id, line.text, line.lines, line.font, line.rect, slot);
    }
  }
  // The keyed events' markers: side by side on their category's pole.
  const byCat = new Map<number, LaneEvent[]>();
  for (const ev of plan.keyed) byCat.set(ev.ci, [...(byCat.get(ev.ci) ?? []), ev]);
  for (const ev of plan.keyed) {
    const ring = rings.get(ev.id)!;
    const text = String(ring.n);
    const w = input.solveCtx.measure(text, f.num).width;
    fixed(`event:${ev.id}`, ev.id, `${text} — ${plainTitle(ev)}`, [text], f.num,
      { x: ring.x - w / 2, y: ring.y - f.ringR + 1.5, w, h: 2 * f.ringR - 3 }, 'marker', 'value');
  }
  // Inline blocks (line): beside the rule inside the plot, on a halo; one request per block.
  for (const block of plan.inline) {
    const x = axis.x(block.ev.ci);
    const candidates: LabelRequest['candidates'] = [];
    [0.28, 0.5, 0.72].forEach((fraction, row) => {
      const y = axis.plot.y + axis.plot.h * fraction - block.h / 2;
      for (const side of ['right', 'left'] as const) {
        const rect = { x: side === 'right' ? x + TEXT_GAP : x - TEXT_GAP - block.w, y, w: block.w, h: block.h };
        if (rect.x >= axis.plot.x && rect.x + rect.w <= axis.plot.x + axis.plot.w) {
          candidates.push({ slot: `inline-${side}-${row}`, rect, penalty: row + (side === 'left' ? 0.5 : 0), needsBacking: true });
        }
      }
    });
    requests.push({ id: `event:${block.ev.id}`, kind: 'annotation', owner: { annotationId: block.ev.id }, text: shownTitle(block.ev),
      lines: [...block.title, ...block.detail], typeRole: 'axis', font: f.title, priority: PRIORITY.valueLine, candidates, role: 'note' });
  }
  const solved = solveLabels(requests, occupied, input.solveCtx);
  const labelById = new Map(solved.placed.map((l) => [l.id, l] as const));
  const shown = (ev: LaneEvent) => labelById.get(`event:${ev.id}`)!.hidden === undefined;

  const nodes: SceneNode[] = [];
  const behind: SceneNode[] = [];
  const nodeIds = new Map<Id, Id[]>();
  // Every event in full, on the title line and on the marker; and where its mark is, for the hover card.
  const readingOf = new Map(plan.events.map((ev) => [ev.id, eventReading(ev.reading)] as const));
  const anchorOf = new Map<Id, Rect>();
  const anchorAdd = (evId: Id, rect: Rect) => {
    const known = anchorOf.get(evId);
    anchorOf.set(evId, known ? unionRect(known, rect) : rect);
  };
  const own = (evId: Id, node: SceneNode, back = false) => {
    (back ? behind : nodes).push(node);
    nodeIds.set(evId, [...(nodeIds.get(evId) ?? []), node.id]);
  };
  const rule = (evId: Id, id: string, [x1, y1, x2, y2]: readonly [number, number, number, number], part: string, stroke: Paint = { token: 'leader' }): Extract<SceneNode, { t: 'line' }> =>
    ({ t: 'line', id: `ann:${evId}:${id}`, x1, y1, x2, y2, stroke, width: strokeToken(theme, 'rule'), owner: { annotationId: evId }, part });
  const pole = (ev: LaneEvent, x: number, y1: number) => {
    const owner = { annotationId: ev.id };
    poleRuns(x, y1).forEach(([from, to], k) => {
      own(ev.id, rule(ev.id, `pole${k === 0 ? '' : `:${k + 1}`}`, [x, from, x, to], 'eventPole'));
      occupied.claim({ x: x - 1, y: from, w: 2, h: to - from }, 'annotation', owner, 'eventPole');
    });
    if (input.mode === 'through' && input.baseline > laneBottom) {
      own(ev.id, { ...rule(ev.id, 'rule', [x, laneBottom, x, input.baseline], 'eventRule'), dash: dashToken(theme, 'dotted'), lineCap: 'round' }, true);
    }
  };
  const text = (evId: Id, id: string, line: BlockLine, halo: boolean) => {
    const owner = { annotationId: evId };
    // The glyph leads its line, header or title, on either side of the pole.
    const gs = line.glyph ? 11 * f.glyphS : 0;
    if (line.glyph) {
      own(evId, eventGlyphNode(line.glyph.glyph!, line.rect.x + 3.6 * f.glyphS, line.rect.y + line.font.size * (EVENT_TEXT_ASCENT - 0.35), f.glyphS, line.glyph.paint, `ann:${evId}:glyph`, owner, 'eventGlyph'));
    }
    anchorAdd(evId, line.rect);
    // The title line speaks for the whole event: its full reading, and the one keyboard stop of the block.
    const whole = line.id === `event:${evId}` ? { title: readingOf.get(evId)!, focusStop: true as const } : {};
    own(evId, { t: 'text', id, x: line.align === 'start' ? line.x + gs : line.x, y: line.rect.y, lines: line.lines, ...(line.runs ? { runs: line.runs } : {}), align: line.align,
      typeRole: line.font === f.title ? 'axis' : 'footnote', font: line.font, ink: line.ink, ...whole, ...(halo ? { halo } : {}), owner, part: 'annotation', role: 'note' });
  };

  // Blocks in the lane: poles first, then the lines the solver kept.
  const polesAt = new Set<number>();
  for (const p of plan.placed) {
    const ev = p.block.ev;
    if (!shown(ev)) continue;
    polesAt.add(ev.ci);
    const x = axis.x(ev.ci);
    pole(ev, x, rowTop(p.row) + 1);
    for (const line of blockLines(p.block, x, rowTop(p.row), p.side, f)) {
      const label = labelById.get(line.id)!;
      if (label.hidden) continue;
      label.nodeId = `label:${line.id}`;
      text(ev.id, label.nodeId, line, false);
    }
  }
  // Markers: one pole per category, unless a block already drew it. Rings set
  // side by side flank the pole, so a tie under them, centre to centre, carries
  // them onto it; the pole leaves from the tie's midpoint, the category x.
  // Rings that made room for the rings of other periods each lead down to their pole instead.
  for (const [ci, list] of byCat) {
    const visible = list.filter(shown);
    if (visible.length === 0) continue;
    const x = axis.x(ci);
    const tieY = markerY(0) + f.ringR;
    const centres = visible.map((ev) => rings.get(ev.id)!.x);
    const [x0, x1] = [Math.min(x, minOf(centres)), Math.max(x, maxOf(centres))];
    if (plan.strip.fan) {
      const bend = markerY(plan.strip.rows - 1) + f.ringR;
      // A value may rise into the lane under a ring: the leaders then end 3px above it.
      const end = Math.max(bend, Math.min(laneBottom, minOf(occupied.hitsWhich({ x: x0 - 1, y: bend, w: x1 - x0 + 2, h: laneBottom - bend }).filter((o) => o.kind === 'label').map((o) => o.rect.y)) - 3));
      for (const ev of visible) {
        const ring = rings.get(ev.id)!;
        const owner = { annotationId: ev.id };
        const from = ring.y + f.ringR;
        own(ev.id, { t: 'path', id: `ann:${ev.id}:leader`, d: `M ${r2(ring.x)} ${r2(from)}${bend - from > 0.5 ? ` L ${r2(ring.x)} ${r2(bend)}` : ''} L ${r2(x)} ${r2(end)}`, stroke: { token: 'leader' }, width: strokeToken(theme, 'rule'), owner, part: 'eventPole' });
        occupied.claim({ x: Math.min(x, ring.x) - 1, y: from, w: Math.abs(x - ring.x) + 2, h: end - from }, 'annotation', owner, 'eventPole');
      }
    } else if (x1 - x0 > 0.5) {
      const owner = { annotationId: visible[0]!.id };
      own(visible[0]!.id, rule(visible[0]!.id, 'tie', [x0, tieY, x1, tieY], 'eventPole'));
      occupied.claim({ x: x0, y: tieY - 1, w: x1 - x0, h: 2 }, 'annotation', owner, 'eventPole');
    }
    if (!polesAt.has(ci)) pole(visible[0]!, x, plan.strip.fan ? laneBottom : tieY);
    for (const ev of visible) {
      const { x: cx, y: cy } = rings.get(ev.id)!;
      const owner = { annotationId: ev.id };
      own(ev.id, eventRingNode(theme, cx, cy, f.ringR, ev.paint, `ann:${ev.id}:marker`, owner, 'eventMarker', readingOf.get(ev.id), true));
      const box = { x: cx - f.ringR, y: cy - f.ringR, w: 2 * f.ringR, h: 2 * f.ringR };
      anchorAdd(ev.id, box);
      occupied.claim(box, 'annotation', owner, 'eventMarker');
      const label = labelById.get(`event:${ev.id}`)!;
      label.nodeId = `label:${label.id}`;
      own(ev.id, { t: 'text', id: label.nodeId, x: cx, y: cy - 0.53 * f.num.size, lines: label.lines, align: 'middle', typeRole: 'micro', font: f.num, ink: { token: 'ink' }, owner, part: 'annotation', role: 'value' });
    }
  }
  // Inline blocks: drawn from their one placed label, on the side of its slot.
  for (const block of plan.inline) {
    const ev = block.ev;
    const label = labelById.get(`event:${ev.id}`)!;
    if (label.hidden) continue;
    const side = label.slot.includes('left') ? 'left' : 'right';
    const x = axis.x(ev.ci);
    pole(ev, x, laneBottom);
    for (const line of blockLines(block, x, label.rect.y, side, f)) {
      const id = `label:${line.id}`;
      if (line.id === label.id) label.nodeId = id;
      text(ev.id, id, line, true);
    }
  }
  // Period bars: 2px in the tone, a small tick at each end the chart shows.
  for (const ev of plan.events) {
    const t = plan.trackOf.get(ev.id);
    if (t === undefined) continue;
    const y = tracksTop + t * TRACK + 3;
    const x0 = xAt(axis, ev.period!.from, plan.count);
    const x1 = xAt(axis, ev.period!.to, plan.count);
    const bar = (id: string, at: [number, number, number, number]) => own(ev.id, rule(ev.id, id, at, 'eventPeriod', ev.paint));
    bar('period', [x0, y, x1, y]);
    bar('period:start', [x0, y - 3, x0, y + 3]);
    if (!ev.period!.open) bar('period:end', [x1, y - 3, x1, y + 3]);
    occupied.claim(periodRect(plan, ev, axis, tracksTop, t), 'annotation', { annotationId: ev.id }, 'eventPeriod');
  }
  const placed: PlacedAnnotation[] = [...plan.events].sort(byTime).map((ev) => {
    const n = rings.get(ev.id)?.n;
    return {
      id: ev.id,
      kind: 'event',
      computedText: n === undefined ? shownTitle(ev) : `${n} — ${plainTitle(ev)}`,
      nodeIds: nodeIds.get(ev.id) ?? [],
      event: { ...ev.reading, ...(anchorOf.has(ev.id) ? { anchor: anchorOf.get(ev.id)! } : {}) },
      labelId: `event:${ev.id}`,
      derivation: { basis: 'authored', op: 'annotation-event@1', inputs: [], raw: null },
    };
  });
  return { nodes, behind, labels: solved.placed, placed, warnings: solved.warnings };
}

interface BlockLine {
  id: string;
  text: string;
  lines: string[];
  font: FontSpec;
  ink: Paint;
  /** Where the text anchors: beside the pole. */
  x: number;
  align: 'start' | 'end';
  rect: Rect;
  /** The group and date runs of the header line. */
  runs?: { text: string }[];
  /** The event whose glyph leads this line. */
  glyph?: LaneEvent;
}

/** A block's lines, stacked from its top on the pole side: header, title, detail. */
function blockLines(block: Block, pole: number, top: number, side: 'right' | 'left', f: Fonts): BlockLine[] {
  const x = side === 'right' ? pole + TEXT_GAP : pole - TEXT_GAP;
  const align = side === 'right' ? 'start' : 'end';
  const rect = (y: number, w: number, h: number): Rect => ({ x: side === 'right' ? x : x - w, y, w, h });
  const ev = block.ev;
  const out: BlockLine[] = [];
  let y = top;
  if (block.headerW > 0) {
    const runs = headerRuns(ev);
    const header = runs.map((r) => r.text).join('');
    out.push({ id: `event:${ev.id}:header`, text: header, lines: [header], font: f.note, ink: { token: 'inkMuted' }, x, align, rect: rect(y, block.headerW, f.noteLH), runs, ...(ev.glyph ? { glyph: ev } : {}) });
    y += f.noteLH;
  }
  out.push({ id: `event:${ev.id}`, text: shownTitle(ev), lines: block.title, font: f.title, ink: { token: 'ink' }, x, align, rect: rect(y, block.titleW, block.title.length * f.titleLH), ...(block.lead ? { glyph: ev } : {}) });
  y += block.title.length * f.titleLH;
  if (block.detail.length) {
    out.push({ id: `event:${ev.id}:detail`, text: block.detail.join(' '), lines: block.detail, font: f.note, ink: { token: 'inkMuted' }, x, align, rect: rect(y, block.detailW, block.detail.length * f.noteLH) });
  }
  return out;
}
