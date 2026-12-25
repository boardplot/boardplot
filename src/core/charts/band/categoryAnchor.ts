import type { AnchorResolution } from '../../annotate';
import type { AnchorRef } from '../../types/annotations';
import type { Id } from '../../types/cell';

type CategoryAnchor = Extract<AnchorRef, { categoryId: Id }>;

/** Resolves the anchors that name one of `items`. A bare id is the item's total. */
export function categoryAnchors<T extends { id: Id }>(items: readonly T[], at: (anchor: CategoryAnchor, index: number, item: T) => AnchorResolution | null): (ref: AnchorRef) => AnchorResolution | null {
  return (ref) => {
    const anchor = typeof ref === 'string' ? { categoryId: ref, edge: 'total' as const } : ref;
    const index = 'categoryId' in anchor ? items.findIndex((item) => item.id === anchor.categoryId) : -1;
    return index < 0 ? null : at(anchor as CategoryAnchor, index, items[index]!);
  };
}
