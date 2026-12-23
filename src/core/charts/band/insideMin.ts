/** The smallest segment that holds a label inside. */
export const INSIDE_MIN_W = 28;
export const INSIDE_MIN_H = 14;

/**
 * Along a column stack the label's line box already carries the digits' air (its leading),
 * so a segment holds its value with 2 px over and under the line box. A 14 px stacked100
 * share then fits a 22 px segment, where an 8 px room would ask 25 px.
 */
export const STACK_ROOM = 4;
