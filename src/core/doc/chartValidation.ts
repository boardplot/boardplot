import * as z from 'zod';
import { requireDeferred } from '../deferred';
import { isRecord } from '../lint/shared';
import { canonicalChartType, catalogueOptionsSchemas, chartInputName, getChartSchemas } from '../registry';
import { caseInsensitiveValue, inputConversion, replaceInputValue } from '../inputConversion';
import { parseWithInputConversions } from '../schema/inputConversions';
import { schemaNodeAtPath, type JsonSchemaNode } from '../schema/nodes';
import { annotationSchema, baseOptionsSchema, diagnosedSafeParse } from '../schema/shared';
import { LABEL_KINDS } from '../schema/capability';
import { ownedDocumentCopy } from './ownedDocumentCopy';
import { completeChartDiagnostic } from './diagnostics';
import type { DocChart, BoardplotDoc, DocumentEnvelope } from './document';
import { diagramKindError } from '../schema/diagramKind';
import type { DiagramData, DiagramOptions } from '../types/diagram';
import { pushAll } from '../arrays';
import { timeAnnotationAnchors } from '../timeAnchors';
import { retireChartSettings } from '../retired';
import { normalizeOptionShapes } from '../normalize/optionShapes';
import { formatNotExampleWarning } from '../formatSpec';

export type Definition = NonNullable<ReturnType<typeof getChartSchemas>>;

/**
 * Every chart type one chart's validation consults: its own, and for a grid
 * the type of every panel and template the sweep walks, nested grids
 * included. A caller that loads schemas on demand needs all of them before
 * it validates — one missing panel type would silently drop that panel's
 * refusals. The data is raw here, so anything shape-odd is skipped, exactly
 * as the sweep itself skips it.
 */
/**
 * `canonical` resolves an alias such as `facets` to its type. The default asks
 * the registry, which serves the synchronous parse with the catalogue loaded;
 * a caller that loads schemas on demand passes its own static table, because
 * this runs before any schema has arrived.
 */
export function referencedChartTypes(
  type: string, data: unknown, canonical: (name: string) => string | undefined = canonicalChartType,
): string[] {
  return [...new Set([type, ...gridPanelOptionTargets(type, data, '', ['data'], canonical).map((target) => target.type)])];
}

/** Validate authored chart input without running layout or registering charts. */
export function validateChartInput(
  doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope,
  dataOwnership: 'document' | 'schema' = 'document',
) {
  const errorsBefore = envelope.errors.length;
  const warningsBefore = envelope.warnings.length;
  try {
    return parseChartInput(doc, chart, envelope, dataOwnership);
  } finally {
    let checkedFormats: Set<string> | undefined;
    for (let index = errorsBefore; index < envelope.errors.length; index++) {
      const error = completeChartDiagnostic(doc, chart, envelope.errors[index]!);
      envelope.errors[index] = error;
      // A refused format never reaches the request's format diagnostics.
      const example = error.code === 'invalid-format' ? error.received?.value : undefined;
      if (typeof example === 'string' && !checkedFormats?.has(example)) {
        (checkedFormats ??= new Set()).add(example);
        const warning = formatNotExampleWarning(example);
        if (warning) envelope.warnings.push({ ...warning, path: error.path, displayPath: error.displayPath, received: error.received, docs: error.docs });
      }
    }
    for (let index = warningsBefore; index < envelope.warnings.length; index++) {
      envelope.warnings[index] = completeChartDiagnostic(doc, chart, envelope.warnings[index]!);
    }
  }
}

function parseChartInput(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, dataOwnership: 'document' | 'schema') {
  // The one choke point every verb lays out through, so the ownership
  // boundary lives here too: callers rebuild chart objects with ordinary
  // literals (theme/size/interactive overrides), and zod would read their
  // absent optional keys off a polluted prototype chain.
  // Library data is a JavaScript model, as in a registered normalizer. Keep
  // its schema output; document transports retain their JSON ownership guard.
  if (dataOwnership === 'document') chart = ownedDocumentCopy(chart);
  // Unknown case spellings are refused names; exact names keep their alias defaults.
  for (const [field, authored] of [
    [['type'], chart.type],
    ...gridPanelOptionTargets(chart.type, chart.data, '').map(target => [[...target.segments.slice(0, -1), 'type'], target.type]),
  ] as [((string | number)[]), string][]) {
    const name = chartInputName(authored) ?? (field.length > 1 ? caseInsensitiveValue(authored, ['text', 'legend']) : undefined);
    if (name === undefined || name === authored) continue;
    chart = replaceInputValue(chart, field, name);
    envelope.warnings.push(inputConversion(field, authored, name));
  }
  const def = getChartSchemas(chart.type);
  if (!def) {
    requireDeferred('spec-details').refuseType(chart, envelope);
    return null;
  }
  // A retired setting draws as its successor or is dropped, and warns; only a key that never existed is refused below.
  const shaped = normalizeOptionShapes(def.type, chart, canonicalChartType);
  chart = shaped.chart;
  pushAll(envelope.warnings, shaped.warnings);
  // The request reports ignored settings that must stay in the options.
  const retired = retireChartSettings(def.type, chart, canonicalChartType, false);
  chart = retired.chart;
  pushAll(envelope.warnings, retired.warnings);
  if (def.type === 'pie' && (chart.type === 'donut' || chart.type === 'doughnut') && chart.options?.doughnut === undefined) {
    envelope.warnings.push({
      code: 'doughnut-option-missing', severity: 'warn', field: ['options', 'doughnut'],
      message: `The '${chart.type}' alias draws a solid pie when options.doughnut is missing.`,
      suggest: 'Set options.doughnut to 0.55 to draw a hole.',
    });
  }
  // Options are validated against the chart's schema; unknown keys are refused
  const optParse = parseWithInputConversions(
    def.optionsSchema as z.ZodType,
    // Apply alias values while its authored type is still available. The
    // owned copy keeps inherited optional keys out of the schema parse.
    ownedDocumentCopy({ ...def.aliasDefaults?.[chart.type], ...chart.options }),
    ['options'],
  );
  const optResult = optParse.result;
  if (optParse.warnings.length) chart = { ...chart, options: optParse.input as Record<string, unknown> };
  pushAll(envelope.warnings, optParse.warnings);
  // An explicit mode selects its data branch from the already-loaded schemas.
  const selectedMode = Object.entries(def.dataSchemaByOption ?? {})
    .find(([option]) => chart.options && Object.hasOwn(chart.options, option));
  const selectedSchema = selectedMode?.[1];
  const dataSchema = selectedSchema ?? def.dataSchema as z.ZodType;
  const dataParse = parseWithInputConversions(dataSchema, chart.data, ['data']);
  const dataResult = dataParse.result;
  if (dataParse.warnings.length) chart = { ...chart, data: dataParse.input };
  pushAll(envelope.warnings, dataParse.warnings);
  if (!dataResult.success || !optResult.success) {
    requireDeferred('spec-details').refuseInput(doc, chart, envelope, def, { optResult, dataResult, selectedMode, dataSchema });
    return null;
  }
  // ownedDocumentCopy on the parse OUTPUTS too: zod assembles ordinary
  // objects, and layout reads absent optional keys off them — an inherited
  // `labels: false` changed a clean render's bytes until these copies.
  const parsedOptions = ownedDocumentCopy(optResult.data as Record<string, unknown>);
  if (validateOptionKeys(doc, chart, envelope, def, dataResult.data, parsedOptions)) return null;
  if (def.type === 'diagram') {
    const error = diagramKindError((dataResult.data as DiagramData).nodes, parsedOptions as unknown as DiagramOptions);
    if (error) {
      envelope.errors.push(completeChartDiagnostic(doc, chart, {
        code: error.code, message: error.message, suggest: error.suggest,
      }, error.segments));
      return null;
    }
  }

  // Annotations validated against the shared shape first, then the chart's own options schema.
  if (chart.annotations !== undefined) {
    const time = def.type === 'line' && (parsedOptions.xAxis as { type?: string } | undefined)?.type === 'time';
    const annParse = parseWithInputConversions(z.array(annotationSchema), time ? chart.annotations.map(timeAnnotationAnchors) : chart.annotations, ['annotations']);
    const annResult = annParse.result;
    if (!annResult.success) {
      requireDeferred('spec-details').refuseAnnotations(doc, chart, envelope, def.type, annResult.error);
      return null;
    }
    // A built-in object with the shared annotation field accepts this key. Its own refinements still run below.
    const schema = def.optionsSchema;
    const sharedAnnotations = catalogueOptionsSchemas.has(schema) && schema instanceof z.ZodObject
      && schema.shape.annotations === baseOptionsSchema.shape.annotations && schema.meta() === undefined;
    if (sharedAnnotations || optionsTake(def.type, 'annotations')) {
      const mergedOptions = ownedDocumentCopy({ ...def.aliasDefaults?.[chart.type], ...chart.options, annotations: ownedDocumentCopy(annResult.data) });
      const typeAnnResult = diagnosedSafeParse(def.optionsSchema as z.ZodType, mergedOptions);
      if (!typeAnnResult.success && requireDeferred('spec-details').refuseTypeAnnotations(doc, chart, envelope, def, mergedOptions, typeAnnResult.error)) return null;
    }
    pushAll(envelope.warnings, annParse.warnings);
    if (time || annParse.warnings.length) chart = { ...chart, annotations: ownedDocumentCopy(annResult.data) };
  }

  if (def.type !== 'line') {
    const errorsBefore = envelope.errors.length;
    for (const [base, raw] of [[['annotations'], chart.annotations], [['options', 'annotations'], parsedOptions.annotations]] as const) {
      if (!Array.isArray(raw)) continue;
      raw.forEach((annotation, index) => {
        if (!isRecord(annotation) || annotation.kind !== 'valueLine' || (annotation.value ?? 'mean') !== 'mean') return;
        for (const field of ['seriesId', 'from', 'to']) if (annotation[field] !== undefined) envelope.errors.push(completeChartDiagnostic(doc, chart, {
          code: 'valueline-scope-unsupported', message: 'Scoped means are line-only; this chart cannot compute the requested scope.',
          suggest: 'Remove seriesId/from/to for the whole-chart mean, or use type line for a scoped mean.',
        }, [...base, index, field]));
      });
    }
    if (envelope.errors.length > errorsBefore) return null;
  }
  return { chart, definition: def, data: dataOwnership === 'schema' ? dataResult.data : ownedDocumentCopy(dataResult.data), options: parsedOptions };
}

function validateOptionKeys(
  doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope,
  def: Definition, data: unknown, parsedOptions: Record<string, unknown>,
): boolean {
  let hasInvalidOption = sweepStrippedOptionKeys(
    envelope,
    chart.options ?? {},
    parsedOptions,
    def.optionsSchema as z.ZodType,
    `chart '${chart.name}'`,
    `charts[${chart.name}].options`,
    { doc, chart, segments: ['options'] },
    def.type,
  );

  // Grid panels carry per-child options inside DATA, where the sweep above
  // cannot see them. Keys zod silently STRIPS get the same near-miss/ignored
  // split, per panel, with the panel spelled out in message and path.
  for (const target of gridPanelOptionTargets(def.type, data, `charts[${chart.name}].data`)) {
    const where = `chart '${chart.name}' ${target.label}`;
    const panelDef = getChartSchemas(target.type);
    if (!panelDef) {
      // 'text' and 'legend' composition panels take no options at all; a key
      // authored there would vanish with zero trace, so each is refused.
      if (target.type === 'text' || target.type === 'legend') {
        if (Object.keys(target.options).length > 0) {
          hasInvalidOption = true;
          requireDeferred('spec-details').refusePanelOptions(doc, chart, envelope, target);
        }
      }
      continue;
    }
    const schema = panelDef.optionsSchema as z.ZodType;
    // The grid hands every panel its slot size and drops the standalone
    // canvas bound (isPanelSlotSizedIssue). A margin wider than the default
    // canvas must not cost the parse output, or nested keys go unjudged, so
    // a failed parse retries on a canvas no margin fills.
    const parse = (options: unknown) => {
      const result = schema.safeParse(options);
      return result.success || !isRecord(options)
        ? result
        : schema.safeParse(ownedDocumentCopy({ ...options, size: { width: Number.MAX_VALUE, height: Number.MAX_VALUE } }));
    };
    let panelResult = parse(target.options);
    // A repeat template's raw options fail on their '$dimension' placeholder;
    // bound to a slice value they parse, so nested keys are judged too.
    for (const value of panelResult.success ? [] : target.slices?.values ?? []) {
      const bound = parse(substitutePlaceholder(target.options, target.slices!.placeholder, value));
      if (bound.success) { panelResult = bound; break; }
    }
    // Option VALUES are the schema layer's job: grid composition forwards
    // every child refusal off the NORMALIZED panels, so a failed re-parse of
    // the raw authored object here proves nothing. This sweep hunts the one
    // thing zod never reports, silently STRIPPED keys; without a parse output
    // it checks the authored keys against the schema's own key list instead.
    hasInvalidOption =
      sweepStrippedOptionKeys(
        envelope,
        target.options,
        panelResult.success ? (panelResult.data as Record<string, unknown>) : undefined,
        schema,
        where,
        target.path,
        { doc, chart, segments: target.segments },
        canonicalChartType(target.type) ?? target.type,
      ) || hasInvalidOption;
  }
  return hasInvalidOption;
}



export interface PanelOptionTarget {
  type: string;
  options: Record<string, unknown>;
  /** Envelope path of the panel's options object, e.g. charts[g].data.panels.0.options */
  path: string;
  segments: (string | number)[];
  /** Human location for messages: "panel 'kpi'", "panel 2", or "template". */
  label: string;
  /** A repeat template's placeholder and the slice values it binds. */
  slices?: { placeholder: string; values: string[] };
}

/** The grid's slice binding (grid/normalize.ts substitute): every placeholder in every string, keys untouched. */
function substitutePlaceholder(value: unknown, placeholder: string, replacement: string): unknown {
  if (typeof value === 'string') return value.split(placeholder).join(replacement);
  if (Array.isArray(value)) return value.map((item) => substitutePlaceholder(item, placeholder, replacement));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitutePlaceholder(item, placeholder, replacement)]));
  return value;
}

/**
 * The authored options objects inside a grid document, one per chart panel,
 * template options once for the repeat form, nested explicit grids walked
 * through. Repeat templates of type 'grid' stop at the template's own options
 * on purpose: their bySlice map may carry slices the repeat never binds, and
 * sweeping unused slices would hard-error content the document never renders.
 * Structure the schema did not vouch for is skipped, not thrown on: this runs
 * after a successful dataSchema parse, so anything shape-odd here is a nested
 * document the schema layer already owns.
 */
export function gridPanelOptionTargets(
  chartType: string, data: unknown, basePath: string, segments: (string | number)[] = ['data'],
  canonical: (name: string) => string | undefined = canonicalChartType,
): PanelOptionTarget[] {
  if ((canonical(chartType) ?? chartType) !== 'grid' || !isRecord(data)) return [];
  const targets: PanelOptionTarget[] = [];
  // Object.hasOwn before every branch and member read: an inherited 'panels'
  // gadget would reroute repeat data into the explicit walk and skip the
  // authored template, and inherited 'options'/'data' would sweep
  // environment-supplied objects as document content.
  if (Object.hasOwn(data, 'panels') && Array.isArray(data.panels)) {
    data.panels.forEach((panel, index) => {
      if (!isRecord(panel) || typeof panel.type !== 'string') return;
      const options = Object.hasOwn(panel, 'options') && isRecord(panel.options) ? panel.options : {};
      targets.push({
        type: panel.type,
        options,
        path: `${basePath}.panels.${index}.options`,
        segments: [...segments, 'panels', index, 'options'],
        label: typeof panel.id === 'string' ? `panel '${panel.id}'` : `panel ${index}`,
      });
      pushAll(targets, gridPanelOptionTargets(
          panel.type,
          Object.hasOwn(panel, 'data') ? panel.data : undefined,
          `${basePath}.panels.${index}.data`,
          [...segments, 'panels', index, 'data'],
          canonical,
        ));
    });
    return targets;
  }
  if (!Object.hasOwn(data, 'template')) return targets;
  const template = data.template;
  if (!isRecord(template) || typeof template.type !== 'string') return targets;
  const repeat = Object.hasOwn(data, 'repeat') && isRecord(data.repeat) ? data.repeat : undefined;
  const sliceValues = repeat && Array.isArray(repeat.values) ? repeat.values.filter((value): value is string => typeof value === 'string') : [];
  targets.push({
    type: template.type,
    options: Object.hasOwn(template, 'options') && isRecord(template.options) ? template.options : {},
    path: `${basePath}.template.options`,
    segments: [...segments, 'template', 'options'],
    label: 'template',
    ...(repeat && typeof repeat.dimension === 'string' ? { slices: { placeholder: `$${repeat.dimension}`, values: sliceValues } } : {}),
  });
  // Descend through the slices the repeat actually binds: repeat.values
  // names what the document renders, so their panel options get the same
  // sweep as explicit panels. Unused bySlice entries stay unswept — content
  // the document never renders must not block it.
  const templateData =
    Object.hasOwn(template, 'data') && isRecord(template.data) ? template.data : undefined;
  const bySlice =
    templateData && Object.hasOwn(templateData, 'bySlice') && isRecord(templateData.bySlice)
      ? templateData.bySlice
      : undefined;
  if (repeat && bySlice && Array.isArray(repeat.values)) {
    for (const value of repeat.values) {
      if (typeof value !== 'string' || !Object.hasOwn(bySlice, value)) continue;
      pushAll(targets, gridPanelOptionTargets(
          template.type,
          bySlice[value],
          `${basePath}.template.data.bySlice.${value}`,
          [...segments, 'template', 'data', 'bySlice', value],
          canonical,
        ));
    }
  }
  return targets;
}

/** An authored option key the parse did not keep, with the label kinds the type reads when it is one of those. */
export interface StrippedKey { path: (string | number)[]; known?: readonly string[] }

/**
 * Every authored option key the parse did not keep, at any depth, is refused
 * with unknown-option. zod strips an unknown key from a plain object
 * without a word, so a typo anywhere in the options draws the default; a
 * strict object refuses the same key. One rule covers both: the finding
 * names the nearest key that object takes, as a rename when it is close.
 * One body for the doc-level and the grid panel sweep so the vocabulary
 * cannot diverge. Object.hasOwn, not `in`: an authored key like 'toString'
 * is on the prototype of every parse result and would slip the sweep.
 */
function sweepStrippedOptionKeys(
  envelope: DocumentEnvelope,
  authored: Record<string, unknown>,
  parsed: Record<string, unknown> | undefined,
  schema: z.ZodType,
  where: string,
  pathBase: string,
  source: { doc: BoardplotDoc; chart: DocChart; segments: (string | number)[] },
  type: string,
): boolean {
  // Without a parse output (the raw re-parse failed on a value the schema
  // layer already owns), a top-level key counts as kept when the schema declares it.
  const declaredKeys =
    parsed === undefined
      ? new Set(Object.keys((z.toJSONSchema(schema, { io: 'input' }) as JsonSchemaNode).properties ?? {}))
      : undefined;
  const stripped: StrippedKey[] = (parsed === undefined
    ? Object.keys(authored).filter((key) => !declaredKeys!.has(key)).map((key) => [key])
    : strippedKeys(authored, parsed)).map((path) => ({ path }));
  // The labels map keeps every key through the parse; each type reads its own kinds.
  const kinds = LABEL_KINDS[type];
  const labels = Object.hasOwn(authored, 'labels') ? authored.labels : undefined;
  if (kinds && isRecord(labels)) {
    for (const key of Object.keys(labels)) {
      if (labels[key] !== undefined && !kinds.includes(key)) stripped.push({ path: ['labels', key], known: kinds });
    }
  }
  if (stripped.length > 0) requireDeferred('spec-details').refuseStrippedKeys(stripped, envelope, authored, schema, where, pathBase, source, type);
  return stripped.length > 0;
}

/** Paths of the authored keys missing from the parse output, objects and arrays walked in step. */
function strippedKeys(authored: unknown, parsed: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(authored)) {
    if (!Array.isArray(parsed) || parsed.length !== authored.length) return [];
    return authored.flatMap((item, index) => strippedKeys(item, parsed[index], [...path, index]));
  }
  if (!isRecord(authored) || !isRecord(parsed)) return [];
  return Object.keys(authored).flatMap((key) => {
    // An explicit undefined (a React prop) authors nothing.
    if (authored[key] === undefined) return [];
    if (!Object.hasOwn(parsed, key)) return [[...path, key]];
    return strippedKeys(authored[key], parsed[key], [...path, key]);
  });
}

/** The option keys of each chart type, read once: building the JSON schema for them takes tens of milliseconds. */
const optionKeysByType = new Map<string, ReadonlySet<string>>();

/** Whether the options schema of a chart type (or alias) lists `key`; false for an unknown type. */
export function optionsTake(type: string, key: string): boolean {
  let keys = optionKeysByType.get(type);
  if (!keys) {
    const def = getChartSchemas(type);
    // An unknown type is not cached: a schema chunk may register later.
    if (!def) return false;
    keys = new Set(expectedObjectKeys(def.optionsSchema as z.ZodType, []));
    optionKeysByType.set(type, keys);
  }
  return keys.has(key);
}

/** The keys the object at `path` accepts; a key it refuses by name (`not: {}`) is not one of them. */
export function expectedObjectKeys(schema: z.ZodType, path: readonly (string | number)[]): string[] {
  const keys = new Set<string>();
  for (const node of schemaNodeAtPath(schema, path)) {
    for (const branch of [node, ...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) {
      for (const [key, child] of Object.entries(branch.properties ?? {})) if (!refusedNode(child)) keys.add(key);
      // A record with fixed keys ({ pending: 'Learning' }) takes the keys its propertyNames list.
      for (const key of branch.propertyNames?.enum ?? []) if (typeof key === 'string') keys.add(key);
    }
  }
  return [...keys];
}

export function refusedNode(node: JsonSchemaNode): boolean {
  return node.not !== undefined && Object.keys(node.not).length === 0;
}
