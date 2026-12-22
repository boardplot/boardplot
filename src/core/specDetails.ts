/**
 * Publishes the words and the repairs of a spec that validation refuses (see
 * `core/deferred`): the findings of a chart whose options, data or annotations
 * fail, and the reasons behind each option key a type does not take. Linking
 * this module makes a refusal synchronous. The CLI, the MCP server, `boardplot`,
 * `boardplot/validate` and `react/prepare` do; `react/spec` fetches this chunk
 * for the first spec that needs it.
 *
 * An entry links it by calling `linkSpecDetails()`, for the reason
 * `core/themeShapeRules` gives. Importing the module still publishes.
 */

import { publishDeferred } from './deferred';
import { refuseAnnotations, refuseInput, refusePanelOptions, refuseStrippedKeys, refuseType, refuseTypeAnnotations } from './doc/chartRefusal';
import { LEGEND_DRAWS_REASONS, legendDrawsDescription, refusedKeyDescription, refusedKeyError } from './schema/capabilityReasons';

const specDetails = {
  refuseAnnotations, refuseInput, refusePanelOptions, refuseStrippedKeys, refuseType, refuseTypeAnnotations,
  LEGEND_DRAWS_REASONS, legendDrawsDescription, refusedKeyDescription, refusedKeyError,
};
export type SpecDetails = typeof specDetails;

export function linkSpecDetails(): void {
  publishDeferred('spec-details', specDetails);
}

linkSpecDetails();
