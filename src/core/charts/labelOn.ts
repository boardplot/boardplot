import { labelsOffKeepsNames } from '../theme';
import type { BaseOptions, LabelContent, LabelKind } from '../types/options';

/**
 * Whether a label kind shows. `labels: false` takes the values off; the
 * `names` kinds stay where the chart keeps its names.
 */
export function labelOn(options: Pick<BaseOptions, 'labels'>, kind: LabelKind, names: readonly LabelKind[] = ['category']): boolean {
  if (options.labels === false) return names.includes(kind) && labelsOffKeepsNames(options);
  return options.labels?.[kind] !== false;
}

/** The gate of a label kind: false, true, or the authored content. */
export function kindSetting(options: Pick<BaseOptions, 'labels'>, kind: LabelKind): boolean | LabelContent {
  if (options.labels === false) return labelOn(options, kind);
  const setting = options.labels?.[kind];
  return setting === undefined ? true : setting;
}

/** What a label kind prints: the authored content, `usual` when the options name none, null when the kind is off. */
export function kindContent(options: Pick<BaseOptions, 'labels'>, kind: LabelKind, usual: LabelContent): LabelContent | null {
  const setting = kindSetting(options, kind);
  if (setting === false) return null;
  return Array.isArray(setting) ? setting : usual;
}

/** Whether value-line labels print. `labels.valueLine: false` takes them off; `labels: false` keeps them, as before. */
export function valueLineLabelsOn(options: Pick<BaseOptions, 'labels'>): boolean {
  return options.labels === false || options.labels?.valueLine !== false;
}
