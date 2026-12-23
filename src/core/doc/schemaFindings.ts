/** The findings of a schema issue: where the authored spec holds the value, and what the schema expected there. */
import type { z } from 'zod';
import { flattenIssues } from '../schema/flattenIssues';
import { canonicalChartType } from '../registry';
import { schemaDiagnostic } from '../diagnostics/describe';
import { readJsonPointer, toJsonPointer } from '../diagnostics/jsonPatch';
import { documentSource, sourceSegments, type DiagnosticSource, type NamedDocument } from './diagnostics';

function sameSourceValue(original: ReturnType<typeof readJsonPointer>, actual: ReturnType<typeof readJsonPointer>): boolean {
  // The parse reads an owned copy, so an object value is equal, not identical.
  return original.found && actual.found && (Object.is(original.value, actual.value)
    || (typeof original.value === 'object' && original.value !== null && JSON.stringify(original.value) === JSON.stringify(actual.value)));
}

/** The authored field and its parent at the same pointer a chart diagnostic will report. */
export function chartSchemaSource(
  document: NamedDocument, chart: { name: string }, base: string, path: readonly PropertyKey[], input: unknown,
) {
  const source = documentSource(document);
  const expanded = ['charts', document.charts.findIndex(candidate => candidate.name === chart.name), base, ...path.map(String)];
  const pointer = toJsonPointer(sourceSegments(source, expanded));
  const original = readJsonPointer(source.input, pointer);
  const actual = readJsonPointer(input, toJsonPointer(path.map(String)));
  const parent = readJsonPointer(source.input, pointer.slice(0, pointer.lastIndexOf('/')));
  return { path: pointer, same: sameSourceValue(original, actual), parent: parent.found ? parent.value : undefined };
}

/** Native schema paths stay structured until their final JSON Pointer encoding. */
export function sourceSchemaDiagnostic(
  source: DiagnosticSource, expandedPath: readonly (string | number)[],
  issue: z.core.$ZodIssue, localInput: unknown,
  context: { code: string; message: string; displayPath: string; docs: string; suggest?: string },
) {
  const segments = sourceSegments(source, expandedPath);
  const path = toJsonPointer(segments);
  const original = readJsonPointer(source.input, path);
  const actual = readJsonPointer(localInput, toJsonPointer(issue.path.map(String)));
  const same = sameSourceValue(original, actual);
  return schemaDiagnostic(issue, localInput, { ...context, path, allowFix: same });
}

export function chartSchemaDiagnostic(
  document: NamedDocument, chart: { name: string; type: string }, base: string,
  issue: z.core.$ZodIssue, input: unknown, code: string, message: string, suggest?: string,
) {
  const path = ['charts', document.charts.findIndex(candidate => candidate.name === chart.name), base, ...issue.path.map(String)];
  return sourceSchemaDiagnostic(documentSource(document), path, issue, input, {
    code, message, suggest, displayPath: `charts[${chart.name}].${base}${issue.path.length ? `.${issue.path.join('.')}` : ''}`,
    docs: `docs/reference/${canonicalChartType(chart.type) ?? chart.type}.md#${base}`,
  });
}

/** The findings of BoardplotChart settings that their schema refused. */
export function settingsErrors(error: z.ZodError, settings: unknown) {
  return flattenIssues(error.issues).map(issue => schemaDiagnostic(issue, settings, {
    code: 'invalid-react-options', message: issue.message, path: toJsonPointer(issue.path.map(String)),
    docs: 'docs/reference/react.md#spec-settings',
  }));
}
