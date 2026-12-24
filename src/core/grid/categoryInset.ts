import { drawnVariant } from '../stackAdds';
import type { LintWarning } from '../types/scene';

/**
 * The room a grid takes off each end of a panel's category range, in px. The
 * plot keeps its edges: only the categories move in, so stacked panels keep
 * one axis line while their category centres line up.
 */
const CATEGORY_INSET = Symbol('categoryInset');

export interface CategoryInset {
  left: number;
  right: number;
}

export const NO_CATEGORY_INSET: CategoryInset = Object.freeze({ left: 0, right: 0 });

export const categoryInsetOf = (options: object | undefined): CategoryInset =>
  (options as { [CATEGORY_INSET]?: CategoryInset } | undefined)?.[CATEGORY_INSET] ?? NO_CATEGORY_INSET;

/** Extra band steps after each category, which a grid passes to the panels that share the axis of a column panel. */
const CATEGORY_GAPS = Symbol('categoryGaps');

export const categoryGapsOf = (options: object | undefined): readonly number[] | undefined =>
  (options as { [CATEGORY_GAPS]?: readonly number[] } | undefined)?.[CATEGORY_GAPS];

/** The share of a band an absolute variance bar fills when nothing narrows it. */
export const VARIANCE_BAND_SHARE = 0.7;

/** The share of a band the columns fill, which a grid passes to the variance panels on the same categories. */
const COLUMN_SHARE = Symbol('columnShare');

export const columnShareOf = (options: object | undefined): number | undefined =>
  (options as { [COLUMN_SHARE]?: number } | undefined)?.[COLUMN_SHARE];

/** The category names a grid passes to the panels with the same categories, and the warning of the panel they come from. */
const CATEGORY_NAMES = Symbol('categoryNames');

export interface SharedNames { keep: readonly boolean[]; warnings: LintWarning[] }

/** The part of a category row's input that holds the names its grid shares. */
export const sharedNamesOf = (options: object): { shared?: SharedNames } => {
  const shared = (options as { [CATEGORY_NAMES]?: SharedNames })[CATEGORY_NAMES];
  return shared ? { shared } : {};
};

/** The space over the plot of a column panel, inside its frame, for its top value labels. */
export const COLUMN_TOP_PAD = 8;

/** The height of the category row of a column, by its plot: only where that row and COLUMN_TOP_PAD are all it takes from the frame, at every height. */
export const columnNameBand = new WeakMap<object, number>();

/** The options a panel's relayout reads the settled inset, gaps, column share and names from. */
export const categoryAnchorOptions = (anchored: { categoryInset?: CategoryInset; categoryGaps?: readonly number[]; columnShare?: number; categoryNames?: SharedNames } | undefined): object => ({
  ...(anchored?.categoryInset && (anchored.categoryInset.left > 0 || anchored.categoryInset.right > 0) ? { [CATEGORY_INSET]: { ...anchored.categoryInset } } : {}),
  ...(anchored?.categoryGaps ? { [CATEGORY_GAPS]: anchored.categoryGaps } : {}),
  ...(anchored?.columnShare === undefined ? {} : { [COLUMN_SHARE]: anchored.columnShare }),
  ...(anchored?.categoryNames ? { [CATEGORY_NAMES]: anchored.categoryNames } : {}),
});

/**
 * Whether a grid panel may take a category inset: a column (grouped or stacked), a plain line, a combo or a
 * variance panel. Every other type and variant (an area, also through `valueAxis.percent`, a rank line, a
 * 100% column, a sparkline, a waterfall) draws as before, and so does every panel of its grid column.
 */
export const takesCategoryInset = (type: string, options: unknown): boolean => {
  if (type === 'combo' || type === 'variance') return true;
  // The variant the panel draws: `valueAxis.percent` draws a 100% column or a 100% area whatever `variant` says.
  const variant = drawnVariant(type, (options ?? {}) as { variant?: string; valueAxis?: { percent?: boolean } });
  if (type === 'column') return variant === undefined || variant === 'grouped' || variant === 'stacked';
  if (type === 'line') return variant === undefined || variant === 'line';
  return false;
};

/** The holder a grid panel's relayout reads its category inset from: present only where the panel may take one. */
export const panelAnchoring = (type: string, options: unknown): { categoryInset?: CategoryInset } =>
  takesCategoryInset(type, options) ? { categoryInset: { left: 0, right: 0 } } : {};

/** The category range inside a plot span: the inset comes off both ends, with the 10 px floor every span keeps. */
export function insetRange(x: number, w: number, inset: CategoryInset): { x: number; w: number } {
  if (inset.left === 0 && inset.right === 0) return { x, w };
  return { x: x + inset.left, w: Math.max(10, w - inset.left - inset.right) };
}
