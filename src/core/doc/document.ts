import * as z from 'zod';
import { isRecord } from '../lint/shared';
import { isBareChart } from './bareChart';
import { diagnosedSafeParse, idRecord } from '../schema/shared';
import { documentSchemaHint, documentSchemaHintWarning } from '../schema/documentContract';
import type { LocaleSpec } from '../types/options';
import type { LintWarning } from '../types/scene';
import type { ThemeRef } from '../types/theme';
import { requireDeferred } from '../deferred';
import type { DocExpansion } from './docExpand';
import { ownedDocumentCopy } from './ownedDocumentCopy';
import { completeDiagnostic, rememberDiagnosticSource, type DocumentFinding } from './diagnostics';
import { messageText } from '../diagnostics/where';
import { themeShape } from '../normalize/optionShapes';

export interface DocumentEnvelope {
  ok: boolean;
  errors: DocumentFinding[];
  warnings: LintWarning[];
}

interface DocumentParseResult {
  doc: BoardplotDoc;
  envelope: DocumentEnvelope;
}

export class DocumentSchemaError extends Error {
  constructor(readonly envelopeErrors: DocumentEnvelope['errors']) {
    super(
      `document schema errors:\n${envelopeErrors
        .map((issue) => `  ${issue.displayPath || issue.path || '(root)'}: ${messageText(issue)}`)
        .join('\n')}`,
    );
    this.name = 'DocumentSchemaError';
  }
}

export interface DocChart {
  name: string;
  type: string;
  data: unknown;
  options?: Record<string, unknown>;
  annotations?: unknown[];
}

export interface BoardplotDoc {
  /** Locale settings inherited by each chart, with per-field overrides in options.locale. */
  locale?: string | LocaleSpec;
  version: number;
  theme?: ThemeRef;
  charts: DocChart[];
}

/** A chart without its name reads this, not "expected string, received undefined". */
export function missingChartName(issue: { input?: unknown }): string | undefined {
  return issue.input === undefined ? 'chart name is missing; every chart in charts needs a name, unique in the document' : undefined;
}

const documentSchema = z.preprocess(
  // ownedDocumentCopy AFTER the rebuild: normalizeSubtitleArrays constructs
  // normal-prototype objects (Object.fromEntries), and zod's parse of those
  // reads absent optional keys through the chain — a writable prototype
  // gadget would materialize into the parsed doc as authored content.
  (value) => ownedDocumentCopy(normalizeSubtitleArrays(value)),
  z
    .object({
      $schema: z.string().optional().describe('Optional schema-location hint; document version selects the supported format.'),
      version: z.literal(1).describe('Document format version; the supported value is 1.'),
      theme: z.unknown().optional().describe('Document theme inherited by charts without an explicit theme. Accepts a preset name, a full theme object, { preset, overrides }, or { overrides } for the default preset.'),
      locale: z.unknown().optional().describe('Document locale inherited by every chart. Accepts a language tag or an options.locale object. Each field in a chart’s options.locale overrides the corresponding document field. Unsupported value types are ignored with a warning.'),
      charts: z
        .array(
          z.object({
            name: z.string({ error: missingChartName }).min(1).describe('Unique chart name within the document, used for chart selection and output identity.'),
            type: z.string().min(1).describe('Registered chart type or alias; selects the data and options schemas.'),
            data: z.unknown().describe('Chart data; the selected chart data schema validates the contents.'),
            options: idRecord(z.string(), z.unknown().describe('Option value checked by the selected chart options schema.')).optional().describe('Chart-specific options overriding inherited document settings.'),
            annotations: z.array(z.unknown().describe('Data-bound annotation checked by the selected chart and annotation pass.')).optional().describe('Top-level chart annotations folded into chart options by the document loader.'),
          }).describe('Named chart specification within the document.'),
        )
        .min(1).describe('One or more charts in authored order; names must be unique.'),
    })
    .superRefine((doc, ctx) => {
      const seen = new Map<string, number>();
      doc.charts.forEach((chart, index) => {
        const first = seen.get(chart.name);
        if (first !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['charts', index, 'name'],
            message: `duplicate chart name '${chart.name}' (first used at charts.${first}.name)`,
          });
        } else {
          seen.set(chart.name, index);
        }
      });
    }).describe('Chart document after repeat expansion and subtitle shorthand normalization.'),
).describe('Versioned chart document; normalizes subtitle arrays before structural validation.');

/** The documented v1 contract: everything else is refused. */
export const DOC_ROOT_FIELDS = new Set(['$schema', 'version', 'theme', 'locale', 'charts']);
export const DOC_CHART_FIELDS = new Set(['name', 'type', 'data', 'options', 'annotations', 'repeat']);
/** The bare chart: one chart without the envelope. */
export const BARE_FIELDS = new Set(['name', 'type', 'data', 'options', 'annotations', 'theme']);
/** A bare chart's name names its file under --out, so it stays a plain file stem. */
const FILE_STEM = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
/** The name a bare chart without `name` takes inside its one-chart envelope. */
export const BARE_CHART_NAME = 'chart';
export const NAME_RULE = "letters, digits, '.', '_' and '-', at most 100, not starting with '.'";

/** Preserve existing stems exactly. Turn other usable string names into a stem. */
export function fileStem(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  if (FILE_STEM.test(name)) return name;
  const slug = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100).replace(/[-.]+$/g, '');
  return slug || undefined;
}

export { isBareChart };

/** Wrap a bare chart into the one-chart envelope every verb reads. */
function bareEnvelope(spec: Record<string, unknown>): Record<string, unknown> {
  const chart: Record<string, unknown> = Object.create(null);
  chart.name = Object.hasOwn(spec, 'name') ? spec.name : BARE_CHART_NAME;
  for (const key of ['type', 'data', 'options', 'annotations']) {
    if (Object.hasOwn(spec, key)) chart[key] = spec[key];
  }
  const envelope: Record<string, unknown> = Object.create(null);
  envelope.version = 1;
  if (Object.hasOwn(spec, 'theme')) envelope.theme = spec.theme;
  envelope.charts = [chart];
  return envelope;
}

/**
 * Reads a spec the way the caller will: `accepts` says whether a spec with no
 * stray key is accepted, which only a caller that lays charts out can know.
 * Without it, no root key moves into options and each is removed.
 */
export interface ParseHooks {
  accepts?: (candidate: Record<string, unknown>) => boolean;
}

/** Whether the root or a chart carries a field that the spec does not have; zod would strip it without a word. */
function hasUnknownFields(raw: Record<string, unknown>): boolean {
  const extra = (value: unknown, fields: ReadonlySet<string>) => isRecord(value) && Object.keys(value).some(key => !fields.has(key));
  return extra(raw, DOC_ROOT_FIELDS) || (Array.isArray(raw.charts) && raw.charts.some(chart => extra(chart, DOC_CHART_FIELDS)));
}

/** The warnings about root fields that have no effect: a schema hint for another format, and a locale of an unsupported type. */
function rootFieldWarnings(raw: unknown): LintWarning[] {
  const warnings: LintWarning[] = [];
  if (!isRecord(raw)) return warnings;
  // `$schema` is a hint, and any string keeps parsing. Only a hint that
  // claims to be a boardplot schema is worth a sentence, because only that one
  // promises a format this reader may not be reading.
  const hintMessage = documentSchemaHintWarning(documentSchemaHint(raw.$schema));
  if (hintMessage) {
    warnings.push(completeDiagnostic({
      code: 'schema-hint-unusable', severity: 'warn', message: hintMessage,
    }, raw, ['$schema']));
  }
  if (Object.hasOwn(raw, 'locale') && typeof raw.locale !== 'string' && !isRecord(raw.locale)) {
    warnings.push(completeDiagnostic({
      code: 'locale-ignored',
      severity: 'warn',
      message: "Set root 'locale' to a language tag such as 'de' or an object such as { decimal: ',', thousands: '.' }.",
    }, raw, ['locale']));
  }
  return warnings;
}

/** One chart without `repeat` stands for itself. Repeats, and the findings across several charts, come with the details. */
function expandCharts(input: unknown): DocExpansion {
  const charts = isRecord(input) && Array.isArray(input.charts) ? input.charts : [];
  if (charts.length > 1 || charts.some(chart => isRecord(chart) && Object.hasOwn(chart, 'repeat'))) return requireDeferred('spec-details').expandCharts(input);
  return { doc: charts.length ? { ...input as object, charts: charts.map(chart => ownedDocumentCopy(chart)) } : input, warnings: [], sources: charts.map((_, index) => ({ index })) };
}

/**
 * Parse a bare chart or an envelope. A bare chart is wrapped into a one-chart
 * envelope first; findings then point into that envelope, and `bareFinding`
 * points them back into the bare spec.
 */
export function parseDocumentInput(input: unknown, hooks: ParseHooks = {}): DocumentParseResult {
  const accepts = hooks.accepts ?? (() => false);
  const nameWarnings: LintWarning[] = [];
  if (isBareChart(input)) {
    const name = fileStem(input.name);
    if (Object.keys(input).some(key => !BARE_FIELDS.has(key)) || (name === undefined && Object.hasOwn(input, 'name'))) {
      throw new DocumentSchemaError(requireDeferred('spec-details').bareFieldErrors(input, accepts));
    }
    if (name !== undefined && name !== input.name) {
      nameWarnings.push(completeDiagnostic({
        code: 'name-slugified', severity: 'warn',
        message: `Name ${JSON.stringify(input.name)} is used as ${JSON.stringify(name)}.`,
        suggest: `Set name to ${JSON.stringify(name)}.`,
        fix: [{ op: 'replace', path: '/charts/0/name', value: name }],
      }, bareEnvelope(input), ['charts', 0, 'name'], 'docs/manual.md#the-spec'));
      input = { ...input, name };
    }
    input = bareEnvelope(input as Record<string, unknown>);
  }
  if (isRecord(input) && Object.hasOwn(input, 'theme')) input = { ...input, theme: themeShape(input.theme) };
  const expanded = expandCharts(input);
  if (isRecord(input) && hasUnknownFields(input)) throw new DocumentSchemaError(requireDeferred('spec-details').unknownFieldErrors(input, accepts));
  // Re-own the root assembled by expansion and every schema output: inherited
  // properties must never turn into authored options at this process boundary.
  const result = diagnosedSafeParse(documentSchema as z.ZodType, Object.assign(Object.create(null), expanded.doc));
  const source = { input, sources: expanded.sources };
  if (!result.success) {
    throw new DocumentSchemaError(requireDeferred('spec-details').documentSchemaErrors(source, expanded.doc, result.error));
  }
  const doc = ownedDocumentCopy(result.data) as unknown as BoardplotDoc;
  if (typeof doc.locale !== 'string' && !isRecord(doc.locale)) delete doc.locale;
  rememberDiagnosticSource(doc, source);
  return { doc, envelope: {
    ok: true, errors: [],
    warnings: [...nameWarnings, ...rootFieldWarnings(input), ...expanded.warnings.map(warning => completeDiagnostic(warning, input))],
  } };
}

function normalizeSubtitleArrays(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    if (key === 'subtitle' && value.every((item): item is string => typeof item === 'string')) {
      return value.join(' · ');
    }
    return value.map((item) => normalizeSubtitleArrays(item));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, item]) => [entryKey, normalizeSubtitleArrays(item, entryKey)]),
    );
  }
  return value;
}
