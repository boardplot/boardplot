'use client';
import type { OptionsInput } from '../core/types/optionInput';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type { LintWarning } from '../core/types/scene';
import { compileDimSwitch, dimSwitchExpansionIdError, DimSwitchIdError, dimswitchRowId, dimSwitchTableWarnings, foreignRowId, hiddenTotalFoldWarnings, LABELS_ONLY, PARTIAL_NOTE_OFF_FRAME, partialNoteWarning } from '../core/charts/dimswitch/compile';
import { checkDimSwitchData } from '../core/charts/dimswitch/dataChecks';
import { atPath } from '../core/diagnostics/describe';
import { layoutRefusal } from '../core/emptyData';
import { copyPlannedValue } from '../core/layoutPlan';
import { engineNoteMeta, withEngineNotes } from '../core/notes';
import { DEFAULT_TARGET, resolveTargetSize } from '../core/target';
import { resolveTheme } from '../core/theme';
import { ENGINE_NOTES } from '../core/charts/table/tracks';
import { ownCompiledTable } from '../core/charts/table/resolve';
import { ENGINE_NOTE_KINDS } from './tablePresentation';
import type { DimSwitchData, DimSwitchOptions, DimSwitchVariant } from '../core/charts/dimswitch/types';
import type { OptionKeyCheck } from '../core/schema/unknownKeys';
import type { RowsProps } from './rowsInput';
import { TableChart, type TableChartProps } from './charts/table';
import { TableFloorRequestContext } from './TableChart';
import { BoardplotThemeContext, isStandardThemeProvider } from './themeContext';
import { isCachedTextMeasurer } from '../core/text';
import { linkedBinding, rebindable } from './linkedBinding';
import { DeferredCoreError, type DeferredName } from '../core/deferred';
import { useDeferredModule } from './deferredCore';
import { optionRefusals } from '../core/schema/refusals';
import { normalizeOptionShapes } from '../core/normalize/optionShapes';
import { retireChartSettings } from '../core/retired';
import { LayoutRefusal, LoadingPlaceholder, SizePlaceholder, type RefusalProps } from './SizePlaceholder';
import { useChartFrame, useCard } from './RefusalBoundary';
import { freezeValue, useStableValue } from './useStableValue';
import { useRowsGate } from './rowsGate';
import type { ContainerSizeOptions } from './useContainerSize';

export interface DimSwitchView { variant: DimSwitchVariant; depth: number; splits: boolean; collapsed: string[] }
export type DimSwitchViewReason = 'variant' | 'depth' | 'splits' | 'collapsed';
export type DimSwitchChartProps = Omit<TableChartProps, 'data' | 'rows' | 'columns' | 'onRowsReading' | 'collapsed' | 'defaultCollapsed' | 'onCollapsedChange' | 'onExpansionChange' | 'expansion' | 'variant' | 'prepared'> & OptionsInput<Omit<DimSwitchOptions, 'size'>> & {
 data: DimSwitchData;
 variant?: DimSwitchVariant;
 defaultVariant?: DimSwitchVariant;
 depth?: number;
 defaultDepth?: number;
 splits?: boolean;
 defaultSplits?: boolean;
 /** Controlled folds. Set back to undefined, the folds return to what the depth and `expansion` say. */
 collapsed?: string[];
 defaultCollapsed?: string[];
 /** One callback for all view changes. A variant, depth or `expansion` change resets manual folds; 'collapsed' is a reader's fold. */
 onViewChange?: (next: DimSwitchView, reason: DimSwitchViewReason) => void;
};

interface FoldState {
 variant: DimSwitchVariant;
 depth: number;
 expansion: string;
 /** The folds to begin with, when the host gave them. Without it the depth decides. */
 start?: readonly string[];
 /** The rows the reader folded (true) or opened (false). Absent until a valid table was drawn. */
 folds?: Readonly<Record<string, boolean>>;
 /** The list `onViewChange` got last, and the host's own list at that moment. */
 sent?: { list: readonly string[]; own?: readonly string[] };
}
const sameIds = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
 if (a === undefined || b === undefined || a.length !== b.length) return false;
 const ids = new Set(b);
 return a.every(id => ids.has(id));
};

function DimSwitchRefusal({ failure, data, options, size, fallbackSize, onRefused, renderRefused }: RefusalProps & Pick<ContainerSizeOptions, 'size' | 'fallbackSize'> & {
 failure: DimSwitchIdError | string;
 data: DimSwitchData;
 options: DimSwitchOptions;
}): ReactElement {
 const settings = useContext(BoardplotThemeContext);
 const target = options.target ?? settings?.target ?? DEFAULT_TARGET;
 const { width, height } = resolveTargetSize(target, size === 'container' ? fallbackSize : size).sizePx;
 const title = options.title || '';
 const result = useMemo(() => {
  const error = typeof failure === 'string' ? dimSwitchExpansionIdError('collapsed', failure) : failure;
  const refusal = layoutRefusal('dimswitch', title, { width, height }, error);
  const issues: LintWarning[] = [];
  // The CLI reports data findings before layout findings. These checks run only after a lookup fails.
  checkDimSwitchData(data, (path, message) => {
   const field = ['data', ...path];
   issues.push({ code: 'invalid-data', severity: 'error', field, message: atPath({ displayPath: field.join('.') }, message) });
  });
  const warning = refusal.warnings[0]!;
  return { ...refusal, warnings: issues.length ? issues : [{ ...warning, message: atPath({ path: error.path }, error.message) }] };
 }, [data, failure, title, width, height]);
 const themeRef = options.theme ?? settings?.theme;
 let theme: ReturnType<typeof resolveTheme> | undefined;
 let deferred: DeferredName | undefined;
 try {
  theme = resolveTheme(themeRef);
 } catch (error) {
  if (!(error instanceof DeferredCoreError)) throw error;
  deferred = error.module;
 }
 const themeFailure = useDeferredModule(deferred);
 const frameOptions = { ...options, target };
 if (theme === undefined) return <LoadingPlaceholder size={result.size} options={frameOptions} theme={themeRef} failure={themeFailure} />;
 return <SizePlaceholder result={result} options={frameOptions} theme={theme} onRefused={onRefused} renderRefused={renderRefused} />;
}

export function createDimSwitchChart(checkKeys?: OptionKeyCheck, linked?: readonly DeferredName[]) {
 // The table it draws counts the same fetched modules as this component's own entry.
 const Table = linked === undefined ? TableChart : linkedBinding(TableChart, linked);
 type NormalizedProps = Omit<DimSwitchChartProps, 'size' | 'fallbackSize'> & ContainerSizeOptions;
 function GatedDimSwitch(props: NormalizedProps): ReactElement {
  // Rows answer before the compile: a dimswitch has no data while the rows chunk loads or after it refuses them.
  // A frozen table snapshot cannot match a table compiled from the variant, depth and splits, so a `prepared` prop from untyped code is dropped and the chart draws from data.
  const {rows,columns,onRowsReading,prepared:_prepared,...chart}=props as NormalizedProps & RowsProps & {prepared?:unknown};
  const gate=useRowsGate({type:'dimswitch',data:chart.data},{rows,columns,onRowsReading},chart);
  return gate.element ?? <DrawnDimSwitch {...chart} data={gate.data!}/>;
 }
 function DimSwitchChart(props: DimSwitchChartProps): ReactElement {
  return useChartFrame(props, GatedDimSwitch);
 }
 function DrawnDimSwitch(props: NormalizedProps): ReactElement {
  return useCard(drawDimSwitch, props, 'dimswitch');
 }
 function drawDimSwitch(props: NormalizedProps): ReactElement {
  const {data,variant:controlledVariant,defaultVariant='by-measure',depth:controlledDepth,defaultDepth=1,splits:controlledSplits,defaultSplits=false,collapsed:controlledCollapsed,defaultCollapsed,onViewChange,inlineVisibility,defaultInlineVisibility,onInlineVisibilityChange,size,fit,fallbackSize,measureWidths,hover,onWarnings,onRefused,renderRefused,scope,fontMetrics,styleNonce,idPrefix,handleRef,onContentWidth,onScrollChange,fillHeight,rowLabelLead,portalContainer,onRowSelect,isRowSelectable,cellSelection,onCellSelectionChange,toolbar=false,interactions,defaultColumnVisibility,onColumnVisibilityChange,sortable,defaultSort,onSortChange,rootsHidden,onEmpty,onFormatsFit,exporter,...options}=props;
  const refusals=optionRefusals({...options,variant:controlledVariant,depth:controlledDepth,splits:controlledSplits},'dimswitch',checkKeys);
  const [initial] = useState(()=>({variant:defaultVariant,depth:defaultDepth,splits:defaultSplits}));
  const variant=controlledVariant ?? initial.variant, depth=controlledDepth ?? initial.depth, splits=controlledSplits ?? initial.splits;
  const stableData=useStableValue(data);
  // Resolved before the compile, so a default does what the prop does. The controlled prop wins.
  const [initialColumns]=useState(defaultColumnVisibility);
  const authoredOptions=useStableValue(options.columnVisibility===undefined && initialColumns!==undefined ? {...options,columnVisibility:initialColumns} : options);
  // A retired setting is compiled as its successor (or dropped) and reported with the compile warnings.
  const retired=useMemo(()=>{const shaped=normalizeOptionShapes('dimswitch',{options:authoredOptions});const retired=retireChartSettings('dimswitch',{options:shaped.chart.options as DimSwitchOptions});return {...retired,warnings:[...shaped.warnings,...retired.warnings]};},[authoredOptions]);
  const stableOptions=retired.chart.options;
  // The built-in width check reads the source snapshot. An export or host resolver can retain its own copy.
  const provider=useContext(BoardplotThemeContext);
  const separateFloor=useRef(false);
  const hostResolver=!isStandardThemeProvider(provider);
  if (exporter || hostResolver) separateFloor.current=true;
  const floorInline=useStableValue(inlineVisibility);
  // Ordinary folds select rows. Folding the by-member Total can also replace its headline.
  const {expansion, ...valueOptions}=stableOptions;
  const totalId=stableData?.dimension?.total?.id;
  const observesCompile=useRef(false);
  const rowOrHandle=rowLabelLead || isRowSelectable || onRowSelect || handleRef;
  if (exporter || hostResolver || linked!==undefined && rowOrHandle
      || typeof fontMetrics==='function' && !isCachedTextMeasurer(fontMetrics)
      || typeof stableOptions.measure==='function' && !isCachedTextMeasurer(stableOptions.measure)) observesCompile.current=true;
  const hostWarnings=useRef(false);
  if (provider || rowOrHandle || exporter || typeof fontMetrics==='function' || typeof stableOptions.measure==='function') hostWarnings.current=true;
  const ordinaryFolds=!observesCompile.current && totalId!==undefined && stableOptions.rowVisibility?.[totalId]!==false
    && (expansion?.collapsed===undefined || Array.isArray(expansion.collapsed) && foreignRowId(expansion.collapsed)===undefined)
    && (expansion?.expanded===undefined || Array.isArray(expansion.expanded) && foreignRowId(expansion.expanded)===undefined)
    && !(variant==='by-member' && expansion?.collapsed?.includes(dimswitchRowId(variant,totalId)));
  const foldOptions=useStableValue(ordinaryFolds || expansion===undefined ? valueOptions : undefined);
  const compileOptions=foldOptions ?? stableOptions;
  // The grid reads values, not the computed-cell records the static audit trail carries.
  // The compile gives its notes their kinds (a disclosure, its short form); the table frame reads them as records.
  // The compile reads the formats as the SVG path does; its options carry which formats the author wrote to the table it draws.
  const values=useMemo(()=>{
    try {
      return withEngineNotes(()=>{
        const selectionParents=cellSelection ? new Map<string,string>() : undefined;
        const result=compileDimSwitch(stableData,{...compileOptions,variant,depth:1,splits},{records:false,selectionParents});freezeValue(result.data);
        // A hidden Total contributes additional figure arrays on symbol properties outside the frozen cells.
        if (compileOptions.rowVisibility?.[stableData.dimension.total.id]!==false) ownCompiledTable(result.data);
        const notes=(result.options as {[ENGINE_NOTES]?:string[]})[ENGINE_NOTES] ?? [];
        const kinds=new Map(notes.flatMap(note=>{const meta=engineNoteMeta(note); return meta ? [[note,meta] as const] : [];}));
        return {...result,selectionParents,options:kinds.size ? {...result.options,[ENGINE_NOTE_KINDS]:kinds} : result.options};
      },true);
    } catch(error) {
      if(error instanceof DimSwitchIdError) return error;
      throw error;
    }
  },[stableData,compileOptions,variant,splits,cellSelection]);
  const compilation=useMemo(()=>{
    if (!ordinaryFolds || !expansion || values instanceof DimSwitchIdError) return values;
    const folded=new Set(values.depthCollapsed);
    for (const id of expansion.expanded ?? []) folded.delete(id);
    for (const id of expansion.collapsed ?? []) folded.add(id);
    return {...values,options:{...values.options,expansion:{collapsed:[...folded]}}};
  },[values,ordinaryFolds,expansion]);
  const failedCompile=compilation instanceof DimSwitchIdError;
  const compiled=failedCompile ? undefined : compilation;
  // Warning objects handed to the host stay editable until the next authored compile.
  // An ordinary fold can keep the cells while giving that view fresh warning objects.
  const warningOptions=hostWarnings.current && expansion!==undefined ? stableOptions : compileOptions;
  const warningRecords=useMemo(()=>compiled?.warnings.length ? copyPlannedValue(compiled.warnings) : compiled?.warnings,
    [stableData,warningOptions,variant,splits,failedCompile]);

  const foreign=failedCompile ? undefined : foreignRowId(controlledCollapsed) ?? foreignRowId(defaultCollapsed);
  const refused=failedCompile || foreign!==undefined;
  // Depth only selects folds. Keep the compiled values and table widths.
  const depthDefaults=useMemo(()=>{
    if(!compiled) return [];
    const ids=new Set(Object.keys(compiled.levels).filter(id=>compiled.levels[id]!>depth));
    for(const id of stableOptions.expansion?.expanded ?? []) ids.delete(id);
    // A hidden Total's rows left the table, so a fold of one names nothing.
    const drawn=stableOptions.rowVisibility?.[stableData.dimension.total.id]===false ? new Set(compiled.data.rows.map(row=>row.id)) : undefined;
    for(const id of stableOptions.expansion?.collapsed ?? []) if(!drawn || drawn.has(id)) ids.add(id);
    return [...ids];
  },[compiled,depth,stableOptions.expansion]);
  const expansionKey=JSON.stringify(stableOptions.expansion ?? null);
  const maxDepth=compiled?.maxDepth;
  // The folds begin at a list of the host, or at the depth. The reader's own folds stay on top of that start,
  // so they outlive a filter, and a row that comes back or appears later folds as the start says.
  const [manual,setManual]=useState<FoldState>(()=>({variant,depth,expansion:expansionKey,start:defaultCollapsed,folds:refused || depth>maxDepth! ? undefined : {}}));
  // A filter can remove levels: the selected depth stays. A new depth still goes through the compiler's normal validation.
  const shownDepth=maxDepth!==undefined && depth===manual.depth && manual.folds ? Math.min(depth,maxDepth) : depth;
  if(maxDepth!==undefined && (!Number.isInteger(depth) || depth<1 || shownDepth>maxDepth)) {
   withEngineNotes(()=>compileDimSwitch(stableData,{...compileOptions,variant,depth,splits},{records:false}),true);
   throw new Error(`dimswitch depth must be between 1 and ${maxDepth}`);
  }
  const floor=useMemo(()=>({type:'dimswitch',data:stableData,options:{...stableOptions,variant,depth:shownDepth,splits,inlineVisibility:floorInline}}),
    [stableData,stableOptions,variant,shownDepth,splits,floorInline]);
  const floorRequest=useStableValue(separateFloor.current ? floor : undefined) ?? floor;
  // A host that let go of the folds (it pressed the depth already shown) gets the depth's folds back.
  const held=controlledCollapsed!==undefined;
  const [wasHeld,setWasHeld]=useState(held);
  if(wasHeld!==held){setWasHeld(held); if(!held) setManual({variant,depth,expansion:expansionKey,folds:{}});}
  // A host that passes back the list it got shares the folds of this table. Any other list is its own and is drawn as it is.
  const {sent}=manual;
  const own=sent && (controlledCollapsed===sent.list || sameIds(controlledCollapsed,sent.list) && !sameIds(controlledCollapsed,sent.own)) ? undefined : controlledCollapsed;
  const changed=manual.variant!==variant || manual.depth!==depth || manual.expansion!==expansionKey;
  const start=manual.folds ? manual.start : defaultCollapsed;
  const kept=useMemo(()=>{
    const ids=new Set(start ?? depthDefaults);
    for(const [id,folded] of Object.entries(manual.folds ?? {})) if(folded) ids.add(id); else ids.delete(id);
    return [...ids];
  },[start,depthDefaults,manual.folds]);
  const collapsed=changed ? depthDefaults : own ?? kept;
  const previous=useRef({variant,depth,splits});
  const callback=useRef(onViewChange); callback.current=onViewChange;
  useEffect(()=>{
    if(refused) return;
    const before=previous.current;
    const reason=before.variant!==variant ? 'variant' : before.depth!==depth ? 'depth' : before.splits!==splits ? 'splits' : undefined;
    previous.current={variant,depth,splits};
    if(changed || !manual.folds || reason) setManual({variant,depth,expansion:expansionKey,...(changed ? {folds:{}} : {start,folds:manual.folds ?? {}}),
      sent:reason && collapsed!==own ? {list:collapsed,own} : undefined});
    if(reason) callback.current?.({variant,depth,splits,collapsed},reason);
  },[variant,depth,splits,changed,collapsed,expansionKey,refused,manual.folds]);
  const toggle=(next:string[])=>{
    const folds=Object.fromEntries([...collapsed.map(id=>[id,false] as const),...next.map(id=>[id,true] as const)]);
    setManual({variant,depth,expansion:expansionKey,...(own ? {start:own,folds} : {start,folds:{...manual.folds,...folds}}),sent:{list:next,own}});
    callback.current?.({variant,depth,splits,collapsed:next},'collapsed');
  };
  // The host's onWarnings gets the compile warnings first, then the table's, once per distinct set (as TableChart does).
  const [tableWarnings,setTableWarnings]=useState<LintWarning[]>();
  const [printed,setPrinted]=useState<readonly string[]>();
  const readPrinted=useCallback((next:readonly string[])=>setPrinted(before=>before!==undefined && before.join('\n')===next.join('\n') ? before : next),[]);
  const compiledOptions=compiled?.options;
  const tableRequest=useMemo(()=>compiledOptions && {request:floorRequest,options:compiledOptions,selectionParents:compiled?.selectionParents,printed:readPrinted},[floorRequest,compiledOptions,compiled?.selectionParents,readPrinted]);
  const readTable=useCallback((next:LintWarning[])=>setTableWarnings(before=>before!==undefined && JSON.stringify(before)===JSON.stringify(next) ? before : next),[]);
  const warningsCallback=useRef(onWarnings); warningsCallback.current=onWarnings;
  const reported=useRef<string|undefined>(undefined);
  const wantsWarnings=onWarnings!==undefined;
  useEffect(()=>{
    if(refused){
      // The table remounts after a refusal and supplies its own warnings and printed notes.
      setTableWarnings(undefined);
      setPrinted(undefined);
      reported.current=undefined;
      return;
    }
    // A partial note waits for the footer's decision, so the host hears one set, not a set without its warning first.
    if(!compiled || !warningRecords || !wantsWarnings || tableWarnings===undefined || (compiled.partialNote!==undefined && printed===undefined)) return;
    // The footer's final decision: a partial note it did not print (behind the info button, or past the line budget) has no place on the chart.
    const inPanel=compiled.partialNote!==undefined && printed!==undefined && !printed.includes(compiled.partialNote) && !warningRecords.some(warning=>warning.code===PARTIAL_NOTE_OFF_FRAME);
    // The compile runs at depth 1 and depth only selects folds, so a hidden Total's blank table is judged on the folds on screen.
    const totalId=stableData.dimension.total.id, totalGone=stableOptions.rowVisibility?.[totalId]===false && compiled.data.columns.length>1;
    const compileWarnings=warningRecords.filter(warning=>warning.code!==LABELS_ONLY || warning.field?.[1]!=='rowVisibility');
    const all=[...retired.warnings,...compileWarnings,...(totalGone ? hiddenTotalFoldWarnings(compiled.data.rows,collapsed,totalId) : []),...(inPanel ? [partialNoteWarning(compiled.partialNote!)] : []),...dimSwitchTableWarnings(tableWarnings,stableOptions.columnOverrides)];
    const key=JSON.stringify(all);
    if(reported.current===key) return;
    reported.current=key;
    warningsCallback.current?.(all);
  },[wantsWarnings,retired.warnings,compiled,warningRecords,stableOptions,stableData,collapsed,tableWarnings,printed,refused]);
  if(failedCompile || foreign!==undefined) return <DimSwitchRefusal failure={failedCompile ? compilation : foreign!} data={stableData} options={stableOptions} size={size} fallbackSize={fallbackSize} onRefused={onRefused} renderRefused={renderRefused} />;
  if(refusals.length) return <LayoutRefusal refusals={refusals} theme={options.theme} options={{...options,size:size==='container'?fallbackSize:size}}/>;
  return <TableFloorRequestContext.Provider value={tableRequest}><Table {...compilation.options} exporter={exporter} data={compilation.data} collapsed={collapsed} onCollapsedChange={toggle}
   onColumnVisibilityChange={onColumnVisibilityChange} sortable={sortable} defaultSort={defaultSort} onSortChange={onSortChange} rootsHidden={rootsHidden}
   inlineVisibility={inlineVisibility} defaultInlineVisibility={defaultInlineVisibility} onInlineVisibilityChange={onInlineVisibilityChange}
   size={size} fit={fit} fallbackSize={fallbackSize} measureWidths={measureWidths} hover={hover} onWarnings={wantsWarnings ? readTable : undefined} onRefused={onRefused} renderRefused={renderRefused}
   scope={scope} fontMetrics={fontMetrics} styleNonce={styleNonce} idPrefix={idPrefix} handleRef={handleRef} onContentWidth={onContentWidth} onScrollChange={onScrollChange} fillHeight={fillHeight}
   rowLabelLead={rowLabelLead} interactions={interactions} onEmpty={onEmpty} portalContainer={portalContainer} onRowSelect={onRowSelect} isRowSelectable={isRowSelectable} cellSelection={cellSelection} onCellSelectionChange={onCellSelectionChange} toolbar={toolbar}/></TableFloorRequestContext.Provider>;
 }
 DimSwitchChart.chartType='dimswitch';
 DimSwitchChart.displayName='DimSwitchChart';
 rebindable(DimSwitchChart,(relinked):unknown=>createDimSwitchChart(checkKeys,relinked));
 return DimSwitchChart;
}
export const DimSwitchChart=createDimSwitchChart();
