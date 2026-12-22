import type { Geometry } from '../types/scene';

/** Every raw draw of the provisional line must also be the drawing the grid key would select. */
export const GRID_LINE_KEY_TRIAL = Symbol('gridLineKeyTrial');
export interface GridLineKeyTrial { calls: number; same: boolean }

/**
 * On a narrow canvas a plain line whose
 * end names do not fit names its lines where they are drawn, not in a key
 * row; the key row stays the fallback when an inline name finds no seat.
 */
export const INLINE_FALLBACK_MAX_WIDTH = 480;

/** Internal second pass: a bounded end-label set that needs a key; 'inline' when it replaces authored inline names, which the pass drops. */
export const END_LABEL_KEY = Symbol('lineEndLabelKey');

/** A line whose end values found no seat at their points prints them in a key row. */
export const endsInKey = (geometry: Geometry): boolean =>
  geometry.warnings.some(warning => warning.code === 'line-end-label-key' && warning.severity === 'info');
