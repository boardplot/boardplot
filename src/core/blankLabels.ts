import type { Category } from './types/data';

/** Grid records and notes name a blank category the same way they name an omitted label. */
export function withBlankCategoryLabelsOmitted<D>(data: D): D {
  const categories = (data as { categories?: (Category | string)[] } | null)?.categories;
  const blank = (category: Category | string): category is Category => typeof category === 'object' && category?.label === '';
  if (!Array.isArray(categories) || !categories.some(blank)) return data;
  return { ...data, categories: categories.map(category => blank(category) ? { ...category, label: undefined } : category) };
}
