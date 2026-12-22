import { chartString } from './strings/format';
import type { BaseOptions } from './types/options';

export function intervalText(low: string, high: string, closed = false, options?: Pick<BaseOptions, 'locale' | 'strings'>): string {
  return chartString(options, closed ? 'intervalClosed' : 'intervalOpen', { v1: low, v2: high });
}
