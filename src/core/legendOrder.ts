import type { Id } from './types/cell';

/** The key items in the authored order (`legend.order`). Items it does not name keep their own order at the end. */
export function inLegendOrder<T extends { id: Id }>(items: T[], order: readonly Id[] | undefined): T[] {
  if (!order) return items;
  const rank = (id: Id) => order.includes(id) ? order.indexOf(id) : order.length;
  return [...items].sort((a, b) => rank(a.id) - rank(b.id));
}
