/**
 * a grid under legend 'none', and a grid with no legend set where a panel draws
 * two or more series, keys only the series no panel names. A titled single-series panel, and a line or combo
 * panel whose end labels or own key row name every series, are keyed already.
 * The grid's key row lists the rest, and the grid draws none when every panel
 * is keyed. The code lives in the grid core (ChartCore.requiredKey), outside
 * the shared legend policy, so the other React entries do not carry it.
 */

import { frameTextOptions, normalizeLegendOption, solveFrame, type FrameInput, type FrameResult, type LegendItemInput } from '../frame';
import { keysNeedNames, legendIsCovered, normalizedName } from '../legendPolicy';
import { createOccupiedIndex, type OccupiedIndex } from '../label/occupied';
import { NormalizeError, resolveCanvasOptions, resolveSize } from '../normalize/shared';
import { EARLIER_PARTIAL_LEGEND_ID } from '../partialWords';
import { getChart } from '../registry';
import { isMetricStackData } from '../charts/grid/metricStack';
import { collectSeriesIdentities, identityAppearance, needsSeriesKey } from '../seriesIdentity';
import { CARD_CLASS_WIDTH, prepareFitLayout, type FitLayout } from '../sizing';
import { authoredStrings } from '../strings';
import { mergeLocale } from '../normalize/optionShapes';
import { canvasMargin, panelTypeClass, resolveTheme, themeForWidth, typeWidthClass, type TypeWidthClass } from '../theme';
import { defaultMeasurer, type TextMeasurer } from '../text';
import { gridShare } from './varianceTiers';
import type { ChartCore, ChartOptions } from '../registry';
import type { GridOptions, LegendOptions, LocaleSpec } from '../types/options';
import type { Geometry, LayoutResult, LintWarning } from '../types/scene';
import type { Theme } from '../types/theme';

/** Internal grid option: the series ids the grid's key row lists. Authored JSON cannot set it. */
const GRID_KEY_ONLY = Symbol('gridKeyOnly');
/** A grid with its legend off only restores keys needed to identify series. */
const GRID_PARTIAL_KEY_OFF = Symbol('gridPartialKeyOff');

/** Whether a grid keeps each line panel's own end names: under legend 'none', or a key row that keys only some series. */
export function gridPanelsKeepEndNames(options: { legend?: unknown }): boolean {
  return options.legend === 'none' || (options as { [GRID_KEY_ONLY]?: unknown })[GRID_KEY_ONLY] !== undefined;
}

/** The grid key's items, kept to the ids GRID_KEY_ONLY names when it is set. */
function gridKeyItems<T extends { id: string }>(items: T[], options: object): T[] {
  const only = (options as { [GRID_KEY_ONLY]?: ReadonlySet<string> })[GRID_KEY_ONLY];
  return only ? items.filter((item) => only.has(item.id)) : items;
}

/** The width class every panel inherits: a slot-sized panel is not a canvas (the boundary the aspect lints draw for the same reason). */
export const gridTypeClass = (options: Pick<GridOptions, 'size'>): TypeWidthClass => panelTypeClass(options) ?? typeWidthClass(resolveSize(options.size).width);

/** A panel draws its hatches at its own hatchStrength, else at the grid's. */
export function hatchStrengthFor(panel: Record<string, unknown>, grid: { hatchStrength?: number }): { hatchStrength?: number } {
  const strength = (panel.hatchStrength as number | undefined) ?? grid.hatchStrength;
  return strength === undefined ? {} : { hatchStrength: strength };
}

/** What a panel takes from the options of its grid. Its own theme, locale, hatchStrength and words win. */
export function handedDown(panel: Record<string, unknown>, grid: LegendGridOptions, theme: unknown): object {
  return {
    target: grid.target, theme: panel.theme ?? theme,
    locale: mergeLocale(grid.locale, (panel.locale ?? undefined) as LocaleSpec | string | undefined),
    ...hatchStrengthFor(panel, grid),
    ...(grid.strings ? { strings: { ...authoredStrings(grid), ...(panel.strings as object) } } : {}),
  };
}

type LegendPanel = { type: string; title?: string; data: unknown; options?: object; annotations?: unknown[] };
type LegendGridOptions = Omit<GridOptions, 'columns'>;

/** Each chart panel's own legend items, once per name and look, for the grid key and legend panels. */
export function collectGridLegendItems(panels: LegendPanel[], options: LegendGridOptions, measure: TextMeasurer): { items: LegendItemInput[]; redundant: boolean } {
  const items: LegendItemInput[] = [];
  const seen = new Map<string, number>();
  let titlesCoverItems = true;
  const appearances = new Set<string>();
  const theme = resolveTheme(options.theme);
  const typeClass = gridTypeClass(options);
  const partialKeyOff = (options as { [GRID_PARTIAL_KEY_OFF]?: true })[GRID_PARTIAL_KEY_OFF];
  for (const panel of panels) {
    if (panel.type === 'text' || panel.type === 'legend') continue;
    const definition = getChart(panel.type);
    if (!definition) continue;
    const panelOptions = (panel.options ?? {}) as Record<string, unknown>;
    const panelIdentities = collectSeriesIdentities(definition.layout, panel.data, {
      ...definition.defaults, ...panelOptions,
      ...(panel.annotations ? { annotations: panel.annotations } : {}),
      ...(options.palette !== undefined && panelOptions.palette === undefined ? { palette: options.palette } : {}),
      ...handedDown(panelOptions, options, options.theme),
      size: options.size, measure, typeClass,
    });
    const identities = partialKeyOff ? panelIdentities.filter(item => item.id !== EARLIER_PARTIAL_LEGEND_ID) : panelIdentities;
    const title = options.sharedAxis === 'category' && panels.length > 1 && panelOptions.title === false
      ? undefined : panel.title ?? panelOptions.title;
    if (identities.length > 0) {
      titlesCoverItems &&= identities.length === 1 && typeof title === 'string' &&
        normalizedName(title) === normalizedName(identities[0]!.label) && identities[0]!.value === undefined;
    }
    for (const item of identities) {
      appearances.add(identityAppearance(item, theme));
      // A tier key names the better/worse rule once across bars and pins.
      // A series keeps one entry when its panels differ only in markers (a dense
      // panel drops them): the dot shows only when every panel draws the same ones.
      const { marker, ...look } = item;
      const key = panel.type === 'variance' && item.id.startsWith('tone:')
        ? JSON.stringify([item.label, item.id])
        : JSON.stringify([item.label, identityAppearance(look, theme)]);
      const at = seen.get(key);
      if (at === undefined) {
        seen.set(key, items.length);
        items.push(item);
      } else if (JSON.stringify(items[at]!.marker) !== JSON.stringify(marker)) {
        const { marker: _dropped, ...plain } = items[at]!;
        items[at] = plain;
      }
    }
  }
  return { items, redundant: titlesCoverItems && appearances.size === 1 };
}

/** The ordered grid key row, unless identical swatches only repeat panel titles. */
export function gridLegendInput(collected: ReturnType<typeof collectGridLegendItems>, legendOptions: LegendOptions, options: object, warnings: LintWarning[]): FrameInput['legend'] {
  let keyed = gridKeyItems(collected.items, options);
  if (keyed.length === 0) {
    warnings.push({ code: 'grid-legend-empty', severity: 'warn', message: 'grid legend requested but no chart panel contributes legend items — legend omitted' });
    return undefined;
  }
  if (collected.redundant) {
    warnings.push({ code: 'grid-legend-redundant', severity: 'warn', field: ['options', 'legend'],
      message: 'Grid legend omitted because identical swatches repeat every panel title',
      suggest: 'Remove options.legend to use the panel titles.',
      fix: [{ op: 'remove', path: '/options/legend' }],
    });
    return undefined;
  }
  if (legendOptions.order) {
    const rank = new Map(legendOptions.order.map((id, index) => [id, index]));
    keyed = [...keyed].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  return { options: legendOptions, items: keyed };
}

/** The grid's own frame around its panels: titles, notes and the key row. */
export function solveGridFrame(options: LegendGridOptions, legend: FrameInput['legend'], theme: Theme, measure: TextMeasurer, occupied: OccupiedIndex): FrameResult {
  const size = resolveSize(options.size);
  return solveFrame({
    size,
    margin: { ...canvasMargin(theme, size.width), ...options.margin },
    ...frameTextOptions(options),
    legend,
    theme,
    measure,
  }, occupied);
}

type KeyRow = Pick<Geometry, 'legend' | 'scene'>;

/** The key row a grid with a set legend would draw, from its frame alone: no panel is laid out. */
function gridKeyRow(panels: LegendPanel[], options: LegendGridOptions): KeyRow {
  options = { ...resolveCanvasOptions(options), sharedAxis: gridShare(panels, options.sharedAxis) };
  const { width: w, height: h } = resolveSize(options.size);
  const measure = options.measure ?? defaultMeasurer;
  const theme = themeForWidth(resolveTheme(options.theme), panelTypeClass(options) ?? typeWidthClass(w));
  const legend = gridLegendInput(collectGridLegendItems(panels, options, measure), normalizeLegendOption(options.legend as LegendOptions), options, []);
  const frame = solveGridFrame(options, legend, theme, measure, createOccupiedIndex({ x: 0, y: 0, w, h }));
  return { legend: frame.legend, scene: frame.nodes };
}

/** A grid legend panel already names the keys the grid legend would. */
function hasLegendPanel(data: unknown): boolean {
  const panels = (data as { panels?: { type?: unknown }[] } | undefined)?.panels;
  return Array.isArray(panels) && panels.some((panel) => panel?.type === 'legend');
}

/** Whether a chart panel draws two or more series that only a key can name. */
function panelNeedsKey(data: unknown): boolean {
  const panels = (data as { panels?: { type?: string; data?: unknown; options?: object }[] } | undefined)?.panels;
  return Array.isArray(panels) && panels.some((panel) => typeof panel.type === 'string' && needsSeriesKey(getChart(panel.type)?.type ?? panel.type, panel.data, panel.options));
}

/** The key items that no drawn label, panel title or panel key row names. */
function uncoveredKeys(baseline: Geometry<object, object>, candidate: KeyRow, data: unknown, options: ChartOptions): NonNullable<Geometry['legend']>['items'] {
  if (!keysNeedNames(baseline, candidate) || legendIsCovered(baseline, candidate, data, options)) return [];
  return candidate.legend!.items.filter((item) => {
    if (legendIsCovered(baseline, { ...candidate, legend: { ...candidate.legend!, items: [item] } }, data, options)) return false;
    // A line panel whose end names moved into its own key row names its series there.
    // Its label adds the latest value ("Web 32%"), so the name is matched as whole words.
    const name = keyName(candidate, item.labelId);
    const fullName = new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u');
    return !name || !baseline.scene.some((node) => node.t === 'text' && node.part === 'legendLabel' && node.id.includes('/') &&
      node.owner.seriesId === item.id && fullName.test(normalizedName(node.lines.join(' '))));
  });
}

/** The key row text of one candidate key item, as the reader reads it. */
function keyName(candidate: Pick<Geometry, 'scene'>, labelId: string): string {
  const label = candidate.scene.find((node) => node.id === labelId);
  return label?.t === 'text' ? normalizedName(label.lines.join(' ')) : '';
}

/**
 * The grid layout under legend 'none'. The grid tries the key row the theme
 * requires. Each key item that no drawn label names, and no panel's own key
 * row names, stays in it. With none left the 'none' layout stands; with some
 * left the grid is laid out once more with a key row of those series only.
 */
export function gridRequiredKey<D, O extends ChartOptions, M extends object, DV extends object>(
  this: ChartCore<D, O, M, DV>, baseline: Geometry<M, DV>, data: D, options: O, fitKeyed: FitLayout<O, M, DV>,
): LayoutResult<M, DV> {
  // With no legend set, the title of a single-series panel names it, also in other words.
  const hidden = options.legend === 'none';
  if (hasLegendPanel(data) || (!hidden && !panelNeedsKey(this.prepare?.(data) ?? data))) return baseline;
  const candidateOptions = { ...options, ...(hidden ? { [GRID_PARTIAL_KEY_OFF]: true } : {}), legend: resolveTheme(options.theme).legend?.required ?? 'top' } as O;
  // A grid whose panels do not fit beside the key throws; it then keeps
  // the layout it has, without the key.
  let tried: LayoutResult<M, DV>;
  try {
    // Most grids name every series in their panels. Their key row shows that before a second layout of all panels.
    // A narrower card takes its height from the wider cards that this second layout measures, so it keeps it.
    const { panels } = (this.prepare?.(data, options) ?? data) as { panels?: LegendPanel[] };
    if (baseline.size.width >= CARD_CLASS_WIDTH && panels && !isMetricStackData(data)
      && uncoveredKeys(baseline, gridKeyRow(panels, { ...candidateOptions, size: baseline.size } as LegendGridOptions), data, options).length === 0) return baseline;
    tried = fitKeyed(candidateOptions);
  } catch (error) {
    if (!(error instanceof NormalizeError)) throw error;
    return baseline;
  }
  if (tried.refused) return baseline;
  const candidate = tried;
  const items = candidate.legend?.items ?? [];
  const uncovered = uncoveredKeys(baseline, candidate, data, options);
  if (uncovered.length === 0) return baseline;
  let keyed: Geometry<M, DV> = candidate;
  if (uncovered.length < items.length) {
    const narrow = prepareFitLayout(this, data);
    try {
      const narrowed = narrow(Object.assign({} as O, candidateOptions, { [GRID_KEY_ONLY]: new Set(uncovered.map((item) => item.id)) }));
      if (!narrowed.refused && narrowed.legend?.items.length) keyed = narrowed;
    } catch (error) {
      if (!(error instanceof NormalizeError)) throw error;
    } finally {
      narrow.finish();
    }
  }
  const names = keyed === candidate ? [] : (keyed.legend?.items ?? []).map((item) => keyName(keyed, item.labelId) || item.id);
  if (hidden) keyed.warnings.push({
    code: 'grid-legend-required',
    severity: 'warn',
    message: names.length > 0
      ? `grid legend cannot be hidden: no direct label names ${names.join(', ')}, so the key row lists ${names.length === 1 ? 'that series' : 'those series'} only`
      : 'grid legend cannot be hidden because no direct label names the colours and markers it keys',
  });
  return keyed;
}
