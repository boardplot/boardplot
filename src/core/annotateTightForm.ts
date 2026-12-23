import { defaultAnnotationId, type Annotation } from './types/annotations';
import type { PlacedAnnotation, PlacedLabel } from './types/scene';
import { NO_ARROW_SEAT, TIGHT_FORM } from './annotateParts';

/** The annotations, each `diff` that a layout lost marked to draw as the bracket over its columns; undefined where none is lost. */
export function bracketLostArrows(annotations: readonly Annotation[] | undefined, labels: readonly PlacedLabel[]): Annotation[] | undefined {
  // Events draw in a lane of their own, so the pass numbers the others without them.
  const drawn = annotations?.filter(({ kind }) => kind !== 'event');
  let marked = false;
  const next = annotations?.map((ann) => {
    if (ann.kind !== 'diff' || ann.placement === 'label' || NO_ARROW_SEAT in ann || TIGHT_FORM in ann) return ann;
    if (labels.find(({ id }) => id === `annotation:${defaultAnnotationId(ann, drawn!.indexOf(ann))}`)?.hidden !== 'collision') return ann;
    marked = true;
    return { ...ann, [NO_ARROW_SEAT]: true } as Annotation;
  });
  return marked ? next : undefined;
}

/**
 * The annotations of a column, combo or line layout, marked to take the least room: a growth rate in its run however short that is, brackets
 * in list order, and on a combo a difference as the arrow between its columns. Undefined where that form cannot print more than this layout:
 * every label has its seat, or the only comparison is a growth rate with room in its run.
 * Room for a comparison beside the marks can cost category names, and room over them can refuse a chart of a fixed height.
 */
export function inTightForm(annotations: readonly Annotation[] | undefined, layout: { refused?: false; labels: readonly PlacedLabel[]; annotations: readonly PlacedAnnotation[] } | { refused: true }, host: 'column' | 'combo' | 'line'): Annotation[] | undefined {
  const isDifference = ({ kind }: { kind: string }) => kind === 'diff' || kind === 'delta';
  const comparisons = annotations?.filter((ann) => ann.kind === 'cagr' || isDifference(ann)) ?? [];
  if (comparisons.length === 0 || annotations!.some((ann) => TIGHT_FORM in ann || NO_ARROW_SEAT in ann)) return undefined;
  const onCombo = host === 'combo' && comparisons.some(isDifference);
  const marked = () => annotations!.map((ann) => ({ ...ann, [TIGHT_FORM]: true, ...(onCombo && isDifference(ann) ? { placement: 'label' } : {}) }) as unknown as Annotation);
  if (layout.refused) return marked();
  const { labels, annotations: placed } = layout;
  const overRun = labels.some(({ slots }) => slots[0] === 'aboveArm');
  if (comparisons.length === 1 && comparisons[0]!.kind === 'cagr' && !overRun) return undefined;
  const brackets = new Set(onCombo ? placed.flatMap((ann) => (isDifference(ann) ? ann.labelId ?? [] : [])) : []);
  // A category name counts for any reason: the names left out as redundant can all print where the comparisons take less room.
  const overPlot = labels.some(({ id, slots }) => brackets.has(id) && slots.includes('aboveArm'));
  if (!labels.some(({ kind, hidden, printedIn }) => hidden === 'collision' || kind === 'category' && hidden || overPlot && hidden && !printedIn)) return undefined;
  return marked();
}
