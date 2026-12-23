import type { ColumnOverride } from './types/options';
import type { LintWarning } from './types/scene';
import { canonicalChartType } from './registry';

/** The types whose authored widths give way before a chart refuses. */
export const TRACK_WIDTH_TYPES: ReadonlySet<string> = new Set(['bullet', 'dot', 'likert', 'butterfly', 'slope', 'kpi', 'pyramid', 'box', 'funnel', 'bar']);

const WIDTH_WARNINGS: ReadonlySet<string> = new Set(['generated-column-width-capped', 'generated-column-width-floored']);

/** Widths to try after `authored` failed: half and double, in turn, up to the canvas. */
function nearbyWidths(authored: number, canvasW: number): number[] {
  const tries: number[] = [];
  for (let factor = 2; authored / factor >= 1 || authored * factor <= canvasW; factor *= 2) {
    if (authored / factor >= 1) tries.push(Math.floor(authored / factor));
    if (authored * factor <= canvasW) tries.push(Math.ceil(authored * factor));
  }
  return tries;
}

/**
 * One step down to a panel: a panel of a list, by id and index, a slice of a grid template, by the id of the panel it
 * builds and its key, or the template of a repeat with no slices of its own, which stands for every panel it builds.
 */
export type WidthStep = { id: string; index: number } | { id: string; slice: string } | 'template';

/** The authored path of a step list. A slice is a grid level itself, so the step after it has no `data` of its own. */
const widthStepField = (path: readonly WidthStep[]): (string | number)[] => path.flatMap((step, at) => {
  const previous = path[at - 1];
  const entry = previous !== undefined && previous !== 'template' && 'slice' in previous ? [] : ['data'];
  if (step === 'template') return [...entry, 'template'];
  return 'slice' in step ? [...entry, 'template', 'data', 'bySlice', step.slice] : [...entry, 'panels', step.index];
});

/** The authored overrides of one chart: the chart itself, or a panel of a grid at any depth, which `path` leads to. */
export interface WidthGroup {
  overrides: Readonly<Record<string, ColumnOverride>>;
  path?: readonly WidthStep[];
}

export interface MovedWidths {
  overrides: Record<string, ColumnOverride>[];
  warnings: LintWarning[];
  /** The columns whose width moved, per group. */
  moved: readonly (readonly string[])[];
}

/**
 * The overrides that draw on a canvas where the authored ones refuse, with the warnings that say what moved.
 * A width changes how many lines the names take, so it can raise the height a chart needs. All the widths clear
 * together, then each comes back in turn: as authored if the chart draws, else at the first tested width that
 * draws, else it stays unset. `undefined` means the chart refuses with every width unset too, so no width is
 * the cause. Only the refusal path pays for these layouts.
 */
export function widthsThatDraw(groups: readonly WidthGroup[], canvasW: number, draws: (overrides: readonly Record<string, ColumnOverride>[]) => boolean): MovedWidths | undefined {
  const held = groups.map((group) => Object.fromEntries(Object.entries(group.overrides).map(([id, { width: _width, ...rest }]) => [id, rest as ColumnOverride])));
  if (!draws(held)) return undefined;
  const warnings: LintWarning[] = [];
  const moved: string[][] = groups.map(() => []);
  groups.forEach(({ overrides, path = [] }, at) => {
    const withWidth = (id: string, width: number) => held.map((group, index) => (index === at ? { ...group, [id]: { ...group[id]!, width } } : group));
    for (const [id, { width }] of Object.entries(overrides)) {
      if (width === undefined) continue;
      if (draws(withWidth(id, width))) { held[at]![id] = { ...held[at]![id]!, width }; continue; }
      const seat = nearbyWidths(width, canvasW).find((nearby) => draws(withWidth(id, nearby)));
      if (seat !== undefined) held[at]![id] = { ...held[at]![id]!, width: seat };
      moved[at]!.push(id);
      const wide = seat === undefined ? width > canvasW / 4 : seat < width;
      const where = seat === undefined ? 'the column keeps its unset width' : `the column takes ${seat} px`;
      warnings.push({
        code: wide ? 'generated-column-width-capped' : 'generated-column-width-floored', severity: 'warn',
        field: [...widthStepField(path), 'options', 'columnOverrides', id, 'width'],
        message: `${path.flatMap((step) => (step === 'template' ? [] : [`[${step.id}] `])).join('')}columnOverrides.${id}.width ${width} does not draw on this canvas, so ${where}`,
        suggest: seat === undefined ? `Remove columnOverrides.${id}.width, or give the chart more room.` : `Set columnOverrides.${id}.width to ${seat}, or give the chart more room.`,
      });
    }
  });
  return { overrides: held, warnings, moved };
}

export const staleWidthWarning = (warning: LintWarning, columns: readonly string[], path: readonly WidthStep[] = []) => {
  if (!WIDTH_WARNINGS.has(warning.code)) return false;
  // A grid prefixes each warning with the id of the panel it came from, at every depth. A repeat's panels take their ids from its slices.
  let text = warning.message;
  for (const step of path) {
    const prefix = step === 'template' ? text.slice(0, text.indexOf('] ') + 2) : `[${step.id}] `;
    if (prefix.length < 3 || prefix[0] !== '[' || !text.startsWith(prefix)) return false;
    text = text.slice(prefix.length);
  }
  return columns.some((id) => text.startsWith(`columnOverrides.${id}.`));
};

/** Replaces what a tried width warned with what the author's own width did. */
export function movedWidthWarnings(warnings: readonly LintWarning[], fit: MovedWidths): LintWarning[] {
  return [...warnings.filter((warning) => !staleWidthWarning(warning, fit.moved[0]!)), ...fit.warnings];
}

export interface WidthEntry { id?: string; type?: string; options?: { columnOverrides?: Record<string, ColumnOverride> }; data?: WidthLevel }

export interface WidthLevel { panels?: WidthEntry[]; template?: WidthEntry; repeat?: { dimension: string; values: string[] }; bySlice?: Record<string, WidthLevel> }

export const hasAuthoredWidth = (overrides: Record<string, ColumnOverride> | undefined): overrides is Record<string, ColumnOverride> =>
  overrides !== undefined && Object.values(overrides).some((override) => override.width !== undefined);

export const ownWidthGroups = (type: string, options: WidthEntry['options']): WidthGroup[] => (TRACK_WIDTH_TYPES.has(canonicalChartType(type) ?? type) && hasAuthoredWidth(options?.columnOverrides) ? [{ overrides: options.columnOverrides }] : []);
