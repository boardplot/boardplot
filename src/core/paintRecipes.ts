/**
 * The colours and paint warnings only some chart types make. Each type hands
 * its own over where its core names its layout (`withPaints`), so a page carries
 * the recipes of the types it draws. A page that draws a prepared picture before
 * the chart of its type has loaded links them all (charts/paintRecipes.ts).
 */
import type { LintWarning, PaintWarningRule, ThemePaintSource } from './types/scene';
import type { Theme } from './types/theme';

type PaintKind = 'mix' | 'brighter-pole' | 'ribbon' | 'surface-floor' | 'gantt-row-tint' | 'table-ground' | 'table-ink' | 'page-side-ground' | 'line-band' | 'line-context' | 'line-apart' | 'line-forecast' | 'fan-step' | 'bump-story' | 'bullet-band' | 'total-apart' | 'status-tone' | 'focus-ramp' | 'pie-ramp' | 'group-ramp' | 'quiet-land';
type WarningKind = 'line-band-authored-contrast' | 'bullet-band-lightness' | 'pie-ramp-crowded';

export interface PaintRecipes {
  colors: { readonly [K in PaintKind]?: (theme: Theme, source: Extract<ThemePaintSource, { kind: K }>) => string };
  warnings?: { readonly [K in WarningKind]?: (theme: Theme, rule: Extract<PaintWarningRule, { kind: K }>) => LintWarning[] };
}

const colors: Record<string, (theme: Theme, source: never) => string> = {};
const warnings: Record<string, (theme: Theme, rule: never) => LintWarning[]> = {};

export function linkPaintRecipes(recipes: PaintRecipes): void {
  Object.assign(colors, recipes.colors);
  Object.assign(warnings, recipes.warnings);
}

/** Links the recipes of a type and returns its layout: a chart definition is public and lists no recipe. */
export function withPaints<L>(recipes: PaintRecipes, layout: L): L {
  linkPaintRecipes(recipes);
  return layout;
}

function linked<R>(recipes: Record<string, R>, kind: string): R {
  const recipe = recipes[kind];
  if (!recipe) throw new Error(`no linked chart type paints '${kind}'`);
  return recipe;
}

export const recipeColor = (theme: Theme, source: Extract<ThemePaintSource, { kind: PaintKind }>): string => linked(colors, source.kind)(theme, source as never);
export const recipeWarnings = (theme: Theme, rule: Extract<PaintWarningRule, { kind: WarningKind }>): LintWarning[] => linked(warnings, rule.kind)(theme, rule as never);
