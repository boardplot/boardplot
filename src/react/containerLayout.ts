import { INTERACTIVE_LAYOUT, LIVE_NOTE_SHOW, STORY_NAVIGATION } from '../core/footer';
import { shownNoteKinds } from '../core/notes';
import { linkStaticFooter } from '../core/staticFooter';
import { getChart } from '../core/registry';
import { chartSizing, hostlessHeight, LIVE_CARD_FLOOR } from '../core/sizing';
import { layoutResolvedRequest, measureLayout, type ResolvedChartRequest } from '../core/request';
import type { LayoutResult } from '../core/types/scene';

export type ContainerFit = 'fill' | 'content';

export function containerFit(type: string, fit?: ContainerFit): ContainerFit {
  if (fit !== undefined && fit !== 'fill' && fit !== 'content') throw new Error('fit must be fill or content');
  return fit ?? (getChart(type)?.sizing ?? chartSizing(type)).fit;
}

/** The height a filling chart of this type takes at a width when its host gives it none. */
export function containerHostlessHeight(type: string, width: number, fallbackHeight: number): number {
  return hostlessHeight(getChart(type)?.sizing ?? chartSizing(type), width, fallbackHeight);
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
 * it is asked for: at the same width both surfaces draw the same plot at the same height.
 */
export function layoutContainerRequest(request: ResolvedChartRequest, fit?: ContainerFit) {
  // React draws the Back and Next row of a story; static output does not (core/story).
  if ((request.options as { story?: unknown }).story) request = { ...request, options: { ...request.options, [STORY_NAVIGATION]: true } as typeof request.options };
  if (fit === 'content') {
    linkStaticFooter();
    const open = withOpenHeight({ ...request, options: { ...request.options, [LIVE_CARD_FLOOR]: true } as typeof request.options });
    const drawn = layoutResolvedRequest(open);
    if (poorLiveCard(open, drawn)) {
      const plain = withOpenHeight(request);
      return measuredRefusal(plain, layoutResolvedRequest(plain), fit);
    }
    return measuredRefusal(open, drawn, fit);
  }
  // The note kinds the React footer prints reach the frame through a composing chart too (LIVE_NOTE_SHOW).
  const show = shownNoteKinds(request.options as Parameters<typeof shownNoteKinds>[0]);
  request = { ...request, options: { ...request.options, [INTERACTIVE_LAYOUT]: true, [LIVE_CARD_FLOOR]: true, ...(show ? { [LIVE_NOTE_SHOW]: show } : {}) } as typeof request.options };
  const drawn = layoutResolvedRequest(request);
  if (poorLiveCard(request, drawn)) {
    const { [LIVE_CARD_FLOOR]: _live, ...options } = request.options as Record<PropertyKey, unknown>;
    const plain = { ...request, options: options as typeof request.options };
    return measuredRefusal(plain, layoutResolvedRequest(plain));
  }
  return measuredRefusal(request, drawn);
}

/**
 * A card under 200 px draws only when it stays readable. A bar that has to hide a category name,
 * or a plot narrower than 60 px, refuses as before with the 200 px floor (a line with no measured
 * width draws a 10 px plot, and a bar in a short pinned height draws names over each other).
 */
function poorLiveCard(request: ResolvedChartRequest, result: LayoutResult): boolean {
  if (result.refused || request.size.width >= 200) return false;
  return result.plot.w < 60 || (result.type === 'bar' && result.labels.some((label) => label.hidden && label.id.startsWith('category:')));
}

/** Fixed frames keep their verified compact floor; open heights use the full-form measurement. */
function measuredRefusal(request: ResolvedChartRequest, result: LayoutResult, fit?: ContainerFit): LayoutResult {
  return result.refused && (fit === 'content' || !request.fixed.height) ? measureLayout(request, result).refused! : result;
}
