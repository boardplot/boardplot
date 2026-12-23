/**
 * The findings of a spec whose document shape is refused, and the repairs they
 * propose. `document` decides that a spec is refused and asks for this module
 * then (core/specDetails).
 */
import type { z } from 'zod';
import { isRecord } from '../lint/shared';
import { atPath, messageText } from '../diagnostics/where';
import { toJsonPointer } from '../diagnostics/jsonPatch';
import { flattenIssues } from '../schema/flattenIssues';
import { optionsTake } from './chartValidation';
import { DocExpansionError, expandDoc, type DocExpansion } from './docExpand';
import { completeDiagnostic, type DiagnosticSource, type DocumentFinding } from './diagnostics';
import { BARE_FIELDS, DOC_CHART_FIELDS, DOC_ROOT_FIELDS, DocumentSchemaError, NAME_RULE, fileStem, type ParseHooks } from './document';
import { sourceSchemaDiagnostic } from './schemaFindings';

type Accepts = NonNullable<ParseHooks['accepts']>;

const SHAPE_SUGGEST = 'Send { type, data } for one chart, or { version: 1, charts: [...] } with a name per chart for several.';

/** Point into the spec the caller sent: `/options/x` for a bare chart, not `/charts/0/options/x`. */
function barePointer(pointer: string): string {
  if (pointer === '/charts/0') return '';
  return pointer.startsWith('/charts/0/') ? pointer.slice('/charts/0'.length) : pointer;
}

/** Rewrite one finding for a caller that sent a bare chart. */
export function bareFinding<T extends DocumentFinding>(finding: T): T {
  // The bare chart may carry its own name; a validated name holds no quote or bracket.
  const chartPrefix = /^chart '[^']*': /;
  const displayPath = finding.displayPath?.replace(/^charts(?:\.0|\[[^\]]*\])\.?/, '');
  // A schema message names its field by the envelope's display path (`atPath`); it names the bare one instead.
  const message = chartPrefix.test(finding.message) ? finding.message.replace(chartPrefix, '')
    : displayPath !== undefined && finding.displayPath !== displayPath ? atPath({ displayPath }, messageText(finding)) : finding.message;
  return {
    ...finding,
    ...(message === finding.message ? {} : { message }),
    ...(finding.path === undefined ? {} : { path: barePointer(finding.path) }),
    ...(displayPath === undefined ? {} : { displayPath }),
    ...(finding.fix === undefined ? {} : {
      fix: finding.fix.map((operation) => ({ ...operation, path: barePointer(operation.path) })),
    }),
  };
}

function unknownField(
  input: Record<string, unknown>, segments: (string | number)[], where: string,
  edit: Pick<DocumentFinding, 'suggest' | 'fix'> = { suggest: `Remove '${segments[segments.length - 1]}'.`, fix: [{ op: 'remove', path: toJsonPointer(segments) }] },
): DocumentFinding {
  return completeDiagnostic({
    code: 'unknown-field',
    message: `${where} field '${segments[segments.length - 1]}' is not part of the spec.`,
    ...edit,
  }, input, segments, 'docs/manual.md#the-spec');
}

/**
 * The stray keys whose fix moves the value into options. A key moves only when
 * the chart type's options list it and the spec with that value moved (and
 * every other stray key removed) is accepted. The options schema listing a
 * key does not prove the value is accepted: a combo whose series carry units
 * refuses a chart unit of another name, and a pyramid of shares refuses a unit
 * at all. Such a key is removed, as for any key options do not take.
 */
function movableKeys(input: Record<string, unknown>, strays: readonly string[], accepts: Accepts): ReadonlySet<string> {
  const { options, type } = input;
  const candidates = typeof type === 'string' ? strays.filter(key => optionsTake(type, key) && (options === undefined || (isRecord(options) && !Object.hasOwn(options, key)))) : [];
  if (candidates.length === 0) return new Set();
  const moved = (keys: readonly string[]): boolean => {
    const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !strays.includes(key) && key !== 'version' && key !== 'name'));
    return accepts({ ...rest, options: { ...(isRecord(options) ? options : {}), ...Object.fromEntries(keys.map(key => [key, input[key]])) } });
  };
  if (moved(candidates)) return new Set(candidates);
  const single = candidates.filter(key => moved([key]));
  return new Set(single.length > 1 && !moved(single) ? [] : single);
}

/**
 * A top-level key that names an option, such as `title` or `footnotes`, holds what the
 * author meant for the chart, so its fix moves it into options instead of
 * dropping it unseen, when the moved chart is accepted (`movableKeys`). Any
 * other stray key is no option name, so options would refuse it: its fix
 * removes it, and the fixed chart draws.
 */
function strayKey(input: Record<string, unknown>, key: string, where: string, moved: ReadonlySet<string>): DocumentFinding {
  if (!moved.has(key)) return unknownField(input, [key], where);
  const { options } = input;
  // Without options, every fix adds the same whole object: two adds of /options would otherwise overwrite each other.
  const append = options === undefined ? { op: 'add' as const, path: '/options', value: Object.fromEntries([...moved].map(name => [name, input[name]])) }
    : { op: 'add' as const, path: toJsonPointer(['options', key]), value: input[key] };
  return unknownField(input, [key], where, { suggest: `Move '${key}' into options.`, fix: [append, { op: 'remove', path: toJsonPointer([key]) }] });
}

/**
 * Unknown root and chart fields are refused: zod would strip them, and an
 * author would get no signal that `chart.title` or a typo'd `anotations` did
 * nothing.
 */
export function unknownFieldErrors(raw: Record<string, unknown>, accepts: Accepts): DocumentFinding[] {
  const errors: DocumentFinding[] = [];
  // `version` beside chart keys and no `charts`: the keys are one chart and the version is the stray one.
  const oneChart = !Object.hasOwn(raw, 'charts') && ['type', 'data', 'options', 'annotations'].some(key => Object.hasOwn(raw, key));
  const strays = Object.keys(raw).filter(key => !DOC_ROOT_FIELDS.has(key) && !(oneChart && BARE_FIELDS.has(key)));
  const moved = oneChart ? movableKeys(raw, strays, accepts) : new Set<string>();
  for (const key of Object.keys(raw)) {
    if (oneChart && key === 'version') {
      errors.push(completeDiagnostic({
        code: 'unknown-field',
        message: "Root field 'version' belongs to a document with 'charts'; one chart takes none.",
        suggest: "Remove 'version', or put the chart into 'charts'.",
        fix: [{ op: 'remove', path: '/version' }],
      }, raw, ['version'], 'docs/manual.md#the-spec'));
    } else if (strays.includes(key)) {
      // An envelope has no root options to move a key into, so its fix removes the key.
      errors.push(oneChart ? strayKey(raw, key, 'Root', moved) : unknownField(raw, [key], 'Root'));
    }
  }
  if (Array.isArray(raw.charts)) {
    raw.charts.forEach((chart, index) => {
      if (!isRecord(chart)) return;
      for (const key of Object.keys(chart)) {
        if (!DOC_CHART_FIELDS.has(key)) errors.push(unknownField(raw, ['charts', index, key], `charts.${index}:`));
      }
    });
  }
  return errors;
}

/** The findings of a bare chart's stray fields, and of a name that cannot name a file. */
export function bareFieldErrors(spec: Record<string, unknown>, accepts: Accepts): DocumentFinding[] {
  const strays = Object.keys(spec).filter((key) => !BARE_FIELDS.has(key));
  const moved = movableKeys(spec, strays, accepts);
  const errors = strays.map((key) => strayKey(spec, key, 'Top-level', moved));
  if (Object.hasOwn(spec, 'name') && fileStem(spec.name) === undefined) {
    errors.push(completeDiagnostic({
      code: 'invalid-name',
      message: `name names the output file: ${NAME_RULE}`,
      suggest: 'Pass a name such as revenue-q3, or leave name out to get chart.',
    }, spec, ['name'], 'docs/manual.md#the-spec'));
  }
  // They point into the envelope that wraps a bare chart, as every later finding does.
  return errors.map((finding) => ({ ...finding, path: `/charts/0${finding.path}`,
    fix: finding.fix?.map((operation) => ({ ...operation, path: `/charts/0${operation.path}` })) }));
}

/** The document with its repeated charts expanded; a repeat its schema refuses throws the findings. */
export function expandCharts(input: unknown): DocExpansion {
  try {
    return expandDoc(input);
  } catch (error) {
    if (!(error instanceof DocExpansionError)) throw error;
    throw new DocumentSchemaError(error.issues.map(issue => completeDiagnostic({
      code: 'cli-error', message: atPath({ displayPath: issue.path.join('.') }, issue.message), displayPath: issue.path.join('.'), suggest: SHAPE_SUGGEST,
    }, input, issue.path)));
  }
}

/** The findings of an expanded document that the document schema refused. */
export function documentSchemaErrors(source: DiagnosticSource, expanded: unknown, error: z.ZodError): DocumentFinding[] {
  return flattenIssues(error.issues).map(issue => sourceSchemaDiagnostic(source, issue.path.map(String), issue, expanded, {
    code: 'cli-error', message: issue.message, displayPath: issue.path.join('.'),
    docs: 'docs/manual.md#the-spec', suggest: SHAPE_SUGGEST,
  }));
}
