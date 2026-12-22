/**
 * Every setting Boardplot once accepted and has since retired. A setting of one
 * chart type alone sits in that type's folder (`charts/<type>/retired.ts`), so
 * a chart entry links only its own; the rest are here.
 * A retired setting is accepted for good, so a spec or theme saved long ago
 * still draws: a rename draws as its successor, a removal is ignored, and
 * both warn `option-deprecated` with a JSON Patch that rewrites or removes
 * it. Only a key that never existed is refused.
 */

import { addWhereAbsent, toJsonPointer } from './diagnostics/jsonPatch';
import { ANNOTATIONS_RETIRED, CATEGORY_AXIS_SUPPORT, IGNORED_ON, IGNORED_OPTION_KEYS, LEGEND_REFUSED, schemaRefusedKeys, valueAxisOnly, valueAxisRefusal } from './schema/capability';
import { isRecord } from './normalize/optionShapes';
import type { LintWarning } from './types/scene';

type Scalar = string | number | boolean;

/**
 * A retired chart setting. `at` is its dotted place in the chart, from
 * `options` or `data`; `[]` steps into every item of an array. `values`
 * retires only those values, each mapped to its successor value or to
 * `null` when the value is removed; without it every value is retired.
 * `to` is the successor key as a chart path; without `to` and `values` the
 * key is removed, and `use` says what to use instead.
 */
export interface RetiredSetting {
  at: string;
  types?: readonly string[];
  values?: Readonly<Record<string, Scalar | null>>;
  to?: string;
  use?: string;
}

/**
 * The settings only some variants of a type draw. The request fills a default
 * variant only after this runs, and an alias such as dumbbell sets its variant
 * later too, so the rule reads both itself.
 */
export interface VariantRule {
  /**
   * The variants by their exact names; under any other text the rule does not run. The schema path accepts a variant in
   * any case and runs this again after conversion, so it warns there. React reads the raw text and draws another layout.
   */
  variants?: readonly string[];
  drop: (chart: {
    options: Record<string, unknown>;
    /** The authored variant; undefined when the options name none. */
    variant?: string;
    /** The authored type name, which can be an alias. */
    name: unknown;
  }, /** Drops the settings that are there, named by their path in the options, and warns for each. */
  ignore: (on: string, ...settings: string[]) => void) => void;
}

/** type -> the settings of that type alone, kept in its folder and linked by its core and its schemas. */
const OWN_SETTINGS = new Map<string, readonly RetiredSetting[]>();

/** Called by the registry when a chart's core or schemas register: the type's own retired settings join the shared ones. */
export function linkRetiredSettings(type: string, settings: readonly RetiredSetting[] | undefined): void {
  if (settings) OWN_SETTINGS.set(type, settings);
}

/** type -> the settings only some of its variants draw. */
const VARIANT_RULES = new Map<string, VariantRule>();

/** Adds the variant rule of a type beside its own retired settings and returns those alone: a chart definition is public and lists no rule. */
export function withVariantRule(type: string, rule: VariantRule, settings?: readonly RetiredSetting[]): readonly RetiredSetting[] | undefined {
  VARIANT_RULES.set(type, rule);
  return settings;
}

/** A shared row may list several places that share the rest of the row. */
type SharedRetiredSetting = Omit<RetiredSetting, 'at'> & { at: string | readonly string[] };

const RETIRED_NOTE_WORDS = new Set([
  'hatchedBaseNote', 'histogramAbout', 'histogramMethod', 'histogramRounded', 'histogramRuleCount', 'histogramRuleWidth', 'histogramSmallSample', 'histogramSnapped', 'mixedCoverage', 'mixedShares', 'nearZeroChange', 'nearZeroNote', 'rangeMidNote', 'rankFormat', 'rankMethod', 'rankRing', 'sensitivityNote', 'stackAverages', 'valuesNotBesideMarks', 'valuesNotOnColumns',
]);

const RETIRED_SETTINGS: readonly SharedRetiredSetting[] = [
  { at: 'options.animate', use: 'The SVG is static. Set options.interactive to add hover and focus semantics.' },
  { at: 'options.debug', use: 'Boardplot has no debug output.' },
  { at: 'options.secondaryAxis.acknowledge', use: "A combo line or area with axis: 'secondary' draws a second value scale and warns dual-axis." },
  { at: 'options.strings.highlight', use: 'A highlight is never a key entry.' },
  { at: 'options.strings.partialTotals', use: 'Set options.strings.knownPartsTotals to change the footer wording.' },
  { at: 'options.methodNote', types: ['box', 'choropleth', 'dot', 'histogram', 'likert', 'line', 'pareto', 'pvm', 'pyramid', 'scatter'],
    values: { true: null, false: null }, use: 'The method note is no longer printed.' },
  { at: 'options.notes.show.[]', values: { ranks: null } },
  { at: 'options.quadrants.axisNames', types: ['scatter'] },
  { at: 'options.target', values: { legacy: null }, use: "Set target to 'report', 'dashboard', 'slide' or 'print'." },
  // Unused options and data fields.
  { at: ['options.endpointLabelDefault', 'options.lineLabels'], types: ['line', 'combo'], use: 'Set seriesLabels and valueLabels.' },
  { at: 'options.eventLegendFootnotes', types: ['column', 'line', 'combo'] },
  { at: 'options.hover', types: ['line', 'combo', 'grid'], use: 'Hover is the hover prop of the React component.' },
  { at: 'options.labels.growth', types: ['combo'], to: 'options.dualAxis.growth' },
  { at: 'data.categories.[].total100', types: ['dot', 'butterfly', 'slope', 'variance', 'pie', 'heatmap', 'funnel'] },
  { at: ['data.categories.[].gapAfter', 'data.categories.[].breakAfter'], types: ['dot', 'butterfly', 'slope', 'variance', 'pie', 'heatmap', 'funnel', 'mekko'] },
  { at: 'data.series.[].direction', types: ['line', 'combo', 'slope', 'butterfly'] },
  { at: 'data.series.[].role', types: ['butterfly', 'heatmap'] },
  { at: 'data.series.[].fill', types: ['pie', 'heatmap'] },
  // Options with no reader on these types.
  // The grid row stands first: it takes the list before the general row reads it.
  { at: ['options.annotations', 'annotations'], types: ['grid'], use: 'A grid draws no annotation of its own. Set annotations on data.panels[] or data.template; each one draws inside its panel.' },
  { at: ['options.annotations', 'annotations'], types: ANNOTATIONS_RETIRED, use: 'This chart type draws no annotation of any kind.' },
  { at: 'options.strings.legendCount', use: 'No chart printed this wording.' },
  // Options whose only effect on these types was a warning that they do nothing.
  { at: 'options.categoryAxis.crossesBetween', types: ['column', 'combo'], use: 'Columns always sit in the middle of their bands.' },
  { at: 'options.fitFormats', types: ['table', 'dimswitch'], use: 'A figure prints the same text at every width, and its track widens to hold it. To print fewer digits, set a shorter format example.' },
];

/** Theme keys without a successor, dotted from the theme root, with what to use instead. */
export const RETIRED_THEME_KEYS: Readonly<Record<string, string>> = {
  'space.barGap': "No chart read it: bar and column gaps come from each chart's layout and its bandFraction option.",
  'type.eyebrow.case': 'KPI eyebrows and waffle panel labels print names as written; to keep capitals, write them in the name. '
    + 'Where the theme widened type.eyebrow.tracking for capitals, set type.eyebrow.tracking back or remove it: absent means no letter-spacing, and a name in mixed case reads too wide with capital tracking.',
  'table.weights.change': 'Change lines take regular weight.',
  chrome: 'The notes popover shadow is the token surface.panelShadow.',
  'motion.update': 'Transitions take motion.easing, hoverIntent, fade, travel and layout.',
  'motion.exit': 'Transitions take motion.easing, hoverIntent, fade, travel and layout.',
};

/** Theme presets by an old name: the successor, and whether it draws the same. */
export const RETIRED_PRESETS: Readonly<Record<string, { to: string; same: boolean }>> = {
  ibcs: { to: 'notation', same: true },
  'ibcs-dark': { to: 'notation-dark', same: true },
  consulting: { to: 'boardroom', same: false },
  'legacy-glass': { to: 'boardroom', same: false },
};

/** Palette names without a successor: the theme's own series draw. */
export const RETIRED_PALETTES: ReadonlySet<string> = new Set(['garnet', 'heritage']);

/**
 * A shallow copy on the node's own prototype, with its symbol marks. Every key
 * is defined fresh and writable, so a frozen source does not freeze the copy,
 * and defining (not assigning) keeps an own `__proto__` key off the prototype setter.
 */
function copyOf<T extends object>(node: T): T {
  const copy = Object.create(Object.getPrototypeOf(node)) as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(node)) {
    Object.defineProperty(copy, key, {
      value: (node as Record<PropertyKey, unknown>)[key], writable: true, configurable: true,
      enumerable: Object.prototype.propertyIsEnumerable.call(node, key),
    });
  }
  return copy as T;
}

/** `root` with the value at `path` replaced, or removed for `undefined`; objects on the way are copied, missing ones created. */
function setAt(root: unknown, path: readonly (string | number)[], value: unknown): unknown {
  const [key, ...rest] = path;
  const node = Array.isArray(root) ? [...root] : isRecord(root) ? copyOf(root) : {};
  const own = node as Record<PropertyKey, unknown>;
  const current = Object.hasOwn(own, key!) ? own[key!] : undefined;
  const next = rest.length ? setAt(current, rest, value) : value;
  if (next === undefined && Array.isArray(node) && typeof key === 'number') node.splice(key, 1);
  else if (next === undefined) delete own[key!];
  else if (Array.isArray(node)) own[key!] = next;
  else Object.defineProperty(own, key!, { value: next, writable: true, enumerable: true, configurable: true });
  return node;
}

function readAt(root: unknown, path: readonly (string | number)[]): unknown {
  return path.reduce<unknown>((node, key) => (Array.isArray(node) || isRecord(node)) && Object.hasOwn(node, key) ? (node as Record<PropertyKey, unknown>)[key] : undefined, root);
}

/** Every place `steps` reaches in `node` that holds a value. */
function places(node: unknown, steps: readonly string[], at: (string | number)[] = []): (string | number)[][] {
  if (steps.length === 0) return node === undefined ? [] : [at];
  const [step, ...rest] = steps;
  if (step === '[]') return Array.isArray(node) ? node.flatMap((item, index) => places(item, rest, [...at, index])) : [];
  return isRecord(node) && Object.hasOwn(node, step!) ? places(node[step!], rest, [...at, step!]) : [];
}

const quoted = (value: unknown) => typeof value === 'string' ? `'${value}'` : String(value);

/** The content parts a `labels` array can name. */
const LABEL_PARTS: readonly unknown[] = ['absolute', 'percent', 'category', 'series'];

/** The warning for a valueLabels mode on a stacked variant, which has no single value per category. */
export function valueLabelsIgnoredWarning(type: 'bar' | 'column', variant: string): LintWarning {
  return {
    code: 'option-ignored', severity: 'warn', field: ['options', 'valueLabels'],
    message: `options.valueLabels picks single values and applies to grouped ${type === 'column' ? 'columns' : 'bars'} only; variant '${variant}' has no single value per category, so it is ignored.`,
    suggest: 'Remove options.valueLabels.',
    fix: [{ op: 'remove', path: '/options/valueLabels' }],
  };
}

type Settle = (type: string, chart: { options?: unknown; data?: unknown }) => { chart: unknown; warnings: LintWarning[] };

/** A grid's explicit panels and its repeat template are charts of their own type: the chart with each settled, and their warnings pointed into it. */
function settlePanels(type: string, chart: unknown, settle: Settle, canonical: (name: string) => string | undefined): { next: unknown; warnings: LintWarning[] } {
  const warnings: LintWarning[] = [];
  let next = chart;
  const panels = type === 'grid' ? readAt(chart, ['data', 'panels']) : undefined;
  const nested: (string | number)[][] = [
    ...(Array.isArray(panels) ? panels.map((_, index) => ['data', 'panels', index]) : []),
    ...(type === 'grid' && isRecord(readAt(chart, ['data', 'template'])) ? [['data', 'template']] : []),
  ];
  for (const at of nested) {
    const panel = readAt(chart, at);
    const panelType = isRecord(panel) && typeof panel.type === 'string' ? canonical(panel.type) : undefined;
    if (panelType === undefined) continue;
    const settled = settle(panelType, panel as { options?: unknown; data?: unknown });
    if (settled.chart !== panel) next = setAt(next, at, settled.chart);
    for (const warning of settled.warnings) {
      warnings.push({ ...warning, field: [...at, ...warning.field!],
        ...(warning.fix && { fix: warning.fix.map(operation => ({ ...operation, path: toJsonPointer(at) + operation.path })) }) });
    }
  }
  return { next, warnings };
}

/** A chart copy without settings its type ignores, with one remove warning per setting. */
export function ignoreChartSettings<C extends { options?: unknown; data?: unknown }>(
  type: string, chart: C, canonical: (name: string) => string | undefined = (name) => name,
): { chart: C; warnings: LintWarning[] } {
  let { next, warnings } = settlePanels(type, chart, (panelType, panel) => ignoreChartSettings(panelType, panel, canonical), canonical);
  if (!isRecord(chart.options)) return { chart: next as C, warnings };
  // These keys were left out of SVG ids before they became retired settings.
  for (const key of ['animate', 'debug']) {
    if (readAt(chart, ['options', key]) !== undefined) next = setAt(next, ['options', key], undefined);
  }
  // An empty secondaryAxis config draws like an omitted one, including after its retired flag is removed.
  if (Object.hasOwn(chart.options, 'secondaryAxis') && isRecord(chart.options.secondaryAxis)) {
    const path = ['options', 'secondaryAxis'];
    const axis = chart.options.secondaryAxis;
    if (Reflect.ownKeys(axis).every(key => key === 'acknowledge')) next = setAt(next, path, undefined);
    else if (Object.hasOwn(axis, 'acknowledge')) next = setAt(next, [...path, 'acknowledge'], undefined);
  }
  const ignore = (field: string[], severity: 'warn' | 'info' = 'warn', on: string = type, does?: string) => {
    next = setAt(next, field, undefined);
    const dotted = field.join('.');
    warnings.push({ code: 'option-ignored', severity, field,
      message: `${dotted} has no effect on ${on} and is ignored.${does ? ` ${does}` : ''}`,
      suggest: `Remove ${dotted}.`, fix: [{ op: 'remove', path: toJsonPointer(field) }] });
  };
  for (const [path, { types, does }] of Object.entries(IGNORED_ON)) {
    const field = ['options', ...path.split('.')];
    const value = readAt(chart, field);
    // A sub-key the schema refuses keeps its refusal (valueAxis.break on a grid).
    const refused = isRecord(value) && path === 'valueAxis' && schemaRefusedKeys(type).valueAxis.some((key) => value[key] !== undefined);
    if (types.includes(type) && value !== undefined && !refused) ignore(field, 'warn', type, does);
  }
  // Most requests carry none of these settings, so each block reads its table only for a setting that is there.
  const currentOptions = readAt(next, ['options']) as Record<string, unknown>;
  const authored = Object.keys(currentOptions);
  if (authored.some((key) => IGNORED_OPTION_KEYS.has(key))) {
    for (const key of schemaRefusedKeys(type).options) {
      if (IGNORED_OPTION_KEYS.has(key) && currentOptions[key] !== undefined) {
        const title = key === 'categoryAxis' && readAt(currentOptions[key], ['title']) !== undefined;
        ignore(['options', key], 'warn', type, title ? CATEGORY_AXIS_SUPPORT : undefined);
      }
    }
  }
  const axis = chart.options.valueAxis;
  if (isRecord(axis)) {
    let dropped = false;
    for (const key of ['show', 'gridlines']) {
      if (axis[key] === undefined || valueAxisRefusal(type, key) === undefined) continue;
      ignore(['options', 'valueAxis', key], axis[key] === false ? 'info' : 'warn');
      dropped = true;
    }
    if ((dropped || valueAxisOnly(type)?.keys.length === 0) && Object.keys(readAt(next, ['options', 'valueAxis']) as object).length === 0) {
      next = setAt(next, ['options', 'valueAxis'], undefined);
    }
  }
  const legend = chart.options.legend;
  if (legend !== undefined && (LEGEND_REFUSED.includes(type) || (type === 'slope' && (legend === 'none' || legend === 'auto')))) {
    ignore(['options', 'legend'], legend === 'none' || legend === 'auto' ? 'info' : 'warn');
  }
  // Remove an ignored label mode before the chart's SVG ids are computed too.
  if (type === 'bar' || type === 'column') {
    const options = readAt(next, ['options']) as Record<string, unknown>;
    const variant = columnVariant(type, options);
    if (options.valueLabels !== undefined && options.valueLabels !== 'all' && typeof variant === 'string' && variant !== 'grouped') {
      next = setAt(next, ['options', 'valueLabels'], undefined);
      warnings.push(valueLabelsIgnoredWarning(type, variant));
    }
  }
  const rule = VARIANT_RULES.get(type);
  const options = readAt(next, ['options']) as Record<string, unknown>;
  const variant = typeof options.variant === 'string' ? options.variant : undefined;
  if (rule && (variant === undefined || !rule.variants || rule.variants.includes(variant))) {
    rule.drop({ options, variant, name: (chart as { type?: unknown }).type }, (on, ...settings) => {
      for (const setting of settings) {
        const path = setting.split('.'), annotations = setting === 'annotations';
        if (!annotations && options[path[0]!] === undefined) continue;
        // Root annotations enter the options later in the request. An empty list draws what no list draws and warns nothing.
        for (const field of annotations ? [['options', ...path], path] : [['options', ...path]]) {
          const value = readAt(next, field);
          if (value !== undefined && !(annotations && Array.isArray(value) && value.length === 0)) ignore(field, 'warn', `${type} ${on}`);
        }
      }
    });
  }
  return { chart: next as C, warnings };
}

/**
 * The chart's options and data with every retired setting rewritten to its
 * successor or removed, and one `option-deprecated` warning for each.
 * Unused settings are removed with `option-ignored`. The input is never
 * changed: an edited object is a copy. `type` is canonical.
 */
export function retireChartSettings<C extends { options?: unknown; data?: unknown }>(
  type: string, chart: C, canonical: (name: string) => string | undefined = (name) => name,
  reportRetained = true,
): { chart: C; warnings: LintWarning[] } {
  let { next, warnings } = settlePanels(type, chart, (panelType, panel) => retireChartSettings(panelType, panel, canonical, reportRetained), canonical);
  const strings = readAt(next, ['options', 'strings']);
  const retiredWords = isRecord(strings) ? Object.keys(strings).filter(key => RETIRED_NOTE_WORDS.has(key)) : [];
  const settings = retiredWords.length ? [...RETIRED_SETTINGS, {
    at: retiredWords.map(key => `options.strings.${key}`),
  } satisfies SharedRetiredSetting] : RETIRED_SETTINGS;
  for (const entry of [...settings, ...OWN_SETTINGS.get(type) ?? []]) {
    if (entry.types && !entry.types.includes(type)) continue;
    for (const path of [entry.at].flat()) for (const at of places(next, path.split('.')).reverse()) {
      const value = readAt(next, at);
      // An empty annotation list draws what no list draws: it goes without a warning.
      if (ANNOTATIONS_RETIRED.includes(type) && at.at(-1) === 'annotations' && Array.isArray(value) && value.length === 0) { next = setAt(next, at, undefined); continue; }
      const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
      if (entry.values && !(scalar && Object.hasOwn(entry.values, String(value)))) continue;
      const successor = entry.values ? entry.values[String(value)] : value;
      const target = entry.to?.split('.') ?? at;
      const dotted = at.join('.');
      const what = entry.values ? `${dotted} ${quoted(value)}` : dotted;
      const path = toJsonPointer(at);
      // A successor the author already set wins over the retired setting.
      const taken = entry.to !== undefined && readAt(next, target) !== undefined;
      if (successor === null || (!entry.values && !entry.to) || taken) {
        next = setAt(next, at, undefined);
        warnings.push({ code: 'option-deprecated', severity: 'warn', field: at,
          message: `${what} is retired and ignored.`,
          suggest: [`Remove ${dotted}.`, ...(taken ? [`${entry.to} is set and wins.`] : entry.use ? [entry.use] : [])].join(' '),
          fix: [{ op: 'remove', path }] });
      } else if (entry.to === undefined) {
        next = setAt(next, at, successor);
        warnings.push({ code: 'option-deprecated', severity: 'warn', field: at,
          message: `${what} is renamed ${quoted(successor)}.`,
          suggest: `Set ${dotted} to ${quoted(successor)}.`,
          fix: [{ op: 'test', path, value }, { op: 'replace', path, value: successor }] });
      } else {
        const without = setAt(next, at, undefined);
        next = setAt(without, target, successor);
        const now = `${entry.to}${entry.values ? ` ${quoted(successor)}` : ''}`;
        warnings.push({ code: 'option-deprecated', severity: 'warn', field: at,
          message: `${what} is renamed ${now}.`,
          suggest: `Replace ${dotted} with ${entry.to}: ${JSON.stringify(successor)}.`,
          // The add lands at the deepest parent the spec has, carrying the missing objects.
          fix: [{ op: 'remove', path }, ...addWhereAbsent(without, [{ op: 'replace', path: toJsonPointer(target), value: successor }])] });
      }
    }
  }
  // Schema takes any string as a part, and a part no chart reads drew an empty label. `value` means
  // the number; with no part left the kind draws its default content.
  const labels = readAt(next, ['options', 'labels']);
  for (const [kind, content] of Object.entries(isRecord(labels) ? labels : {})) {
    if (!Array.isArray(content) || content.every(part => LABEL_PARTS.includes(part))) continue;
    const at = ['options', 'labels', kind];
    const dotted = at.join('.');
    const unread = content.filter(part => !LABEL_PARTS.includes(part));
    const kept = [...new Set(content.map(part => part === 'value' ? 'absolute' : part).filter(part => LABEL_PARTS.includes(part)))];
    next = setAt(next, at, kept.length > 0 ? kept : undefined);
    const path = toJsonPointer(at);
    warnings.push({ code: 'option-deprecated', severity: 'warn', field: at,
      message: `${dotted} has ${unread.map(quoted).join(', ')}, which is not a label part. The parts are absolute, percent, category and series.`,
      suggest: kept.length > 0 ? `Set ${dotted} to ${JSON.stringify(kept)}.` : `Remove ${dotted} for the default label, or set one of the parts.`,
      fix: kept.length > 0 ? [{ op: 'test', path, value: content }, { op: 'replace', path, value: kept }] : [{ op: 'remove', path }] });
  }
  const ignored = ignoreChartSettings(type, next as C, canonical);
  // Keep the option in the request so the SVG id stays the same.
  const options = ignored.chart.options;
  if (reportRetained && type === 'waterfall' && isRecord(options) && options.variant === 'horizontal' && options.axisTitles !== undefined) {
    warnings.push({
      code: 'option-ignored', severity: 'warn', field: ['options', 'axisTitles'],
      message: 'options.axisTitles has no effect on a horizontal waterfall.',
      suggest: "Remove options.axisTitles or set options.variant to 'vertical' to show an axis title.",
    });
  }
  if (reportRetained) {
    if (isRecord(options)) warnings.push(...unreadLabelKind(type, options));
    warnings.push(...unreadCellFill(type, next, isRecord(options) ? options.variant : undefined));
  }
  return { chart: ignored.chart, warnings: [...warnings, ...ignored.warnings] };
}

/** A column or bar chart names its values labels.point when grouped and labels.segment when stacked; the other word alone changes nothing there. */
function unreadLabelKind(type: string, options: Record<string, unknown>): LintWarning[] {
  const { labels } = options;
  if ((type !== 'column' && type !== 'bar') || !isRecord(labels)) return [];
  const variant = columnVariant(type, options) ?? 'grouped';
  const [unread, read] = variant === 'grouped' ? ['segment', 'point'] : variant === 'stacked' || variant === 'stacked100' ? ['point', 'segment'] : [];
  if (!unread || labels[unread] === undefined || labels[read!] !== undefined) return [];
  const at = ['options', 'labels'];
  return [{
    code: 'option-ignored', severity: 'warn', field: [...at, unread],
    message: `options.labels.${unread} has no effect on ${type} variant '${variant}'; its values are labels.${read}.`,
    suggest: `Set options.labels.${read} instead.`,
    fix: [{ op: 'remove', path: toJsonPointer([...at, unread]) }, { op: 'add', path: toJsonPointer([...at, read!]), value: labels[unread] }],
  }];
}

/** One warning for the fill of single values on the marks that take one colour per series, a reference series among them. */
function unreadCellFill(type: string, chart: unknown, variant: unknown): LintWarning[] {
  const whole = ['line', 'slope', 'funnel', 'waffle'].includes(type) || (type === 'bar' && variant === 'tornado');
  const series = whole || ['column', 'bar', 'combo', 'mekko', 'variance'].includes(type) ? readAt(chart, ['data', 'series']) : undefined;
  if (!Array.isArray(series)) return [];
  for (const [index, item] of series.entries()) {
    if (!isRecord(item) || !Array.isArray(item.values)) continue;
    const reference = !whole && item.role === 'reference';
    if (!whole && !reference && (type !== 'combo' || (item.kind ?? 'column') === 'column')) continue;
    const at = item.values.findIndex(cell => isRecord(cell) && (cell.fill ?? (isRecord(cell.value) && cell.value.fill)));
    if (at < 0) continue;
    const field = ['data', 'series', index, 'values', at, ...(isRecord(item.values[at].value) ? ['value'] : []), 'fill'];
    return [{
      code: 'option-ignored', severity: 'warn', field,
      message: `${field.join('.')} has no effect: a ${reference ? 'reference series' : type === 'combo' ? 'combo line' : type === 'bar' ? 'tornado' : type} does not colour a single value.`,
      suggest: `Remove the fill${(type === 'slope' && variant === 'diverging') || (reference && type !== 'column' && type !== 'combo') ? '' : ', or set data.series[].fill to colour the whole series'}.`,
    }];
  }
  return [];
}

/** The variant a column or bar spec asks for; a column with valueAxis.percent stacks to 100%. */
function columnVariant(type: string, options: Record<string, unknown>): unknown {
  return type === 'column' && isRecord(options.valueAxis) && options.valueAxis.percent ? 'stacked100' : options.variant;
}

/**
 * The theme without its retired keys, and the dotted path of each key it
 * dropped. The input is never changed.
 */
export function withoutRetiredThemeKeys<T>(theme: T): { theme: T; found: string[] } {
  const found = Object.keys(RETIRED_THEME_KEYS).filter(dotted => places(theme, dotted.split('.')).length > 0);
  return { theme: found.reduce<unknown>((next, dotted) => setAt(next, dotted.split('.'), undefined), theme) as T, found };
}

/** The warning for a retired theme key found under `root` (segments of the field). */
export function retiredThemeKeyWarning(dotted: string, root: readonly (string | number)[]): LintWarning {
  const field = [...root, ...dotted.split('.')];
  return {
    code: 'option-deprecated', severity: 'warn', field,
    message: `Theme key ${dotted} is retired and ignored.`,
    suggest: `Remove ${dotted}. ${RETIRED_THEME_KEYS[dotted]}`,
    fix: [{ op: 'remove', path: toJsonPointer(field) }],
  };
}
