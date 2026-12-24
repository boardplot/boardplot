import { MIN_PLOT_H } from '../frame';
import { ceilFloor, plotForFloor } from '../sizing';
import { canvasMargin, resolveTheme } from '../theme';
import type { Rect } from '../geometry';
import type { Geometry } from '../types/scene';
import { maxOf, minOf } from '../arrays';
import { endsInKey } from './lineKeyTrial';
import { VARIANCE_BAND_SHARE, type CategoryInset, type SharedNames } from './categoryInset';
import { valueFitOf, type ValueFit } from './valueFit';
import { calendarLike, isDateNumericTickSequence } from '../label/tickRow';

/**
 * Values the grid settles for a panel and its relayout reads: the category inset (only for a type that
 * reads it), the left edge of its panel label and the room between its heading and its plot (HEAD_ROOM).
 * A panel without a category inset moves its plot instead.
 */
export interface PanelAnchoring {
  categoryInset?: CategoryInset;
  /** The gaps between the columns of a panel on the same category axis, in band steps. */
  categoryGaps?: readonly number[];
  /** Variance panels: the share of a band the columns over the same categories fill. */
  columnShare?: number;
  /** The category names every panel on the same categories has room for. */
  categoryNames?: SharedNames;
  captionLeft?: number;
  headRoom?: number;
  /** Bar and dot panels: the value scale of their group (VALUE_FIT). */
  valueFit?: ValueFit;
  /** Line panels: the end values stand in a key row, and stay there while the grid settles the plot heights. */
  endKey?: boolean;
}

interface GridPanelLayout {
  geometry: Geometry;
  slot: Rect;
  margin: { top?: number; right?: number; bottom?: number; left?: number };
  relayout?: (margin: GridPanelLayout['margin']) => Geometry;
  anchored?: PanelAnchoring;
  columnPlotFloor?: boolean;
}

/** The margin that moves a child's plot left edge by `dl` and its right edge in by `dr`. */
export function movedMargin(child: GridPanelLayout, dl: number, dr: number, theme: ReturnType<typeof resolveTheme>): GridPanelLayout['margin'] {
  const effectiveLeft =
    typeof (child.geometry.derived as { leftInset?: unknown }).leftInset === 'number'
      ? (child.geometry.derived as { leftInset: number }).leftInset
      : child.margin.left ?? canvasMargin(theme, child.slot.w).left;
  const effectiveRight =
    typeof (child.geometry.derived as { rightInset?: unknown }).rightInset === 'number'
      ? (child.geometry.derived as { rightInset: number }).rightInset
      : child.margin.right ?? canvasMargin(theme, child.slot.w).right;
  return { ...child.margin, left: effectiveLeft + dl, right: effectiveRight + dr };
}

/** Relayout a child with its plot's left edge moved by `dl` and its right edge in by `dr`. */
export function moveChildPlot(child: GridPanelLayout, dl: number, dr: number, theme: ReturnType<typeof resolveTheme>): void {
  child.margin = movedMargin(child, dl, dr, theme);
  child.geometry = child.relayout!(child.margin);
}

/** The texts a panel prints, per role (value label, end label, category name, tick, legend entry) and wording. */
function printedTexts(geometry: Geometry): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of geometry.scene) {
    if (node.t !== 'text' || node.opacity === 0) continue;
    // The owner keeps a value apart from the same wording at another category.
    const key = `${node.part ?? ''}|${node.lines.join('\n')}|${JSON.stringify(node.owner ?? null)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * How far each name sits from what it names: a category name's centre from its category centre, and a
 * series end name's box from the category of its last point. Keyed by kind, series and category.
 */
function nameOffsets(geometry: Geometry): Map<string, number> {
  const ticks = geometry.axes.find((axis) => axis.axis === 'x')?.ticks ?? [];
  const offsets = new Map<string, number>();
  for (const label of geometry.labels) {
    if ((label.kind !== 'category' && label.kind !== 'series') || !label.rect) continue;
    const tick = ticks.find((candidate) => candidate.at === label.owner?.categoryId);
    if (!tick) continue;
    const { x, w } = label.rect;
    const offset = label.kind === 'category' ? Math.abs(x + w / 2 - tick.pos) : Math.max(x - tick.pos, tick.pos - (x + w), 0);
    offsets.set(`${label.kind}|${label.owner?.seriesId ?? ''}|${String(tick.at)}`, offset);
  }
  return offsets;
}

/**
 * Every text printed before is still printed in the same role: a value that moves from its mark to the
 * legend is lost at the mark, and a value hidden for density is lost even when others appear.
 */
const keepsTexts = (before: Map<string, number>, after: Map<string, number>) =>
  [...before].every(([role, count]) => (after.get(role) ?? 0) >= count);

/**
 * Equal plot edges are not equal category centres: a type can inset its bands
 * inside the plot (combo over line sat 3.3 px apart). Each panel of an anchored
 * group places its first and last shared category on the innermost pair; the
 * tick share of the category range is read anew on each pass.
 *
 * The older drawing is the default: every panel moves its plot, and with `insetOnly` (the grid did not ask
 * for category anchors) nothing moves. A group keeps one plot rectangle only when it qualifies: every chart
 * panel is a column (grouped or stacked), a plain line, a combo or a variance panel, all hold the same
 * categories in the same order (two or more), every category centre sits at one x after the inset, the
 * edges settle, and no panel prints fewer texts of a role and wording than in its start drawing, carries a
 * warning its start drawing does not (smaller or rotated names or values), or moves a category name or a
 * series end name more than 0.5 px further from what it names. A panel
 * wider than the group's shared plot (rotated names) sets the group's edges.
 */
export function alignCategoryPanels(
  children: GridPanelLayout[],
  theme: ReturnType<typeof resolveTheme>,
  insetOnly = false,
): number {
  shareCategoryGaps(children);
  if (keepsOnePlot(children, theme)) return 0;
  // The group draws as before the inset existed.
  const headed = children.filter((child) => child.relayout && child.anchored?.captionLeft !== undefined);
  const headingsAt = (left: (child: GridPanelLayout) => number | undefined) => {
    for (const child of headed) {
      child.anchored!.captionLeft = left(child);
      child.geometry = child.relayout!(child.margin);
    }
  };
  headingsAt(() => undefined);
  if (insetOnly) return 0;
  const moved = movePlotsToCentres(children, theme);
  // The plots moved, the headings of the group still start at one x: the left edge of its widest y-label column.
  const x = minOf(headed.map((child) => child.slot.x + (child.margin.left ?? 0)));
  headingsAt((child) => x - child.slot.x);
  return moved;
}

/** A gap between two columns (gapAfter, a new group, an axis break) opens at the same place on every panel with the same categories. */
function shareCategoryGaps(children: GridPanelLayout[]): void {
  const gapsOf = (child: GridPanelLayout) => {
    const ticks = child.geometry.axes.find((axis) => axis.axis === 'x')?.ticks ?? [];
    const steps = ticks.slice(1).map((tick, index) => Math.abs(tick.pos - ticks[index]!.pos));
    const step = minOf(steps);
    return { ids: JSON.stringify(ticks.map((tick) => tick.at)), gaps: steps.map((own) => Math.round((own / step - 1) * 1e4) / 1e4) };
  };
  const columns = children.filter((child) => child.geometry.type === 'column').map(gapsOf).filter(({ gaps }) => gaps.some((gap) => gap > 0));
  if (columns.length === 0) return;
  for (const child of children) {
    const own = gapsOf(child);
    const same = columns.filter(({ ids }) => ids === own.ids);
    const gaps = own.gaps.map((_, index) => maxOf(same.map((column) => column.gaps[index]!)));
    if (!child.relayout || !child.anchored || same.length === 0 || gaps.every((gap, index) => gap === own.gaps[index])) continue;
    child.anchored.categoryGaps = gaps;
    child.geometry = child.relayout(child.margin);
  }
}

const xTicks = (geometry: Geometry) => geometry.axes.find((axis) => axis.axis === 'x')?.ticks ?? [];
const bandStep = (geometry: Geometry) => minOf(xTicks(geometry).slice(1).map((tick, index) => Math.abs(tick.pos - xTicks(geometry)[index]!.pos)));
const barsOf = (geometry: Geometry) => (geometry.marks as { bars?: { categoryId: string; rect: Rect; cap?: object }[] }).bars ?? [];

/** The width of the first column of a panel (a group of columns counts as one) and its share of the band. */
function columnFill(column: Geometry): { width: number; share: number } | undefined {
  const bars = barsOf(column);
  const group = bars.filter((bar) => bar.categoryId === bars[0]!.categoryId).map((bar) => bar.rect);
  if (xTicks(column).length < 2 || group.length === 0) return undefined;
  const width = maxOf(group.map((rect) => rect.x + rect.w)) - minOf(group.map((rect) => rect.x));
  return { width, share: width / bandStep(column) };
}

/** The share fitVarianceBars will settle for a variance panel over `column`, so its first drawing can take it. */
export function expectedColumnShare(column: Geometry): number | undefined {
  const fill = columnFill(column);
  return fill && VARIANCE_BAND_SHARE * bandStep(column) > fill.width + 0.5 ? fill.share : undefined;
}

/**
 * Draw the Δ bars of a variance panel no wider than the columns of the panel above or below it, so a bar
 * never outweighs the column it explains. An authored bandFraction wins.
 */
export function fitVarianceBars(children: GridPanelLayout[]): void {
  const ids = (child: GridPanelLayout) => JSON.stringify(xTicks(child.geometry).map((tick) => tick.at));
  for (const child of children) {
    if (child.geometry.type !== 'variance' || !child.relayout || !child.anchored) continue;
    const own = barsOf(child.geometry)[0];
    const base = own && !own.cap ? children.find((other) => other.geometry.type === 'column' && other.slot.x === child.slot.x && ids(other) === ids(child)) : undefined;
    const fill = base && columnFill(base.geometry);
    if (child.anchored.columnShare !== undefined) {
      // Drawn with the expected share already.
      if (fill?.share === child.anchored.columnShare && VARIANCE_BAND_SHARE * bandStep(child.geometry) > fill.width + 0.5) continue;
      child.anchored.columnShare = undefined;
      child.geometry = child.relayout(child.margin);
    }
    if (!fill || barsOf(child.geometry)[0]!.rect.w <= fill.width + 0.5) continue;
    child.anchored.columnShare = fill.share;
    child.geometry = child.relayout(child.margin);
  }
}

/** The chart types whose category row reads the names its grid shares (sharedNamesOf). */
const NAMED_TYPES: ReadonlySet<string> = new Set(['column', 'line', 'combo', 'variance']);

/** The category ids of a panel in reading order, those whose name prints, each whole name without its note mark, and the count of its other texts. */
const categoryRowOf = (geometry: Geometry) => {
  const ids = xTicks(geometry).map((tick) => tick.at as string);
  const labels = new Map(geometry.labels.flatMap((label) => label.kind === 'category' && label.owner?.categoryId !== undefined
    ? [[label.owner.categoryId, label] as const] : []));
  return { ids, others: geometry.labels.filter((label) => label.kind !== 'category' && !label.hidden).length,
    printed: ids.filter((id) => labels.has(id) && !labels.get(id)!.hidden),
    names: new Map([...labels].map(([id, { title, lines }]) => [id, (title ?? lines.join(' ')).replace(/ \d+\)$/, '')])) };
};

/**
 * Panels over the same periods print the same names: those of the panel that has room for the fewest, on a tie the
 * one with the narrowest plot. Only a panel that prints another set draws again. It keeps its own names where it
 * writes them in another form (a day beside a month), has no room for the others or would lose a value label.
 * Runs before the plots of a scale group take one height.
 */
export function shareCategoryNames(children: GridPanelLayout[]): void {
  const groups = new Map<string, (ReturnType<typeof categoryRowOf> & { child: GridPanelLayout })[]>();
  for (const child of children) {
    if (!child.relayout || !NAMED_TYPES.has(child.geometry.type)) continue;
    const row = categoryRowOf(child.geometry);
    const texts = [...row.names.values()];
    // A row of other names keeps every name it has room for.
    if (!row.printed.length || !(calendarLike(texts) || isDateNumericTickSequence(texts))) continue;
    const key = JSON.stringify(row.ids);
    groups.set(key, [...(groups.get(key) ?? []), { ...row, child }]);
  }
  for (const group of groups.values()) {
    const least = group.reduce((a, b) => (b.printed.length - a.printed.length || b.child.geometry.plot.w - a.child.geometry.plot.w) < 0 ? b : a);
    const own = String(least.printed);
    const shared = { keep: least.ids.map((id) => least.printed.includes(id)),
      warnings: least.child.geometry.warnings.filter((warning) => warning.code === 'category-stride') };
    for (const { child, names, printed, others } of group) {
      if (String(printed) === own || least.printed.some((id) => names.get(id) !== least.names.get(id))) continue;
      const { plot } = child.geometry;
      const floors = floorsOf(child.geometry);
      const draw = (categoryNames?: SharedNames) => {
        (child.anchored ??= {}).categoryNames = categoryNames;
        child.geometry = child.relayout!(child.margin);
        keepFloors(child.geometry, floors);
        const drawn = categoryRowOf(child.geometry);
        return child.geometry.plot.x === plot.x && child.geometry.plot.w === plot.w && String(drawn.printed) === own && drawn.others >= others;
      };
      let shares = false;
      // A panel that refuses the names draws its own again, which throws any other error once more.
      try { shares = draw(shared); } catch {}
      if (!shares) draw();
    }
  }
}

/**
 * Line up the category centres inside one plot rectangle. True when the group holds it; false, with
 * every panel back at its zero inset and its starting margin, when it cannot.
 */
function keepsOnePlot(children: GridPanelLayout[], theme: ReturnType<typeof resolveTheme>): boolean {
  // Category ticks carry the category id. Numeric ticks (a dot or scatter value axis) are no categories.
  const ticksOf = (child: GridPanelLayout) =>
    (child.geometry.axes.find((axis) => axis.axis === 'x')?.ticks ?? []).filter((tick) => typeof tick.at === 'string');
  // The group qualifies only when every chart panel may take the inset and all hold the same categories, in order.
  const candidates = children.filter((child) => child.relayout !== undefined);
  if (candidates.length < 2 || !candidates.every((child) => child.anchored?.categoryInset !== undefined)) return false;
  const ids = ticksOf(candidates[0]!).map((tick) => tick.at);
  if (ids.length < 2) return false;
  if (!candidates.every((child) => {
    const own = ticksOf(child);
    return own.length === ids.length && own.every((tick, index) => tick.at === ids[index]);
  })) return false;
  const [firstId, lastId] = [ids[0], ids.at(-1)];
  const tickOf = (child: GridPanelLayout, at: unknown) => ticksOf(child).find((tick) => tick.at === at);
  const posOf = (child: GridPanelLayout, at: unknown) => child.slot.x + tickOf(child, at)!.pos;
  const leftOf = (child: GridPanelLayout) => child.slot.x + child.geometry.plot.x;
  const rightOf = (child: GridPanelLayout) => leftOf(child) + child.geometry.plot.w;

  // Every category sits at the same share of the span on each panel: a cheap test before any relayout.
  const span = minOf(candidates.map((child) => posOf(child, lastId) - posOf(child, firstId)));
  if (!(span > 0)) return false;
  const shareOf = (child: GridPanelLayout, at: unknown) =>
    (posOf(child, at) - posOf(child, firstId)) / (posOf(child, lastId) - posOf(child, firstId));
  for (const at of ids) {
    const shares = candidates.map((child) => shareOf(child, at));
    if ((maxOf(shares) - minOf(shares)) * span > 1) return false;
  }

  const alignCentres = () => {
    for (let pass = 0; pass < 3; pass++) {
      const first = maxOf(candidates.map((child) => posOf(child, firstId)));
      const last = minOf(candidates.map((child) => posOf(child, lastId)));
      if (!(last > first)) break;
      const off = candidates.filter((child) => Math.abs(posOf(child, firstId) - first) > 0.01 || Math.abs(posOf(child, lastId) - last) > 0.01);
      if (off.length === 0) break;
      for (const child of off) {
        const x = leftOf(child);
        const w = child.geometry.plot.w;
        const inset = child.anchored!.categoryInset!;
        // The current category range: the plot less the inset already taken.
        const x0 = x + inset.left;
        const w0 = w - inset.left - inset.right;
        if (!(w0 > 0)) continue;
        const f = (posOf(child, firstId) - x0) / w0;
        const l = (posOf(child, lastId) - x0) / w0;
        if (!(l > f)) continue;
        const w2 = (last - first) / (l - f);
        const x2 = first - f * w2;
        // A new object on each pass: the layout memo keeps the JSON of an option object by identity.
        child.anchored!.categoryInset = { left: Math.max(0, x2 - x), right: Math.max(0, x + w - (x2 + w2)) };
        child.geometry = child.relayout!(child.margin);
      }
    }
  };
  // Two lines with end labels settle their shared centres within a few hundredths of a pixel.
  const centred = () => {
    const first = posOf(candidates[0]!, firstId);
    const last = posOf(candidates[0]!, lastId);
    return candidates.every((child) => Math.abs(posOf(child, firstId) - first) <= 0.5 && Math.abs(posOf(child, lastId) - last) <= 0.5);
  };
  const sameEdges = () => {
    const left = leftOf(candidates[0]!);
    const right = rightOf(candidates[0]!);
    return candidates.every((child) => Math.abs(leftOf(child) - left) <= 0.01 && Math.abs(rightOf(child) - right) <= 0.01);
  };

  const start = candidates.map((child) => ({
    child, margin: child.margin, texts: printedTexts(child.geometry),
    warnings: new Set(child.geometry.warnings.map((warning) => warning.code)), names: nameOffsets(child.geometry),
  }));
  // The inset drawing prints every text of the start drawing, at the same size and turn, and each name stays on its category.
  const keepsLabels = () => start.every(({ child, texts, warnings, names }) =>
    keepsTexts(texts, printedTexts(child.geometry))
    && child.geometry.warnings.every((warning) => warnings.has(warning.code))
    && [...nameOffsets(child.geometry)].every(([at, offset]) => offset <= (names.get(at) ?? 0) + 0.5));
  alignCentres();
  // A panel that keeps more room than its margin gives it (rotated names) sets the group's plot:
  // the others follow its edges, and their categories move again inside the new plot.
  for (let pass = 0; pass < 3 && centred() && !sameEdges(); pass++) {
    const left = maxOf(candidates.map(leftOf));
    const right = minOf(candidates.map(rightOf));
    if (!(right > left)) break;
    for (const child of candidates) {
      if (Math.abs(leftOf(child) - left) > 0.01 || Math.abs(rightOf(child) - right) > 0.01) moveChildPlot(child, left - leftOf(child), rightOf(child) - right, theme);
    }
    alignCentres();
  }
  // After the inset, every category centre sits at one x on all panels.
  const sharedCentres = () => ids.every((at) => {
    const xs = candidates.map((child) => (tickOf(child, at) ? posOf(child, at) : Number.NaN));
    return xs.every(Number.isFinite) && maxOf(xs) - minOf(xs) <= 1;
  });
  if (centred() && sameEdges() && sharedCentres() && keepsLabels()) return true;
  for (const { child, margin } of start) {
    child.margin = margin;
    child.anchored!.categoryInset = { left: 0, right: 0 };
    child.geometry = child.relayout!(child.margin);
  }
  return false;
}

/** The older alignment: each panel moves its plot until its end categories sit on the shared centres. */
function movePlotsToCentres(children: GridPanelLayout[], theme: ReturnType<typeof resolveTheme>): number {
  const before = new Map(children.map((child) => [child, [child.slot.x + child.geometry.plot.x, child.geometry.plot.w]] as const));
  const ticksOf = (child: GridPanelLayout) => child.geometry.axes.find((axis) => axis.axis === 'x')?.ticks ?? [];
  const candidates = children.filter((child) => child.relayout !== undefined && ticksOf(child).length >= 2);
  if (candidates.length < 2) return 0;
  const shared = ticksOf(candidates[0]!).map((tick) => tick.at)
    .filter((at) => candidates.every((child) => ticksOf(child).some((tick) => tick.at === at)));
  if (shared.length < 2) return 0;
  const [firstId, lastId] = [shared[0], shared.at(-1)];
  const posOf = (child: GridPanelLayout, at: unknown) => child.slot.x + ticksOf(child).find((tick) => tick.at === at)!.pos;
  for (let pass = 0; pass < 3; pass++) {
    const first = maxOf(candidates.map((child) => posOf(child, firstId)));
    const last = minOf(candidates.map((child) => posOf(child, lastId)));
    if (!(last > first)) break;
    const off = candidates.filter((child) => Math.abs(posOf(child, firstId) - first) > 0.01 || Math.abs(posOf(child, lastId) - last) > 0.01);
    if (off.length === 0) break;
    for (const child of off) {
      const x = child.slot.x + child.geometry.plot.x;
      const w = child.geometry.plot.w;
      const f = (posOf(child, firstId) - x) / w;
      const l = (posOf(child, lastId) - x) / w;
      if (!(l > f)) continue;
      const w2 = (last - first) / (l - f);
      const x2 = first - f * w2;
      moveChildPlot(child, x2 - x, x + w - (x2 + w2), theme);
    }
  }
  // The largest edge move, so the caller can say what the centres cost.
  return Math.max(0, maxOf(children.map((child) => {
    const [x, w] = before.get(child)!;
    const x2 = child.slot.x + child.geometry.plot.x;
    return Math.max(Math.abs(x2 - x), Math.abs(x2 + child.geometry.plot.w - x - w));
  })));
}

/** The height floors a panel reports: the grid sums them into its own floor. */
type PanelFloors = { minHeight?: number; measuredMinHeight?: number; frameMinHeight?: number; plotMinHeight?: number };

/** `slack`: height that the grid added to the panel, which its floors do not count. */
const floorsOf = (geometry: Geometry, slack = 0): PanelFloors => {
  const less = (floor: number | undefined) => floor === undefined ? undefined : floor - slack;
  return {
    minHeight: less(geometry.sizing?.minHeight), measuredMinHeight: less(geometry.sizing?.measuredMinHeight),
    frameMinHeight: less(geometry.frame.minHeight), plotMinHeight: less(geometry.frame.plotMinHeight),
  };
};

/**
 * The margin that equalises a plot is slack the panel gives up, not chrome it needs: a shorter frame gives a
 * shorter cut. A panel keeps the floors it reported before the cut, so the grid's floor does not grow with the
 * frame. Taking the smaller value keeps this right when a cached layout returns the same geometry again.
 */
function keepFloors(geometry: Geometry, floors: PanelFloors): void {
  const lower = (current: number | undefined, before: number | undefined) =>
    current === undefined || before === undefined ? current : Math.min(current, before);
  if (geometry.sizing) {
    geometry.sizing.minHeight = lower(geometry.sizing.minHeight, floors.minHeight)!;
    geometry.sizing.measuredMinHeight = lower(geometry.sizing.measuredMinHeight, floors.measuredMinHeight)!;
  }
  geometry.frame.minHeight = lower(geometry.frame.minHeight, floors.frameMinHeight);
  geometry.frame.plotMinHeight = lower(geometry.frame.plotMinHeight, floors.plotMinHeight);
}

/** Whether the height floor of a panel is the one its plot floor sets, in whole px. */
export const floorIsPlotFloor = ({ frame, sizing, size }: Geometry): boolean =>
  sizing?.minHeight === ceilFloor(frame.plotMinHeight ?? -1, size.height) && sizing.measuredMinHeight === sizing.minHeight;

/** Give a panel that was drawn with `room` under its heading the floors it has without that room (see floorIsPlotFloor). */
export function dropHeadRoomFloors(geometry: Geometry, room: number): void {
  const { frameMinHeight, plotMinHeight } = floorsOf(geometry, room);
  const minHeight = ceilFloor(plotMinHeight!, geometry.size.height);
  keepFloors(geometry, { minHeight, measuredMinHeight: minHeight, frameMinHeight, plotMinHeight });
}

/** The rect a value scale spans. The floor rect of a column also holds the rows over its scale, and the plot of a line the room of its marks. */
export const scaleRect = (geometry: Geometry): Rect => {
  const floor = plotForFloor(geometry);
  return floor.h < geometry.plot.h ? floor : geometry.plot;
};

/**
 * Map one shared domain through equally tall data rectangles, keeping each panel's frame. Panels side by side
 * start their plots at one height: a panel under a shorter heading takes the difference as room below its
 * heading. `above` gives the share of a plot over its baseline under a baseline anchor: the plot then shrinks
 * around its baseline, so the anchored baselines stay where they are. Returns the plot height the tallest
 * member gave up, which an automatic grid height adds again.
 */
export function alignValuePanels<C extends GridPanelLayout>(children: C[], theme: ReturnType<typeof resolveTheme>, above?: (child: C) => number): number {
  const members = children.filter(child => child.relayout !== undefined);
  if (members.length < 2) return 0;
  const before = new Map<C, PanelFloors>();
  const rectOf = (child: GridPanelLayout) => scaleRect(child.geometry);
  const heightOf = (child: GridPanelLayout) => rectOf(child).h;
  const tallest = maxOf(members.map(heightOf));
  // What each panel took on here: room under its heading and cut from its plot. A later pass can give some back.
  const rooms = new Map<C, number>();
  const cuts = new Map<C, number>();
  const taken = (map: Map<C, number>, child: C) => map.get(child) ?? 0;
  const addHeadRoom = (child: C, room: number) => {
    child.anchored ??= {};
    child.anchored.headRoom = (child.anchored.headRoom ?? 0) + room;
  };
  // A panel that needs a key row at one height keeps it at every height. Otherwise the row comes and goes with
  // each cut, and every change of it cuts all plots again.
  const keepsKey = (child: C) => {
    if (child.anchored?.endKey || !endsInKey(child.geometry)) return false;
    (child.anchored ??= {}).endKey = true;
    return true;
  };
  for (const child of members) keepsKey(child);
  let keyed = false;
  const relayout = (child: C) => {
    if (!before.has(child)) before.set(child, floorsOf(child.geometry));
    child.geometry = child.relayout!(child.margin);
    if (!keepsKey(child)) return;
    keyed = true;
    // The panel needs the height of its key row at every plot height.
    before.set(child, floorsOf(child.geometry, taken(rooms, child) + taken(cuts, child)));
  };
  const levelTops = () => {
    const tops = new Map<number, number>();
    const ownTop = (child: C) => rectOf(child).y - taken(rooms, child);
    for (const child of members) tops.set(child.slot.y, Math.max(tops.get(child.slot.y) ?? 0, ownTop(child)));
    for (const child of members) {
      const room = tops.get(child.slot.y)! - rectOf(child).y;
      if (Math.abs(room) <= 0.01) continue;
      addHeadRoom(child, room);
      rooms.set(child, taken(rooms, child) + room);
      relayout(child);
    }
  };
  if (!above) levelTops();
  for (let pass = 0; pass < 3 || keyed; pass++) {
    // A new key row lowers its plot: level the row again. Each panel gains one key row at most, so this ends.
    if (keyed) {
      keyed = false;
      pass = 0;
      if (!above) levelTops();
    }
    const height = minOf(members.map(child => heightOf(child) + taken(cuts, child)));
    const off = members.filter(child => Math.abs(heightOf(child) - height) > 0.01);
    if (off.length === 0 && !keyed) break;
    for (const child of off) {
      const cut = heightOf(child) - height;
      cuts.set(child, taken(cuts, child) + cut);
      const top = above ? above(child) : 0;
      if (top > 0) addHeadRoom(child, cut * top);
      const bottom = child.margin.bottom ?? canvasMargin(theme, child.slot.w).bottom;
      child.margin = { ...child.margin, bottom: bottom + cut * (1 - top) };
      // The column frame and its plot both clamp at ten pixels. With no room beyond
      // that floor, every remaining pass will take the same cut from this panel.
      if (!above && off.length === 1 && child.columnPlotFloor && MIN_PLOT_H - height > 0.01 && child.margin.top !== undefined
        && child.slot.h - child.margin.bottom! - child.margin.top <= MIN_PLOT_H) {
        for (; pass < 2; pass++) child.margin.bottom! += MIN_PLOT_H - height;
      }
      relayout(child);
    }
  }
  for (const [child, floors] of before) keepFloors(child.geometry, floors);
  return before.size > 0 ? tallest - minOf(members.map(heightOf)) : 0;
}

/**
 * One length per value across the bar and dot panels of a scale group: equally wide plots that span one domain.
 * Each panel fits its own domain around its value labels, so the group takes the union of what its panels drew.
 */
export function alignValueLengths(children: GridPanelLayout[]): void {
  const members = children.filter(child => child.relayout !== undefined);
  if (members.length < 2) return;
  const fit = (child: GridPanelLayout, change: Partial<ValueFit>) => {
    child.anchored ??= {};
    child.anchored.valueFit = { left: 0, right: 0, ...child.anchored.valueFit, ...change };
    child.geometry = child.relayout!(child.margin);
  };
  // Panels on top of each other start their bars at one line; panels side by side keep their names beside their bars.
  const starts = new Map<number, number>();
  for (const { slot, geometry: { plot } } of members) starts.set(slot.x, Math.max(starts.get(slot.x) ?? 0, plot.x));
  const width = minOf(members.map(({ slot, geometry: { plot } }) => plot.x + plot.w - starts.get(slot.x)!));
  for (const child of members) {
    const { plot } = child.geometry;
    const left = starts.get(child.slot.x)! - plot.x;
    const right = plot.w - left - width;
    if (left > 0.01 || right > 0.01) fit(child, { left: (child.anchored?.valueFit?.left ?? 0) + left, right: (child.anchored?.valueFit?.right ?? 0) + right });
  }
  const drawn = members.flatMap(child => valueFitOf(child.geometry)?.domain ?? []);
  if (drawn.length === 0) return;
  const domain: [number, number] = [minOf(drawn), maxOf(drawn)];
  for (const child of members) {
    const own = valueFitOf(child.geometry)?.domain;
    if (own && (own[0] !== domain[0] || own[1] !== domain[1])) fit(child, { domain });
  }
}
