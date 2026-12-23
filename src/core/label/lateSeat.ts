import type { PlacedLabel } from '../types';

/** Why a label was hidden before it took a seat behind every other label. The size searches still count it so: the seat puts a value on the chart and never changes the height they choose. */
export const LATE_SEAT = Symbol('boardplot.lateSeat');
export interface LateSeated { [LATE_SEAT]?: PlacedLabel['hidden'] }
