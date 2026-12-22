/** Numeric table fitting keeps scene construction behind the selected plan. */
import { copyFrame, footerPlans } from './footer';
import { emptyIdRecord } from './idRecords';
import { isFixedNumbers } from './fixedLists';
import { currentSmallValues, formatScopeKey } from './formatPrecision';
import { layoutStepKey } from './theme';
import { isCachedTextMeasurer, type FontSpec, type TextMeasurer, type TextSize } from './text';
import type { FrameGeometry, Geometry, LayoutResult } from './types/scene';
import type { ComputedCellRecord, TableDerived } from './types/table';

type AnyGeometry = Geometry<object, object>;

const functionIds = new WeakMap<object, number>();
let nextFunctionId = 0;
const keyFunction = (_key: string, value: unknown): unknown => {
  if (typeof value !== 'function') return value;
  if (!functionIds.has(value)) functionIds.set(value, nextFunctionId++);
  return `function ${functionIds.get(value)}`;
};
type TextPlan = { font: FontSpec; texts: Map<string, TextSize> };
type FontPlans = { families: Map<FontSpec['family'], Map<number, TextPlan[]>>; last?: TextPlan };
type InputKeyReader = (value: object) => string | undefined;
type Inputs = { json: WeakMap<object, string>; themes: WeakMap<object, number>; texts: WeakMap<TextMeasurer, FontPlans>; exactKeys?: Map<InputKeyReader, WeakMap<object, string | undefined>>; results?: WeakMap<object, Map<string, unknown>> };
let inputs: Inputs | undefined;

/** Synchronous probes share snapshots; the next public call reads mutable inputs again. */
export function withPlanInputs<T>(run: () => T): T {
  if (inputs) return run();
  inputs = { json: new WeakMap(), themes: new WeakMap(), texts: new WeakMap() };
  try { return run(); } finally { inputs = undefined; }
}

/** Size probes share an exact input snapshot. A new public request checks mutable inputs again. */
export function memoExactInputKey(value: object, read: InputKeyReader): string | undefined {
  if (!inputs) return read(value);
  const readers = inputs.exactKeys ??= new Map();
  let keys = readers.get(read);
  if (!keys) readers.set(read, keys = new WeakMap());
  if (keys.has(value)) return keys.get(value);
  const key = read(value);
  keys.set(value, key);
  return key;
}

/**
 * One result per scope and key during a request: a repeat returns the first result. Outside a request
 * it computes every time. The caller owns the key (all inputs) and returns a value nobody mutates.
 */
export function requestMemo<V>(scope: object, key: string, compute: () => V): V {
  if (!inputs) return compute();
  const results = inputs.results ??= new WeakMap();
  let byKey = results.get(scope);
  if (!byKey) results.set(scope, byKey = new Map());
  if (byKey.has(key)) return byKey.get(key) as V;
  const value = compute();
  byKey.set(key, value);
  return value;
}

/** Whether a combo of this request moved its plot for the frame margin beside its last value: only then does a chart that keeps that room draw differently. */
export const marginRoom = (): { taken: boolean } => requestMemo(marginRoom, '', () => ({ taken: false }));

function inputJson(value: object): string {
  let key = inputs?.json.get(value);
  if (key === undefined) { key = JSON.stringify(value, keyFunction); inputs?.json.set(value, key); }
  return key;
}

const inputVersions = new WeakMap<object, { json: string; version: number }>();
const ownedInputVersions = new WeakMap<object, number>();
let nextInputVersion = 0;

/** A completed private model that callers only receive through a deep copy. Never mark caller inputs. */
export function ownPlanInput(value: object): void {
  if (!ownedInputVersions.has(value)) ownedInputVersions.set(value, nextInputVersion++);
}

function inputVersion(value: object): number {
  const owned = ownedInputVersions.get(value);
  if (owned !== undefined) return owned;
  const json = inputJson(value);
  let known = inputVersions.get(value);
  if (!known || known.json !== json) inputVersions.set(value, known = { json, version: nextInputVersion++ });
  return known.version;
}

const themeVersions = new Map<string, number>();
let nextThemeVersion = 0;

/** Fresh wrappers with equal theme content share a key; a new request still checks mutable fields. */
function themeVersion(theme: object): number {
  let version = inputs?.themes.get(theme);
  if (version !== undefined) return version;
  const json = inputJson(theme);
  version = themeVersions.get(json);
  if (version === undefined) {
    if (themeVersions.size >= 256) themeVersions.delete(themeVersions.keys().next().value!);
    themeVersions.set(json, version = nextThemeVersion++);
  }
  inputs?.themes.set(theme, version);
  return version;
}

/** Reuse nested option snapshots during one request without escaping their JSON again. */
export function optionKey(options: object): string {
  const valueKey = (value: unknown): string | undefined => value !== null && typeof value === 'object'
    ? inputJson(value) : JSON.stringify(value, keyFunction);
  const fields: string[] = [];
  for (const key of Object.keys(options)) {
    if (key === 'theme') continue;
    const value = valueKey((options as Record<string, unknown>)[key]);
    if (value !== undefined) fields.push(JSON.stringify(key) + ':' + value);
  }
  const theme = (options as { theme?: unknown }).theme;
  const symbols = Object.getOwnPropertySymbols(options).map(symbol =>
    '[' + (JSON.stringify(symbol.description) ?? 'null') + ',' + (valueKey((options as Record<symbol, unknown>)[symbol]) ?? 'null') + ']');
  return '[{' + fields.join(',') + '},' + (valueKey(theme && typeof theme === 'object' ? themeVersion(theme) : theme) ?? 'null')
    + ',[' + symbols.join(',') + '],' + JSON.stringify(currentSmallValues()) + ',' + JSON.stringify(formatScopeKey(options)) + ']';
}

/**
 * Public data is checked by content once per request. Private model caches already own their data identity.
 * A type class cap and a margin step enter the key, so a layout in a smaller class or with the margins of the
 * step below never reads the result of the other.
 */
export function layoutKey(data: object, options: object): string {
  const cap = layoutStepKey();
  return (cap ? cap + ':' : '') + inputVersion(data) + ':' + optionKey(options);
}

const measurers = new WeakMap<TextMeasurer, TextMeasurer>();
const wrappedMeasurers = new WeakSet<TextMeasurer>();
const sameFont = (a: FontSpec, b: FontSpec) => a.family === b.family && a.size === b.size && a.weight === b.weight && a.style === b.style
  && a.letterSpacing === b.letterSpacing && a.tabular === b.tabular && a.lineHeight === b.lineHeight;

/** A distinct string is measured once per complete font during a numeric fit. No rounding is introduced. */
export function tableTextMeasure(raw: TextMeasurer): TextMeasurer {
  if (isCachedTextMeasurer(raw) || wrappedMeasurers.has(raw)) return raw;
  let wrapped = measurers.get(raw);
  if (!wrapped) {
    wrapped = (text, font) => {
      if (!inputs) return raw(text, font);
      let fonts = inputs.texts.get(raw);
      if (!fonts) inputs.texts.set(raw, fonts = { families: new Map() });
      let plan = fonts.last;
      if (!plan || !sameFont(plan.font, font)) {
        let family = fonts.families.get(font.family);
        if (!family) fonts.families.set(font.family, family = new Map());
        const key = font.size * 4096 + font.weight;
        let variants = family.get(key);
        if (!variants) family.set(key, variants = []);
        plan = variants.find(candidate => sameFont(candidate.font, font));
        if (!plan) { plan = { font: { ...font }, texts: new Map() }; variants.push(plan); }
        fonts.last = plan;
      }
      let result = plan.texts.get(text);
      if (!result) plan.texts.set(text, result = { ...raw(text, font) });
      return result;
    };
    Object.defineProperty(wrapped, 'capHeight', { get: () => raw.capHeight });
    measurers.set(raw, wrapped);
    wrappedMeasurers.add(wrapped);
  }
  return wrapped;
}

export const PLAN_ONLY = Symbol('tablePlanOnly');
/** A panel of a grid that is laid out for its height alone: the passes that only change its paint are left out. */
export const UNPAINTED = Symbol('unpaintedPanel');
/** The mark for a panel that is only measured: its drawing is not finished. A table would hold back its whole layout. */
export const measuredPanel = (type: string): object => type === 'table' || type === 'dimswitch' ? {} : { [PLAN_ONLY]: true };
/** The public request cache owns the completed layout and copies it before returning it. */
export const RETAIN_TABLE_RESULT = Symbol('retainTableResult');
const PLAN = Symbol('tableLayoutPlan');
type Plan = { draw: () => AnyGeometry; warnings: number; cuts: number | (() => number); rendered?: AnyGeometry };
type Planned = { [PLAN]?: Plan };

export function deferLayout<G extends AnyGeometry>(geometry: G, draw: () => G, cuts: number | (() => number)): G {
  (geometry as G & Planned)[PLAN] = { draw, cuts, warnings: geometry.warnings.length };
  return geometry;
}

export function isPlanned(value: object): boolean { return (value as Planned)[PLAN] !== undefined; }
export function plannedCutCount(value: AnyGeometry): number | undefined {
  const plan = (value as Planned)[PLAN];
  if (typeof plan?.cuts === 'function') plan.cuts = plan.cuts();
  return plan?.cuts;
}

/** Scene fields are owned by the caller; fitting metadata may have changed after the plan was selected. */
export function materializeLayout<G extends AnyGeometry>(geometry: G, retained = false): G {
  const plan = (geometry as G & Planned)[PLAN];
  if (!plan) return geometry;
  const drawn = plan.rendered ??= plan.draw();
  const result = {
    ...geometry, scene: drawn.scene, marks: drawn.marks, debug: drawn.debug,
    labels: drawn.labels, axes: drawn.axes, annotations: drawn.annotations,
    warnings: [...geometry.warnings.slice(0, plan.warnings), ...drawn.warnings.slice(plan.warnings), ...geometry.warnings.slice(plan.warnings)],
    ...(drawn.paintWarningRules === undefined ? {} : { paintWarningRules: drawn.paintWarningRules }),
  } as G & Planned;
  delete result[PLAN];
  return retained ? result : copyPlannedValue(result);
}

/** Copy shared fonts and cells once per result. A copy of every array, Map, Set and plain object; a function and any other value is shared (the compiled options hold the measurer). */
export function copyPlannedValue<T>(value: T, copies = new Map<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value;
  const known = copies.get(value);
  if (known !== undefined) return known as T;
  if (Array.isArray(value)) {
    // A fixed number list cannot change, so the copy shares it.
    if (isFixedNumbers(value)) return value;
    const copy: unknown[] = [];
    copies.set(value, copy);
    for (const entry of value) copy.push(entry !== null && typeof entry === 'object' ? copyPlannedValue(entry, copies) : entry);
    return copy as T;
  }
  if (value instanceof Map) {
    const copy = new Map();
    copies.set(value, copy);
    // A key goes through the same copy as an entry, so a lookup with the copied object finds it.
    for (const [key, entry] of value) {
      copy.set(key !== null && typeof key === 'object' ? copyPlannedValue(key, copies) : key, entry !== null && typeof entry === 'object' ? copyPlannedValue(entry, copies) : entry);
    }
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set();
    copies.set(value, copy);
    for (const entry of value) copy.add(entry !== null && typeof entry === 'object' ? copyPlannedValue(entry, copies) : entry);
    return copy as T;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  // A null-prototype record (cells keyed by column id) stays one, so a column named __proto__ keeps its cell.
  const copy: Record<PropertyKey, unknown> = footerPlans.has(value as FrameGeometry)
    ? copyFrame(value as FrameGeometry) as Record<PropertyKey, unknown> : prototype === null ? emptyIdRecord() : {};
  copies.set(value, copy);
  const fields = Object.getOwnPropertyNames(value);
  const symbols = Object.getOwnPropertySymbols(value);
  for (const key of fields) {
    const source = (value as Record<string, unknown>)[key];
    const entry = source !== null && typeof source === 'object' ? copyPlannedValue(source, copies) : source;
    if (key === '__proto__') Object.defineProperty(copy, key, { value: entry, enumerable: true, writable: true, configurable: true });
    else copy[key] = entry;
  }
  // The few symbol keys include hidden note metadata. Keep it hidden on the public copy.
  for (const key of symbols) {
    const source = (value as Record<symbol, unknown>)[key];
    const entry = source !== null && typeof source === 'object' ? copyPlannedValue(source, copies) : source;
    if (Object.prototype.propertyIsEnumerable.call(value, key)) copy[key] = entry;
    else Object.defineProperty(copy, key, { value: entry, configurable: true });
  }
  return copy as T;
}

const privateCardRecords = new WeakSet<ComputedCellRecord[]>();

/** Each record and its operand list were created for this partial card alone. */
export function ownCardRecords(records: ComputedCellRecord[]): void {
  if (inputs) privateCardRecords.add(records);
}

/** Private record objects have no other references in the geometry. Their fields can still reference the input. */
function copyCardRecords(records: ComputedCellRecord[], copies: Map<object, unknown>): void {
  const copy = records.map(record => {
    const operands = record.inputs.map(input => {
      const operand = { ...input };
      for (const key of Object.keys(operand) as (keyof typeof input)[]) {
        const value = input[key];
        if (value !== null && typeof value === 'object') Object.assign(operand, { [key]: copyPlannedValue(value, copies) });
      }
      return operand;
    });
    const next = { ...record, inputs: operands };
    for (const key of Object.keys(record) as (keyof ComputedCellRecord)[]) {
      if (key === 'inputs') continue;
      const value = record[key];
      if (value !== null && typeof value === 'object') Object.assign(next, { [key]: copyPlannedValue(value, copies) });
    }
    return next;
  });
  copies.set(records, copy);
}

const requestResults = new WeakMap<object, Map<string, unknown>>();

/** The key of a public request by the content of its data: equal for two copies of the same data. */
export function contentKey(data: object, options: object, resolved: object): string {
  const cap = layoutStepKey();
  return `${cap ? cap + ':' : ''}${inputJson(data)}:${optionKey(options)}:${inputJson(resolved)}`;
}

/** The key of a public request: data and options by content, and the resolved fields (type, theme, target ...). */
export function requestKey(data: object, options: object, resolved: object): string {
  return `${layoutKey(data, options)}:${inputJson(resolved)}`;
}

/**
 * One public table layout. A host that lays out again on stable data reads the stored result, and the
 * result it receives is a copy, so a caller's edits never reach a later one. The key reads the data,
 * the options and the resolved request fields again on each call, so an edit lays out again.
 * shortcut: retain 32 results per data object; a new result replaces the oldest.
 */
export function repeatedResult<T extends LayoutResult>(data: object, options: object, resolved: object, layout: () => T): T {
  return withPlanInputs(() => {
    const key = requestKey(data, options, resolved);
    let byKey = requestResults.get(data);
    if (!byKey) requestResults.set(data, byKey = new Map());
    if (byKey.size >= 32 && !byKey.has(key)) byKey.delete(byKey.keys().next().value!);
    if (!byKey.has(key)) byKey.set(key, layout());
    const result = byKey.get(key) as T;
    if (!result.refused && result.type === 'dimswitch') {
      const records = (result.derived as unknown as TableDerived).computedCells;
      if (privateCardRecords.has(records)) {
        const copies = new Map<object, unknown>();
        copyCardRecords(records, copies);
        return copyPlannedValue(result, copies);
      }
    }
    return copyPlannedValue(result);
  });
}
