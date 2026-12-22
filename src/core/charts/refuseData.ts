import { NormalizeError } from '../normalize/shared';

/** Refuse the data field at `segments`; the refusal names it as `links[2].value`. */
export function refuseData(code: string, segments: (string | number)[], message: string, suggest?: string): never {
  const path = segments.map((part) => (typeof part === 'number' ? `[${part}]` : `.${part}`)).join('').slice(1);
  throw new NormalizeError(code, path, message, suggest, undefined, ['data', ...segments]);
}
