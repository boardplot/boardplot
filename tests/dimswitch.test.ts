import { describe, expect, it, vi } from 'vitest';
import { withNumberMarks } from '../src/core/numberMarks';
import '../src/core/charts';
import { compileDimSwitch, dimswitchRowId } from '../src/core/charts/dimswitch/compile';
import { resolveDimSwitch, dimswitchCore } from '../src/core/charts/dimswitch/core';
import { exampleData } from '../src/core/charts/dimswitch/example';
import { statementData } from '../src/core/charts/dimswitch/statementExample';
import { dimswitchDataSchema } from '../src/core/charts/dimswitch/schema';
import { visibleRows } from '../src/core/charts/table/view';
import { renderSvg } from '../src/core/svg/renderSvg';
import { resolveTheme } from '../src/core/theme';
import { requireGeometry } from '../src/core/sizing';
import { layoutResolvedRequest, measure, resolveChartRequest } from '../src/core/request';
// @ts-expect-error The scorecard script has no declaration file.
import { applyRepair } from '../scripts/layout-scorecard.mjs';
import type { DimSwitchData, DimSwitchDerived, DimSwitchSums, DimSwitchVariant } from '../src/core/charts/dimswitch/types';
import { claimsForChart } from '../src/core/claims/browser';
import { tableCellNodeId } from '../src/core/charts/table/cellKey';
import { DERIVATION_KINDS, recomputeClaim } from './helpers/recompute';
import { getFixtures } from '../src/fixtures';
import { interactionRecords } from '../src/core/a11y/records';
import { accessibleDataTable } from '../src/core/a11y/accessibility';
// Wraps the real compile to count calls; the output is unchanged.
vi.mock('../src/core/charts/dimswitch/compile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/charts/dimswitch/compile')>();
  return { ...actual, compileDimSwitch: vi.fn(actual.compileDimSwitch) };
});
const rows=(variant:DimSwitchVariant,depth:number,splits=false)=>visibleRows(resolveDimSwitch(exampleData,{variant,depth,splits}).table);
const row=(member:string,measure:string,data=exampleData)=>resolveDimSwitch(data).table.rows.find(r=>r.id===dimswitchRowId('by-measure',member,measure))!;
// A cycle spanning subtotal placement and driver ownership must give input advice, not overflow the stack.
it('refuses combined partOf and driver placement cycles before group resolution', () => {
 for (const grouped of [false, true]) {
  const data: DimSwitchData = { ...exampleData, dimension: { ...exampleData.dimension, headline: ['result'] }, measures: [
   { id: 'result', label: 'Result', value: { field: 'orders' }, partOf: 'driver', drivers: { measure: 'driver' }, ...(grouped ? { group: 'Statement' } : {}) },
   { id: 'driver', label: 'Driver', value: { field: 'orders' } },
  ] };
  expect(dimswitchDataSchema.safeParse(data).success).toBe(true);
  try {
   compileDimSwitch(data);
   expect.fail('expected a placement-cycle refusal');
  } catch (error) {
   expect(error).toMatchObject({ code: 'invalid-data', path: 'measures' });
   expect((error as Error).message).toMatch(/cycle.*'result'\.partOf.*'driver'.*'result'\.drivers/);
  }
  delete data.measures[0]!.partOf;
  data.measures[0]!.group = 'Statement';
  expect(() => compileDimSwitch(data)).not.toThrow();
 }
});
// One measure reads in one magnitude down a column: a member at 210k under a 1.2M total prints 0.21M, not 210.0k.
// At the group's precision a member at 300 prints the bound "<0.01M", not 0.0003M, and an exact zero prints "0", not 0.00M.
it('prints every member row of a money measure in the magnitude of its largest cell', () => {
 const factor:Record<string,number>={total:100,paid:20,'search-b':0,organic:0.05};
 const scaled=(sums:DimSwitchSums|undefined,f:number)=>sums && {...sums,rev:sums.rev!*f};
 const data:DimSwitchData={...exampleData,facts:exampleData.facts.map(fact=>({...fact,sums:scaled(fact.sums,factor[fact.memberId] ?? 1)!,...(fact.ref ? {ref:scaled(fact.ref,factor[fact.memberId] ?? 1)} : {})}))};
 expect(['total','paid','search-b','organic'].map(member=>row(member,'revenue',data).cells.range!.displayed)).toEqual(['1.20M','0.21M','0','<0.01M']);
 // A measure whose largest figure is below 1 keeps the group precision with no magnitude letter: 0.18, not "<1" on every row.
 const tiny=(sums:DimSwitchSums|undefined)=>sums && (sums.spend==null ? sums : {...sums,spend:sums.spend*0.0001});
 const small:DimSwitchData={...exampleData,facts:exampleData.facts.map(fact=>({...fact,sums:tiny(fact.sums)!,...(fact.ref ? {ref:tiny(fact.ref)} : {})}))};
 expect(['total','paid','search-a','search-b'].map(member=>row(member,'spend',small).cells.range!.displayed)).toEqual(['0.180','0.160','0.140','0.120']);
});
// The cells of one money measure are one rule set across its columns: beside the Range total of 18.2M, 1.46M prints 1.5M and 90,000 prints 90k.
it('gives a money measure one rule set across its columns', () => {
 const sums=(amount:number)=>({amount});
 const data:DimSwitchData={dimension:{label:'Region',total:{id:'total',label:'Total'},members:[{id:'a',label:'A'},{id:'b',label:'B'}],headline:['amount'],sums:true},
  measures:[{id:'amount',scale:'money',label:'Amount',value:{field:'amount'}}],periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'Prior',kind:'prior'},{id:'p1',label:'P1'},{id:'p2',label:'P2'}],
  facts:[['total',18200000,1460000,1440000],['a',17100000,1370000,1350000],['b',1100000,90000,90000]].flatMap(([memberId,...v])=>(['range','p1','p2'] as const).map((periodId,i)=>({memberId:memberId as string,periodId,sums:sums(v[i] as number),...(i===0 ? {ref:sums(v[0] as number*0.9)} : {})})))};
 // Default number rule: before "18.2M", "1.46M", "1.44M".
 expect(['range','p1','p2'].map(col=>row('total','amount',data).cells[col]!.displayed)).toEqual(['18.2M','1.5M','1.4M']);
 // Default number rule: before "1.1M", "0.09M", "0.09M".
 expect(['range','p1','p2'].map(col=>row('b','amount',data).cells[col]!.displayed)).toEqual(['1.1M','90k','90k']);
});
// A sub-member filled the track beside a larger member of another parent, so the shorter bar was the larger value.
it('draws the size bars of a column on one scale at every member level', () => {
 const drawn=visibleRows(resolveDimSwitch(exampleData,{depth:3}).table).map(r=>r.cells.range!).filter(c=>c.bar);
 expect(drawn.length).toBeGreaterThan(2);
 const [first]=drawn, perUnit=first!.bar!/(first!.raw as number);
 for (const cell of drawn) expect(cell.bar!/(cell.raw as number)).toBeCloseTo(perUnit,10);
});
// Two channels of nearly the same size drew no bar beside a smaller sub-channel with a long one, so the larger amount looked empty.
it('draws the size bar of every member of a column, or of none', () => {
 const member=(id:string,rev:number,parentId?:string)=>({id,label:id,rev,...(parentId?{parentId}:{})});
 const bars=(...members:ReturnType<typeof member>[])=>{
  const data:DimSwitchData={dimension:{label:'Channel',total:{id:'total',label:'All'},members:members.map(({rev:_,...m})=>m),headline:['rev'],sums:true},
   measures:[{id:'rev',label:'Revenue',scale:'money',unit:'$',value:{field:'rev'}}],periods:[{id:'range',label:'Q3',kind:'range'},{id:'prior',label:'vs prior',kind:'prior'}],
   facts:[member('total',960),...members].flatMap(m=>['range','prior'].map(periodId=>({memberId:m.id,periodId,sums:{rev:m.rev}})))};
  return resolveDimSwitch(data,{variant:'by-measure'}).table.rows.filter(r=>r.cells?.range?.bar!==undefined).map(r=>`${r.label} ${Math.round(r.cells!.range!.bar!*100)}`);
 };
 expect(bars(member('EU',460),member('DE',60,'EU'),member('FR',400,'EU'),member('US',500))).toEqual(['EU 92','DE 12','FR 80','US 100']);
 expect(bars(member('EU',460),member('US',500))).toEqual([]);
});

// One missing revenue value moved the size bars of that week to Marketing spend, while the other columns kept them on Net revenue.
it('draws the size bars of every column on one measure when a value is missing', () => {
 const data=structuredClone(exampleData);
 // Every member has both measures, so only the gap could decide between them.
 for (const fact of data.facts) if (fact.memberId==='organic') Object.assign(fact.sums,{spend:900});
 data.facts.find(fact=>fact.memberId==='organic' && fact.periodId==='w1')!.sums.rev=null;
 const barred=(col:string)=>[...new Set(resolveDimSwitch(data).table.rows.filter(r=>r.cells[col]?.bar).map(r=>(JSON.parse(r.id) as string[])[2]))];
 expect(['range','w1','w2'].map(barred)).toEqual([['revenue'],['revenue'],['revenue']]);
});
// A relative change of 1.4 against 1.6 printed "−12%": the float −12.499999999999996 rounded without the cleaning of float noise the rule uses.
it('cleans a relative change of float noise before it rounds', () => {
 const lift=getFixtures('dimswitch').find(f=>f.id==='total-rate-lift')!;
 const change=resolveDimSwitch(lift.data as DimSwitchData,lift.options as never).table.rows.find(r=>r.id===`${dimswitchRowId('by-measure','beta','lift')}:change`)!;
 expect(change.cells.p1!.displayed).toBe('−13%');
});
// A change that needs three decimals printed "<+1pp" and "<+1%": its engine example "+1.200pp" read as a thousands group with no decimals.
it('prints a point change and a relative change that need three decimals', () => {
 const periods=[{id:'range',label:'Range',kind:'range' as const},{id:'prior',label:'vs prior',kind:'prior' as const},{id:'p1',label:'P1'}];
 const facts=([['range',30.094,100094],['prior',30,100000],['p1',30.094,100094]] as const).map(([periodId,rate,orders])=>({memberId:'total',periodId,sums:{rate,orders}}));
 const data:DimSwitchData={dimension:{label:'Segment',total:{id:'total',label:'Total'},members:[],headline:['rate']},
  measures:[{id:'rate',label:'Rate',scale:'percent',value:{field:'rate'},change:'pp'},{id:'orders',label:'Orders',scale:'count',value:{field:'orders'},change:'relative'}],periods,facts};
 const change=(measure:string)=>resolveDimSwitch(data).table.rows.find(r=>r.id===dimswitchRowId('by-measure','total',measure))!.cells.pp!.displayed;
 expect([change('rate'),change('orders')]).toEqual(['+0.094pp','+0.094%']);
});
describe('dimswitch comparisons',()=>{
 const compare=(measure:Partial<DimSwitchData['measures'][number]>,current:number,prior:number|null,partial=false)=>{
  const data:DimSwitchData={
   dimension:{label:'Group',total:{id:'total',label:'Total'},members:[],headline:['metric']},
   measures:[{id:'metric',label:'Metric',value:{field:'value'},judge:{family:'volume',base:'sample'},...measure}],
   periods:[{id:'r',label:'Range',kind:'range'},{id:'p',label:'Prior',kind:'prior',partial},{id:'w',label:'Week'}],
   facts:['r','p','w'].map(periodId=>({memberId:'total',periodId,sums:{value:periodId==='r'?current:prior,sample:10000},ref:{value:current,sample:10000}})),
  };
  const [level,line]=resolveDimSwitch(data).table.rows;
  return {range:level!.cells.range!,prior:level!.cells.pp!,week:level!.cells.w!,change:line!.cells.w!};
 };
 // A level format of two decimals left the point comparison green with no visible sign or digit.
 it('shows small point differences in both directions under an explicit level format',()=>{
  const data=compare({scale:'percent',format:'1.23%',change:'pp',value:{op:'div',a:{field:'value'},b:{field:'sample'},factor:100}},42,40);
  expect(data.prior).toMatchObject({displayed:'+0.02pp',tone:'good'});
  expect(data.change.displayed).toBe('−0.02pp');
 });
 // A large increase on a positive base looked the same as division by zero.
 it('keeps large relative changes and distinguishes a zero or negative base',()=>{
  expect(compare({},12,1).prior).toMatchObject({raw:1100,displayed:'+1,100%'});
  for(const base of [0,-1]) expect(compare({},12,base).prior.state).toBe('nm');
 });
 // Zero differences disappeared because a zero denominator check ran before subtraction.
 it('prints zero differences without filling missing comparisons',()=>{
  for(const change of ['absolute','pp'] as const) {
   const data=compare({change,...(change==='pp'?{format:'1.2%'}:{})},0,0);
   for(const cell of [data.prior,data.change]) expect(cell).toMatchObject({raw:0,displayed:change==='pp'?'0.0pp':'0'});
   expect(compare({change},0,null).prior.state).toBe('na');
  }
  expect(compare({},0,0).prior.displayed).toBe('');
 });
 // A partial prior gave a full period a strong favourable judgement.
 it('keeps a partial prior comparison neutral without muting independent periods',()=>{
  const data=compare({},12,10,true);
  expect(data.prior).toMatchObject({displayed:'+20%',tone:'neutral'});
  expect(data.change.tone).toBe('bad');
 });
 // A reference that the authored format prints as 0.0 was treated as zero, so its change was lost.
 it('reads the change from the received reference and prints the level as its format reads',()=>{
  const data=compare({format:'$1.0'},0.08,0.04);
  expect(data.prior).toMatchObject({raw:100,displayed:'+100%'});
  expect(data.week.displayed).toBe('$0.0');
 });
});
// Scale 'money' climbs k, M, B itself, so a unit that names a magnitude prints 1,320 Mio. CHF as 1.32k.
it('warns when a money measure has a unit that names a magnitude', () => {
 const data:DimSwitchData={...exampleData,measures:exampleData.measures.map(m=>m.scale==='money' ? {...m,unit:'Mio. CHF'} : m)};
 expect(compileDimSwitch(data).warnings.filter(w=>w.code==='dimswitch-scale-unit').length).toBeGreaterThan(0);
 expect(compileDimSwitch(exampleData).warnings.some(w=>w.code==='dimswitch-scale-unit')).toBe(false);
});
// One table prints one decimal separator: language alone must not switch the comparisons to commas while the values keep points.
it('keeps the value separator in comparisons when only the language is German', () => {
 const german=resolveDimSwitch(exampleData,{locale:{language:'de'}}).table.rows.find(r=>r.id===dimswitchRowId('by-measure','total','cac'))!;
 const separator=(text:string)=>/[.,](?=\d)/.exec(text)?.[0];
 expect(separator(german.cells.pp!.displayed)).toBe(separator(german.cells.range!.displayed));
});
// Explicit marks rule every number: an English example ('$1.2') and the generated comparison ('1.2%') both print the chart's comma, so one card never shows two decimal marks.
it('prints values and generated comparisons with the explicit decimal mark', () => {
 const cac=resolveDimSwitch(exampleData,withNumberMarks({locale:{decimal:','}})).table.rows.find(r=>r.id===dimswitchRowId('by-measure','total','cac'))!;
 for (const text of [cac.cells.range!.displayed,cac.cells.pp!.displayed]) expect(text).toMatch(/\d,\d/);
});
// At 320 px the bound "<0.1%" cost width the rounded text did not, and the table drew 0.025 as "0.0%" and −0.015 as "0.0pp".
it('prints the digits, not zero, for small rates in a narrow table', () => {
 const fact=(memberId:string,periodId:string,completed:number,ref?:number)=>({memberId,periodId,sums:{completed,orders:0.1},...(ref===undefined?{}:{ref:{completed:ref,orders:0.1}})});
 const facts=[['total',0.025,0.04,0.0375,0.05,0.025],['alpha',0.04,0.02,0.03,0.03,0.01],['beta',0.01,0.06,0.045,0.07,0.04]].flatMap(([id,range,prior,plan,p1,ref])=>[
  fact(id as string,'range',range as number),fact(id as string,'prior',prior as number),fact(id as string,'plan',plan as number),fact(id as string,'p1',p1 as number,ref as number)]);
 const spec={type:'dimswitch',data:{
  dimension:{label:'Team',total:{id:'total',label:'Total'},members:[{id:'alpha',label:'Alpha'},{id:'beta',label:'Beta'}],headline:['rate']},
  measures:[{id:'rate',label:'Completion rate',scale:'percent',value:{op:'div',a:{field:'completed'},b:{field:'orders'},factor:0.1},change:'pp',judge:{family:'rate',base:'orders'}}],
  periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'vs prior',kind:'prior'},{id:'plan',label:'vs plan',subLabel:'Full window',kind:'plan'},{id:'p1',label:'Period 1'}],facts},
  options:{title:'Completion by team',widths:{change:110,period:110},variant:'by-measure',depth:2,size:{width:320}}} as any;
 const geometry=measure(spec).geometry!;
 const texts=[...renderSvg(geometry,resolveChartRequest(spec).theme).matchAll(/<text[^>]*>(.*?)<\/text>/gs)].map(match=>match[1]!.replace(/<[^>]+>/g,''));
 expect(texts.filter(text=>/^[+−-]?0\.0(%|pp)$/.test(text))).toEqual([]);
 expect(texts).toContain('0.025%'); // Default number rule: before "<0.1%".
});

describe('dimswitch compiler',()=>{
  it('refuses an expansion id that does not start with a variant, since it names no row', () => {
    const expand = (id: string) => () => compileDimSwitch(exampleData, { variant: 'by-measure', depth: 1, expansion: { expanded: [id] } });
    expect(expand('["byMeasure","total","orders"]')).toThrow(/names no variant first/);
    expect(expand(dimswitchRowId('by-measure', 'total', 'orders'))).not.toThrow();
  });
 it('validates invented cube data',()=>{expect(dimswitchDataSchema.parse(exampleData)).toEqual(exampleData);});
 it('opens the same axis rung in either variant',()=>{
  expect([1,2,3].map(d=>rows('by-measure',d).length)).toEqual([4,10,18]);
  expect([1,2,3].map(d=>rows('by-member',d).length)).toEqual([7,15,23]); // no section row repeats the dimension label
 });
 // The Total's splits came after the last member at the member indent, so they read as two more channels.
 it('puts the splits of a KPI row before its members and keeps them when the row is folded',()=>{
  expect(rows('by-measure',2,true).slice(0,4).map(row=>row.kind)).toEqual(['measure','split','split','detail']);
  expect(rows('by-measure',1,true).slice(0,4).map(row=>row.kind)).toEqual(['measure','split','split','measure']);
 });
 it('adds splits without changing the depth defaults',()=>{
  for(const variant of ['by-measure','by-member'] as const) for(const depth of [1,2,3]) {
   expect(compileDimSwitch(exampleData,{variant,depth,splits:true}).depthCollapsed).toEqual(compileDimSwitch(exampleData,{variant,depth}).depthCollapsed);
   expect(rows(variant,depth,true).filter(r=>r.kind!=='split').map(r=>r.id)).toEqual(rows(variant,depth).map(r=>r.id));
  }
 });
 it('omits CAC for members without spend',()=>{expect(row('organic','cac')).toBeUndefined();expect(row('organic','orders')).toBeDefined();});
 it('derives ratios from the supplied sums',()=>{expect(row('total','cac').cells.range!.raw).toBe(1800/60);});
 it('does not judge a partial period',()=>{expect(row('total','orders').cells.w2!.tone).toBe('neutral');});
 it('checks the sample in either window',()=>{
  for(const low of ['current','reference']) {
   const data=structuredClone(exampleData); const f=data.facts.find(f=>f.memberId==='total'&&f.periodId==='w1')!;
   (low==='current'?f.sums:f.ref!).orders=10;
   const resolved=resolveDimSwitch(data,{minimumSample:{orders:30}});
   expect(resolved.table.rows.find(r=>r.id===dimswitchRowId('by-measure','total','orders'))!.cells.w1!.tone).toBe('neutral');
  }
 });
 // A measured drop to zero stayed neutral despite sufficient current and reference samples.
 it('judges a zero current value when the declared samples pass',()=>{
  const current={completed:0,spend:0,eligible:100}, reference={completed:100,spend:10000,eligible:100};
  const data:DimSwitchData={
   dimension:{label:'Team',total:{id:'total',label:'Total'},members:[],headline:['completed']},
   measures:[
    {id:'completed',label:'Completed tasks',scale:'count',value:{field:'completed'},judge:{family:'volume',base:'eligible'}},
    {id:'cost',label:'Cost per eligible task',scale:'perUnit',format:'$1.2',unit:'$',value:{op:'div',a:{field:'spend'},b:{field:'eligible'}},judge:{family:'cost',base:'eligible'}},
   ],
   periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'vs prior',kind:'prior'},{id:'w1',label:'Week 1'}],
   facts:[{memberId:'total',periodId:'range',sums:current},{memberId:'total',periodId:'prior',sums:reference},{memberId:'total',periodId:'w1',sums:current,ref:reference}],
  };
  const r=resolveDimSwitch(data,{minimumSample:{eligible:50}});
  const completed=r.table.rows.find(row=>row.id===dimswitchRowId('by-measure','total','completed'))!;
  const cost=r.table.rows.find(row=>row.id===dimswitchRowId('by-measure','total','cost'))!;
  expect(completed.cells.pp).toMatchObject({raw:-100,displayed:'−100%',tone:'bad'});
  expect(cost.cells.pp).toMatchObject({raw:-100,displayed:'−100%',tone:'good'});
  expect(r.table.rows.find(row=>row.id===completed.id+':change')!.cells.w1!.tone).toBe('bad');
  expect(r.table.rows.find(row=>row.id===cost.id+':change')!.cells.w1!.tone).toBe('good');
 });
 it('falls back to revenue as the organic headline',()=>{const r=resolveDimSwitch(exampleData,{variant:'by-member'}).table.rows.find(r=>r.id===dimswitchRowId('by-member','organic'))!;expect(r.cells.range!.raw).toBe(6000);expect(r.unitAffix).toContain('Net revenue');});
 it('keeps small per-unit costs in units',()=>{expect(row('total','cac').cells.range!.displayed).toBe('30.0');expect(row('total','cac').unitAffix).toBe('$');});
 it('records every derived value and change',()=>{const r=resolveDimSwitch(exampleData);expect(r.computedCells.find(c=>c.rowId===dimswitchRowId('by-measure','total','cac')&&c.colId==='range')).toMatchObject({raw:30,displayed:'30.0',kind:'calc'});});
 // A narrow table must keep its full omitted-period reading and honor the shared footer list limit.
 it('draws a short period disclosure and keeps every omitted name in the note record',()=>{
  // 13 periods: tight spacing fits one more period, so 10 stay left out and the 8-name short form still applies.
  const periods=Array.from({length:13},(_,i)=>({id:`p${i+1}`,label:`Period ${i+1}`}));
  const data:DimSwitchData={dimension:{label:'Segment',total:{id:'total',label:'Total'},members:[],headline:['orders']},measures:[{id:'orders',label:'Orders',scale:'count',value:{field:'orders'}}],
   periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'Prior',kind:'prior'},...periods],
   facts:[{memberId:'total',periodId:'range',sums:{orders:1200}},{memberId:'total',periodId:'prior',sums:{orders:1080}},...periods.map(p=>({memberId:'total',periodId:p.id,sums:{orders:100},ref:{orders:90}}))]};
  for(const maxListed of [undefined,0,1,'all'] as const){
   const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data,options:{size:{width:320},footnotes:false,notes:{show:['note','disclosure'],...(maxListed===undefined?{}:{maxListed})}}})));
   const shown=new Set((geometry.derived as unknown as DimSwitchDerived).table.columns.map(c=>c.id)),hidden=periods.filter(p=>!shown.has(p.id));expect(hidden.length).toBeGreaterThan(6);
   const full=hidden.map(p=>p.label).join(', '),note=geometry.frame.noteList!.find(n=>n.text.includes(full))!;expect(note).toBeDefined();expect(note.inFrame).toBe(true);
   const footer=geometry.scene.filter(n=>n.t==='text'&&geometry.frame.footnoteNodeIds?.includes(n.id)).map(n=>n.t==='text'?n.lines.join(' '):'').join(' ');
   if(maxListed==='all'){expect(note.short).toBeUndefined();expect(footer).toContain(full);}
   else{expect(note.short).toBeDefined();expect(footer).toContain(note.short);expect(footer).not.toContain(full);
    const named=maxListed===undefined?8:maxListed;
    expect(note.short).toBe(`${named===0?`${hidden.length} items`:`${hidden.slice(0,named).map(p=>p.label).join(', ')}, and ${hidden.length-named} more`} not shown at this width.`);}
  }
  // W9, W10 is narrower than "and 2 more": the full list draws, and 381 × 134 draws.
  // 16 weeks: tight spacing fits one more week, so W1 to W9 stay left out.
  const weeks=Array.from({length:16},(_,i)=>({id:`w${i+1}`,label:`W${i+1}`}));
  const w15:DimSwitchData={...data,periods:[data.periods[0]!,data.periods[1]!,...weeks],facts:['range','prior',...weeks.map(p=>p.id)].map(periodId=>({memberId:'total',periodId,sums:{orders:100},ref:{orders:90}}))};
  const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:w15,options:{notes:{show:['note','disclosure']},size:{width:381,height:134}}})));
  const note=geometry.frame.noteList!.find(n=>n.kind==='disclosure')!;
  expect(geometry.size).toEqual({width:381,height:134});
  expect(note.text).toBe('W1, W2, W3, W4, W5, W6, W7, W8, W9 not shown at this width.');expect(note.short).toBeUndefined();
  // An author-set maxListed: 0 keeps the count form even where the one name is narrower.
  // Six weeks: smaller change lines and tight spacing fit five weeks at 320 px, so exactly W1 stays left out.
  const w6:DimSwitchData={...w15,periods:w15.periods.slice(0,8),facts:w15.facts.slice(0,8)};
  const counted=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:w6,options:{size:{width:320},notes:{show:['note','disclosure'],maxListed:0}}})));
  const one=counted.frame.noteList!.find(n=>n.kind==='disclosure')!;
  const drawn=counted.scene.filter(n=>n.t==='text'&&counted.frame.footnoteNodeIds?.includes(n.id)).map(n=>n.t==='text'?n.lines.join(' '):'').join(' ');
  expect(one.text).toBe('W1 not shown at this width.');expect(one.short).toMatch(/^1 item/);expect(drawn).toContain(one.short);
 });
 // A narrow static table left out its oldest periods with a note in the list, and no warning told the author or an agent.
 it('warns with the names of the periods a narrow table leaves out and a width that shows them',()=>{
  // Thirteen periods need a frame wide enough for larger text.
  for(const [count,width] of [[4,300],[13,320]] as const){
   const periods=Array.from({length:count},(_,i)=>({id:`p${i+1}`,label:`Period ${i+1}`}));
   const data:DimSwitchData={dimension:{label:'Segment',total:{id:'total',label:'Total'},members:[],headline:['orders']},measures:[{id:'orders',label:'Orders',scale:'count',value:{field:'orders'}}],
    periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'Prior',kind:'prior'},...periods],
    facts:['range','prior',...periods.map(p=>p.id)].map(periodId=>({memberId:'total',periodId,sums:{orders:1200},ref:{orders:1080}}))};
   const at=(width:number)=>{const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data,options:{size:{width}}})));
    const shown=new Set((geometry.derived as unknown as DimSwitchDerived).table.columns.map(c=>c.id));
    return {hidden:periods.filter(p=>!shown.has(p.id)).map(p=>p.label),warning:geometry.warnings.find(w=>w.code==='dimswitch-periods-omitted')};};
   const narrow=at(width);
   expect(narrow.hidden.length).toBeGreaterThan(0);
   expect(narrow.warning).toMatchObject({severity:'info',message:expect.stringContaining(`${narrow.hidden.length} of ${count}: ${narrow.hidden.join(', ')}.`)});
   expect(at(Number(/(\d+) px/.exec(narrow.warning!.suggest!)![1]))).toEqual({hidden:[],warning:undefined});
  }
 });
 // A supported underscore locale must keep the omitted-period footer in German at a fixed card height.
 it('uses German list words for de_DE in a fixed-height card',()=>{
  const periods=Array.from({length:23},(_,i)=>({id:`w${i+1}`,label:`W${i+1}`}));
  const data:DimSwitchData={dimension:{label:'Segment',total:{id:'total',label:'Total'},members:[],headline:['orders']},measures:[{id:'orders',label:'Orders',scale:'count',value:{field:'orders'}}],
   periods:[{id:'range',label:'Range',kind:'range'},{id:'prior',label:'Prior',kind:'prior'},...periods],
   facts:['range','prior',...periods.map(p=>p.id)].map(periodId=>({memberId:'total',periodId,sums:{orders:100},ref:{orders:90}}))};
  const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data,options:{locale:{language:'de_DE'},notes:{show:['note','disclosure']},size:{width:480,height:460}}})));
  const shown=new Set((geometry.derived as unknown as DimSwitchDerived).table.columns.map(c=>c.id)),hidden=periods.filter(p=>!shown.has(p.id));
  expect(hidden.length).toBeGreaterThan(9);
  const note=geometry.frame.noteList!.find(n=>n.kind==='disclosure'&&n.short)!;
  expect(note.text).toBe(`${hidden.map(p=>p.label).join(', ')} bei dieser Breite nicht gezeigt.`);
  expect(note.short).toBe(`${hidden.slice(0,8).map(p=>p.label).join(', ')}, und ${hidden.length-8} weitere bei dieser Breite nicht gezeigt.`);
  expect(geometry.size).toEqual({width:480,height:460});
 });
 // A consumer must be able to reproduce each DimSwitch amount and change without losing small values or claiming an unavailable change was checked.
 it('publishes exact amounts and reproducible calculations with their drawn labels',()=>{
  const data=structuredClone(exampleData);data.dimension.sums=true;
  data.measures.push({id:'tiny',label:'Small ratio',value:{op:'div',a:{field:'orders'},b:{field:'orders'},factor:1e-12},format:'1.2345678901234'});
  data.facts.find(f=>f.memberId==='search-a'&&f.periodId==='w1')!.ref!.orders=0;
  const geometry=requireGeometry(dimswitchCore.layout(data,{depth:3,size:{width:1600,height:2000}}));
  const claims=claimsForChart('dimswitch',geometry);
  expect(claims.length).toBeGreaterThan(0);
  expect(new Set(claims.map(c=>c.id)).size).toBe(claims.length);
  const tiny=claims.find(c=>c.nodeId===`cell:${dimswitchRowId('by-measure','total','tiny')}:range`)!;
  expect(tiny.output.raw).toBe(1e-12);expect(tiny.output.displayed).toContain('000000000001');
  const prior=claims.find(c=>c.nodeId===`cell:${dimswitchRowId('by-measure','total','orders')}:pp`)!;
  expect(prior.inputs.some(i=>i.ref==='total:["prior","sums","orders"]')).toBe(true);
  expect(claims.some(c=>c.nodeId?.startsWith('cellline:')&&c.output.displayed!=='')).toBe(true);
  expect(claims.filter(c=>c.kind==='reconciliation').every(c=>c.nodeId===undefined&&c.output.displayed==='')).toBe(true);
  expect(claims.some(c=>c.kind==='observed'&&c.output.state==='nm'&&c.output.raw===null)).toBe(true);
  for(const claim of claims.filter(c=>DERIVATION_KINDS.includes(c.kind as typeof DERIVATION_KINDS[number]))) expect(recomputeClaim(claim),claim.id).toMatchObject({status:'reproduced'});
 });
 it('produces identical SVG bytes for identical input',()=>{const draw=()=>renderSvg(requireGeometry(dimswitchCore.layout(exampleData,{depth:1})) as unknown as Parameters<typeof renderSvg>[0],resolveTheme());expect(draw()).toBe(draw());});
});

describe('dimswitch source and ordering rules',()=>{
 it('derives true partitions from sums before calculating ratios',()=>{
  const data=structuredClone(exampleData);data.dimension.sums=true;
  const result=resolveDimSwitch(data);
  const total=result.table.rows.find(r=>r.id===dimswitchRowId('by-measure','total','cac'))!;
  expect(total.cells.range!.raw).toBe((1400+1200)/(46+39+32));
  expect(result.computedCells.some(r=>r.op==='dimswitch:partition-check'&&r.raw!==0)).toBe(true);
 });
 it('sorts by measure with deterministic id ties',()=>{
  const data=structuredClone(exampleData);
  for(const f of data.facts.filter(f=>f.periodId==='range')) f.sums.orders=100;
  const r=compileDimSwitch(data,{order:{by:'orders',desc:true}}).data.rows.filter(r=>r.parentId===dimswitchRowId('by-measure','total','orders')&&!r.inline);
  expect(r.map(r=>r.label)).toEqual(['Organic','Paid Search']);
 });
 it('withData hides a member only when every applicable measure is zero or empty in the Range',()=>{
  const data=structuredClone(exampleData);const paid=data.facts.find(f=>f.memberId==='paid'&&f.periodId==='range')!;
  paid.sums.spend=0;
  data.facts.find(f=>f.memberId==='organic'&&f.periodId==='range')!.sums.rev=null;
  const shown=(d:typeof data)=>compileDimSwitch(d,{show:'withData'}).data.rows.some(r=>r.id===dimswitchRowId('by-measure','paid','orders'));
  // Spend is zero but orders still count in the Total: the member stays.
  expect(shown(data)).toBe(true);
  for(const field of Object.keys(paid.sums)) paid.sums[field]=0;
  expect(shown(data)).toBe(false);
  expect(compileDimSwitch(data,{show:'withData'}).data.rows.some(r=>r.id===dimswitchRowId('by-measure','organic','revenue'))).toBe(true);
 });
 it('does not mutate source facts when deriving a partition',()=>{const data=structuredClone(exampleData);data.dimension.sums=true;const before=JSON.stringify(data);compileDimSwitch(data);expect(JSON.stringify(data)).toBe(before);});
});

// With dimension.sums, a member with a null or missing figure used to remove a KPI from the table or leave the Total looking complete.
describe('dimswitch partition totals with null and missing members',()=>{
 const build=(facts:{memberId:string;periodId:string;sums:DimSwitchSums}[],margin=false):DimSwitchData=>({
  dimension:{label:'Segment',total:{id:'total',label:'Total'},members:[{id:'a',label:'A'},{id:'b',label:'B'}],headline:['sales'],sums:true},
  measures:[{id:'sales',label:'Sales',value:{field:'sales'}},
   {id:'margin',label:'Margin',value:margin ? {op:'div',a:{field:'profit'},b:{field:'sales'},factor:100} : {field:'profit'}}],
  periods:[{id:'r',label:'Current',kind:'range'},{id:'p',label:'Prior',kind:'prior'},{id:'w',label:'Week 1'}],
  facts});
 const every=(memberId:string,sums:DimSwitchSums)=>['r','p','w'].map(periodId=>({memberId,periodId,sums}));
 // Missing supplied totals used to remove even a known member value from the table.
 it('keeps member values without inventing a missing total or adding unrelated rows',()=>{
  for (const variant of ['by-measure','by-member'] as const) for(const total of [[],every('total',{profit:null})]) {
   const data=build([...total,...every('a',{profit:10}),...every('b',{profit:null})]);
   data.dimension.sums=false;
   const result=resolveDimSwitch(data,{variant,depth:2});
   const cells=(member:string)=>result.table.rows.find(r=>r.id===dimswitchRowId(variant,member,'margin'))?.cells;
   expect(cells('total')?.range).toMatchObject({state:'missing',raw:null});
   expect(cells('a')?.range?.raw).toBe(10);
   expect(cells('b')).toBeUndefined();
  }
 });
 // A folded Total led with a measure it has no number for, and printed a dash although its next headline has one.
 it('leads a folded Total with the first headline it has',()=>{
  const data=build([...every('total',{sales:30}),...every('a',{sales:10,profit:5}),...every('b',{sales:20,profit:8})],true);
  data.dimension.sums=false;
  data.dimension.headline=['margin','sales'];
  const total=dimswitchRowId('by-member','total');
  const rows=resolveDimSwitch(data,{variant:'by-member',expansion:{collapsed:[total]}}).table.rows;
  const range=(id:string)=>rows.find(r=>r.id===id)!.cells.range!.raw;
  expect([range(total),range(dimswitchRowId('by-member','a'))]).toEqual([30,50]);
 });
 it('keeps a KPI when one member is null in every fact, and prints the Total missing',()=>{
  const data=build([...every('a',{sales:10,profit:5}),...every('b',{sales:20,profit:null})]);
  const result=compileDimSwitch(data,{depth:2});
  const total=result.data.rows.find(r=>r.id===dimswitchRowId('by-measure','total','margin'));
  expect(total?.cells?.range).toBeNull();
  expect(result.data.rows.find(r=>r.id===dimswitchRowId('by-measure','a','margin'))).toBeDefined();
  expect(result.warnings.map(w=>w.code)).not.toContain('dimswitch-measure-omitted');
 });
 it('warns and lists the measure when no member has a number for its field',()=>{
  const data=build(every('a',{sales:10,profit:5}).concat(every('b',{sales:20,profit:5})));
  data.measures[1]!.value={field:'profti'};
  const result=compileDimSwitch(data);
  expect(result.warnings.find(w=>w.code==='dimswitch-measure-omitted')?.message).toContain("'profti'");
  expect(result.omissions.map(o=>o.labelId)).toEqual(['measure:margin']);
 });
 // A share of a Total without the field drew a block of dashes and no longer said why.
 it('warns and leaves out a share of the Total when the Total lacks its field',()=>{
  const data=build([...every('total',{sales:30}),...every('a',{sales:10,profit:5}),...every('b',{sales:20,profit:8})]);
  data.dimension.sums=false;
  data.measures[1]!.value={op:'div',a:{field:'profit'},b:{total:{field:'profit'}},factor:100};
  const result=compileDimSwitch(data,{depth:2});
  expect(result.omissions.map(o=>o.labelId)).toEqual(['measure:margin']);
  expect(result.warnings.find(w=>w.code==='dimswitch-measure-omitted')?.message).toContain("'profit'");
  // The Total has the numerator here, and only the field read from the Total is missing.
  data.measures[1]!.value={op:'div',a:{field:'sales'},b:{total:{field:'profit'}},factor:100};
  const share=compileDimSwitch(data,{depth:2});
  expect(share.omissions.map(o=>o.labelId)).toEqual(['measure:margin']);
  expect(share.warnings.find(w=>w.code==='dimswitch-measure-omitted')?.message).toContain("'profit'");
 });
 // An authored Total figure must not fill a window where children that reported the field in another period have a gap.
 it('prints the Total missing where children report a field only in other periods, and keeps a parent-only field',()=>{
  const data=build([{memberId:'a',periodId:'p',sums:{sales:10,profit:5}},{memberId:'b',periodId:'p',sums:{sales:20,profit:5}},{memberId:'a',periodId:'r',sums:{profit:5}},{memberId:'b',periodId:'r',sums:{profit:5}},{memberId:'total',periodId:'r',sums:{sales:100,target:7}}]);
  const compiled=compileDimSwitch(data,{depth:2});
  expect(compiled.data.rows.find(r=>r.id===dimswitchRowId('by-measure','total','sales'))?.cells?.range).toBeNull();
  expect(compiled.omissions.map(o=>o.labelId)).not.toContain('measure:sales');
  data.measures.push({id:'target',label:'Target',value:{field:'target'}});
  expect(compileDimSwitch(data,{depth:2}).data.rows.find(r=>r.id===dimswitchRowId('by-measure','total','target'))?.cells?.range).toMatchObject({v:7});
 });
 it('prints the Total missing and warns when a member has no fact in a period',()=>{
  const data=build([...every('a',{sales:10,profit:5}),{memberId:'b',periodId:'p',sums:{sales:20,profit:5}}],true);
  const result=compileDimSwitch(data,{depth:2});
  const total=result.data.rows.find(r=>r.id===dimswitchRowId('by-measure','total','margin'))!;
  expect(total.cells?.range).toBeNull();
  expect(result.warnings.find(w=>w.code==='dimswitch-fact-missing')?.message).toContain("Member 'b'");
 });
});

// Room for a four-digit change moved the periods of every card whose author had set rowLabelLines to its default.
it('draws a card without a large change the same under the default rowLabelLines', async () => {
 const {fixtures}=await import('../src/core/charts/dimswitch/fixtures');
 const member=fixtures.find(f=>f.id==='by-member')!;
 const columns=(width:number,own:object)=>requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:member.data,options:{...member.options,...own,depth:2,size:{width}}} as never))).marks;
 for(const width of [280,300,320,340,360]) expect(columns(width,{rowLabelLines:2})).toEqual(columns(width,{}));
});

// A change line of a small nonzero change must keep its digit and never print 0pp.
it('keeps a small change line nonzero', async () => {
 const {fixtures}=await import('../src/core/charts/dimswitch/fixtures');
 const statement=fixtures.find(f=>f.id==='statement')!;
 const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:statement.data,options:{...statement.options,target:'report',textScale:1.25}} as never)));
 const text=(id:string)=>(geometry.scene.find(n=>n.t==='text'&&n.id===id) as {lines:string[]}|undefined)?.lines.join(' ');
 const line=(week:string)=>text(tableCellNodeId('cellline',dimswitchRowId('by-measure','total','gm'),week,`${dimswitchRowId('by-measure','total','gm')}:change`));
 expect([line('w1'),line('w3'),line('w4')]).toEqual(['+0.1pp','+0.4pp','−0.4pp']);
});

// At mid widths the full table must not cut row labels to stubs ("Ord…", "N… c…") or run a unit line
// over the column rule while the number tracks keep free width.
it('prints every row label whole and keeps units inside the label track at mid widths', async () => {
 const {fixtures}=await import('../src/core/charts/dimswitch/fixtures');
 const {measureText}=await import('../src/core/text');
 for (const [id,width] of [['by-measure',496],['by-member',496],['sheet',424],['card-notes-de',512],['bands-and-plan',544],['statement-operators',480]] as const) {
  const f=fixtures.find(f=>f.id===id)!;
  const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:f.data,options:{...f.options,target:'report',size:{width}}} as never)));
  const label=(geometry.marks as {columns:{id:string;x:number;w:number}[]}).columns.find(c=>c.id==='label')!;
  const texts=geometry.scene.flatMap(n=>n.t==='text'&&n.owner?.colId==='label'&&(n.font.letterSpacing??0)===0?[n]:[]);
  expect(texts.filter(n=>n.lines.some(l=>l.includes('…'))).map(n=>`${id}@${width} ${n.lines.join(' ')}`)).toEqual([]);
  const over=texts.filter(n=>n.part==='tableRowUnit'&&n.x+measureText(n.lines[0]!,n.font).width>label.x+label.w+0.5);
  expect(over.map(n=>`${id}@${width} ${n.lines[0]}`)).toEqual([]);
 }
});
// An effect line the cell hides (the default with effectLabel) must not widen the label track and push periods out.
it('ignores a hidden effect label when it sizes the label track', async () => {
 const {fixtures}=await import('../src/core/charts/dimswitch/fixtures');
 const f=fixtures.find(f=>f.id==='statement')!;
 const data={...f.data,effectLabel:'Contribution margin effect on the channel total per order'};
 const geometry=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data,options:{...f.options,target:'report',size:{width:480}}} as never)));
 expect((geometry.marks as {columns:{id:string}[]}).columns.map(c=>c.id)).toEqual(['label','range','pp','w1','w2','w3','w4']);
});
// A percent measure without a format printed a small rate as "0.0%": flattening dropped the row's automatic-format mark, so the value did not lift.
it('lifts a small rate of a percent measure without a format', () => {
  const fixture = getFixtures('dimswitch').find(entry => entry.id === 'thresholds-by-kind')!;
  const data = structuredClone(fixture.data) as DimSwitchData;
  data.facts.find(fact => fact.memberId === 'beta' && fact.periodId === 'actual')!.sums.completed = 0.03;
  const svg = renderSvg(requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'dimswitch', data, options: fixture.options } as never))), resolveTheme());
  expect(svg).toContain('>0.03%<'); // Default number rule: before "<0.1%".
  expect(svg).not.toContain('>0.0%<');
});

// A width warning must name a dimswitch option the caller can edit, not a compiled table column.
it('reports authored dimswitch width paths for clipped columns', async () => {
 const {layoutResolvedRequest,resolveChartRequest}=await import('../src/core/request');
 const {requireGeometry}=await import('../src/core/sizing');
 const g=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:exampleData,options:{size:{width:1200},widths:{period:20,change:20},belowMinimum:'refuse'}})));
 const warnings=g.warnings.filter(w=>w.code==='table-column-clipped'||w.code==='table-column-widened');
 expect(warnings.length).toBeGreaterThan(0);
 for(const warning of warnings) expect(warning.field).toEqual(['options','widths',warning.owner?.colId==='pp'?'change':'period']);
});

// A head that printed in full on two lines was reported as cut, at an "authored" width that nobody set.
it('reports a cut head only where a word of it is wider than the default track', () => {
 const clipped=(label:string)=>requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:{...exampleData,periods:exampleData.periods.map(p=>p.kind==='prior'?{...p,label}:p)},options:{size:{width:700}}})))
  .warnings.filter(w=>w.code==='table-column-clipped').map(w=>w.message);
 expect(clipped('Four weeks before')).toEqual([]);
 expect(clipped('Vorjahresvergleichszeitraum')).toEqual([expect.stringContaining('the column head is cut at its default width')]);
});

// A wrapped KPI name put its "$" alone on a third line and pushed the change line away from its value.
it('keeps the unit behind the last word of a wrapped name', () => {
 const g=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:exampleData,options:{size:{width:560},widths:{label:112}}})));
 const text=(id:string)=>g.scene.find((n):n is Extract<typeof n,{t:'text'}>=>n.t==='text'&&n.id===id)!;
 const spend=dimswitchRowId('by-measure','total','spend'),name=text(tableCellNodeId('cell',spend,'label')),unit=text(`unit:${spend}`);
 expect(name.lines).toEqual(['Marketing','spend']);
 expect(unit.y).toBeLessThan(name.y+name.lines.length*name.font.size*1.2);
 expect(unit.x).toBeGreaterThan(name.x);
});

// "Search A" broke into "Search" and "A Marketing spend, $", although name and unit each fit on a line.
it('does not break a one-line name for a unit of several words', () => {
 const fixture=getFixtures('dimswitch').find(entry=>entry.id==='no-group-heads-by-member')!;
 const g=requireGeometry(layoutResolvedRequest(resolveChartRequest({type:'dimswitch',data:fixture.data,options:{...fixture.options,size:{width:340}}})));
 const names=g.scene.filter((n):n is Extract<typeof n,{t:'text'}>=>n.t==='text').flatMap(n=>n.lines);
 expect(names).toEqual(expect.arrayContaining(['Search A','Marketing spend, $']));
});

// The tight-spacing advice named a size at which the same warning came back: the card there took one more period.
it('advises a size at which compact spacing holds', () => {
  const fixture = getFixtures('dimswitch').find(entry => entry.id === 'statement-plain')!;
  const data = { ...fixture.data, measures: fixture.data.measures.map((m: DimSwitchData['measures'][number]) => m.id === 'cm2' ? { ...m, label: 'Margin after costs' } : m) };
  const tight = (size: { width: number; height?: number }) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'dimswitch', data, options: { ...fixture.options, size } })))
    .warnings.find(warning => warning.code === 'table-tight-spacing');
  const advice = tight({ width: 400 })?.fix?.[0];
  if (advice?.op !== 'replace') throw new Error('no size advice at 400 px');
  expect(tight(advice.value as { width: number; height?: number })).toBeUndefined();
});

// A displayed period with no ref printed n/a under every figure, and an encodings key that names no column was dropped without a word.
it('leaves out the change line of periods with no ref and warns on an encodings key that names no column', () => {
  const periods = [{ id: 'range', label: 'Range', kind: 'range' as const }, { id: 'prior', label: 'vs prior', kind: 'prior' as const }, { id: 'w1', label: 'W1' }, { id: 'w2', label: 'W2' }];
  const facts = (ref: boolean) => ['range', 'prior', 'w1', 'w2'].map(periodId => ({ memberId: 'total', periodId, sums: { orders: 100 }, ...(ref && periodId === 'w2' ? { ref: { orders: 90 } } : {}) }));
  const data = (withRef: boolean): DimSwitchData => ({ dimension: { label: 'Segment', total: { id: 'total', label: 'Total' }, members: [], headline: ['orders'] },
    measures: [{ id: 'orders', label: 'Orders', scale: 'count', value: { field: 'orders' }, change: 'relative' }], periods, facts: facts(withRef) });
  const none = resolveDimSwitch(data(false), { encodings: { prior: { type: 'arrow', scale: 'relative' } } });
  const changeRow = (r: typeof none) => r.table.rows.find(x => x.id === dimswitchRowId('by-measure', 'total', 'orders') + ':change');
  expect(changeRow(none)).toBeUndefined();
  expect(none.compileWarnings.find(w => w.code === 'dimswitch-encoding-column')).toMatchObject({ suggest: expect.stringContaining("Use 'pp'. The column ids are 'range', 'pp', 'w1', 'w2'") });
  const some = resolveDimSwitch(data(true), { encodings: { pp: 'arrow' } });
  expect(changeRow(some)!.cells.w1!.displayed).toBe('');
  expect(changeRow(some)!.cells.w2!.displayed).toContain('+11%');
  expect(some.compileWarnings.map(w => w.code)).not.toContain('dimswitch-encoding-column');
});

// A size search lays the card out at many sizes, and each layout compiled and resolved every form again.
it('compiles each form once across layouts at other sizes', () => {
  const data = structuredClone(exampleData);
  const layout = (width: number) => dimswitchCore.layout(data, { size: { width } });
  const first = layout(900);
  vi.mocked(compileDimSwitch).mockClear();
  const second = layout(700);
  expect(second.size.width).toBe(700);
  expect(first.size.width).toBe(900);
  expect(compileDimSwitch).not.toHaveBeenCalled();
});

// A multiple of a negative base (revenue over a negative order count) printed a plain ratio with no word that it is arithmetic, not n.m.
it('warns once per measure when a ratio divides by a negative sum', () => {
  const flip=(sums:DimSwitchSums|undefined)=>sums && {...sums,orders:-Math.abs(sums.orders!)};
  const data:DimSwitchData={...exampleData,
    facts:exampleData.facts.map(fact=>({...fact,sums:flip(fact.sums)!,...(fact.ref ? {ref:flip(fact.ref)} : {})})),
    measures:[...exampleData.measures,{id:'neg',label:'Revenue per order',value:{op:'div',a:{field:'rev'},b:{field:'orders'}}}]};
  const found=resolveDimSwitch(data).compileWarnings.filter(w=>w.code==='ratio-negative-base');
  expect(found.map(w=>w.severity)).toEqual(['info']);
  expect(found[0]!.message).toContain("Measure 'neg'");
});

// A fixed slide height that misses the authored depth refused the whole table, though one fold shallower draws it.
it('draws the deepest depth that fits a fixed height and warns with the folded depth', () => {
  const draw = (variant: DimSwitchVariant, depth: number, height: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'dimswitch', data: exampleData, options: { variant, depth, size: { width: 1400, height } } } as never)));
  const folded = (geometry: { warnings: { code: string; message: string }[] }) => geometry.warnings.find(w => w.code === 'dimswitch-depth-folded');
  expect(folded(draw('by-measure', 3, 1200))).toBeUndefined();
  const byMeasure = draw('by-measure', 3, 400);
  expect(folded(byMeasure)?.message).toMatch(/draws depth [12]\.$/);
  // By member the Total folds after depth 1, and its row prints the headline figure, not dashes.
  const byMember = draw('by-member', 1, 300);
  expect(folded(byMember)?.message).toContain('with the Total folded');
  const total = (byMember.derived as unknown as DimSwitchDerived).table.rows.find(r => r.id === dimswitchRowId('by-member', 'total'))!;
  expect(total.cells.range).toMatchObject({ displayed: expect.stringMatching(/\d/) });
});

// The fold warning's fix set only the depth, which leaves the by-member Total open: the patched spec folded again and warned again.
it('gives a fold fix that draws the same table without the fold warning', () => {
  for (const depth of [1, 2]) {
    const request = { type: 'dimswitch', data: exampleData, options: { variant: 'by-member', depth, size: { width: 1400, height: 300 } } } as never;
    const warning = measure(request).warnings.find(w => w.code === 'dimswitch-depth-folded')!;
    expect(warning.message, `depth ${depth}`).toContain('with the Total folded');
    const fixed = measure(applyRepair(request, warning.fix));
    expect(fixed.geometry, `depth ${depth}`).toBeDefined();
    expect(fixed.warnings.map(w => w.code), `depth ${depth}`).not.toContain('dimswitch-depth-folded');
  }
});

// A table folded to fit a fixed height formed its change sets over the rows it draws, so a slide printed a change with
// other decimals than the same table at an open height.
it('prints the changes of a folded table as the open table does', () => {
  // The total's prior shrinks by a sixth in orders, revenue and spend, so the total's change is 12.5 % and the members'
  // changes of 7 % to 12 % share its band: every change of the measure prints one decimal, folded or open.
  const halved = (sums: DimSwitchSums | undefined) => sums && { ...sums, orders: sums.orders! / 1.2, rev: sums.rev! / 1.2, spend: sums.spend! / 1.2 };
  const data = { ...exampleData, facts: exampleData.facts.map(fact => fact.memberId === 'total' && fact.periodId === 'prior' ? { ...fact, sums: halved(fact.sums)! } : fact) };
  const draw = (height: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'dimswitch', data, options: { variant: 'by-measure', depth: 3, size: { width: 1400, height } } } as never)));
  const change = (geometry: ReturnType<typeof draw>) => ((geometry.derived as unknown as DimSwitchDerived).table.rows
    .find(r => r.id === dimswitchRowId('by-measure', 'total', 'orders'))!.cells.pp as { displayed?: string }).displayed;
  const open = draw(1200), folded = draw(400);
  expect(open.warnings.map(w => w.code)).not.toContain('dimswitch-depth-folded');
  expect(folded.warnings.map(w => w.code)).toContain('dimswitch-depth-folded');
  expect(change(open)).toMatch(/\d\.\d%$/);
  expect(change(folded)).toBe(change(open));
});

// A phone card that left out a period formed its sets over the periods it drew, so 1.80k on a laptop read 1.8k on a phone.
it('prints each figure of a phone card with the text of the full table', () => {
  const options = { variant: 'by-measure', depth: 2, columnOverrides: { label: { label: 'Metric', width: 200 }, range: { label: 'Selected', width: 130 },
    pp: { label: 'Change', width: 80 }, w2: { label: 'Latest', width: 120 } } } as const;
  const figures = (width: number) => {
    const geometry = measure({ type: 'dimswitch', data: exampleData, options: { ...options, size: { width } } } as never).geometry!;
    const texts = (geometry.scene as { t: string; id?: string; lines?: string[] }[]).flatMap(node => node.t === 'text' && node.id?.startsWith('cell:') ? [[node.id, (node.lines ?? []).join(' ')] as const] : []);
    return { periods: (geometry.marks as { columns: { id: string }[] }).columns.map(column => column.id), texts: new Map(texts) };
  };
  const wide = figures(960), phone = figures(320);
  expect(wide.periods).toContain('w1');
  expect(phone.periods).not.toContain('w1');
  expect(phone.texts.size).toBeGreaterThan(0);
  for (const [id, text] of phone.texts) expect(text, id).toBe(wide.texts.get(id));
});

describe('dimswitch columnVisibility', () => {
  // A left-out column must leave no track, no unknown-toggle warning and no note or claim about the column.
  it('leaves out Range and vs prior with nothing left behind', () => {
    const data: DimSwitchData = { ...exampleData, periods: exampleData.periods.map(p => p.kind === 'range' ? { ...p, partial: true, label: 'Range label' } : p) };
    const compiled = compileDimSwitch(data, { columnVisibility: { range: false, pp: false } });
    expect(compiled.data.columns.map(column => column.id)).toEqual(['label', ...data.periods.filter(p => !p.kind).map(p => p.id)]);
    expect(compiled.options.stickyLabels).toBe(1);
    expect(compiled.computedCells.some(record => record.colId === 'range' || record.colId === 'pp')).toBe(false);
    const geometry = requireGeometry(dimswitchCore.layout(data, { columnVisibility: { range: false, pp: false }, size: { width: 900 } }));
    expect(geometry.warnings.map(warning => warning.code)).not.toContain('column-visibility-ref-unknown');
  });
  it('still warns on an encodings key for a left-out column', () => {
    const compiled = compileDimSwitch(exampleData, { columnVisibility: { range: false }, encodings: { range: { type: 'heat' } } as never });
    expect(compiled.warnings.map(warning => warning.code)).toContain('dimswitch-encoding-column');
  });
});

describe('dimswitch columnHeads', () => {
  // The star points from a head at its note: with no head it would mark nothing, and no head may pay for height.
  it('draws no head and drops the partial star with it', () => {
    const data: DimSwitchData = { ...exampleData, periods: exampleData.periods.map(p => p.kind === 'range' ? { ...p, partial: true } : p) };
    const compiled = compileDimSwitch(data, { columnHeads: false });
    expect(compiled.data.columns.map(column => column.label).join(' ')).not.toContain('*');
    const svg = (options: object) => renderSvg(requireGeometry(dimswitchCore.layout(data, { size: { width: 900 }, ...options })) as never, resolveTheme());
    expect(svg({ columnHeads: false })).not.toContain('tableHeader');
    expect(svg({})).toContain('tableHeader');
  });
});

describe('dimswitch generated columns', () => {
  const partialData: DimSwitchData = { ...exampleData, periods: exampleData.periods.map(p => p.kind === 'range' || p.id === 'w2' ? { ...p, partial: true } : p) };
  const layout = (data: DimSwitchData, options: object) => requireGeometry(dimswitchCore.layout(data, { size: { width: 900 }, ...options }));
  // With no head, nothing else in the drawing says a window is partial, so a reader would take the cut week for a whole one.
  it('prints the partial disclosure in the frame when the head is gone, and warns where the frame has no place', () => {
    const inFrame = layout(partialData, { columnHeads: false });
    expect(inFrame.frame?.noteList?.find(note => note.text === 'Range, Week 2 to date')?.inFrame).toBe(true);
    expect(inFrame.warnings.map(warning => warning.code)).not.toContain('dimswitch-partial-note-off-frame');
    const noPlace = layout(partialData, { columnHeads: false, notes: { show: [] } });
    expect(noPlace.refused).toBeFalsy();
    expect(noPlace.warnings.map(warning => warning.code)).toContain('dimswitch-partial-note-off-frame');
    expect(noPlace.frame?.noteList?.find(note => note.text === 'Range, Week 2 to date')?.inFrame).toBe(false);
  });
  // A period the host hid must not read as one the card left out, and hiding all value columns must still draw the labels.
  it('counts a hidden period as gone, never as left out by the card, and draws labels only without refusing', () => {
    const noted = layout(exampleData, { size: { width: 320 }, columnVisibility: { w1: false } });
    expect(noted.frame?.noteList?.some(note => note.text.includes('Week 1'))).toBe(false);
    const labels = layout(exampleData, { columnVisibility: { range: false, pp: false, w1: false, w2: false } });
    expect(labels.refused).toBeFalsy();
    expect(labels.warnings.map(warning => warning.code)).toContain('dimswitch-labels-only');
  });
  // Pinned period tracks would not sit next to the label, so a periods-first table pins the label alone.
  it('pins only the label when the periods lead', () => {
    expect(compileDimSwitch(exampleData, { columnOrder: ['periods', 'block'] }).options.stickyLabels).toBe(1);
    expect(compileDimSwitch(exampleData, { columnOrder: ['block'] }).options.stickyLabels).toBe(3);
  });
  // The note must not cost a table its draw: without this, a head-less table refused at a height where the same table with a head drew.
  it('moves the partial note out of a fixed frame before the floor refuses', () => {
    const request = (height: number, extra: object = {}) => measure({ type: 'dimswitch', data: exampleData, options: { title: 'Channel performance', variant: 'by-measure', depth: 2, columnHeads: false, target: 'dashboard', size: { width: 400, height }, ...extra } as never });
    const tight = request(250);
    expect(tight.geometry?.warnings.map(warning => warning.code)).toContain('dimswitch-partial-note-off-frame');
    expect(tight.geometry?.frame?.noteList?.find(note => note.text === 'Week 2 to date')?.inFrame).toBe(false);
    // A fit that only folds would cost the 6 channel rows that the same table with no note draws.
    const fold = request(490);
    expect((fold.geometry?.scene as { t: string; id?: string }[]).filter(node => node.t === 'text' && /^cell:.*:label$/.test(node.id ?? '')).length).toBe(10);
    expect(fold.geometry?.warnings.map(warning => warning.code)).toContain('dimswitch-partial-note-off-frame');
    const roomy = request(600);
    expect(roomy.geometry?.warnings.map(warning => warning.code)).not.toContain('dimswitch-partial-note-off-frame');
    expect(roomy.geometry?.frame?.noteList?.find(note => note.text === 'Week 2 to date')?.inFrame).toBe(true);
  });
  // One cell with two alignments reads as two columns: the change line must sit under its value.
  it('seats the change line by the alignment of its column', () => {
    const geometry = layout(exampleData, { columnOverrides: { w1: { align: 'center' }, w2: { align: 'left' } } });
    const text = (geometry.scene as unknown as { t: string; id?: string; part?: string; x?: number; align?: string }[]).filter(node => node.t === 'text');
    const row = dimswitchRowId('by-measure', 'total', 'orders');
    for (const [column, align] of [['w1', 'middle'], ['w2', 'start']] as const) {
      const value = text.find(node => node.id === tableCellNodeId('cell', row, column));
      const line = text.find(node => node.part === 'tableCellLine' && node.id === tableCellNodeId('cellline', row, column, `${row}:change`));
      expect([value?.align, line?.align]).toEqual([align, align]);
      expect(line?.x).toBe(value?.x);
    }
  });
  // An authored width the card form drops would otherwise vanish in silence.
  it('warns when the card form ignores an authored width', () => {
    const geometry = layout(exampleData, { columnOverrides: { range: { width: 5000 } } });
    expect(geometry.warnings.find(warning => warning.code === 'option-ignored')?.field).toEqual(['options', 'columnOverrides', 'range', 'width']);
    expect(layout(exampleData, { columnOverrides: { range: { width: 120 } } }).warnings.map(warning => warning.code)).not.toContain('option-ignored');
  });
  // An empty head leaves only the star, so the note must still name the column.
  it('names a partial column from its default label under an empty head', () => {
    const geometry = layout(partialData, { notes: { show: ['disclosure'] }, columnOverrides: { w2: { label: '' } } });
    expect(geometry.frame?.noteList?.map(note => note.text)).toContain('* Range, Week 2 to date');
  });
  // A wrong id must warn with the real ids: a list key's path once failed the whole render as an internal error.
  it('warns on a wrong id in every key and draws', () => {
    const geometry = layout(exampleData, { columnVisibility: { nope: false }, columnOverrides: { nope: { width: 10 } }, columnOrder: ['nope'] });
    expect(geometry.warnings.filter(warning => warning.code === 'generated-id-unknown').map(warning => warning.field)).toEqual([['options', 'columnVisibility', 'nope'], ['options', 'columnOverrides', 'nope'], ['options', 'columnOrder', 0]]);
  });
});

describe('dimswitch rowVisibility', () => {
  const money: DimSwitchData = {
    ...exampleData,
    measures: [
      { id: 'rev', label: 'Revenue', scale: 'money', value: { field: 'rev' } },
      { id: 'n', label: 'Buyers', scale: 'count', value: { field: 'n' } },
      { id: 'ratio', label: 'Revenue per buyer', scale: 'perUnit', value: { op: 'div', a: { field: 'rev' }, b: { field: 'n' } } },
      { id: 'share', label: 'Share of revenue', scale: 'percent', format: '1.2%', change: 'pp', value: { op: 'div', a: { field: 'rev' }, b: { total: { field: 'rev' } }, factor: 100 } },
    ],
    dimension: { label: 'Channel', total: { id: 'total', label: 'Total' }, members: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], headline: ['rev'] },
    facts: ['total', 'a', 'b'].flatMap((memberId, i) => ['range', 'prior', 'w1', 'w2'].map(periodId => ({ memberId, periodId, sums: { rev: [1200000, 210000, 990000][i]!, n: [2500000, 1900000, 600000][i]! }, ref: { rev: [1100000, 200000, 900000][i]!, n: [2400000, 1800000, 600000][i]! } }))),
  };
  const layout = (data: DimSwitchData, options: object) => requireGeometry(dimswitchCore.layout(data, { size: { width: 900 }, ...options }));
  const printed = (data: DimSwitchData, options: object): Record<string, string> => Object.fromEntries((layout(data, options).scene as unknown as { t: string; id?: string; lines?: string[] }[]).filter(node => node.t === 'text' && /^cell(line)?:/.test(node.id ?? '')).map(node => [node.id!, node.lines?.join(' ') ?? '']));
  // A Total that leaves must not change the figures of the members: 0.2M beside a 1.2M Total would turn into 210.0k.
  it.each(['by-measure', 'by-member'] as const)('keeps every printed member figure with the Total hidden in %s', variant => {
    const shown = printed(money, { variant, depth: 2 }), hidden = printed(money, { variant, depth: 2, rowVisibility: { total: false } });
    expect(Object.keys(hidden).length).toBeGreaterThan(0);
    expect(Object.keys(hidden).length).toBeLessThan(Object.keys(shown).length);
    for (const [id, text] of Object.entries(hidden)) if (text !== '') expect([id, text]).toEqual([id, shown[id]]);
    expect(Object.values(hidden).filter(text => /^\d\.\d+M$/.test(text))).not.toHaveLength(0);
  });
  // The KPI name has to stay over its members, and a number on it would be the Total the author took out.
  it('keeps the by-measure Total line as a label over its members, with no change line', () => {
    const compiled = compileDimSwitch(exampleData, { depth: 2, splits: true, rowVisibility: { total: false } });
    const row = compiled.data.rows.find(r => r.id === dimswitchRowId('by-measure', 'total', 'orders'))!;
    expect([row.label, row.missing, Object.keys(row.cells ?? {})]).toEqual(['Orders', 'blank', []]);
    expect(compiled.data.rows.some(r => r.id === `${row.id}:change`)).toBe(false);
    expect(compiled.data.rows.some(r => r.id === dimswitchRowId('by-measure', 'total', 'new'))).toBe(false);
    expect(compiled.data.rows.some(r => r.parentId === row.id && !r.inline)).toBe(true);
    expect(compiled.levels[row.id]).toBe(compileDimSwitch(exampleData, { depth: 2, splits: true }).levels[row.id]);
  });
  // A hidden row must leave no claim behind, while the sums that shown ratios cite stay checkable.
  it('removes the calc records of a hidden Total and keeps its partition records', () => {
    const data: DimSwitchData = { ...exampleData, dimension: { ...exampleData.dimension, sums: true } };
    const compiled = compileDimSwitch(data, { variant: 'by-member', depth: 2, rowVisibility: { total: false } });
    const totalRows = compiled.computedCells.filter(record => record.rowId.includes('"total"'));
    expect(totalRows.filter(record => record.kind === 'calc')).toEqual([]);
    expect(compiled.computedCells.some(record => record.rowId === 'total' && record.op === 'dimswitch:partition-sum')).toBe(true);
  });
  // A hidden value is not a missing one: hover and screen readers must not say "missing" on a row that prints nothing by design.
  it('keeps no record and no "missing" on the blank Total lines', () => {
    const request = resolveChartRequest({ type: 'dimswitch', data: exampleData, options: { variant: 'by-measure', depth: 2, rowVisibility: { total: false } }, size: { width: 900 } });
    const records = interactionRecords({ request, geometry: requireGeometry(layoutResolvedRequest(request)), scope: request.scope, claims: [] });
    const lines = new Set(exampleData.measures.map(measure => dimswitchRowId('by-measure', 'total', measure.id)));
    expect(records.length).toBeGreaterThan(0);
    expect(records.filter(record => lines.has(record.target.owner.rowId ?? ''))).toEqual([]);
    const table = accessibleDataTable(records);
    expect(table.columns.filter(column => lines.has(column.key))).toEqual([]);
    expect(table.columns.filter((column, index) => !column.key.endsWith(':change') && table.rows.some(row => row.cells[index]?.state === 'missing'))).toEqual([]);
  });
  // A wrong id must say which ids exist, and a table with no number left must say why, and neither may refuse.
  it('warns on an id the form does not draw and on a table with no value left', () => {
    const codes = (options: object) => { const geometry = layout(exampleData, options); expect(geometry.refused).toBeFalsy(); return geometry.warnings.map(warning => warning.code); };
    expect(codes({ rowVisibility: { 'group:': false } })).toContain('generated-id-unknown');
    expect(codes({ variant: 'by-member', rowVisibility: { 'group:': false, total: false } })).toContain('generated-id-unknown');
    expect(codes({ rowVisibility: { total: false } })).toContain('dimswitch-labels-only');
    expect(codes({ depth: 2, rowVisibility: { total: false } })).not.toContain('dimswitch-labels-only');
    expect(codes({ rowVisibility: { total: true, nope: true } })).not.toContain('generated-id-unknown');
  });
  // A key that changes nothing must say so, or the author believes the chart obeyed it.
  it('warns on a key with no part to act on, and stays quiet where it acts', () => {
    const ignored = (data: DimSwitchData, options: object) => layout(data, options).warnings.filter(warning => warning.code === 'option-ignored').map(warning => warning.field);
    const statement = getFixtures('dimswitch').find(entry => entry.id === 'statement')!;
    expect(ignored(statement.data as DimSwitchData, { ...statement.options, bars: false })).toEqual([['options', 'bars']]);
    expect(ignored(exampleData, { variant: 'by-member', depth: 2, totalPosition: 'bottom', rowVisibility: { total: false } })).toEqual([['options', 'totalPosition']]);
    expect(ignored(money, { depth: 2, bars: false })).toEqual([]);
    const bars = (options: object) => JSON.stringify(layout(money, { depth: 2, ...options }).scene);
    expect(bars({ bars: false })).not.toBe(bars({}));
  });
  // A Total whose id looks like a group id has to stay addressable.
  it('reads a key equal to the Total id as the Total', () => {
    const data: DimSwitchData = { ...exampleData, measures: exampleData.measures.map(m => m.id === 'cac' ? { ...m, group: 'X' } : m), dimension: { ...exampleData.dimension, total: { id: 'group:X', label: 'Total' } }, facts: exampleData.facts.map(f => f.memberId === 'total' ? { ...f, memberId: 'group:X' } : f) };
    const compiled = compileDimSwitch(data, { depth: 2, rowVisibility: { 'group:X': false } });
    expect(compiled.data.rows.some(row => row.role === 'section' && row.label === 'X')).toBe(true);
    expect(compiled.data.rows.find(row => row.id === dimswitchRowId('by-measure', 'group:X', 'orders'))?.missing).toBe('blank');
  });
  // In by-measure the Total row owns its members, so a moved block cannot exist there; the author has to hear that.
  it('moves the by-member Total block and warns in by-measure', () => {
    const ids = (options: object) => compileDimSwitch(exampleData, { variant: 'by-member', ...options }).data.rows.filter(row => row.parentId === undefined).map(row => row.label);
    expect(ids({ totalPosition: 'bottom' })).toEqual([...ids({}).slice(1), 'Total']);
    expect(compileDimSwitch(exampleData, { totalPosition: 'bottom' }).warnings.find(warning => warning.code === 'option-ignored')?.field).toEqual(['options', 'totalPosition']);
  });
  // A group hidden on one side only would leave a stray head when its roots are split: every head of the group goes, and the closing rule still reads the boundary.
  it('hides every head of a group whose roots are split and keeps the section boundaries', () => {
    const data: DimSwitchData = { ...statementData, measures: statementData.measures };
    const groups = [...new Set(data.measures.map(m => m.group).filter(g => g !== undefined))];
    const hidden = Object.fromEntries(groups.map(g => [`group:${g}`, false]));
    const options = { depth: 2, thresholds: { effect: [0.3, 1] as [number, number] } };
    const finals = (o: object) => compileDimSwitch(data, { ...options, ...o }).data.rows.filter(row => row.final).map(row => row.id);
    expect(compileDimSwitch(data, { ...options, rowVisibility: hidden }).data.rows.filter(row => row.role === 'section' && row.label !== (data.dimension.total.heading ?? data.dimension.total.label))).toEqual([]);
    expect(finals({ rowVisibility: hidden })).toEqual(finals({}));
    const split: DimSwitchData = { ...exampleData, measures: exampleData.measures.map((m, i) => ({ ...m, group: i % 2 ? 'A' : 'B' })) };
    expect(compileDimSwitch(split, { rowVisibility: { 'group:A': false } }).data.rows.filter(row => row.role === 'section').map(row => row.label)).toEqual(['B', 'B']);
  });
});
