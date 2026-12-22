import { chartSizing } from '../../sizing';
/** Zod-free gantt chart registration. */

import type { ChartCore } from '../../registry';
import type { GanttData } from '../../types/data';
import { layoutGantt, type GanttDerived, type GanttMarks, type GanttOptions } from './layout';
import { retiredSettings } from './retired';
import { withPaints } from '../../paintRecipes';
import { surfaceRecipes } from '../../paints/surface';

export const ganttCore: ChartCore<GanttData, GanttOptions, GanttMarks, GanttDerived> = {
  type: 'gantt',
  retired: retiredSettings,
  sizing: chartSizing('gantt'),
  title: 'Gantt / timeline',
  summary: 'Project timeline: adaptive calendar, activity spans, cadence rows, events, and elapsed-time context',
  aliases: ['timeline'],
  layout: withPaints(surfaceRecipes, layoutGantt),
  hasHardMinimum: false,
  frameOwnsSourceLimit: true,
  defaults: {},
  annotationKinds: ['event']
};
