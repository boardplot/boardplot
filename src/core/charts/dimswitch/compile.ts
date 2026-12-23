import { toJsonPointer } from '../../diagnostics/jsonPatch';
import { EMPTY_DATA } from '../../emptyData';
import { NormalizeError } from '../../normalize/shared';
import { bandFor } from '../../bandSelect';
import { formatAutomaticPercent, formatPercentagePoints } from '../../format';
import { ENGINE_NOTES, LABEL_WRAP_FLOOR, STRONG_PARENTS, SOFT_LABEL_CAP } from '../table/tracks';
import type { ResolveResult } from '../table/resolve';
import { defaultNotePlacement, disclosureNote, disclosuresShown, engineNote, shownNoteKinds } from '../../notes';
import { generatedIdWarnings } from '../../schema/generatedColumns';
import { runningPeriodIds, saysToDate } from '../../partialPeriod';
import { closestKey } from '../../schema/unknownKeyWords';
import { cappedItems } from '../../frame';
import { localeStrings, stringFields } from '../../strings';
import { chartString as tableString } from '../../strings/table';
import { AUTHORED_EXAMPLES, AUTOMATIC_FORMAT, LABEL_ONLY_ROW, MAGNITUDE_FIGURES, MAGNITUDE_GROUP, parseFormatExample, percentChangeSpec, PERIOD_FIGURES, STAYING_ROW, RULE_SET, readFormatExamples, specUnitKind, UNIT_STAND_INS, unitMagnitude, withUnitStandIns, type MagnitudeGroupSource } from '../../formatSpec';
import type { RuleSet } from '../../numberRule';
import { requestMemo } from '../../layoutPlan';
import { fixedNumbers } from '../../fixedLists';
import { hasFormatRecord, roundsToZero } from '../../formatPrecision';
import { DIMSWITCH_TABLE, type CellState, type CellTone, type ComputedCellRecord, type TableCell, type TableRow } from '../../types/table';
import type { LintWarning } from '../../types/scene';
import type { CompiledDimSwitch, DimSwitchData, DimSwitchExpression, DimSwitchMeasure, DimSwitchMember, DimSwitchOptions, DimSwitchPeriod, DimSwitchSums, DimSwitchComparisonKind, DimSwitchJudgeBase } from './types';
import { maxOf } from '../../arrays';
import { cleanDiff, cleanSum } from '../../geometry';
import { emptyIdRecord } from '../../idRecords';
import { unknownHeadlineMeasure } from './dataChecks';

const key = (...parts: string[]) => JSON.stringify(parts);

export class DimSwitchIdError extends NormalizeError {}

/** The caller edits dimswitch widths, not the columns made by this compiler. */
export function dimSwitchTableWarnings(warnings: readonly LintWarning[], { columnOverrides: overrides, widths }: Pick<DimSwitchOptions, 'columnOverrides' | 'widths'>): LintWarning[] {
  return warnings.map(warning => {
    if ((warning.code !== 'table-column-clipped' && warning.code !== 'table-column-widened') || warning.owner?.colId === undefined) return warning;
    const id = warning.owner.colId;
    const width = id === 'label' || id === 'range' ? id : id === 'pp' || id === 'pl' ? 'change' : 'period';
    const need = warning.detail?.natural ?? warning.detail?.widened;
    if (overrides?.[id]?.width !== undefined) return { ...warning, field: ['options', 'columnOverrides', id, 'width'],
      suggest: `Set options.columnOverrides.${id}.width to ${need} px or more so this column fits.` };
    return { ...warning, field: ['options', 'widths', width],
      ...(widths?.[width] === undefined ? { message: warning.message.replace('the authored width', 'its default width') } : {}),
      suggest: `Set options.widths.${width} to ${need} px or more so this column fits.` };
  });
}
/** The displayed periods the host keeps: the one filter of `columnVisibility`, for the compile and the card search. */
export const hostPeriods = (data: DimSwitchData, options: DimSwitchOptions): DimSwitchPeriod[] => data.periods.filter(p => !p.kind && options.columnVisibility?.[p.id] !== false);
const noteName = (p: DimSwitchPeriod, options: DimSwitchOptions) =>
  (options.columnOverrides?.[p.kind ? 'range' : p.id]?.label ?? p.label).trim() || p.label;

function runningColumns(data: DimSwitchData): ReadonlySet<string> {
  return requestMemo(data, 'dimswitch:running-periods', () => {
    const periods = data.periods.filter(p => !p.kind);
    const actual = new Set<string>();
    if (periods.some(p => p.partial)) {
      for (const { periodId, sums } of data.facts) {
        if (Object.values(sums).some(value => value !== null)) actual.add(periodId);
      }
    }
    const running = runningPeriodIds(periods, ci => actual.has(periods[ci]!.id));
    // The Range summarises the window and has its own coverage.
    const range = data.periods.find(p => p.kind === 'range');
    if (range?.partial) running.add(range.id);
    return running;
  });
}

function partialPeriodText(periods: DimSwitchPeriod[], options: DimSwitchOptions, toDate: string): string {
  if (periods.length === 0 || toDate === '') return '';
  return `${periods.map(period => noteName(period, options)).join(', ')} ${toDate}`;
}

function periodNotes(options: DimSwitchOptions, strings: ReturnType<typeof localeStrings>, hidden: DimSwitchPeriod[],
  star: string, partialText: string, noteFits: boolean): string[] {
  const omitted = hidden.map(p => p.label);
  const full = stringFields(strings.hiddenPeriods, { periods: omitted.join(', ') });
  const listed = cappedItems(omitted, { notes: options.notes, strings });
  const short = stringFields(strings.hiddenPeriods, { periods: listed.join(', ') });
  return [
    ...(partialText && !noteFits ? [disclosureNote(`${star ? `${star} ` : ''}${partialText}`)] : []),
    ...(hidden.length ? [engineNote(full, 'disclosure', short === full ? undefined : short)] : []),
  ];
}
/** Set where a fixed height has no room for the note of a partial window with no head: the note leaves the frame, so it never raises the floor. */
export const PARTIAL_NOTE_OFF = Symbol('dimswitchPartialNoteOff');
/** A partial window with no head to say so, where the frame cannot print the note. */
export const PARTIAL_NOTE_OFF_FRAME = 'dimswitch-partial-note-off-frame';
export const partialNoteWarning = (note: string): LintWarning => ({ code: PARTIAL_NOTE_OFF_FRAME, severity: 'warn', field: ['options', 'columnHeads'],
  message: `columnHeads: false removes the head that says "${note}", and the frame has no place for that note.`,
  suggest: 'Make room in options.footnotes, list note in options.notes.show, or keep the head.' });
const printsValue = (row: TableRow) => Object.values(row.cells ?? {}).some(cell => cell !== null && cell !== undefined && !(typeof cell === 'object' && cell.missing === 'blank'));
export const LABELS_ONLY = 'dimswitch-labels-only';
/** The label-only warning of a table whose hidden Total leaves no drawn row with a value. Depth and folds decide, so React asks again with its own folds. */
export function hiddenTotalFoldWarnings(rows: readonly TableRow[], collapsed: Iterable<string>, totalId: string): LintWarning[] {
  const folded = new Set(collapsed), byId = new Map(rows.map(row => [row.id, row]));
  const open = (row: TableRow) => { for (let id = row.parentId; id !== undefined; id = byId.get(id)?.parentId) if (folded.has(id)) return false; return true; };
  if (rows.some(row => !row.inline && printsValue(row) && open(row))) return [];
  return [{ code: LABELS_ONLY, severity: 'warn', field: ['options', 'rowVisibility', totalId],
    message: 'rowVisibility hides the Total, and no drawn row prints a value, so the table draws its labels only.',
    suggest: 'Raise options.depth or open rows in options.expansion, so that member rows print, or keep the Total.' }];
}
export const dimswitchRowId = (variant: string, member: string, measure?: string): string => key(variant, member, ...(measure ? [measure] : []));

function tableOptionsOf(options: DimSwitchOptions) {
  const {variant:_v,depth:_d,splits:_sp,order:_o,show:_sh,thresholds:_t,minimumSample:_m,expansion:_e,widths:_w,columnOverrides:_overrides,columnOrder:_co,bars:_b,rowVisibility:_rv,...tableOptions}=options;
  // Generated columns already applied visibility. A cohort row cannot hold the two-line dimswitch cell.
  if (tableOptions.columnVisibility) tableOptions.columnVisibility={};
  if ((tableOptions.density as string | undefined)?.startsWith('cohort')) delete tableOptions.density;
  return tableOptions;
}

const tableDefaults = (form: DimSwitchForm, pinned: CompiledDimSwitch['options']['stickyLabels']) => ({
  variant:'steering' as const,stickyLabels:pinned,mountCollapsed:false,
  labelIndent:form.card ? {base:12,step:12} : {base:25,step:17},...(form.card ? {cellPadX:3} : {}),
});

/** Current visibility keeps the compiler's property order even when the input adds or removes the field. */
export function currentDimSwitchOptions(compiled: CompiledDimSwitch['options'], options: DimSwitchOptions, form: DimSwitchForm, effectLabel?: string): CompiledDimSwitch['options'] {
  const {inlineVisibility:_inline,expansion,...kept}=compiled;
  const tableOptions=tableOptionsOf(options);
  return {...tableDefaults(form,kept.stickyLabels),...tableOptions,...kept,
    ...(effectLabel ? {inlineVisibility:{effect:false,...tableOptions.inlineVisibility}} : {}),expansion};
}

/** Fields of a resolved expression (measure references are inlined before this runs). */
const fields = (expr: DimSwitchExpression): string[] => typeof expr === 'number' || 'measure' in expr ? [] : 'field' in expr ? [expr.field] : 'total' in expr ? [] : [...fields(expr.a), ...fields(expr.b)];
/** Measure ids an expression names. */
const refs = (expr: DimSwitchExpression): string[] => typeof expr === 'number' || 'field' in expr ? [] : 'measure' in expr ? [expr.measure] : 'total' in expr ? refs(expr.total) : [...refs(expr.a), ...refs(expr.b)];
/** Sums fields an expression reads from the Total. */
const totalFields = (expr: DimSwitchExpression): string[] => typeof expr === 'number' || 'field' in expr || 'measure' in expr ? [] : 'total' in expr ? fields(expr.total) : [...totalFields(expr.a), ...totalFields(expr.b)];
const usesTotal = (expr: DimSwitchExpression): boolean => typeof expr === 'number' || 'field' in expr || 'measure' in expr ? false : 'total' in expr || usesTotal(expr.a) || usesTotal(expr.b);
const percentMeasure = (m: DimSwitchMeasure) => m.scale === 'percent' || (m.format !== undefined && specUnitKind(parseFormatExample(m.format)) === 'percent');
const affix = (m: DimSwitchMeasure): string | undefined => {
  const kind = m.format ? specUnitKind(parseFormatExample(m.format)) : m.scale === 'percent' ? 'percent' : undefined;
  return (m.unit === '%' || m.unit === 'pp') && (kind === 'percent' || kind === 'pp') ? undefined : m.unit;
};
interface Value { raw: number | null; state: CellState; blank?: boolean; negativeBase?: true }
/** The pointer of the one authored entry of `list` with this id, or no pointer ([]): React compiles without the schema, so an id can repeat there. */
const pointAt = (at: readonly (string | number)[], list: readonly { id: string }[], id: string, ...field: string[]): (string | number)[] => {
  const hits = list.flatMap((entry, index) => entry.id === id ? [index] : []);
  return hits.length === 1 ? [...at, hits[0]!, ...field] : [];
};
const combine = (op: 'add' | 'sub' | 'mul' | 'div', a: number, b: number) => op === 'sub' ? cleanDiff(a, b) : op === 'add' ? cleanSum([a, b]) : op === 'mul' ? a * b : a / b;
function evaluate(expr: DimSwitchExpression, sums: DimSwitchSums | undefined, total?: DimSwitchSums): Value {
  if (typeof expr === 'number') return { raw: expr, state: 'value' };
  if ('measure' in expr) throw new Error(`dimswitch internal: unresolved measure reference '${expr.measure}'`);
  if ('total' in expr) return evaluate(expr.total,total,total);
  if ('field' in expr) {
    const raw = sums?.[expr.field];
    return typeof raw === 'number' ? { raw, state: 'value' } : { raw: null, state: 'missing' };
  }
  const a = evaluate(expr.a, sums, total), b = evaluate(expr.b, sums, total);
  if (a.raw === null || b.raw === null) return { raw: null, state: a.state === 'missing' || b.state === 'missing' ? 'missing' : 'nm' };
  if (expr.op === 'div' && b.raw === 0) return { raw: null, state: a.raw === 0 ? 'na' : 'nm' };
  const raw = combine(expr.op, a.raw, b.raw) * (expr.factor ?? 1);
  // A divisor written as a number is the author's own constant; a negative one that comes from the sums is a base that went negative.
  const negativeBase = a.negativeBase || b.negativeBase || (expr.op === 'div' && b.raw < 0 && typeof expr.b !== 'number');
  return Number.isFinite(raw) ? { raw, state: 'value', ...(negativeBase ? { negativeBase: true as const } : {}) } : { raw: null, state: 'nm' };
}
/** A driver formula over measure values; null when a value is missing or a step divides by zero. */
function formula(expr: DimSwitchExpression, values: ReadonlyMap<string, number>): number | null {
  if (typeof expr === 'number') return expr;
  if ('measure' in expr) return values.get(expr.measure) ?? null;
  if ('field' in expr || 'total' in expr) return null;
  const a = formula(expr.a, values), b = formula(expr.b, values);
  if (a === null || b === null || (expr.op === 'div' && b === 0)) return null;
  const raw = combine(expr.op, a, b) * (expr.factor ?? 1);
  return Number.isFinite(raw) ? raw : null;
}
/**
 * Shapley shares of a formula's change from the reference to the current
 * values: each driver's marginal effect averaged over every order in which
 * the drivers move. The shares add up to the formula's change exactly.
 */
function shapley(expr: DimSwitchExpression, ids: string[], current: number[], reference: number[]): (number | null)[] {
  const n = ids.length, fact = [1];
  for (let i = 1; i <= n; i++) fact[i] = fact[i - 1]! * i;
  const cache = new Map<number, number | null>();
  const at = (mask: number) => {
    if (!cache.has(mask)) cache.set(mask, formula(expr, new Map(ids.map((id, i) => [id, mask & (1 << i) ? current[i]! : reference[i]!]))));
    return cache.get(mask)!;
  };
  return ids.map((_, i) => {
    let share = 0;
    for (let mask = 0; mask < 1 << n; mask++) {
      if (mask & (1 << i)) continue;
      const with_ = at(mask | (1 << i)), without = at(mask);
      if (with_ === null || without === null) return null;
      let k = 0; for (let m = mask; m; m &= m - 1) k++;
      share += fact[k]! * fact[n - k - 1]! / fact[n]! * (with_ - without);
    }
    return share;
  });
}
function change(current: Value, prior: Value, mode: DimSwitchMeasure['change']): Value {
  if (prior.raw === null) return {raw:null,state:prior.state==='missing' ? 'na' : 'nm'};
  if (current.raw === null) return {raw:null,state:current.state==='missing' ? 'missing' : 'nm'};
  if (mode === 'pp') return {raw:cleanDiff(current.raw,prior.raw),state:'value'};
  if (mode === 'absolute') return {raw:current.raw-prior.raw,state:'value'};
  if (current.raw === 0 && prior.raw === 0) return {raw:null,state:'missing',blank:true};
  if (prior.raw <= 0) return {raw:null,state:'nm'};
  const raw=100*(current.raw-prior.raw)/prior.raw;
  return Number.isFinite(raw) ? {raw,state:'value'} : {raw:null,state:'nm'};
}
const thresholds = { volume: [2,10], cost: [5,15], rate: [3,10] } as const;
interface Judgement { tone: CellTone; strong?: true }
const NEUTRAL: Judgement = { tone: 'neutral' };
const ladder = (delta: number, [low, high]: readonly [number, number]): Judgement =>
  // A favourable change past the second threshold is a strong good.
  delta >= high ? { tone: 'good', strong: true } : delta >= low ? { tone: 'good' } : delta <= -high ? { tone: 'bad' } : delta <= -low ? { tone: 'warn' } : NEUTRAL;
const sampled = (base: DimSwitchJudgeBase | undefined, windows: (DimSwitchSums | undefined)[], options: DimSwitchOptions) =>
  base === undefined || (typeof base === 'string' ? [base] : base).every(field=>windows.every(s=>typeof s?.[field] === 'number' && s[field] >= (options.minimumSample?.[field] ?? 0)));
const thresholdFor = (family: NonNullable<DimSwitchMeasure['judge']>['family'], kind: DimSwitchComparisonKind, options: DimSwitchOptions) =>
  options.thresholds?.[kind]?.[family] ?? options.thresholds?.[family] ?? (family === 'effect' ? undefined : thresholds[family]);
function judge(m: DimSwitchMeasure, current: Value, prior: Value, windows: (DimSwitchSums | undefined)[], partial: boolean, options: DimSwitchOptions, effect: number | null, kind: DimSwitchComparisonKind): Judgement {
  if (!m.judge || partial || !sampled(m.judge.base, windows, options)) return NEUTRAL;
  if (m.judge.family === 'effect') return effect === null || effect === 0 ? NEUTRAL : ladder(effect, thresholdFor('effect',kind,options)!);
  if (current.raw === null || prior.raw === null || prior.raw === 0) return NEUTRAL;
  const delta = 100*(current.raw-prior.raw)/Math.abs(prior.raw) * (m.judge.family === 'cost' ? -1 : 1);
  return ladder(delta, thresholdFor(m.judge.family,kind,options)!);
}
function judgeBand(m: DimSwitchMeasure, value: Value, windows: (DimSwitchSums | undefined)[], partial: boolean, options: DimSwitchOptions): Judgement {
  if (!m.bands || value.raw === null || partial || !sampled(m.judge?.base,windows,options)) return NEUTRAL;
  return {tone:bandFor(value.raw,m.bands).tone ?? 'neutral'};
}
function cell(value: Value, judgement: Judgement = NEUTRAL, format?: string): TableCell {
  if (value.raw === null) return value.state === 'missing' ? null : {state:value.state === 'na' ? 'na' : 'nm'};
  return {v:value.raw,tone:judgement.tone,...(judgement.strong ? {strong:true as const} : {}),...(format ? {format}: {})};
}
const withBar = (value: TableCell, share: number): TableCell =>
  value !== null && typeof value === 'object' && typeof value.v === 'number' && value.v > 0 && share > 0 ? { ...value, bar: Math.min(1, share) } : value;
const GLYPH = { add: '+', sub: '−', mul: '×', div: '÷' } as const;
const signedFormat = (format: string) => format.startsWith('+') ? format : `+${format}`;

/**
 * The automatic card form (no option): the layout asks for it when
 * the full table misses the width. `card` drops the fixed value tracks to what
 * their content measures and narrows the label track; `hide` leaves out that
 * many periods, the first authored first, and says so in a note.
 */
export interface DimSwitchForm { card?: boolean; hide?: number; /** False skips the computed-cell records the React grid never reads. */ records?: false; selectionParents?: Map<string,string>; /** The period figures shared by the cards of one request. */ figures?: CardFigures; periodValues?: DimSwitchPeriodValues; tail?: CardTail }

function referencePeriods(data: DimSwitchData) {
  return requestMemo(data, 'dimswitch:reference-periods', () => new Set(data.facts.filter(f => f.ref).map(f => f.periodId)));
}

/** Adding and dropping periods require independent measures and unambiguous row and column ids. */
function canReusePeriods(data: DimSwitchData, options: DimSwitchOptions, source: CompiledDimSwitch, periods: DimSwitchPeriod[]) {
  return !data.dimension.sums && options.bars !== false && options.rowVisibility?.[data.dimension.total.id] !== false
    && source.warnings.every(w => w.code === 'dimswitch-measure-omitted')
    && !periods.some(p => !p.kind && ['label','range','pp','pl'].includes(p.id))
    && requestMemo(data, 'dimswitch:independent-periods', () =>
      new Set([data.dimension.total.id, ...data.dimension.members.map(member => member.id)]).size === data.dimension.members.length + 1
      && !data.measures.some(m => m.partOf !== undefined || m.drivers !== undefined || m.sign !== undefined || m.result || m.judge?.family === 'effect')
      && new Set(data.periods.map(p => p.id)).size === data.periods.length
      && new Set(data.measures.map(m => m.id)).size === data.measures.length);
}

/** The older part of a wider card is built in front of the periods this fold already compiled. */
interface CardTail {
  periods: DimSwitchPeriod[];
  rows: Map<string, TableRow>;
  records: Map<string, ComputedCellRecord[]>;
  deferredRows?: Map<string, PeriodRecordRow>;
}
export function periodCardTail(data: DimSwitchData, options: DimSwitchOptions, source: CompiledDimSwitch, fromHide: number,
  hide: number, figures: CardFigures): CardTail | undefined {
  if (!(hide > 0 && fromHide > hide) || options.columnHeads === false
    || source.data.columns.some(col => ['range','pp','pl'].includes(col.id))
    || !canReusePeriods(data, options, source, data.periods)) return undefined;
  const omitted = new Set(source.omissions.map(item => item.labelId));
  for (const m of data.measures) {
    // Only a member headline can still draw a child of a measure when its splits are off.
    if (omitted.has('measure:' + m.id) || (m.parentId && !options.splits
      && ((options.variant ?? 'by-measure') === 'by-measure' || !data.dimension.headline.includes(m.id)))) continue;
    if (m.change === 'pp' && !figures.point.has(m.id)) return undefined;
    if (m.change !== 'pp' && m.change !== 'absolute' && !figures.relative.has(m.id)) return undefined;
  }
  const rows = new Map(source.data.rows.map(row => [row.id, row]));
  if (rows.size !== source.data.rows.length) return undefined;
  const periods = hostPeriods(data, options).slice(fromHide);
  const references = referencePeriods(data);
  if (!periods.some(p => references.has(p.id))) return undefined;
  const records = new Map<string, ComputedCellRecord[]>();
  for (const record of source.computedCells) {
    const row = rows.get(record.rowId);
    if (!row || record.kind !== 'calc') return undefined;
    const id = row.inline ? row.parentId! : row.id;
    const list = records.get(id);
    if (list) list.push(record);
    else records.set(id, [record]);
  }
  const notes = (source.options as { [ENGINE_NOTES]?: string[] })[ENGINE_NOTES];
  if (!notes) return undefined;
  const deferred = periodRecordPlans.get(source.computedCells);
  const deferredRows = deferred && new Map(deferred.rows.map(row => [row.id, row]));
  return { periods, rows, records, deferredRows };
}

interface PeriodValues {
  currentSums: DimSwitchSums | undefined; ref: DimSwitchSums | undefined;
  total: DimSwitchSums | undefined; refTotal: DimSwitchSums | undefined;
  current: Value; before: Value; delta: Value;
  levelInputs?: ComputedCellRecord['inputs'];
  changeInputs?: ComputedCellRecord['inputs'];
}
/** One fold of one layout request owns these raw results by measure, member and authored period index. */
export type DimSwitchPeriodValues = Map<DimSwitchMeasure, Map<string, PeriodValues[]>>;

interface ReceiptTemplate { op: string; refs: { field: string; total: boolean; reference: boolean }[] }
interface PeriodRecordRow {
  id: string; member: string; values: PeriodValues[];
  level: ReceiptTemplate; change: ReceiptTemplate;
}
interface PeriodRecordPlan {
  total: string;
  periods: { id: string; index: number; withRef: boolean }[];
  rows: PeriodRecordRow[];
}
// Only a selected card needs calculation operands. Its private record list owns the row plan.
const periodRecordPlans = new WeakMap<ComputedCellRecord[], PeriodRecordPlan>();

export function selectedPeriodRecords(source: ComputedCellRecord[]): ComputedCellRecord[] | undefined {
  const plan = periodRecordPlans.get(source);
  if (!plan) return undefined;
  type Operand = { field: string; total: boolean; reference: boolean; colId: string };
  const columns = new Map<ReceiptTemplate, Operand[][]>();
  const operands = (template: ReceiptTemplate) => {
    let result = columns.get(template);
    if (!result) {
      result = plan.periods.map(p => template.refs.map(ref => ({
        ...ref, colId: key(p.id, ref.reference ? 'ref' : 'sums', ref.field),
      })));
      columns.set(template, result);
    }
    return result;
  };
  const records: ComputedCellRecord[] = [];
  for (const row of plan.rows) {
    const level = operands(row.level), change = operands(row.change), changeId = row.id + ':change';
    const append = (rowId: string, colId: string, template: ReceiptTemplate, fields: Operand[], values: PeriodValues, value: Value) => {
      const inputs = fields.map(field => ({
        rowId: field.total ? plan.total : row.member,
        colId: field.colId,
        value: (field.reference ? field.total ? values.refTotal : values.ref : field.total ? values.total : values.currentSums)?.[field.field] ?? null,
      }));
      records.push({ rowId, colId, op: template.op, inputs, raw: value.raw, state: value.state, displayed: '', kind: 'calc' });
    };
    for (const [i, p] of plan.periods.entries()) {
      const values = row.values[p.index]!;
      append(row.id, p.id, row.level, level[i]!, values, values.current);
      if (p.withRef) append(changeId, p.id, row.change, change[i]!, values, values.delta);
    }
  }
  return records;
}

/** The figures of every period of one measure line, as plain numbers, by authored period where a change may be absent. */
interface LineFigures { levels: readonly number[]; relative: readonly (number | null)[]; point: readonly (number | null)[] }
/**
 * What the cards of one request read from the periods they leave out. A line's figures and a measure's change sets do
 * not depend on which periods a card draws, so they are read and built once and every card uses the same lists.
 */
export interface CardFigures { lines: Map<string, LineFigures>; relative: Map<string, RuleSet>; point: Map<string, RuleSet> }
export const cardFigures = (): CardFigures => ({ lines: new Map(), relative: new Map(), point: new Map() });
/** The label track of the card form. */
const CARD_LABEL_WIDTH = 140;
const cardLabelWidth = (labelWidth: number | undefined) => Math.min(labelWidth ?? CARD_LABEL_WIDTH, CARD_LABEL_WIDTH);

/** Pure compiler. The host supplies all calendar windows and additive facts. */
export function compileDimSwitch(data: DimSwitchData, options: DimSwitchOptions = {}, form: DimSwitchForm = {}, reuseReceiptInputs = false): CompiledDimSwitch {
  // A caller outside any chart (the React component) has no record of which formats the author wrote: read it
  // here, as a request does, so the table gets the SVG path's formats and the formats the compile writes stay the engine's.
  if (!hasFormatRecord(options)) {
    const read = readFormatExamples(data, options);
    const own = { ...read.options, ...(read.standIns.size ? { [UNIT_STAND_INS]: read.standIns } : {}), [AUTHORED_EXAMPLES]: read.authored };
    return withUnitStandIns(own, () => compileDimSwitch(read.data, own, form, reuseReceiptInputs));
  }
  // Each measure uses the same formats for all members and periods.
  const formatDecimals = new Map<string, number>();
  const decimalsOf = (format: string) => {
    let decimals = formatDecimals.get(format);
    if (decimals === undefined) {
      decimals = parseFormatExample(format).decimals;
      formatDecimals.set(format, decimals);
    }
    return decimals;
  };
  // A change example depends only on its kind and decimal count within this compile.
  const percentExamples: string[] = [], pointExamples: string[] = [];
  const changeExample = (points: boolean, decimals: number): string => {
    const examples = points ? pointExamples : percentExamples;
    const value = !points ? 1234.2 : decimals === 3 ? 0.2 : 1.2;
    return examples[decimals] ??= points
      ? formatPercentagePoints(value, decimals, true)
      : formatAutomaticPercent(value, decimals, true);
  };
  const variant = options.variant ?? 'by-measure', depth = options.depth ?? 1;
  // Nothing to put in a cell: the one empty-data code, as for every other type (a view with no measure still draws its head and one row, below).
  if (!data.periods.length || !data.facts.length) throw new NormalizeError(EMPTY_DATA, !data.periods.length ? 'periods' : 'facts', `dimswitch requires at least one ${!data.periods.length ? 'period' : 'fact'}`, undefined, undefined, ['data', !data.periods.length ? 'periods' : 'facts']);
  const range = data.periods.find(p=>p.kind === 'range')!, prior = data.periods.find(p=>p.kind === 'prior')!;
  if (!range || !prior) throw new DimSwitchIdError('invalid-data', 'periods', 'dimswitch requires one range and one prior period', 'Give periods one period of kind range and one of kind prior. To hide their columns, keep both and set options.columnVisibility to { range: false, pp: false }.', undefined, ['data', 'periods']);
  const authoredPeriods = hostPeriods(data, options), plan = data.periods.find(p=>p.kind==='plan');
  const hidden = authoredPeriods.slice(0, form.hide ?? 0), periods = authoredPeriods.slice(hidden.length);
  const shared = hidden.length > 0 ? form.figures ?? cardFigures() : undefined;
  // options.columnVisibility takes a block column out. Range still orders and shows members, but nothing of the column prints.
  const blockColumns = ['range', 'pp', ...(plan ? ['pl'] : [])].filter(id => options.columnVisibility?.[id] !== false);
  const drawnBlock = new Set(blockColumns), rangeDrawn = drawnBlock.has('range');
  const blockCells = () => { const cells: Record<string, TableCell> = emptyIdRecord(); for (const id of blockColumns) cells[id] = null; return cells; };
  if (data.periods.filter(p=>p.kind==='plan').length>1) throw new DimSwitchIdError('invalid-count', 'periods', 'dimswitch permits at most one plan period', 'keep one period of kind plan', undefined, ['data', 'periods']);
  for (const setting of [options.thresholds,options.thresholds?.period,options.thresholds?.prior,options.thresholds?.plan]) for (const family of ['volume','cost','rate','effect'] as const) {
    const pair=setting?.[family];
    if (pair && (!pair.every(Number.isFinite) || !(pair[0]>=0 && pair[0]<=pair[1]))) throw new NormalizeError('invalid-number', 'options.thresholds', `dimswitch thresholds.${family} must satisfy 0 <= first <= second.`);
  }
  const memberIndex=new Map(data.dimension.members.map(m=>[m.id,m]));
  let memberLevels=0;
  for (const member of data.dimension.members) {
    const seen=new Set<string>(); let current:DimSwitchMember|undefined=member; let level=0;
    let child: DimSwitchMember | undefined;
    while(current) {
      // The parentId of the member before closes the cycle.
      if(seen.has(current.id)) throw new DimSwitchIdError('parent-cycle', 'dimension.members', 'dimswitch member hierarchy contains a cycle', undefined, undefined, pointAt(['data', 'dimension', 'members'], data.dimension.members, child!.id, 'parentId'));
      seen.add(current.id);level++;
      const parent: string | undefined=current.parentId;
      if(parent && !memberIndex.has(parent)) throw new DimSwitchIdError('parent-missing', 'dimension.members', `Unknown dimswitch parent ${parent}`, undefined, undefined, pointAt(['data', 'dimension', 'members'], data.dimension.members, current.id, 'parentId'));
      child=current; current=parent ? memberIndex.get(parent) : undefined;
    }
    memberLevels=Math.max(memberLevels,level);
  }
  const measures = new Map(data.measures.map(m=>[m.id,m]));
  // `field` is the field of measure `from` that names `id`.
  const measure = (id: string, from: string, field: string) => {
    const m = measures.get(id);
    if (!m) throw new DimSwitchIdError('calc-ref-missing', 'measures', `dimswitch measure '${from}' names unknown measure '${id}'; use a measures[].id.`, undefined, undefined, pointAt(['data', 'measures'], data.measures, from, field));
    return m;
  };
  const warnings: CompiledDimSwitch['warnings'] = [];
  // A key equal to the Total's id always means the Total, also when that id starts with 'group:'.
  const totalHidden = options.rowVisibility?.[data.dimension.total.id] === false;
  const headHidden = (group: string) => `group:${group}` !== data.dimension.total.id && options.rowVisibility?.[`group:${group}`] === false;
  // Taken before anything hides, or every hide would warn.
  const headIds = new Set<string>();
  const hostHidEveryPeriod = !authoredPeriods.length && data.periods.some(p => !p.kind);
  const generatedIds = ['label', 'range', 'pp', ...(plan ? ['pl'] : [])];
  const allPeriodIds = data.periods.filter(p => !p.kind).map(p => p.id);
  const authoredPeriodIds = authoredPeriods.map(p => p.id);
  const periodIds = hidden.length === 0 ? authoredPeriodIds : authoredPeriodIds.slice(hidden.length);
  const barColumns = rangeDrawn ? ['range', ...periodIds] : periodIds;
  const columnIds = [...blockColumns, ...authoredPeriodIds];
  const overrideIds = ['label', ...columnIds];
  // Check the columns the React grid will resolve. Hidden periods can share an id without breaking the grid.
  if (form.records === false) {
    const drawnIds = hidden.length === 0 ? overrideIds : ['label', ...blockColumns, ...periodIds];
    if (new Set(drawnIds).size !== drawnIds.length) {
      const id = drawnIds.find((id, index) => drawnIds.indexOf(id) !== index)!;
      throw new DimSwitchIdError('duplicate-column-id', `columns[${id}]`, `duplicate column id '${id}'`);
    }
  }
  // A hidden column is known to columnVisibility, and no longer drawn for columnOverrides.
  warnings.push(...generatedIdWarnings('dimswitch', 'columnVisibility', options.columnVisibility, [...generatedIds, ...allPeriodIds]),
    ...generatedIdWarnings('dimswitch', 'columnOverrides', options.columnOverrides, overrideIds),
    ...generatedIdWarnings('dimswitch', 'columnOrder', options.columnOrder, ['block', 'periods']));
  if (!blockColumns.length && !authoredPeriods.length) warnings.push({ code: 'dimswitch-labels-only', severity: 'warn', field: ['options', 'columnVisibility'],
    message: 'columnVisibility leaves out every value column, so the table draws its labels only.', suggest: 'Keep range or one period in the table.' });
  // The table resolver ignores an encodings key that names no column, unless the entry lists other columns in `columns`. Here the columns are the drawn range, pp, pl (with a plan) and the displayed period ids.
  // A hidden range, pp, pl or period takes its encoding back when a host shows the column again, 'label' is a real column, and `columns` spreads an entry whatever its key. Only an id of no column with no such `columns` may go.
  const spreads = (entry: unknown) => typeof entry === 'object' && ((entry as { columns?: { length: number } } | null)?.columns?.length ?? 0) > 0;
  const removable = (id: string, entry: unknown) => !columnIds.includes(id) && ![...generatedIds, ...allPeriodIds].includes(id) && !spreads(entry);
  // Heat as figuresNeedHeat in table/schema.ts reads it: that file pulls in zod, and this runs in the zod-free React path.
  const isHeat = (entry: unknown) => entry === 'heat' || typeof entry === 'object';
  const encodings = Object.entries(options.encodings ?? {});
  // figures: false refuses with no heat entry left, so a removal must leave one that stays.
  const heatMustStay = options.figures === false && !encodings.some(([id, entry]) => isHeat(entry) && !removable(id, entry));
  for (const [id, entry] of encodings) if (!columnIds.includes(id)) {
    const asKind = data.periods.find(p => p.kind && p.id === id);
    const guess = asKind ? { key: asKind.kind === 'prior' ? 'pp' : asKind.kind === 'plan' ? 'pl' : 'range', near: true } : closestKey(id, columnIds);
    warnings.push({ code: 'dimswitch-encoding-column', severity: 'warn', field: ['options', 'encodings', id],
      message: `options.encodings key '${id}' names no column of this dimswitch, so it draws nothing.`,
      suggest: `${guess?.near ? `Use '${guess.key}'. ` : ''}The column ids are ${columnIds.map(c => `'${c}'`).join(', ')}.`,
      ...(removable(id, entry) && !(heatMustStay && isHeat(entry)) ? { fix: [{ op: 'remove' as const, path: toJsonPointer(['options', 'encodings', id]) }] } : {}) });
  }
  const warned = new Set<string>();
  const warn = (code: string, id: string, message: string, severity: 'info' | 'warn' = 'warn') => { if (!warned.has(code + id)) { warned.add(code + id); warnings.push({ code, severity, field: ['data', 'measures', data.measures.findIndex(m => m.id === id)], message }); } };
  // Scale 'money' reads values as currency units and climbs k, M, B itself: a unit that names a magnitude would print 1.32k for 1,320 Mio. CHF.
  data.measures.forEach((m, index) => { if (m.scale === 'money' && unitMagnitude(m.unit) !== undefined) warnings.push({ code: 'dimswitch-scale-unit', severity: 'warn', field: ['data', 'measures', index, 'unit'],
    message: `Measure '${m.id}': scale 'money' reads its values as currency units and picks k, M or B itself, but unit '${m.unit}' names a magnitude, so the figures climb a second time (1,320 prints 1.32k).`,
    suggest: `Use scale 'count' to print the values as authored under unit '${m.unit}', or send the values in the base unit and name only the currency in unit.` }); });

  // ---------- the statement: parts, drivers, results ----------
  const driverOwner = new Map<string, string>();
  for (const [index, m] of data.measures.entries()) if (m.drivers !== undefined) {
    const ids = refs(m.drivers);
    if (!ids.length || fields(m.drivers).length || usesTotal(m.drivers)) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': drivers is a formula over { measure } references and numbers, not sums fields.`, undefined, undefined, ['data', 'measures', index, 'drivers']);
    if (new Set(ids).size > 6) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': at most 6 drivers; the effect split evaluates every order of them.`, undefined, undefined, ['data', 'measures', index, 'drivers']);
    for (const id of ids) {
      const driver = measure(id, m.id, 'drivers');
      if (id === m.id || driverOwner.has(id) && driverOwner.get(id) !== m.id) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${id}': a driver explains one other line; '${m.id}' and '${driverOwner.get(id) ?? m.id}' both name it.`, undefined, undefined, ['data', 'measures', index, 'drivers']);
      if (driver.sign !== undefined || driver.result || driver.drivers !== undefined) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${id}': a driver takes no sign, result or drivers; it is printed, never added.`, undefined, undefined, pointAt(['data', 'measures'], data.measures, id, driver.sign !== undefined ? 'sign' : driver.result ? 'result' : 'drivers'));
      driverOwner.set(id, m.id);
    }
  }
  // Follow both placement fields before groupOf or lineLevel can recurse.
  // A driver's own partOf wins; otherwise it inherits its owner's placement.
  const placed = new Set<string>();
  for (const start of data.measures) {
    const path = new Map<string, number>();
    const edges: string[] = [];
    let child: DimSwitchMeasure | undefined;
    let current: DimSwitchMeasure | undefined = start;
    while (current && !placed.has(current.id)) {
      const cycleAt = path.get(current.id);
      if (cycleAt !== undefined) throw new NormalizeError('invalid-data', 'measures',
        `dimswitch measure placement forms a cycle: ${edges.slice(cycleAt).join('; ')}.`,
        'remove one partOf or drivers reference in this cycle', undefined,
        // The edge out of the line before closes the cycle: its partOf, or the drivers of its owner.
        child!.partOf !== undefined ? pointAt(['data', 'measures'], data.measures, child!.id, 'partOf') : pointAt(['data', 'measures'], data.measures, driverOwner.get(child!.id)!, 'drivers'));
      path.set(current.id, edges.length);
      const parent = current.partOf ?? driverOwner.get(current.id);
      if (parent === undefined) break;
      edges.push(current.partOf !== undefined
        ? `'${current.id}'.partOf -> '${parent}'`
        : `'${current.id}' is a driver in '${parent}'.drivers`);
      child = current;
      current = measure(parent, current.id, 'partOf');
    }
    for (const id of path.keys()) placed.add(id);
  }
  const isDriver = (m: DimSwitchMeasure) => driverOwner.has(m.id);
  /** Where a line prints: its partOf, or a driver under the block of the line it explains. */
  const placeOf = (m: DimSwitchMeasure) => m.partOf ?? (isDriver(m) ? measures.get(driverOwner.get(m.id)!)!.partOf : undefined);
  const partsOf = (id: string) => data.measures.filter(m => m.partOf === id && !isDriver(m));
  const childrenOf = (id: string) => data.measures.filter(m => placeOf(m) === id);
  const isSubtotal = (m: DimSwitchMeasure) => partsOf(m.id).length > 0;
  for (const [index, m] of data.measures.entries()) {
    if (m.partOf !== undefined) {
      const parent = measure(m.partOf, m.id, 'partOf');
      if (m.parentId !== undefined || m.splitOf !== undefined || parent.parentId !== undefined || parent.splitOf !== undefined) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': partOf and split fields (parentId, splitOf) do not mix.`, undefined, undefined, ['data', 'measures', index, 'partOf']);
      if (parent.result) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': a result has no parts; name its lines in its value instead.`, undefined, undefined, ['data', 'measures', index, 'partOf']);
    }
    if (m.result && (m.sign !== undefined || m.partOf !== undefined || m.value === undefined)) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': a result is a top-level line with a value that names its lines, e.g. { "op": "sub", "a": { "measure": "income" }, "b": { "measure": "costs" } }; it takes no sign or partOf.`, undefined, undefined, ['data', 'measures', index, 'result']);
    if (m.change === 'absolute' && percentMeasure(m)) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': a percent measure changes in points; use change 'pp', not 'absolute'.`, undefined, undefined, ['data', 'measures', index, 'change']);
    if (m.value === undefined && !isSubtotal(m)) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}' has no value and no measure names it in partOf; add a value or make it a subtotal.`, undefined, undefined, ['data', 'measures', index, 'value']);
  }
  // A group that holds any statement line is a statement: all its lines keep their rows, their bars and their order.
  const statementGroups = new Set<string>();
  const statementField = (m: DimSwitchMeasure) => m.partOf !== undefined || m.sign !== undefined || m.result === true || m.drivers !== undefined || isDriver(m) || isSubtotal(m);
  const groupOf = (m: DimSwitchMeasure): string | undefined => m.group ?? (placeOf(m) !== undefined ? groupOf(measures.get(placeOf(m)!)!) : isDriver(m) ? groupOf(measures.get(driverOwner.get(m.id)!)!) : undefined);
  for (const [index, m] of data.measures.entries()) if (statementField(m)) {
    const g = groupOf(m);
    if (g === undefined) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': a statement line needs a group; the group is the statement (e.g. "Contribution margin").`, undefined, undefined, ['data', 'measures', index, 'group']);
    const place = placeOf(m);
    if (place !== undefined && m.group !== undefined && groupOf(measures.get(place)!) !== m.group) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${m.id}': its group differs from the group of '${place}'; a line sits in its subtotal's group.`, undefined, undefined, ['data', 'measures', index, 'group']);
    statementGroups.add(g);
  }
  const inStatement = (m: DimSwitchMeasure) => { const g = groupOf(m); return g !== undefined && statementGroups.has(g); };
  /** Statement nesting: a top-level line is 1, its parts 2. */
  const lineLevel = (m: DimSwitchMeasure): number => placeOf(m) === undefined ? 1 : 1 + lineLevel(measures.get(placeOf(m)!)!);
  /** Contribution sign to the statement: the product of the signs up the partOf chain. A driver adds nothing. */
  const contribution = (m: DimSwitchMeasure): 1 | -1 => isDriver(m) ? 1 : ((m.sign ?? 1) * (m.partOf ? contribution(measures.get(m.partOf)!) : 1)) as 1 | -1;
  const effectMeasures = data.measures.filter(m => m.judge?.family === 'effect');
  if (effectMeasures.length) {
    for (const kind of ['prior',...(periods.length ? ['period' as const] : []),...(plan ? ['plan' as const] : [])] as DimSwitchComparisonKind[]) if (!thresholdFor('effect',kind,options)) throw new NormalizeError('invalid-number', 'options.thresholds', `dimswitch options.thresholds.effect or thresholds.${kind}.effect is required for judge family effect: two ascending numbers in the statement unit.`);
    const scales = new Set(effectMeasures.filter(m => !isDriver(m)).map(m => m.scale ?? m.format ?? ''));
    if (scales.size > 1) throw new NormalizeError('invalid-data', 'measures', `dimswitch effect lines must share one scale and format; ${[...scales].map(s => `'${s}'`).join(' and ')} differ. One threshold pair cannot judge two units.`, undefined, undefined, ['data', 'measures']);
  }

  // ---------- expressions: measure references inlined ----------
  const resolved = new Map<string, DimSwitchExpression>(), resolving = new Set<string>();
  const valueOf = (id: string): DimSwitchExpression => {
    const done = resolved.get(id);
    if (done !== undefined) return done;
    if (resolving.has(id)) throw new NormalizeError('invalid-data', 'measures', `dimswitch measure '${id}' refers to itself through { measure } references.`, undefined, undefined, pointAt(['data', 'measures'], data.measures, id, ...(measures.get(id)?.value === undefined ? [] : ['value'])));
    resolving.add(id);
    const m = measures.get(id)!;
    const expr = m.value === undefined ? composed(id) : inline(m.value, id);
    resolving.delete(id); resolved.set(id, expr);
    return expr;
  };
  const inline = (e: DimSwitchExpression, from: string): DimSwitchExpression => {
    if (typeof e === 'number' || 'field' in e) return e;
    if ('measure' in e) { const m = measure(e.measure, from, 'value'); const v = valueOf(m.id); return percentMeasure(m) ? { op: 'mul', a: v, b: 0.01 } : v; }
    if ('total' in e) return {total:inline(e.total,from)};
    return { ...e, a: inline(e.a, from), b: inline(e.b, from) };
  };
  /** A subtotal's parts added up with their signs, in their own units: a percent part stays in points. */
  const composed = (id: string) => partsOf(id).reduce<DimSwitchExpression | undefined>((sum, p) => {
    const term = valueOf(p.id);
    return sum === undefined ? (p.sign === -1 ? { op: 'mul', a: -1, b: term } : term) : { op: p.sign === -1 ? 'sub' : 'add', a: sum, b: term };
  }, undefined)!;
  const exprOf = (m: DimSwitchMeasure) => valueOf(m.id);
  const measureFields = new Map(data.measures.map(m => [m, fields(exprOf(m))]));

  const sourceFacts = requestMemo(data, 'dimswitch:source-facts', () => new Map(data.facts.map(f => [key(f.memberId, f.periodId), {
    ...f, sums: Object.setPrototypeOf({ ...f.sums }, null) as DimSwitchSums,
    ...(f.ref ? { ref: Object.setPrototypeOf({ ...f.ref }, null) as DimSwitchSums } : {}),
  }])));
  // Each partition replaces its derived parent entries. The original facts stay available to other forms.
  const facts = data.dimension.sums ? new Map(sourceFacts) : sourceFacts;
  const statementFields = new Set(data.measures.filter(inStatement).flatMap(m => measureFields.get(m)!));
  const roots = data.measures.filter(m=>!m.parentId && placeOf(m) === undefined && !(options.splits && m.splitOf));
  const records: ComputedCellRecord[] = [];
  // The members' receipts name the same source column for a period, window and field.
  const receiptColumns = { sums: new Map<string, Map<string, string>>(), ref: new Map<string, Map<string, string>>() };
  const receiptColumn = (period: string, window: 'sums' | 'ref', field: string): string => {
    const periods = receiptColumns[window];
    let columns = periods.get(period);
    if (!columns) periods.set(period, columns = new Map());
    let id = columns.get(field);
    if (id === undefined) columns.set(field, id = key(period, window, field));
    return id;
  };
  // Per member and window, the fields it reports in any period: one it reports anywhere is owed in every period.
  const reported = new Map<string, {sums: Set<string>; ref: Set<string>}>();
  const reportedBy = (id: string) => { let r = reported.get(id); if (!r) reported.set(id, r = {sums: new Set(), ref: new Set()}); return r; };
  // Fields that reach a derived parent from a number below it, so a null sum does not take the field away.
  const reaches = new Map<string, Set<string>>();
  const gaps = new Map<string, {member: string; window: string; periods: Set<string>; fields: Set<string>}>();
  if (data.dimension.sums) {
    for (const f of facts.values()) for (const window of ['sums','ref'] as const) for (const field of Object.keys(f[window] ?? {})) reportedBy(f.memberId)[window].add(field);
    for (const member of [data.dimension.total, ...data.dimension.members]) for (const field of member.fields ?? []) { reportedBy(member.id).sums.add(field); reportedBy(member.id).ref.add(field); }
    const derive=(member:string, children:DimSwitchMember[]) => {
      for(const child of children) derive(child.id,data.dimension.members.filter(m=>m.parentId===child.id));
      if(!children.length) return;
      for(const window of ['sums','ref'] as const) for(const child of children) for(const field of reportedBy(child.id)[window]) reportedBy(member)[window].add(field);
      for(const period of data.periods) {
        const existing=facts.get(key(member,period.id));
        // Keyed by field id: a field named __proto__ keeps its sum.
        const next={memberId:member,periodId:period.id,sums:emptyIdRecord() as DimSwitchSums,ref:emptyIdRecord() as DimSwitchSums};
        for(const window of ['sums','ref'] as const) {
          const fieldSet=new Set(children.flatMap(child=>Object.keys(facts.get(key(child.id,period.id))?.[window] ?? {})));
          for(const field of fieldSet) {
            // A child that reports the field in any period owes it in every period, and a statement field is owed by every child that reports the period: a gap makes the total missing, not smaller.
            const owing=children.filter(child=>reportedBy(child.id)[window].has(field) || (facts.get(key(child.id,period.id))?.[window] !== undefined && statementFields.has(field)));
            const inputs=owing.map(child=>({rowId:child.id,colId:receiptColumn(period.id,window,field),value:facts.get(key(child.id,period.id))?.[window]?.[field] ?? null}));
            for(const child of owing) if(!Object.hasOwn(facts.get(key(child.id,period.id))?.[window] ?? {},field)) {
              const gap=gaps.get(child.id+window) ?? {member:child.id,window,periods:new Set<string>(),fields:new Set<string>()};
              gap.periods.add(period.id);gap.fields.add(field);gaps.set(child.id+window,gap);
            }
            const raw=inputs.some(i=>i.value===null)?null:cleanSum(inputs.map(i=>i.value!));
            next[window][field]=raw;
            if(window==='sums' && inputs.some(i=>i.value!==null || reaches.get(i.rowId)?.has(field))) {const set=reaches.get(member) ?? new Set<string>();set.add(field);reaches.set(member,set);}
            records.push({rowId:member,colId:receiptColumn(period.id,window,field),op:'dimswitch:partition-sum',inputs,raw,state:raw===null?'missing':'value',displayed:raw===null?'—':String(raw),kind:'aggregate'});
            const authored=existing?.[window]?.[field];
            if(typeof authored==='number'&&raw!==null) records.push({rowId:member,colId:receiptColumn(period.id,window,field),op:'dimswitch:partition-check',inputs:[{rowId:member,colId:receiptColumn(period.id,window,field),value:authored},...inputs],raw:authored-raw,state:'value',displayed:String(authored-raw),kind:'reconciliation'});
          }
        }
        // A field only the parent reports (a target, say) stays beside the sums derived from the children.
        // An authored field that a child reports in the window gives way to the derived sum: the child's gap makes it missing, not the authored figure.
        const own=(window:'sums'|'ref')=>{const out=emptyIdRecord() as DimSwitchSums;for(const [field,value] of Object.entries(existing?.[window] ?? {})) if(!children.some(child=>reportedBy(child.id)[window].has(field))) out[field]=value;return out;};
        facts.set(key(member,period.id),existing ? {...existing,sums:Object.assign(emptyIdRecord(),own('sums'),next.sums) as DimSwitchSums,ref:Object.assign(emptyIdRecord(),own('ref'),next.ref) as DimSwitchSums} : next);
      }
    };
    derive(data.dimension.total.id,data.dimension.members.filter(m=>!m.parentId));
    for(const gap of gaps.values()) warnings.push({code:'dimswitch-fact-missing',severity:'warn',field:['data','facts'],message:`Member '${gap.member}' has no ${gap.window==='ref' ? 'ref sums' : 'sums'} for ${[...gap.fields].map(f=>`'${f}'`).join(', ')} in period ${[...gap.periods].map(p=>`'${p}'`).join(', ')}, although it reports them in other periods. The sums of its parents and the Total print missing there. Send null for unknown or 0 for none.`});
  }
  const availableFields = () => {
    const available=new Map<string,Set<string>>();
    for(const f of facts.values()) {const set=available.get(f.memberId) ?? new Set<string>();for(const field of Object.keys(f.sums)) if(typeof f.sums[field]==='number') set.add(field);available.set(f.memberId,set);}
    for(const [member,fieldsOf] of reaches) {const set=available.get(member) ?? new Set<string>();for(const field of fieldsOf) set.add(field);available.set(member,set);}
    // Declared fields apply even when the drawn windows hold only null for them.
    for (const member of [data.dimension.total, ...data.dimension.members]) for (const field of member.fields ?? []) {const set=available.get(member.id) ?? new Set<string>();set.add(field);available.set(member.id,set);}
    return available;
  };
  const available = data.dimension.sums ? availableFields() : requestMemo(data, 'dimswitch:available-fields', availableFields);
  // Looked up per cell: a key string per lookup grew with members x measures x periods.
  type Fact = typeof facts extends Map<string, infer F> ? F : never;
  const factCache = new Map<string, Map<string, Fact | undefined>>();
  const factOf = (member:string, period:string) => {
    let byPeriod = factCache.get(member);
    if (!byPeriod) factCache.set(member, byPeriod = new Map());
    if (!byPeriod.has(period)) byPeriod.set(period, facts.get(key(member,period)));
    return byPeriod.get(period);
  };
  const sums = (member:string, period:string) => factOf(member,period)?.sums;
  // A field read from the Total, as in a share, is missing for every member when the Total lacks it.
  const totalGap = new Map(data.measures.map(m => [m, totalFields(exprOf(m)).find(field => !available.get(data.dimension.total.id)?.has(field))]));
  const has = (m: DimSwitchMeasure, member:string) => totalGap.get(m) === undefined && measureFields.get(m)!.every(field=>available.get(member)?.has(field));
  const omissions: CompiledDimSwitch['omissions'] = [];
  /** The Total and each parent above a member that has the measure: they keep a row, with a missing value where they lack it. */
  const ancestors = new Map<DimSwitchMeasure, Set<string>>();
  const parentsOf = (m: DimSwitchMeasure) => {
    let parents = ancestors.get(m);
    if (!parents) {
      ancestors.set(m, parents = new Set<string>());
      for (const member of data.dimension.members) if (has(m, member.id)) {
        let parent = member.parentId;
        while (parent !== undefined && !parents.has(parent)) {
          parents.add(parent);
          parent = memberIndex.get(parent)?.parentId;
        }
        parents.add(data.dimension.total.id);
      }
    }
    return parents;
  };
  // A measure that neither the Total nor a member can print is left out everywhere. A statement line never leaves: it prints missing.
  const applies = (m: DimSwitchMeasure, member:string) => {
    if (inStatement(m)) return true;
    const totalId = data.dimension.total.id;
    if (!has(m, totalId) && !parentsOf(m).has(totalId)) {
      const field = totalGap.get(m) ?? measureFields.get(m)!.find(f => !available.get(totalId)?.has(f))!;
      if (!omissions.some(o => o.labelId === `measure:${m.id}`)) omissions.push({ labelId: `measure:${m.id}`, text: m.label, reason: 'no-number', destination: 'reading.omissions' });
      warn('dimswitch-measure-omitted', m.id, `Measure '${m.id}' is left out of the table: the Total has no number for field '${field}', and no member can print the measure without it. Check the field name in facts[].sums and in the measure value, or declare it in dimension.total.fields to keep the measure with a missing Total.`);
      return false;
    }
    return member === totalId || has(m, member);
  };
  const headline = (member: string) => {
    for (let i = 0; i < data.dimension.headline.length; i++) {
      const id = data.dimension.headline[i]!;
      const measure = measures.get(id);
      if (!measure) throw new DimSwitchIdError('invalid-data', `data.dimension.headline.${i}`, unknownHeadlineMeasure(id), undefined, undefined, ['data', 'dimension', 'headline', i]);
      // A Total row that only holds its members' rows open has no figure to lead with.
      if (applies(measure, member) && (member !== data.dimension.total.id || inStatement(measure) || has(measure, member))) return measure;
    }
    return undefined;
  };
  const show = (m:DimSwitchMember) => {
    if (options.show !== 'withData') return true;
    // A member that still counts in the Total through any applicable measure stays.
    const live=new Set(data.measures.filter(x=>applies(x,m.id)).flatMap(x=>measureFields.get(x)!));
    return live.size === 0 || [...live].some(f => !!sums(m.id,range.id)?.[f]);
  };
  const ordered = (parentId?:string) => {
    const members=data.dimension.members.filter(m=>m.parentId===parentId && show(m));
    if (options.order && options.order !== 'sheet') {
      const order=options.order, by=measures.get(order.by);
      if(!by) throw new DimSwitchIdError('invalid-data', 'options.order', `Unknown dimswitch ordering measure ${order.by}`);
      members.sort((a,b)=>{
        const av=evaluate(exprOf(by),sums(a.id,range.id),sums(data.dimension.total.id,range.id)).raw, bv=evaluate(exprOf(by),sums(b.id,range.id),sums(data.dimension.total.id,range.id)).raw;
        if (av === null || bv === null) return av === bv ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : av === null ? 1 : -1;
        return (av-bv)*(order.desc === false ? 1 : -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
    }
    return members;
  };
  const receiptTemplates = new Map<string, ReceiptTemplate>();
  const receiptOf = (m:DimSwitchMeasure, isChange:boolean) => {
    const id=`${m.id}:${isChange}`;
    let template=receiptTemplates.get(id);
    if (template) return template;
    const refs:{field:string; total:boolean; reference:boolean}[]=[];
    const expression = (e:DimSwitchExpression, reference=false, total=false):string => {
      if (typeof e==='number') return `lit(${e})`;
      if ('measure' in e) throw new Error(`dimswitch internal: unresolved measure reference '${e.measure}'`);
      if ('total' in e) return expression(e.total,reference,true);
      if ('field' in e) {refs.push({field:e.field,total,reference});return `ref($${refs.length-1})`;}
      const value=`${e.op}(${expression(e.a,reference,total)},${expression(e.b,reference,total)})`;
      return e.factor===undefined || e.factor===1 ? value : `mul(${value},${e.factor})`;
    };
    const current=expression(exprOf(m));
    const op=isChange ? `${m.change==='pp' || m.change==='absolute' ? 'sub' : 'percentDelta'}(${current},${expression(exprOf(m),true)})` : current;
    template={op,refs};receiptTemplates.set(id,template);return template;
  };
  const record = (rowId:string,colId:string,m:DimSwitchMeasure,member:string,period:string,value:Value,cachedPeriod?:PeriodValues,ref?:DimSwitchSums, isChange=false, refTotal?:DimSwitchSums, refPeriod?:string) => {
    if (form.records === false) return;
    const template=receiptOf(m,isChange);
    const slot = isChange ? 'changeInputs' : 'levelInputs';
    let inputs = cachedPeriod?.[slot];
    if (inputs === undefined) {
      inputs=template.refs.map(({field,total,reference})=>({
        rowId:total ? data.dimension.total.id : member,
        colId:reference ? receiptColumn(refPeriod ?? period,refPeriod ? 'sums' : 'ref',field) : receiptColumn(period,'sums',field),
        value:(reference ? total ? refTotal : ref : sums(total ? data.dimension.total.id : member,period))?.[field] ?? null,
      }));
      if (cachedPeriod) cachedPeriod[slot] = inputs;
    }
    records.push({rowId,colId,op:template.op,inputs,raw:value.raw,state:value.state,displayed:'',kind:'calc'});
  };
  const formatOf = (m: DimSwitchMeasure) => m.format ?? (m.scale==='percent' ? '1.2%' : '1,234');
  /** Half a printed unit: a footing difference below it is rounding. */
  const tolerance = (m: DimSwitchMeasure) => 0.5 * 10 ** -decimalsOf(formatOf(m)) + 1e-9;
  /** Driver values of one window: a percent driver enters as a fraction. */
  const driverValues = (ids: string[], s: DimSwitchSums | undefined, total: DimSwitchSums | undefined) => ids.map(id => {const d=measures.get(id)!, v=evaluate(exprOf(d), s, total).raw; return v === null ? null : percentMeasure(d) ? v / 100 : v;});
  /** Effects of an explained line's drivers on the line, between two windows. */
  const driverEffects = (owner: DimSwitchMeasure, member: string, col: string, s: DimSwitchSums | undefined, r: DimSwitchSums | undefined, total: DimSwitchSums | undefined, refTotal: DimSwitchSums | undefined) => {
    const ids = [...new Set(refs(owner.drivers!))];
    const cur = driverValues(ids, s, total), ref = driverValues(ids, r, refTotal);
    const line = evaluate(exprOf(owner), s, total).raw;
    const reproduced = cur.every(v => v !== null) ? formula(owner.drivers!, new Map(ids.map((id, i) => [id, cur[i]!]))) : null;
    if (line !== null && reproduced !== null && Math.abs(line - reproduced) > tolerance(owner)) {
      const percent = ids.filter(id => {const d=measures.get(id)!;return !percentMeasure(d) && JSON.stringify(d.value ?? {}).includes('"factor":100');});
      warn('dimswitch-driver-footing', owner.id, `Measure '${owner.id}': its drivers formula gives ${reproduced} where the line is ${line} (member '${member}', ${col}).${percent.length ? ` Percent driver ${percent.map(p => `'${p}'`).join(', ')} without scale: 'percent'?` : ''}`);
    }
    const shares = cur.every(v => v !== null) && ref.every(v => v !== null) ? shapley(owner.drivers!, ids, cur as number[], ref as number[]) : ids.map(() => null);
    return new Map(ids.map((id, i) => [id, shares[i]!]));
  };
  const rows:TableRow[]=[]; const levels: Record<string, number> = {};
  // A row that prints only its label has no value to report: hover and the accessible table skip it.
  const labelOnly=(row:TableRow):TableRow=>Object.assign(row,{[LABEL_ONLY_ROW]:true});
  // The rows a hidden Total still builds: their figures set the precision the members print.
  const totalRows=new Set<TableRow>();
  // Size bars compare members of one measure; collected while the rows are built.
  const bars:{row:TableRow;measure:string;col:string;value:number}[]=[];
  // The member rows of each measure that can carry a bar, with or without a value in a column.
  const barRows=new Map<string,number>();
  // Relative change cells, so the relative changes of each measure print as one change set.
  const relativeChanges = new Map<string, { v: number; format?: string }[]>();
  const relativeChange = (measure: string, cell: TableCell) => {
    let entries = relativeChanges.get(measure);
    if (!entries) relativeChanges.set(measure, entries = []);
    if (!cell || typeof cell !== 'object' || typeof cell.v !== 'number') return;
    // Remove float noise before choosing precision for the group.
    cell.v = Number(cell.v.toPrecision(12));
    entries.push(cell as { v: number; format?: string });
  };
  // Point differences per measure: one signed change set, so a tiny
  // difference prints its digits, never a bound such as "<+0.1pp".
  const pointChanges=new Map<string,{cell:TableCell;v:number}[]>();
  const pointChange=(m:DimSwitchMeasure,cell:TableCell)=>{
    if (m.change!=='pp' || cell===null || typeof cell!=='object' || typeof cell.v!=='number') return;
    const list=pointChanges.get(m.id) ?? []; list.push({cell,v:cell.v}); pointChanges.set(m.id,list);
  };
  const totalId=data.dimension.total.id;
  const driverOps = new Map<string, string>();
  for (const m of data.measures) if (m.drivers !== undefined) {
    const assign = (e: DimSwitchExpression, glyph?: string) => {
      if (typeof e === 'number' || 'field' in e || 'total' in e) return;
      if ('measure' in e) { if (glyph && !driverOps.has(e.measure)) driverOps.set(e.measure, glyph); return; }
      assign(e.a, glyph); assign(e.b, GLYPH[e.op]);
    };
    assign(m.drivers);
  }
  // A displayed period whose facts carry no ref has no change to print: its change cell stays blank, never n/a.
  const withRef = referencePeriods(data);
  const deferred: PeriodRecordPlan | undefined = reuseReceiptInputs && shared && form.periodValues && !totalHidden
    && form.records !== false && !blockColumns.length && !data.dimension.sums && !driverOwner.size && !effectMeasures.length
    && memberIndex.size === data.dimension.members.length && !memberIndex.has(totalId) && (!form.tail || form.tail.deferredRows)
    ? { total: totalId, rows: [], periods: periods.map((p, i) => ({ id: p.id, index: hidden.length + i, withRef: withRef.has(p.id) })) }
    : undefined;
  if (deferred) periodRecordPlans.set(records, deferred);
  // A card that left out every period keeps its lines. A host that hid every period has none to print.
  const noChangeLine = hostHidEveryPeriod || (periods.length > 0 && periods.every(p => !withRef.has(p.id)));
  // The lines of each measure whose card leaves out periods: their changes join the measure's change sets.
  const measureLines = new Map<string, LineFigures[]>();
  const periodFacts = new Map<string, ReturnType<typeof factOf>[]>();
  const factsInOrder = (member: string) => {
    let list = periodFacts.get(member);
    if (!list) periodFacts.set(member, list = authoredPeriods.map(p => factOf(member, p.id)));
    return list;
  };
  const valuesFor = (m: DimSwitchMeasure, member: string, p: DimSwitchPeriod, reference?: DimSwitchPeriod): PeriodValues => {
    const own = factOf(member, p.id), totalFact = factOf(totalId, p.id);
    const currentSums = own?.sums, total = totalFact?.sums;
    const ref = reference ? sums(member, reference.id) : own?.ref;
    const refTotal = reference ? sums(totalId, reference.id) : totalFact?.ref;
    const expr = exprOf(m);
    const current = evaluate(expr, currentSums, total), before = evaluate(expr, ref, refTotal);
    return { currentSums, ref, total, refTotal, current, before, delta: change(current, before, m.change) };
  };
  const newPeriods = form.tail ? periods.slice(0, periods.length - form.tail.periods.length) : periods;
  const comparisons = [
    { p: range, reference: prior, comparisonKind: 'prior' as const, periodIndex: -1 },
    ...(plan ? [{ p: range, reference: plan, comparisonKind: 'plan' as const, periodIndex: -1 }] : []),
    ...newPeriods.map((p, index) => ({ p, reference: undefined, comparisonKind: 'period' as const, periodIndex: hidden.length + index })),
  ];
  const periodValuesFor = (m: DimSwitchMeasure, member: string): PeriodValues[] | undefined => {
    const store = form.periodValues;
    if (!shared || !store) return undefined;
    let members = store.get(m);
    if (!members) store.set(m, members = new Map());
    let values = members.get(member);
    if (!values) members.set(member, values = []);
    return values;
  };
  /** The figures of every authored period of a line, read once for all cards of the request. Nothing of them is drawn. */
  const lineFigures = (id: string, m: DimSwitchMeasure, member: string, cachedPeriods: PeriodValues[] | undefined, changes: Record<string, TableCell>): LineFigures => {
    let line = shared!.lines.get(id);
    if (line) return line;
    const levels: number[] = [], relative: (number | null)[] = [], point: (number | null)[] = [];
    const ownFormat = m.format === undefined && m.unit === undefined, expr = exprOf(m);
    const relativeChange = m.change !== 'pp' && m.change !== 'absolute';
    const needsChange = m.change !== 'absolute' || ownFormat;
    const own = factsInOrder(member), totals = factsInOrder(totalId);
    for (let i = 0; i < authoredPeriods.length; i++) {
      const values = cachedPeriods?.[i];
      const fact = own[i], total = totals[i];
      const current = values?.current ?? evaluate(expr, fact?.sums, total?.sums);
      if (current.raw !== null) levels.push(current.raw);
      let delta: number | null = null;
      if (needsChange && withRef.has(authoredPeriods[i]!.id)) {
        delta = values ? values.delta.raw : change(current, evaluate(expr, fact?.ref, total?.ref), m.change).raw;
      }
      // An absolute change without a format joins the levels' set. A relative change is cleaned of float noise, as a drawn one is below.
      if (delta !== null && m.change === 'absolute' && ownFormat) levels.push(delta);
      if (relativeChange) {
        const drawn = delta !== null && i >= hidden.length ? changes[authoredPeriods[i]!.id] : undefined;
        relative.push(delta === null ? null : drawn && typeof drawn === 'object' && typeof drawn.v === 'number'
          ? drawn.v : Number(delta.toPrecision(12)));
      } else if (m.change === 'pp') {
        point.push(delta);
      }
    }
    line = { levels: fixedNumbers(levels), relative, point };
    shared!.lines.set(id, line);
    return line;
  };
  const addMeasure =(m:DimSwitchMeasure,member:string,parentId:string|undefined,rung:number,label=m.label,kind:TableRow['kind']='measure', headlineId?:string) => {
    const id=dimswitchRowId(variant,member,m.id);
    // A member headline repeats one measure. Other measures in the same block remain independent.
    // The headline comes first, so keep its link when the measure row follows.
    const parents = form.selectionParents;
    if (parents && !parents.has(id)) {
      if (headlineId !== undefined) parents.set(id, headlineId);
      const above = memberIndex.get(member)?.parentId ?? totalId;
      if (m.partOf !== undefined && (variant === 'by-member' || member === totalId)) {
        parents.set(headlineId ?? id, dimswitchRowId(variant, member, m.partOf));
      } else if (member !== totalId) parents.set(headlineId ?? id, dimswitchRowId(variant, above, m.id));
    }
    // Keyed by period id too: a period named __proto__ keeps its cell.
    const cells:Record<string,TableCell>=emptyIdRecord(), changes=blockCells(), effects=blockCells();
    const values=new Map<string,Value>();
    const owner = isDriver(m) ? measures.get(driverOwner.get(m.id)!)! : undefined;
    const ownFormat = formatOf(m), effectFormat = signedFormat(formatOf(owner ?? m));
    const relative = m.change !== 'pp' && m.change !== 'absolute';
    const changeFormat = m.change === 'absolute' ? signedFormat(ownFormat) : changeExample(m.change === 'pp', 1);
    const cachedPeriods = periodValuesFor(m, member);
    const readPeriod = (index: number): PeriodValues => cachedPeriods
      ? cachedPeriods[index] ??= valuesFor(m, member, authoredPeriods[index]!)
      : valuesFor(m, member, authoredPeriods[index]!);
    const needsTotal = usesTotal(exprOf(m));
    for (const { p, reference, comparisonKind, periodIndex } of comparisons) {
      const period = reference ? valuesFor(m, member, p, reference) : readPeriod(periodIndex);
      const {currentSums, ref, total, refTotal, current, before, delta} = period;
      const receiptPeriod = reuseReceiptInputs && !reference && cachedPeriods ? period : undefined;
      const windows = needsTotal ? [currentSums, ref, total, refTotal] : [currentSums, ref];
      const col=p.kind ? 'range' : p.id, comparison=comparisonKind==='plan' ? 'pl' : comparisonKind==='prior' ? 'pp' : p.id;
      const comparisonDrawn=!p.kind || drawnBlock.has(comparison);
      if (current.negativeBase || before.negativeBase) warn('ratio-negative-base', m.id, `Measure '${m.id}' divides by a negative number (member '${member}', ${col}), so the ratio prints as plain arithmetic, not n.m.`, 'info');
      // Effect on the statement: the line's signed change, or a driver's share of the change of the line it explains.
      let effect: number | null = null;
      if (m.judge?.family === 'effect' || (owner && data.effectLabel)) {
        if (owner) {
          effect = driverEffects(owner, member, col, currentSums, ref, total, refTotal).get(m.id) ?? null;
          if (effect !== null) effect *= contribution(owner);
        } else if (current.raw !== null && before.raw !== null) effect = contribution(m) * (current.raw - before.raw);
        if (comparisonDrawn) records.push({rowId:`${id}:effect`,colId:comparison,op:owner ? 'dimswitch:shapley' : 'dimswitch:effect',inputs:[],raw:effect,state:effect === null ? 'nm' : 'value',displayed:'',kind:'calc'});
      }
      const judgement=judge(m,current,before,windows,p.partial === true || reference?.partial === true,options,effect,comparisonKind);
      values.set(col,current);
      // Bands judge the level. A change judgement colours the change it judged, never the level.
      if (comparisonKind!=='plan' && (!p.kind || rangeDrawn)) {
        const levelJudgement=m.bands ? judgeBand(m,current,[currentSums,...(needsTotal ? [total] : [])],p.partial === true,options) : NEUTRAL;
        cells[col]=cell(current,levelJudgement);
        if (!deferred) record(id,col,m,member,p.id,current,receiptPeriod);
      }
      // A relative change and a point difference print in change sets, settled below. An absolute one prints in the row's own format,
      // and without a format or unit it joins the set of its measure's levels (MAGNITUDE_GROUP on the cell).
      const changeCell:TableCell=!p.kind && !withRef.has(p.id) ? {missing:'blank'} : delta.state==='missing' ? {missing:delta.blank ? 'blank' : 'dash'} : cell(delta,judgement,changeFormat);
      const effectCell:TableCell=effect === null ? null : {v:effect,format:effectFormat};
      if (m.format === undefined && m.unit === undefined && changeCell && typeof changeCell === 'object') Object.assign(changeCell, { [AUTOMATIC_FORMAT]: true, ...(m.change === 'absolute' && changeCell.missing === undefined ? { [MAGNITUDE_GROUP]: m.id } : {}) });
      if ((owner ?? m).format === undefined && (owner ?? m).unit === undefined && effectCell) Object.assign(effectCell, { [AUTOMATIC_FORMAT]: true });
      if (p.kind) {
        if (!comparisonDrawn) continue;
        // An unjudged measure's change is context: it whispers.
        cells[comparison]=!m.judge && changeCell !== null && typeof changeCell==='object' && changeCell.missing === undefined ? {...changeCell,muted:true} : changeCell;
        if (relative) relativeChange(m.id,cells[comparison]);
        pointChange(m,cells[comparison]);
        record(id,comparison,m,member,p.id,delta,undefined,ref,true,refTotal,reference?.id);
        effects[comparison]=effectCell;
      }
      else {changes[p.id]=changeCell; effects[p.id]=effectCell; if (withRef.has(p.id)) {if (!deferred) record(`${id}:change`,p.id,m,member,p.id,delta,receiptPeriod,ref,true,refTotal); if (relative) relativeChange(m.id,changeCell); pointChange(m,changeCell);}}
    }
    if (form.tail) {
      const tail = form.tail, rowId = headlineId ?? id;
      const prior = tail.rows.get(rowId)!, changeRow = tail.rows.get(rowId + ':change')!;
      for (const p of tail.periods) {
        cells[p.id] = prior.cells![p.id]!;
        changes[p.id] = changeRow.cells![p.id]!;
      }
      const previousValues = tail.deferredRows?.get(rowId)?.values;
      if (deferred && previousValues && previousValues !== cachedPeriods) {
        for (let i = hidden.length + newPeriods.length; i < authoredPeriods.length; i++) cachedPeriods![i] ??= previousValues[i]!;
      }
      const previous = tail.records.get(rowId);
      if (previous) for (const record of previous) records.push(record);
    }
    if (deferred) deferred.rows.push({ id: headlineId ?? id, member, values: cachedPeriods!, level: receiptOf(m, false), change: receiptOf(m, true) });
    // A card that leaves out periods still reads them: their levels and changes join the sets of the measure, so every
    // figure the card prints reads as it does in the full table.
    const line=shared ? lineFigures(id,m,member,cachedPeriods,changes) : undefined;
    if (line) {let lines=measureLines.get(m.id); if (!lines) measureLines.set(m.id,lines=[]); lines.push(line);}
    // An unjudged volume (a sum of money or counts) shows its size as a bar, not a colour; a statement line never does.
    const sized = !m.judge && (m.scale === 'money' || m.scale === 'count') && !inStatement(m);
    if (isSubtotal(m) && m.value !== undefined) for (const p of [range,...(plan ? [plan] : []),...periods]) {
      // An authored subtotal is kept; a difference from its parts past rounding is reported, never overwritten.
      const authored=evaluate(exprOf(m),sums(member,p.id),sums(data.dimension.total.id,p.id)).raw, parts=evaluate(composed(m.id),sums(member,p.id),sums(data.dimension.total.id,p.id)).raw;
      if (authored!==null && parts!==null && Math.abs(authored-parts)>tolerance(m)) warn('dimswitch-subtotal-footing',m.id,`Measure '${m.id}': its value ${authored} differs from the sum of its parts ${parts} (member '${member}', ${p.id}). Boardplot keeps the authored value.`);
    }
    // A scaled measure with no format leaves the row's format open, so the table's count climb to M and B applies (an authored format keeps its digits).
    const row:TableRow={id,label,parentId,rung,kind,format:m.scale && m.scale!=='percent' && m.format===undefined ? undefined : ownFormat,scale:m.scale,unitAffix:kind==='detail' || kind==='split' ? undefined : affix(m),relation:kind==='split'?'ofWhich':'displayOnly',totalPolicy:'source',cells};
    if (m.format === undefined && m.unit === undefined) Object.assign(row, { [AUTOMATIC_FORMAT]: true });
    // Every member's row of a measure is one set: a scaled measure reads in one magnitude down a column
    // (1.17M over 0.25M, not over 254k), and a measure without a format prints as one set of cells.
    if (m.scale === 'money' || m.scale === 'count' || (m.format === undefined && m.unit === undefined)) Object.assign(row, { [MAGNITUDE_GROUP]: m.id });
    if (line && line.levels.length > 0) Object.assign(row, { [PERIOD_FIGURES]: [line.levels] });
    // A member's bar compares it with the other members in that column (the Total would always win).
    if (sized && member!==totalId) {
      barRows.set(m.id,(barRows.get(m.id) ?? 0)+1);
      for (const col of barColumns) {const value=values.get(col)?.raw; if (typeof value==='number') bars.push({row,measure:m.id,col,value});}
    }
    if (m.divider && (kind==='measure' || kind==='split')) row.divider=true;
    rows.push(row);
    // No displayed period has a ref: the change line would be empty, so it is left out.
    if (totalHidden && member===totalId) totalRows.add(row);
    if (!noChangeLine) rows.push({id:`${id}:change`,label:data.changeLabel ?? '',parentId:id,inline:true,inlineGroup:'change',relation:'displayOnly',missing:'blank',cells:changes});
    if (owner && data.effectLabel) rows.push({id:`${id}:effect`,label:data.effectLabel,parentId:id,inline:true,inlineGroup:'effect',relation:'displayOnly',missing:'blank',cells:effects});
    return row;
  };
  /** A statement line: its kind, its sign for the table's signed print, its operator. */
  const statementRow = (m: DimSwitchMeasure, row: TableRow, first: boolean) => {
    if (m.result) { row.kind = 'result'; return; }
    if (isDriver(m)) { row.kind = 'driver'; const glyph = driverOps.get(m.id); if (glyph) row.operator = glyph as TableRow['operator']; return; }
    // A part reads as the detail of its subtotal: regular weight, the child ink.
    row.kind = isSubtotal(m) ? 'subtotal' : m.partOf !== undefined ? 'detail' : 'measure';
    // Additive under a source parent: nothing is summed again, and the signed print sees the chain.
    row.relation = 'additive';
    if (m.sign === -1) row.sign = -1;
    else if (!first) row.operator = '+';
  };
  const splitRows:{row:TableRow;under:string}[]=[];
  const addSplits=(m:DimSwitchMeasure,member:string,parentId:string|undefined,rung:number,under:string) => {
    if (options.splits) for (const split of data.measures.filter(s=>(s.parentId===m.id || s.splitOf===m.id) && applies(s,member))) splitRows.push({row:addMeasure(split,member,parentId,rung+1,split.label,'split'),under});
  };
  /** The deepest statement line: by measure, members open after the whole statement. */
  const statementDepth = Math.max(1, maxOf(data.measures.filter(inStatement).map(lineLevel)));
  let sections=0;
  const section=(label:string) => rows.push({id:`dimswitch:section:${++sections}`,label,role:'section',kind:'section'});
  /** The last result of each statement block takes the closing rule. */
  const closeResults = (from: number) => { const last = rows.slice(from).filter(r => r.kind === 'result' && !r.inline).pop(); if (last) last.final = true; };
  // Statements keep the same child order in each view. Only the by-measure view adds members at the leaves.
  const line = (m: DimSwitchMeasure, member: string, parent: string | undefined, rung: number, first: boolean,
    addMembers?: (measure: DimSwitchMeasure, parentId: string, level: number) => void) => {
    const row = addMeasure(m, member, parent, rung);
    if (inStatement(m)) statementRow(m, row, first);
    addSplits(m, member, parent, rung, row.id);
    const kids = childrenOf(m.id);
    if (kids.length) {
      levels[row.id] = (addMembers ? 0 : memberLevels) + lineLevel(m) + 1;
      let firstPart = true;
      for (const child of kids) {
        const driver = isDriver(child);
        line(child, member, row.id, rung + 1, !driver && firstPart, addMembers);
        if (!driver) firstPart = false;
      }
    } else if (addMembers) {
      levels[row.id] = statementDepth + 1;
      addMembers(m, row.id, rung + 1);
    }
  };
  let totalBlockEnd=0;
  if (variant==='by-measure') {
    // Groups head their own section; the measures before the first group sit under the total's heading.
    const grouped=roots.some(m=>m.group!==undefined);
    let current:string|null=null, groupStart=rows.length;
    const walk=(m:DimSwitchMeasure,parent:string,rung:number,parentMember?:string,memberLevel=1) => {
      for (const member of ordered(parentMember)) {
        if (!applies(m,member.id) && !parentsOf(m).has(member.id)) continue;
        const row=addMeasure(m,member.id,parent,rung,member.label,'detail');
        addSplits(m,member.id,parent,rung,row.id);
        levels[row.id]=statementDepth+memberLevel+1;
        walk(m,row.id,rung+1,member.id,memberLevel+1);
      }
    };
    let firstLine=true;
    for (const m of roots) {
      if (!applies(m,totalId)) continue;
      if (grouped && (m.group ?? '')!==current) {
        closeResults(groupStart); groupStart=rows.length; firstLine=true;
        current=m.group ?? ''; headIds.add(`group:${current}`);
        // A hidden head takes its row and air. Its boundary stays for the closing rule above.
        if (headHidden(current)) sections++;
        else section(m.group === undefined ? data.dimension.total.heading ?? data.dimension.total.label : data.groupHeadings?.[m.group] ?? m.group);
      }
      line(m,totalId,undefined,0,firstLine,walk);
      if (!isDriver(m)) firstLine=false;
    }
    closeResults(groupStart);
  } else {
    // A member block: its measures one rung deeper, a group under a label row of its own.
    const block=(member:string,parentRow:string,rung:number) => {
      const groups=new Map<string,string>();
      const start=rows.length;
      const firstIn=new Map<string,boolean>();
      for (const m of roots.filter(m=>applies(m,member) && (member!==totalId || m.inTotalBlock!==false))) {
        let parent=parentRow, at=rung+1;
        if (m.group!==undefined) headIds.add(`group:${m.group}`);
        // A hidden head gives its measures to the member row, as ungrouped measures. Their folds do not read the rung.
        if (m.group!==undefined && !headHidden(m.group)) {
          let groupRow=groups.get(m.group);
          if (groupRow===undefined) {
            groupRow=`${dimswitchRowId(variant,member)}:group:${m.group}`;
            rows.push(labelOnly({id:groupRow,label:m.group,parentId:parentRow,rung:rung+1,kind:'detail',foldable:false,relation:'displayOnly',totalPolicy:'source',missing:'blank'}));
            groups.set(m.group,groupRow);
          }
          parent=groupRow; at=rung+2;
        }
        const g=m.group ?? '';
        line(m,member,parent,at,firstIn.get(g) ?? true); firstIn.set(g,false);
      }
      // One closing result per statement group of the block.
      for (const g of statementGroups) {const last=rows.slice(start).filter(r=>r.kind==='result' && groupOf(measures.get((JSON.parse(r.id) as string[]).pop()!)!)===g).pop(); if (last) last.final=true;}
    };
    const totalRow=dimswitchRowId(variant,totalId);
    // A member row carries its headline measure. So does a folded Total, which would print dashes otherwise;
    // an open Total shows its measures right below, so its own row stays empty.
    const headRow=(h:DimSwitchMeasure,member:string,id:string,parentRow:string|undefined,rung:number,label:string) => {
      const summary=addMeasure(h,member,parentRow,rung,label,'member',id);
      const oldId=summary.id; summary.id=id; delete summary.divider;
      for (const r of rows.slice(rows.indexOf(summary)+1)) {if (r.parentId===oldId) {r.id=r.id.replace(oldId,id); r.parentId=id;}}
      for (const r of records) {if (r.rowId===oldId) r.rowId=id;else if (r.rowId===`${oldId}:change`) r.rowId=`${id}:change`;else if (r.rowId===`${oldId}:effect`) r.rowId=`${id}:effect`;}
      summary.unitAffix=[h.label,affix(h)].filter(Boolean).join(', ');
      // The card form puts the headline and its unit under the member name, on the change line's label.
      const changeRow=rows.find(r=>r.id===`${id}:change`);
      if (form.card && changeRow && changeRow.label==='') {changeRow.label=summary.unitAffix; delete summary.unitAffix;}
    };
    const totalHead=options.expansion?.collapsed?.includes(totalRow) ? headline(totalId) : undefined;
    if (totalHead) headRow(totalHead,totalId,totalRow,undefined,0,data.dimension.total.label);
    else rows.push(labelOnly({id:totalRow,label:data.dimension.total.label,kind:'member',rung:0,totalPolicy:'source',relation:'displayOnly'}));
    block(totalId,totalRow,0);
    totalBlockEnd=rows.length;
    // No section row here: the label column's head already names the dimension, and a heading prints only for an authored group.
    const walk=(parentMember:string|undefined,parentRow:string|undefined,rung:number) => {
      for (const member of ordered(parentMember)) {
        const h=headline(member.id), id=dimswitchRowId(variant,member.id);
        if (h) headRow(h,member.id,id,parentRow,rung,member.label);
        else rows.push(labelOnly({id,label:member.label,parentId:parentRow,rung,kind:'member',totalPolicy:'source',relation:'displayOnly'}));
        block(member.id,id,rung);
        levels[id]=rung+2;
        walk(member.id,id,rung+1);
      }
    };
    walk(undefined,undefined,0);
  }
  // The bars of a table compare one measure, the one with the most member rows (the first authored on a tie), so a missing value
  // or a period that a card leaves out never moves them. A column has one scale for the members of every level, folded or not,
  // so a longer bar is always a larger value; a column whose bars all reach 90 % of the largest draws none.
  const measureOrder=new Map(data.measures.map((m,i)=>[m.id,i]));
  // Grouped once by column, in first-seen order: a filter per column grew with columns x cells.
  const byCol=<T extends {col:string}>(entries:T[]) => {const groups=new Map<string,T[]>();for (const entry of entries) {const group=groups.get(entry.col);if (group) group.push(entry); else groups.set(entry.col,[entry]);}return groups;};
  const chosen=[...barRows].sort((a,b)=>b[1]-a[1] || measureOrder.get(a[0])!-measureOrder.get(b[0])!)[0]?.[0];
  let barDrawn=false;
  for (const [col,inCol] of byCol(bars.filter(bar=>bar.measure===chosen))) {
    const scale=maxOf(inCol.map(bar=>bar.value));
    if (scale<=0 || inCol.every(bar=>bar.value/scale>=0.9)) continue;
    // In by-member each folded member shows its own headline measure: its bar needs a sibling with the same one.
    const heads=new Map<string|undefined,number>(), isHead=(row:TableRow) => variant==='by-member' && row.kind==='member';
    for (const {row} of inCol) if (isHead(row)) heads.set(row.parentId,(heads.get(row.parentId) ?? 0)+1);
    for (const {row,value} of inCol) {
      if (isHead(row) && heads.get(row.parentId)===1) continue;
      barDrawn=true;
      if (options.bars!==false) row.cells![col]=withBar(row.cells![col]!,value/scale);
    }
  }
  if (options.bars===false && !barDrawn) warnings.push({code:'option-ignored',severity:'warn',field:['options','bars'],
    message:'options.bars does nothing here, because this table draws no size bars.',suggest:'Remove options.bars.'});
  // In by-member the block moves as a whole. Its rule and ground are positional, so they follow the rows.
  if (variant==='by-member' && options.totalPosition==='bottom' && !totalHidden) rows.push(...rows.splice(0,totalBlockEnd));
  warnings.push(...generatedIdWarnings('dimswitch','rowVisibility',options.rowVisibility,[totalId,...headIds]));
  if (variant==='by-measure' && options.totalPosition!==undefined) warnings.push({code:'option-ignored',severity:'warn',field:['options','totalPosition'],
    message:'options.totalPosition does not apply in by-measure, because each Total row owns its members.',suggest:'Remove options.totalPosition, or use variant by-member.',fix:[{op:'remove',path:'/options/totalPosition'}]});
  if (variant==='by-member' && totalHidden && options.totalPosition==='bottom') warnings.push({code:'option-ignored',severity:'warn',field:['options','totalPosition'],
    message:'options.totalPosition has nothing to move, because rowVisibility hides the Total block.',suggest:'Remove options.totalPosition, or show the Total.'});
  const parents=new Set(rows.filter(r=>!r.inline && r.parentId).map(r=>r.parentId!));
  // The splits of a line with children come first among them, and a fold of the line keeps them. A line without children gets no fold for its splits.
  for (const {row,under} of splitRows) if (parents.has(under)) {row.parentId=under; Object.assign(row,{[STAYING_ROW]:true});}
  for (const id of Object.keys(levels)) if (!parents.has(id)) delete levels[id];
  const maxDepth=Math.max(1,maxOf(Object.values(levels)));
  if (data.measures.length && (!Number.isInteger(depth) || depth<1 || depth>maxDepth)) throw new NormalizeError('invalid-data', 'options.depth', `dimswitch depth must be between 1 and ${maxDepth} (the outline levels of this table); got ${depth}`, `use a depth from 1 to ${maxDepth}`);
  const defaults=Object.keys(levels).filter(id=>levels[id]!>depth);
  const collapsed=new Set(defaults);
  for (const key of ['expanded','collapsed'] as const) {
    const foreign=foreignRowId(options.expansion?.[key]);
    if (foreign!==undefined) throw dimSwitchExpansionIdError(key, foreign);
  }
  for (const id of options.expansion?.expanded ?? []) collapsed.delete(id);
  for (const id of options.expansion?.collapsed ?? []) collapsed.add(id);
  // Each point set prints the decimals the rule gives each difference (its group), as the cell's engine format.
  // An example with three decimals takes an integer part of 0, because "+1.200pp" reads as a thousands group.
  /**
   * The change set of a measure from its drawn changes. A card that leaves out periods adds their changes: the drawn
   * and the left-out periods are every period, so the set is the same for each card and is built once per request.
   */
  const changeSet=(measure:string,drawn:readonly number[],kind:'relative'|'point'):RuleSet=>{
    if (!shared) return percentChangeSpec(drawn)[RULE_SET]!;
    let rule=shared[kind].get(measure);
    if (!rule) {
      const leftOut=(measureLines.get(measure) ?? []).flatMap(line=>line[kind].slice(0,hidden.length).filter((v):v is number=>v!==null));
      rule=percentChangeSpec([...drawn,...leftOut])[RULE_SET]!;
      shared[kind].set(measure,rule);
    }
    return rule;
  };
  // A change that prints wider than "+999%" or "+0.1pp". It reads every period of the measure, also the ones a card
  // leaves out, so the cards of one request agree.
  let wideChange=false;
  const readWide=(measure:string,drawn:readonly number[],kind:'relative'|'point',wide:(v:number)=>boolean)=>{
    wideChange ||= drawn.some(wide) || (measureLines.get(measure) ?? []).some(line=>line[kind].some(v=>v!==null && wide(v)));
  };
  for (const [measure,list] of pointChanges) {
    const rule=changeSet(measure,list.map(entry=>entry.v),'point');
    const m=measures.get(measure)!;
    const tiny=(v:number)=>v!==0 && roundsToZero(v,1);
    // An authored format or unit prints one decimal. Only a difference that would read as zero takes more.
    const oneDecimal=m.format!==undefined || m.unit!==undefined;
    if (oneDecimal) readWide(measure,list.map(entry=>entry.v),'point',tiny);
    for (const {cell,v} of list) {
      const decimals=oneDecimal && !tiny(v) ? 1 : rule.groupOf(v).decimals;
      (cell as {format?:string}).format=changeExample(true,decimals);
    }
  }
  // One change set per measure of relative changes, across its columns, as its point differences.
  // A table folded to fit a fixed height forms its sets over every row, as the open table does, so a change prints the same text at every size.
  for (const [measure, entries] of relativeChanges) {
    const rule = shared?.relative.get(measure) ?? changeSet(measure, entries.map(cell => cell.v), 'relative');
    readWide(measure, entries.map(cell => cell.v), 'relative', v => Math.abs(v) >= 1000);
    for (const cell of entries) cell.format = changeExample(false, rule.groupOf(cell.v).decimals);
  }
  // ---------- a hidden Total: everything above still read its rows, so the members keep the magnitude and decimals they print with it ----------
  const computedCells=totalHidden ? hideTotal() : records;
  // Repeated source ids are tolerated when they never produce duplicate rows.
  if (form.records === false && (memberIndex.size !== data.dimension.members.length || memberIndex.has(totalId) || measures.size !== data.measures.length)) {
    const ids = new Set<string>();
    for (const { id } of rows) {
      if (ids.has(id)) throw new DimSwitchIdError('duplicate-row-id', `rows[${id}]`, `row id '${id}' appears more than once`);
      ids.add(id);
    }
  }
  function hideTotal():ComputedCellRecord[] {
    const hiddenIds=new Set<string>(), dropped=new Set<TableRow>();
    if (variant==='by-member') for (const row of rows.slice(0,totalBlockEnd)) dropped.add(row);
    else for (const row of totalRows) if (row.kind==='split') dropped.add(row);
    const lines=[...totalRows];
    for (const row of lines) {hiddenIds.add(row.id); hiddenIds.add(`${row.id}:change`); hiddenIds.add(`${row.id}:effect`);}
    if (variant==='by-member') hiddenIds.add(dimswitchRowId(variant,totalId));
    for (const row of rows) if (row.inline && row.parentId!==undefined && hiddenIds.has(row.parentId)) dropped.add(row);
    // The figures the hidden lines would print still set the magnitude and precision of their measure.
    const figures=new Map<string,(readonly [string,number])[]>(), periodFigures=new Map<string,(readonly number[])[]>();
    for (const row of lines) {
      const group=(row as MagnitudeGroupSource)[MAGNITUDE_GROUP];
      if (group===undefined) continue;
      let list=figures.get(group);
      if (!list) figures.set(group,list=[]);
      for (const col of ['range',...periods.map(p=>p.id)]) {const value=row.cells?.[col]; if (value!==null && typeof value==='object' && typeof value.v==='number') list.push([col,value.v]);}
      // The figures of the periods a card leaves out go with the line's own.
      const own=(row as MagnitudeGroupSource)[PERIOD_FIGURES];
      if (own) {periodFigures.set(group,[...periodFigures.get(group) ?? [],...own]); delete (row as MagnitudeGroupSource)[PERIOD_FIGURES];}
    }
    const kept=rows.filter(row=>!dropped.has(row));
    rows.length=0; rows.push(...kept);
    // The line keeps its label and fold levels, and prints nothing: it carries the KPI name and owns its members.
    for (const row of lines) if (!dropped.has(row)) {row.cells=emptyIdRecord(); row.missing='blank'; labelOnly(row);}
    for (const row of rows) {
      const group=(row as MagnitudeGroupSource)[MAGNITUDE_GROUP], list=group===undefined ? undefined : figures.get(group);
      if (list) {Object.assign(row,{[MAGNITUDE_FIGURES]:list}); figures.delete(group!);}
      const own=group===undefined ? undefined : periodFigures.get(group);
      if (own) {Object.assign(row,{[PERIOD_FIGURES]:[...(row as MagnitudeGroupSource)[PERIOD_FIGURES] ?? [],...own]}); periodFigures.delete(group!);}
    }
    for (const row of dropped) {delete levels[row.id]; collapsed.delete(row.id);}
    for (let i=defaults.length-1; i>=0; i--) if (!(defaults[i]! in levels)) defaults.splice(i,1);
    if (blockColumns.length || authoredPeriods.length) warnings.push(...hiddenTotalFoldWarnings(rows,collapsed,totalId));
    return records.filter(record=>record.kind!=='calc' || !hiddenIds.has(record.rowId));
  }
  const {widths,columnOverrides:overrides}=options;
  const tableOptions=tableOptionsOf(options);
  const width={label:widths?.label ?? 320,range:widths?.range ?? 110,change:widths?.change ?? 92,period:widths?.period ?? 94};
  // The card form: value tracks as wide as their content, the label track at most 140 px (its labels wrap).
  const fixed=(w:number)=>form.card ? {} : {width:w};
  const labelWidth=overrides?.label?.width ?? widths?.label;
  const labelCap=form.card ? cardLabelWidth(labelWidth) : labelWidth ?? width.label;
  const headOf=(id:string,fallback:string)=>overrides?.[id]?.label ?? fallback;
  const aligned=(id:string)=>{const o=overrides?.[id];return {...(o?.align===undefined ? {} : {align:o.align}),...(o?.headAlign===undefined ? {} : {headAlign:o.headAlign})};};
  const track=(id:string,fallback:number)=>({...fixed(overrides?.[id]?.width ?? fallback),...aligned(id)});
  // An empty head still leaves the note naming its column.
  const nameOf=(p:DimSwitchPeriod)=>headOf(p.kind ? 'range' : p.id,p.label);
  if (form.card) for (const [id,override] of Object.entries(overrides ?? {})) if (override.width!==undefined && (id==='label' ? override.width>CARD_LABEL_WIDTH : columnIds.includes(id))) warnings.push({code:'option-ignored',severity:'warn',field:['options','columnOverrides',id,'width'],
    message:`The table does not fit at its authored widths, so the automatic card form sizes this track by content and ignores options.columnOverrides.${id}.width.`,suggest:`Give the table more width, or remove options.columnOverrides.${id}.width.`});
  // Engine notes (disclosures): a partial period's star and the periods the card leaves out.
  const strings={...localeStrings(options.locale?.language),...options.strings};
  const running=runningColumns(data);
  const partial=[...(rangeDrawn ? [range] : []),...periods].filter(p=>running.has(p.id));
  // The star points at its note, so it prints only where the note does (notes.show lists 'disclosure'), and it needs a head to sit on.
  const partialText=partialPeriodText(partial,options,strings.toDate);
  const star=partialText && disclosuresShown(options) && options.columnHeads!==false ? '*' : '';
  // Where the star's note does not print, a running head says "to date" itself, unless its words already do.
  const headSub=(p:DimSwitchPeriod)=>star || !running.has(p.id) || !strings.toDate || saysToDate(`${noteName(p,options)} ${p.subLabel ?? ''}`, strings.toDate) ? p.subLabel : p.subLabel ? `${p.subLabel} ${strings.toDate}` : strings.toDate;
  // With no head, nothing in the drawing says a window is partial, so the note prints as a note where the author does not print disclosures.
  const partialNote=partialText && options.columnHeads===false && !disclosuresShown(options) ? partialText : undefined;
  const shownKinds=shownNoteKinds(options);
  const noteFits=partialNote!==undefined && !(options as {[PARTIAL_NOTE_OFF]?:boolean})[PARTIAL_NOTE_OFF] && options.footnotes!==false && (shownKinds===undefined || shownKinds.includes('note')) && (options.notes?.placement ?? defaultNotePlacement(options.target))!=='list';
  if (partialNote!==undefined && !noteFits) warnings.push(partialNoteWarning(partialNote));
  if (noteFits) tableOptions.footnotes=[...(tableOptions.footnotes || []),partialNote];
  const notes=periodNotes(options,strings,hidden,star,partialText,noteFits);
  // The table seats a unit affix beside left-aligned text. Under another alignment the unit stays with its label as plain text.
  if ((overrides?.label?.align ?? 'left')!=='left') for (const row of rows) if (row.unitAffix!==undefined) { row.label=`${row.label} ${row.unitAffix}`; delete row.unitAffix; }
  const blockTracks=[
    ...(rangeDrawn ? [{id:'range',kind:'value' as const,label:range.partial ? `${nameOf(range)}${star}` : nameOf(range),subLabel:headSub(range),...track('range',width.range),aggregate:'source' as const,emphasis:'strong' as const}] : []),
    ...(drawnBlock.has('pp') ? [{id:'pp',kind:'value' as const,label:headOf('pp',prior.label),subLabel:prior.subLabel,format:'+1.2%',percentScale:'points' as const,...track('pp',width.change),aggregate:'none' as const,emphasis:'strong' as const}] : []),
    ...(plan && drawnBlock.has('pl') ? [{id:'pl',kind:'value' as const,label:headOf('pl',plan.label),subLabel:plan.subLabel,format:'+1.2%',percentScale:'points' as const,...track('pl',width.change),aggregate:'none' as const,emphasis:'strong' as const}] : []),
  ];
  // The star links the running period to its note.
  const periodTracks=periods.map(p=>({id:p.id,kind:'value' as const,label:running.has(p.id) ? `${nameOf(p)}${star}` : nameOf(p),subLabel:headSub(p),...track(p.id,width.period),aggregate:'source' as const,...(p.partial ? {emphasis:'muted' as const} : {})}));
  // Whole blocks move, so the block group stays contiguous. Only leading block columns pin.
  const periodsFirst=options.columnOrder?.find(id=>id==='block' || id==='periods')==='periods';
  const pinned=1+(periodsFirst ? 0 : blockColumns.length);
  return {
    data:{...(options.magnitude === 'thousand' || options.magnitude === 'million' ? {[DIMSWITCH_TABLE]:true} : {}),columns:[
      {id:'label',kind:'rowLabel',label:headOf('label',variant==='by-measure'?'KPI':data.dimension.label),...aligned('label'),...(labelWidth===undefined && !form.card ? {maxTextWidth:labelCap} : {maxWidth:labelCap})},
      ...(periodsFirst ? [...periodTracks,...blockTracks] : [...blockTracks,...periodTracks]),
    // Range and its comparisons form one block between labels and periods.
    ],columnGroups:[{id:'labels',label:tableString(options,'dimswitchLabels'),heading:false,columns:['label']},...(blockColumns.length ? [{id:'block',label:tableString(options,'dimswitchRange'),heading:false,columns:blockColumns}] : [])],rows},
    // No rowExtent: under the default the rules end at the last track.
    options:{...tableDefaults(form,pinned),...tableOptions,
      ...(notes.length ? {[ENGINE_NOTES]:notes} : {}),
      ...(labelWidth!==undefined && !form.card ? {[SOFT_LABEL_CAP]:true} : {}),
      ...{[LABEL_WRAP_FLOOR]:wideChange ? 'wide-changes' as const : true,[STRONG_PARENTS]:true},
      // The object form of stickyLabels without `columns` keeps the compiled default: label, Range, vs prior (and vs plan).
      ...(typeof tableOptions.stickyLabels==='object' && tableOptions.stickyLabels.columns===undefined ? {stickyLabels:{...tableOptions.stickyLabels,columns:pinned}} : {}),
      ...(data.effectLabel ? {inlineVisibility:{effect:false,...tableOptions.inlineVisibility}} : {}),
      expansion:{collapsed:[...collapsed]}},computedCells,depthCollapsed:defaults,levels,maxDepth,warnings,omissions,...(partialNote===undefined ? {} : {partialNote}),
  };
}

/**
 * A by-measure card that keeps every period uses the full form's rows, figures and diagnostics.
 * Only the track widths and the default spacing change. Authored width overrides can add card warnings.
 */
export function wholeDimSwitchCard(options: DimSwitchOptions, full: CompiledDimSwitch, model: ResolveResult):
  { compiled: CompiledDimSwitch; resolved?: ResolveResult } | undefined {
  if ((options.variant ?? 'by-measure') !== 'by-measure' || ENGINE_NOTES in options
    || Object.values(options.columnOverrides ?? {}).some(override => override.width !== undefined)) return undefined;
  const labelCap = cardLabelWidth(options.widths?.label);
  const columns = full.data.columns.map(col => {
    if (col.kind === 'rowLabel') {
      const { maxTextWidth: _text, maxWidth: _cap, ...label } = col;
      return { ...label, maxWidth: labelCap };
    }
    const { width: _fixed, ...content } = col;
    return content;
  });
  const { labelIndent: _indent, cellPadX: _pad, [SOFT_LABEL_CAP]: _soft, ...unchanged } =
    full.options as typeof full.options & { [SOFT_LABEL_CAP]?: true };
  const cardOptions = { ...tableDefaults({ card: true }, full.options.stickyLabels), ...unchanged,
    ...(Object.hasOwn(options, 'labelIndent') ? { labelIndent: options.labelIndent } : {}),
    ...(Object.hasOwn(options, 'cellPadX') ? { cellPadX: options.cellPadX } : {}) };
  for (const text of (full.options as { [ENGINE_NOTES]?: string[] })[ENGINE_NOTES] ?? []) disclosureNote(text);
  const compiled = { ...full, data: { ...full.data, columns }, options: cardOptions };
  // A layout that lifted nonzero figures must replay its formatting count. Its ordinary resolver does that.
  if (model.lifted) return { compiled };
  const resolvedColumns = model.table.columns.map(col => ({ ...col, width: undefined,
    maxWidth: col.kind === 'rowLabel' ? labelCap : undefined, maxTextWidth: undefined }));
  return { compiled, resolved: { ...model, table: { ...model.table, columns: resolvedColumns } } };
}

export interface ProjectedDimSwitchCard {
  columns: CompiledDimSwitch['data']['columns'];
  options: CompiledDimSwitch['options'];
  materialize(): CompiledDimSwitch;
}

/** A width probe needs the narrower card's columns and notes. Build its raw rows and records only for a full layout. */
export function projectDimSwitchCard(data: DimSwitchData, options: DimSwitchOptions, wider: CompiledDimSwitch,
  fromHide: number, hide: number): ProjectedDimSwitchCard | undefined {
  const periods = hostPeriods(data, options);
  if (!(fromHide > 0 && hide > fromHide && hide < periods.length)) return undefined;
  if (!canReusePeriods(data, options, wider, periods)) return undefined;
  const visible = periods.slice(hide);
  const previous = periods.slice(fromHide);
  const references = referencePeriods(data);
  if (previous.some(p => references.has(p.id)) !== visible.some(p => references.has(p.id))) return undefined;
  const range = data.periods.find(p => p.kind === 'range')!;
  const running = runningColumns(data);
  const partials = (shown: DimSwitchPeriod[]) => [...(options.columnVisibility?.range === false ? [] : [range]), ...shown].filter(p => running.has(p.id));
  const previousPartial = partials(previous);
  if (previousPartial.length && options.columnHeads === false) return undefined;
  const partial = partials(visible);
  const strings = { ...localeStrings(options.locale?.language), ...options.strings };
  const partialText = partialPeriodText(partial, options, strings.toDate);
  const star = partialText && disclosuresShown(options) && options.columnHeads !== false ? '*' : '';
  const notes = periodNotes(options, strings, periods.slice(0, hide), star, partialText, false);
  const dropped = new Set(periods.slice(fromHide, hide).map(p => p.id));
  const columns = wider.data.columns.filter(col => !dropped.has(col.id));
  const cardOptions = { ...wider.options, [ENGINE_NOTES]: notes };
  return { columns, options: cardOptions, materialize() {
    const rows = wider.data.rows.map(row => {
      if (!row.cells) return row;
      const cells = emptyIdRecord<TableCell>();
      for (const id of Object.keys(row.cells)) if (!dropped.has(id)) cells[id] = row.cells[id]!;
      // The compiler's row symbols carry the full period figures. The kept cells retain their format symbols.
      return { ...row, cells };
    });
    const computedCells = wider.computedCells.filter(record => !dropped.has(record.colId));
    const deferred = periodRecordPlans.get(wider.computedCells);
    if (deferred) periodRecordPlans.set(computedCells, { ...deferred, periods: deferred.periods.filter(p => !dropped.has(p.id)) });
    return { ...wider, data: { ...wider.data, columns, rows }, options: cardOptions, computedCells };
  } };
}

/** The first row id whose first element is not a variant: it cannot name a row in either variant. */
export function foreignRowId(ids: readonly string[] | undefined): string | undefined {
  return (ids ?? []).find((id) => {
    let parsed: unknown;
    try { parsed = JSON.parse(id); } catch { return true; }
    return !Array.isArray(parsed) || (parsed[0] !== 'by-measure' && parsed[0] !== 'by-member');
  });
}

export function dimSwitchExpansionIdError(key: 'expanded' | 'collapsed', id: string): DimSwitchIdError {
  return new DimSwitchIdError('invalid-data', `options.expansion.${key}`, `dimswitch row id ${id} names no variant first, so it names no row`, `build each id as JSON.stringify([variant, memberId, measureId]) with variant 'by-measure' or 'by-member', or use dimswitchRowId`);
}
