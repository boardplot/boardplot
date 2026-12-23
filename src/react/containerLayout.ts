import { INTERACTIVE_LAYOUT, LIVE_NOTE_SHOW, STORY_NAVIGATION } from '../core/footer';
import { shownNoteKinds } from '../core/notes';
import { linkStaticFooter } from '../core/staticFooter';
import { getChart } from '../core/registry';
import { chartSizing, hostlessHeight, LIVE_CARD_FLOOR, MEASURED_CARD_WIDTH } from '../core/sizing';
import { layoutResolvedRequest, measureLayout, type ResolvedChartRequest } from '../core/request';
import type { LayoutResult } from '../core/types/scene';

export type ContainerFit = 'fill' | 'content';

export function containerFit(type: string, fit?: ContainerFit): ContainerFit {
  if (fit !== undefined && fit !== 'fill' && fit !== 'content') throw new Error('fit must be fill or content');
  return fit ?? (getChart(type)?.sizing ?? chartSizing(type)).fit;
}

/** The height a filling chart of this type needs at a width: its aspect height, and never less than the floor of a card. */
export function containerHostlessHeight(type: string, width: number, fallbackHeight: number): number {
  const policy = getChart(type)?.sizing ?? chartSizing(type);
  return Math.max(hostlessHeight(policy, width, fallbackHeight), hostlessHeight(policy, width, fallbackHeight, true));
}

/** The same request with the height left to the chart, as `measure --width` and the CLI lay out a width alone. */
function withOpenHeight(request: ResolvedChartRequest): ResolvedChartRequest {
  return { ...request, fixed: { ...request.fixed, height: false }, options: { ...request.options, size: { width: request.size.width } } };
}

/**
 * Content fit lays out the box width alone, with the height left to the chart, as
 * `boardplot render --width` and `measure --width` do, and with the static footer: every note
 * the static image prints, in full. The chart's height is its content, so no line budget
 * protects a frame, and a reader of the live chart sees what a reader of its image sees
 * (ChartFooter draws these lines as HTML). It keeps the box width, as the CLI keeps the width
 * it is asked for: at the same width both surfaces draw the same plot at the same height. The one
 * exception is a dashboard line, bar or waterfall card of 160 to 199 px: the live layout draws it
 * when it stays readable, and the CLI and `measure` refuse it with the 200 px floor.
 */
export function layoutContainerRequest(request: ResolvedChartRequest, fit?: ContainerFit) {
  // React draws the Back and Next row of a story; static output does not (core/story).
  if ((request.options as { story?: unknown }).story) request = { ...request, options: { ...request.options, [STORY_NAVIGATION]: true } as typeof request.options };
  const content = fit === 'content';
  if (content) linkStaticFooter();
  // The note kinds the React footer prints reach the frame through a composing chart too (LIVE_NOTE_SHOW).
  const show = shownNoteKinds(request.options as Parameters<typeof shownNoteKinds>[0]);
  const base = content ? request : { ...request, options: { ...request.options, [INTERACTIVE_LAYOUT]: true, ...(show ? { [LIVE_NOTE_SHOW]: show } : {}) } as typeof request.options };
  const run = (live: boolean | 'left') => {
    const options = { ...base.options, ...(live ? { [LIVE_CARD_FLOOR]: live } : {}) } as typeof request.options;
    const next = { ...base, options };
    const asked = content ? withOpenHeight(next) : next;
    return { asked, drawn: layoutResolvedRequest(asked) };
  };
  const done = ({ asked, drawn }: ReturnType<typeof run>) => measuredRefusal(asked, drawn, fit);
  // The lowered floor matters only under 200 px; from there up the layout is the static one.
  if (request.size.width >= MEASURED_CARD_WIDTH) return done(run(false));
  // Under 200 px a card draws only when it stays readable: a bar tries its names above the bars, then
  // its usual form with the names left, and a card that is poor or refused in both refuses as in static output.
  for (const live of [true, 'left'] as const) {
    const tried = run(live);
    if (!tried.drawn.refused && !poorLiveCard(tried.drawn)) return done(tried);
  }
  return done(run(false));
}

/** A card under 200 px is poor when its plot is under 60 px wide or high, or a bar hides a category name. */
const MIN_LIVE_PLOT = 60;
function poorLiveCard(result: LayoutResult): boolean {
  if (result.refused) return false;
  return result.plot.w < MIN_LIVE_PLOT || result.plot.h < MIN_LIVE_PLOT
    || (result.type === 'bar' && result.labels.some((label) => label.hidden && label.id.startsWith('category:')));
}

/** Fixed frames keep their verified compact floor; open heights use the full-form measurement. */
function measuredRefusal(request: ResolvedChartRequest, result: LayoutResult, fit?: ContainerFit): LayoutResult {
  return result.refused && (fit === 'content' || !request.fixed.height) ? measureLayout(request, result).refused! : result;
}
