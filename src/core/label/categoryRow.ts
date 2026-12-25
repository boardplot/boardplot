/**
 * The category tick-row cascade.
 *
 * One decision for every chart with a category axis: how a row of category
 * labels fits its pitch. A local greedy sweep that hides whichever label
 * loses drops February and November from a 12-month axis and ellipsises
 * nine names of a 14-step bridge. The cascade here stops at the first step
 * that fits:
 *
 *   dates and numbers   one line → one font step down → uniform stride
 *                       (line-family rows count back from the latest period)
 *   prose               two lines → three lines → one font step down →
 *                       rotated 45° (or -90° where the caller asks for it)
 *                       → uniform stride of whole names (a row that cannot
 *                       rotate) → ellipsis (warned)
 *
 * The prose steps are the shared truncation policy (src/core/label/fitText.ts)
 * spelled out for a row: a cut name keeps its full text as `title`,
 * and a rotated name may use the height the plot can spare before it is cut.
 *
 * Prose that can rotate is not thinned: a bar without a name is a defect, a
 * rotated name is not. A row too narrow to rotate draws the whole names
 * that fit, chosen by fit and priority, never by stride, since a cut
 * that leaves nothing but the ellipsis names no bar either. Dates are
 * thinned only uniformly, so the reader sees a rhythm, not a gap. Every step that changes what the reader sees reports an info or
 * warn lint so an agent can pick a wider canvas or a horizontal chart.
 */

import { DEFAULT_TARGET, scaleTextPx, targetFloorsPx, typeClassCap } from '../target';
import { DATE_NAME_LANGUAGES, dateNames } from '../dateNames';
import type { BaseOptions, RenderTarget } from '../types/options';
import { textScaleOf } from '../typeFloors';
import type { Theme } from '../types/theme';
import { secondaryFont } from '../theme';
import { calendarMonths, type CalendarInfo } from '../calendarLabels';
import { defaultMeasurer, layoutText, measureText, twoLineWidth, type FontSpec, type TextMeasurer, type TextSize } from '../text';
import { hasCompleteTableWidths } from '../fontMetrics/injected';
import { categoryCutLint } from './categoryWarnings';
import type { CategoryTitle } from '../axis';
import type { SharedNames } from '../grid/categoryInset';
import { cutWithTitle, distinctCut, fitText, periodNames, type FittedText } from './fitText';
import { footnoteMark } from '../footnoteMark';
import type { LintWarning } from '../types/scene';
import { PRIORITY, type LabelRequest } from './solver';
import { calendarLike, isDateNumericTickSequence, isNumericRangeSequence, startsWithMonth, PROSE_TICK_MAX_LINES, tickLabelX, YEAR_LABEL } from './tickRow';
import { disclosureNote } from '../notes';
import { spread1DResult } from '../collide';
import { maxOf, minOf } from '../arrays';

/** Internal adapter override: ranked categories are not a line-family timeline. */
export const CATEGORY_ROW_FROM_END = Symbol('categoryRowFromEnd');
/** Internal adapter override: a row that must rotate turns its names -90° (CategoryRowInput.rotate90). */
export const CATEGORY_ROW_VERTICAL = Symbol('categoryRowVertical');
/** Periods count as uneven when their longest gap is more than this many times the shortest. */
export const UNEVEN_GAPS = 1.5;

export interface CategoryRowInput {
  /** Pass the layout target to bound the axis font ladder. */
  target?: RenderTarget;
  /** The chart's `textScale`; the ladder's floor scales with it. */
  textScale?: number;
  /** One label per category, in axis order. */
  labels: readonly string[];
  /**
   * Drawn after the label and never cut with it: the footnote reference
   * mark. The name is fitted to its band minus this, so a cut
   * name still ends "Enterprise cloud infra… 1)" and the reader can follow
   * the reference. Empty or absent for a category with no reference.
   */
  suffixes?: readonly string[];
  /**
   * A second line under a category's name ("to date" under a running
   * period), drawn after the row is fitted: it takes no room in the pitch, so
   * no other name is thinned for it. A rotated row appends it to the name.
   */
  under?: readonly (string | undefined)[];
  /** Band centres in plot coordinates, same order. */
  centers: readonly number[];
  /** Pitch between neighbouring centres. */
  step: number;
  /** Per-category widths when columns are not uniform (mekko); the wrap budget is then each column's own. */
  widths?: readonly number[];
  /**
   * Longest rotated label before it is ellipsised (px). Default: what 30% of
   * `plotHeight` holds at 45°, and never less than 110.
   */
  maxRotatedWidth?: number;
  /** Height of the plot block the rotated row is taken from (px). */
  plotHeight?: number;
  /** Font ladder: the axis role first, then the roles the cascade may step down to. */
  fonts: readonly FontSpec[];
  /**
   * The secondary text role. A row of periods, dates or
   * bins is secondary text: it takes this font when it is smaller than the
   * ladder's first font. A row of names keeps the ladder.
   */
  secondary?: FontSpec;
  /** Every category carries an ISO date: the row names periods whatever its words ("FY25F"), and takes `secondary`. */
  periods?: boolean;
  measure: TextMeasurer;
  /** A height search can keep the first single-line fit. Its returned infos identify that choice. */
  onSingleLineFit?: (infos: CategoryRowPlan['infos']) => void;
  /** Minimum clear gap between neighbouring labels (px). */
  gap?: number;
  /** Width the wrap budget keeps free inside the pitch (px). */
  padding?: number;
  /** Allow the 45° rotation step for prose (default true). */
  rotate?: boolean;
  /** Ordered prose (line axes) wraps, then uses a uniform stride before rotation. */
  ordered?: boolean;
  /** Stack names under a group row: never read as dates, numbers or an ordered axis, so every name keeps its place. */
  stackNames?: true;
  /** Line-family rows count equal label steps back from the latest period. */
  strideFromEnd?: boolean;
  /**
   * Categories the caller has already decided to label, for example one tick per
   * calendar interval. Every label is still measured; the others are marked
   * undrawn. Absent means every label is eligible.
   */
  keep?: readonly boolean[];
  /** Eligible categories that thinning must keep, such as the last actual period. */
  pinned?: readonly boolean[];
  /**
   * With `keep` from a date interval: each category's interval ordinal (the
   * year, the month since year 0) and the strides that keep round intervals.
   * A row too narrow for every kept tick then thins by the interval, every
   * tenth year from 1980, not by the category index, which on monthly
   * categories met a year start only by chance.
   */
  dateStride?: {
    ordinals: readonly number[];
    strides: readonly number[];
    /**
     * Calendar-aligned ticks: a tick sits where its ordinal is a
     * multiple of the stride, whatever the row's end, and the last category is
     * always drawn. Absent, ticks count back from the latest period (weeks, days).
     */
    calendar?: true;
    /** Ordinal units between two neighbouring categories (3 on a row of quarters counted in months). */
    perStep?: number;
  };
  /**
   * The ISO date of each category, else its id (categoryLabelsAndMarks). A row
   * whose categories are months or quarters takes the calendar tick rule; a row
   * of days or weeks counts equal steps back from the latest period. Any chart
   * type that passes dates gets the same ticks.
   */
  dates?: readonly (string | undefined)[];
  /**
   * The names the grid gives every panel with these categories: those with room in the panel that has the least.
   * The row draws them and the names it must keep (a note mark, words under the name), and reports them as that panel does.
   */
  shared?: SharedNames;
  /**
   * The room the chart's frame gives the plot before value-axis and end-label
   * reserves. A calendar row never thins less than this room needs, so panels
   * that share categories and width show the same tick months, whatever their
   * own gutters take.
   */
  reference?: { x: number; width: number };
  /**
   * The first and last category sit on the plot edges (a line with
   * `crossesBetween: false`), so their labels anchor inward: the first
   * starts at its point and the last ends at it. Otherwise every
   * label centres on its category, clamped inside the outer edges of the
   * first and last band. A line's date axis then centres its two end
   * names where the margin has room (centreEndNames).
   */
  edgeAnchored?: boolean;
  /**
   * Which names a prose row that must thin draws first, higher first (an
   * outlier, a flagged or highlighted column). Names are then chosen by fit,
   * never by stride; equal priority goes left to right.
   */
  priority?: readonly number[];
  /**
   * The first note number a cut name may take. When set, each name the
   * row cuts carries the mark "n)" after it, counting up from here, and the
   * plan returns the full names as `cutNotes` for the caller to print.
   * Absent, a cut name keeps its full text in the SVG <title> only.
   */
  cutMarkFrom?: number;
  /**
   * The engine's own date labels (calendarLabels.ts): a row of them is a date
   * row whatever its words, and a label that names the year is drawn, its
   * routine neighbours yielding, so the row never loses the year.
   */
  calendar?: readonly (CalendarInfo | undefined)[];
  /**
   * The plot's outer edges. An end name may use the room up to this edge when
   * the row spreads its names upright before it rotates them.
   * Absent, the row's outer edges are half a step past the end centres.
   */
  range?: readonly [number, number];
  /** Try the upright spread before the 45° step (default true on the new targets). */
  spreadBeforeRotate?: boolean;
  /**
   * Add the target's reader floor for the axis role as the last font step of a row of names,
   * where the ladder stops above it. The names then wrap upright at the floor size
   * (and break after a hyphen) before the row rotates.
   */
  stepToFloor?: boolean;
  /**
   * The rotate step turns names -90° (vertical, reading up) instead of 45°
   * (pareto at 480–320 px). A vertical name needs a pitch of
   * one line only, and stands inside its own column. Absent, rows turn 45°.
   */
  rotate90?: boolean;
  /** Longest vertical name that leaves the plot its floor height (px). Names stack to stay within it where none is cut. */
  verticalRoom?: number;
  /**
   * Names that are not an ordered row (a numbered sequence, periods, numeric ranges) keep one name per column:
   * where 45° has no room the row turns -90°, else it cuts with an ellipsis, and it never thins
   * by fit. Column and combo set it where no rank key prints (notes.show without 'disclosure').
   */
  everyName?: boolean;
}

interface CategoryLabelInfo {
  lines: string[];
  w: number;
  h: number;
  truncated: boolean;
  /** The full name when a line was cut; the text node's `<title>`. */
  title?: string;
}

type CategoryRowStep = 'fit' | 'wrap' | 'font-down' | 'stride' | 'rotate' | 'ranks' | 'ellipsis';

export interface CategoryRowPlan {
  dateNumeric: boolean;
  /** 'secondary' when a period row took the secondary font (CategoryRowInput.secondary); the drawn labels carry it, and the muted ink. */
  typeRole: 'axis' | 'secondary';
  /** The font every drawn label uses. */
  font: FontSpec;
  infos: CategoryLabelInfo[];
  /** Which labels are drawn. All of them for prose, unless the row is too narrow to rotate. */
  keep: boolean[];
  /** 1 = every label; k = the step between labels. */
  stride: number;
  /** 90 is the -90° form (CategoryRowInput.rotate90): vertical names that read up. */
  rotation: 0 | 45 | 90;
  /** Lines the tallest drawn label uses (1 when rotated). */
  maxLines: number;
  /** Height the band must reserve for the labels themselves (the +8 is the caller's). */
  rowHeight: number;
  title?: CategoryTitle;
  /** Anchored x of a label's rect (unrotated). */
  x(index: number): number;
  /** Anchored x of a label of the given width at a category, by the row's rule. */
  anchor(index: number, width: number): number;
  step: CategoryRowStep;
  warnings: LintWarning[];
  /** "n) Full name." for every name the row cut and marked (`cutMarkFrom`). */
  cutNotes: string[];
  /**
   * The period row under the names, `offset` below the top of the row: under
   * months or quarters one year per label, centred under its categories; under
   * day numbers one month per label ('Oct 2026', then 'Nov'), starting at the
   * first day of that month. `rowHeight` includes it.
   */
  yearRow?: { offset: number; years: { id: string; text: string; x: number; w: number; h: number }[] };
  /** The `under` lines of an upright row: one line under the names, `offset` below the top of the row, or `up` higher under a name of fewer lines. `rowHeight` includes it. */
  underRow?: { offset: number; items: { index: number; text: string; x: number; w: number; h: number; up: number }[] };
  /**
   * An upright row that says these words under their names, also where it thinned the name away:
   * that name comes back and the names it touches give way, except a pinned name, one with a note mark and one that `stays`.
   * Words with no room beside other words stay out.
   */
  tell?(words: readonly (string | undefined)[], stays: (index: number) => boolean): Pick<CategoryRowPlan, 'keep' | 'maxLines' | 'rowHeight' | 'yearRow' | 'underRow' | 'warnings'>;
}

periodNames.test = (names) => calendarLike(names) || isDateNumericTickSequence(names);

/** Gap between the category labels and the year row under them. */
const YEAR_ROW_GAP = 2;

/** Column and combo use the same tick face for the title and the first step of the name row. */
export function bandedCategoryStyle(options: Pick<BaseOptions, 'target' | 'textScale' | 'textSize'>, theme: Theme, tickFont: FontSpec) {
  const textScale = textScaleOf(options);
  return {
    target: options.target, textScale, stepToFloor: true, padding: 4, secondary: secondaryFont(theme),
    fonts: [tickFont, { ...tickFont, size: tickFont.size - scaleTextPx(1, textScale) }, { family: theme.type.family, ...theme.type.footnote }],
  };
}

/** Append the title after the final names, period rows or ranks. A hidden name row leaves the title on its own. */
export function withCategoryTitle(plan: CategoryRowPlan, title: CategoryTitle, showNames: boolean): CategoryRowPlan {
  return { ...plan, title, rowHeight: showNames ? plan.rowHeight + title.bandHeight : title.height };
}

export function placeCategoryTitle(plan: CategoryRowPlan, right: number, rowTop: number, requests: LabelRequest[]): void {
  if (plan.title) requests.push(plan.title.request(right, rowTop + plan.rowHeight - plan.title.height, 'end'));
}

function categoryTextHeight(rotation: number, width: number, line: number, lines: number): number {
  const whole = Math.max(1, width);
  return rotation === 90 ? whole : rotation ? whole * SIN45 + line * SIN45 : lines * line;
}

function withPeriodRow(height: number, line: number, present: boolean): number {
  return height + (present ? YEAR_ROW_GAP + line : 0);
}

/** Maximum tick band of a plain category axis, as its font, stride and rotation change. */
export function categoryHeightLimit(
  categories: readonly { id: string; label?: string; date?: string; calendar?: CalendarInfo; footnote?: number }[],
  theme: Theme, measure: TextMeasurer,
): number {
  const tick = { family: theme.type.family, ...theme.type.axis };
  const secondary = secondaryFont(theme);
  const fonts = [tick, { family: theme.type.family, ...theme.type.footnote }, { ...secondary, size: Math.max(secondary.size, tick.size) }];
  const names = categories.map(c => c.label ?? c.id);
  const calendar = categories.some(c => c.calendar || c.date || /^\d{4}-\d{2}-\d{2}/u.test(c.id));
  const numeric = categories.every(c => c.calendar) || isDateNumericTickSequence(names);
  const fontHeight = Math.max(...fonts.map(font => font.size * (font.lineHeight ?? 1.2)));
  if (numeric && names.every(name => !/[\r\n]/u.test(name))) return withPeriodRow(fontHeight, fontHeight, calendar);
  // A cut or rotated name never extends past its whole text. A printed note marker can extend it.
  if (categories.some(c => c.footnote !== undefined)) return Infinity;
  const lines = Math.max(PROSE_FLOOR_LINES, maxOf(names.map(name => name.split('\n').length)));
  const widest = maxOf(fonts.map(font => Math.max(measure('…', font).width, maxOf(names.map(name => measure(name, font).width)))));
  const height = Math.max(...[0, 45, 90].map(rotation => categoryTextHeight(rotation, widest, fontHeight, lines)));
  return withPeriodRow(height, fontHeight, calendar);
}

/** Clear room between names the spread step moves apart (7.1 px at 320). */
const SPREAD_GAP = 7.5;

/** The year row's labels under a category row whose labels start at `top`: category text with no one category as owner. */
export function yearRowRequests(plan: CategoryRowPlan, top: number): LabelRequest[] {
  const under: LabelRequest[] = (plan.underRow?.items ?? []).map(({ index, text, x, w, h, up }) => ({
    id: `category-under:${index}`, kind: 'category', owner: {}, text, lines: [text],
    typeRole: plan.typeRole, font: plan.font, priority: PRIORITY.endpoint,
    candidates: [{ slot: 'below', rect: { x, y: top + plan.underRow!.offset - up, w, h }, penalty: 0 }],
  }));
  const row = plan.yearRow;
  if (!row) return under;
  // A period the categories come back to gets -2, -3 on its later labels, so ids stay unique.
  const seen = new Map<string, number>();
  return [...under, ...row.years.map(({ id, text, x, w, h }): LabelRequest => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return {
      id: `${id}${n > 1 ? `-${n}` : ''}`, kind: 'category', owner: {}, text, lines: [text],
      typeRole: plan.typeRole, font: plan.font, priority: PRIORITY.endpoint,
      candidates: [{ slot: 'below', rect: { x, y: top + row.offset, w, h }, penalty: 0 }],
    };
  })];
}

/**
 * An upright name centres on its category as a block, so each of its lines
 * centres in that block too; a one-line or rotated name keeps the
 * solver's start alignment.
 */
export function categoryLineAlign(plan: Pick<CategoryRowPlan, 'rotation' | 'infos'>, index: number): { align?: 'middle' } {
  return plan.rotation === 0 && (plan.infos[index]?.lines.length ?? 0) > 1 ? { align: 'middle' } : {};
}

const SIN45 = Math.SQRT1_2;
/** The least plot width a rotated first name leaves its plot (rotatedLeftOverhang), as the value axis leaves it. */
const MIN_PLOT_WIDTH = 10;

/**
 * Air between the baseline and the corner of a 45° name's glyph box (px).
 * 5, not 3: at 3 the corner sits within 1 px of the baseline, and the
 * lines-behind-text pass then cuts the baseline at every name (a line
 * never touches text, so the name moves, not the baseline).
 */
const ROTATED_NAME_AIR = 5;

/** English ordinal of a stride for warnings: 2nd, 3rd, 11th, 21st. */
const nth = (k: number) => `${k}${k % 100 >= 11 && k % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][k % 10] ?? 'th')}`;
/** Rotated names may take this share of the plot block height. */
const ROTATED_HEIGHT_SHARE = 0.3;
/**
 * A vertical name may take this share of the plot block height, and never
 * less than VERTICAL_MIN_WIDTH: it stands in its own column and takes height
 * alone, so a whole two-word name ("Packaging damage", 113 px at 13 px) beats a cut.
 */
const VERTICAL_HEIGHT_SHARE = 0.5;
const VERTICAL_MIN_WIDTH = 130;
/** The most lines a requested vertical name stacks across its column. */
const VERTICAL_MAX_LINES = 3;

/**
 * A vertical name on `lines` lines, at the narrowest length up to `room` that
 * holds it (undefined when it does not fit). The search runs only between two
 * bounds: the lines' share of the name, and the longest line it wraps to at the
 * full room, since a narrower length breaks no line earlier.
 */
function stackedName(label: string, font: FontSpec, room: number, lines: number, measure: TextMeasurer): FittedText | undefined {
  // Wrapping drops only the spaces it breaks at: a name longer than its lines' room cannot fit them.
  const least = Math.floor((measure(label, font).width - (lines - 1) * measure(' ', font).width) / lines) - 2;
  if (least > room) return undefined;
  const widest = fitText(label, font, room, lines, measure);
  if (widest.title !== undefined) return undefined;
  const most = Math.min(room, Math.ceil(widest.w));
  const start = Math.min(most, Math.max(least, Math.min(room, VERTICAL_MIN_WIDTH)));
  return start >= most ? widest : fitText(label, font, start, lines, measure, { wider: most });
}
const ROTATED_MIN_WIDTH = 110;
/** The most names a date row keeps once it has to thin its interval ticks. */
const DATE_ROW_LABELS = 8;

/**
 * Every label is one fixed prefix and suffix around consecutive integers
 * ("D0" to "D33", "Wave 1" to "Wave 8", "1" to "12"): an ordered sequence,
 * thinned by a uniform stride like a period row, never turned into ranks.
 */
export function numberedSequence(labels: readonly string[]): boolean {
  if (labels.length < 2) return false;
  const parts = labels.map((label) => /^(\D*)(\d+)(\D*)$/.exec(label.trim()));
  const first = parts[0];
  return first !== null && first !== undefined && parts.every((m, i) => m !== null && m[1] === first[1] && m[3] === first[3]
    && Number(m[2]) === Number(first[2]) + i);
}

function strideCandidates(labels: readonly string[]): number[] {
  const n = labels.length;
  const generic = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 24, 25, 30, 40, 50, 60, 100];
  let preferred: number[] = [];
  // Months and quarters thin by round periods only; a 5-month step reads as noise.
  if (labels.every((l) => startsWithMonth(l.trim()) || /^\d{4}-(0[1-9]|1[0-2])$/.test(l.trim()))) return [3, 6, 12, 24, 36].filter((k) => k < n);
  if (labels.every((l) => /\bQ[1-4]\b/.test(l.trim()))) return [2, 4, 8, 12].filter((k) => k < n);
  if (labels.every((l) => YEAR_LABEL.test(l.trim()))) preferred = [2, 5, 10];
  const ordered = [...preferred, ...generic.filter((k) => !preferred.includes(k))];
  return ordered.filter((k) => k < n);
}

/** A keep list naming two categories, a before b; fits() checks just that pair. */
type PairKeep = boolean[] & { pair?: readonly [number, number] };

/** A keep list naming two categories: a sparse array, so a pair check costs no row-length work. */
function twoKept(a: number, b: number): PairKeep {
  const keep: PairKeep = [];
  keep[a] = true;
  keep[b] = true;
  keep.pair = [a, b];
  return keep;
}

/**
 * Uniform stride for a date/numeric row. Line-family rows count back from
 * the latest period. Other rows keep their existing first-period policy.
 */
function strideAfterFontLadder<T>(
  labels: readonly string[],
  infos: CategoryLabelInfo[],
  baseFont: FontSpec,
  requested: readonly boolean[] | undefined,
  /**
   * Categories the stride may not thin away: one carrying a footnote
   * reference is the only thing on the canvas that points at its note, and
   * a stride that drops it leaves "1) …" in the frame naming nothing.
   * Whether the row then fits is the cascade's problem, as it is
   * for any kept tick.
   */
  pinned: readonly boolean[],
  dateStride: CategoryRowInput['dateStride'],
  fits: (infos: CategoryLabelInfo[], keep: readonly boolean[]) => boolean,
  plan: (
    font: FontSpec,
    infos: CategoryLabelInfo[],
    keep: boolean[],
    stepName: CategoryRowStep,
    extra: Pick<CategoryRowPlan, 'stride' | 'warnings'>,
  ) => T,
  /** Labels that name the year: a routine label they overlap yields to them. */
  yearPins: readonly boolean[] = [],
  fromEnd = false,
  /** A calendar row thins by at least this step (the reference room's answer), in dateStride ordinals. */
  minStride = 0,
  centers: readonly number[] = [],
): T {
  const n = labels.length;
  // Only the two kept entries: fits() skips every hole, and a row of 100,000 dates no longer allocates one per check.
  const pair = twoKept;
  const yieldToPins = (keep: boolean[], pins = pinned) => {
    for (let i = 0; i < n; i++) {
      if (!pins[i] || !keep[i]) continue;
      for (const dir of [-1, 1]) {
        for (let j = i + dir; j >= 0 && j < n; j += dir) {
          if (!keep[j]) continue;
          if (pins[j] || fits(infos, pair(Math.min(i, j), Math.max(i, j)))) break;
          keep[j] = false;
        }
      }
    }
  };
  // A stride over a caller's `keep` counts the kept ticks,
  // not the category index. By index, every 2nd of ticks on odd categories kept none of them.
  const requestedRank: number[] = [];
  if (requested) { let rank = 0; labels.forEach((_, i) => { requestedRank.push(requested[i] ? rank++ : rank); }); }
  const ordinal = (i: number) => (dateStride ? dateStride.ordinals[i]! : requested ? requestedRank[i]! : i);
  // With year labels the rhythm restarts at each of them, so a wide
  // "1 Jan 2026" does not break the gaps around it, and a stride counts only
  // when the gaps it draws stay k or k±1 apart. The gap into the always-shown
  // last label follows its own rule and does not count. If no stride keeps
  // that rhythm, the second pass takes the plain stride from the first label.
  const restart: number[] = [];
  labels.forEach((_, i) => restart.push(yearPins[i] ? i : (restart[i - 1] ?? -1)));
  const steady = (keep: readonly boolean[], k: number) => {
    const drawn = labels.map((_, i) => i).filter((i) => keep[i]);
    const gaps = drawn.slice(1).map((i, d) => ordinal(i) - ordinal(drawn[d]!));
    if (requested === undefined) gaps.pop();
    return gaps.every((g) => Math.abs(g - k) <= 1) && maxOf(gaps) - minOf(gaps) <= 1;
  };
  const ticks = requested?.filter(Boolean).length ?? n;
  const calendar = dateStride?.calendar === true;
  // Ordinals count months on a default calendar row, so a step of k months is k / perStep categories.
  const each = calendar && requested === undefined ? dateStride!.perStep ?? 1 : 1;
  const candidates = dateStride ? dateStride.strides.filter((k) => k < ticks * each && k >= minStride) : strideCandidates(labels);
  // The smallest step that fits wins. Line-family rows use the latest period
  // as their origin and never add an off-step label. Elsewhere the last label
  // shows where it fits beside the nearest drawn name and never pushes it out,
  // which would break the step (thin only where names collide).
  const attempt = (k: number, restartAtYears: boolean, stay?: readonly boolean[]): T | undefined => {
    const from = (i: number) => fromEnd ? ordinal(n - 1) : (restartAtYears && restart[i]! >= 0 ? ordinal(restart[i]!) : 0);
    const onStride = (i: number) => (ordinal(i) - from(i)) % k === 0;
    const keep = labels.map((_, i) => (!fromEnd && pinned[i]!) || (onStride(i) && (requested?.[i] ?? true)));
    if (!fromEnd && requested === undefined && !keep[n - 1]) {
      let previous = n - 2;
      for (;;) {
        while (previous >= 0 && !keep[previous]) previous -= 1;
        if (previous < 0 || fits(infos, pair(previous, n - 1))) { keep[n - 1] = true; break; }
        if (!dateStride || pinned[previous]) break;
        keep[previous] = false;
      }
    }
    if (!fromEnd) yieldToPins(keep);
    if (stay) yieldToPins(keep, stay);
    else if (!dateStride && !keep[0] && (requested?.[0] ?? true)) {
      // Periods at uneven distances keep no even step, so the first one prints where it fits. Months of 28 to 31 days are even.
      const gaps = centers.slice(1).map((x, i) => x - centers[i]!);
      if (gaps.length > 1 && maxOf(gaps) > UNEVEN_GAPS * minOf(gaps) && fits(infos, pair(0, keep.indexOf(true)))) keep[0] = true;
    }
    const shown = keep.filter(Boolean).length;
    if (stay && shown < ticks - 2) return undefined;
    if (fromEnd && typeClassCap() === 'XS' && requested === undefined && shown < 2) return undefined;
    // A thinned date row keeps a calm rhythm: the first round stride that fits
    // with at most DATE_ROW_LABELS names, every tenth year rather than every fifth.
    if (k > 1 && dateStride && requested !== undefined && shown > DATE_ROW_LABELS && candidates.some((next) => next > k)) return undefined;
    if (!fits(infos, keep) || (restartAtYears && !steady(keep, k))) return undefined;
    return plan(baseFont, infos, keep, 'stride', {
      stride: Math.max(1, k / each),
      warnings: [
        {
          code: 'category-stride',
          severity: 'info',
          message: k === 1 ? `category labels: showing ${shown} of ${ticks} — a name beside a year or the last one gives way, as both do not fit at ${baseFont.size}px`
            : `category labels: showing every ${nth(k / each)} of ${ticks} (${shown} drawn) — the row does not fit all at ${baseFont.size}px`,
          suggest: 'widen the canvas or aggregate the periods to show every label',
        },
      ],
    });
  };
  // One period beside the always-shown last label ("Nov" beside "8 Nov") gives way before the whole row thins.
  const nearlyAll = calendar && !fromEnd && minStride <= each;
  const nearly = nearlyAll ? attempt(1, false) : undefined;
  if (nearly) return nearly;
  for (const restartAtYears of !fromEnd && yearPins.some(Boolean) ? [true, false] : [false]) {
    for (const k of candidates) {
      const found = attempt(k, restartAtYears);
      if (!found) continue;
      // Where every second period fits, the others print beside them too, when all but the one beside the year ("Feb" beside "Jan 2026") and the one beside the last date do.
      if (nearlyAll && k === 2 * each) return attempt(1, false, labels.map((_, i) => pinned[i]! || ordinal(i) % k === 0)) ?? found;
      // A step that divides the row, so both ends sit on it, wins when it is
      // at most twice the smallest step that fits and still draws a middle name.
      if (!fromEnd && !dateStride && (requested === undefined || pinned[n - 1]) && !restartAtYears && (n - 1) % k !== 0) {
        for (const d of candidates.filter((d) => d > k && d <= 2 * k && 2 * d <= n - 1 && (n - 1) % d === 0).sort((a, b) => a - b)) {
          const both = attempt(d, false);
          if (both) return both;
        }
      }
      // Line family (stride from the latest period): a step
      // that also lands on the first period wins when it is at most twice the
      // smallest round step that fits and still draws a middle name, so the row
      // names both ends (line.bump: Q1'23 · Q4'23 · Q3'24 · Q2'25). The step
      // stays a round one for its labels; a quarter row may also step by three
      // quarters. A month row keeps its 3, 6 and 12 (no 5-month step).
      if (fromEnd && !dateStride && requested === undefined && (n - 1) % k !== 0) {
        const quarterRow = labels.every((l) => /\bQ[1-4]\b/.test(l.trim()));
        for (const d of [...new Set([...candidates, ...(quarterRow ? [3] : [])])].sort((a, b) => a - b)) {
          if (d === k || d > 2 * k || 2 * d > n - 1 || (n - 1) % d !== 0) continue;
          const both = attempt(d, false);
          if (both) return both;
        }
      }
      return found;
    }
  }
  let keep = labels.map((_, i) => pinned[i]! || ((i === 0 || i === n - 1) && (requested?.[i] ?? true)));
  const endsFit = fits(infos, keep);
  if ((fromEnd || calendar) && !(fromEnd && typeClassCap() === 'XS' && requested === undefined && endsFit)) return plan(baseFont, infos, labels.map((_, i) => i === n - 1 || pinned[i]!), 'stride', {
    stride: n,
    warnings: [{ code: 'category-stride', severity: 'warn', message: `category labels: only the latest of ${n} fits — the axis is too narrow for its periods`, suggest: 'widen the canvas or aggregate the periods' }],
  });
  // Where the two ends collide, the first period still names the row.
  if (!endsFit) keep = labels.map((_, i) => pinned[i]! || (i === 0 && (requested?.[i] ?? true)));
  return plan(baseFont, infos, keep, 'stride', {
    stride: n - 1,
    warnings: [
      {
        code: 'category-stride',
        severity: 'warn',
        message: `category labels: only the first${endsFit ? ' and last' : ''} of ${n} fit — the axis is too narrow for its periods`,
        suggest: 'widen the canvas or aggregate the periods',
      },
    ],
  });
}

/**
 * A prose row too narrow for every name draws every k-th name
 * from the first, the smallest k that fits, so the reader counts the
 * columns in one rhythm. A name a note points at is always drawn (pinned).
 * A priority name (an outlier, a highlight) is drawn where it fits beside the
 * pinned ones, and a routine name that crowds either yields. The last name
 * shows only when it falls on the step.
 */
function namesByFit(
  labels: readonly string[],
  infos: CategoryLabelInfo[],
  baseFont: FontSpec,
  requested: readonly boolean[] | undefined,
  pinned: readonly boolean[],
  priority: readonly number[] | undefined,
  fits: (infos: CategoryLabelInfo[], keep: readonly boolean[]) => boolean,
  plan: (font: FontSpec, infos: CategoryLabelInfo[], keep: boolean[], stepName: CategoryRowStep, extra?: Partial<Pick<CategoryRowPlan, 'stride' | 'rotation' | 'warnings'>>) => CategoryRowPlan,
  ownsItsRoom: (index: number, width: number, step?: number) => boolean = () => true,
): CategoryRowPlan {
  const n = labels.length;
  const eligible = (i: number, step = 1) => (requested?.[i] ?? true) && ownsItsRoom(i, infos[i]!.w, step);
  const pair = twoKept;
  // Anchors: every pinned name, then priority names, highest first, where they fit beside the anchors.
  const anchor = labels.map((_, i) => pinned[i]!);
  labels.map((_, i) => i).filter((i) => (priority?.[i] ?? 0) > 0 && !anchor[i] && eligible(i))
    .sort((a, b) => priority![b]! - priority![a]! || a - b)
    .forEach((i) => { anchor[i] = true; if (!fits(infos, anchor)) anchor[i] = false; });
  let keep = [...anchor];
  let stride = n;
  // k = n keeps the first name alone: a row too narrow for two still names where it starts.
  for (let k = 1; k <= n; k++) {
    const candidate = labels.map((_, i) => anchor[i]! || (i % k === 0 && eligible(i, k)));
    // A step that cannot seat its first name must still draw three names; two stray
    // names skip the leading column, and the first name alone reads better.
    if ((requested?.[0] ?? true) && !candidate[0] && candidate.filter(Boolean).length < 3) continue;
    // A routine name that crowds an anchor yields to it.
    candidate.forEach((kept, i) => {
      if (!kept || anchor[i]) return;
      if (labels.some((_, j) => anchor[j] && j !== i && !fits(infos, pair(Math.min(i, j), Math.max(i, j))))) candidate[i] = false;
    });
    if (candidate.some((kept, i) => kept && !anchor[i]) && fits(infos, candidate)) { keep = candidate; stride = k; break; }
  }
  // The message counts names only: a blank label has nothing to draw.
  const named = labels.map((label) => label.trim() !== '');
  const shownNames = keep.filter((kept, i) => kept && named[i]).length;
  return plan(baseFont, infos, keep, 'stride', {
    stride,
    warnings: [{
      code: 'category-stride',
      severity: 'warn',
      message: `category labels: ${shownNames} of ${named.filter(Boolean).length} names drawn, ${stride >= n ? 'only the first' : `every ${stride === 1 ? 'one' : nth(stride)} from the first`}${priority ? ' plus priority names' : ''} — the names do not fit horizontally and the row is too narrow to rotate them`,
      suggest: 'widen the canvas, use a horizontal chart, or pass priority so the names that matter are drawn first',
    }],
  });
}

/**
 * A category row sits under the axis, and where bars go below zero,
 * under the lowest bar and the value label that hangs under it. A name never
 * crosses to the other side of the axis, where a positive bar prints its
 * value. This is the height the plot gives up so that the lowest hanging
 * label fits between its bar and the row: nothing when the domain's headroom
 * under that bar already holds it. `lowest` is the lowest bar end that hangs
 * a label, in data units; `room` is the label's height plus its gap.
 */
export function hangingLabelReserve(plotH: number, domain: readonly [number, number], lowest: number | undefined, room: number): number {
  if (lowest === undefined || !(lowest < 0) || room <= 0) return 0;
  const [lo, hi] = domain;
  // The share of the plot under the lowest bar; the label overflows it by
  // room - share * height, and the reserve shrinks the height it is taken from.
  const share = hi > lo ? (lowest - lo) / (hi - lo) : 0;
  return Math.max(0, (room - share * plotH) / (1 - share));
}

/**
 * Top of that row for prose names: under the baseline, the lowest bar end
 * (`lowestEnd`) and the label hanging from the lowest bar that hangs one
 * (`hangingEnd`, `room` as above). With no bar below zero it is the baseline.
 */
export function categoryRowTop(y: (value: number) => number, lowestEnd: number, hangingEnd: number | undefined, room: number): number {
  return Math.max(y(Math.min(0, lowestEnd)), hangingEnd === undefined || !(hangingEnd < 0) ? -Infinity : y(hangingEnd) + room);
}

// Sizing passes in one layout can reuse a row plan for the same input and measurer.
let rowPlans: Map<TextMeasurer, Map<string, CategoryRowPlan>> | undefined;
// A wide row can still be too narrow for an upright name at every font. Its
// rotated text then depends on the length cap, while the anchors use this pass's centres.
interface FitRotation {
  plan(cap: number): CategoryRowPlan;
  dimensions(cap: number, centers: readonly number[], plotWidth: number): { height: number; inset: number } | undefined;
}
interface RotatedRowMeasures {
  fit?: FitRotation;
  minSlot: number;
  minEndSlot: number;
  maxLineHeight: number;
  fonts: readonly FontSpec[];
  plans: Map<number, CategoryRowPlan>;
}
let rotatedRows: Map<TextMeasurer, Map<string, RotatedRowMeasures | null>> | undefined;

function prepareRotatedRow(input: CategoryRowInput): RotatedRowMeasures | null {
  const { labels, fonts, measure } = input;
  if (!input.stepToFloor
    || input.rotate === false || input.rotate90 || input.ordered || input.strideFromEnd || input.edgeAnchored || input.range
    || input.calendar || input.dateStride || input.periods || calendarMonths(input.dates ?? []) || calendarLike(labels) || numberedSequence(labels) || shortMonthNames(labels)
    || input.keep || input.under || input.widths || input.suffixes?.some(Boolean) || labels.length < 3
    || (input.padding ?? 6) < 0 || (input.gap ?? 4) < 0
    || !labels.every(label => /^[\p{L}\p{N},:;!?%&'’()+]+(?: [\p{L}\p{N},:;!?%&'’()+]+)*$/u.test(label))) return null;
  const axisFloor = targetFloorsPx(input.target ?? DEFAULT_TARGET, input.textScale).axis;
  const ladder = fonts.filter((font, i) => !i || font.size >= axisFloor);
  const floor = { ...ladder[0]!, size: axisFloor };
  const possible = [...ladder, floor];
  if (possible.some(f => !(f.size > 0 && f.size <= Number.MAX_SAFE_INTEGER
    && (f.letterSpacing ?? 0) >= 0 && (f.letterSpacing ?? 0) <= Number.MAX_SAFE_INTEGER))) return null;
  // The ordinary wrap requires each word to fit. The later spread attempt
  // still needs its first and last names to fit their own slots in two lines.
  const words = labels.map(s => s.split(' '));
  const slot = Math.max(input.step, 1);
  const minSlot = Math.min(...possible.map(font => {
    let bound = 0;
    for (const [i, label] of labels.entries()) {
      const fullWidth = measure(label, font).width;
      if (fullWidth <= bound) continue;
      for (const word of words[i]!) {
        bound = Math.max(bound, Math.min(fullWidth, measure(word, font).width));
        // One word wider than the slot rules out upright wrapping at this font.
        // A future wider slot must still satisfy the measured bound below.
        if (bound > slot) return bound;
      }
    }
    return bound;
  }));
  const minEndSlot = Math.min(...possible.map(f => Math.max(twoLineWidth(labels[0]!, f, measure, true),
    twoLineWidth(labels.at(-1)!, f, measure, true))));
  return { minSlot, minEndSlot, fonts: ladder, maxLineHeight: maxOf(ladder.map(f => f.size * (f.lineHeight ?? 1.2))), plans: new Map() };
}

function rotationCap(input: CategoryRowInput, row: RotatedRowMeasures): number | undefined {
  const { centers, step, fonts } = input;
  const n = centers.length;
  if (step * SIN45 < row.maxLineHeight + 2 || !(Math.max(step, 1) < row.minSlot)) return;
  const left = centers[0]!, right = centers[n - 1]!;
  const endSlot = Math.max(step, 2 * (left - (left - step / 2)), 2 * ((right + step / 2) - right));
  if (!(endSlot + 1e-6 < row.minEndSlot)) return;
  const cap = input.maxRotatedWidth ?? rotatedWidthCap(input.plotHeight, n * step, fonts[0]!);
  if (input.maxRotatedWidth === undefined) {
    // A short left gutter can cap individual names. Share only when every name
    // has the full cap at every possible font and keep the per-name rule elsewhere.
    const spare = n * step - (n * (row.maxLineHeight + 2)) / SIN45 - n;
    if (Math.floor((spare + minOf(centers) - 4) / SIN45 - row.maxLineHeight) < cap) return;
  }
  return cap;
}

function positionRotatedRow(input: CategoryRowInput, row: CategoryRowPlan): CategoryRowPlan {
  const { centers, step } = input;
  const x0 = centers[0]! - step / 2, x1 = centers.at(-1)! + step / 2;
  const anchor = (i: number, width: number) => centeredNameX(centers[i]!, width, x0, x1);
  return { ...row, anchor, x: i => anchor(i, row.infos[i]!.w), warnings: [rotationWarning(centers.length, step), ...row.warnings.slice(1)] };
}

function centeredNameX(center: number, width: number, left: number, right: number): number {
  return Math.max(left, Math.min(center - width / 2, right - width));
}

/**
 * A line's default daily axis switches to months past four weeks. Every
 * stride from the latest date keeps that date and the date one stride back.
 * When those two labels collide at every eligible font and stride, the day
 * plan can only select a larger stride. The caller checks the actual dates.
 */
export function needsMonthTicks(input: CategoryRowInput, limit: number): boolean {
  const { labels, centers, calendar, fonts, secondary, measure } = input;
  const last = labels.length - 1;
  if (last < limit || (measure !== defaultMeasurer && measure !== measureText)
    || !calendar || calendar.length !== labels.length || input.keep || input.dateStride
    || !input.strideFromEnd || input.widths || input.under || input.pinned || input.suffixes?.some(Boolean)) return false;
  // A complete day row has no sparse-name or short-month alternative, and
  // already names its years below the dates.
  if (!calendar.every((day, i) => day?.unit === 'day' && day.yearRow && !day.yearShown && !day.monthRow && /\d/.test(labels[i]!))) return false;
  const rowStart = centers[0]! - input.step / 2;
  const rowEnd = centers[last]! + input.step / 2;
  const anchor = (i: number, width: number) => input.edgeAnchored
    ? tickLabelX(centers[i]!, width, i, labels.length, true)
    : centeredNameX(centers[i]!, width, rowStart, rowEnd);
  const candidates = secondary && secondary.size < fonts[0]!.size
    ? [{ ...secondary, size: fonts[0]!.size }, ...fonts] : fonts;
  for (const font of candidates) {
    const lastX = anchor(last, Math.max(measure(labels[last]!, font).width, 1));
    for (let stride = 1; stride <= limit; stride++) {
      const i = last - stride;
      const width = Math.max(measure(labels[i]!, font).width, 1);
      if (!(anchor(i, width) + width + Math.min(input.gap ?? 4, 4) > lastX)) return false;
    }
  }
  return true;
}

function rotationWarning(n: number, step: number): LintWarning {
  return {
    code: 'category-labels-rotated',
    severity: 'info',
    message: `category labels rotated 45°: ${n} names do not fit horizontally on up to 3 lines at ${Math.round(step)}px per category`,
    suggest: 'a horizontal chart (bar, or variant: "horizontal" on waterfall) keeps names upright',
  };
}

// The outer text scope opens the maps once. Nested layouts share them.
layoutText.withCategoryRows = run => {
  rowPlans = new Map();
  rotatedRows = new Map();
  try { return run(); } finally { rowPlans = undefined; rotatedRows = undefined; }
};
/** The number of cached row plans (0 outside a render). */
export const cachedCategoryRowPlans = (): number => [...rowPlans?.values() ?? []].reduce((sum, plans) => sum + plans.size, 0);
function rotatedShapeKey(input: CategoryRowInput): string {
  return JSON.stringify({ ...input, measure: undefined, centers: undefined, step: undefined, plotHeight: undefined, typeClass: typeClassCap() });
}

/** Re-evaluate a measured uniform 45-degree row at new centres and height, without drawing it. */
export function measuredRotatedNames(input: CategoryRowInput) {
  const key = rotatedShapeKey(input);
  const row = rotatedRows?.get(input.measure)?.get(key);
  if (!row?.fit || input.cutMarkFrom !== undefined) return;
  const fit = row.fit;
  return (centers: readonly number[], step: number, plotHeight: number, plotWidth: number) => {
    const cap = rotationCap({ ...input, centers, step, plotHeight }, row);
    if (cap !== undefined) return fit.dimensions(cap, centers, plotWidth);
  };
}

/** Numeric height and left inset of a plain fallback row, before any names are laid out. */
export function openingRotatedNames(input: CategoryRowInput): ReturnType<typeof measuredRotatedNames> {
  if (!input.everyName || input.cutMarkFrom !== undefined || input.pinned || input.priority || !input.fonts.length
    || input.measure !== defaultMeasurer && input.measure !== measureText && !hasCompleteTableWidths(input.measure)
    || isDateNumericTickSequence(input.labels)) return;
  const row = prepareRotatedRow(input);
  if (!row) return;
  // The first font at which every full name fits the cap wins. A single wider name
  // disqualifies that font, so keep only the widths that the search actually reads.
  const widths = row.fonts.map((): number[] => []);
  const widthAt = (f: number, i: number) => widths[f]![i] ??= Math.max(input.measure(input.labels[i]!, row.fonts[f]!).width, 1);
  return (centers, step, plotHeight, plotWidth) => {
    if (centers.length !== input.labels.length) return;
    const cap = rotationCap({ ...input, centers, step, plotHeight }, row);
    if (cap === undefined) return;
    const fits = row.fonts.findIndex((_, f) => input.labels.every((__, i) => widthAt(f, i) <= cap));
    const f = fits < 0 ? 0 : fits;
    const font = row.fonts[f]!;
    return rotatedDimensions(cap, centers, plotWidth, font, i => widthAt(f, i));
  };
}

/** Uniformly capped names own their full cap even when their last printed glyph is narrower. */
function rotatedDimensions(cap: number, centers: readonly number[], plotWidth: number, font: FontSpec, widthAt: (i: number) => number) {
  const lineH = font.size * (font.lineHeight ?? 1.2);
  const left = minOf(centers);
  let widest = 1;
  let overhang = 0;
  for (let i = 0; i < centers.length; i++) {
    const width = Math.min(widthAt(i), cap);
    widest = Math.max(widest, width);
    overhang = Math.max(overhang, 4 - (centers[i]! - (width + lineH) * SIN45));
    // Nothing can reach farther left or fill more height than a capped name at the leftmost seat.
    if (width === cap && centers[i] === left) break;
  }
  return { height: widest * SIN45 + lineH * SIN45, inset: Math.min(Math.ceil(overhang), Math.max(0, Math.floor(plotWidth - MIN_PLOT_WIDTH))) };
}

export function planCategoryRow(input: CategoryRowInput, cache = true): CategoryRowPlan {
  if (!rowPlans || !cache) { const cascade = planCategoryRowCascade(input); return spreadUpright(input, cascade) ?? cascade; }
  let plans = rowPlans.get(input.measure);
  if (!plans) rowPlans.set(input.measure, plans = new Map());
  // Only a turned row reads the height of the plot, so an upright one holds at every height.
  const anyHeight = JSON.stringify({ ...input, measure: undefined, plotHeight: undefined, typeClass: typeClassCap() });
  let key = `${input.plotHeight}:${anyHeight}`;
  let plan = plans.get(anyHeight) ?? plans.get(key);
  if (!plan) {
    let shapes: Map<string, RotatedRowMeasures | null> | undefined;
    let shapeKey: string | undefined;
    let row: RotatedRowMeasures | null | undefined;
    if (input.everyName && rotatedRows && (input.measure === defaultMeasurer || input.measure === measureText || hasCompleteTableWidths(input.measure))) {
      shapes = rotatedRows.get(input.measure);
      if (!shapes) rotatedRows.set(input.measure, shapes = new Map());
      shapeKey = rotatedShapeKey(input);
      row = shapes.get(shapeKey);
    }
    const cap = row ? rotationCap(input, row) : undefined;
    if (row?.fit && cap !== undefined) {
      let names = row.plans.get(cap);
      if (!names) row.plans.set(cap, names = row.fit.plan(cap));
      plan = positionRotatedRow(input, names);
    } else {
      let fit: FitRotation | undefined;
      const remember = shapes && row !== null && !row?.fit ? (f: FitRotation) => { fit = f; } : undefined;
      const cascade = planCategoryRowCascade(input, remember);
      plan = spreadUpright(input, cascade) ?? cascade;
      if (cascade.rotation === 0) key = anyHeight;
      if (shapes && shapeKey && row === undefined && plan.rotation === 45) {
        row = plan.typeRole === 'axis' && plan.keep.every(Boolean) ? prepareRotatedRow(input) : null;
        shapes.set(shapeKey, row);
      }
      if (row && fit && plan.rotation === 45) {
        const measuredCap = cap ?? rotationCap(input, row);
        if (measuredCap !== undefined) {
          row.fit = fit;
          row.plans.set(measuredCap, plan);
        }
      }
    }
    plans.set(key, plan);
  }
  // Callers append to the lint list; each gets its own.
  return { ...plan, warnings: [...plan.warnings], cutNotes: [...plan.cutNotes] };
}

/**
 * A one-word name wider than its column ("Volume" at 320 px) would turn the
 * whole row 45°. So a prose row first tries its names upright, each free to use the room up to its
 * neighbours' centres (the row's spread step keeps every name over its own bar and
 * clear of the next names). It keeps that row only when it draws as many names as
 * the rotated row, every one whole on one line. Rows with their own per-category
 * widths (mekko) keep the cascade's answer.
 */
function spreadUpright(input: CategoryRowInput, plan: CategoryRowPlan): CategoryRowPlan | undefined {
  const n = input.labels.length;
  if (plan.rotation === 0 || plan.dateNumeric || input.widths || n < 3 || input.spreadBeforeRotate === false
) return undefined;
  const { centers, step } = input;
  const [x0, x1] = input.range ?? [centers[0]! - step / 2, centers[n - 1]! + step / 2];
  const font = input.fonts[0]!;
  // An end name may use its own width, but never past the plot's edge.
  const endRoom = (i: number) => Math.max(step, Math.min(input.measure(input.labels[i]!, font).width,
    2 * (i === 0 ? centers[0]! - x0 : x1 - centers[n - 1]!)));
  let trySingleLine = true;
  // A spread row keeps at least as many names as the rotated row. If the
  // narrowest two-line form of every name together already exceeds the row,
  // neither of the upright attempts below can keep them all.
  if (plan.rotation === 45 && plan.typeRole === 'axis' && plan.keep.every(Boolean)
    && !input.edgeAnchored && !input.ordered && !input.strideFromEnd && !input.dateStride && !input.calendar
    && !calendarMonths(input.dates ?? []) && !numberedSequence(input.labels) && !shortMonthNames(input.labels)
    && (input.gap ?? 4) >= 0 && input.labels.every(label => /^\S+(?: \S+)*$/u.test(label))
    && (input.measure === defaultMeasurer || input.measure === measureText || hasCompleteTableWidths(input.measure))) {
    const first = endRoom(0), last = endRoom(n - 1);
    const room = centers[n - 1]! + last / 2 - (centers[0]! - first / 2);
    // The wider slots below are for interior names. Upright prose must still
    // fit each end name inside its own slot, even after stepping down the font.
    const fixedEnds = (input.padding ?? 6) >= 0 && !input.periods && !calendarLike(input.labels);
    const atEnds = (f: FontSpec, lines: 1 | 2): boolean => {
      if (!fixedEnds || f.size <= 0 || (f.letterSpacing ?? 0) < 0) return true;
      const width = (name: string) => lines === 1 ? input.measure(name, f).width : twoLineWidth(name, f, input.measure, true);
      return width(input.labels[0]!) <= Math.max(1, first) + 1e-6 && width(input.labels[n - 1]!) <= Math.max(1, last) + 1e-6;
    };
    const couldFit = (f: FontSpec) => {
      if (f.size <= 0 || (f.letterSpacing ?? 0) < 0) return true;
      if (!atEnds(f, 2)) return false;
      let required = 0;
      for (const label of input.labels) {
        required += twoLineWidth(label, f, input.measure, true);
        if (required > room + 1e-6) return false;
      }
      return true;
    };
    const floor = targetFloorsPx(input.target ?? DEFAULT_TARGET, input.textScale).axis;
    const someFont = (fits: (f: FontSpec) => boolean) => input.fonts.some((f, i) => (i === 0 || f.size >= floor) && fits(f))
      || (input.stepToFloor === true && fits({ ...font, size: floor }));
    if (!someFont(couldFit)) return undefined;
    trySingleLine = someFont(f => atEnds(f, 1));
  }
  const drawn = (p: CategoryRowPlan) => p.keep.filter(Boolean).length;
  const whole = (p: CategoryRowPlan, lines: number) => p.rotation === 0 && drawn(p) >= drawn(plan)
    && p.infos.every((info, i) => !p.keep[i] || (!info.truncated && info.lines.length <= lines));
  if (trySingleLine) {
    const upright = planCategoryRowCascade({ ...input, widths: input.labels.map((_, i) => (i === 0 || i === n - 1 ? endRoom(i) : 2 * step - 8)) });
    if (whole(upright, 1)) return upright;
  }
  // A name of several words wraps at its spaces onto two lines ("New / items")
  // before the row turns 45° (pvm at 320 px). Each slot
  // is the pitch, or the name's widest word where that is wider, so the wrap
  // happens; the spread step then moves the names apart, each over its own bar.
  const font0 = input.fonts[0]!;
  const widestWord = (label: string) => Math.max(0, ...label.split(/\s+/).filter(Boolean).map((word) => input.measure(word, font0).width));
  const wrapped = planCategoryRowCascade({ ...input, widths: input.labels.map((label, i) => (i === 0 || i === n - 1 ? endRoom(i) : Math.max(step, Math.ceil(widestWord(label)) + 1))) });
  return whole(wrapped, PROSE_TICK_MAX_LINES) ? wrapped : undefined;
}

function planCategoryRowCascade(input: CategoryRowInput, remember?: (fit: FitRotation) => void): CategoryRowPlan {
  // All row attempts share exact text measurements, including words and cut prefixes.
  const measured = new Map<FontSpec, Map<string, TextSize>>();
  const sourceMeasure = input.measure;
  const measure: TextMeasurer = (text, font) => {
    let texts = measured.get(font);
    if (!texts) measured.set(font, texts = new Map());
    let size = texts.get(text);
    if (!size) {
      const { width, height, ascent } = sourceMeasure(text, font);
      texts.set(text, size = { width, height, ascent });
    }
    return size;
  };
  input = withCalendarRule({ ...input, measure });
  let plan = planRow(input, sourceMeasure, remember);
  // Longer weekday labels cannot fit where the shorter date labels already need thinning.
  const weekdays = plan.step === 'fit' && input.calendar?.length === input.labels.length
    && input.calendar.every((info, i) => info?.weekday?.endsWith(` ${input.labels[i]}`)) ? input.calendar.map(info => info!.weekday!) : undefined;
  const withWeekdays = weekdays && planRow({ ...input, labels: weekdays }, sourceMeasure);
  if (withWeekdays?.step === 'fit') return withWeekdays;
  if (input.strideFromEnd && input.calendar && !plan.yearRow) {
    const drawnYears = new Set(input.calendar.flatMap((info, i) => info && plan.keep[i] ? [info.year] : []));
    const namedYears = new Set(input.calendar.flatMap((info, i) => info && plan.keep[i] && (info.yearShown || input.labels[i]!.includes(String(info.year))) ? [info.year] : []));
    if ([...drawnYears].some(year => !namedYears.has(year))) {
      // A calendar year stays visible without pinning an off-step date.
      input = { ...input,
        labels: input.labels.map((label, i) => input.calendar![i]?.yearShown ? label.replace(new RegExp(` ${input.calendar![i]!.year}$`), '') : label),
        calendar: input.calendar.map(info => info ? { ...info, yearShown: false, yearRow: true } : info),
      };
      plan = planRow(input, sourceMeasure);
    }
  }
  const short = plan.step === 'fit' ? undefined : shortMonthNames(input.labels);
  if (!short) return plan;
  const shortPlan = planRow({ ...input, labels: short }, sourceMeasure);
  return { ...shortPlan, infos: shortPlan.infos.map((info, i) => ({ ...info, title: info.title ?? input.labels[i]! })) };
}

/**
 * One tick rule for every chart type. Rows of months or
 * quarters take calendar-aligned ticks plus the latest period; rows of days or
 * weeks count equal steps back from the latest period. Rows without dates, and
 * rows that already carry a caller's own interval, keep their rule.
 */
function withCalendarRule(input: CategoryRowInput): CategoryRowInput {
  if (input.dateStride || !input.dates) return input;
  const calendar = calendarMonths(input.dates);
  if (!calendar) return input;
  if (!calendar.months) {
    return calendar.unit === 'day' || calendar.unit === 'week' ? { ...input, strideFromEnd: true } : input;
  }
  // Calendar-aligned steps in months: a tick sits on a month whose index is a multiple of the step (3: Jan, Apr, Jul, Oct).
  // These are the round steps; a row of quarters starts at 6.
  const quarters = calendar.unit === 'quarter';
  return { ...input, dateStride: { ordinals: calendar.months, strides: quarters ? [6, 12, 24, 36] : [3, 6, 12, 24, 36], calendar: true, perStep: quarters ? 3 : 1 } };
}

/** Each language's lowercase full month names, by their first index. */
const lowerMonths = new Map<readonly string[], Map<string, number>>();

/** Full month names of one language as that language's short names; undefined for any other row. */
function shortMonthNames(labels: readonly string[]): string[] | undefined {
  if (labels.length < 2) return undefined;
  const lower = labels.map((label) => label.trim().toLowerCase());
  for (const language of DATE_NAME_LANGUAGES) {
    const { months, monthsShort } = dateNames(language);
    let byName = lowerMonths.get(months);
    if (!byName) {
      byName = new Map();
      months.forEach((month, i) => { if (!byName!.has(month.toLowerCase())) byName!.set(month.toLowerCase(), i); });
      lowerMonths.set(months, byName);
    }
    const index: number[] = [];
    for (const label of lower) {
      const i = byName.get(label);
      if (i === undefined) break;
      index.push(i);
    }
    if (index.length === lower.length && index.some((i) => monthsShort[i] !== months[i])) return index.map((i) => monthsShort[i]!);
  }
  return undefined;
}

/** Lines an upright name may take at the floor size. */
const PROSE_FLOOR_LINES = 3;

function planRow(input: CategoryRowInput, sourceMeasure: TextMeasurer, remember?: (fit: FitRotation) => void): CategoryRowPlan {
  const { labels, centers, step, measure } = input;
  const n = labels.length;
  const dateNumeric = !input.stackNames && ((input.calendar?.length === n && input.calendar.every(Boolean)) || isDateNumericTickSequence(labels));
  const periodRow = dateNumeric || input.periods === true || calendarLike(labels);
  // A period row keeps the muted secondary role but prints at the label step. A narrow card keeps the ink: its names are 12 px and its secondary text 11 px.
  const secondary = periodRow && typeClassCap() !== 'XS' && input.secondary !== undefined && input.secondary.size < input.fonts[0]!.size ? { ...input.secondary, size: input.fonts[0]!.size } : undefined;
  const ladder = secondary ? [secondary, ...input.fonts.filter(font => font.size < secondary.size)] : input.fonts;
  const axisFloor = targetFloorsPx(input.target ?? DEFAULT_TARGET, input.textScale)[secondary ? 'secondary' : 'axis'];
  const fonts = ladder.filter((font, index) => index === 0 || font.size >= axisFloor);
  // A row of names (not periods or an ordered sequence) may step down to the reader floor before it rotates.
  const smallest = fonts.at(-1)!;
  const nameRow = input.stepToFloor === true && !periodRow && !(input.ordered || input.strideFromEnd || numberedSequence(labels));
  const floorFont: FontSpec = { ...fonts[0]!, size: axisFloor };
  // The floor step is worth its planning cost only where every name can wrap on three lines at that size
  // and no word (or hyphen part) is wider than its slot; else the row rotates as it did.
  const floorHolds = () => labels.every((label, i) => {
    const suffix = input.suffixes?.[i] ?? '';
    const slot = (input.widths?.[i] ?? step) - (suffix ? measure(suffix, floorFont).width : 0);
    if (/[\n\u200d\u{E0020}-\u{E007F}]/u.test(label)) return true;
    const parts = label.split(/[^\S\u00a0\u202f]+/).filter(Boolean).flatMap(word => word.split(/(?<=-)(?=[^-])/));
    return measure(label, floorFont).width <= PROSE_FLOOR_LINES * slot && parts.every(part => measure(part, floorFont).width <= slot);
  });
  const stepsToFloor = nameRow && smallest.size > axisFloor + 0.01 && floorHolds();
  if (stepsToFloor) fonts.push(floorFont);
  // The floor step serves upright names only: a rotated row keeps the ladder it had.
  const rotateFonts = stepsToFloor ? fonts.slice(0, -1) : fonts;
  // 4 px between neighbouring names; the row thins only where names collide.
  const gap = input.gap ?? 4;
  const padding = input.padding ?? 6;
  const allowRotate = input.rotate ?? true;
  const orderedProse = !input.stackNames && (input.ordered || input.strideFromEnd || numberedSequence(labels)) && !dateNumeric;
  const baseFont = fonts[0]!;
  const bundled = sourceMeasure === defaultMeasurer || sourceMeasure === measureText;
  // A space-separated name with nonnegative advances cannot fit whole if a word exceeds its slot.
  // Keep the complete wrap for injected metrics when a label can join clusters or split inside a word.
  const tableWords = hasCompleteTableWidths(sourceMeasure) && labels.every(label => !/[^\p{L}\p{N} ,:;!?%&'’()+]/u.test(label));
  const growingWidths = (font: FontSpec) => (bundled || (tableWords && font.size <= Number.MAX_SAFE_INTEGER
    && (font.letterSpacing ?? 0) <= Number.MAX_SAFE_INTEGER)) && font.size > 0 && (font.letterSpacing ?? 0) >= 0;

  const maxRotatedWidth = input.maxRotatedWidth ?? rotatedWidthCap(input.plotHeight, n * step, baseFont);
  const widthAt = (i: number): number => input.widths?.[i] ?? step;
  const suffixAt = (i: number): string => input.suffixes?.[i] ?? '';
  /** The lines of a cut name; where its visible start also starts another name, the cut moves to the middle and the end that differs stays. */
  const cutApart = (i: number, lines: string[], font: FontSpec, width: number): string[] => {
    const last = distinctCut(labels[i]!, lines, labels, font, width, measure);
    return last === undefined ? lines : [...lines.slice(0, -1), last];
  };
  /** The mark goes on the last line after the fit, so no cut can eat it. */
  const withSuffix = (info: CategoryLabelInfo, i: number, font: FontSpec): CategoryLabelInfo => {
    const suffix = suffixAt(i);
    if (!suffix) return info;
    const lines = [...info.lines];
    lines[lines.length - 1] = `${lines[lines.length - 1] ?? ''}${suffix}`;
    return { ...info, lines, w: info.w + measure(suffix, font).width };
  };
  const measuredRows = new Map<FontSpec, Map<string, CategoryLabelInfo[]>>();
  const measureAll = (font: FontSpec, maxLines: number, preserveBreaks = false, pad = padding): CategoryLabelInfo[] => {
    let rows = measuredRows.get(font);
    if (!rows) measuredRows.set(font, rows = new Map());
    const key = maxLines <= 1 ? `1:${preserveBreaks}` : `${maxLines}:${pad}`;
    const cached = rows.get(key);
    if (cached) return cached;
    const dateWidths = dateNumeric && bundled && !preserveBreaks ? new Map<string, number>() : undefined;
    const lineH = font.size * (font.lineHeight ?? 1.2);
    const infos = labels.map((label, i) => {
      // A one-line date without a reference mark has the same dimensions at
      // every occurrence. Keep its own lines array for callers of the plan.
      if (dateWidths && !suffixAt(i)) {
        let w = dateWidths.get(label);
        if (w === undefined) dateWidths.set(label, w = Math.max(measure(label, font).width, 1));
        return { lines: [label], w, h: lineH, truncated: false };
      }
      const reserve = suffixAt(i) ? measure(suffixAt(i), font).width : 0;
      if (dateNumeric || maxLines <= 1) {
        // An ordered horizontal row measures each authored line before thinning.
        const lines = preserveBreaks ? label.split('\n') : [label];
        return withSuffix({
          lines,
          w: Math.max(...lines.map(line => measure(line, font).width), 1),
          h: lines.length * font.size * (font.lineHeight ?? 1.2),
          truncated: false,
        }, i, font);
      }
      const width = Math.max(widthAt(i) - pad - reserve, 1);
      const single = !growingWidths(font) || /[\n\u200d\u{E0020}-\u{E007F}]/u.test(label) ? undefined : label.split(/[^\S\u00a0\u202f]+/).filter(Boolean).join(' ');
      if (single !== undefined && measure(single, font).width <= width) {
        return withSuffix({ lines: [single], w: Math.max(measure(single, font).width, 1), h: font.size * (font.lineHeight ?? 1.2), truncated: false }, i, font);
      }
      // A break after a hyphen is tried only where the name could fit in its lines at all.
      const hyphenRetry = nameRow && /[-_/.]/.test(label) && measure(label, font).width <= maxLines * width;
      const wrap = fitText(label, font, width, maxLines, measure, hyphenRetry ? { hyphenRetry: true } : {});
      const lines = wrap.lines.length ? wrap.lines : [''];
      return withSuffix({
        lines,
        w: Math.max(...lines.map((l) => measure(l, font).width), 1),
        h: lines.length * font.size * (font.lineHeight ?? 1.2),
        truncated: wrap.title !== undefined,
        ...(wrap.title !== undefined ? { title: wrap.title } : {}),
      }, i, font);
    });
    rows.set(key, infos);
    return infos;
  };

  // A label centres on its category. Points on the plot edges
  // anchor their labels inward; a centred label never leaves the
  // outer edges of the first and last band, so it cannot reach into a
  // value-axis column beside the plot, which the inward anchoring of date
  // and number rows guards against.
  const rowStart = n > 0 ? centers[0]! - widthAt(0) / 2 : 0;
  const rowEnd = n > 0 ? centers[n - 1]! + widthAt(n - 1) / 2 : 0;
  /** Left edges of names moved apart inside the row (gap repair); undefined when names centre. */
  let spreadX: number[] | undefined;
  const anchor = (i: number, w: number): number => spreadX?.[i] !== undefined ? spreadX[i]!
    : input.edgeAnchored === true
    ? tickLabelX(centers[i]!, w, i, n, true)
    : centeredNameX(centers[i]!, w, rowStart, rowEnd);
  const xOf = (infos: CategoryLabelInfo[]) => (i: number): number => anchor(i, infos[i]!.w);
  /** A name stays between the centres of the names `step` places away, its drawn neighbours on a thinned row. */
  const ownsItsRoom = (i: number, w: number, step = 1): boolean => {
    const x = anchor(i, w);
    return (i - step < 0 || x >= centers[i - step]!) && (i + step > n - 1 || x + w <= centers[i + step]!);
  };

  const fits = (infos: CategoryLabelInfo[], keep: readonly boolean[], minGap = gap, place = anchor): boolean => {
    const x = (i: number) => place(i, infos[i]!.w);
    const two = (keep as PairKeep).pair;
    if (two) {
      const [a, b] = two;
      return !(x(a) + infos[a]!.w + (pinned[a] && pinned[b] ? Math.min(minGap, 4) : minGap) > x(b));
    }
    let previous: number | undefined;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      // Two pinned labels both stay, so they keep 4 px between them.
      const need = previous !== undefined && pinned[previous] && pinned[i] ? Math.min(minGap, 4) : minGap;
      if (previous !== undefined && x(previous) + infos[previous]!.w + need > x(i)) return false;
      previous = i;
    }
    return true;
  };

  const requested = input.keep;
  // A category that carries a reference mark is drawn whatever the tick
  // filter asked for: it is what the reader follows the note back to.
  const calendarRule = input.dateStride?.calendar === true;
  const yearPins = labels.map((_, i) => !input.strideFromEnd && !calendarRule && input.calendar?.[i]?.yearShown === true);
  // Consecutive categories of one year (one month under days) share a period-row label.
  const yearSpans: { year: number; month?: string; from: number; to: number }[] = [];
  input.calendar?.forEach((info, i) => {
    if (!info?.yearRow && !info?.monthRow) return;
    const last = yearSpans.at(-1);
    if (last && last.year === info.year && last.month === info.monthRow && last.to === i - 1) last.to = i;
    else yearSpans.push({ year: info.year, ...(info.monthRow ? { month: info.monthRow } : {}), from: i, to: i });
  });
  // A calendar row always names its latest period; the aligned tick before it yields if the two collide.
  const underAt = (i: number): string => input.under?.[i] ?? '';
  const pinned = labels.map((_, i) => {
    if (underAt(i) !== '' || (input.pinned?.[i] === true && requested?.[i] !== false)) return true;
    if (calendarRule) return i === n - 1 || suffixAt(i) !== '';
    if (input.strideFromEnd) return i === n - 1;
    return suffixAt(i) !== '' || yearPins[i]!;
  });
  const all = labels.map((_, i) => pinned[i]! || (requested?.[i] ?? true));
  /**
   * The months under a row of day numbers: each starts where its first day's
   * name starts. Where two would touch, the earlier one drops, so the latest
   * month always prints; the first month printed and each change of year carry the year.
   */
  const monthRow = (xAt: (i: number) => number, font: FontSpec, lineH: number) => {
    const kept: { span: typeof yearSpans[number]; x: number }[] = [];
    for (let s = yearSpans.length - 1; s >= 0; s--) {
      const span = yearSpans[s]!;
      // Measured with the year, so a month that gains it later still fits.
      const w = measure(`${span.month} ${span.year}`, font).width;
      const x = Math.max(rowStart, Math.min(xAt(span.from), rowEnd - w));
      if (kept.length > 0 && x + w + 2 * gap > kept[0]!.x) continue;
      kept.unshift({ span, x });
    }
    return kept.map(({ span, x }, k) => {
      const text = k === 0 || kept[k - 1]!.span.year !== span.year ? `${span.month} ${span.year}` : span.month!;
      return { id: `category-month:${span.year}-${span.month}`, text, x, w: measure(text, font).width, h: lineH };
    });
  };
  const plan = (
    font: FontSpec,
    infos: CategoryLabelInfo[],
    keep: boolean[],
    stepName: CategoryRowStep,
    extra: Partial<Pick<CategoryRowPlan, 'stride' | 'rotation' | 'warnings' | 'cutNotes'>> = {},
    under = input.under,
  ): CategoryRowPlan => {
    const rotation = extra.rotation ?? 0;
    if (input.shared?.keep.length === n) {
      keep = input.shared.keep.map((kept, i) => kept || (keep[i]! && (suffixAt(i) !== '' || Boolean(under?.[i]) || input.pinned?.[i] === true)));
      if (rotation === 0) stepName = 'stride';
      extra = { ...extra, warnings: [...(extra.warnings ?? []).filter(warning => warning.code !== 'category-stride'), ...input.shared.warnings] };
    }
    // A rotated name has room along its slant, so its `under` words follow it there.
    if (rotation !== 0 && input.under?.some(Boolean)) {
      infos = infos.map((info, i) => {
        const words = underAt(i);
        if (!words || !keep[i]) return info;
        const lines = [...info.lines];
        lines[lines.length - 1] = `${lines[lines.length - 1] ?? ''} ${words}`;
        return { ...info, lines, w: info.w + measure(` ${words}`, font).width };
      });
    }
    const drawn = infos.filter((_, i) => keep[i]);
    const maxLines = rotation ? 1 : Math.max(1, maxOf(drawn.map((info) => info.lines.length)));
    const lineH = font.size * (font.lineHeight ?? 1.2);
    const labelsHeight = categoryTextHeight(rotation, rotation ? maxOf(drawn.map(info => info.w)) : 0, lineH, maxLines);
    // An upright `under` line centres under its name, inside the row's ends.
    const xAt = xOf(infos);
    const hasMonths = yearSpans.some(span => span.month);
    let years = hasMonths ? monthRow(xAt, font, lineH) : yearSpans.map(({ year, from, to }) => {
      const w = measure(String(year), font).width;
      return { id: `category-year:${year}`, text: String(year), w, h: lineH, x: Math.max(rowStart, Math.min((centers[from]! + centers[to]!) / 2 - w / 2, rowEnd - w)) };
    });
    if (!hasMonths && input.calendar?.[yearSpans[0]?.from ?? -1]?.unit === 'day'
      && years.some((year, i) => i > 0 && years[i - 1]!.x + years[i - 1]!.w + gap > year.x)) {
      // Crowded years follow the surviving day ticks, rather than displacing their years in the solver.
      const keptYears = new Set(input.calendar.flatMap((info, i) => info && keep[i] ? [String(info.year)] : []));
      years = years.filter(year => keptYears.has(year.text));
    }
    const wordsAt = (i: number, text: string) => {
      const w = measure(text, font).width;
      const mid = xAt(i) + infos[i]!.w / 2;
      return { w, x: Math.max(rowStart, Math.min(mid - w / 2, rowEnd - w)) };
    };
    const underItems = rotation !== 0 ? [] : labels.flatMap((_, i) => {
      const text = under?.[i];
      if (!text || !keep[i]) return [];
      const { w, x } = wordsAt(i, text);
      const own = infos[i]!.lines.length;
      // The words move up to a name of fewer lines, unless a longer name beside it stands there.
      const beside = infos.some((info, n) => keep[n] && info.lines.length > own && xAt(n) < x + w + 2 && xAt(n) + info.w > x - 2);
      return [{ index: i, text, w, h: lineH, up: beside ? 0 : (maxLines - own) * lineH, x }];
    });
    const namesHeight = withPeriodRow(labelsHeight, lineH, underItems.length > 0);
    const rowHeight = withPeriodRow(namesHeight, lineH, years.length > 0);
    return {
      dateNumeric,
      typeRole: secondary ? 'secondary' : 'axis',
      font,
      infos,
      keep,
      stride: extra.stride ?? 1,
      rotation,
      maxLines,
      rowHeight,
      x: xOf(infos),
      anchor,
      step: stepName,
      warnings: extra.warnings ?? [],
      cutNotes: extra.cutNotes ?? [],
      ...(years.length > 0 ? { yearRow: { offset: namesHeight + YEAR_ROW_GAP, years } } : {}),
      ...(underItems.length > 0 ? { underRow: { offset: labelsHeight + YEAR_ROW_GAP, items: underItems } } : {}),
      tell: (words, stays) => {
        const kept = [...keep];
        const told = labels.flatMap((_, i) => keep[i] && under?.[i] ? [i] : []);
        const rest = labels.flatMap((_, i) => words[i] && !told.includes(i) ? [i] : []);
        // A name that prints already costs no other name, so it says its words first.
        for (const i of [...rest.filter(i => keep[i]), ...rest.filter(i => !keep[i])]) {
          const { x, w } = wordsAt(i, words[i]!);
          const touched = kept.flatMap((shown, j) => shown && j !== i && !fits(infos, twoKept(Math.min(i, j), Math.max(i, j))) ? [j] : []);
          if (touched.some(j => pinned[j] || suffixAt(j) !== '' || stays(j) || told.includes(j))
            || told.some(j => { const other = wordsAt(j, words[j]!); return x < other.x + other.w + 2 && other.x < x + w + 2; })) continue;
          for (const j of touched) kept[j] = false;
          kept[i] = true;
          told.push(i);
        }
        const lost = keep.filter(Boolean).length - kept.filter(Boolean).length;
        const row = plan(font, infos, kept, stepName, extra, words.map((text, i) => told.includes(i) ? text : undefined));
        return {
          keep: kept, maxLines: row.maxLines, rowHeight: row.rowHeight, yearRow: row.yearRow, underRow: row.underRow,
          // The stride warnings count the drawn names.
          warnings: row.warnings.map(w => ({ ...w, message: w.message.replace(/\d+(?= drawn\)| of \d+ names drawn)/, n => String(Number(n) - lost)) })),
        };
      },
    };
  };

  /**
   * The step a calendar row takes in the room the frame gives the plot (the
   * `reference`). Panels with the same categories and the same frame ask the
   * same question, so a gutter for end values, a value axis or a rotated name
   * on one panel cannot move its ticks off the others'.
   */
  const referenceStride = (): number => {
    if (!calendarRule || !input.reference) return 0;
    const pitch = input.reference.width / n;
    const start = input.reference.x;
    const center = (i: number) => start + pitch * (i + 0.5);
    if (dateNumeric && bundled && !input.widths) {
      // Only the stride leaves the reference plot. A date label's text
      // and dimensions stay the same when its centre moves.
      const left = center(0) - pitch / 2, right = center(n - 1) + pitch / 2;
      const place = (i: number, w: number) => centeredNameX(center(i), w, left, right);
      const fitsReference = (infos: CategoryLabelInfo[], keep: readonly boolean[]) => fits(infos, keep, gap, place);
      for (const font of fonts) if (fitsReference(measureAll(font, 1), all)) return 0;
      const font = fonts.at(-1)!;
      const stride = strideAfterFontLadder(labels, measureAll(font, 1), font, requested, pinned, input.dateStride,
        fitsReference, (_font, _infos, _keep, _step, choice) => choice.stride, yearPins);
      return stride * (input.dateStride?.perStep ?? 1);
    }
    const reference = planRow({
      ...input, reference: undefined, step: pitch, edgeAnchored: false,
      centers: labels.map((_, i) => center(i)),
    }, sourceMeasure);
    return reference.step === 'stride' ? reference.stride * (input.dateStride?.perStep ?? 1) : 0;
  };

  // Sparse authored labels: when most categories are blank, only the
  // names count. A blank label draws nothing, so it cannot collide, and a stride over
  // every category must not skip a name the author put there.
  const blank = labels.map((label) => label.replace(/[\s\u200b]/g, '') === '');
  const names = blank.filter((isBlank) => !isBlank).length;
  if (periodRow && names > 0 && names * 2 < n) {
    // A name yields only where it collides with another name: the later one drops, unless it is pinned (the latest period).
    for (let f = 0; ; f++) {
      const font = fonts[f]!;
      const infos = measureAll(font, 1, true);
      const collides = (before: number, after: number): boolean => {
        const need = pinned[before] && pinned[after] ? Math.min(gap, 4) : gap;
        return anchor(before, infos[before]!.w) + infos[before]!.w + need > anchor(after, infos[after]!.w);
      };
      const keep = labels.map((_, i) => !blank[i]);
      const dropped: string[] = [];
      const kept: number[] = [];
      for (let i = 0; i < n; i++) {
        if (!keep[i]) continue;
        for (let before = kept.at(-1); before !== undefined && collides(before, i); before = kept.at(-1)) {
          const loser = pinned[i] && !pinned[before] ? before : i;
          keep[loser] = false;
          dropped.push(labels[loser]!);
          if (loser === i) break;
          kept.pop();
        }
        if (keep[i]) kept.push(i);
      }
      if (dropped.length === 0 || f === fonts.length - 1) {
        return plan(font, infos, keep, f === 0 ? 'fit' : 'font-down', dropped.length === 0 ? {} : {
          stride: 1,
          warnings: [{
            code: 'category-stride',
            severity: 'warn',
            message: `category labels: ${names - dropped.length} of ${names} names drawn, ${dropped.map((label) => `'${label}'`).join(', ')} collide with a neighbouring name`,
          }],
        });
      }
    }
  }

  if (dateNumeric || orderedProse) {
    for (let f = 0; f < fonts.length; f++) {
      const font = fonts[f]!;
      const infos = measureAll(font, 1, orderedProse);
      if (fits(infos, all) && (!orderedProse || infos.every((info, i) => !all[i] || info.w <= rowEnd - rowStart))) {
        return plan(font, infos, all, f === 0 ? 'fit' : 'font-down', {
          warnings:
            f === 0
              ? []
              : [
                  {
                    code: 'category-font-stepped',
                    severity: 'info',
                    message: `category labels use the ${font.size}px step so all ${n} fit on one row`,
                  },
                ],
        });
      }
    }
    if (dateNumeric) {
      const font = fonts.at(-1)!;
      return strideAfterFontLadder(labels, measureAll(font, 1), font, requested, pinned, input.dateStride, fits, plan, yearPins, input.strideFromEnd && !calendarRule, referenceStride(), input.centers);
    }
  }

  // A short whole name can fit even when the wrap budget would cut it. Authored line breaks stay.
  const plain = measureAll(baseFont, 1, true);
  // Names of words keep half an em between them on one line; closer,
  // "New items Lost items" reads as one name. A name with a
  // short token ("Wave 1") stays whole. Thinning keeps the 4 px floor.
  const wordy = labels.some((label) => /\S\s+\S/.test(label)) && labels.every((label) => label.trim().split(/\s+/).every((word) => word.length >= 3));
  const plainGap = wordy ? Math.max(gap, baseFont.size / 2) : gap;
  if (plain.every((info, i) => info.w + gap <= widthAt(i)) && fits(plain, all, plainGap)) {
    const row = plan(baseFont, plain, all, 'fit');
    // A spread retry supplies its own widths after trying rotated names at this height.
    if (input.onSingleLineFit && !input.widths) input.onSingleLineFit(row.infos);
    return row;
  }

  // Breaks can remove whitespace; a ZWJ or Unicode tag can join a word to the preceding space.
  const words = labels.map(label => /[\n\u200d\u{E0020}-\u{E007F}]/u.test(label) ? [] : label.split(/[^\S\u00a0\u202f]+/).filter(Boolean)
    .flatMap(word => nameRow ? word.split(/(?<=-)(?=[^-])/) : [word]));
  // A word wider than the slot must be cut at every line count; defer that work to the cut fallback.
  const wholeRows = (font: FontSpec, maxLines: number, pad = padding, kept?: readonly boolean[]) =>
    growingWidths(font) && words.some((parts, i) => (!kept || kept[i]) && parts.some(word => measure(word, font).width > Math.max(widthAt(i) - pad - (suffixAt(i) ? measure(suffixAt(i), font).width : 0), 1)))
      ? undefined : measureAll(font, maxLines, false, pad);

  // Prose: wrap to two lines, then three, then step the font down, then rotate.
  const two = wholeRows(baseFont, PROSE_TICK_MAX_LINES);
  if (two && !two.some((info) => info.truncated) && fits(two, all)) {
    return plan(baseFont, two, all, two.some((info) => info.lines.length > 1) ? 'wrap' : 'fit');
  }
  const three = wholeRows(baseFont, 3);
  if (three && !three.some((info) => info.truncated) && fits(three, all)) return plan(baseFont, three, all, 'wrap');
  for (const font of fonts.slice(1)) {
    const infos = wholeRows(font, 3);
    if (infos && !infos.some((info) => info.truncated) && fits(infos, all)) {
      return plan(font, infos, all, 'font-down', {
        warnings: [
          {
            code: 'category-font-stepped',
            severity: 'info',
            message: `category labels use the ${font.size}px step so all ${n} names fit unabridged`,
          },
        ],
      });
    }
  }
  // A row turns 45° only when a word is wider than its slot. The
  // padding is not part of the wrap budget: a wrapped name may use the whole
  // slot, and the 6 px gap between drawn neighbours is what fits() checks.
  for (const font of fonts) {
    for (const lines of [PROSE_TICK_MAX_LINES, 3]) {
      const slot = wholeRows(font, lines, 0);
      if (slot && !slot.some((info) => info.truncated) && fits(slot, all)) return plan(font, slot, all, font === baseFont ? 'wrap' : 'font-down');
    }
  }
  // Every word fits its slot and only the gap between neighbours
  // fails ("Consumer" 61.5 px beside "Enterprise" 60 px at a 64 px pitch).
  // That is a gap failure, not a width failure: the names move apart into
  // the free room of their slots, each still covering its own category's
  // centre and clear of its neighbours' centres. The font floor and the
  // three-line wrap stay; a word wider than its slot still rotates.
  for (const font of fonts) {
    for (const lines of [1, PROSE_TICK_MAX_LINES, 3]) {
      const infos = lines === 1 ? measureAll(font, 1, true, 0) : wholeRows(font, lines, 0, all);
      if (!infos || infos.some((info, i) => all[i] && (info.truncated || info.w > widthAt(i)))) continue;
      const kept = labels.flatMap((_, i) => (all[i] ? [i] : []));
      // Names moved apart keep 7 px between them where the row has the room
      // (waterfall at 320 px), so "Price Volume Gross" reads as three names;
      // else the 4 px floor.
      for (const spreadGap of [...new Set([Math.max(gap, SPREAD_GAP), gap])]) {
        const spread = spread1DResult(kept.map((i) => ({ desired: centers[i]!, size: infos[i]!.w })), [rowStart, rowEnd], spreadGap);
        if (!spread.fits) continue;
        const xs: number[] = [];
        kept.forEach((i, k) => { xs[i] = spread.positions[k]! - infos[i]!.w / 2; });
        const identified = kept.every((i) => xs[i]! <= centers[i]! && xs[i]! + infos[i]!.w >= centers[i]!
          && (i === 0 || xs[i]! >= centers[i - 1]!) && (i === n - 1 || xs[i]! + infos[i]!.w <= centers[i + 1]!));
        if (!identified) continue;
        spreadX = xs;
        if (fits(infos, all)) return plan(font, infos, all, font !== baseFont ? 'font-down' : infos.some((info) => info.lines.length > 1) ? 'wrap' : 'fit');
        spreadX = undefined;
      }
    }
  }
  if (orderedProse) {
    // Thin interior names after the font ladder; pinned periods keep their seats.
    const font = fonts.at(-1)!;
    const thinned = strideAfterFontLadder(labels, measureAll(font, 1, true), font, calendarRule && input.keep === undefined ? undefined : all, pinned, calendarRule ? input.dateStride : undefined, fits, plan, [], input.strideFromEnd && !calendarRule, referenceStride(), input.centers);
    // A row that names only its first period of several turns 45° instead.
    if ((input.strideFromEnd || thinned.keep.filter(Boolean).length > 1) && fits(thinned.infos, thinned.keep) && thinned.infos.every((info, i) => !thinned.keep[i] || info.w <= rowEnd - rowStart)) return thinned;
  }
  // The 6 px gap decides thinning. Whole one-line names that keep
  // 4 px stay flat rather than turn 45° ("W31" on a card).
  for (const font of fonts) {
    const flat = measureAll(font, 1, true);
    // Each name stays within its own slot (a mekko sliver keeps its name in the note).
    if (!flat.some((info) => info.truncated) && flat.every((info, i) => info.w <= widthAt(i)) && fits(flat, all, 4)) return plan(font, flat, all, font === baseFont ? 'fit' : 'font-down');
  }
  // A nominal row that keeps every name turns -90° only where 45° has no room. A row of periods or numeric ranges thins instead: a reader fills in the months or bins between.
  const rangeRow = input.everyName === true && !input.stackNames && !orderedProse && !periodRow && isNumericRangeSequence(labels);
  const everyName = input.everyName === true && !orderedProse && !periodRow && !rangeRow;
  const room45 = allowRotate && rotateFonts.some((font) => step * SIN45 >= font.size * (font.lineHeight ?? 1.2) + 2);
  if (allowRotate && (input.rotate90 || everyName && !room45)) {
    // Vertical names stand side by side: the pitch holds one line and 2 px.
    const upright = rotateFonts.filter((font) => step >= font.size * (font.lineHeight ?? 1.2) + 2);
    const most = Math.max(VERTICAL_MIN_WIDTH, Math.floor((input.plotHeight ?? 0) * VERTICAL_HEIGHT_SHARE));
    // A requested vertical row (pareto) stacks a long name's lines side by
    // side across its column, as many as the pitch holds up to three, before
    // it cuts the name: the column's width is room the cut would leave empty.
    const stackFor = (f: FontSpec) => input.rotate90 ? Math.max(1, Math.min(VERTICAL_MAX_LINES, Math.floor((step - 2) / (f.size * (f.lineHeight ?? 1.2))))) : 1;
    // Worked out once per font: the font search and the chosen font read the same lines.
    const verticalMemo = new Map<FontSpec, CategoryLabelInfo[]>();
    const verticalAll = (f: FontSpec): CategoryLabelInfo[] => verticalMemo.get(f) ?? verticalMemo.set(f, verticalLines(f, most)).get(f)!;
    const verticalLines = (f: FontSpec, cap: number): CategoryLabelInfo[] => measureAll(f, 1).map((info, i) => {
      if (info.w <= cap || stackFor(f) < 2) return info;
      const reserve = suffixAt(i) ? measure(suffixAt(i), f).width : 0;
      const room = Math.max(cap - reserve, 1);
      for (let lines = 2; lines <= stackFor(f); lines++) {
        // The narrowest length that holds the name in these lines keeps the row, and the plot's loss, short.
        const fitted = stackedName(labels[i]!, f, room, lines, measure);
        if (fitted) return withSuffix({ lines: fitted.lines, w: fitted.w, h: fitted.h, truncated: false }, i, f);
      }
      return info;
    });
    const font = upright.find((f) => verticalAll(f).every((info) => info.w <= most)) ?? upright[0];
    if (font) {
      const room = Math.floor(input.verticalRoom ?? most);
      const short = room < most && room >= VERTICAL_MIN_WIDTH ? verticalLines(font, room) : undefined;
      const [cap, names] = short?.every((info) => info.w <= room) ? [room, short] : [most, verticalAll(font)];
      const cutNames: string[] = [];
      const stack = stackFor(font);
      const infos = names.map((info, i) => {
        if (info.w <= cap) return info;
        cutNames.push(labels[i]!);
        if (stack > 1) {
          // The cut keeps every line the column holds; the last one ends in the ellipsis.
          const fitted = fitText(labels[i]!, font, cap, stack, measure);
          const lines = cutApart(i, fitted.lines, font, cap);
          return { ...info, lines, w: lines === fitted.lines ? Math.min(cap, fitted.w) : cap, h: fitted.h, truncated: true, ...(fitted.title !== undefined ? { title: fitted.title } : {}) };
        }
        const cut = cutWithTitle(info.lines[0]!, font, cap, measure);
        return { ...info, lines: cutApart(i, [cut.text], font, cap), w: cap, truncated: true, ...(cut.title !== undefined ? { title: cut.title } : {}) };
      });
      return plan(font, infos, all, 'rotate', {
        rotation: 90,
        warnings: [
          {
            code: 'category-labels-rotated',
            severity: 'info',
            message: `category labels rotated -90°: ${n} names do not fit horizontally on up to 3 lines at ${Math.round(step)}px per category`,
            suggest: 'a horizontal chart keeps names upright',
          },
          ...(cutNames.length > 0 ? [categoryCutLint(cutNames, false, 'on the vertical axis')] : []),
        ],
      });
    }
  }
  if (allowRotate) {
    // Rotated labels lie on parallel 45° lines; the clear distance between
    // neighbours is the pitch × sin 45°, which must hold one line of text.
    // A smaller step that holds every name whole beats a cut at the base size.
    const rotatable = rotateFonts.filter((font) => step * SIN45 >= font.size * (font.lineHeight ?? 1.2) + 2);
    if (rotatable.length) {
      const fontAt = (capWidth: number) => rotatable.find(f => measureAll(f, 1).every(info => info.w <= capWidth)) ?? rotatable[0]!;
      const fit = (capWidth: number, uniform: boolean) => {
        const font = fontAt(capWidth);
        // The first names reach left of the row by their slant (rotatedLeftOverhang). A name is no wider than
        // the length that leaves every column the pitch of a 45° line at its own seat, or the row stops rotating
        // once the caller takes the overhang. The limit is per name: a short name at the left never shortens a long one elsewhere.
        const lineH = font.size * (font.lineHeight ?? 1.2);
        const spare = n * step - (n * (lineH + 2)) / SIN45 - n;
        const reach = (i: number) => (spare + centers[i]! - 4) / SIN45 - lineH;
        const capAt = (i: number, w: number) => uniform || input.maxRotatedWidth !== undefined || w <= reach(i) ? capWidth : Math.max(ROTATED_MIN_WIDTH, Math.min(capWidth, Math.floor(reach(i))));
        // A rotated name longer than the cap is cut, or the plot would shrink
        // to a strip under a fan of sixty-character labels. A cut name
        // carries a note mark, and the note gives it back whole.
        const cutNotes: string[] = [];
        const cutNames: string[] = [];
        const infos = measureAll(font, 1).map((info, i) => {
          const cap = capAt(i, info.w);
          if (info.w <= cap) return info;
          // A name that already carries the author's reference keeps that one mark.
          const mark = input.cutMarkFrom === undefined || suffixAt(i) ? '' : ` ${footnoteMark(input.cutMarkFrom + cutNotes.length)}`;
          const suffix = suffixAt(i) + mark;
          const reserve = suffix ? measure(suffix, font).width : 0;
          const bare = suffixAt(i) && info.lines[0]!.endsWith(suffixAt(i)) ? info.lines[0]!.slice(0, -suffixAt(i).length) : info.lines[0]!;
          const room = Math.max(cap - reserve, 1);
          const cut = cutWithTitle(bare, font, room, measure);
          cutNames.push(labels[i]!);
          if (mark) cutNotes.push(disclosureNote(`${mark.trim()} ${labels[i]!}.`));
          return { ...info, lines: [`${cutApart(i, [cut.text], font, room)[0]!}${suffix}`], w: cap, truncated: true, ...(cut.title !== undefined ? { title: cut.title } : {}) };
        });
        return plan(font, infos, all, 'rotate', {
          rotation: 45,
          cutNotes,
          warnings: [
            rotationWarning(n, step),
            ...(cutNames.length > 0 ? [categoryCutLint(cutNames, cutNotes.length === cutNames.length)] : []),
          ],
        });
      };
      remember?.({
        plan: cap => fit(cap, true),
        dimensions(cap, centers, plotWidth) {
          if (yearSpans.length) return;
          const font = fontAt(cap);
          const infos = measureAll(font, 1);
          return rotatedDimensions(cap, centers, plotWidth, font, i => infos[i]!.w);
        },
      });
      return fit(maxRotatedWidth, false);
    }
  }
  // The row stays horizontal: it may not rotate, or its pitch is too
  // narrow for a rotated line. Whole names are drawn where they fit, chosen
  // by fit and the caller's priority, never by a uniform stride; a row
  // of ellipses names nothing.
  const single = measureAll(baseFont, 1);
  if (!everyName && single.some((info, i) => info.w <= widthAt(i) * n - padding)) {
    // Bins keep one even step: judged name by name, a short open bin ('<100') would fit alone and stand for the whole row.
    return namesByFit(labels, single, baseFont, undefined, pinned, input.priority, fits, plan, rangeRow ? undefined : ownsItsRoom);
  }
  // The cut comes last: of the wrapped and stepped-down forms that
  // still fit the row, the one that cuts the fewest names is drawn.
  const cutCount = (infos: CategoryLabelInfo[]) => infos.filter((info) => info.truncated).length;
  // A form whose labels do not overlap ranks first: an overlapping row loses
  // whole names to the solver. Among forms that fit alike, fewer cuts win.
  let last = { font: baseFont, infos: two ?? measureAll(baseFont, PROSE_TICK_MAX_LINES) };
  for (const candidate of [{ font: baseFont, infos: three ?? measureAll(baseFont, 3) }, ...fonts.slice(1).map((font) => ({ font, infos: measureAll(font, 3) }))]) {
    const fitsNow = fits(candidate.infos, all);
    const fitsLast = fits(last.infos, all);
    if ((fitsNow && !fitsLast) || (fitsNow === fitsLast && cutCount(candidate.infos) < cutCount(last.infos))) last = candidate;
  }
  // A cut that leaves a name nothing but the ellipsis names nothing: the
  // label drew as an empty line with its name only in the <title>. Such a
  // row thins to a stride of whole names instead.
  if (last.infos.some((info, i) => all[i] && info.truncated && /^…?$/.test(info.lines[0]!.trim()))) {
    return namesByFit(labels, single, baseFont, requested, pinned, input.priority, fits, plan, ownsItsRoom);
  }
  const cut = labels.filter((_, i) => last.infos[i]!.lines.some((line) => line.includes('…')));
  const infos = last.infos.map((info, i) => {
    if (!info.truncated || suffixAt(i)) return info;
    const lines = cutApart(i, info.lines, last.font, Math.max(widthAt(i) - padding, 1));
    return { ...info, lines, w: Math.max(1, ...lines.map((line) => measure(line, last.font).width)) };
  });
  return plan(last.font, infos, all, 'ellipsis', {
    warnings: [
      {
        code: 'category-labels-truncated',
        severity: 'warn',
        message: `${cut.length} of ${n} category labels are cut with an ellipsis — the pitch of ${Math.round(step)}px holds neither the wrapped nor the rotated name: ${cut.map((label) => `'${label}'`).join(', ')}`,
        suggest: 'widen the canvas, shorten the names, or use a horizontal chart',
        detail: { cut },
      },
    ],
  });
}

/**
 * The rotated-name cap: 30% of the plot block height at 45°, and no wider
 * than half the row's width can hold at 45°, so the overhang a caller takes
 * from the plot stays inside it on a tall, narrow chart. Never under 110 px.
 */
function rotatedWidthCap(plotHeight: number | undefined, rowWidth: number, font: FontSpec): number {
  if (plotHeight === undefined) return ROTATED_MIN_WIDTH;
  const lineH = font.size * (font.lineHeight ?? 1.2);
  const byHeight = (plotHeight * ROTATED_HEIGHT_SHARE) / SIN45 - lineH;
  const byWidth = (rowWidth * 0.5) / SIN45 - lineH;
  return Math.max(ROTATED_MIN_WIDTH, Math.floor(Math.min(byHeight, byWidth)));
}

/**
 * The claim a rotated label registers with the solver: a small square at
 * its anchor. Neighbouring 45° labels lie on parallel lines and never touch,
 * but their axis-aligned boxes overlap heavily, so claiming the full box
 * would make every rotated row collide with itself. The band the chart
 * reserves from `rowHeight` is what keeps other labels out of the strip.
 */
export function rotatedClaimRect(anchorX: number, anchorY: number, lineHeight: number): { x: number; y: number; w: number; h: number } {
  return { x: anchorX - lineHeight, y: anchorY - (lineHeight * SIN45) / 2, w: lineHeight, h: lineHeight };
}

/** That square for the 45° name of a column: `rowTop` is the top of the category row (the axis line or the lowest bar above it). */
export function rotatedNameRect(centerX: number, rowTop: number, lineHeight: number): { x: number; y: number; w: number; h: number } {
  return rotatedClaimRect(centerX, rowTop + Math.max(8, (lineHeight * SIN45) / 2 + ROTATED_NAME_AIR), lineHeight);
}

/**
 * How far the first drawn rotated label reaches left of `minX`. A chart
 * widens its left margin by this amount and re-plans, so the name is not
 * clipped at the canvas edge. The plot it takes from keeps at least
 * MIN_PLOT_WIDTH of its `plotWidth`: a narrow panel cannot give more, and
 * its floor check refuses or repairs the size instead.
 */
export function rotatedLeftOverhang(plan: CategoryRowPlan, centers: readonly number[], minX: number, plotWidth: number): number {
  // A vertical name stands inside its column.
  if (plan.rotation !== 45) return 0;
  const lineH = plan.font.size * (plan.font.lineHeight ?? 1.2);
  let overhang = 0;
  plan.infos.forEach((info, i) => {
    if (!plan.keep[i]) return;
    const left = centers[i]! - (info.w + lineH) * SIN45;
    overhang = Math.max(overhang, minX - left);
  });
  return Math.min(Math.ceil(overhang), Math.max(0, Math.floor(plotWidth - MIN_PLOT_WIDTH)));
}

/**
 * The room a rotated first name takes from the left of a banded plot. The plot
 * yields it only where the row planned in the narrower plot still turns its
 * names (45° or -90°), or names more categories upright than the full width
 * does without a turn. Elsewhere the plot keeps its width and the row plans
 * upright.
 */
export function yieldToRotatedName<B extends { center(index: number): number }>(
  plan: CategoryRowPlan, band: B, count: number, x0: number, width: number,
  bandAt: (x0: number, width: number) => B, planAt: (band: B, rotate?: false) => CategoryRowPlan,
): { plan: CategoryRowPlan; band: B; x0: number; width: number } {
  const centers = (b: B) => Array.from({ length: count }, (_, i) => b.center(i));
  const overhang = rotatedLeftOverhang(plan, centers(band), 4, width);
  if (overhang <= 0) return { plan, band, x0, width };
  const narrowed = bandAt(x0 + overhang, width - overhang);
  const narrowPlan = planAt(narrowed);
  const upright = narrowPlan.rotation === 0 ? planAt(band, false) : undefined;
  const drawn = (p: CategoryRowPlan) => p.keep.filter(Boolean).length;
  return upright && drawn(upright) >= drawn(narrowPlan)
    ? { plan: upright, band, x0, width }
    : { plan: narrowPlan, band: narrowed, x0: x0 + overhang, width: width - overhang };
}

/**
 * The box of a -90° name (CategoryRowPlan rotation 90) as the solver and the
 * label emitter use it: the emitter turns a rotated label about the right
 * edge of its box, `lineHeight * sin 45° / 2` under its top, and ends the
 * text there. The name then reads up from its foot to that point: its top
 * stands under `rowTop` (the axis) with air to spare, and its glyphs centre on the
 * column (the baseline sits half a cap height right of the centre). The box
 * is the name's own column strip, so neighbours never claim each other.
 */
export function verticalNameRect(centerX: number, rowTop: number, width: number, font: FontSpec, lines = 1): { x: number; y: number; w: number; h: number } {
  const lineH = font.size * (font.lineHeight ?? 1.2);
  // Stacked lines run rightward from the first one's baseline, so the block shifts left by half the added lines.
  const pivotX = centerX + (font.size * VERTICAL_CAP_SHARE) / 2 - ((lines - 1) * lineH) / 2;
  // The box starts 4 px under the axis, clear of the axis claim and the
  // solver's 2 px pad; the name's top then keeps about 9.5 px from the baseline,
  // far more than the 1 px line-touch distance.
  const pivotY = rowTop + 4 + (lineH * SIN45) / 2;
  return { x: pivotX - lineH, y: pivotY - (lineH * SIN45) / 2, w: lineH * lines, h: (lineH * SIN45) / 2 + width };
}

/** Cap height as a share of the font size (Helvetica/Arial): a vertical name centres its capitals on the column. */
const VERTICAL_CAP_SHARE = 0.72;
