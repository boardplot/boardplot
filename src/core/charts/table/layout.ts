import { a11yDescription } from '../../a11yDescription';
import { staticFrame } from '../../footer';
import { COMPACT_RETRY, SIZING_ONLY, HEAD_LINES, TIGHT_SPACING, HEAD_AIR_MIN, HEAD_LOOSE, TIGHT_PAD, SUB_LINES, REGULAR_SPACING, type LayoutOptions } from './fitPolicy';
export { REGULAR_SPACING } from './fitPolicy';
import { prepareTableWidthFit, type TableWidthRungPlan, type TableWidthProbe, type TableWidthMiss } from './widths';
import { PLAN_ONLY, copyPlannedValue, deferLayout, isPlanned, materializeLayout, plannedCutCount, layoutKey, optionKey, requestMemo, tableTextMeasure, withPlanInputs } from '../../layoutPlan';
import { liftOrFallback } from '../tableFit';
import { tableNeed, tableRung, type TableNeed, type TableRungChoice } from './need';
import { chartTheme } from '../chartEnv';
import { zeroLifts } from '../../formatPrecision';
import { structureCount } from '../../structureCounts';
import { chartString } from '../../strings/table';
/**
 * Table layout measures resolveTable()'s semantic model, selects a numeric fit,
 * and emits only the selected scene. Body cells are plain text nodes —
 * the label solver is never invoked; invariant (every cell text rect
 * inside its cell contentRect; disjoint tiling) replaces the solver
 * invariants and is enforced by the test suite. Claims are COARSE (row
 * bands, column bands, header band) so occupied stays proportional to
 * structure.
 */

import { cutWithTitle, distinctCut, fitText } from '../../label/fitText';
import { disclosureNote } from '../../notes';
import { authoredNotes, collectFrameClaims, frameTextOptions, legendOff, legendRequired, solveFrame } from '../../frame';
import type { Margin, Rect, Size } from '../../geometry';
import type { OccupiedClaim } from '../../label/occupied';
import { parseFormatExample } from '../../formatSpec';
import { resolveSize } from '../../normalize/shared';
import { defaultMeasurer, ellipsize, TEXT_ASCENT, WIDTH_SAFETY, type FontSpec, type TextMeasurer } from '../../text';
import { composedTextRole } from '../../textRole';
import { groundTextWarnings } from '../../paintWarnings';
import {
  cardMargin,
  layoutStepKey,
  colorblindRoles,
  markRolePaint,
  panelTypeClass,
  typeWidthClass,
  resolveSemanticPaletteTheme,
  resolveTheme,
  resolveSurface,
  strokeToken,
} from '../../theme';
import type { Theme } from '../../types/theme';
import type { Id } from '../../types/cell';
import type { Geometry, SceneNode, LintWarning, Paint, PaintWarningRule } from '../../types/scene';
import type { ColumnKind, ResolvedCell, ResolvedColumn, ResolvedRow, RowRole, TableData, TableDerived, TableOptions } from '../../types/table';
import { arrowKey, arrowScale, emitArrow, emitHeat, emitInCellBar, emitSparkline, heatKey, heatRanges, sparklineDomains, sparklineLastText, sparklineSourceValues, tableSparklineDomain } from './encodings';
import { tableCellKey, tableCellNodeId } from './cellKey';
import { isCohortDensity, levelLadder, lineBoxAt, strongRow, strongRows } from './ladder';
import { presetLanguage } from './presets';
import {
  CHIP_PAD_X, HINT_GAP, MARK_SIZE, kindFont, strongColumnFont,
  HEADING_CUT_MIN as CUT_MIN, SECTION_CHIP_GAP as BADGE_GAP,
  ENGINE_NOTES, cellPadStart, cellPadEnd, inlineLabelIndent, cellPadX as trackCellPadX, columnHeadFont, figureFont, inlineFont as ladderInlineFont, changeLineFont,
  rowFont as ladderRowFont,
  STRONG_PARENTS,
} from './tracks';
import { groupHeadingFaces, groupHeadingLabel, groupHeadingNote, groupHeadingWidth, groupHeadingWrap } from './groupHeading';
import { qualifierFont, tableInk, tableRuleInk } from './statement';
import { chipHeight, chipPaints, hasPolarityBadge, isFigureCell, polarityBadgeInk, onTableGround, statusSquare, statusSquarePaint, tableGround, toneTextPaint } from './chips';
import { thinSparkColumns, type SparklineDomain } from '../sparkline/layout';
import { resolveTable, prepareTableData, resolvePreparedTable, tableFrameUnit, ZERO_LIFT, type PreparedTableData, type ZeroLiftOptions } from './resolve';
import type { ResolvedTable } from '../../types/table';
import { DEFAULT_EMPTY_MESSAGE } from '../../emptyData';
import { cellDrawsTabular, cellHoldsNumber, emptyMessageRow, expansionRootsHidden, finalClosers, hasNoDataRows, groupSpans, heatColumn, isTotalRow, labelOnlyRow, openParentIds, noteLineIndex, printsFigures, rowGrounds, tableFootnotes, visibleColumns, visibleInlineRows, visibleRows } from './view';
import { fixedHeightCanvas, rowDrivenHeight, spareShare } from '../../rowCanvas';
import { heightOmitted, rowSizing, VERIFY_ADVICE, WIDTH_PROBE, TABLE_WIDTH_TEST, SIZE_TOLERANCE, FIXED_SIZE_PROBE, FORCE_COMPACT, ACCEPTANCE_PROBE } from '../../sizing';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { textScaleOf } from '../../typeFloors';
import { maxOf, minOf, pushAll } from '../../arrays';
import { semanticPalettePaint } from '../../palettePaint';

export interface TableMarks {
  table: Rect;
  columns: { id: Id; x: number; w: number }[];
  rows: { id: Id; y: number; h: number }[];
  headerBand: Rect;
}

/**
 * One rule weight. The two-weight system drew the header, the
 * totals and the close at 1.5 px, which renders as a 2 px grey smear beside
 * the 1 px row rules; hairlines throughout read cleaner and say
 * which rule matters through its ink (`axis` for structure, `grid` between
 * rows), not through its weight.
 */
/** Crisp 1px strokes sit on half-pixel y (stroke centered → fills one row of pixels). */
const CRISP = 0.5;
/** Constant gap between the column headers and the rule under them. */
const HEADER_RULE_GAP = 7;
/** The focus edge of a highlighted row, and its least distance to the row name. */
const ROW_EDGE_W = 3;
const ROW_EDGE_GAP = 4;
/**
 * The default group row in the terms of `theme.table.groupPad`: its
 * line box plus 9 px is 6 px of air, the line box, the 1 px hairline and
 * 2 px of air, with the hairline where the default row draws it.
 */
const GROUP_PAD_TOP = 6;
const GROUP_PAD_BOTTOM = 2;
/** The cell a heat-only grid draws: ground alone, 22 x 14. */
const HEAT_ONLY_ROW_H = 14;
/**
 * Row labels, text and status cells are names; the part alone reads as a
 * value. `cellHoldsNumber` is the shared rule, so the SVG and the
 * HTML table agree on which cells carry figures.
 */
function cellRole(kind: ColumnKind, text: string): { role?: 'category' } {
  return cellHoldsNumber(kind, text) ? {} : { role: 'category' };
}

/** The most air a row takes above and below its line, as the theme's `table.rows.pad` allows. */
const TABLE_PAD_MAX = 16;
/** The air kept between the stretched rows and the footer. */
const STANDOFF_BELOW = 12;
/** The cell air each candidate layout drew, for the need it answers. */
const cellPads = new WeakMap<Geometry<TableMarks, TableDerived>, number>();
const cellPadOf = (geometry: Geometry<TableMarks, TableDerived>): number => cellPads.get(geometry)!;

/** The cell texts a layout cut (each keeps its full text as a title). */
function cutCount(geometry: Geometry<TableMarks, TableDerived>): number {
  return plannedCutCount(geometry) ?? geometry.scene.filter((node) => node.t === 'text' && node.id.startsWith('cell:') && node.title !== undefined).length;
}

/**
 * Try the full table, then step down before refusing:
 * the 12 px gutter, then cell air to 6 px, then to 3 px, then value heads
 * on two lines, all at the table's own density, and last the compact
 * density with a row-driven height. The first step that fits draws; a table
 * that fits none reports the floor of the last, which is the narrowest it
 * can draw. A table keeps the frame's own margin at every width: the 12 px
 * gutter is a rung, taken where the table would otherwise refuse or cut a
 * text.
 */
export function layoutTable(authoredData: TableData, options: TableOptions = {}, resolved = resolvedForSize(authoredData, options), preserveCompactFloor = false): Geometry<TableMarks, TableDerived> {
  return prepareTableExecutor(authoredData, options, resolved).run(options, preserveCompactFloor);
}

type PreparedCandidate = ReturnType<typeof prepareTableCandidate>;

/** Resolved themes are frozen and carry ownership outside their fields. */
function snapshotTableOptions(options: TableOptions): TableOptions {
  const theme = { preset: typeof options.theme === 'string' ? options.theme : options.theme?.preset, overrides: resolveTheme(options.theme) };
  return { ...copyPlannedValue({ ...options, theme: undefined }), theme };
}

/**
 * One table owns its numeric candidates across frame probes. A candidate prepares
 * semantic rows, formatting, typography, spacers and legend once. Size and notes
 * remain execution inputs, so settling a frame never resolves the table again.
 */
export function prepareTableExecutor(authoredData: TableData, initialOptions: TableOptions = {}, initialResolved?: ReturnType<typeof resolveTable>) {
  const candidates = new WeakMap<ReturnType<typeof resolveTable>, Map<string, PreparedCandidate>>();
  const run = (options: TableOptions = initialOptions, preserveCompactFloor = false, suppliedResolved?: ReturnType<typeof resolveTable>, preparedInput?: PreparedTableData,
    answer?: (choice: TableRungChoice) => void): Geometry<TableMarks, TableDerived> => withPlanInputs(() => {
    const input = preparedInput ?? prepareTableData(authoredData, options);
    const resolved = suppliedResolved ?? (options === initialOptions && initialResolved ? initialResolved : resolvePreparedTable(input, options));
    return runResolved(preparedInput ? options : snapshotTableOptions(options), preserveCompactFloor, resolved, input.source, answer);
  });
  const runResolved = (options: TableOptions, preserveCompactFloor: boolean, resolved: ReturnType<typeof resolveTable>, source: TableData,
    answer?: (choice: TableRungChoice) => void): Geometry<TableMarks, TableDerived> => {
    const choice = liftOrFallback((mode) => {
      const variant = mode === 'full' ? options : { ...options, [ZERO_LIFT]: mode } as TableOptions & ZeroLiftOptions;
      const model = mode === 'full' ? resolved : resolvedForSize(authoredData, variant);
      // Decode the frame-only inputs once for the whole ordered policy.
      const { size: _size, mode: _mode, belowMinimum: _below,
        [TARGET_SIZE]: _target, [PLAN_ONLY]: _plan, [WIDTH_PROBE]: _width,
        [FIXED_SIZE_PROBE]: _fixed, [FORCE_COMPACT]: _forced, [ACCEPTANCE_PROBE]: _accept,
        [SIZING_ONLY]: _sizing, [COMPACT_RETRY]: _retry, [ENGINE_NOTES]: _notes, ...stable } = variant as LayoutOptions & Record<symbol, unknown>;
      const variantKey = optionKey(stable);
      return tableRung({ table: model.table, surface: { data: source, options: variant, preserveCompactFloor, cutCount, hasHeadAir, cellPadOf,
        run: (candidate, sizingOnly, selected, widthOnlyOnMiss = false) => {
          const current = Object.keys(candidate).length === 0 && Object.getOwnPropertySymbols(candidate).length === 0
            ? variant : { ...variant, ...candidate };
          // Candidate records carry only spacing changes. Height and retry
          // metadata are consumed after the shared preparation.
          const { size: _candidateSize, [COMPACT_RETRY]: _candidateHeight, ...spacing } = candidate;
          const typeClass = panelTypeClass(current) ?? typeWidthClass(resolveSize(current.size).width);
          const key = variantKey + ':' + optionKey(spacing) + ':' + typeClass + (givesSectionAir(current) ? ':air' : '');
          let byKey = candidates.get(model);
          if (!byKey) candidates.set(model, byKey = new Map());
          let prepared = byKey.get(key);
          if (!prepared) {
            // Independent width probes open new executors inside the same synchronous request.
            prepared = requestMemo(model, key, () => prepareTableCandidate(source, current, model));
            if (byKey.size >= 256) byKey.delete(byKey.keys().next().value!);
            byKey.set(key, prepared);
          }
          return prepared(current, sizingOnly, selected, widthOnlyOnMiss);
        } } });
    }, (lifted, plain) => costsWidth(lifted.undrawn, plain.undrawn, options), resolved.lifted);
    answer?.(choice);
    const geometry = choice.undrawn;
    return (options as LayoutOptions)[PLAN_ONLY] || (options as LayoutOptions)[SIZING_ONLY] ? geometry : materializeLayout(geometry);
  };
  /** The compiled dimension table already owns its raw data and complete resolved model. */
  const runCompiled = (options: TableOptions, model: ReturnType<typeof resolveTable>) =>
    withPlanInputs(() => runResolved(snapshotTableOptions(options), true, model, authoredData));
  /** Run the same fit ladder on a projected dimension card. Only its width is returned to the period search. */
  const probeWidth = (options: TableOptions, projection: ReturnType<typeof resolveTable>) => {
    const geometry = runCompiled(options, projection);
    return { size: { width: geometry.size.width }, sizing: geometry.sizing && { minWidth: geometry.sizing.minWidth } };
  };
  const runCard = (options: TableOptions = initialOptions): Geometry<TableMarks, TableDerived> => withPlanInputs(() => {
    const input = prepareTableData(authoredData, options);
    // Width-search markers belong to the registry. A complete raw table answer is identical at the same frame.
    const { [WIDTH_PROBE]: _width, ...keyOptions } = options as LayoutOptions & { [WIDTH_PROBE]?: unknown };
    if (_width === TABLE_WIDTH_TEST) (keyOptions as { [WIDTH_PROBE]?: string })[WIDTH_PROBE] = TABLE_WIDTH_TEST;
    if (typeof options.theme !== 'string') keyOptions.theme = { preset: options.theme?.preset, overrides: resolveTheme(options.theme) };
    return memoLayout(input, keyOptions, () => {
      const planned = { ...snapshotTableOptions(options), [PLAN_ONLY]: true };
      const geometry = run(planned, false, undefined, input);
      const precise = (options as LayoutOptions)[SIZING_ONLY] || (options as { [VERIFY_ADVICE]?: boolean })[VERIFY_ADVICE] || missesFrame(geometry, options);
      const sized = precise ? classFloor((_data, frame) => run(frame, false, undefined, input), input.source, planned, geometry) : geometry;
      return widthRepairHeight(input.source, planned, sized, runCard);
    }, 8);
  });
  /** What the table needs at the frame its options name: the rung that holds and what it draws, read from the drawn layout. */
  const need = (options: TableOptions = initialOptions): TableNeed => {
    let choice: TableRungChoice | undefined;
    const geometry = run(options, false, undefined, undefined, (found) => { choice = found; });
    return tableNeed(choice!, isPlanned(geometry) ? materializeLayout(geometry) : geometry);
  };
  return { run, runCompiled, runCard, need, probeWidth };
}

/** The registry keeps this executor for every size and repair probe of one table. */
export function prepareTableCardExecutor(data: TableData): (options?: TableOptions) => Geometry<TableMarks, TableDerived> {
  return prepareTableExecutor(data).runCard;
}

/** The data compiler owns semantic invalidation and returns a borrowed view for every frame. */
function resolvedForSize(data: TableData, options: TableOptions): ReturnType<typeof resolveTable> {
  return resolvePreparedTable(prepareTableData(data, options), options);
}

/** Whether a table layout misses the size its frame fixes. */
function missesFrame(geometry: Geometry<TableMarks, TableDerived>, options: TableOptions): boolean {
  const open = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed;
  return geometry.sizing !== undefined
    && ((open?.width !== false && geometry.size.width < geometry.sizing.minWidth)
      || (options.size !== undefined && open?.height !== false && geometry.size.height < geometry.sizing.minHeight));
}

/** Whether `lifted` refuses, misses its frame, cuts or steps down where `plain` does not. */
function costsWidth(lifted: Geometry<TableMarks, TableDerived>, plain: Geometry<TableMarks, TableDerived>, options: TableOptions): boolean {
  const misses = (geometry: Geometry<TableMarks, TableDerived>) => missesFrame(geometry, options);
  if (misses(plain)) return false;
  if (misses(lifted) || cutCount(lifted) > cutCount(plain)) return true;
  const stepped = new Set(['table-compact-fallback', 'table-column-clipped', 'table-overflow']);
  const before = new Set(plain.warnings.map((warning) => warning.code));
  return lifted.warnings.some((warning) => stepped.has(warning.code) && !before.has(warning.code));
}

/**
 * The theme's group-row air. A side the theme leaves out keeps the air the
 * default row gives it, 6 px above the line box and 2 px under the hairline
 * that closes it, so a theme that names one side moves that side alone.
 * Undefined: the theme names neither side and the default row draws.
 */
function themeGroupPad(theme: Theme): { top: number; bottom: number } | undefined {
  const pad = theme.table?.groupPad;
  return pad?.top === undefined && pad?.bottom === undefined ? undefined : { top: pad?.top ?? GROUP_PAD_TOP, bottom: pad?.bottom ?? GROUP_PAD_BOTTOM };
}

/** Whether a group-row air is more than the default row's 9 px around the line box, its hairline included. */
const groupAirAboveLeast = (pad: { top: number; bottom: number }, ruleSpace: number) => pad.top + ruleSpace + pad.bottom > 9;

/** Whether the theme gives the head or group row more air than its least. */
function hasHeadAir(options: TableOptions): boolean {
  const theme = chartTheme(options);
  const group = themeGroupPad(theme);
  return (theme.table?.headPad?.top ?? 0) > 0 || (theme.table?.headPad?.bottom ?? HEADER_RULE_GAP) > HEADER_RULE_GAP
    || (group !== undefined && groupAirAboveLeast(group, Math.ceil(strokeToken(theme, 'hair'))));
}

/** A layout of the wider frame that a table-overflow patch names; it adds no patch of its own. */
const WIDTH_REPAIR_PROBE = Symbol('tableWidthRepairProbe');

/**
 * The table-overflow patch widens the frame and keeps the authored height, but the wider frame draws the rows
 * at their regular spacing and can need more height than that. Measure lays the wider frame out and names the
 * height it needs. A layout that only draws would pay a second layout for every such table, so it reports the
 * warning with no patch and sends the caller to measure. A table without a fixed height keeps its width patch.
 */
function widthRepairHeight(data: TableData, options: TableOptions, geometry: Geometry<TableMarks, TableDerived>, run = (options: TableOptions) => layoutTableCard(data, options)): Geometry<TableMarks, TableDerived> {
  if ((options as { [WIDTH_REPAIR_PROBE]?: boolean })[WIDTH_REPAIR_PROBE] || (options as LayoutOptions)[SIZING_ONLY]) return geometry;
  const warning = geometry.warnings.find(w => w.code === 'table-overflow' && w.fix?.length);
  const patch = warning?.fix?.[0];
  const size = patch && 'value' in patch ? patch.value as { width: number; height?: number } : undefined;
  if (!warning || !size || size.height === undefined) return geometry;
  if (!(options as { [VERIFY_ADVICE]?: boolean })[VERIFY_ADVICE]) {
    geometry.warnings = geometry.warnings.map(w => {
      if (w !== warning) return w;
      const { fix: _unverified, ...rest } = w;
      return { ...rest, suggest: `${w.suggest ?? ''} Call measure for a size that keeps the height and draws.`.trim() };
    });
    return geometry;
  }
  const wider = run({ ...options, size, [WIDTH_REPAIR_PROBE]: true } as TableOptions);
  const needed = wider.refused || !wider.sizing ? undefined : Math.ceil(wider.sizing.minHeight);
  if (needed !== undefined && needed > size.height) {
    geometry.warnings = geometry.warnings.map(w => w === warning
      ? { ...w, fix: [{ op: 'add', path: '/options/size', value: { width: size.width, height: needed } }] } : w);
  }
  return geometry;
}

/** The registered table layout: select spacing and use the content height at the requested width. */
export function layoutTableCard(data: TableData, options: TableOptions = {}): Geometry<TableMarks, TableDerived> {
  return prepareTableExecutor(data).runCard(options);
}

const layouts = new WeakMap<object, Map<string, unknown>>();

/**
 * Keep the numeric fit per data object and options. Internal probes borrow numeric
 * fields; materialization owns a deep copy for a caller that can edit the result.
 * Data content and function identities enter the key, so edits resolve again.
 * A named theme bypasses the memo because the name can be registered again.
 * shortcut: retain 32 results per data object; a new result replaces the oldest.
 */
export function memoLayout<G>(data: object, options: object, layout: () => G, limit = 32): G {
  return withPlanInputs(() => {
  const finish = (value: G): G => {
    const geometry = value as Geometry;
    if (isPlanned(geometry)) return ((options as LayoutOptions)[PLAN_ONLY]
      ? { ...value, warnings: [...geometry.warnings] } : materializeLayout(geometry)) as G;
    // A width trial reads the compiled data. Its mutable geometry and diagnostics still belong to the trial.
    const widthTrial = (options as LayoutOptions)[PLAN_ONLY] && (options as { [WIDTH_PROBE]?: string })[WIDTH_PROBE] === TABLE_WIDTH_TEST;
    return copyPlannedValue(value, widthTrial ? new Map([[geometry.derived, geometry.derived]]) : undefined);
  };
  if (typeof (options as { theme?: unknown }).theme === 'string') return finish(layout());
  const { [PLAN_ONLY]: _plan, ...answerOptions } = options as LayoutOptions;
  const key = layoutKey(data, answerOptions);
  // Temporary width tests must not evict a complete plan at the width a host will retry.
  if ((options as { [WIDTH_PROBE]?: string })[WIDTH_PROBE] === TABLE_WIDTH_TEST) {
    return finish(requestMemo(data, 'table-width-trial:' + key, layout));
  }
  let byKey = layouts.get(data);
  if (!byKey) layouts.set(data, byKey = new Map());
  if (byKey.size >= limit && !byKey.has(key)) byKey.delete(byKey.keys().next().value!);
  if (!byKey.has(key)) byKey.set(key, layout());
  return finish(byKey.get(key) as G);
  });
}

export { layoutKey } from '../../layoutPlan';

/**
 * With the ladder, a table reports one minimum
 * width at every frame width. The floor a layout measures is in the type
 * class of its own frame, and a narrower class draws smaller type, so a
 * 1,200 px frame would measure 715 px where the table draws at 704. The floor is
 * laid out again at the width it names until it names itself. A grid panel
 * keeps the floor of its own frame.
 */
export function classFloor<D extends object, O extends Omit<TableOptions, 'variant'>, G extends Geometry<TableMarks, object>>(
  layout: (data: D, options: O) => G, data: D, options: O, geometry: G,
): G {
  if (geometry.refused || !geometry.sizing || panelTypeClass(options) !== undefined) return geometry;
  const sizing = geometry.sizing;
  if (sizing.minWidth >= geometry.size.width || typeWidthClass(sizing.minWidth) === typeWidthClass(geometry.size.width)) return geometry;
  // At the height the fix names: a frame too short for the rows refuses there, and the floor must hold at its fix.
  const height = Math.max(geometry.size.height, sizing.minHeight);
  let byKey = classFloors.get(data);
  if (!byKey) classFloors.set(data, byKey = new Map());
  // The registry lays a table out several times per request; the floor is cached per data and options.
  const key = layoutKey(data, { ...options, size: [sizing.minWidth, typeWidthClass(geometry.size.width), height] });
  if (byKey.size >= 32 && !byKey.has(key)) byKey.delete(byKey.keys().next().value!);
  let floor = byKey.get(key);
  if (floor === undefined) {
    floor = sizing.minWidth;
    for (let pass = 0; pass < 3 && typeWidthClass(floor) !== typeWidthClass(geometry.size.width); pass++) {
      // The regular floor: the tight rung only draws where a request misses it, and probing it here cost every fitting table 3-4 layouts.
      const probe = layout(data, { ...options, size: { width: floor, height }, [SIZING_ONLY]: true, [REGULAR_SPACING]: true });
      if (probe.refused || !probe.sizing || probe.sizing.minWidth >= floor) break;
      floor = probe.sizing.minWidth;
    }
    byKey.set(key, floor);
  }
  if (floor !== sizing.minWidth) geometry.sizing = { ...sizing, minWidth: floor };
  return geometry;
}

const classFloors = new WeakMap<object, Map<string, number>>();
function prepareTableView(data: TableData, options: TableOptions, table: ResolvedTable) {
  // The totals-only step of a depth control: every level-0 data row
  // goes with its subtree and the totals and section headings stay.
  const dataRows = visibleRows(table, undefined, expansionRootsHidden(table, options.expansion));
  // A table with no data row draws one row under its head that says so; the React grid draws the same row.
  const rows = hasNoDataRows(table) ? [...dataRows, emptyMessageRow(table, DEFAULT_EMPTY_MESSAGE)] : dataRows;
  const expandedIds = openParentIds(rows);
  // Column widths follow the full data set: every authored row before topN
  // folds it (collapsed rows included), plus the rows topN generates. Another
  // sort, topN or expansion then keeps every column in place, unless a
  // generated rest label is wider than every authored one.
  const fullRows = options.topN ? resolvedForSize(data, { ...options, topN: undefined }).table.rows : table.rows;
  const fullIds = new Set(fullRows.map((row) => row.id));
  const widthRows = [...fullRows, ...table.rows.filter((row) => !fullIds.has(row.id)), ...rows.filter((row) => !fullIds.has(row.id) && !table.rows.includes(row))];
  const cols = visibleColumns(table);
  const spans = groupSpans(table, cols);
  /**
   * Runs of neighbouring banded columns. A band on the columns
   * themselves is how a block inside a group gets its ground: the FY-to-date
   * pair at the end of a twelve-month group is a band, and a group of its
   * own there would split the toggle that covers the fiscal year.
   */
  const bandedColumnRuns: { columnIds: Id[] }[] = [];
  for (const col of cols) {
    if (col.band !== true) continue;
    const previous = bandedColumnRuns[bandedColumnRuns.length - 1];
    const neighbour = previous !== undefined
      && cols[cols.indexOf(col) - 1]?.id === previous.columnIds[previous.columnIds.length - 1];
    if (neighbour) previous!.columnIds.push(col.id);
    else bandedColumnRuns.push({ columnIds: [col.id] });
  }

  return { dataRows, rows, expandedIds, fullRows, widthRows, cols, spans, bandedColumnRuns,
    heatLanes: heatRanges(cols, rows), arrowShapes: arrowKey(cols, rows, options.locale?.language), notes: tableFootnotes(table, rows, cols, options.locale?.language),
    textColumns: cols.filter(col => col.kind === 'rowLabel' || col.kind === 'text'),
    statusColumns: cols.filter(col => col.kind === 'status'),
  };
}

const tableViews = new WeakMap<ResolvedTable, { key: string; view: ReturnType<typeof prepareTableView> }>();

/** The visible semantic structure is shared across every numeric frame and spacing probe. */
function tableA11y(options: TableOptions, rowCount: number, columnCount: number): Geometry['a11y'] {
  return a11yDescription(options, chartString(options, 'tableTitle'), false, {
    counts: [structureCount('rows', rowCount, undefined, options), structureCount('columns', columnCount, undefined, options)],
  });
}

function sharedTableView(data: TableData, options: TableOptions, table: ResolvedTable) {
  const key = layoutKey(data, { expansion: options.expansion, topN: options.topN });
  let known = tableViews.get(table);
  if (!known || known.key !== key) tableViews.set(table, known = { key, view: prepareTableView(data, options, table) });
  // Note kinds live for one layout, and a shared view outlives it: mark its notes again for this layout.
  known.view.notes.forEach(disclosureNote);
  return known.view;
}

type TableFrame = { frame: ReturnType<typeof solveFrame>; claims: OccupiedClaim[] };
const tableFrames = new WeakMap<ResolvedTable, Map<string, TableFrame>>();

type TableFrameContent = Omit<Parameters<typeof solveFrame>[0], 'size' | 'margin' | 'footerInset'> & { footnotes: string[] };

/** Text, legend and theme are constant over a candidate's frame trials. */
function prepareTableFrames(table: ResolvedTable, content: TableFrameContent) {
  const furniture = optionKey(content);
  let frames = tableFrames.get(table);
  if (!frames) tableFrames.set(table, frames = new Map());
  return (size: Size, margin: Margin, inset: number, notes: string[]): TableFrame => {
    const key = `${layoutStepKey()}:${staticFrame.pinned}:${staticFrame.live}:${size.width}:${size.height}:${margin.top}:${margin.right}:${margin.bottom}:${margin.left}:${inset}:${notes.length ? JSON.stringify(notes) : ''}:${furniture}`;
    let plan = frames.get(key);
    if (!plan) {
      const claims: OccupiedClaim[] = [];
      const frame = solveFrame({ ...content, size, margin, footerInset: inset,
        footnotes: notes.length ? [...content.footnotes, ...notes] : content.footnotes }, collectFrameClaims(claims));
      plan = { frame, claims };
      if (frames.size >= 64) frames.delete(frames.keys().next().value!);
      frames.set(key, plan);
    }
    return plan;
  };
}

/**
 * The compact retry gives a section's air back only under a pinned height: at an open height the frame grows to the rows.
 * A prepared candidate reads it, so the candidate key carries it.
 */
function givesSectionAir(options: LayoutOptions): boolean {
  return options[COMPACT_RETRY] !== undefined && !heightOmitted(options.size) && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height !== false;
}

function prepareTableCandidate(
  authoredData: TableData, options: LayoutOptions, initialResolved: ReturnType<typeof resolveTable>,
) {
  const tight = options[TIGHT_SPACING]?.columns === true;
  const tightRows = options[TIGHT_SPACING]?.rows === true;
  const sectionAirGiven = givesSectionAir(options);
  const measure = tableTextMeasure(options.measure ?? defaultMeasurer);
  const data = authoredData;
  const resolved = initialResolved;
  let warnings: LintWarning[] = [...resolved.warnings];
  const theme = resolveSemanticPaletteTheme(
    chartTheme(options),
    options.palette,
    warnings,
  );
  // Reserve whole pixels so fractional rules keep the table tracks aligned.
  const ruleSpace = Math.ceil(strokeToken(theme, 'hair'));
  // `table.section.rule`: a heavy rule in the text ink (twice the rule
  // stroke) under a section label, or the row hairline. It sits inside the
  // section row, which reserves its whole pixels.
  const heavySectionRule = theme.table?.section?.rule !== 'hair';
  // `table.sectionPad`: the air above and below every section label; it replaces the row air and `spaceBefore`.
  const sectionPad = theme.table?.sectionPad;
  /** The quiet rule between body rows, under a column-group heading and down a column divider. */
  const rowRuleWidth = theme.table?.ruleWidths?.row ?? strokeToken(theme, 'hair');
  const sectionRuleWidth = heavySectionRule ? 2 * strokeToken(theme, 'rule') : rowRuleWidth;
  const sectionRuleSpace = Math.ceil(sectionRuleWidth);
  const table = resolved.table;
  const { dataRows, rows, expandedIds, fullRows, widthRows, cols, spans, bandedColumnRuns, heatLanes, arrowShapes, notes: tableNotes, textColumns, statusColumns } = sharedTableView(data, options, table);

  /**
   * The empty track a column group stands off by: 16 px between
   * the metric blocks of a cohort grid. It carries no cell, so nothing is
   * drawn in it and the hover of the block beside it stops at its edge.
   */
  const spacerBefore = new Map<Id, number>();
  for (const group of table.columnGroups) {
    if (group.spacer === undefined || group.spacer <= 0) continue;
    const first = cols.find((col) => group.columnIds.includes(col.id));
    if (first === undefined || first.id === cols[0]?.id) continue;
    spacerBefore.set(first.id, tight ? Math.min(group.spacer, TIGHT_PAD * 2) : group.spacer);
  }
  /**
   * The room the spacers take beside the tracks. Every test of the
   * table's width against its plot counts them, and so do the widths it
   * reports: `cohort-heat-blocks` drew 1,080 px into a 1,056 px plot with no
   * warning, because only its columns were counted.
   */
  const spacerTotal = [...spacerBefore.values()].reduce((a, b) => a + b, 0);
  /**
   * Heat-only mode: the grounds carry the reading and the figures
   * come off, so a sixty-column triangle fits one screen. The heads keep
   * their labels and the a11y table keeps every number. Only a column that
   * carries a heat lane drops its figures: the core columns beside the
   * matrix keep theirs, and so does a total row, which takes no ground to
   * read. A table with no heat column keeps them all, since the option
   * parse can be skipped on the way here.
   */
  const figures = printsFigures(options.figures, cols);
  // A heat-only matrix (`figures: false`) keeps the quiet grid hairline: a visible rule would stripe its thin cells.
  const rowRule: { paint: Paint; width: number } = figures ? { paint: tableRuleInk(), width: rowRuleWidth } : { paint: { token: 'grid' }, width: strokeToken(theme, 'hair') };
  if (options.figures === false && figures) {
    warnings.push({
      code: 'figures-need-heat',
      severity: 'warn',
      message: "figures: false needs a heat column, and this table draws none, so it prints its figures",
      field: ['options', 'figures'],
      suggest: "Remove figures: false, or give a column a heat lane in options.encodings.",
    });
  }

  // Horizontal cell air: the column-count default, or the px an author
  // names for a board with tighter tracks.
  const initialCellPadX = cellPadStart(options.cellPadX) ?? trackCellPadX(cols.length);
  // A lane cut at fixed edges names them in one row above the grid.
  // `legend: 'none'` drops the row: a host that draws its own key
  // for the same scale would otherwise show two.
  const keyless = options.legend === 'none';
  // One lane per heat column, derived where both surfaces can ask for it.
  const heatEntries = heatKey(cols, heatLanes, theme, options.strings, options.locale?.language);
  // The arrow shapes a table draws, keyed in the same row.
  if (keyless) legendOff(warnings, 'table', [...heatEntries, ...arrowShapes].map((entry) => entry.label));
  const keyEntries = keyless ? [] : heatEntries;
  const arrowEntries = keyless ? [] : arrowShapes;
  const authored = authoredNotes(options);
  const surface = resolveSurface(theme);
  // ---- the level ladder ----
  // Every step is derived from `theme.type`, never written as a literal: a
  // level reads as one step down from its parent in size, weight and indent,
  // which is the whole hierarchy signal the table uses besides the ground.
  const density = options.density ?? 'regular';
  const language = presetLanguage(options.variant);
  const ladder = levelLadder(theme, density, options.target, textScaleOf(options));
  if (tightRows) {
    ladder.pad = () => 1;
    ladder.totalPad = 1;
    if (ladder.rowHeight !== undefined) ladder.rowHeight = ladder.lineBox(ladder.label) + 2;
  }
  const { lineBox, pad: levelPad } = ladder;
  const strong = strongRows(theme, table.rows, options[STRONG_PARENTS]);
  const widthViewBase = {
    columns: cols, rows, widthRows, fullRows, spacerTotal,
    headLines: options[HEAD_LINES], subLines: options[SUB_LINES], headGlue: options[HEAD_LOOSE] !== true,
  };
  const preparedWidth = prepareTableWidthFit(table, theme, measure, options, widthViewBase);
  // Height settlement and width verification revisit the same horizontal tracks. Only a
  // fixed height can appear in the width warning's suggested repair.
  const recentWidths: { available: number; canvasWidth: number; warningHeight?: number; probe: boolean; plan: TableWidthRungPlan | TableWidthMiss }[] = [];
  function widthsAt(available: number, frame: LayoutOptions, size: Size, probe?: TableWidthProbe) {
    const heightOpen = (frame as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false || heightOmitted(frame.size);
    const warningHeight = heightOpen ? undefined : size.height;
    const partial = probe !== undefined;
    const previous = recentWidths.find(entry => entry.available === available && entry.canvasWidth === size.width
      && entry.warningHeight === warningHeight && entry.probe === partial);
    if (previous) return previous.plan;
    const plan = preparedWidth(available, frame, probe);
    if (recentWidths.length === 2) recentWidths.shift();
    recentWidths.push({ available, canvasWidth: size.width, warningHeight, probe: partial, plan });
    return plan;
  }
  function prepareRows(options: LayoutOptions, widthPlan: TableWidthRungPlan, size: Size, plot: Rect) {
    const gridX = Math.round(plot.x);
    const cellPadX = widthPlan.cellPadX;
    const padEnd = (col: ResolvedColumn): number => cellPadEnd(options, cellPadX, col) + (widthPlan.hangs.get(col.id) ?? 0);
    const { fonts, regularFonts, columnHeaderText, cellFont, indentStep, rowIndent, hasChanges: hasChangesById } = widthPlan;
  // Status labels cut to their track, by column, with the rows of a label drawn as the square alone: the notes list names each in full.
  const statusCuts = new Map<Id, Map<string, { shown: string; full: string; rows: string[] }>>();
  const statusFits = new Map<string, Map<string, { text: string; title?: string } | null>>();
  const rowFont = (role: RowRole, level: number, hasChildren: boolean, hasChanges = false): FontSpec =>
    ladderRowFont(theme, ladder, regularFonts, role, level, hasChildren, hasChanges);
  // Theme conventions for the ink: the section heading's colour, and
  // whether an ofWhich row whispers or keeps the text colour.
  const sectionInk = theme.table?.section?.ink;
  const ofWhichMuted = theme.table?.ofWhich !== 'ink';
  /**
   * The one place a row height is computed: the line box of the
   * row's own step plus its own air, plus the rule under it. A total is
   * closed above and below, so it carries both.
   */
  function rowHeight(row: ResolvedRow): number {
    if (row.role === 'total' && row.kind !== 'result' && row.kind !== 'driver') {
      // A total is closed above and below, so it carries both rules.
      return ladder.totalPad * 2 + lineBox(fonts.total.size) + 2 * ruleSpace;
    }
    if (row.role === 'section') {
      // A section after other rows opens a new block: `table.section.spaceBefore` of air
      // (default one body line box) above its label, inside the row so bands and grounds run on.
      // The first row under the head takes a quarter line box (never more), so its label has
      // at least the air above that its pad and rule give it below.
      // The compact and tight retries of a pinned height that misses give the air back before the table refuses.
      if (tightRows || sectionAirGiven || sectionPad !== undefined) return sectionNatural();
      const space = theme.table?.section?.spaceBefore ?? lineBox(ladder.label);
      return sectionNatural() + Math.round(row.id === rows[0]?.id ? Math.min(space, lineBox(ladder.label) / 4) : space);
    }
    const pad = levelPad(row.step, strongRow(strong, row));
    // A matrix density is a fixed pitch: the row takes it whatever its
    // level, and the 1 px rule under it is the grid's own gap.
    // Heat-only: the 14 px cell of the board, or the line box the resolved
    // face needs where the width class stepped the type up.
    if (!figures) return Math.max(HEAT_ONLY_ROW_H, lineBox(ladder.size(0)));
    if (ladder.rowHeight !== undefined) return ladder.rowHeight + inlineBlock(row).extra;
    return pad * 2 + lineBox(rowFont(row.role, row.step, row.hasChildren, hasChangesById.size > 0 && hasChangesById.has(row.id)).size) + ruleSpace
      + inlineBlock(row).extra;
  }
  /** A section heading's own box: its line and air, and the rule under it. */
  function sectionNatural(): number {
    return (sectionPad?.top ?? levelPad(1, false)) + (sectionPad?.bottom ?? levelPad(1, false)) + ladder.sectionBox(fonts.section.size) + sectionRuleSpace;
  }
  /** The id of the row-label column, where a row's note prints under its label. */
  const labelColumnId = cols.find((col) => col.kind === 'rowLabel')?.id;
  /**
   * The note under a row's label. It is not a second word on the
   * label's line: "$k" sits under "Revenue (net)" on the ladder's inline
   * step, so the label column stops paying for both on one line.
   */
  function labelNoteOf(row: ResolvedRow): string | undefined {
    if (labelColumnId === undefined || row.role === 'section') return undefined;
    return row.cells[labelColumnId]?.note;
  }
  /**
   * The lines a row prints inside its own cells and what they cost it: one
   * gap under the value, then a line box each. A row-label note
   * takes the first of those boxes, so the change lines stay level across
   * the row. A row without either pays nothing and keeps the height the
   * ladder gave it.
   */
  const inlineBlocks = new Map<ResolvedRow, ReturnType<typeof inlineBlock>>();
  function inlineBlock(row: ResolvedRow): {
    lines: ResolvedRow[]; note?: string; box: number; extra: number; noteSlots: Map<Id, number>;
  } {
    const cached = inlineBlocks.get(row);
    if (cached !== undefined) return cached;
    const lines = visibleInlineRows(row, options.inlineVisibility, expandedIds);
    const box = ladder.inlineBox(Math.max(ladder.inlineSize(), lines.length ? changeLineFont(theme, ladder, row.step).size : 0));
    const note = labelNoteOf(row);
    const base = note === undefined ? 0 : 1;
    let stacked = base + lines.length;
    // A note in a `noteLine` column is a line of its own. It takes
    // the first slot where this cell's change lines hold no value: a
    // year-to-date block has no month before it, so its month-on-month line
    // reads n/a in every row, and that is the slot the board's "sum"
    // belongs in. Where every line of the cell holds a value, or the row
    // prints no line at all, the note takes the next slot and the row pays
    // one inline line for it.
    const noteSlots = new Map<Id, number>();
    for (const col of cols) {
      if (col.noteLine !== true || col.kind === 'rowLabel') continue;
      if (row.cells[col.id]?.note === undefined) continue;
      const slot = base + noteLineIndex(lines, col.id);
      noteSlots.set(col.id, slot);
      stacked = Math.max(stacked, slot + 1);
    }
    const block = {
      lines, ...(note === undefined ? {} : { note }), box, noteSlots,
      extra: stacked === 0 ? 0 : ladder.inlineGap + stacked * box,
    };
    inlineBlocks.set(row, block);
    return block;
  }
  const inlineFont = (level: number, signed: boolean): FontSpec => ladderInlineFont(theme, ladder, level, signed);
  /** The room a row's unit affix takes on its label's line. */
  function affixRoom(row: ResolvedRow, font: FontSpec): number {
    if (row.unitAffix === undefined || labelOnlyRow(row, expandedIds)) return 0;
    return theme.table?.qualifier === undefined ? measure(` ${row.unitAffix}`, inlineFont(row.step, false)).width
      : measure(row.unitAffix, qualifierFont(font, theme)).width + (theme.table.qualifier.gap ?? 4);
  }

  function noteStatusCut(col: ResolvedColumn, row: ResolvedRow, shown: string, full: string): void {
    let cuts = statusCuts.get(col.id);
    if (!cuts) statusCuts.set(col.id, cuts = new Map());
    // One entry per label: a square alone names its rows.
    const key = `${shown}\0${full}`;
    const cut = cuts.get(key) ?? { shown, full, rows: [] };
    cuts.set(key, cut);
    if (shown === '' && !cut.rows.includes(row.label)) cut.rows.push(row.label);
  }
  /**
   * A status label cut for its track. All labels of the column are cut together, so two
   * labels never share one cut: a cut that would read like another takes `distinctCut`,
   * and of labels that still share a cut only the shortest prints it.
   */
  function statusFit(col: ResolvedColumn, label: string, font: FontSpec, room: number, trackRoom: number): { text: string; title?: string } | null {
    const key = `${col.id}\0${room}\0${trackRoom}`;
    let fits = statusFits.get(key);
    if (fits === undefined) {
      // Every row of the column, visible or not, so an expand, sort or topN step keeps each cut.
      const labels = [...new Set(widthRows.flatMap((row) => {
        const cell = row.cells[col.id];
        return cell?.kind === 'status' && cell.state === 'value' ? [cell.displayed] : [];
      }))];
      fits = new Map(labels.map((text) => {
        const fit = fitStatusLabel(text, font, room, trackRoom, measure);
        const distinct = fit?.title === undefined ? undefined : distinctCut(text, [fit.text], labels, font, room, measure);
        // A cut with no leading letter ("…limited") reads as nothing: the mark draws alone. A label's own leading "…" is not the cutter's.
        const cut = distinct === undefined ? fit : { text: distinct, title: text };
        return [text, cut && cut.text !== text && cut.text.slice(text.startsWith('…') ? 1 : 0).startsWith('…') ? null : cut];
      }));
      // Of labels that share a cut, the shortest keeps it; the others draw the square, named in the notes.
      const keeper = new Map<string, string>();
      for (const [text, fit] of fits) {
        const kept = fit?.title === undefined ? undefined : keeper.get(fit.text);
        if (fit?.title !== undefined && (kept === undefined || text.length < kept.length)) keeper.set(fit.text, text);
      }
      for (const [text, fit] of fits) if (fit?.title !== undefined && keeper.get(fit.text) !== text) fits.set(text, null);
      statusFits.set(key, fits);
    }
    const fit = fits.get(label);
    return fit === undefined ? fitStatusLabel(label, font, room, trackRoom, measure) : fit;
  }

  // ---- geometry: header band + rows ----
  const hasGroups = table.columnGroups.length > 0;
  // A group may keep its meaning and draw no heading; where none
  // draws one, the head has no group row to pay for.
  const headsDrawn = options.columnHeads !== false;
  const hasGroupHeads = headsDrawn && table.columnGroups.some((g) => g.heading !== false);
  // The header band is its text plus the constant 7 px gap to the rule below
  // it — the gap must not drift with density, and the band
  // keeps no dead air above the text.
  // The head block's air, where the theme names it: above the head
  // text and between it and the rule, above the group heading and under its
  // hairline. Unset, the head keeps the constant 7 px gap and no top air,
  // and the group row its 9 px. The faces reserve the line box the grid
  // paints.
  // The compact fallback and the lean-head rung keep the head at its least
  // air, and never give a theme with less air more.
  const leanHead = options[HEAD_AIR_MIN] === true || options[COMPACT_RETRY] !== undefined;
  const headPadTop = tightRows || leanHead ? 0 : theme.table?.headPad?.top ?? 0;
  const themeHeadBottom = theme.table?.headPad?.bottom ?? HEADER_RULE_GAP;
  const headPadBottom = tightRows ? 2 : leanHead ? Math.min(themeHeadBottom, HEADER_RULE_GAP) : themeHeadBottom;
  const themeGroup = themeGroupPad(theme);
  const groupPad = tightRows ? { top: 2, bottom: 2 }
    : leanHead && themeGroup !== undefined && groupAirAboveLeast(themeGroup, ruleSpace) ? undefined : themeGroup;
  const headRoom = (col: ResolvedColumn) => Math.max(1, Math.round(widthAt(widthPlan, col.id)) - cellPadX - padEnd(col) - (col.kind === 'rowLabel' ? rowIndent(0) : 0));
  // The last height step takes a larger row-label head back to the size of the other heads before the table misses.
  const headFace = (col: ResolvedColumn): FontSpec => {
    const own = columnHeadFont(col, theme, fonts);
    return options[SUB_LINES] !== undefined && own.size > fonts.header.size ? fonts.header : own;
  };
  // The head text glues a short last word to the one before it; the drawn lines print a plain space.
  // A track squeezed below the glued head takes the head broken at its last space.
  const headerFits = new Map(cols.map(col => {
    const text = columnHeaderText(col);
    const headFit = (head: string) => fitText(head, headFace(col), headRoom(col), Infinity, measure, { target: options.target, typeRole: 'axis' });
    let fit = headFit(text);
    if (fit.title !== undefined && text.includes('\u00a0')) fit = headFit(text.replace(/\u00a0/g, ' '));
    return [col.id, { ...fit, lines: fit.lines.map((line) => line.replace(/\u00a0/g, ' ')) }];
  }));
  // The sub-label keeps inside the same cell air as the label above it, so
  // neighbouring heads keep the column gap: it wraps at a space, and a word
  // wider than the track takes the label's cut ("4 weeks before" over an
  // authored 84 px track ran into the head beside it).
  // A row-label head without a label draws nothing, so its sub-label keeps
  // one line of height instead of wrapping into blank lines.
  const subFits = new Map(cols.flatMap(col => col.subLabel === undefined ? [] : [[col.id, fitText(col.subLabel, fonts.sub,
    headRoom(col), !col.label && col.kind === 'rowLabel' ? 1 : options[SUB_LINES] ?? Infinity, measure, { target: options.target, typeRole: 'axis' })] as const]));
  // A second head line: the weekday under a date, the ISO week
  // under a week start. The head row pays one micro line box per sub-label
  // line and every PRIMARY label keeps the same baseline, whether its own
  // column carries a sub-label or not.
  const subRatio = theme.table?.head?.subLabel?.lineHeight;
  const headerSubH = subFits.size === 0 ? 0
    : maxOf([...subFits.values()].map(fit => (subRatio === undefined ? lineBox(fonts.sub.size) : lineBoxAt(fonts.sub.size, subRatio)) + (fit.lines.length > 1 ? (fit.h * (fit.lines.length - 1)) / fit.lines.length : 0)));
  // How far a row-label head on the sub-label line (`table.head.rowLabel.line`) hangs into that line.
  const labelHeadDrop = (col: ResolvedColumn): number => col.kind === 'rowLabel' && theme.table?.head?.rowLabel?.line === 'last' && col.subLabel === undefined
    ? Math.min(headFace(col).size * 1.2, headerSubH) : 0;
  const headerTextH = Math.max(fonts.header.size * 1.2, maxOf(cols.map(col => !col.label && col.kind === 'rowLabel' ? 0 : headerFits.get(col.id)!.h - labelHeadDrop(col))));
  const headerLabelH = !headsDrawn ? 0 : headPadTop + Math.max(ladder.headBox(fonts.header.size), headerTextH) + headerSubH + headPadBottom + ruleSpace;
  const colX = new Map<Id, { x: number; w: number }>();
  let x = gridX;
  for (const col of cols) {
    // An empty track before a metric block: the block stands off
    // its neighbour by 16 px and draws no cell there, so nothing else
    // moves and the group heading centres over its own columns.
    x += spacerBefore.get(col.id) ?? 0;
    const w = Math.round(widthAt(widthPlan, col.id));
    colX.set(col.id, { x, w });
    x += w;
  }
  // A heading wider than its block wraps inside it, and the group row grows by the extra lines.
  // Every rule keeps one height, so a one-line heading sits on its rule beside a wrapped one.
  const groupWraps = new Map<Id, NonNullable<ReturnType<typeof groupHeadingWrap>>>();
  if (hasGroupHeads) {
    for (const [groupIndex, g] of table.columnGroups.entries()) {
      if (spans[groupIndex]!.span === 0 || g.heading === false) continue;
      const tracks = g.columnIds.filter((columnId) => colX.has(columnId)).map((columnId) => colX.get(columnId)!);
      const from = Math.round(Math.min(...tracks.map((track) => track.x)) + cellPadX);
      const to = Math.round(Math.max(...tracks.map((track) => track.x + track.w)) - cellPadX);
      const wrap = groupHeadingWrap(g, groupHeadingFaces(fonts.group), measure, to - from);
      if (wrap !== undefined) groupWraps.set(g.id, wrap);
    }
  }
  const groupLineCount = (id: Id) => {
    const wrap = groupWraps.get(id);
    return wrap === undefined ? 1 : wrap.label.length + (wrap.note === undefined ? 0 : 1);
  };
  const groupLines = Math.max(1, ...[...groupWraps.keys()].map(groupLineCount));
  const groupLineH = fonts.group.size * (fonts.group.lineHeight ?? 1.2);
  const groupExtraH = Math.ceil((groupLines - 1) * groupLineH);
  const headerGroupH = !hasGroupHeads ? 0
    : groupExtraH + (groupPad === undefined ? ladder.headBox(fonts.group.size) + 9
      : groupPad.top + ladder.headBox(fonts.group.size) + ruleSpace + groupPad.bottom);
  const headerH = headerGroupH + headerLabelH;
  // The rule spans the group's columns by default, so it says which columns the heading covers; 'label' underlines the heading text alone.
  const spanRule = (options.groupRule ?? 'span') === 'span';
  const groupAlign = options.groupAlign ?? 'center';

  const tableW = x - gridX;
  /**
   * How far a row reaches. 'tracks' stops its ground and its rules
   * where the last column ends. 'frame' runs them to the plot's right edge
   * when the columns end short of it, and to the canvas edge where the
   * author set a right margin: the margin insets the columns, not the rows.
   * A table wider than its plot keeps its own width.
   */
  // An authored left margin insets the columns the same way, and under
  // 'frame' the rows reach the canvas edge through it.
  const rowX = options.rowExtent === 'frame' && (options.margin?.left ?? 0) > 0 ? 0 : gridX;
  // Where frame fill leaves room beside a capped table, the room stays outside it and the rules end at the last track.
  // An explicit rowExtent 'frame' is the author's ask and keeps rows to the frame.
  const filledShort = options.rowExtent === undefined && options.frameFill !== 'none' && Math.floor(plot.w - tableW) >= 1;
  const rowToFrame = (options.rowExtent ?? 'frame') === 'frame';
  const rowW = rowToFrame && !filledShort
    ? Math.max(tableW + gridX - rowX, (options.rowExtent === 'frame' && (options.margin?.right ?? 0) > 0 ? size.width : Math.round(plot.x + plot.w)) - rowX)
    : tableW + gridX - rowX;

  // Prose cells wrap to two lines and their row grows; an ellipsis is the
  // last resort, never the first: a readout column that reads
  // "Price carry-over compensating…" fails the reader. A `wrap: true`
  // column takes as many lines as its text needs. Row labels follow the
  // same order: wrap before any cut.
  const wrappedLines = new Map<string, string[]>();
  const cutTitles = new Map<string, string>();
  const rowExtra = new Map<Id, number>();
  /** The height a row label's second line and own-line unit add above the row's inline lines. */
  const labelHead = new Map<Id, number>();
  /** Rows whose unit affix sits on its own line under the label (the order before a cut). */
  const affixBelow = new Set<Id>();
  // Only cut labels need the other entries in the single row-label column.
  let labels: string[] | undefined;
  const labelTexts = (id: Id) => labels ??= rows.flatMap(row => row.role === 'section' ? [] : [row.cells[id]?.displayed ?? '']);
  for (const row of rows) {
    // A section heading spans the table and wraps to two lines before its cut, so
    // "GROWTH FROM FIRST…" never prints beside free table width.
    const sectionCell = row.role === 'section' && labelColumnId !== undefined ? row.cells[labelColumnId] : undefined;
    if (labelColumnId !== undefined && sectionCell?.displayed) {
      const font = cellFont(sectionCell);
      const text = theme.table?.section?.case === 'asis' ? sectionCell.displayed : sectionCell.displayed.toUpperCase();
      const badgeW = row.badge === undefined ? 0 : Math.round(measure(row.badge.text, fonts.chip).width + 2 * CHIP_PAD_X) + BADGE_GAP;
      const room = tableW - (colX.get(labelColumnId)!.x - gridX) - 2 * cellPadX - rowIndent(indentStep(sectionCell)) - affixRoom(row, font) - badgeW;
      if (measure(text, font).width > room) {
        const wrap = fitText(text, font, Math.max(room, 20), 2, measure, { target: options.target, typeRole: 'label' });
        const key = tableCellKey(row.id, labelColumnId);
        wrappedLines.set(key, wrap.lines);
        if (wrap.title !== undefined) cutTitles.set(key, wrap.title);
        if (wrap.lines.length > 1) rowExtra.set(row.id, Math.ceil((wrap.lines.length - 1) * font.size * 1.2));
      }
    }
    for (const col of textColumns) {
      const rowLabel = col.kind === 'rowLabel' && row.role !== 'section';
      if (col.kind !== 'text' && !rowLabel) continue;
      const cell = row.cells[col.id];
      if (!cell || !cell.displayed) continue;
      const font = cellFont(cell);
      const w = colX.get(col.id)!.w;
      const indent = cell.kind === 'rowLabel' ? rowIndent(indentStep(cell)) : 0;
      const room = w - cellPadX - padEnd(col) - indent
        - (cell.note && cell.kind !== 'rowLabel' && col.noteLine !== true ? measure(` ${cell.note}`, fonts.note).width : 0);
      const affix = cell.kind === 'rowLabel' ? affixRoom(row, font) : 0;
      const textW = measure(cell.displayed, font).width;
      // A wrapping text cell keeps the author's line breaks, also where the whole text would fit on one line.
      const authoredBreak = col.kind === 'text' && col.wrap === true && cell.displayed.includes('\n');
      if (textW <= room - affix && !authoredBreak) continue;
      // The order before a cut: the name wraps with its unit behind the last
      // word, then the unit takes its own line under the name; the row grows
      // for both, so the lines under the label move down with it. A cut is the
      // last resort and keeps the full name as its title.
      // Lines under the label without a label of their own leave their slots free: the label's
      // extra lines sit in them and the row grows only for the rest.
      const slack = rowLabel && !inlineBlock(row).lines.some((line) => line.label !== '') ? inlineBlock(row).extra : 0;
      const limit = options.rowLabelLines ?? 2;
      // A row label takes `rowLabelLines` and breaks after _ - / . too, so a long campaign name wraps.
      const wrap = rowLabel
        ? fitText(cell.displayed, font, Math.max(room, 20), limit, measure, { target: options.target, typeRole: 'label', breakAfter: true })
        : fitText(cell.displayed, font, Math.max(room, 20), col.kind === 'text' && col.wrap ? Infinity : 2, measure, { target: options.target, typeRole: 'label' });
      let unitHead = 0;
      if (affix > 0) {
        const end = wrap.lines[wrap.lines.length - 1]!, cut = end.lastIndexOf(' ');
        const unitFits = (line: string) => wrap.title === undefined && measure(line, font).width <= room - affix;
        // The last word goes down to its unit where one more line is free. A name on one line is not
        // broken for a unit of several words, which reads well on a line of its own.
        const breaks = wrap.lines.length > 1 || !row.unitAffix!.includes(' ');
        if (!unitFits(end) && breaks && cut > 0 && wrap.lines.length < limit && unitFits(end.slice(cut + 1))) {
          wrap.lines = [...wrap.lines.slice(0, -1), end.slice(0, cut), end.slice(cut + 1)];
        } else if (!unitFits(end)) {
          affixBelow.add(row.id);
          unitHead = Math.ceil((theme.table?.qualifier === undefined ? inlineFont(row.step, false) : qualifierFont(font, theme)).size * 1.2);
        }
      }
      const last = rowLabel && wrap.title !== undefined
        ? distinctCut(cell.displayed, wrap.lines, labelTexts(col.id), font, Math.max(room, 20), measure, true) : undefined;
      if (last !== undefined) wrap.lines = [...wrap.lines.slice(0, -1), last];
      wrappedLines.set(tableCellKey(row.id, col.id), wrap.lines);
      if (wrap.title !== undefined) cutTitles.set(tableCellKey(row.id, col.id), wrap.title);
      // Whole pixels: the grid stays on integer y and its rules stay crisp.
      const grow = Math.max(0, Math.ceil((wrap.lines.length - 1) * font.size * 1.2) + unitHead - slack);
      if (grow > 0) rowExtra.set(row.id, Math.max(rowExtra.get(row.id) ?? 0, grow));
      if (rowLabel && grow > 0) labelHead.set(row.id, grow);
    }
  }
  const plannedCellText = new Map<string, ReturnType<typeof cellText>>();
  let cuts = 0;
  for (const row of rows) for (const col of statusColumns) {
    const cell = row.cells[col.id];
    if (!cell || col.kind === 'encoding' || (labelOnlyRow(row, expandedIds) && col.kind !== 'rowLabel')) continue;
    const track = colX.get(col.id)!;
    if (cell.kind === 'status' && cell.state === 'value') {
      const square = col.statusMark === 'square' ? statusSquare(fonts.body.size) : undefined;
      const reserve = square ? square.side + square.gap : 2 * CHIP_PAD_X;
      const fit = statusFit(col, cell.displayed, square ? fonts.body : fonts.chip, track.w - cellPadX - padEnd(col) - reserve, track.w - reserve);
      if (fit === null) noteStatusCut(col, row, '', cell.displayed);
      else if (fit.title !== undefined) { noteStatusCut(col, row, fit.text, fit.title); cuts++; }
      continue;
    }
  }
  let cellsFitted = false;
  const plannedCuts = () => {
    if (cellsFitted) return cuts;
    cellsFitted = true;
    for (const row of rows) for (const col of textColumns) {
      const cell = row.cells[col.id];
      const isSection = row.role === 'section';
      if (!cell || col.kind === 'encoding' || (labelOnlyRow(row, expandedIds) && col.kind !== 'rowLabel')) continue;
      const track = colX.get(col.id)!;
      if (col.kind !== 'rowLabel' && col.kind !== 'text') continue;
      const font = cellFont(cell);
      const indent = cell.kind === 'rowLabel' ? rowIndent(indentStep(cell)) : 0;
      const badge = isSection && col.kind === 'rowLabel' ? row.badge : undefined;
      const badgeW = badge === undefined ? 0 : Math.round(measure(badge.text, fonts.chip).width + 2 * CHIP_PAD_X);
      const affixFont = theme.table?.qualifier === undefined
        ? { ...inlineFont(row.step, false), weight: theme.type.label.weight, ...(font.style ? { style: font.style } : {}) }
        : qualifierFont(font, theme);
      const affixWidth = col.kind === 'rowLabel' && row.unitAffix !== undefined && !(row.kind === 'member' && expandedIds.has(row.id))
        ? theme.table?.qualifier === undefined ? measure(` ${row.unitAffix}`, affixFont).width : measure(row.unitAffix, affixFont).width + (theme.table.qualifier.gap ?? 4) : 0;
      const contentW = isSection ? tableW - (track.x - gridX) - 2 * cellPadX : track.w - cellPadX - padEnd(col);
      const maxW = contentW - indent - (badgeW === 0 ? 0 : badgeW + BADGE_GAP) - (affixBelow.has(row.id) ? 0 : affixWidth)
        - (cell.note && col.kind !== 'rowLabel' && col.noteLine !== true ? measure(` ${cell.note}`, fonts.note).width : 0);
      const key = tableCellKey(row.id, col.id);
      const fit = cellText(cell, col.kind, isSection, font, maxW, wrappedLines.get(key), cutTitles.get(key), measure, theme.table?.section?.case);
      plannedCellText.set(key, fit);
      if (fit.title !== undefined) cuts++;
    }
    return cuts;
  };
  const cutNotes = cols.flatMap((col) => {
    const cut = statusCuts.get(col.id);
    const entry = ({ shown, full, rows: named }: { shown: string; full: string; rows: string[] }) => `${shown !== '' ? shown : named.join(', ')} = ${full}`;
    return cut ? [`${col.label}: ${[...cut.values()].map(entry).join('; ')}`] : [];
  });
    return { sectionInk, ofWhichMuted, rowHeight, sectionNatural, inlineBlock, inlineFont, noteStatusCut, statusFit, hasGroups, headsDrawn, hasGroupHeads, headPadBottom, groupPad, headFace, headerFits, labelHeadDrop, subFits, headerSubH, colX, groupWraps, groupLineCount, groupLineH, groupExtraH, headerGroupH, headerH, spanRule, groupAlign, tableW, rowX, rowW, wrappedLines, cutTitles, rowExtra, labelHead, affixBelow, plannedCellText, plannedCuts, cutNotes };
  }
  let previousRows: {
    x: number; y: number; width: number; canvasWidth: number; cellPadX: number; compact: boolean;
    fonts: TableWidthRungPlan['fonts']; widths: readonly number[]; value: ReturnType<typeof prepareRows>;
  } | undefined;
  function rowsAt(options: LayoutOptions, widthPlan: TableWidthRungPlan, size: Size, plot: Rect) {
    const compact = options[COMPACT_RETRY] !== undefined;
    if (previousRows && previousRows.x === plot.x && previousRows.y === plot.y && previousRows.width === plot.w
      && previousRows.canvasWidth === size.width && previousRows.cellPadX === widthPlan.cellPadX
      && previousRows.compact === compact && previousRows.fonts === widthPlan.fonts
      && widthPlan.widths.every((width, index) => previousRows!.widths[index] === width)) return previousRows.value;
    const value = prepareRows(options, widthPlan, size, plot);
    previousRows = { x: plot.x, y: plot.y, width: plot.w, canvasWidth: size.width,
      cellPadX: widthPlan.cellPadX, compact, fonts: widthPlan.fonts,
      widths: widthPlan.widths, value };
    return value;
  }
  const frameLegend = keyEntries.length + arrowEntries.length > 0 ? {
    legend: {
      options: legendRequired(options.legend, warnings, 'table', theme, keyEntries.length > 0 ? 'its heat bands cut at edges no cell prints' : 'its arrow shapes stand for shares no cell prints'),
      items: [
        ...keyEntries.map((entry) => ({ id: entry.id, label: entry.label, paint: entry.fill, key: 'box' as const, stroke: { token: 'grid' as const } })),
        ...arrowEntries.map((entry) => ({ id: entry.id, label: entry.label, paint: { token: 'ink' as const }, key: 'glyph' as const, glyph: entry.glyph })),
      ],
    },
    legendFont: 'footnote' as const,
  } : {};
  const framesByMode = new Map<LayoutOptions['mode'], ReturnType<typeof prepareTableFrames>>();
  function framesFor(options: LayoutOptions) {
    let frameAt = framesByMode.get(options.mode);
    if (!frameAt) {
      frameAt = prepareTableFrames(table, {
        ...frameTextOptions(options),
        unit: tableFrameUnit(table, options),
        // Hidden rows and columns have no mark that can point to a footnote.
        footnotes: [...tableNotes, ...authored],
        numberedFootnotes: authored,
        unreferencedNotes: authored.map((_, i) => i + 1),
        footnoteInk: 'inkMeta',
        ...frameLegend, theme, measure,
      });
      framesByMode.set(options.mode, frameAt);
    }
    return frameAt;
  }
  const preparedWarnings = warnings;
  const liftedByFormatting = resolved !== initialResolved && resolved.lifted;
  return function executeCandidate(options: LayoutOptions, sizingOnly: boolean,
    wantsScene?: (probe: Geometry<TableMarks, TableDerived>) => boolean,
    widthOnlyOnMiss: boolean | 'regular-rung' = false,
  ): Geometry<TableMarks, TableDerived> {
  // A retained formatting variant must still participate in the small-value fallback.
  if (liftedByFormatting) zeroLifts.count++;
  // Views outlive the request's note registry. Every tableFootnotes entry is a
  // disclosure, including when this retained candidate skips view preparation.
  for (const note of tableNotes) disclosureNote(note);
  let size = resolveSize(options.size);
  let engineNotes = options[ENGINE_NOTES] ?? [];
  const frameAt = framesFor(options);
  for (;;) {
  // Each settlement starts with the same semantic warnings. Frame and width
  // warnings belong only to the final numeric frame.
  let warnings = [...preparedWarnings];
  let cellPadX = initialCellPadX;
  const hangOf = (col: ResolvedColumn): number => widthPlan.widthMiss ? 0 : widthPlan.hangs.get(col.id) ?? 0;
  const padEnd = (col: ResolvedColumn): number => cellPadEnd(options, cellPadX, col) + hangOf(col);
  const margin = { ...cardMargin(theme, options.target, size.width), ...options.margin };
  let framePlan = frameAt(size, margin, cellPadX, engineNotes);
  let frame = framePlan.frame;
  let plot = frame.plot;
  // Text drawn on an authored ground, by paint: whether it reads there is decided in the theme it is painted in.
  const groundTexts = new Map<string, Paint>();
  const widthProbe = widthOnlyOnMiss === 'regular-rung' && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.width !== false
    ? { canvasWidth: size.width, footerInset: cellPadX } : undefined;
  let widthPlan = widthsAt(plot.w, options, size, widthProbe);
  if ('widthMiss' in widthPlan) {
    const sizing = tableSizing(size, plot, plot.y, widthPlan.totalW, widthPlan.minimumW);
    if (size.width < sizing.minWidth) {
      const x = Math.round(plot.x), y = Math.round(plot.y);
      return sizingProbe(sizing, {
        table: { x, y, w: widthPlan.totalW, h: 0 }, columns: [], rows: [],
        headerBand: { x, y, w: widthPlan.totalW, h: 0 },
      }, widthPlan.cellPadX);
    }
    // Sizing can round a floor a few ULPs down. A rung the ladder can select needs its complete plan.
    widthPlan = widthsAt(plot.w, options, size) as TableWidthRungPlan;
  }
  cellPadX = widthPlan.cellPadX;
  if (initialCellPadX !== cellPadX) {
    framePlan = frameAt(size, margin, cellPadX, engineNotes);
    frame = framePlan.frame;
    plot = frame.plot;
  }
  // The table grid lives on INTEGER pixels regardless of the frame's
  // fractional plot origin — hairlines on .92px y render as 2px grey smears
  // and 1/3px column anchors antialias into fake font-weight differences.
  const gridX = Math.round(plot.x);
  const gridY = Math.round(plot.y);
  const { sizingMinimums, totalW, minimumW, fonts, columnHeaderText, cellFont, indentStep, rowIndent, operatorSlot, childCount } = widthPlan;
  pushAll(warnings, widthPlan.warnings);
  function sizingProbe(sizing: ReturnType<typeof tableSizing>, marks: TableMarks, pad = cellPadX): Geometry<TableMarks, TableDerived> {
    const probe: Geometry<TableMarks, TableDerived> = {
      type: 'table', size, sizing, plot, scene: [], labels: [], axes: [], annotations: [], frame: frame.frame, marks,
      derived: { table, computedCells: resolved.computedCells }, a11y: a11yDescription(options, chartString(options, 'tableTitle'), false, { counts: [] }), warnings,
      debug: { occupied: [], decisions: [] },
    };
    cellPads.set(probe, pad);
    return probe;
  }
  const tableMiss = (options as { [WIDTH_PROBE]?: string })[WIDTH_PROBE] === TABLE_WIDTH_TEST
    && size.width + SIZE_TOLERANCE < size.width - plot.w + minimumW;
  // An open-height floor reads only minWidth; neither the ladder nor withFloor consumes its row geometry.
  if ((sizingOnly && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false && !heightOmitted(options.size))
    || ((widthOnlyOnMiss || tableMiss)
      && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.width !== false && size.width < size.width - plot.w + minimumW)) {
    return sizingProbe(tableSizing(size, plot, plot.y, totalW, minimumW), {
      table: { x: gridX, y: gridY, w: totalW, h: 0 },
      columns: cols.map((col, i) => ({ id: col.id, x: gridX, w: widthPlan.widths[i]! })), rows: [],
      headerBand: { x: gridX, y: gridY, w: totalW, h: 0 },
    });
  }
  const rowModel = rowsAt(options, widthPlan, size, plot);
  const { sectionInk, ofWhichMuted, rowHeight, sectionNatural, inlineBlock, inlineFont, noteStatusCut, statusFit, hasGroups, headsDrawn, hasGroupHeads, headPadBottom, groupPad, headFace, headerFits, labelHeadDrop, subFits, headerSubH, colX, groupWraps, groupLineCount, groupLineH, groupExtraH, headerGroupH, headerH, spanRule, groupAlign, tableW, rowX, rowW, wrappedLines, cutTitles, rowExtra, labelHead, affixBelow, plannedCellText, plannedCuts } = rowModel;
  const squareGroups = new Map<Id, number>();
  const cutNotes = rowModel.cutNotes.map(disclosureNote).filter(note => !engineNotes.includes(note));
  if (!sizingOnly && cutNotes.length > 0) {
    engineNotes = [...engineNotes, ...cutNotes];
    continue;
  }

  const rowY = new Map<Id, { y: number; h: number }>();
  let y = gridY + headerH;
  for (const [index, row] of rows.entries()) {
    // An empty band before the row, the row twin of a group spacer.
    // The first drawn row takes none: the head rule already opens the body.
    if (index > 0 && row.spacer !== undefined) y += Math.round(row.spacer);
    const h = rowHeight(row) + (rowExtra.get(row.id) ?? 0);
    rowY.set(row.id, { y, h });
    y += h;
  }
  const naturalTableH = y - gridY;
  // Row-driven canvas: a table the author did not size
  // takes the height its rows need, never a 16:9 canvas with a blank third.
  {
    // The compact retry takes automatic height when the caller gave none, but the 1400 px cap never
    // squeezes it under the canvas its caller gave: a caller that probes the
    // floor the retry reports must get a table that fits there.
    const callerH = options[COMPACT_RETRY];
    const grow = rowDrivenHeight({ options: callerH === undefined || !heightOmitted(options.size) ? options : {}, width: size.width, height: size.height, chromeH: size.height - plot.h, rowsH: y - plot.y + 4,
      ...(callerH === undefined ? {} : { ceiling: callerH }) });
    if (grow !== undefined) {
      size = { width: size.width, height: grow };
      options = { ...options, size };
      continue;
    }
  }
  // The first open-height pass already measured the rows. Move only the frame
  // when its top and width stay fixed; otherwise the normal height retry handles it.
  const targetSize = (options as TargetSizeOptions)[TARGET_SIZE];
  if (!sizingOnly && targetSize?.fixed.height === false
    && size.width === targetSize.sizePx.width && size.height === targetSize.sizePx.height) {
    const height = tableSizing(size, plot, y, totalW, 0).naturalHeight;
    if (height !== size.height) {
      const nextSize = { width: size.width, height };
      const nextFramePlan = frameAt(nextSize, margin, cellPadX, engineNotes);
      const nextFrame = nextFramePlan.frame;
      if (nextFrame.plot.x === plot.x && nextFrame.plot.y === plot.y && nextFrame.plot.w === plot.w
        && tableSizing(nextSize, nextFrame.plot, y, totalW, 0).naturalHeight === height) {
        size = nextSize;
        framePlan = nextFramePlan;
        frame = nextFrame;
        plot = frame.plot;
      }
    }
  }
  if (y > plot.y + plot.h) {
    warnings.push({
      code: 'table-overflow',
      severity: 'error',
      message: `${rows.length} rows exceed the plot height at density '${density}' — use 'compact', fewer rows, or a taller size`,
    });
  }

  // Render rules wrapping out only when the measured width floors prove it
  // cannot fit. Measurement verifies the full frame, including fixed heights.
  let wrapFits = false;
  if (widthPlan.wouldWrap.length > 0 && size.width - plot.w + sizingMinimums.reduce((a, b) => a + b, spacerTotal) > size.width) {
    if ((options as { [VERIFY_ADVICE]?: boolean })[VERIFY_ADVICE]) {
      const ids = new Set(widthPlan.wouldWrap.map(col => col.id));
      const wrapped = { ...authoredData, columns: authoredData.columns.map(col => ids.has(col.id) ? { ...col, wrap: true } : col) };
      wrapFits = !missesFrame(layoutTable(wrapped, options), options);
    } else {
      wrapFits = widthPlan.wrapMinimumWidth === undefined || widthPlan.wrapMinimumWidth <= plot.w;
    }
  }
  const sizing = {
      ...tableSizing(size, plot, y, totalW, minimumW),
      ...(wrapFits
        ? { hint: `Or set wrap: true on text column ${widthPlan.wouldWrap.map((col) => `'${col.id}'`).join(', ')}: its cells then take as many lines as they need instead of one line's width.` }
        : {}),
    };
  // A floor probe only reads sizing; its tracks and wrapped rows are already measured.
  if (sizingOnly || wantsScene !== undefined) {
    const probe = sizingProbe(sizing, { table: { x: gridX, y: gridY, w: tableW, h: naturalTableH }, columns: cols.map(col => ({ id: col.id, ...colX.get(col.id)! })), rows: [], headerBand: { x: gridX, y: gridY, w: tableW, h: headerH } });
    // A status label cut in the scene adds a note and a second pass, so that pass alone knows its final size.
    if (sizingOnly || !wantsScene!(probe)) return probe;
  }

  // A pinned canvas with height to spare gives it to the leaf rows as air, up to the theme's 16 px a side.
  // The sizing above keeps the natural height, so the table still reports the least it needs.
  let tableH = naturalTableH;
  if (options.heightFill !== 'none' && fixedHeightCanvas(options) && ladder.rowHeight === undefined && figures) {
    // The rows under the group heads take it: every body row that draws no extra air of its own.
    const isLeafRow = (row: ResolvedRow): boolean => row.role === 'data' && !strongRow(strong, row);
    const leaves = rows.filter(isLeafRow);
    const room = Math.min(...leaves.map((row) => 2 * (TABLE_PAD_MAX - levelPad(row.step, false))));
    const extra = spareShare(plot.y + plot.h - y - 4 - STANDOFF_BELOW, leaves.length, room, true);
    if (extra > 0) {
      let shift = 0;
      for (const row of rows) {
        const at = rowY.get(row.id)!;
        const h = isLeafRow(row) ? at.h + extra : at.h;
        rowY.set(row.id, { y: at.y + shift, h });
        if (isLeafRow(row)) shift += extra;
      }
      tableH += shift;
    }
  }

  const geometry: Geometry<TableMarks, TableDerived> = {
    type: 'table', size, sizing, plot, scene: [], labels: [], axes: [], annotations: [], frame: frame.frame,
    marks: {
      table: { x: gridX, y: gridY, w: tableW, h: tableH },
      headerBand: { x: gridX, y: gridY, w: tableW, h: headerH },
      columns: cols.map((col) => ({ id: col.id, ...colX.get(col.id)! })),
      rows: rows.map((row) => ({ id: row.id, ...rowY.get(row.id)! })),
    },
    derived: { table, computedCells: resolved.computedCells },
    a11y: tableA11y(options, dataRows.length, cols.length),
    warnings, paintWarningRules: undefined, debug: { occupied: [], decisions: [] },
  };
  const plannedWarnings = [...warnings];
  cellPads.set(geometry, cellPadX);
  return deferLayout(geometry, () => {
  warnings = [...plannedWarnings];
  const nodes: SceneNode[] = [...frame.nodes];
  plannedCuts();
  const numericStats = new Map<
    Id,
    { min: number; max: number; maxAbs: number; textReserve: number; signed: boolean }
  >();
  for (const col of cols) {
    if (col.kind !== 'value' && col.kind !== 'computed') continue;
    const values: number[] = [];
    let textReserve = 0;
    for (const row of rows) {
      const cell = row.cells[col.id];
      if (!cell) continue;
      if (cell.state === 'value' && typeof cell.raw === 'number') values.push(cell.raw);
      textReserve = Math.max(textReserve, measure(cell.displayed, figureFont(cellFont(cell), cellDrawsTabular(theme, col.kind, cell.displayed))).width);
    }
    const signed =
      (col.kind === 'computed' && !!col.polarity) ||
      (col.format ? parseFormatExample(col.format).signed : false);
    numericStats.set(col.id, {
      min: values.length > 0 ? minOf(values) : 0,
      max: values.length > 0 ? maxOf(values) : 0,
      maxAbs: values.length > 0 ? maxOf(values.map((value) => Math.abs(value))) : 0,
      textReserve,
      signed,
    });
  }
  const sparkDomains = sparklineDomains(cols, rows, theme, measure);

  // ---- header nodes ----
  if (hasGroupHeads) {
    // Where the last heading ended: a heading that runs past its group pushes the next one on by one em.
    let headingFrom = -Infinity;
    let headingEnd = -Infinity;
    for (const [groupIndex, g] of table.columnGroups.entries()) {
      if (spans[groupIndex]!.span === 0 || g.heading === false) continue;
      const visibleGroupIds = g.columnIds.filter((columnId) => colX.has(columnId));
      // First and last in drawn order: a group may list its columns in any order.
      const tracks = visibleGroupIds.map((columnId) => colX.get(columnId)!);
      const first = tracks.reduce((a, b) => (b.x < a.x ? b : a));
      const last = tracks.reduce((a, b) => (b.x + b.w > a.x + a.w ? b : a));
      const cx = Math.round(first.x + (last.x + last.w - first.x) / 2);
      const bracketY = groupPad === undefined
        ? gridY + headerGroupH - 3 + CRISP
        : gridY + groupPad.top + groupExtraH + ladder.headBox(fonts.group.size) + CRISP;
      const label = groupHeadingLabel(g.label);
      const lineCount = groupLineCount(g.id);
      const labelY = groupPad === undefined
        ? bracketY - 4 - fonts.group.size * 1.2 - (lineCount - 1) * groupLineH
        : gridY + groupPad.top + groupExtraH - (lineCount - 1) * groupLineH + (ladder.headBox(fonts.group.size) - fonts.group.size * 1.2) / 2;
      // The qualifier a heading cannot say in its own words: the
      // period the block covers, printed after the label as "· note",
      // lowercase, untracked and at 400 as in the grid, and
      // underlined with it. The measurer already counts the label's
      // tracking; adding it again drew every underline one tracking step per
      // letter too wide.
      const spacedNote = groupHeadingNote(g.note);
      const faces = groupHeadingFaces(fonts.group);
      const noteFont = faces.note;
      const measured = groupHeadingWidth(g, faces, measure);
      // SVG drops the note's leading space, so the note draws without it, one space further right.
      const note = spacedNote?.trimStart();
      const noteOffset = measured.label + (note === undefined ? 0 : measured.note - measure(note, noteFont).width);
      const labelW = measured.label + measured.note;
      const spanStart = Math.round(first.x + cellPadX);
      const spanEnd = Math.round(last.x + last.w - cellPadX);
      const wrap = groupWraps.get(g.id);
      if (wrap !== undefined) {
        // The wrapped lines keep the alignment, each line on its own, inside the span.
        const align = groupAlign === 'left' ? 'start' : groupAlign === 'right' ? 'end' : 'middle';
        const anchorX = align === 'start' ? spanStart : align === 'end' ? spanEnd : cx;
        nodes.push({
          t: 'text', typeRole: 'axis', id: `group:${g.id}`, x: anchorX, y: labelY, lines: wrap.label, align,
          font: fonts.group, ink: tableInk('head'), owner: {}, part: 'tableGroupHeader',
        });
        if (wrap.note !== undefined) {
          nodes.push({
            t: 'text', typeRole: 'footnote', id: `group-note:${g.id}`, x: anchorX, y: labelY + wrap.label.length * groupLineH,
            lines: [wrap.note], align, font: noteFont, ink: tableInk('secondary'), owner: {}, part: 'tableGroupHeader',
          });
        }
        const textW = Math.max(...wrap.label.map((line) => measure(line, fonts.group).width),
          wrap.note === undefined ? 0 : measure(wrap.note, noteFont).width);
        const textStart = align === 'start' ? spanStart : align === 'end' ? Math.round(spanEnd - textW) : Math.round(cx - textW / 2);
        nodes.push({
          t: 'line', id: `group-rule:${g.id}`,
          x1: spanRule ? spanStart : textStart, y1: bracketY,
          x2: spanRule ? spanEnd : Math.round(textStart + textW), y2: bracketY,
          stroke: tableRuleInk(), width: rowRuleWidth, owner: {}, part: 'tableGroupRule',
        });
        headingFrom = first.x;
        headingEnd = spanEnd;
        continue;
      }
      // A heading wider than its columns starts at the first, whatever the alignment.
      const overflows = labelW > spanEnd - spanStart;
      const centred = groupAlign === 'center' && !overflows;
      const clear = first.x > headingFrom ? Math.round(headingEnd + fonts.group.size) : -Infinity;
      const startX = overflows || groupAlign === 'left' ? Math.max(spanStart, clear)
        : groupAlign === 'right' ? Math.round(spanEnd - labelW) : Math.round(cx - labelW / 2);
      headingFrom = first.x;
      headingEnd = centred ? cx + labelW / 2 : startX + labelW;
      if (!centred) {
        nodes.push({
          t: 'text', typeRole: 'axis', id: `group:${g.id}`, x: startX, y: labelY, lines: [label], align: 'start',
          font: fonts.group, ink: tableInk('head'), owner: {}, part: 'tableGroupHeader',
        });
        if (note !== undefined) {
          nodes.push({
            t: 'text', typeRole: 'footnote', id: `group-note:${g.id}`, x: startX + noteOffset, y: labelY, lines: [note], align: 'start',
            font: noteFont, ink: tableInk('secondary'), owner: {}, part: 'tableGroupHeader',
          });
        }
      } else if (note === undefined) {
        nodes.push({
          t: 'text', typeRole: 'axis',
          id: `group:${g.id}`,
          x: cx,
          y: labelY,
          lines: [label],
          align: 'middle',
          font: fonts.group,
          ink: tableInk('head'),
          owner: {},
          part: 'tableGroupHeader',
        });
      } else {
        nodes.push({
          t: 'text', typeRole: 'axis',
          id: `group:${g.id}`,
          x: startX,
          y: labelY,
          lines: [label],
          align: 'start',
          font: fonts.group,
          ink: tableInk('head'),
          owner: {},
          part: 'tableGroupHeader',
        });
        nodes.push({
          t: 'text', typeRole: 'footnote',
          id: `group-note:${g.id}`,
          x: startX + noteOffset,
          y: labelY,
          lines: [note],
          align: 'start',
          font: noteFont,
          ink: tableInk('secondary'),
          owner: {},
          part: 'tableGroupHeader',
        });
      }
      // 'span' rules the group's columns; 'label' underlines the heading's own text.
      nodes.push({
        t: 'line',
        id: `group-rule:${g.id}`,
        x1: spanRule ? spanStart : centred ? Math.round(cx - labelW / 2) : startX,
        y1: bracketY,
        // A heading wider than its block runs on, but the rule stops at the block's last column.
        x2: spanRule ? spanEnd : centred ? Math.round(cx + labelW / 2) : Math.round(startX + labelW),
        y2: bracketY,
        stroke: tableRuleInk(),
        width: rowRuleWidth,
        owner: {},
        part: 'tableGroupRule',
      });
    }
  }
  // header labels anchor to the RULE (constant 7px gap above it), not the
  // band center — the gap must not drift with density
  const headerRuleY = gridY + headerH - 1 + CRISP;
  const headerBaseY = headerRuleY - headPadBottom - headerSubH - fonts.header.size * 1.2;
  const headerSubY = headerBaseY + fonts.header.size * 1.2;
  // `band: 'fill'`: the column stands on the neutral colour at full weight, in its head and its rows.
  const fillColumns = cols.filter((col) => col.band === 'fill' && colX.has(col.id));
  const fillBandPaint: Paint = semanticPalettePaint(theme, options.palette, 'neutral');
  for (const col of headsDrawn ? fillColumns : []) {
    const track = colX.get(col.id)!;
    nodes.push({ t: 'rect', id: `columnfill:${col.id}:head`, rect: { x: track.x, y: gridY + headerGroupH, w: track.w, h: headerH - headerGroupH - 1 }, fill: fillBandPaint, owner: { colId: col.id }, part: 'tableColumnBand' });
  }
  for (const col of headsDrawn ? cols : []) {
    if (!col.label && col.kind === 'rowLabel') continue;
    const { x: cx, w } = colX.get(col.id)!;
    const headGround = col.band === 'fill' ? fillBandPaint : undefined;
    const headAlign = col.headAlign ?? col.align;
    const align = headAlign === 'right' ? 'end' : headAlign === 'center' ? 'middle' : 'start';
    // The label column's header text starts where the level-0 labels start:
    // cell padding plus the outline gutter of a tree table.
    const headerIndent = col.kind === 'rowLabel' ? rowIndent(0) : 0;
    const tx = align === 'end' ? cx + w - padEnd(col) : align === 'middle' ? cx + w / 2 : cx + cellPadX + headerIndent;
    const label = columnHeaderText(col).replace(/\u00a0/g, ' ');
    // `table.head.rowLabel`: the row-label head in its own face, on the sub-label line where the theme asks for it.
    const ownHead = col.kind === 'rowLabel' ? theme.table?.head?.rowLabel : undefined;
    const headFit = headerFits.get(col.id)!;
    nodes.push({
      t: 'text', typeRole: 'axis',
      id: `header:${col.id}`,
      x: tx,
      y: headerSubY + labelHeadDrop(col) - headFit.h,
      lines: headFit.lines,
      ...(headFit.title ? { title: label } : {}),
      align,
      font: headFace(col),
      ink: groundInk(headGround, ownHead?.ink === undefined ? tableInk('head') : { token: ownHead.ink }),
      owner: { colId: col.id },
      part: 'tableHeader',
    });
    if (col.subLabel === undefined) continue;
    nodes.push({
      t: 'text', typeRole: 'axis',
      id: `header-sub:${col.id}`,
      x: tx,
      y: headerSubY,
      lines: subFits.get(col.id)!.lines,
      ...(subFits.get(col.id)!.title ? { title: col.subLabel } : {}),
      align,
      font: fonts.sub,
      ink: groundInk(headGround, tableInk('subLabel')),
      owner: { colId: col.id },
      part: 'tableHeaderSub',
    });
  }
  // header underline: a hairline in the structural ink (never a filled band)
  if (headsDrawn) nodes.push({
    t: 'line',
    id: 'rule:header',
    x1: rowX,
    y1: headerRuleY,
    x2: rowX + rowW,
    y2: headerRuleY,
    // `table.headRule: 'ink'` closes the head on the text ink.
    stroke: { token: theme.table?.headRule === 'ink' ? 'ink' : 'rule' },
    width: theme.table?.ruleWidths?.head ?? strokeToken(theme, 'hair'),
    owner: {},
    part: 'tableHeaderRule',
  });
  // Group dividers: a hairline down the left edge of every group after the
  // first, from the group heading to the close rule, so a banded block reads
  // as one field of columns instead of five neighbours.
  const bodyBottom = rowY.size > 0 ? maxOf([...rowY.values()].map((r) => r.y + r.h)) : gridY + headerH;
  /** The vertical hairline that opens a block: a column group or a band run. */
  /**
   * The gaps row spacers open. A divider stops at each and starts
   * again under it, as the grid draws it: a gap has no cell to carry a rule.
   */
  const spacerGaps: { from: number; to: number }[] = [];
  rows.forEach((row, index) => {
    if (index === 0 || row.spacer === undefined) return;
    const previous = rowY.get(rows[index - 1]!.id)!;
    spacerGaps.push({ from: previous.y + previous.h, to: rowY.get(row.id)!.y });
  });
  const blockDivider = (id: string, columnId: Id, fromY = gridY): void => {
    const edge = colX.get(columnId)?.x;
    if (edge === undefined || edge <= gridX) return;
    dividerAt(id, Math.round(edge) + CRISP, fromY);
  };
  function dividerAt(id: string, x: number, fromY: number): void {
    if (nodes.some((node) => node.t === 'line' && node.x1 === x && node.part === 'tableGroupDivider')) return;
    const segments: [number, number][] = [];
    let start = fromY;
    for (const gap of spacerGaps) {
      if (gap.from <= start) continue;
      segments.push([start, Math.round(gap.from) + CRISP]);
      start = Math.round(gap.to);
    }
    segments.push([start, Math.round(bodyBottom) + CRISP]);
    segments.forEach(([y1, y2], index) => nodes.push({
      t: 'line',
      id: index === 0 ? id : `${id}:${index}`,
      x1: x,
      y1,
      x2: x,
      y2,
      stroke: tableRuleInk(),
      width: rowRuleWidth,
      owner: {},
      part: 'tableGroupDivider',
    }));
  }
  // The authored row grounds lie under the dividers, so a shaded row does not break the line.
  for (const row of rows) {
    const css = authoredGround(row, isTotalRow(row)), { y, h } = rowY.get(row.id)!;
    if (css !== undefined) nodes.push({ t: 'rect', id: `statementground:${row.id}`, rect: { x: rowX, y, w: rowW, h }, fill: { css }, owner: { rowId: row.id }, part: 'tableStatementGround' });
  }
  if (hasGroups) {
    for (const [groupIndex, g] of table.columnGroups.entries()) {
      if (groupIndex === 0 || spans[groupIndex]!.span === 0) continue;
      // A spacer IS the separation; a hairline on top of it would draw the
      // divider inside the gap instead of at a column edge.
      if (g.spacer !== undefined && g.spacer > 0) continue;
      const firstVisible = g.columnIds.find((columnId) => colX.has(columnId));
      if (firstVisible === undefined) continue;
      blockDivider(`rule:group-divider:${g.id}`, firstVisible);
    }
  }
  // The first column of a banded run carries the same hairline, unless the
  // run opens where a group already does. It starts under the group heading:
  // a run inside a group would otherwise cut through that group's own label.
  for (const run of bandedColumnRuns) {
    blockDivider(`rule:band-divider:${run.columnIds[0]}`, run.columnIds[0]!, gridY + headerGroupH);
  }
  // The right edge of a banded block closes on the same hairline: the
  // column after it opens with it, one line where a group opens there too. A
  // block that ends the drawn columns closes on it where the rows reach on to
  // the frame; under 'tracks' the table's own end rule stands there. A spacer
  // after the block is the separation, as before a group.
  const closeBlock = (id: string, lastId: Id, fromY: number): void => {
    const index = cols.findIndex((col) => col.id === lastId);
    const next = cols[index + 1];
    if (next !== undefined) {
      const nextGroup = table.columnGroups.find((group) => group.columnIds.includes(next.id));
      const opensWithSpacer = nextGroup !== undefined && (nextGroup.spacer ?? 0) > 0
        && nextGroup.columnIds.find((columnId) => colX.has(columnId)) === next.id;
      if (!opensWithSpacer) blockDivider(id, next.id, fromY);
      return;
    }
    if (options.rowExtent !== 'frame') return;
    const last = colX.get(lastId)!;
    dividerAt(id, Math.round(last.x + last.w) - 1 + CRISP, fromY);
  };
  for (const group of table.columnGroups) {
    if (group.band !== true) continue;
    const visible = group.columnIds.filter((columnId) => colX.has(columnId));
    if (visible.length > 0) closeBlock(`rule:band-close:${group.id}`, visible[visible.length - 1]!, gridY);
  }
  for (const run of bandedColumnRuns) {
    closeBlock(`rule:band-close:${run.columnIds[run.columnIds.length - 1]}`, run.columnIds[run.columnIds.length - 1]!, gridY + headerGroupH);
  }

  // ---- body ----
  // Two grounds: group rows on the band, the total one step
  // heavier (for example cream and sand over the same canvas). Both are the theme's
  // neutral over its background, so a theme whose neutral IS the band colour
  // sets `surface.bandTint: 1` and gets that exact pair.
  const bandPaint: Paint = semanticPalettePaint(theme, options.palette, 'neutral', 1 - surface.bandTint);
  const totalGroundPaint: Paint = semanticPalettePaint(
    theme, options.palette, 'neutral', 1 - Math.min(1, surface.bandTint * 2),
  );
  const strongColumnBandPaint: Paint = {
    token: 'neutral',
    theme: { kind: 'mix', from: { token: 'ink' }, to: totalGroundPaint, weight: surface.bandTint },
  };
  const sectionGroundPaint: Paint = { token: 'background', theme: { kind: 'table-ground', ground: 'section' } };
  const grounds = rowGrounds(table);
  // The column band each row draws under a banded column, by row and column: the ground that column's text reads on.
  const columnBandFills = new Map<string, Paint>();
  const rowWashes = new Map<string, Paint>();
  const bandedGroups = table.columnGroups.filter((g) => g.band === true);
  const dividerXs = new Set(nodes.flatMap((node) => node.t === 'line' && node.part === 'tableGroupDivider' && node.width > 0 ? [node.x1] : []));
  /** The x span a banded column group covers among the visible columns. */
  const bandRect = (g: { columnIds: Id[] }): { x: number; w: number } | undefined => {
    const visible = g.columnIds.filter((columnId) => colX.has(columnId));
    if (visible.length === 0) return undefined;
    const first = colX.get(visible[0]!)!;
    const last = colX.get(visible[visible.length - 1]!)!;
    // A band stops at its last column, under 'frame' too: the empty track is
    // the row's and carries only the row's grounds and rules.
    // A band opens right of the hairline at its first column, so its ground does not paint over the line.
    // A zero-width divider draws nothing, so the band keeps its full width there.
    const x = dividerXs.has(Math.round(first.x) + CRISP) ? Math.round(first.x) + 1 : first.x;
    return { x, w: last.x + last.w - x };
  };
  // A parent is expanded when its children are among the drawn rows; a
  // collapsed one hides them, and its mark and hint say so.

  // `options.groupGround`, else the theme key: only an open group's header row carries the group ground by default.
  const groundMode = options.groupGround ?? theme.table?.groupGround ?? 'expanded';
  const groundShown = (open: boolean) => groundMode === 'always' || (groundMode === 'expanded' && open);
  const closers = finalClosers(rows);
  // `table.grounds.total: 'transparent'` (every preset): the total rule and weight mark the total, on no ground.
  const totalGroundless = theme.table?.grounds?.total !== undefined && transparentCss(theme.table.grounds.total);
  // `table.blockRule: 'rule'`: an open top-level block reads as one, with the
  // rule ink above its parent and above the top-level row after it. A section
  // heading has its own rule and opens no block.
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const topOf = (row: ResolvedRow): ResolvedRow => {
    let top = row;
    while (top.parentId !== undefined && rowById.has(top.parentId)) top = rowById.get(top.parentId)!;
    return top;
  };
  /** The rows a block rule opens: their ground starts under the rule, so it never covers it. */
  const blockRuled = new Set<Id>();
  const opensBlock = (row: ResolvedRow): boolean => row.parentId === undefined && row.role !== 'section' && expandedIds.has(row.id);
  const blockRuleAbove = (row: ResolvedRow, next: ResolvedRow): boolean => theme.table?.blockRule === 'rule'
    && next.parentId === undefined && (opensBlock(next) || (next.id !== topOf(row).id && opensBlock(topOf(row))));
  const lastRow = rows[rows.length - 1];
  rows.forEach((row, ri) => {
    const { y: ry, h: rh } = rowY.get(row.id)!;
    const isTotal = isTotalRow(row);
    const isSection = row.role === 'section';

    // ---- grounds: the total between its two rules, the group rows
    // and the banded column groups one step lighter. Ground marks levels 0
    // and 1 only; below that the ladder carries the hierarchy on its own.
    // Three grounds: the total and the top-level groups
    // on the emphasis, the parents one level down on the lighter band,
    // everything under them and every section heading on the panel.
    const ground = row.kind === 'member' ? (expandedIds.has(row.id) && groundMode !== 'none' ? 'band' : undefined) : row.kind === 'measure' || row.kind === 'detail' || row.kind === 'split' || row.kind === 'subtotal' || row.kind === 'result' || row.kind === 'driver' ? undefined : isTotal ? 'emphasis' : language.groupBand && groundShown(expandedIds.has(row.id)) ? grounds.get(row.id) : undefined;
    // The first body row sits on the head rule and takes no line of its own, as in the grid.
    if (ri > 0 && row.kind === 'member') nodes.push(rule(`rule:member:${row.id}`, ry, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableMemberRule'));
    else if (ri > 0 && row.divider) nodes.push(rule(`rule:divider:${row.id}`, ry, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableDividerRule'));
    const customGround = authoredGround(row, isTotal);
    // `table.grounds.section`: the section row's own ground, across the full row.
    if (isSection && theme.table?.grounds?.section !== undefined) nodes.push({ t: 'rect', id: `sectionground:${row.id}`, rect: { x: rowX, y: ry, w: rowW, h: rh }, fill: sectionGroundPaint, owner: { rowId: row.id }, part: 'tableSectionGround' });
    if (row.kind === 'result' && theme.table?.resultRule !== 'none') nodes.push(rule(`rule:result:${row.id}`, ry, { token: theme.table?.resultRule === 'rule' ? 'rule' : 'ink' }, strokeToken(theme, 'hair'), 'tableResultRule'));
    if (ground !== undefined && customGround === undefined && !(isTotal && totalGroundless)) {
      const part = isTotal ? 'tableTotalGround' : ground === 'emphasis' ? 'tableGroupGround' : 'tableGroupBand';
      nodes.push({
        t: 'rect',
        id: `${isTotal ? 'totalground' : ground === 'emphasis' ? 'groupground' : 'groupband'}:${row.id}`,
        rect: blockRuled.has(row.id) ? { x: rowX, y: ry + 1, w: rowW, h: rh - 1 } : { x: rowX, y: ry, w: rowW, h: rh },
        fill: isTotal ? totalGroundPaint : bandPaint,
        owner: { rowId: row.id },
        part,
      });
    }
    // `band: 'fill'`: the column stands on the neutral colour at full weight, with no hairline. A section row keeps its own ground.
    for (const col of isSection ? [] : fillColumns) {
      const track = colX.get(col.id)!;
      columnBandFills.set(`${row.id}\0${col.id}`, fillBandPaint);
      nodes.push({ t: 'rect', id: `columnfill:${col.id}:${row.id}`, rect: { x: track.x, y: ry, w: track.w, h: rh }, fill: fillBandPaint, owner: { rowId: row.id }, part: 'tableColumnBand' });
    }
    for (const g of [...bandedGroups, ...bandedColumnRuns]) {
      const band = bandRect(g);
      if (band === undefined) continue;
      for (const id of g.columnIds) columnBandFills.set(`${row.id}\0${id}`, ground === 'emphasis' ? strongColumnBandPaint : totalGroundPaint);
      nodes.push({
        t: 'rect',
        id: `columnband:${'id' in g ? g.id : g.columnIds[0]}:${row.id}`,
        rect: { x: band.x, y: ry, w: band.w, h: rh },
        fill: ground === 'emphasis' ? strongColumnBandPaint : totalGroundPaint,
        owner: { rowId: row.id },
        part: 'tableColumnBand',
      });
    }

    // A row wash (anchor or highlight) paints over the row's grounds, so it is the ground under the row's text.
    let rowWash: Paint | undefined;
    if (options.anchorWash && row.step === 0 && row.hasChildren && row.defaultExpanded) {
      rowWash = semanticPalettePaint(theme, options.palette, 'neutral', surface.anchorTint);
      nodes.push({
        t: 'rect',
        id: `anchorwash:${row.id}`,
        rect: { x: rowX, y: ry, w: rowW, h: rh },
        fill: rowWash,
        owner: { rowId: row.id },
        part: 'tableAnchorTint',
      });
    }

    if (row.highlightTone) {
      // The edge keeps ROW_EDGE_GAP to the row name. Tight cell air has no room for it, so the edge hangs into the side margin.
      const edgeX = Math.max(0, Math.min(rowX, gridX + cellPadX - ROW_EDGE_GAP - ROW_EDGE_W));
      const tone = row.highlightTone;
      // A highlighted row with no judgment takes the focus colour, which
      // resolves to the highlight on a theme without the role.
      const edgePaint: Paint =
        tone === 'highlight' ? semanticPalettePaint(theme, options.palette, 'focus') : { token: tone };
      rowWash = tone === 'highlight'
        ? semanticPalettePaint(theme, options.palette, 'focus', surface.rowTint)
        // A row wash is a large fill: goodFill, badFill or warnFill.
        : { ...markRolePaint(tone, true), tint: surface.rowTint };
      nodes.push({
        t: 'rect',
        id: `rowtint:${row.id}`,
        rect: { x: edgeX, y: ry, w: rowX + rowW - edgeX, h: rh },
        fill: rowWash,
        owner: { rowId: row.id },
        part: 'tableRowTint',
      });
      nodes.push({
        t: 'rect',
        id: `rowedge:${row.id}`,
        rect: { x: edgeX, y: ry, w: ROW_EDGE_W, h: rh },
        fill: edgePaint,
        owner: { rowId: row.id },
        part: 'tableRowEdge',
      });
    }

    if (rowWash !== undefined) rowWashes.set(row.id, rowWash);

    for (const col of cols) {
      const cell = row.cells[col.id];
      if (!cell) continue;
      const { x: cx, w } = colX.get(col.id)!;
      if (col.kind === 'encoding') {
        pushAll(
          nodes,
          encodingSparklineNodes(col, row, { x: cx, y: ry, w, h: rh }, theme, options.palette, measure, sparkDomains.get(col.id), options.locale?.language),
        );
        continue;
      }
      if (labelOnlyRow(row, expandedIds) && col.kind !== 'rowLabel') continue;
      // A section heading sits on its rule, at the bottom of its row under the air above it,
      // next to the block it opens; the grid aligns it the same way.
      // Under `table.sectionPad` the label keeps the theme's air above and below instead of the row's middle.
      const drop = isSection ? Math.max(0, rh - sectionNatural() - (rowExtra.get(row.id) ?? 0))
        + (sectionPad === undefined ? 0 : (sectionPad.top ?? levelPad(1, false)) - (sectionPad.bottom ?? levelPad(1, false))) : 0;
      emitCell(cell, row, col, cx, w, ry + drop, rh - drop, isTotal, isSection);
    }

    // Row separators: every rule is a hairline and says what it separates
    // through its ink — `axis` around the header, the total and the close,
    // `grid` between rows and under a section heading.
    const isLast = row.id === lastRow?.id;
    const next = rows[ri + 1];
    // A spacer IS the separation between two rows, so the grid rule goes;
    // a total keeps its rule, drawn on its own top edge past the gap.
    const spacedNext = next?.spacer !== undefined;
    if (closers.has(row.id)) {
      const finalRule = theme.table?.finalRule ?? 'double';
      if (finalRule === 'double') {
        nodes.push(rule(`rule:final:${row.id}:1`, ry + rh - 2, { token: 'ink' }, strokeToken(theme, 'hair'), 'tableFinalRule'));
        nodes.push(rule(`rule:final:${row.id}:2`, ry + rh, { token: 'ink' }, strokeToken(theme, 'hair'), 'tableFinalRule'));
      } else if (finalRule === 'rule') nodes.push(rule(`rule:final:${row.id}`, ry + rh, { token: 'rule' }, strokeToken(theme, 'hair'), 'tableFinalRule'));
    } else if (next?.kind === 'result') {
      // The result owns its top rule, including an explicit none.
    } else if (spacedNext && next!.role === 'total') {
      nodes.push(rule(`rule:pre-total:${next!.id}`, rowY.get(next!.id)!.y, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableTotalRule'));
      if (isTotal) nodes.push(rule(`rule:total:${row.id}`, ry + rh, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableTotalRule'));
    } else if (spacedNext && !isTotal) {
      // no rule inside the gap
    } else if (isTotal && next) {
      nodes.push(rule(`rule:total:${row.id}`, ry + rh, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableTotalRule'));
    } else if (isLast) {
      // The close takes the theme's `table.closeRule`: the rule ink, the
      // row-hairline ink or none. A table that ends on its total keeps the
      // total's own rule under it, as the grid draws it on the total row.
      const close = isTotal ? 'rule' : theme.table?.closeRule ?? 'rule';
      if (close !== 'none') nodes.push(rule('rule:close', ry + rh, close === 'grid' ? tableRuleInk() : { token: close }, close === 'grid' ? rowRuleWidth : strokeToken(theme, 'rule'), 'tableCloseRule'));
    } else if (next?.role === 'total') {
      nodes.push(rule(`rule:pre-total:${next.id}`, ry + rh, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableTotalRule'));
    } else if (isSection && heavySectionRule) {
      // Drawn below, with the rule the row takes as the last row or before a total or a gap.
    } else if (isSection) {
      nodes.push(rule(`rule:section:${row.id}`, ry + rh, theme.table?.headRule === 'ink' ? { token: 'ink' } : tableRuleInk(), rowRuleWidth, 'tableSectionRule'));
    } else if (next !== undefined && blockRuleAbove(row, next)) {
      nodes.push(rule(`rule:block:${next.id}`, ry + rh, { token: 'rule' }, strokeToken(theme, 'rule'), 'tableBlockRule'));
      blockRuled.add(next.id);
    } else {
      nodes.push(rule(`rule:row:${row.id}`, ry + rh, rowRule.paint, rowRule.width, 'tableRowRule'));
    }
    // A section heading keeps its heavy rule wherever it sits, a collapsed last section too, as the grid draws it,
    // except where the theme draws no line there: the close under `closeRule: 'none'`, the top of a result row
    // under `resultRule: 'none'`.
    const ruleRefused = (isLast && theme.table?.closeRule === 'none') || (next?.kind === 'result' && theme.table?.resultRule === 'none');
    if (isSection && heavySectionRule && !ruleRefused) {
      // The heavy rule ends where a hairline ends; the pixels it adds come out of the section row,
      // which reserves them, so the row under it keeps its own air.
      const atY = Math.round(ry + rh) + ruleSpace - sectionRuleSpace / 2;
      nodes.push({ t: 'line', id: `rule:section:${row.id}`, x1: rowX, y1: atY, x2: rowX + rowW, y2: atY, stroke: { token: 'ink' }, width: sectionRuleWidth, owner: {}, part: 'tableSectionRule' });
    }
  });

  function rule(id: string, atY: number, stroke: Paint, width: number, part: string): SceneNode {
    const yCrisp = Math.round(atY) + CRISP;
    return { t: 'line', id, x1: rowX, y1: yCrisp, x2: rowX + rowW, y2: yCrisp, stroke, width, owner: {}, part };
  }

  function usesTotalFace(kind: ResolvedRow['kind']): boolean {
    if (kind === undefined) return true;
    if (kind === 'subtotal' || kind === 'result' || kind === 'driver') return false;
    return (kind !== 'member' && kind !== 'measure') || theme.table?.weights?.figures?.[kind] === undefined;
  }

  /** The status label a cell draws in its track, or null where only the square fits. */
  function statusLabel(col: ResolvedColumn, displayed: string, w: number): ReturnType<typeof statusFit> {
    const square = statusSquare(fonts.body.size);
    const [font, own] = col.statusMark === 'square' ? [fonts.body, square.side + square.gap] : [fonts.chip, 2 * CHIP_PAD_X];
    return statusFit(col, displayed, font, w - cellPadX - padEnd(col) - own, w - own);
  }
  /** The widest square and label a column draws. A centred column starts every square at that group's left edge. */
  function squareGroup(col: ResolvedColumn, w: number): number {
    let widest = squareGroups.get(col.id);
    if (widest === undefined) {
      const square = statusSquare(fonts.body.size);
      widest = maxOf(rows.map((row) => {
        const cell = row.cells[col.id];
        const label = cell?.kind === 'status' && cell.state === 'value' ? statusLabel(col, cell.displayed, w) : null;
        return label === null ? 0 : square.side + square.gap + measure(label.text, fonts.body).width;
      }));
      squareGroups.set(col.id, widest);
    }
    return widest;
  }
  /** Where a mark `markW` wide starts in its track, by the column's `align`. */
  function statusX(col: ResolvedColumn, cx: number, w: number, markW: number): number {
    const x = col.align === 'left' ? cx + cellPadX : col.align === 'right' ? cx + w - padEnd(col) - markW
      : cx + (w - (col.statusMark === 'square' ? Math.max(markW, squareGroup(col, w)) : markW)) / 2;
    return Math.round(Math.max(cx, Math.min(x, cx + w - markW)));
  }

  /** A status track too narrow for the cut floor draws the tone square alone, with the full label as its title. */
  function emitStatusMark(cell: ResolvedCell, row: ResolvedRow, col: ResolvedColumn, cx: number, w: number, ry: number, rh: number): void {
    const owner = { rowId: row.id, colId: col.id };
    const square = statusSquare(fonts.body.size);
    const side = Math.min(square.side, Math.max(0, w - 2));
    nodes.push({
      t: 'rect',
      id: tableCellNodeId('chip', row.id, col.id),
      rect: { x: statusX(col, cx, w, side), y: Math.round(ry + (rh - side) / 2), w: side, h: side },
      fill: statusSquarePaint(cell.tone),
      owner,
      part: 'tableChip',
      title: cell.displayed,
      display: { state: cell.displayed },
    });
    noteStatusCut(col, row, '', cell.displayed);
  }
  /** The theme's authored ground under a total or subtotal row. */
  /** The ground the theme authors for a subtotal or total row; a transparent one is no ground. */
  function authoredGround(row: ResolvedRow, isTotal: boolean): string | undefined {
    const css = row.kind === 'subtotal' ? theme.table?.grounds?.subtotal : isTotal ? theme.table?.grounds?.total : undefined;
    return css === undefined || transparentCss(css) ? undefined : css;
  }

  /** Text on an authored ground (onTableGround), kept for the warning when nothing reads there. */
  function groundInk(ground: Paint | undefined, ink: Paint, tone?: 'good' | 'bad' | 'warn'): Paint {
    if (ground === undefined || ('theme' in ink && ink.theme?.kind === 'ground-text')) return ink;
    const paint = onTableGround(ink, ground, tone);
    const key = JSON.stringify(paint);
    // Equal recipes share one object, so the paint resolves its contrast walk once.
    const known = groundTexts.get(key);
    if (known !== undefined) return known;
    groundTexts.set(key, paint);
    return paint;
  }
  /** A tone's text on an authored ground. Not a closure per cell: one per cell cost a table of many cells its speed. */
  function toneInk(ground: Paint | undefined, tone: 'good' | 'bad' | 'warn'): Paint {
    return groundInk(ground, toneTextPaint(theme, tone, options.palette), tone);
  }

  function emitCell(
    cell: ResolvedCell,
    row: ResolvedRow,
    col: ResolvedColumn,
    cx: number,
    w: number,
    ry: number,
    rh: number,
    isTotal: boolean,
    isSection: boolean,
  ) {
    const rowId = row.id, colId = col.id;
    const font = cellFont(cell);
    const owner = { rowId, colId };
    // An open period: no figure and no glyph, the band ground under it.
    if (cell.state === 'open') {
      nodes.push({ t: 'rect', id: tableCellNodeId('openground', rowId, colId), rect: { x: cx, y: ry, w, h: rh }, fill: bandPaint, owner, part: 'tableOpenGround' });
    }
    const inline = inlineBlock(row);
    // A row with lines stacks its cell: the value on the first box, then the
    // gap, then a box per line, the whole block centred between the rules.
    const valueBox = lineBox(font.size);
    // A row whose label wrapped or put its unit on its own line stacks too:
    // the label's head sits between the value line and the lines under it.
    const head = inline.extra > 0 || affixBelow.has(rowId) ? labelHead.get(rowId) ?? 0 : 0;
    const blockTop = ry + Math.max(0, (rh - ruleSpace - (valueBox + head + inline.extra)) / 2);
    const figureCell = isFigureCell(cell, col);
    // A cell tint (a tone ground or a heat band) stands 1 px clear of the
    // cell's sides and of the rules: the rule above owns the row's first
    // pixel and the next row's rule sits just under its last, so a tint
    // never paints over a rule and two tinted neighbours keep a gap.
    const tintBox = { x: cx + 1, y: ry + ruleSpace + 1, w: Math.max(0, w - 2), h: Math.max(0, rh - ruleSpace - 2) };
    // `table.tones: 'fill'`: a judged figure stands on a ground in its tone;
    // a size bar runs from the cell's left edge behind the figure, 2 px
    // inside the line box.
    const toneFill = figureCell && cell.tone !== 'neutral' && theme.table?.tones === 'fill' && !isTotal ? tableGround(cell.tone === 'good' && cell.strong ? 'goodStrong' : cell.tone) : undefined;
    if (toneFill !== undefined) nodes.push({ t: 'rect', id: tableCellNodeId('toneground', rowId, colId), rect: tintBox, fill: toneFill, owner, part: 'tableToneGround' });
    // Plain cells keep the shared ink. A section's own ground, the strong column band and a column on the neutral
    // fill need their own ink without an authored row ground.
    // An authored row still uses its topmost ground: a row wash, a column band, else the authored ground.
    // A tone fill or a heat band takes over where drawn.
    const rowGround = authoredGround(row, isTotal);
    const columnBand = columnBandFills.get(`${rowId}\0${colId}`);
    let textGround: Paint | undefined = toneFill ?? (isSection ? (theme.table?.grounds?.section === undefined ? undefined : sectionGroundPaint) : rowGround === undefined
      ? ((columnBand === strongColumnBandPaint || columnBand === fillBandPaint) && !rowWashes.has(rowId) ? columnBand : undefined)
      : rowWashes.get(rowId) ?? columnBand ?? { css: rowGround });
    if (figureCell && cell.bar !== undefined && cell.bar > 0) {
      const top = (inline.extra + head > 0 ? blockTop : ry + (rh - ruleSpace - valueBox) / 2) + 2;
      nodes.push({ t: 'rect', id: tableCellNodeId('sizebar', rowId, colId), rect: { x: cx + 1, y: top, w: (w - 1) * cell.bar, h: valueBox - 4 }, fill: { token: 'background', theme: { kind: 'table-ground', ground: col.emphasis === 'muted' ? 'barMuted' : 'bar' } }, owner, part: 'tableSizeBar' });
    }
    // A row is positioned as a BLOCK as soon as it pays for anything under
    // its value, a note as much as a change line: a row that grows for the
    // note but keeps its label centred in the taller box overlaps the two
    // and sets the outline mark beside the wrong line.
    const stacked = inline.extra + head > 0;
    const textY = stacked
      ? blockTop + (valueBox - font.size * 1.2) / 2
      : ry + (rh - font.size * 1.2) / 2;
    const contentX = cx + cellPadX;
    // A section heading is drawn across the whole table on both surfaces,
    // so it reads against the table's width and not against the row-label
    // track, and one long heading does not set that track alone.
    const contentW = isSection ? tableW - (cx - gridX) - 2 * cellPadX : w - cellPadX - padEnd(col);

    if (cell.kind === 'status' && cell.state === 'value' && col.statusMark === 'square') {
      // The quiet mark: a small tone square before the label in ink.
      // A label wider than the track is cut there, as a text cell is, and keeps its full text as the title.
      const square = statusSquare(fonts.body.size);
      const fit = statusLabel(col, cell.displayed, w);
      if (fit === null) return emitStatusMark(cell, row, col, cx, w, ry, rh);
      const { text: label, title } = fit;
      if (title !== undefined) noteStatusCut(col, row, label, title);
      const groupW = square.side + square.gap + measure(label, fonts.body).width;
      const markX = statusX(col, cx, w, groupW);
      nodes.push({
        t: 'rect',
        id: tableCellNodeId('chip', rowId, colId),
        rect: { x: markX, y: Math.round(ry + (rh - square.side) / 2), w: square.side, h: square.side },
        fill: statusSquarePaint(cell.tone),
        owner,
        part: 'tableChip',
      });
      nodes.push({
        t: 'text', typeRole: 'label',
        id: tableCellNodeId('cell', rowId, colId),
        x: markX + square.side + square.gap,
        y: ry + (rh - fonts.body.size * 1.2) / 2,
        lines: [label],
        align: 'start',
        font: fonts.body,
        ink: groundInk(textGround, { token: 'ink' }),
        owner,
        part: 'tableCell', role: 'category',
        display: { state: cell.displayed },
        ...(title === undefined ? {} : { title }),
      });
      return;
    }
    if (cell.kind === 'status' && cell.state === 'value') {
      // Publisher badge anatomy: bg-tone wash + ink-mixed tone text
      const fit = statusLabel(col, cell.displayed, w);
      if (fit === null) return emitStatusMark(cell, row, col, cx, w, ry, rh);
      const { text: label, title } = fit;
      if (title !== undefined) noteStatusCut(col, row, label, title);
      const tw = measure(label, fonts.chip).width;
      const chipW = Math.round(tw + 2 * CHIP_PAD_X);
      const chipH = chipHeight(rh, fonts.chip.size);
      const chipX = statusX(col, cx, w, chipW);
      const chipY = Math.round(ry + (rh - chipH) / 2);
      const chip = chipPaints(theme, cell.tone, options.palette);
      nodes.push({
        t: 'rect',
        id: tableCellNodeId('chip', rowId, colId),
        rect: { x: chipX, y: chipY, w: chipW, h: chipH },
        fill: chip.fill,
        // A status preset's chips are square; everywhere else they keep the
        // theme's chip radius.
        radius: language.squareChips ? 0 : surface.chipRadius,
        owner,
        part: 'tableChip',
      });
      nodes.push({
        t: 'text', typeRole: 'label',
        id: tableCellNodeId('cell', rowId, colId),
        x: chipX + chipW / 2,
        y: chipY + (chipH - fonts.chip.size * 1.2) / 2,
        lines: [label],
        align: 'middle',
        font: fonts.chip,
        ink: chip.ink,
        owner,
        part: 'tableCell', role: 'category',
        display: { state: cell.displayed },
        ...(title === undefined ? {} : { title }),
      });
      return;
    }

    // Depth adds indent. Opt-in outline marks reserve their gutter.
    const indent = cell.kind === 'rowLabel' ? rowIndent(indentStep(cell)) : 0;
    const align = col.align === 'right' ? 'end' : col.align === 'center' ? 'middle' : 'start';
    let tx = align === 'end' ? cx + w - padEnd(col) : align === 'middle' ? cx + w / 2 : contentX + indent;

    // The outline mark: the one glyph in the table, and only where a row has
    // children. Minus open, plus closed — no rotation, no triangle.
    const parentRow = cell.kind === 'rowLabel' && row.hasChildren;
    const expanded = parentRow && expandedIds.has(rowId);
    // Marks are opt-in; a table without them keeps the hint;
    // a row authored foldable: false has nothing to fold and takes none.
    if (parentRow && options.outlineMarks === true && row.foldable !== false) {
      // The gutter is inside the cell even where there is no indent to take
      // it from — a generated Others parent in an otherwise flat table.
      const boxed = (theme.table?.mark ?? (options.variant === 'steering' ? 'boxed' : 'bare')) === 'boxed';
      const mx = Math.round(Math.max(cx + 2, contentX + indent - operatorSlot - (theme.table?.toggle?.gap ?? (boxed ? 17 : 16))));
      // On the label's own line, not in the middle of the row: a row with
      // two lines under its value is three lines tall, and a mark centred on
      // the row sits beside the first line instead of beside the label.
      const my = Math.round(stacked
        ? blockTop + (valueBox - MARK_SIZE) / 2
        : ry + (rh - MARK_SIZE) / 2);
      const toggleSize = theme.table?.toggle?.size ?? 11;
      const boxY = my + (MARK_SIZE - toggleSize) / 2;
      if (boxed) nodes.push({ t: 'path', id: `markbox:${rowId}`, d: `M${mx} ${boxY}h${toggleSize}v${toggleSize}h-${toggleSize}Z`, stroke: tableInk('toggle'), width: strokeToken(theme, 'mark'), owner, part: 'tableOutlineBox' });
      nodes.push({
        t: 'path',
        id: `mark:${rowId}`,
        d: boxed ? `M${mx + (toggleSize - 5) / 2} ${my + 4}h5${expanded ? '' : `M${mx + toggleSize / 2} ${my + 1.5}v5`}` : expanded
          ? `M${mx + 1} ${my + 4}h6`
          : `M${mx + 1} ${my + 4}h6M${mx + 4} ${my + 1}v6`,
        stroke: boxed ? { token: 'ink' } : tableInk('toggle'),
        width: strokeToken(theme, 'mark'),
        lineCap: 'round',
        owner,
        part: 'tableOutlineMark',
      });
    }

    // a section heading's status chip after its text; the text is cut to leave it room.
    const badge = isSection && col.kind === 'rowLabel' ? row.badge : undefined;
    const badgeW = badge === undefined ? 0 : Math.round(measure(badge.text, fonts.chip).width + 2 * CHIP_PAD_X);
    const badgeReserve = badgeW === 0 ? 0 : badgeW + BADGE_GAP;
    // The unit a forced magnitude hoisted off this row's cells, on the label's own line after the
    // label, drawn below.
    const affixFont = theme.table?.qualifier === undefined
      ? { ...inlineFont(row.step, false), weight: theme.type.label.weight, ...(font.style ? { style: font.style } : {}) }
      : qualifierFont(font, theme);
    const affixWidth = col.kind === 'rowLabel' && row.unitAffix !== undefined && !(row.kind === 'member' && expandedIds.has(row.id))
      ? theme.table?.qualifier === undefined ? measure(` ${row.unitAffix}`, affixFont).width : measure(row.unitAffix!, affixFont).width + (theme.table.qualifier.gap ?? 4)
      : 0;
    // A unit on its own line under the label takes no room on the label's line.
    const lineAffix = affixBelow.has(rowId) ? 0 : affixWidth;
    const maxW = contentW - indent - badgeReserve - lineAffix
      - (cell.note && col.kind !== 'rowLabel' && col.noteLine !== true ? measure(` ${cell.note}`, fonts.note).width : 0);
    const key = tableCellKey(rowId, colId), wrappedCell = wrappedLines.get(key);
    const { text, title: cutTitle } = plannedCellText.get(key) ?? cellText(
      cell, col.kind, isSection, font, maxW, wrappedCell, cutTitles.get(key), measure, theme.table?.section?.case,
    );
    const lines = wrappedCell ?? [text];
    // The word of an incomplete total hangs right of the edge the column's figures share.
    if (col.partialMark !== undefined && align === 'end' && hangOf(col) > 0 && text.endsWith(col.partialMark)) tx += measure(col.partialMark, font).width / WIDTH_SAFETY;
    // A section heading spans the table, and its text and chip align across it as one group, as
    // the grid's flex line aligns them: the chip follows the text's own end, never the
    // anchor of a right or centred text. The unit affix between them is part of the group.
    const sectionLabel = isSection && col.kind === 'rowLabel';
    /** The widest drawn line of a heading; the unit follows the last one. */
    const headingW = () => Math.max(...lines.map((line, index) => measure(line, font).width / WIDTH_SAFETY + (index === lines.length - 1 ? lineAffix : 0)));
    if (sectionLabel && align !== 'start') {
      const groupW = headingW() + badgeReserve;
      const start = contentX + indent;
      tx = align === 'end' ? contentX + contentW - groupW : start + (contentX + contentW - start - groupW) / 2;
    }
    const drawnAlign = sectionLabel ? 'start' : align;
    const textTop = lines.length > 1
      ? (stacked ? textY : ry + (rh - lines.length * font.size * 1.2) / 2)
      : textY;
    // A 'strong' column carries the header's weight down its cells; a glyph
    // never does, and a total row already sets its own.
    // A muted column in a cohort grid is its unshaded baseline (the M0
    // column): it prints at the body weight, not the grid's 500.
    let drawnFont: FontSpec = cell.state !== 'value'
      ? row.kind === 'driver' ? kindFont(fonts.body, 'driver', false, theme) : fonts.body
      : isTotal && cell.kind !== 'rowLabel' && usesTotalFace(row.kind)
        ? fonts.totalValue
        : col.emphasis === 'strong'
          ? strongColumnFont(font, col, cell, row.kind, theme)
          : col.emphasis === 'muted' && isCohortDensity(density)
            ? { ...font, weight: fonts.body.weight }
            : font;

    const enc = col.cellEncoding;
    const box = { x: cx, y: ry, w, h: rh };
    const context = {
      cell,
      box,
      theme,
      ...(options.palette === undefined ? {} : { palette: options.palette }),
      // Without a polarity a change is neither good nor bad: its arrow takes the figure's ink.
      ...(enc?.type !== 'arrow' || (cell.tone === 'neutral' && col.polarity) ? {} : { toneInk: cell.tone === 'neutral' ? groundInk(textGround, tableInk('figure')) : toneInk(textGround, cell.tone) }),
      measure,
      nodeId: (suffix: string) => tableCellNodeId(suffix, rowId, colId),
      owner,
    };
    const stats = numericStats.get(colId);
    let encodingInk: Paint | undefined;
    // A badge lays its own ground under the figure, a heat band under all of the cell's text; each picks its ink there.
    const ownGround = hasPolarityBadge(cell, col);
    const lane = heatLanes.get(colId);
    if ((col.kind === 'value' || col.kind === 'computed') && enc?.type === 'heat' && lane) {
      const heat = emitHeat({ ...context, box: tintBox }, lane, enc);
      // A cell the lane leaves bare (a total, by default) keeps the ground below under its text.
      const heatGround = heat.nodes.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect')?.fill;
      if (heatGround !== undefined) textGround = heatGround;
      nodes.push(...heat.nodes);
      if (!cell.deEmphasized && !(cell.relation === 'ofWhich' && ofWhichMuted)) encodingInk = heat.ink;
      // The darkest band prints on the full ink and the skipped column
      // whispers: the band decides the weight as well as the ground.
      if (heat.weight !== undefined && !isTotal) drawnFont = { ...drawnFont, weight: heat.weight };
    } else if ((col.kind === 'value' || col.kind === 'computed') && enc?.type === 'inCellBar' && stats) {
      nodes.push(
        ...emitInCellBar(context, {
          contentBox: { x: contentX, y: ry, w: contentW, h: rh },
          maxAbs: stats.maxAbs,
          textReserve: stats.textReserve,
        }),
      );
    } else if (stats && arrowScale(col) !== undefined) {
      const textW = measure(cell.displayed, font).width;
      // A left-aligned figure moves right for its arrow, as in the grid.
      if (align === 'start') tx += measure('↗', font).width + 4;
      nodes.push(...emitArrow(context, { scale: arrowScale(col)!, target: options.target, textScale: textScaleOf(options), font, maxAbs: stats.maxAbs, valueX: align === 'end' ? tx : align === 'middle' ? tx + textW / 2 : tx + textW }));
    }

    // polarityBadge encoding: tinted backing behind the number
    if (ownGround) {
      const badgeH = chipHeight(rh, font.size);
      const tw = measure(text, figureFont(font, cellDrawsTabular(theme, col.kind, text))).width;
      nodes.push({
        t: 'rect',
        id: tableCellNodeId('badge', rowId, colId),
        rect: {
          x: Math.round(cx + w - padEnd(col) - tw - 6),
          y: Math.round(textTop + (font.size * 1.2 - badgeH) / 2),
          w: Math.round(tw + 12),
          h: badgeH,
        },
        fill: chipPaints(theme, cell.tone, options.palette).fill,
        radius: surface.chipRadius,
        owner,
        part: 'tableBadge',
      });
      tx = cx + w - padEnd(col);
    }

    // ink policy: empty-state glyphs whisper everywhere (never bold, never
    // toned); a muted column and a level-4 row label whisper too;
    // then de-emphasis; then judgment tone
    const isGlyph = cell.state !== 'value';
    const quiet =
      col.emphasis === 'muted';
    // A glyph, a muted column and a zero take the secondary ink (`table.inks.secondary`).
    // A driver prints in the driver ink; one that `options.driverTones` allows takes the tone its figure earned (a neutral figure and the label keep the ink).
    const driverToned = row.driverTone === true && cell.kind !== 'rowLabel' && cell.state === 'value' && cell.tone !== 'neutral';
    const plainInk: Paint = row.kind === 'driver' && !driverToned ? tableInk('driver')
      : cell.kind === 'rowLabel' && (row.kind === 'detail' || row.kind === 'split') ? tableInk('child')
      : isGlyph
      ? tableInk('secondary')
      : quiet
        ? tableInk('secondary')
      : isSection && sectionInk !== undefined
        ? { token: sectionInk }
      : (encodingInk ??
        (cell.deEmphasized || (cell.relation === 'ofWhich' && ofWhichMuted)
          ? tableInk('secondary')
          : cell.tone === 'neutral'
            ? cell.zero ? tableInk('secondary') : tableInk(cell.kind === 'rowLabel' ? 'label' : 'figure')
            : theme.table?.tones === 'fill' && (col.kind === 'value' || col.kind === 'computed') && !isTotal
              ? tableInk('figure')
              // A polarity badge's text sits on its chip, which the one colour per tone already reads on.
              : enc?.type === 'polarityBadge' ? toneTextPaint(theme, cell.tone, options.palette) : toneInk(textGround, cell.tone)));
    const ink = ownGround ? polarityBadgeInk(theme, cell, col, row, options.palette) : groundInk(textGround, plainInk);

    // The matrix says its numbers through its grounds; the core columns
    // beside it and the closing row under it still print theirs.
    const printsFigure = figures || !heatColumn(col) || isTotal;
    if (cell.kind === 'rowLabel' && row.operator !== undefined && operatorSlot > 0) nodes.push({
      t: 'text', id: `operator:${rowId}`, x: tx - operatorSlot, y: textTop, lines: [row.operator], align: 'start', font, ink: groundInk(textGround, tableInk('operator')), owner, part: 'tableOperator', typeRole: 'label', role: 'category',
    });
    if (printsFigure) nodes.push({
      t: 'text', typeRole: 'label',
      id: tableCellNodeId('cell', rowId, colId),
      x: tx,
      y: textTop,
      lines,
      ...(cutTitle !== undefined ? { title: cutTitle } : {}),
      align: drawnAlign,
      font: drawnFont,
      ink,
      owner,
      part: 'tableCell', ...cellRole(col.kind, lines.join(' ')),
      ...(cell.displayed === ''
        ? {}
        : {
            display:
              cell.state === 'value'
                ? { value: cell.displayed }
                : { state: cell.displayed },
          }),
    });

    // The lines inside the cell: the row label column prints each
    // line's authored label on its baseline, a value column prints that
    // line's own cell. A signed change carries its judgment tone; a share or
    // a year-on-year reference whispers. No line is ever invented text.
    if (inline.lines.length > 0 && (col.kind === 'rowLabel' || col.kind === 'value' || col.kind === 'computed')) {
      const base = inline.note === undefined ? 0 : 1;
      let lineY = blockTop + valueBox + head + ladder.inlineGap + base * inline.box;
      for (const [index, line] of inline.lines.entries()) {
        const baseLineFont = changeLineFont(theme, ladder, row.step, col.kind === 'rowLabel');
        const driverLine = row.kind === 'driver' || line.kind === 'driver';
        const lineFont = driverLine && theme.table?.driver?.italic !== false ? { ...baseLineFont, style: 'italic' as const } : baseLineFont;
        const lineCell = line.cells[colId];
        // A line's label stays inside its track: cut, never run into the figures.
        const printed = col.kind === 'rowLabel'
          ? ellipsize(line.label, lineFont, contentW - indent - inlineLabelIndent(theme), measure).text
          : (lineCell?.displayed ?? '');
        const y = lineY + (inline.box - lineFont.size * 1.2) / 2;
        lineY += inline.box;
        // The note of a `noteLine` column owns this slot: the line it stands
        // in holds no value here, and two texts on one baseline is a smear.
        // The line keeps its place in the accessible table.
        if (inline.noteSlots.get(colId) === base + index) continue;
        if (!printed) continue;
        // A line takes the tone its cell carries: a signed change's judgement, or one the author or the compiler gave.
        const toned = col.kind !== 'rowLabel' && lineCell?.state === 'value' && lineCell.tone !== 'neutral';
        nodes.push({
          t: 'text', typeRole: 'label',
          id: tableCellNodeId('cellline', rowId, colId, line.id),
          // A line sits under its figure: a column's alignment seats both.
          x: col.kind === 'rowLabel' && align === 'start' ? contentX + indent + inlineLabelIndent(theme) : align === 'middle' ? cx + w / 2 : align === 'start' ? contentX + indent : cx + w - padEnd(col),
          y,
          lines: [printed],
          align,
          font: lineFont,
          ink: groundInk(textGround, driverLine && !(toned && (row.driverTone === true || line.driverTone === true)) ? tableInk('driver') : toned && !(theme.table?.tones === 'fill' && lineCell!.tone === 'warn') ? toneInk(textGround, lineCell!.tone as 'good' | 'bad' | 'warn')
            : tableInk('secondary')),
          owner,
          part: 'tableCellLine',
          ...(col.kind === 'rowLabel' ? { role: 'category' as const } : cellRole(col.kind, printed)),
          ...(lineCell === undefined || lineCell.displayed === '' || col.kind === 'rowLabel'
            ? {}
            : { display: lineCell.state === 'value' ? { value: lineCell.displayed } : { state: lineCell.displayed } }),
        });
      }
    }

    // The unit affix: "Revenue (net) $k". It is not a line of its own, so the
    // change lines under the label stay level with the ones under the values.
    if (affixWidth > 0) {
      nodes.push({
        t: 'text', typeRole: 'label',
        id: `unit:${rowId}`,
        // Measured in the face the label is drawn in: a bolder label measured in the body face ran
        // into its unit ("marginof product sales"). Under the label, the unit starts its own line.
        x: affixBelow.has(rowId) ? tx : tx + measure(lines[lines.length - 1] ?? text, drawnFont).width + Math.max(theme.table?.qualifier?.gap ?? 4, measure(' ', affixFont).width),
        // baseline lock: the affix shares the label's baseline exactly
        y: affixBelow.has(rowId) ? textTop + lines.length * font.size * 1.2
          : textTop + (lines.length - 1) * font.size * 1.2 + (font.size - affixFont.size) * TEXT_ASCENT,
        lines: [row.unitAffix!],
        align: 'start',
        font: affixFont,
        ink: groundInk(textGround, tableInk(row.kind === 'driver' ? 'driver' : 'qualifier')),
        owner,
        part: 'tableRowUnit',
        // A hoisted scale letter is a number's tail and takes the figures;
        // an authored unit is a phrase ("$ per order") and reads as prose,
        // which is the composed-role rule.
        role: composedTextRole(row.unitAffix!, 'caption'),
      });
    }

    if (badge !== undefined) {
      const chip = chipPaints(theme, badge.tone, options.palette);
      const chipH = chipHeight(rh, fonts.chip.size);
      // The chip sits on the drawn end of the heading. The measurer adds WIDTH_SAFETY so a text never
      // overflows its box; here that margin would be extra air growing with the heading, 1.6 px after
      // a cut 18-letter one against 0.4 px after "COST", so it comes off.
      const chipX = Math.round(tx + headingW() + BADGE_GAP);
      // Beside a wrapped heading the chip is centred on the lines, clear of each of them, as the grid seats it.
      const chipY = Math.round(textTop + (lines.length * font.size * 1.2 - chipH) / 2);
      nodes.push({
        t: 'rect', id: `sectionbadge:${rowId}`, rect: { x: chipX, y: chipY, w: badgeW, h: chipH }, fill: chip.fill,
        radius: language.squareChips ? 0 : surface.chipRadius, owner, part: 'tableSectionBadge',
      });
      nodes.push({
        t: 'text', typeRole: 'label', id: `sectionbadge-text:${rowId}`, x: chipX + badgeW / 2, y: chipY + (chipH - fonts.chip.size * 1.2) / 2,
        lines: [badge.text], align: 'middle', font: fonts.chip, ink: chip.ink, owner, part: 'tableSectionBadge', role: 'category',
        display: { state: badge.text },
      });
    }

    // A collapsed parent says how many lines it hides, in the noun the author
    // wrote for that level. Without `levelNouns` there is no hint: the engine
    // does not invent the word.
    if (parentRow && !expanded && align === 'start') {
      const noun = table.levelNouns?.[cell.level + 1];
      const count = childCount.get(rowId) ?? 0;
      if (noun !== undefined && count > 0) {
        const word = count === 1 ? noun.one : noun.other;
        const hintX = tx + (badge !== undefined && lines.length > 1 ? headingW() : measure(lines[lines.length - 1] ?? text, font).width + lineAffix) + badgeReserve + HINT_GAP;
        // the label track pays for the hint at its natural width. A frame that squeezes the
        // track cuts the hint to the room the label cell has left, keeping the count ("· 2…"), and
        // leaves it out where not even that fits, so it never runs on into the next column.
        const full = `· ${count} ${word}`;
        const room = contentX + contentW - hintX;
        const short = `· ${count}…`;
        const hint = measure(full, fonts.hint).width <= room ? { text: full }
          : measure(short, fonts.hint).width <= room ? { text: short, title: full } : undefined;
        if (hint !== undefined) nodes.push({
          t: 'text', typeRole: 'label',
          id: `hint:${rowId}`,
          x: hintX,
          y: textTop + (lines.length - 1) * font.size * 1.2 + (font.size - fonts.hint.size) * TEXT_ASCENT,
          lines: [hint.text],
          ...(hint.title === undefined ? {} : { title: hint.title }),
          align: 'start',
          font: fonts.hint,
          ink: groundInk(textGround, tableInk('secondary')),
          owner,
          part: 'tableCollapsedHint', role: 'category',
        });
      }
    }

    const noteSlot = inline.noteSlots.get(colId);
    if (cell.note && noteSlot !== undefined) {
      // A second line under the figure, on the ladder's inline step in the
      // muted ink, in the slot the lines left it.
      const noteFont = theme.table?.inline === undefined ? inlineFont(row.step, false) : changeLineFont(theme, ladder, row.step);
      nodes.push({
        t: 'text', typeRole: 'footnote',
        id: tableCellNodeId('note', rowId, colId),
        x: align === 'end' ? cx + w - padEnd(col) : align === 'middle' ? cx + w / 2 : contentX + indent,
        y: blockTop + valueBox + head + ladder.inlineGap + noteSlot * inline.box
          + (inline.box - noteFont.size * 1.2) / 2,
        lines: [cell.note],
        align,
        font: noteFont,
        ink: groundInk(textGround, tableInk('secondary')),
        owner,
        part: 'tableCellNote',
      });
    } else if (cell.note && col.kind === 'rowLabel' && inline.note !== undefined) {
      // Under the label, on the ladder's inline step. The lines a
      // row prints start one box further down, so nothing collides.
      const noteFont = inlineFont(row.step, false);
      nodes.push({
        t: 'text', typeRole: 'footnote',
        id: tableCellNodeId('note', rowId, colId),
        x: contentX + indent,
        y: blockTop + valueBox + head + ladder.inlineGap + (inline.box - noteFont.size * 1.2) / 2,
        lines: [cell.note],
        align: 'start',
        font: noteFont,
        ink: groundInk(textGround, tableInk('secondary')),
        owner,
        part: 'tableCellNote',
      });
    } else if (cell.note) {
      // A wrapped cell carries its note after the last line, on that line's baseline.
      const lastLine = lines[lines.length - 1] ?? text;
      const noteX =
        align === 'end' ? tx - measure(lastLine, font).width - 4 : tx + measure(lastLine, font).width + 4;
      // baseline lock: the note shares its host numeral's baseline exactly
      const hostFont = drawnFont;
      const noteY = textTop + (lines.length - 1) * font.size * 1.2 + (hostFont.size - fonts.note.size) * TEXT_ASCENT;
      nodes.push({
        t: 'text', typeRole: 'footnote',
        id: tableCellNodeId('note', rowId, colId),
        x: noteX,
        y: noteY,
        lines: [cell.note],
        align: align === 'end' ? 'end' : 'start',
        font: fonts.note,
        ink: groundInk(textGround, tableInk('secondary')),
        owner,
        part: 'tableCellNote',
      });
    }
  }

  // ---- coarse claims (structure-proportional) ----
  // No table cell consults collision claims. Append the exact debug records without building an unused spatial index.
  const occupied: OccupiedClaim[] = [...framePlan.claims];
  if (headsDrawn) occupied.push({ rect: { x: rowX, y: gridY, w: rowW, h: headerH }, kind: 'mark', owner: {}, part: 'tableHeader' });
  for (const row of rows) {
    const { y: ry, h: rh } = rowY.get(row.id)!;
    occupied.push({ rect: { x: rowX, y: ry, w: rowW, h: rh }, kind: 'mark', owner: { rowId: row.id }, part: 'tableRow' });
  }
  for (const col of cols) {
    const { x: cx, w } = colX.get(col.id)!;
    occupied.push({ rect: { x: cx, y: gridY, w, h: tableH }, kind: 'mark', owner: { colId: col.id }, part: 'tableColumn' });
  }

  const marks: TableMarks = {
    table: { x: gridX, y: gridY, w: tableW, h: tableH },
    headerBand: { x: gridX, y: gridY, w: tableW, h: headerH },
    columns: cols.map((c) => ({ id: c.id, ...colX.get(c.id)! })),
    rows: rows.map((r) => ({ id: r.id, ...rowY.get(r.id)! })),
  };

  for (const [index, col] of table.columns.entries()) {
    if (col.encoding?.kind !== 'column') continue;
    pushAll(warnings, thinSparkColumns(nodes.find((node) => node.part === 'tableSparkColumn' && node.owner?.colId === col.id), ['data', 'columns', index, 'encoding']));
  }

  // Text on an authored ground on the other side of the page's lightness that keeps no tone, or reads under 4.5:1: warn, in every theme it is painted in.
  const paintWarningRules: PaintWarningRule[] = [];
  if (groundTexts.size > 0) {
    const texts = options.colorblindSafe === true ? colorblindRoles([...groundTexts.values()]).value : [...groundTexts.values()];
    paintWarningRules.push({ kind: 'table-ground-text', texts, before: warnings.length });
    pushAll(warnings, groundTextWarnings(theme, texts));
  }

  // colorblindSafe swaps every good/bad paint the table drew.
  const scene = options.colorblindSafe === true ? colorblindRoles(nodes).value : nodes;


  return {
    type: 'table',
    size,
    sizing,
    plot,
    scene,
    labels: [],
    axes: [],
    annotations: [],
    frame: frame.frame,
    marks,
    derived: { table, computedCells: resolved.computedCells },
    a11y: tableA11y(options, dataRows.length, cols.length),
    warnings,
    ...(paintWarningRules.length > 0 ? { paintWarningRules } : {}),
    debug: { occupied, decisions: [] },
  };
  }, plannedCuts);
  }
  };
}

function widthAt(plan: TableWidthRungPlan, id: Id): number {
  return plan.widths[plan.columnIndex.get(id)!]!;
}

function tableSizing(size: Size, plot: Rect, bottom: number, totalW: number, minimumW: number) {
  return rowSizing('table', size, {
    chromeH: size.height - plot.h,
    minimumRowsH: bottom - plot.y + 4,
    naturalRowsH: bottom - plot.y + 4,
    minWidth: size.width - plot.w + minimumW,
    naturalWidth: size.width - plot.w + totalW,
  });
}

/**
 * A status label cut to the room its chip or square group leaves in the
 * track; null where that room is under the cut floor or keeps no letter, so
 * the mark draws alone. Under the floor a short label that fits the track
 * without the cell padding (`trackRoom`) still prints whole.
 */
function fitStatusLabel(label: string, font: FontSpec, room: number, trackRoom: number, measure: TextMeasurer): { text: string; title?: string } | null {
  const width = measure(label, font).width;
  if (width <= room) return { text: label };
  if (room < CUT_MIN) return width <= trackRoom ? { text: label } : null;
  const cut = cutWithTitle(label, font, room, measure);
  // A cut that keeps no letter reads as nothing: the mark draws alone.
  return cut.text === '…' || cut.text === '' ? null : cut;
}

/**
 * The single-line text of a cell and the `<title>` of a cut: a
 * wrapped cell draws its lines, a row label or prose cell too wide for one
 * line is cut last with its full text kept.
 */
function cellText(
  cell: { displayed: string }, kind: string, isSection: boolean, font: FontSpec, maxW: number,
  wrapped: string[] | undefined, wrappedTitle: string | undefined, measure: TextMeasurer, sectionCase?: 'upper' | 'asis',
): { text: string; title?: string } {
  const text = isSection && sectionCase !== 'asis' ? sectionText(cell.displayed) : cell.displayed;
  if (wrapped) return { text: wrapped[0] ?? text, ...(wrappedTitle !== undefined ? { title: wrappedTitle } : {}) };
  if ((kind === 'rowLabel' || kind === 'text') && measure(text, font).width > maxW) {
    return cutWithTitle(text, font, Math.max(maxW, CUT_MIN), measure);
  }
  return { text };
}

/** A section heading keeps its tracked capitals whatever the column heads do. */
function sectionText(s: string): string {
  return s.toUpperCase();
}

function encodingSparklineNodes(
  col: ResolvedColumn,
  row: ResolvedRow,
  box: Rect,
  theme: Theme,
  palette: string | undefined,
  measure: TextMeasurer,
  domain: SparklineDomain | undefined,
  language: string | undefined,
): SceneNode[] {
  if (row.role === 'section' || col.encoding?.type !== 'sparkline') return [];
  const values = sparklineSourceValues(row, col.encoding.sourceColumns);
  return emitSparkline(
    {
      cell: row.cells[col.id]!,
      box,
      theme,
      ...(palette === undefined ? {} : { palette }),
      measure,
      nodeId: (suffix) => tableCellNodeId(suffix, row.id, col.id),
      owner: { rowId: row.id, colId: col.id },
    },
    values,
    {
      kind: col.encoding.kind ?? 'line',
      domain: domain ?? tableSparklineDomain([row], col.encoding.sourceColumns, col.encoding.kind ?? 'line'),
      lastText: sparklineLastText(row, col.encoding.sourceColumns),
      language,
    },
  );
}

function transparentCss(css: string): boolean {
  return css.trim().toLowerCase() === 'transparent';
}
