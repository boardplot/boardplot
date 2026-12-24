/**
 * The one spec every verb reads: a bare chart or an envelope,
 * passed as an object. Loads it, lays each chart out through the one boundary
 * every verb shares, and collects the findings in the document-finding shape.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { isatty } from 'node:tty';
import { isDeepStrictEqual } from 'node:util';
import '../core/charts';
import { requireGeometry, VERIFY_ADVICE } from '../core/sizing';
import { layoutResolvedRequest, measureLayout, resolveChartRequest, type ChartMeasurement, type ResolvedChartRequest } from '../core/request';
import { completeChartDiagnostic, completeDiagnostic, completeDocumentDiagnostic, type DocumentFinding } from '../core/doc/diagnostics';
import { bareFinding } from '../core/doc/documentRefusal';
import {
  DocumentSchemaError, isBareChart, parseDocumentInput,
  type DocChart, type DocumentEnvelope, type BoardplotDoc,
} from '../core/doc/document';
import { gridPanelOptionTargets, validateChartInput } from '../core/doc/chartValidation';
import { resolveSharedScale } from '../core/grid/sharedScale';
import { scaleRect } from '../core/grid/panelAlignment';
import { END_LABEL_KEY, endsInKey } from '../core/grid/lineKeyTrial';
import { valueFitOf } from '../core/grid/valueFit';
import { themeForDensity } from '../core/themeDensity';
import { ownedDocumentCopy } from '../core/doc/ownedDocumentCopy';
import { canvasMargin, drawsStackRamp, resolveTheme, resolvedPaintToken, seriesColorIndex } from '../core/theme';
import { sceneThemeBindings } from '../core/repaintGeometry';
import type { GridMarks } from '../core/grid/layoutGrid';
import { MUTED_TABLE_INKS, validateTheme, type ThemeUsage } from '../core/themeRules';
import { activeFontTables } from './activeFontTables';
import { renderSvg, XmlCharError } from '../core/svg/renderSvg';
import { claimsForChart } from '../core/claims';
import { isThemeObject, rootContextErrors } from '../core/doc/rootContext';
import { adoptThemeObject } from '../core/doc/themeObject';
import { docLintCodes, runDocAdvice, runDocLints } from '../core/lint';
import { isRecord } from '../core/lint/shared';
import { aspectDocLints, type HeightVerifier } from '../core/lint/aspect';
import { spaceDocLints } from '../core/lint/space';
import { typeDocLints } from '../core/lint/type';
import { lineIntegrityDocLints } from '../core/lint/lineIntegrity';
import { axisTitleLints, HEAD_ROOM, shareUnitLints, unitInFormatLints, unitNotShownLints } from '../core/frame';
import { drawsZeroNumber, unscaledFormatLint, type FormatLintContext, type FormatPatchCheck } from '../core/formatSpec';
import { chartRecords } from '../core/reading';
import type { InteractionRecord } from '../core/a11y/types';
import { chartRefusals } from '../core/schema/refusals';
import type { Annotation } from '../core/types/annotations';
import type { RenderTarget } from '../core/types/options';
import type { Theme, ThemeRef } from '../core/types/theme';
import type { Geometry, LintWarning, PaintToken, PlacedLabel } from '../core/types/scene';
import { parseJsonPointer, type JsonPatchOperation } from '../core/diagnostics/jsonPatch';
import { InputError } from './result';
import { withSize, type Length } from './size';
import { assertSpecObject } from '../core/inputError';
import { maxOf, minOf, pushAll } from '../core/arrays';
import { themeShape } from '../core/normalize/optionShapes';

interface LoadedSpec {
  doc: BoardplotDoc;
  envelope: DocumentEnvelope;
  /** The caller sent a bare chart: findings point into it, not into an envelope. */
  bare: boolean;
}

export { assertSpecObject };

/** Read a spec file (or `-` for stdin) for the CLI. */
export function readSpecFile(path: string | undefined): unknown {
  if (!path) throw new InputError('missing-spec', 'pass the spec file path, or - to read the spec from stdin');
  let raw: string;
  // Nothing piped: say what the wait is for, on stderr so stdout stays the output.
  // isatty(0), not process.stdin.isTTY: that getter makes fd 0 non-blocking and the read fails with EAGAIN.
  if (path === '-' && isatty(0)) process.stderr.write('Reading the spec from stdin (end with Ctrl-D).\n');
  try {
    raw = path === '-' ? readFileSync(0, 'utf8') : readFileSync(realpathSync(resolve(path)), 'utf8');
  } catch (error) {
    throw new InputError('spec-unreadable', `cannot read ${path}: ${error instanceof Error ? error.message : error}`);
  }
  try {
    // A Windows editor may lead the file with a byte order mark; JSON.parse does not skip it.
    return ownedDocumentCopy(JSON.parse(raw.replace(/^\uFEFF/, '')));
  } catch (error) {
    throw new InputError('invalid-json', `${path} is not valid JSON: ${error instanceof Error ? error.message : error}`, {
      suggest: 'Write the spec as one JSON object.',
    });
  }
}

/** Families the host passed tables for (`--font-tables`, `BOARDPLOT_FONT_TABLES`): the theme check does not warn about them. */
function passedFamilies(): readonly string[] | undefined {
  return activeFontTables()?.families;
}

/** The options with the host's table measurer, when the host passed tables. */
function withHostMeasure<T extends object | undefined>(options: T): T {
  const tables = activeFontTables();
  return (tables ? { ...options, measure: tables.measure } : options) as T;
}

/** A root theme given as a full token object is adopted under its own name (core/doc/themeObject). */
/** Returns true when the root theme was a theme object, which adoption has already judged. */
function registerThemeObject(doc: BoardplotDoc, envelope: DocumentEnvelope): boolean {
  if (!isThemeObject(doc.theme)) return false;
  const adopted = adoptThemeObject(doc.theme, (theme) => validateTheme(theme,
    themeUsage(doc, doc.charts.filter((chart) => chart.options?.theme === undefined), theme), passedFamilies()));
  if (!adopted.ok) {
    throw new InputError(adopted.code, adopted.message, { path: '/theme', suggest: adopted.suggest, fix: adopted.fix, docs: 'docs/reference/theme.md#theme' });
  }
  // Warnings travel with the drawing, as they do for { preset, overrides }.
  pushAll(envelope.warnings, adopted.warnings.map((warning) =>
    completeDiagnostic(warning, doc, ['theme'], 'docs/reference/theme.md#theme')));
  doc.theme = adopted.ref;
  return true;
}

/**
 * A theme given as `{ preset, overrides }` is judged by the same rules as a
 * theme file: a contrast or separation error the overrides
 * add refuses the spec, a warning they add travels with the drawing. A
 * preset name, and what the preset carries under overrides, is judged once,
 * by the preset tests.
 */
function judgeTheme(doc: BoardplotDoc, ref: unknown, segments: (string | number)[], envelope: DocumentEnvelope, charts: DocChart[], geometry?: Geometry): DocumentFinding[] {
  ref = themeShape(ref);
  if (ref === null || typeof ref !== 'object' || !Object.hasOwn(ref, 'preset')) return [];
  let resolved: ReturnType<typeof resolveTheme>;
  let base: ReturnType<typeof resolveTheme>;
  try {
    resolved = resolveTheme(ref as ThemeRef);
    base = resolveTheme((ref as { preset: string }).preset);
  } catch {
    return []; // chart validation reports an unknown preset or a malformed override at its own path
  }
  // Resolution validates the override first. Unchanged branches retain their
  // identity, so this exact check skips them without serializing either theme.
  if (isDeepStrictEqual(resolved, base)) return [];
  // Only what the overrides add: a finding the preset carries by itself is
  // the preset validation's, and a spec that pins it should not repeat it.
  const key = (warning: { code: string; message: string }) => `${warning.code}\0${warning.message}`;
  const usage = geometry ? geometryThemeUsage(geometry, resolved) : themeUsage(doc, charts, resolved);
  const inherited = new Set(validateTheme(base, usage, passedFamilies()).map(key));
  const findings = validateTheme(resolved, usage, passedFamilies()).filter((warning) => !inherited.has(key(warning))).map((warning) => completeDiagnostic({
    ...warning, suggest: warning.suggest ?? 'Change the theme token the message names.',
  }, doc, segments, 'docs/reference/theme.md#theme'));
  pushAll(envelope.warnings, findings.filter((finding) => finding.severity !== 'error'));
  return findings.filter((finding) => finding.severity === 'error');
}

function judgeThemes(doc: BoardplotDoc, envelope: DocumentEnvelope, rootJudged: boolean): DocumentFinding[] {
  const panelFindings: DocumentFinding[] = [];
  const warningStart = envelope.warnings.length;
  const panels = (geometry: Geometry, data: unknown, path: (string | number)[]): void => {
    if (geometry.type !== 'grid') return;
    const input = data as { panels?: { id: string; data: unknown }[]; template?: { data: unknown } };
    for (const panel of (geometry.marks as unknown as GridMarks).panels) {
      if (!panel.chart) continue;
      const index = input.panels?.findIndex(item => item.id === panel.id) ?? -1;
      const panelPath = index >= 0 ? [...path, 'data', 'panels', index] : [...path, 'data', 'template'];
      if (panel.chart.theme) {
        pushAll(panelFindings, judgeTheme(doc, panel.chart.theme, [...panelPath, 'options', 'theme'], envelope, [], panel.chart.geometry));
      }
      panels(panel.chart.geometry, index >= 0 ? input.panels![index]!.data : input.template?.data, panelPath);
    }
  };
  for (const [index, chart] of doc.charts.entries()) {
    if (!gridPanelOptionTargets(chart.type, chart.data, '').some(panel => panel.options.theme !== undefined)) continue;
    try {
      const geometry = themeGeometry(doc, chart, resolveTheme((chart.options?.theme ?? doc.theme) as ThemeRef | undefined));
      if (geometry) panels(geometry, chart.data, ['charts', index]);
    } catch { /* The normal input/layout boundary reports this refusal. */ }
  }
  // Repeated panels share one authored template. Keep each distinct finding
  // at that source path once, including warnings added by judgeTheme.
  const seen = new Set<string>();
  const panelWarnings = envelope.warnings.slice(warningStart).filter(finding => {
    const key = JSON.stringify([finding.path, finding.code, finding.message]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  envelope.warnings.length = warningStart;
  pushAll(envelope.warnings, panelWarnings);
  return [
    ...(rootJudged ? [] : judgeTheme(doc, doc.theme, ['theme'], envelope, doc.charts.filter((chart) => chart.options?.theme === undefined))),
    ...doc.charts.flatMap((chart, index) => judgeTheme(doc, chart.options?.theme, ['charts', index, 'options', 'theme'], envelope, [chart])),
    ...panelFindings.filter((finding, index, all) => all.findIndex(other => other.path === finding.path && other.code === finding.code && other.message === finding.message) === index),
  ];
}

/** Read roles from layout paints, including their symbolic palette sources. No chart-role registry. */
function geometryThemeUsage(geometry: Geometry, theme: Theme): ThemeUsage {
  const roles = new Set<string>(['background']);
  const types = new Set<string>();
  let visited = new WeakSet<object>();
  const series = new Map<string, Set<string>>();
  let seriesId: string | undefined;
  const role = (key: string) => {
    roles.add(key);
    if (seriesId) {
      const names = series.get(key) ?? new Set<string>();
      names.add(seriesId); series.set(key, names);
    }
  };
  const add = (token: string) => {
    role(token.replace(/^status-/, 'status.'));
    token = resolvedPaintToken(theme, token as PaintToken);
    const series = /^series-(\d+)$/.exec(token);
    role(series ? `series[${seriesColorIndex(theme, Number(series[1]) - 1)}]` : token.replace(/^status-/, 'status.'));
  };
  // `grounded`: under a ground-text recipe, which decides the ink again against its own ground, not the page.
  const visit = (value: unknown, grounded = false): void => {
    if (!value || typeof value !== 'object') return;
    if (visited.has(value)) return;
    visited.add(value);
    const object = value as Record<string, unknown>;
    if (typeof object.type === 'string') types.add(object.type);
    const source = object.theme as Record<string, unknown> | undefined;
    // A stack on color.stack paints no step of color.series.
    if (source?.kind === 'stack-ramp' && drawsStackRamp(theme)) roles.add('stack');
    else if (typeof object.token === 'string' && source?.kind !== 'series' && source?.kind !== 'colorblind') add(object.token);
    if (object.kind === 'series' && typeof object.index === 'number') {
      const palette = typeof object.palette === 'string' ? object.palette : undefined;
      const ramp = palette === undefined ? undefined : theme.color.palettes?.[palette];
      const index = seriesColorIndex(theme, object.index, ramp);
      roles.add(ramp?.length ? `palettes.${palette}[${index}]` : `series[${index}]`);
      if (object.scenario) roles.add(`scenario.${object.scenario}`);
    }
    if (object.kind === 'colorblind' && typeof object.role === 'string') roles.add(`colorblind.${object.role}`);
    if (object.kind === 'table-ink' && typeof object.role === 'string' && !grounded) {
      roles.add(`table.inks.${object.role}`);
      // A muted role without its own ink paints in the secondary ink.
      const inks = theme.table?.inks as Record<string, string | undefined> | undefined;
      if (MUTED_TABLE_INKS.has(object.role) && inks?.[object.role] === undefined) roles.add('table.inks.secondary');
    }
    for (const child of Object.values(object)) visit(child, grounded || object.kind === 'ground-text');
  };
  const bindings = sceneThemeBindings(geometry);
  for (const node of geometry.scene) {
    if (bindings.some(binding => node.id.startsWith(binding.prefix))) continue;
    visited = new WeakSet<object>();
    seriesId = node.owner?.seriesId;
    if ('fill' in node) visit(node.fill);
    if ('stroke' in node) visit(node.stroke);
    if (node.t === 'text') visit(node.ink);
    if (node.t === 'rect') visit(node.hatchGround);
  }
  const addTypes = (current: Geometry): void => {
    types.add(current.type);
    if (current.type !== 'grid') return;
    for (const panel of (current.marks as unknown as GridMarks).panels) {
      if (panel.chart && !panel.chart.theme) addTypes(panel.chart.geometry);
    }
  };
  addTypes(geometry);
  return { roles, types, series };
}

function themeGeometry(doc: BoardplotDoc, chart: DocChart, theme: Theme): Geometry | null | undefined {
  const probe = { ...chart, options: { ...chart.options, theme: { preset: 'standard', overrides: theme } } };
  const valid = validateChartInput({ ...doc, theme: 'standard' }, probe, { ok: true, errors: [], warnings: [] });
  if (!valid) return undefined;
  const request = resolveChartRequest({ type: valid.definition.type, data: valid.data, options: withHostMeasure(valid.options), annotations: valid.chart.annotations as Annotation[] | undefined });
  const layout = layoutResolvedRequest(request);
  // A chart too small to draw paints no roles. Its colours are judged once it draws; until then
  // the size refusal is the finding. Null: skip, unlike undefined (judge every pair).
  if (layout.refused && layout.warnings[0]?.code === 'size-below-floor') return null;
  return requireGeometry(layout);
}

function themeUsage(doc: BoardplotDoc, charts: DocChart[], theme: Theme): ThemeUsage | undefined {
  const roles = new Set<string>(['background']);
  const types = new Set<string>();
  const series = new Map<string, Set<string>>();
  for (const chart of charts) {
    try {
      const geometry = themeGeometry(doc, chart, theme);
      if (geometry === null) continue;
      if (!geometry) continue;
      const usage = geometryThemeUsage(geometry, theme);
      for (const role of usage.roles) roles.add(role);
      for (const type of usage.types) types.add(type);
      for (const [role, names] of usage.series ?? []) {
        const all = series.get(role) ?? new Set<string>();
        for (const name of names) all.add(name);
        series.set(role, all);
      }
    } catch {
      // The normal input/layout boundary reports the cause. Failed layouts paint no roles.
      continue;
    }
  }
  return { roles, types, series };
}

/** The size and target arguments of a call, which the check of a moved root key lays the chart out with. */
export interface CallSizing { width?: Length; height?: Length; target?: RenderTarget; measure?: boolean }

/**
 * Whether a spec with no stray key loads and every chart of it comes out as the call will draw it: a fix that moves a root key is offered only then.
 * The check lays each chart out at the width, height and target of the call, and measures it when the call measures.
 */
function drawsAfterFix(candidate: Record<string, unknown>, call: CallSizing): boolean {
  try {
    const loaded = loadSpec(candidate, call);
    if ('errors' in loaded) return false;
    const scratch: DocumentEnvelope = { ok: true, errors: [], warnings: [] };
    const drawsAt = (chart: DocChart): boolean => {
      const sized = withSize(chart, call.width, call.measure ? undefined : call.height, call.target ?? chart.options?.target as RenderTarget | undefined);
      return (call.measure ? measureChart(loaded.doc, sized, scratch, call.target) : layoutChart(loaded.doc, sized, scratch, {}, call.target, false)) !== null;
    };
    return loaded.doc.charts.every(drawsAt) && scratch.errors.length === 0;
  } catch {
    return false;
  }
}

/** Parse the spec, or return the findings that refuse it. `call` carries the size arguments the check of a moved root key uses. */
export function loadSpec(spec: unknown, call: CallSizing = {}): LoadedSpec | { errors: DocumentFinding[]; bare: boolean } {
  assertSpecObject(spec);
  const bare = isBareChart(spec);
  try {
    const { doc, envelope } = parseDocumentInput(ownedDocumentCopy(spec), { accepts: (candidate) => drawsAfterFix(candidate, call) });
    const rootJudged = registerThemeObject(doc, envelope);
    const rootErrors = rootContextErrors(doc).map((finding) => completeDiagnostic(finding, doc));
    if (rootErrors.length) return { errors: rootErrors, bare };
    const themeErrors = judgeThemes(doc, envelope, rootJudged);
    if (themeErrors.length) return { errors: themeErrors, bare };
    return { doc, envelope, bare };
  } catch (error) {
    if (error instanceof DocumentSchemaError) return { errors: error.envelopeErrors, bare };
    throw error;
  }
}

function scaleGroupsOf(doc: BoardplotDoc): Map<string, DocChart[]> {
  const groups = new Map<string, DocChart[]>();
  for (const chart of doc.charts) {
    const group = (chart.options?.scaleGroup as { y?: unknown } | undefined)?.y;
    if (typeof group === 'string') groups.set(group, [...(groups.get(group) ?? []), chart]);
  }
  return groups;
}

/** The options that move the plot of a drawn chart inside its canvas: a fixed size, room under the heading, and room under the plot. */
export interface PlotPlace { [HEAD_ROOM]?: number; [END_LABEL_KEY]?: true; margin?: object; size: Geometry['size'] }

const placed = (request: ResolvedChartRequest, place: PlotPlace): ResolvedChartRequest =>
  ({ ...request, size: place.size, fixed: { width: true, height: true }, options: { ...request.options, ...place } });

/** Whether a word the first drawing prints is missing in the second, or moved into its notes. A shorter axis may print fewer scale numbers. */
function losesWords(before: Geometry, after: Geometry): boolean {
  const words = (geometry: Geometry, notes: boolean) => geometry.scene.flatMap((node) => node.t === 'text' && node.part !== 'tick' && (node.part === 'footnote') === notes
    ? node.lines.join(' ').split(/\s+/) : []);
  return [false, true].some((notes) => {
    const left = words(after, notes);
    return words(before, notes).some((word) => {
      const at = left.indexOf(word);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });
  });
}

/**
 * Charts of one scale group and one height draw one value at one length: each plot takes the height of the lowest
 * one. Their baselines stand at one height too, wherever the text around every plot leaves the room. A chart with
 * less text keeps the difference as space under its heading and under its plot. Only a chart whose plot changes is
 * drawn again.
 */
export function levelScaleGroups(doc: BoardplotDoc, drawn: readonly { name: string; chart: DrawnChart; redraw: (place: PlotPlace) => void }[]): void {
  for (const charts of scaleGroupsOf(doc).values()) {
    const rows = new Map<number, typeof drawn[number][]>();
    for (const entry of drawn) {
      const { geo, geo: { size } } = entry.chart;
      // Bars and dots run along the width: their plot height is no length.
      if (!valueFitOf(geo) && charts.some(({ name }) => name === entry.name)) rows.set(size.height, [...(rows.get(size.height) ?? []), entry]);
    }
    for (const row of rows.values()) {
      const members = row.map((entry) => ({ entry, geometry: entry.chart.geo, room: 0, cut: 0, place: undefined as PlotPlace | undefined }));
      const uneven = () => {
        const heights = members.map(({ geometry }) => scaleRect(geometry).h);
        return maxOf(heights) - minOf(heights) > 0.01;
      };
      if (!uneven()) continue;
      try {
        // A chart can answer the new room with a key row or another gap under its heading: place the plots again then.
        for (let pass = 0, moved = true; pass < 4 && moved; pass++) {
          moved = false;
          // The rows each plot can stand in: its own and those it gave up before.
          const spans = members.map(({ geometry, room, cut }) => {
            const { y, h } = scaleRect(geometry);
            return { top: y - room, bottom: y + h + cut };
          });
          const height = minOf(spans.map(({ top, bottom }) => bottom - top));
          const base = maxOf(spans.map(({ top }) => top + height));
          members.forEach((member, i) => {
            const { top, bottom } = spans[i]!;
            const foot = Math.min(bottom, base);
            const { y, h } = scaleRect(member.geometry);
            if (Math.abs(foot - y - h) < 0.01 && Math.abs(height - h) < 0.01) return;
            moved = true;
            const { request, geo: { size, mode } } = member.entry.chart;
            const theme = mode === 'compact' ? themeForDensity(request.theme, 'compact', size.width) : request.theme;
            const margin = request.options.margin as { bottom?: number } | undefined;
            Object.assign(member, { cut: bottom - foot, room: foot - height - top });
            member.place = { size, [HEAD_ROOM]: member.room, margin: { ...margin, bottom: (margin?.bottom ?? canvasMargin(theme, size.width).bottom) + member.cut },
              ...(endsInKey(member.geometry) ? { [END_LABEL_KEY]: true } : {}) };
            member.geometry = requireGeometry(layoutResolvedRequest(placed(request, member.place))) as Geometry;
          });
        }
      } catch { continue; }
      // A chart that has no room for the shared height, or would lose a label at it, keeps the group as it was drawn.
      if (uneven() || members.some(({ entry, geometry }) => losesWords(entry.chart.geo, geometry))) continue;
      for (const { place, entry } of members) if (place) entry.redraw(place);
    }
  }
}

/**
 * Charts of one height that levelScaleGroups could not give one plot height draw one value at two lengths:
 * say so, because the reader compares the lengths.
 */
export function warnUnequalScaleGroups(doc: BoardplotDoc, envelope: DocumentEnvelope, drawn: readonly { name: string; chart: DrawnChart }[]): void {
  for (const [group, charts] of scaleGroupsOf(doc)) {
    const members = charts.flatMap((chart) => drawn.filter((entry) => entry.name === chart.name).map((entry) => ({ chart, geo: entry.chart.geo })));
    const first = members[0];
    const other = members.find(({ geo }) => geo.size.height === first!.geo.size.height && Math.abs(scaleRect(geo).h - scaleRect(first!.geo).h) > 1);
    if (!first || !other) continue;
    envelope.warnings.push(completeChartDiagnostic(doc, other.chart, {
      code: 'scale-group-plot-height',
      severity: 'warn',
      message: `charts '${first.chart.name}' and '${other.chart.name}' share the axis range of scale group '${group}', but their plots are ${Math.round(first.geo.plot.h)} and ${Math.round(other.geo.plot.h)} px high, so one value has two lengths`,
      suggest: 'Draw them as panels of one grid with sharedScale: true, or give them titles, category names and sources of equal height.',
      field: ['options', 'scaleGroup', 'y'],
    }));
  }
}

/**
 * `scaleGroup.y` across the charts of one envelope: the charts that name the
 * same group draw on one shared domain, resolved by the coordinator the grid
 * and React use. A member it cannot pin refuses the call by name, since a
 * chart that keeps its own scale would look shared and not be. A bare chart,
 * or the only chart of its group, has no peers here; the host's ScaleGroup
 * shares it.
 */
export function shareScaleGroups({ doc, envelope, bare }: LoadedSpec): void {
  if (bare) return;
  for (const [group, charts] of scaleGroupsOf(doc)) {
    // One chart in the group shares with nothing here; the host may share it.
    if (charts.length < 2) continue;
    // Validated copies: the probe lays out normalized data. An invalid member
    // is reported by its own layout pass, so the group waits for the fix.
    const scratch: DocumentEnvelope = { ok: true, errors: [], warnings: [] };
    const members = charts.map((chart) => ({ chart, valid: validateChartInput(doc, chart, scratch) }));
    if (members.some((member) => !member.valid)) continue;
    const plan = resolveSharedScale(group, members.map(({ chart, valid }) => ({
      id: chart.name, type: valid!.definition.type, data: valid!.data, options: valid!.options,
      ...(chart.annotations ? { annotations: chart.annotations } : {}),
    })));
    for (const refusal of plan.refusals) {
      for (const chart of charts.filter((candidate) => refusal.memberId === null || candidate.name === refusal.memberId)) {
        envelope.errors.push(completeChartDiagnostic(doc, chart, {
          code: refusal.code,
          message: `chart '${chart.name}': ${refusal.message}`,
          suggest: `Remove scaleGroup from '${chart.name}' so it keeps its own scale, or change what the message names.`,
          field: ['options', 'scaleGroup', 'y'],
          fix: [{ op: 'remove', path: '/options/scaleGroup' }],
        }));
      }
    }
    if (plan.refusals.length) continue;
    for (const pin of plan.members) {
      const chart = charts.find((candidate) => candidate.name === pin.id)!;
      chart.options = { ...chart.options, valueAxis: pin.options.valueAxis };
    }
  }
}

/** Findings as the caller sent the spec: bare paths for a bare chart. */
export function asSent<T extends DocumentFinding>(findings: readonly T[], bare: boolean): T[] {
  return bare ? findings.map((finding) => bareFinding(finding)) : [...findings];
}

function hiddenLabelId(label: PlacedLabel): string {
  if (label.kind === 'category' && label.owner.categoryId) return label.owner.categoryId;
  if (label.kind === 'series' && label.owner.seriesId) return label.owner.seriesId;
  if (label.kind === 'segment' && label.owner.segmentId) return label.owner.segmentId;
  if (label.kind === 'point' && label.owner.pointId) return label.owner.pointId;
  return label.id;
}

/** Collapse solver noise only in the public envelope. Geometry remains unchanged. */
export function collapseLabelHiddenWarnings(geo: Geometry, warnings: readonly LintWarning[]): LintWarning[] {
  const passthrough: LintWarning[] = [];
  const groups = new Map<string, { kind: string; seriesId?: string; labels: PlacedLabel[]; warnings: LintWarning[] }>();
  const labelsById = new Map(geo.labels.map((label) => [label.id, label]));
  for (const warning of warnings) {
    // The emitting site names its label in `detail.labelId`.
    const id = warning.code === 'label-hidden' ? warning.detail?.labelId : undefined;
    const label = typeof id === 'string' ? labelsById.get(id) : undefined;
    if (!label) {
      passthrough.push(warning);
      continue;
    }
    const seriesId = label.owner.seriesId;
    const key = `${label.kind}\0${seriesId ?? ''}`;
    const group = groups.get(key) ?? { kind: label.kind, ...(seriesId ? { seriesId } : {}), labels: [], warnings: [] };
    group.labels.push(label);
    group.warnings.push(warning);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    // The note pass may hide labels placed by the last solver run. Count the
    // final scene, as reading.omissions does, rather than an earlier warning list.
    const hidden = geo.labels.filter(label => label.hidden !== undefined &&
      label.kind === group.kind && label.owner.seriesId === group.seriesId).map(hiddenLabelId);
    const total = geo.labels.filter((label) => label.kind === group.kind && label.owner.seriesId === group.seriesId).length;
    const shown = hidden.slice(0, 5);
    const suffix = hidden.length > shown.length ? ', ...' : '';
    passthrough.push({
      code: 'label-hidden',
      severity: group.warnings.some((warning) => warning.severity === 'warn') ? 'warn' : 'info',
      message: `${group.kind} labels: ${hidden.length} of ${total} hidden (${shown.join(', ')}${suffix})`,
      ...(group.seriesId ? { owner: { seriesId: group.seriesId } } : {}),
      detail: { kind: group.kind, ...(group.seriesId ? { seriesId: group.seriesId } : {}), hidden, total },
    });
  }
  return passthrough;
}

/**
 * unit-not-shown for every grid panel: each panel's own options
 * against its own text (its scene and the caption the grid prints for it),
 * so another panel's unit never counts. The finding points at the authored
 * panel, or at the repeat template that made it; nested grids recurse.
 */
function panelUnitLints(data: unknown, geo: Geometry, records: () => readonly InteractionRecord[] | null, formats: FormatLintContext = {}, base: (string | number)[] = ['data']): LintWarning[] {
  const panels = geo.type === 'grid' ? (geo.marks as unknown as GridMarks | undefined)?.panels ?? [] : [];
  const authored = isRecord(data) && Array.isArray(data.panels) ? data.panels : undefined;
  const owns = (nodeId: string, panelId: string) => nodeId.startsWith(`${panelId}/`) || nodeId.includes(`panel:${panelId}:`);
  // A format warning of a panel's own options and data, moved to their path in the grid; its patch is proven there too.
  const at = (own: (string | number)[], fix: readonly JsonPatchOperation[]) => fix.map((op) => ({ ...op, path: `/${own.join('/')}${op.path}` }));
  const formatsAt = (spec: Record<string, unknown>, own: (string | number)[], name: string, held: () => readonly InteractionRecord[] | null) => unscaledFormatLint(
    spec.options as Record<string, unknown> | undefined, spec.data, undefined, held, {
      zeroDrawn: formats.zeroDrawn, scene: geo.scene,
      ...(formats.verify ? { verify: (fix, field) => formats.verify!(at(own, fix), [...own, ...field]) } : {}),
    })
    .map((warning) => ({ ...warning, message: `[${name}] ${warning.message}`, field: [...own, ...(warning.field ?? [])],
      ...(warning.fix ? { fix: at(own, warning.fix) } : {}) }));
  // A repeat template that holds one chart document is checked once, at the template. Its bySlice form is not checked.
  const template = isRecord(data) && isRecord(data.template) && isRecord(data.template.data) && !('bySlice' in data.template.data) ? data.template : undefined;
  // The series of a template: its one chart document's, or those of all its slices.
  const source = isRecord(data) && isRecord(data.template) ? data.template.data : undefined;
  const repeated = isRecord(source) && isRecord(source.bySlice)
    ? { series: Object.values(source.bySlice).flatMap((slice) => (isRecord(slice) && Array.isArray(slice.series) ? slice.series : [])) } : source;
  // The template's records are those of the panels it made.
  const made = new Set(panels.filter((panel) => !authored?.some((item) => isRecord(item) && item.id === panel.id)).map((panel) => panel.id));
  const templateRecords = () => (records() ?? []).filter((record) => made.has(record.target.panel ?? ''));
  return [...(template ? formatsAt(template, [...base, 'template'], 'template', templateRecords) : []), ...panels.flatMap((panel) => {
    if (!panel.chart) return [];
    const index = authored?.findIndex((item) => isRecord(item) && item.id === panel.id) ?? -1;
    const own = index >= 0 ? [...base, 'panels', index] : [...base, 'template'];
    const child = panel.chart.geometry;
    // The panel's own text, its title and caption, and the grid's own title,
    // subtitle and notes; never another panel's text.
    const scene = geo.scene.filter((node) => owns(node.id, panel.id) || !panels.some((other) => owns(node.id, other.id)));
    return [
      ...unitNotShownLints(panel.chart.options as Record<string, unknown>, { type: child.type, scene, warnings: child.warnings }, index >= 0 ? (authored![index] as Record<string, unknown>).data : repeated)
        .map(({ fix, ...warning }) => ({ ...warning, message: `[${panel.id}] ${warning.message}`, field: [...own, ...(index >= 0 ? warning.field! : ['options', 'unit'])],
          // A panel prints options.unit only beside its subtitle's measure, so no patch of the unit alone helps.
          ...(fix ? { suggest: "set the panel's options.unit and name the measure in its subtitle (subtitle: { measure: 'Revenue' }), or title the value axis with the unit; set unitShown: true when the host prints the unit beside the chart" } : {}) })),
      ...unitInFormatLints(panel.chart.options as Record<string, unknown>, own)
        .map((warning) => ({ ...warning, message: `[${panel.id}] ${warning.message}` })),
      // A panel's own formats: the panel's options and data, by their path in the grid.
      ...(index >= 0 ? formatsAt(authored![index] as Record<string, unknown>, own, panel.id, () => inPanel(records(), panel.id)) : []),
      ...panelUnitLints(index >= 0 ? (authored![index] as Record<string, unknown>).data : undefined, child, () => inPanel(records(), panel.id), formats, [...own, 'data']),
    ];
  })];
}

/** A grid's records of one panel, scoped as that panel's own: "p" drops the scope, "p/inner" keeps "inner". */
function inPanel(records: readonly InteractionRecord[] | null, panel: string): InteractionRecord[] {
  return (records ?? []).flatMap((record) => {
    const scope = record.target.panel;
    if (scope === panel) { const { panel: _, ...target } = record.target; return [{ ...record, target }]; }
    return scope?.startsWith(`${panel}/`) ? [{ ...record, target: { ...record.target, panel: scope.slice(panel.length + 1) } }] : [];
  });
}

/** The document-boundary norm lints: warnings about proportions and embed legibility. */
function normLints(type: string, options: Record<string, unknown>, geo: Geometry, records: () => readonly InteractionRecord[] | null, data?: unknown, verify?: HeightVerifier, formats: FormatLintContext = {}): LintWarning[] {
  // Each family stands down behind any refusal already on the geometry, so a
  // refused chart gets one trace naming the real cause. They run here,
  // not inside layout, because grid panels lay out on slot-sized canvases.
  const found = [...aspectDocLints(type, options, geo as never, verify)];
  pushAll(geo.warnings, found);
  const rest = [
    ...spaceDocLints(type, options, geo as never),
    ...typeDocLints(type, options, geo as never),
    ...lineIntegrityDocLints(type, options, geo as never),
    ...unitNotShownLints(options, geo, data),
    ...axisTitleLints(type, options, geo),
    ...shareUnitLints(options, geo),
    ...unitInFormatLints(options),
    // A grid's own format reads no panel's records.
    ...unscaledFormatLint(options, data, geo, () => records()?.filter((record) => record.target.panel === undefined) ?? null, formats),
    ...panelUnitLints(data, geo, records, formats),
  ];
  pushAll(geo.warnings, rest);
  return geo.warnings;
}

function layoutFailure(chart: DocChart, error: unknown): DocumentFinding {
  if (process.env.BOARDPLOT_DEBUG_STACK === '1') console.error((error as Error).stack);
  const failure = error as {
    code?: string; path?: string; message: string; suggest?: string;
    fix?: JsonPatchOperation[]; segments?: readonly (string | number)[];
    expected?: DocumentFinding['expected'];
  };
  // A display path like `series[revenue].values` is not a pointer; only the
  // segments a refusal carries, or a plain dotted path, name a real field.
  const field = failure.segments ?? (failure.path && !/[[\]]/.test(failure.path) ? failure.path.split('.') : undefined);
  return {
    code: failure.code ?? 'layout-error',
    message: failure.message,
    path: `charts[${chart.name}]${failure.path ? `.${failure.path}` : ''}`,
    ...(failure.suggest ? { suggest: failure.suggest } : {}),
    ...(field ? { field } : {}),
    ...(failure.fix ? { fix: failure.fix } : {}),
    ...(failure.expected ? { expected: failure.expected } : {}),
  };
}

/** `target` is the caller's argument: it beats the chart's options.target. */
function resolveRequest(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, target?: RenderTarget, place?: PlotPlace) {
  const validated = validateChartInput(doc, chart, envelope);
  if (!validated) return null;
  const request = resolveChartRequest({
    type: validated.definition.type, data: validated.data, options: withHostMeasure(validated.options),
    annotations: validated.chart.annotations as Annotation[] | undefined,
    ...(target === undefined ? {} : { target }),
  }, { theme: doc.theme, locale: doc.locale });
  return { validated, request: place ? placed(request, place) : request };
}

/** What the CLI render adds to the serializer: the id scope and a transparent canvas. */
interface SvgWriteOptions { idScope?: string; background?: false }

/** The warnings that name a height. A render gives them no patch: only a drawn height is a patch, and `measure` draws it. */
const SIZE_PATCH_CODES: ReadonlySet<string> = new Set(['aspect-cap', 'height-off-ladder', 'plot-under-floor', 'plot-under-min']);

function drawn(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, write: SvgWriteOptions = {}, target?: RenderTarget, verify?: HeightVerifier, proveFormat?: FormatPatchCheck, place?: PlotPlace) {
  const resolved = resolveRequest(doc, chart, envelope, target, place);
  if (!resolved) return null;
  return judged(chart, resolved, requireGeometry(layoutResolvedRequest(resolved.request)) as Geometry, envelope, true, write, verify, proveFormat);
}

/**
 * The refusal path render and measure share, so measure never answers ok for
 * a spec render refuses: the chart is serialized once, here, and a
 * serializer refusal or a lint the layout declares severity 'error' becomes an
 * error and nothing is drawn. Render keeps the SVG; measure keeps only the
 * verdict and its own warnings.
 */
function judged(
  chart: DocChart,
  { validated, request }: NonNullable<ReturnType<typeof resolveRequest>>,
  geo: Geometry,
  envelope: DocumentEnvelope,
  reportWarnings: boolean,
  write: SvgWriteOptions = {},
  verify?: HeightVerifier,
  proveFormat?: FormatPatchCheck,
) {
  const def = validated.definition;
  const options = request.options as Record<string, unknown>;
  // Claims are keyed by the canonical type: an alias would miss its extractor.
  const claims = claimsForChart(def.type, geo as never);
  const theme = resolveTheme((options as { theme?: ThemeRef }).theme);
  let svg: string;
  try {
    svg = renderSvg(geo, theme, { interactive: options.interactive === true, claims, ...write });
  } catch (error) {
    // The serializer refuses what it cannot write safely: a string XML 1.0
    // cannot represent, a paint value that is not a colour. That is the
    // spec's fault, not the engine's.
    const message = error instanceof Error ? error.message : String(error);
    envelope.errors.push(error instanceof XmlCharError
      ? { code: 'unrepresentable-text', message: `chart '${chart.name}': ${message}`, path: `charts[${chart.name}]` }
      : {
          code: (error as { code?: string }).code ?? 'unserializable-chart',
          message: `chart '${chart.name}': ${message}`,
          path: `charts[${chart.name}]`,
          suggest: 'Correct the value the message names.',
        });
    return null;
  }
  // The chart's records, built once on first use: by the format lint where a format may hide a value, else by the reading.
  let held: ReturnType<typeof chartRecords> | undefined;
  const records = () => (held ??= chartRecords({ type: def.type, request, geometry: geo, claims }));
  let zero: boolean | undefined;
  const warnings = normLints(def.type, options, geo, () => records().records, validated.data, verify,
    { zeroDrawn: () => (zero ??= drawsZeroNumber(geo.scene)), ...(proveFormat ? { verify: proveFormat } : {}) });
  // The refusal path React shares (core/schema/refusals): what refuses here
  // draws the error card there, with the same message.
  const refusals = chartRefusals(warnings);
  if (reportWarnings) {
    pushAll(envelope.warnings, collapseLabelHiddenWarnings(geo, warnings.filter((warning) => warning.severity !== 'error')));
  }
  for (const refusal of refusals) {
    envelope.errors.push({
      code: refusal.code,
      message: `chart '${chart.name}': ${refusal.message}`,
      path: `charts[${chart.name}]`,
      ...(refusal.suggest ? { suggest: refusal.suggest } : {}),
      ...(refusal.field ? { field: refusal.field, displayPath: `charts[${chart.name}].${refusal.field.join('.')}` } : {}),
      ...(refusal.fix ? { fix: refusal.fix } : {}),
    });
  }
  if (refusals.length) return null;
  return { def, geo, options, claims, request, svg, fontFamily: theme.type.family, warnings, records };
}

export type DrawnChart = NonNullable<ReturnType<typeof drawn>>;

/** The codes a drawn size must not raise: each one asks for a different size. */
const SIZE_CODES: ReadonlySet<string> = new Set([...SIZE_PATCH_CODES, 'size-below-floor']);

/** Whether the chart draws at a size with no error and none of `codes` raised. The draw builds no size advice of its own. */
function drawsWithout(doc: BoardplotDoc, chart: DocChart, size: object, target: RenderTarget | undefined, codes: ReadonlySet<string>): boolean {
  const scratch: DocumentEnvelope = { ok: true, errors: [], warnings: [] };
  try {
    return drawn(doc, { ...chart, options: { ...chart.options, size } }, scratch, {}, target) !== null
      && scratch.errors.length === 0 && !scratch.warnings.some(w => codes.has(w.code) && w.severity !== 'info');
  } catch { return false; }
}

/**
 * The heights an aspect lint may name: the first of the ladder heights it lists, nearest first, that draws
 * with no size warning. Each height is drawn once. None that draws gives the warning no patch.
 */
function heightVerifier(doc: BoardplotDoc, chart: DocChart, target?: RenderTarget): HeightVerifier {
  const drew = new Map<string, boolean>();
  return (width, heights) => heights.find(height => {
    const key = `${width}x${height}`;
    if (!drew.has(key)) drew.set(key, drawsWithout(doc, chart, { width, height }, target, SIZE_CODES));
    return drew.get(key);
  });
}

/** Complete every finding this chart added with its pointer, expected/received and docs. */
function completing<T>(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, work: () => T): T {
  const errors = envelope.errors.length;
  const warnings = envelope.warnings.length;
  try {
    return work();
  } catch (error) {
    envelope.errors.push(layoutFailure(chart, error));
    return null as T;
  } finally {
    for (let index = errors; index < envelope.errors.length; index++) {
      envelope.errors[index] = completeChartDiagnostic(doc, chart, envelope.errors[index]!);
    }
    for (let index = warnings; index < envelope.warnings.length; index++) {
      envelope.warnings[index] = completeChartDiagnostic(doc, chart, envelope.warnings[index]!);
    }
  }
}

/**
 * Whether a chart, at the size it was drawn, still draws with some options
 * changed and raises no warning code its drawing did not raise (`drawnCodes`):
 * a design fix that changes the layout is advised only when it does. The probe
 * reports into a scratch envelope, so the render keeps its own findings.
 */
export function drawsWithOptions(
  doc: BoardplotDoc, chart: DocChart, changed: Record<string, unknown>, drawnCodes: ReadonlySet<string>, target?: RenderTarget,
): boolean {
  const scratch: DocumentEnvelope = { ok: true, errors: [], warnings: [] };
  return layoutChart(doc, { ...chart, options: { ...chart.options, ...changed } }, scratch, {}, target, false) !== null && scratch.errors.length === 0
    && scratch.warnings.every((warning) => drawnCodes.has(warning.code));
}

/** Lay one chart out and run the norm lints; null when it is refused. `proveFormats`: a format-hides-values patch is offered only where the chart drawn with it no longer warns. */
export function layoutChart(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, write: SvgWriteOptions = {}, target?: RenderTarget, proveFormats = true, place?: PlotPlace): DrawnChart | null {
  return completing(doc, chart, envelope, () => drawn(doc, chart, envelope, write, target, undefined, proveFormats ? formatPatchCheck(doc, chart, target) : undefined, place));
}

/**
 * The proof of a format patch: the chart drawn with the patch, into a scratch
 * envelope, warns format-hides-values at that field no more. That draw proves
 * no patch of its own.
 */
function formatPatchCheck(doc: BoardplotDoc, chart: DocChart, target?: RenderTarget): FormatPatchCheck {
  return (fix, field) => {
    const patched = structuredClone({ data: chart.data, options: chart.options ?? {} });
    try {
      for (const operation of fix) {
        if (operation.op !== 'replace') return false;
        const segments = parseJsonPointer(operation.path);
        const parent = segments.slice(0, -1).reduce<unknown>((node, key) => (isRecord(node) || Array.isArray(node) ? (node as Record<string, unknown>)[key] : undefined), patched);
        if (!isRecord(parent) && !Array.isArray(parent)) return false;
        (parent as Record<string, unknown>)[segments.at(-1)!] = operation.value;
      }
      const scratch: DocumentEnvelope = { ok: true, errors: [], warnings: [] };
      const again = drawn(doc, { ...chart, data: patched.data, options: patched.options }, scratch, {}, target);
      const same = JSON.stringify(field);
      return again !== null && scratch.errors.length === 0
        && !again.warnings.some((warning) => warning.code === 'format-hides-values' && JSON.stringify(warning.field) === same);
    } catch { return false; }
  };
}

/**
 * Measure one chart; null when the spec is refused. A size refusal is the
 * answer measure gives; every other refusal is render's, through `judged`.
 */
export function measureChart(doc: BoardplotDoc, chart: DocChart, envelope: DocumentEnvelope, target?: RenderTarget): (ChartMeasurement & { target: RenderTarget }) | null {
  return completing(doc, chart, envelope, () => {
    const resolved = resolveRequest(doc, chart, envelope, target);
    if (!resolved) return null;
    const request = { ...resolved.request, options: { ...resolved.request.options, [VERIFY_ADVICE]: true } };
    const layout = layoutResolvedRequest(request);
    const measured = measureLayout(request, layout);
    pushAll(envelope.warnings, measured.warnings.filter((warning) => warning.severity !== 'error'));
    if (layout.refused) return { ...measured, target: resolved.request.target };
    const judgedChart = judged(chart, resolved, layout, envelope, false, {}, heightVerifier(doc, chart, target));
    if (!judgedChart) return null;
    // The aspect lints name a drawn height here, or none: render reports them with no patch and sends the caller to measure.
    pushAll(envelope.warnings, judgedChart.warnings.filter((warning) => warning.severity !== 'error' && warning.code !== 'plot-under-floor' && SIZE_PATCH_CODES.has(warning.code)));
    return { ...measured, target: resolved.request.target };
  });
}

/**
 * The central document lints judge the authored document, so they carry
 * document paths. Layout reports the same codes per chart; those copies go.
 */
export function addDocumentLints(
  doc: BoardplotDoc, envelope: DocumentEnvelope,
  drawn: readonly { name: string; chart: DrawnChart; drawsWith?: (changed: Record<string, unknown>, code: string) => boolean }[] = [],
): void {
  const central = new Set<string>(docLintCodes);
  // A root theme reaches every chart: name each page variable once at its source path.
  const variables = new Set<string>();
  envelope.warnings = envelope.warnings.filter((warning) => !central.has(warning.code) && (warning.code !== 'css-var-fallback-used'
    || (!variables.has(`${warning.path}\0${warning.message}`) && Boolean(variables.add(`${warning.path}\0${warning.message}`)))));
  const lintDoc = { ...doc, charts: doc.charts.map((chart) => {
    const entry = drawn.find((candidate) => candidate.name === chart.name);
    return { ...chart, geometry: entry?.chart.geo, ...(entry?.drawsWith ? { drawsWith: entry.drawsWith } : {}) };
  }) };
  pushAll(envelope.warnings, runDocLints(lintDoc, true).map((warning) => completeDocumentDiagnostic(doc, warning)));
  // Design advice follows a drawing; a refused document gets its errors alone.
  if (!envelope.errors.length) pushAll(envelope.warnings, runDocAdvice(lintDoc, true).map((warning) => completeDocumentDiagnostic(doc, warning)));
}
