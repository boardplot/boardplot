/** What every finding says about its place: the field it is about, and the value it met there. */

/** Where a finding points, as a reader writes it: its display path, else its JSON Pointer in dots. */
function findingWhere(finding: { path?: string; displayPath?: string }): string {
  if (finding.displayPath) return finding.displayPath;
  const path = finding.path ?? '';
  return path.startsWith('/') ? path.slice(1).split('/').map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~')).join('.') : path;
}

/**
 * A schema message that names the field it is about, so a reader who sees only
 * the message ("Invalid input: expected string, received object") still knows
 * which field to change. The root has no path to name.
 */
export function atPath(finding: { path?: string; displayPath?: string }, message: string): string {
  const where = findingWhere(finding);
  return where === '' || message.startsWith(`${where}: `) ? message : `${where}: ${message}`;
}

/** The message without the path `atPath` put in front, for a view that prints the path beside it. */
export function messageText(finding: { path?: string; displayPath?: string; message: string }): string {
  const where = findingWhere(finding);
  return where !== '' && finding.message.startsWith(`${where}: `) ? finding.message.slice(where.length + 2) : finding.message;
}

export function receivedDescription(value: unknown, found = true) {
  if (!found) return { type: 'missing' };
  if (Array.isArray(value)) return { type: 'array', length: value.length };
  if (value !== null && typeof value === 'object') return { type: 'object', keys: Object.keys(value) };
  if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'number', value: String(value), nonFinite: true };
  return { type: value === null ? 'null' : typeof value, value };
}
