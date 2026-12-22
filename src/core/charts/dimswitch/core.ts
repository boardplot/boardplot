import { a11yDescription } from '../../a11yDescription';
import { ownCardRecords, PLAN_ONLY } from '../../layoutPlan';
import { engineNote, engineNoteMeta } from '../../notes';
import { ENGINE_NOTES } from '../table/tracks';
import { reusePeriodBodyWidths } from '../table/widths';
import type { ChartCore } from '../../registry';
import type { Geometry } from '../../types/scene';
import { CARD_MIN_WIDTH, chartSizing, heightOmitted, isWidthProbe, VERIFY_ADVICE, WIDTH_PROBE } from '../../sizing';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { classFloor, layoutKey, prepareTableExecutor, memoLayout, REGULAR_SPACING, type TableMarks } from '../table/layout';
import { completeDimSwitchProjection, extendPeriodTable, ownCompiledTable, prepareTableData, projectDimSwitchWidthTable, resolvePreparedTable, resolveTable } from '../table/resolve';
import { cardFigures, compileDimSwitch, selectedPeriodRecords, periodCardTail, projectDimSwitchCard, wholeDimSwitchCard, currentDimSwitchOptions, dimSwitchTableWarnings, dimswitchRowId, hostPeriods, PARTIAL_NOTE_OFF, PARTIAL_NOTE_OFF_FRAME, partialNoteWarning, type CardFigures, type DimSwitchPeriodValues, type DimSwitchForm } from './compile';
import type { DimSwitchData, DimSwitchOptions, DimSwitchDerived } from './types';
import { withUnprintedCells } from './claims';
import { minOf } from '../../arrays';
import { defaultMeasurer } from '../../text';
import { isExactExample, parseFormatExample, unitOfSpec, withChartFormats } from '../../formatSpec';
import { checkedTightAdvice } from '../tableFit';
import { hostedLayout } from '../../normalize/innerRefusal';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { tablePaints } from '../table/paintRecipes';

export function resolveDimSwitch(data: DimSwitchData, options: DimSwitchOptions = {}, form: DimSwitchForm = {}) {
  const compiled = compileDimSwitch(data, options, form);
  const resolved = hostedLayout(options, compiled.options, () => resolveTable(compiled.data, compiled.options));
  const rows=new Map(resolved.table.rows.map(row=>[row.id,row]));
  const records=compiled.computedCells.map(record=>({...record,displayed:record.kind === 'calc' ? rows.get(record.rowId)?.cells[record.colId]?.displayed ?? '' : record.displayed}));
  return {...compiled,...resolved,compileWarnings:compiled.warnings,computedCells:[...resolved.computedCells,...records]};
}

type PreparedForm = { resolvedFrom?: 'added-periods' | 'width-probe'; compiled: ReturnType<typeof compileDimSwitch>; resolved: ReturnType<typeof resolveTable>; executor: ReturnType<typeof prepareTableExecutor>; noteMetadata: Map<string, NonNullable<ReturnType<typeof engineNoteMeta>>> };

/** The options a probe sets for itself. The compiled form does not depend on them, so a probe at another size reuses it. */
const PER_PROBE = [TARGET_SIZE, WIDTH_PROBE, REGULAR_SPACING, PLAN_ONLY] as const;
const keptForms = new WeakMap<object, Map<string, PreparedForm>>();
/**
 * The period figures of the cards of one data object and options without the size and the probe settings: the
 * cards of a request and a later layout of the same data at another width read the same lists. The key holds the
 * content version of the data, so changed data reads its figures again. Limit: 16 option sets per data object.
 */
const keptFigures = new WeakMap<object, Map<string, CardFigures>>();
function figuresOf(data: DimSwitchData, key: string): CardFigures {
  let byKey=keptFigures.get(data);
  if (!byKey || byKey.size >= 16) keptFigures.set(data,byKey=new Map());
  let figures=byKey.get(key);
  if (!figures) byKey.set(key,figures=cardFigures());
  return figures;
}

function withoutProbe<T extends object>(value: T): T {
  const copy = { ...value } as Record<PropertyKey, unknown>;
  for (const symbol of PER_PROBE) delete copy[symbol];
  return copy as T;
}

function currentFormOptions(compiled: PreparedForm['compiled']['options'], options: DimSwitchOptions, form: DimSwitchForm, data: DimSwitchData) {
  const current = currentDimSwitchOptions(withoutProbe(compiled), withoutProbe(options), form, data.effectLabel);
  for (const symbol of PER_PROBE) if (symbol in options) {
    (current as Record<symbol, unknown>)[symbol] = (options as Record<symbol, unknown>)[symbol];
  }
  return current;
}

type CardProjection = NonNullable<ReturnType<typeof projectDimSwitchCard>>;
type WiderCard = { hide: number; prepared: PreparedForm };

/**
 * The compiled and resolved table of one form. One measure call lays the card out at many sizes, and each layout
 * compiles every form again, so the prepared forms are kept per data object and per options without the size and
 * the probe settings. A theme named by string always compiles again, as `memoLayout` does.
 * Limit: 64 forms per data object, then the map starts again.
 */
function prepareForm(data: DimSwitchData, options: DimSwitchOptions, form: DimSwitchForm, forms: FoldForms, projectedCard?: CardProjection): PreparedForm {
  const withProbe=(prepared:PreparedForm):PreparedForm=>{
    // Compiled note strings outlive the request-local metadata that gives them their kind.
    for (const [text,meta] of prepared.noteMetadata) {
      engineNote(text,meta.kind,meta.short,meta.values,meta.list);
      const active=engineNoteMeta(text);
      if (active) Object.assign(active,meta);
    }
    const current=currentFormOptions(prepared.compiled.options,options,form,data);
    return {...prepared,compiled:{...prepared.compiled,options:current}};
  };
  const compute=(figures:CardFigures):PreparedForm=>{
    const full = form.card && !form.hide ? forms.prepared.get('false:0') : undefined;
    const wholeCard = full && wholeDimSwitchCard(options, full.compiled, full.resolved);
    const wider = forms.wider;
    const projected = projectedCard ?? (wider && form.card && form.hide !== undefined && form.hide > wider.hide && form.periodValues
      ? projectDimSwitchCard(data, options, wider.prepared.compiled, wider.hide, form.hide)
      : undefined);
    const tail = wider && form.card && form.hide !== undefined && form.hide < wider.hide
      ? periodCardTail(data, options, wider.prepared.compiled, wider.hide, form.hide, figures) : undefined;
    const compiled = wholeCard?.compiled ?? projected?.materialize() ?? compileDimSwitch(data,options,{...form,figures,tail},true);
    // The table is compiled data: a table refusal names a dimswitch option it was handed, or nothing.
    ownCompiledTable(compiled.data);
    const extended = tail && wider && hostedLayout(options, compiled.options, () =>
      extendPeriodTable(compiled.data, wider.prepared.compiled.data, wider.prepared.resolved, compiled.options));
    if (extended && wider) reusePeriodBodyWidths(wider.prepared.resolved.table, extended.table, true);
    const pending = form.card && form.hide !== undefined ? forms.projections?.get(form.hide) : undefined;
    const completed = pending && pending.plan === projected && completeDimSwitchProjection(compiled.data, pending.source, pending.model)
      ? pending.model : undefined;
    const resolved=wholeCard?.resolved ?? extended ?? completed ?? hostedLayout(options,compiled.options,()=>resolvePreparedTable(prepareTableData(compiled.data,compiled.options),compiled.options));
    const noteMetadata:PreparedForm['noteMetadata']=new Map();
    for (const text of (compiled.options as {[ENGINE_NOTES]?: string[]})[ENGINE_NOTES] ?? []) {
      const meta=engineNoteMeta(text);
      if (meta) noteMetadata.set(text,{...meta});
    }
    return {compiled:{...compiled,options:withoutProbe(compiled.options)},resolved,resolvedFrom:completed ? 'width-probe' : extended ? 'added-periods' : undefined,executor:hostedLayout(options,compiled.options,()=>prepareTableExecutor(compiled.data,compiled.options,resolved)),noteMetadata};
  };
  const {size:_size,inlineVisibility:_inlineVisibility,...rest}=withoutProbe(options);
  const base=layoutKey(data,rest);
  // A theme named by string compiles again; its period figures do not depend on the theme.
  if (typeof options.theme === 'string') return withProbe(compute(figuresOf(data,base)));
  const key=`${base}:${form.card === true}:${form.hide ?? 0}`;
  let byKey=keptForms.get(data);
  if (!byKey || byKey.size >= 64) keptForms.set(data,byKey=new Map());
  let prepared=byKey.get(key);
  if (!prepared) {
    prepared=compute(figuresOf(data,base));
    if (prepared.resolvedFrom !== 'width-probe') byKey.set(key,prepared);
  }
  return withProbe(prepared);
}

type ProjectedCard = { source: PreparedForm['resolved']; plan: CardProjection; runOptions: PreparedForm['compiled']['options']; options: DimSwitchOptions; executor: ReturnType<typeof prepareTableExecutor>; model: PreparedForm['resolved'] };
type FoldForms = { prepared: Map<string, PreparedForm>; periodValues: DimSwitchPeriodValues; wider?: WiderCard; projections?: Map<number, ProjectedCard> };

function layoutForm(data: DimSwitchData, options: DimSwitchOptions, form: DimSwitchForm, forms: FoldForms, projected?: CardProjection): Geometry<TableMarks, DimSwitchDerived> {
  const key=`${form.card === true}:${form.hide ?? 0}`;
  let prepared=forms.prepared.get(key);
  if (!prepared) {
    const pending = form.card && form.hide !== undefined ? forms.projections?.get(form.hide) : undefined;
    prepared=prepareForm(data,pending?.options ?? options,{...form,periodValues:forms.periodValues},forms,pending?.plan ?? projected);
    if (pending && pending.model !== prepared.resolved) reusePeriodBodyWidths(pending.model.table, prepared.resolved.table);
    if (form.card && form.hide !== undefined && form.hide > 0 && (!forms.wider || form.hide < forms.wider.hide)) {
      forms.wider = { hide: form.hide, prepared };
    }
    forms.prepared.set(key,prepared);
  }
  // Only size and the internal floor flag change between this request's probes.
  const compiled={...prepared.compiled,options:{...prepared.compiled.options,size:options.size}};
  const resolved=prepared.resolved;
  // The compile is shared across spacing passes and carries the first pass's options: the spacing is this request's.
  // Period selection reads compact-floor slack, so it retains that floor even during ordinary rendering.
  const runOptions={...options,...compiled.options,[PLAN_ONLY]:true,[REGULAR_SPACING]:(options as {[REGULAR_SPACING]?: boolean})[REGULAR_SPACING]} as typeof compiled.options;
  const geometry=hostedLayout(options,runOptions,()=>prepared.resolvedFrom
    ? prepared.executor.runCompiled(runOptions, resolved)
    : prepared.executor.run(runOptions,true,resolved));
  // The frame can reach its automatic height without a second compile.
  if ((options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false
    && typeof compiled.options.size === 'object' && compiled.options.size.height !== undefined
    && compiled.options.size.height !== geometry.size.height) compiled.options={...compiled.options,size:geometry.size};
  // Only measure() sets VERIFY_ADVICE; the geometry it returns must equal the one React draws.
  const {[VERIFY_ADVICE]:_verify,...kept}=compiled.options as typeof compiled.options & {[VERIFY_ADVICE]?:boolean};
  // The note of a partial window with no head may lose its place in a fixed frame's line budget. An open height prints every note.
  const partialNote=compiled.partialNote, offFrame=partialNote!==undefined && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed?.height===true && !heightOmitted(options.size) && !compiled.warnings.some(warning=>warning.code===PARTIAL_NOTE_OFF_FRAME) && geometry.frame?.noteList?.some(note=>note.text===partialNote && !note.inFrame)===true;
  return {...geometry,type:'dimswitch',warnings:[...dimSwitchTableWarnings(geometry.warnings,options),...compiled.warnings,...(offFrame ? [partialNoteWarning(partialNote)] : []),...(options.format ? [{code:'format-unused',severity:'warn' as const,field:['options','format'],message:'DimSwitch measures supply their own formats. Set measures[].format.'}] : [])],derived:{
    ...geometry.derived,compiled:{data:compiled.data,options:kept},omissions:compiled.omissions,
    get computedCells() {
      const originalRows = new Map(resolved.table.rows.map(row => [row.id, row]));
      const drawnRows = new Map(geometry.derived.table.rows.map(row => [row.id, row]));
      const periodRecords = selectedPeriodRecords(compiled.computedCells);
      if (periodRecords && !resolved.computedCells.length) {
        for (const record of periodRecords) record.displayed = drawnRows.get(record.rowId)?.cells[record.colId]?.displayed
          ?? originalRows.get(record.rowId)?.cells[record.colId]?.displayed ?? '';
        ownCardRecords(periodRecords);
        return periodRecords;
      }
      const records = (periodRecords ?? compiled.computedCells).map(record => ({ ...record,
        // A headline and its measure can read the same period. Each selected calculation owns its operands.
        ...((form.hide ?? 0) > 0 && record.kind === 'calc' ? { inputs: record.inputs.map(input => ({ ...input })) } : {}),
        displayed: record.kind === 'calc' ? originalRows.get(record.rowId)?.cells[record.colId]?.displayed ?? '' : record.displayed }));
      const selected = [...resolved.computedCells, ...records].map(record => ({ ...record, displayed: record.kind === 'calc'
        ? drawnRows.get(record.rowId)?.cells[record.colId]?.displayed ?? record.displayed : record.displayed }));
      if ((form.hide ?? 0) > 0 && !resolved.computedCells.length && records.every(record => record.kind === 'calc')) ownCardRecords(selected);
      return selected;
    },
  }};
}

type CardWidth = { size: { width: number }; sizing?: { minWidth: number } };
type CardTrial = CardWidth & { draw: () => Form };

function tryCard(data: DimSwitchData, options: DimSwitchOptions, hide: number, forms: FoldForms): CardTrial {
  const form = { card: true, hide };
  const wider = forms.wider;
  let projection = forms.projections?.get(hide);
  let plan: CardProjection | undefined;
  // A measurement tries the same period counts at several widths. Its prepared forms survive those width changes.
  const measuring = (options as { [VERIFY_ADVICE]?: boolean })[VERIFY_ADVICE];
  if (!measuring && !projection && wider && hide > wider.hide && !forms.prepared.has(`true:${hide}`)) {
    plan = projectDimSwitchCard(data, options, wider.prepared.compiled, wider.hide, hide);
    if (plan) {
      const runOptions = currentFormOptions(plan.options, options, form, data);
      const wideData = wider.prepared.compiled.data;
      const model = projectDimSwitchWidthTable(wideData, wider.prepared.resolved, plan.columns, runOptions);
      if (model) {
        reusePeriodBodyWidths(wider.prepared.resolved.table, model.table);
        // The width pass takes its rows and columns from the resolved model. The raw table supplies the unchanged column groups.
        projection = { source: wider.prepared.resolved, plan, runOptions, model, options, executor: prepareTableExecutor(wideData, runOptions) };
        (forms.projections ??= new Map()).set(hide, projection);
      }
    }
  }
  const draw = () => layoutForm(data, options, form, forms, plan);
  if (projection && !forms.prepared.has(`true:${hide}`)) {
    const runOptions = { ...options, ...projection.runOptions, size: options.size, [PLAN_ONLY]: true,
      [REGULAR_SPACING]: (options as { [REGULAR_SPACING]?: boolean })[REGULAR_SPACING] } as typeof projection.runOptions;
    const { executor, model } = projection;
    const width = hostedLayout(options, runOptions, () => executor.probeWidth(runOptions, model));
    return { ...width, draw };
  }
  const geometry = draw();
  return { size: geometry.size, sizing: geometry.sizing, draw: () => geometry };
}

/**
 * The full table, then the automatic card form below its measured width (no option): value tracks as wide as
 * their content and a 140 px label track. Where that still misses, the card leaves out periods, the first authored
 * first, and says so in a note; Range and its comparisons stay. A table that fits no form refuses with the card's floor.
 * With more than 16 periods the latest periods are tried first, so the work follows the periods drawn.
 * All of this runs with regular spacing. Only where it leaves periods out does the tight table spacing (refuse-less) try
 * to show more of them, one at a time from the regular answer.
 */
function layoutDimSwitch(data: DimSwitchData, options: DimSwitchOptions, forms: FoldForms): Geometry<TableMarks, DimSwitchDerived> {
  const openWidth=(options as TargetSizeOptions)[TARGET_SIZE]?.fixed?.width === false;
  const fits=(geometry: CardWidth) => openWidth || geometry.size.width >= (geometry.sizing?.minWidth ?? 0);
  const periods=hostPeriods(data,options).length;
  const regular={...options,[REGULAR_SPACING]:true} as DimSwitchOptions;
  const card=(hide:number)=>tryCard(data,regular,hide,forms);
  const steps=options.belowMinimum !== 'refuse';
  const latest=steps && !openWidth && periods>PROBE_PERIODS
    ? narrowPeriodBracket(data, regular, periods, card, forms) ?? latestThatFit(card,periods) : undefined;
  // measure()'s width search asks whether the full table draws: where the latest 16, 32 ... periods alone miss, it cannot.
  if (!latest && !openWidth && isWidthProbe('dimswitch',options)) for (let shown=PROBE_PERIODS; shown<periods; shown*=2) {
    const latestOnly=card(periods-shown);
    if (!fixedFits(latestOnly)) return latestOnly.draw();
  }
  let best=latest, first: CardTrial | undefined;
  if (!best) {
    const full=layoutForm(data,regular,{},forms);
    if (!steps || fits(full)) return full;
    first=card(0);
    if (fits(first)) return first.draw();
    best=mostShown(card,periods,{shown:periods,geometry:first});
  }
  if ((options as { [REGULAR_SPACING]?: boolean })[REGULAR_SPACING]) return best.geometry.draw();
  // The full form with tight spacing shows every period. Where the latest periods alone already missed, it cannot fit.
  if (!latest) {
    const full=layoutForm(data,options,{},forms);
    if (fits(full)) return full;
  }
  // shortcut: one tight card per extra period; a bracket search pays off only if tight spacing ever gains many periods.
  // The next period needs about one more period track: where the slack is narrower than the narrowest drawn one, stop
  // without laying it out (a period with narrower figures may then stay out).
  const blocks=new Set(['label','range','pp','pl']);
  let next: Form | undefined;
  for (let shown=fixedFits(best.geometry) ? best.shown+1 : 0; shown<=periods; shown++) {
    const candidate=tryCard(data,options,periods-shown,forms);
    if (!fixedFits(candidate)) {
      if (periods <= PROBE_PERIODS) next=candidate.draw();
      break;
    }
    const geometry=candidate.draw();
    best={shown,geometry:{size:geometry.size,sizing:geometry.sizing,draw:()=>geometry}};
    const track=minOf(geometry.marks.columns.filter(column=>!blocks.has(column.id)).map(column=>column.w));
    if (Number.isFinite(track) && geometry.size.width-(geometry.sizing?.minWidth ?? 0)<track) break;
  }
  // The check lays out one more card. Past PROBE_PERIODS that layout is the cost of the whole request, and such a
  // table already shows only its latest periods, so its advice stays unchecked.
  const drawn=checkedCardAdvice(best.geometry.draw(),best.shown<periods && periods<=PROBE_PERIODS ? (size) => next?.warnings.some(warning=>warning.code==='table-tight-spacing') ? next : layoutForm(data,{...options,size,
    [TARGET_SIZE]:{sizePx:{width:size.width,height:size.height ?? Math.round(size.width*9/16)},fixed:{width:true,height:size.height!==undefined}}} as DimSwitchOptions,{card:true,hide:periods-best.shown-1},forms) : undefined);
  if (best.shown===periods) return drawn;
  // The width of the full card at regular spacing. Where that frame takes larger text, the tight spacing makes up for it.
  const width=first?.sizing && Math.ceil(first.sizing.minWidth);
  drawn.warnings.push({code:'dimswitch-periods-omitted',severity:'info',field:['options','size'],
    message:`The table is too narrow for every period, so it leaves out ${periods-best.shown} of ${periods}: ${hostPeriods(data,options).slice(0,periods-best.shown).map(period=>period.label).join(', ')}.`,
    suggest:`Give the table ${width===undefined ? 'more' : `${width} px of`} width to show every period.`});
  return drawn;
}

type AdvisedSize = { width: number; height?: number };

/**
 * The 'table-tight-spacing' advice names the size that keeps compact spacing for the card the table measured. At
 * that width the card can take one more period in tight spacing, and that card misses compact spacing again. So
 * the card with one more period is checked once at the advised width: where it fits, its own advice is the size
 * that keeps compact spacing. `nextCard` gives that card: the one the period search already laid out where it
 * carries an advice, else a layout at the advised size.
 */
function checkedCardAdvice(geometry: Form, nextCard?: (size: AdvisedSize) => Form): Form {
  return checkedTightAdvice(geometry, nextCard && ((size) => {
    const next=nextCard(size);
    return size.width<(next.sizing?.minWidth ?? Infinity) ? undefined : next;
  }));
}

const fixedFits=(geometry: CardWidth) => geometry.size.width >= (geometry.sizing?.minWidth ?? 0);

/** From this many periods on, the card is first tried with the latest periods alone. */
const PROBE_PERIODS = 16;

type Form = Geometry<TableMarks, DimSwitchDerived>;

/** Search between the two measured counts. Dense headings can narrow the table when a column is added.
 * Keep the interpolation, bisection and stopping decisions in their original order. */
function mostShown(card: (hide: number) => CardTrial, periods: number, missed: { shown: number; geometry: CardTrial }, fitted?: { shown: number; geometry: CardTrial }): { shown: number; geometry: CardTrial } {
  const width=missed.geometry.size.width;
  const floor=(geometry: CardWidth) => geometry.sizing?.minWidth;
  let lo=fitted, hi=missed, beyond: { shown: number; geometry: CardTrial } | undefined, bisect=false;
  while (hi.shown-(lo?.shown ?? -1)>1) {
    const from=lo?.shown ?? 0, low=lo ? floor(lo.geometry) : undefined, high=floor(hi.geometry), far=beyond ? floor(beyond.geometry) : undefined;
    let guess=(from+hi.shown)>>1, guessed=false;
    if (bisect) { /* the last guess left more than half of the bracket: halve it */ }
    else if (low!==undefined && high!==undefined && high>low) {guess=from+Math.floor((width-low)*(hi.shown-from)/(high-low)); guessed=true;}
    // No fit seen yet: one period less first (the usual card), then on along the slope of the two misses.
    else if (!lo && !beyond) guess=hi.shown-1;
    else if (!lo && high!==undefined && far!==undefined && far>high) {guess=hi.shown-Math.ceil((high-width)*(beyond!.shown-hi.shown)/(far-high)); guessed=true;}
    guess=Math.min(hi.shown-1,Math.max(lo ? from+1 : 0,guess));
    const before=hi.shown-from, geometry=card(periods-guess);
    if (fixedFits(geometry)) lo={shown:guess,geometry}; else {beyond=hi; hi={shown:guess,geometry};}
    bisect=guessed && hi.shown-(lo?.shown ?? 0)>before/2;
  }
  return lo ?? {shown:0,geometry:card(periods)};
}

/** Below the dense-head threshold, a period-only card with fixed row formats adds
 * independent value tracks. The five-period miss also excludes the original
 * sixteen-period opening. Other cards retain the ordinary search. */
function narrowPeriodBracket(data: DimSwitchData, options: DimSwitchOptions, periods: number,
  card: (hide: number) => CardTrial, forms: FoldForms): ReturnType<typeof mostShown> | undefined {
  const size = options.size;
  if (forms.wider || typeof size !== 'object' || size.width === undefined || size.width >= 480 ||
    (size.height !== undefined && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height !== false) ||
    (options.measure !== undefined && options.measure !== defaultMeasurer) || (options as { [VERIFY_ADVICE]?: boolean })[VERIFY_ADVICE] ||
    options.columnVisibility?.range !== false || options.columnVisibility?.pp !== false ||
    (data.periods.some(p => p.kind === 'plan') && options.columnVisibility.pl !== false) ||
    options.columnHeads === false || options.notes?.show?.length !== 0 || options.footnotes ||
    options.magnitude || options.encodings || options.highlight || options.sort || options.format || options.unit ||
    options.inlineVisibility?.change !== false || options.rowVisibility || options.columnOverrides ||
    options.bars === false || data.dimension.sums || data.periods.some(p => p.partial) ||
    data.measures.some(m => m.drivers || m.partOf || m.result || m.sign !== undefined || m.judge?.family === 'effect')) return;
  // The latest period keeps the same inline rows across every nonempty card.
  const eligible = hostPeriods(data, options);
  // An earlier period with a reserved or repeated id can make the original opening refuse.
  if (new Set(data.periods.map(p => p.id)).size !== data.periods.length
    || eligible.some(p => p.id === 'label' || p.id === 'range' || p.id === 'pp' || p.id === 'pl')) return;
  const last = eligible.at(-1)!;
  if (!data.facts.some(f => f.periodId === last.id && f.ref)) return;
  const shown = 5;
  const first = card(periods - shown);
  if (fixedFits(first)) return;
  const { compiled, resolved } = forms.prepared.get(`true:${periods - shown}`)!;
  if (resolved.lifted || resolved.warnings.length || resolved.table.footnotes.length ||
    compiled.warnings.some(w => w.code !== 'dimswitch-measure-omitted')) return;
  const omitted = new Set(compiled.omissions.map(o => o.labelId));
  if (!withChartFormats(compiled.options, () => data.measures.every(m => {
    if (omitted.has('measure:' + m.id)) return true;
    if (!m.format || m.scale === 'money' || m.scale === 'perUnit' || !isExactExample(m.format)) return false;
    const spec = parseFormatExample(m.format, true);
    return spec.magnitude === 'none' && unitOfSpec(spec) === null;
  }))) return;
  const selected = mostShown(card, periods, { shown, geometry: first });
  // A successful projection verifies the retained periods' cells and rows use independent formats.
  if (forms.projections?.has(periods - selected.shown)) return selected;
}

/** Probe recent periods in doubling groups. The first miss supplies the search bracket. */
function latestThatFit(card: (hide: number) => CardTrial, periods: number): { shown: number; geometry: CardTrial } | undefined {
  let fitted: { shown: number; geometry: CardTrial } | undefined;
  for (let shown=PROBE_PERIODS; shown<periods; shown*=2) {
    const geometry=card(periods-shown);
    if (!fixedFits(geometry)) return mostShown(card,periods,{shown,geometry},fitted);
    fitted={shown,geometry};
  }
  return undefined;
}

const missesFixedHeight=(options: DimSwitchOptions, geometry: Form) => (options as TargetSizeOptions)[TARGET_SIZE]?.fixed?.height === true && !heightOmitted(options.size)
  && geometry.sizing !== undefined && geometry.size.height < geometry.sizing.minHeight;

/**
 * On a fixed height, a table that misses it draws one fold shallower, down to depth 1 and then, by member, with the
 * Total folded too, instead of refusing. The first fold that fits draws and its warning names the depth. Where none
 * fits, the most folded table answers, so the refusal names the least height the table can draw at. An open height
 * grows to its rows and never folds.
 */
function foldToFit(data: DimSwitchData, options: DimSwitchOptions, formsOf: (fold: string) => FoldForms): Geometry<TableMarks, DimSwitchDerived> {
  const first=layoutDimSwitch(data,options,formsOf(''));
  const missesHeight=(geometry: Form) => missesFixedHeight(options,geometry);
  // A table that misses the width refuses on width, and its floor names the authored depth.
  if (options.belowMinimum === 'refuse' || first.refused || !fixedFits(first) || !missesHeight(first)) return first;
  const depth=options.depth ?? 1, byMember=options.variant === 'by-member';
  const total=dimswitchRowId('by-member',data.dimension.total.id);
  const folds: { depth: number; total: boolean }[]=[];
  for (let d=depth-1; d>=1; d--) folds.push({depth:d,total:false});
  // A hidden Total has no block to fold.
  if (byMember && options.rowVisibility?.[data.dimension.total.id]!==false && !options.expansion?.collapsed?.includes(total)) folds.push({depth:Math.min(depth,1),total:true});
  let last=first;
  for (const fold of folds) {
    const collapsed=fold.total ? [...(options.expansion?.collapsed ?? []),total] : options.expansion?.collapsed;
    const step={...options,depth:fold.depth,...(collapsed ? {expansion:{...options.expansion,collapsed}} : {})};
    const drawn=layoutDimSwitch(data,step,formsOf(`${fold.depth}:${fold.total}`));
    if (!drawn.refused && !missesHeight(drawn)) {
      const size=`${Math.round(first.size.width)} × ${Math.round(first.size.height)} px`;
      drawn.warnings.push({code:'dimswitch-depth-folded',severity:'warn',field:['options','depth'],
        message:`Depth ${depth} needs more height than the ${size} given, so the table draws depth ${fold.depth}${fold.total ? ' with the Total folded' : ''}.`,
        suggest:`Give the table at least ${Math.ceil(first.sizing!.minHeight)} px of height for depth ${depth}, or set options.depth to ${fold.depth}${fold.total ? ' and add the Total row to options.expansion.collapsed' : ''}.`,
        // The Total stays open at depth 1: the fix that reproduces the drawn table folds it as well.
        fix:[{op:'add',path:'/options/depth',value:fold.depth},...(fold.total ? [{op:'replace' as const,path:'/options/expansion/collapsed',value:collapsed}] : [])]});
      return drawn;
    }
    last=drawn;
  }
  return last;
}

/** The folds of a drawn table. A sizing probe has no drawn rows to count, and this list holds there too. */
const foldedRows=(geometry: Form) => geometry.derived.compiled.options.expansion?.collapsed?.length ?? 0;

/** The registered layout: select a form and use its content height at the requested width. */
function layoutDimSwitchCard(data: DimSwitchData, options: DimSwitchOptions = {}): Geometry<TableMarks, DimSwitchDerived> {
  return memoLayout(data, options, () => {
    const folded=new Map<string,FoldForms>();
    const formsOf=(fold:string)=>{let forms=folded.get(fold); if (!forms) folded.set(fold,forms={prepared:new Map(),periodValues:new Map()}); return forms;};
    const layout=(input:DimSwitchData,step:DimSwitchOptions)=>{
      const drawn=foldToFit(input,step,formsOf);
      if (step.columnHeads!==false) return drawn;
      // With no head, a partial window's note may print in the frame, but it never costs the table its draw or a row: first it leaves the frame and warns.
      const misses=drawn.refused || missesFixedHeight(step,drawn);
      if (!misses && !drawn.warnings.some(warning=>warning.code==='dimswitch-depth-folded')) return drawn;
      const noteOff=foldToFit(input,{...step,[PARTIAL_NOTE_OFF]:true} as DimSwitchOptions,fold=>formsOf(`off:${fold}`));
      if (misses) return noteOff;
      return !noteOff.refused && !missesFixedHeight(step,noteOff) && foldedRows(noteOff)<foldedRows(drawn) ? noteOff : drawn;
    };
    const selected = classFloor(layout,data,options,layout(data,options));
    // Only the selected form needs its cell records. Store ordinary data in the completed layout.
    selected.derived = { ...selected.derived };
    if (!selected.refused) selected.a11y = a11yDescription(options, ['Dimension switch table', 'Dimensionstabelle'], selected.a11y.counts);
    return selected;
  });
}

export const dimswitchCore: ChartCore<DimSwitchData,DimSwitchOptions,TableMarks,DimSwitchDerived> = {
 type:'dimswitch',title:'Dimension switch table',summary:'A KPI table: measures by one hierarchical dimension by period, switchable between KPI rows over members and member rows over KPIs. The host supplies additive sums per member and period; Boardplot derives ratios, changes and judgement',aliases:['dim-switch-table','dim-switch'],sizing:{...chartSizing('table'),minWidth:CARD_MIN_WIDTH},defaults:{variant:'by-measure',depth:1,splits:false},annotationKinds:[],
 retired: retiredSettings,
 layout:withPaints(tablePaints,(data,options)=>withUnprintedCells(layoutDimSwitchCard(data,options))),
};
