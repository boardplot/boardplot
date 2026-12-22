/**
 * Publishes what only some specs need (see `core/deferred`): the words and the
 * repairs of a spec that validation refuses, the reasons behind each option key
 * a type does not take, the expansion of repeated charts and the adoption of a
 * full theme object. Linking this module makes each of them synchronous. The
 * CLI, the MCP server, `boardplot`, `boardplot/validate` and `react/prepare`
 * do; `react/spec` fetches this chunk for the first spec that needs it.
 *
 * An entry links it by calling `linkSpecDetails()`, for the reason
 * `core/themeShapeRules` gives. Importing the module still publishes.
 */

import { publishDeferred } from './deferred';
import { refuseAnnotations, refuseInput, refusePanelOptions, refuseStrippedKeys, refuseType, refuseTypeAnnotations } from './doc/chartRefusal';
import { bareFieldErrors, bareFinding, documentSchemaErrors, expandCharts, unknownFieldErrors } from './doc/documentRefusal';
import { settingsErrors } from './doc/schemaFindings';
import { adoptThemeObject } from './doc/themeObject';
import { LEGEND_DRAWS_REASONS, legendDrawsDescription, refusedKeyDescription, refusedKeyError } from './schema/capabilityReasons';
import { linkThemeShapeRules } from './themeShapeRules';

const specDetails = {
  refuseAnnotations, refuseInput, refusePanelOptions, refuseStrippedKeys, refuseType, refuseTypeAnnotations,
  bareFieldErrors, bareFinding, documentSchemaErrors, expandCharts, unknownFieldErrors, settingsErrors, adoptThemeObject,
  LEGEND_DRAWS_REASONS, legendDrawsDescription, refusedKeyDescription, refusedKeyError,
};
export type SpecDetails = typeof specDetails;

export function linkSpecDetails(): void {
  publishDeferred('spec-details', specDetails);
  // `adoptThemeObject` holds the theme checks already, and the adopted theme resolves with them.
  linkThemeShapeRules();
}

linkSpecDetails();
