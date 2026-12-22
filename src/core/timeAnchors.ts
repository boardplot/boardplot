/** Numeric annotation x anchors name epoch milliseconds, independent of the axis zone. */
export function timeAnnotationAnchors(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const instant = (value: unknown): unknown => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return value;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : value;
  };
  const anchor = (value: unknown): unknown => value && typeof value === 'object' && 'categoryId' in value
    ? { ...value, categoryId: instant(value.categoryId) } : instant(value);
  const annotation = { ...raw } as Record<string, unknown>;
  for (const key of ['at', 'from', 'to', 'date', 'end']) {
    if (Object.hasOwn(annotation, key)) annotation[key] = anchor(annotation[key]);
  }
  // A plain numeric vs is a value, not an x anchor. An object names a reading.
  if (annotation.kind === 'delta' && typeof annotation.vs === 'object') annotation.vs = anchor(annotation.vs);
  return annotation;
}
