/** Cohort data and options schemas, without the chart engine. */

import * as z from 'zod';
import { columnHeadsOption, columnOrderOption, columnOverridesOption, columnVisibilityOption } from '../../schema/generatedColumnOptions';
import { baseOptionsSchema, idSchema, refusedBaseOptions } from '../../schema/shared';
import { cohortKeyRefusals } from './optionRefusals';
import { AVERAGE_ROW_ID } from './retention';
import type { CohortData, CohortOptions } from './types';

const cohortSchema = z.strictObject({
  id: idSchema.describe("Unique cohort identity; the computed average-row id is reserved."),
  label: z.string().optional().describe("Displayed cohort name; defaults to its id."),
  // Null marks a missing count inside the reached span, not a future period.
  active: z
    .array(
      z
        .number()
        .int({
          message:
            'a cohort count is a whole number of members; round to whole members, or scale revenue/FTE retention to whole units before plotting',
        })
        .nonnegative({ message: 'a cohort count cannot be negative' }).nullable(),
    )
    .min(1, { message: 'active[0] is the cohort base; supply at least the period-0 count' }).describe("Whole nonnegative active-member counts from period zero onward; null is a missing count. The first count must be a known positive cohort base; shorter rows leave later periods unobserved."),
  size: z
    .number()
    .int({ message: 'a declared cohort base is a whole number of members' })
    .nonnegative({ message: 'a declared cohort base cannot be negative' })
    .optional()
    .describe('Declared cohort base; VERIFIED against active[0], never used in its place.'),
});

export const cohortDataSchema = z
  .strictObject({
    periodLabel: z
      .string()
      .min(1)
      .optional()
      .describe("Period unit, e.g. 'Month' -> columns M0, M1, ...; omitted gives 'Period 0'."),
    cohorts: z
      .array(cohortSchema)
      .min(2, { message: 'a cohort triangle compares at least two cohorts; one cohort is a line chart' }).describe("At least two cohorts in chronological order, oldest first."),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.cohorts.forEach((cohort, index) => {
      if (cohort.id === AVERAGE_ROW_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['cohorts', index, 'id'],
          message: `cohort id '${AVERAGE_ROW_ID}' is reserved for the computed average row`,
        });
      }
      if (seen.has(cohort.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['cohorts', index, 'id'],
          message: `duplicate cohort id '${cohort.id}'`,
        });
      }
      seen.add(cohort.id);
    });
  }) as unknown as z.ZodType<CohortData>;

const trackOverrides = columnOverridesOption('cohort', ['width', 'align', 'headAlign', 'label']);

export const cohortOptionsSchema = baseOptionsSchema.safeExtend(refusedBaseOptions('cohort')).safeExtend({
  format: baseOptionsSchema.shape.format.describe("Rate format in percentage units, such as '1.0%' or '1.00' for two decimals without a sign on exhibit tables. Without a format the rates of the chart are one percent set under the default rule, and the heatmap keeps the set's decimals. The M0 anchor is neutral. The heatmap key prints its rates in the same format."),
  basis: z
    .enum(['cohort', 'previous'])
    .optional()
    .describe(
      "'cohort' = active / cohort base (comparable down a column); 'previous' = active / the previous period's active.",
    ),
  averages: z
    .union([z.literal(false), z.literal('weighted')])
    .optional()
    .describe('Heatmap only. Weighted column average = total active / total base of the observed cohorts.'),
  methodNote: z.boolean().optional().describe("Print the measure formula. The formula for basis 'previous' is included by default."),
  colors: z
    .enum(['diverging', 'sequential'])
    .optional()
    .meta({ default: 'diverging' })
    .describe(
      "Colours of the rates on variants 'heatmap' and 'stepped'. 'diverging' (default) runs from the theme's color.cohortLow over color.cohortMid to color.cohortHigh, red over yellow to green in every preset. On the heatmap the lowest shown rate takes the low colour, the median the mid colour and the highest the high colour, with linear mixes in between, and the key prints those three rates. Period 0 keeps its grey, and the average row takes its greys on the same three stops. On 'stepped' the five classes take even steps of the same scale. 'sequential' paints tints of the first series colour: the heatmap scale, also of the average row, then stays fixed at 0% to 100%. An authored palette always paints tints of its first colour on that fixed scale.",
    ),
  variant: z
    .enum(['heatmap', 'pure', 'stepped'])
    .optional()
    .describe(
      "Form. 'heatmap' (the default) draws the heatmap surface, which honours 'labels'. 'pure' and 'stepped' draw the exhibit. Stepped columns share the width the label and size columns leave, as pure columns do, and preserve missing-cell notes. The exhibit variants draw a fixed label set, so authoring 'labels' together with variant is refused (the legacy surface honours it).",
    ),
  formatScope: z
    .enum(['classic', 'column'])
    .optional()
    .describe("Stepped fills use absolute bins ('classic') or normalize within each period ('column')."),
  steps: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
    .refine((steps) => steps.every((step, index) => index === 0 || step > steps[index - 1]!), 'steps must ascend')
    .optional()
    .describe("Four ascending thresholds in percentage points that split the absolute ('classic') stepped fills into five classes the key names, such as [70, 80, 85, 90] for period-to-period retention. Default [30, 40, 50, 60]."),
  visiblePeriods: z.array(z.number().int().nonnegative()).min(1).optional().describe("Original zero-based period indices displayed in chronological order. A hidden period leaves no cell, head, note or record; rates and averages are still derived over all periods."),
  cohortSizeLabel: z.string().min(1).optional().describe("Header for the exhibit cohort-size column; defaults to Cohort size."),
  showPercentSign: z.boolean().optional().describe("Print a percent sign in every exhibit cell; defaults to false because the unit is stated once."),
  threshold: z.union([z.number().finite(), z.literal(false)]).optional().describe("Pure-exhibit emphasis threshold in percentage points: cohort and total rates above it print bold; period 0 stays neutral. Defaults to 60; false disables emphasis."),
  designatedPeriod: z.union([z.number().int().nonnegative(), z.literal(false)]).optional().describe("Original zero-based period index receiving the pure-exhibit column tint; defaults to 3. false draws no tint and no head emphasis, on variant 'pure' only."),
  total: z.union([z.literal(false), z.literal('weighted')]).optional().describe("Summary row. Exhibit: weighted retention by default, or false to hide it. Heatmap: 'weighted' equals averages 'weighted', false hides the average row, and total wins over averages. Never averages cohort percentages equally."),
  totalPosition: z.enum(['top', 'bottom']).optional().describe("Exhibit variants: where the summary row stands, with its ground, rules and average bases; default 'bottom'. With total false it warns option-ignored."),
  columnVisibility: columnVisibilityOption('cohort'),
  columnOverrides: trackOverrides.describe(`${trackOverrides.description} A periods width is per period column and replaces the shared width, and the room it leaves stays empty on the right of the table. label on periods warns, because each period keeps its own head. label on the label track sets the corner head, and label on size beats cohortSizeLabel.`),
  columnOrder: columnOrderOption('cohort'),
  columnHeads: columnHeadsOption(),
  figures: z.literal(false).optional().describe("Variant 'stepped': false stops the numbers on filled cells. Period 0 and other cells with no fill keep their text. Hover, records and accessible values stay."),
  excludeCurrentPeriod: z.boolean().optional().describe("Remove the newest cohort and longest period before exhibit derivation."),
  exhibitLabel: z.string().min(1).optional().describe("Short exhibit heading above the assertion title."),
  heightFill: z.enum(['rows', 'none']).optional()
    .meta({ default: 'rows' })
    .describe("Exhibit variants. 'rows' (default): rows take the spare height of a pinned canvas, up to 1.8 times, and stepped columns share the free width. 'none': natural row height, stepped columns at measured width."),
})
  // Cohort honours `labels` only on the legacy heatmap surface: the exhibit
  // presets return early into layoutCohortExhibit, which draws a fixed
  // consulting-table label set and never consults the toggle map (the exhibit
  // output with labels:false is byte-identical). Half-implemented is the same defect class as
  // unimplemented, so the combination is refused rather than accepted inert.
  .superRefine((options, ctx) => {
    // steps name the absolute classes; nothing else draws them.
    if (options.steps !== undefined && (options.variant !== 'stepped' || options.formatScope !== 'classic')) {
      ctx.addIssue({
        code: 'custom',
        path: ['steps'],
        message: "'steps' sets the absolute classes of variant 'stepped' with formatScope 'classic' and does nothing elsewhere; set both, or drop 'steps'",
      });
    }
    if (options.variant !== undefined && options.variant !== 'heatmap' && (options as { labels?: unknown }).labels !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['labels'],
        message:
          "'labels' is not implemented by the cohort exhibit variants — pure and stepped draw a fixed label set; drop 'labels', or set variant 'heatmap', which honours it",
      });
    }
    for (const { key, message } of cohortKeyRefusals(options as Parameters<typeof cohortKeyRefusals>[0])) {
      // `refused` gives the caller the same remove patch that the layout refusal carries for React.
      ctx.addIssue({ code: 'custom', path: [key], message, params: { refused: true } });
    }
  }) as unknown as z.ZodType<CohortOptions>;

export { retiredSettings } from './retired';
