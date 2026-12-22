/**
 * Steps of a chart request that only some types need. The core of such a type hands its steps over where it
 * names its layout, as it hands over its colour recipes (paintRecipes.ts), so a page carries the steps of the types it draws.
 */
import type { RequestOptions } from './request';
import type { LintWarning } from './types/scene';

interface RequestParts {
  /** Warnings about the authored data, by chart type. */
  input: Readonly<Record<string, (data: unknown, options: RequestOptions) => LintWarning[]>>;
  /** What a request does for the panels of a grid. */
  grid: typeof import('./grid/gridRequest');
}

const input: Record<string, RequestParts['input'][string]> = {};
let grid: RequestParts['grid'] | undefined;

/** Links the steps of a type and returns its layout: a chart definition is public and lists no step. */
export function withRequestParts<L>(parts: Partial<RequestParts>, layout: L): L {
  Object.assign(input, parts.input);
  grid = parts.grid ?? grid;
  return layout;
}

export const typeInputWarnings = (type: string, data: unknown, options: RequestOptions): LintWarning[] => input[type]?.(data, options) ?? [];
/** Only for a request of a grid, whose core is linked by then. */
export const gridParts = (): RequestParts['grid'] => grid!;
