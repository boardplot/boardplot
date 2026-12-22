/** Whether the parts of a 100% composition make one whole, and the warnings where they do not. */

import type { Id } from '../../types/cell';
import type { LintWarning } from '../../types/scene';

/**
 * The 100% basis of one category: total100, else the sum of its absolute
 * (non-percent) values. Any negative component, a direct share included,
 * leaves the composition undefined (n.m.). A basis of zero or less with no
 * direct share has nothing to compose (n/a); direct shares still draw.
 */
export function compositionBasis(
  values: readonly { v: number | null; isPct?: boolean }[],
  total100: number | undefined,
): { basis: number; nm: boolean; na: boolean; direct: boolean } {
  const nm = values.some((x) => x.v !== null && x.v < 0);
  const basis = total100 ?? values.reduce((a, x) => a + (x.isPct || x.v === null ? 0 : x.v), 0);
  const direct = values.some((x) => x.isPct === true && x.v !== null);
  return { basis, nm, direct, na: !nm && basis <= 0 && !direct };
}

/**
 * The sum of one category's 100% shares when they run past 100% by more than
 * the rounding of their printed labels allows (half a point per drawn part):
 * 60% + 60% + 10% are not parts of one whole (overlapping answers, a data
 * error), and a bar of them would run past the 100% end. Undefined for a row
 * within 100%: 34% + 33% + 34% draws. A direct share counts as given, an
 * absolute part as its share of `basis`. Callers check after the n.m. and n/a
 * rules, so every part is nonnegative.
 */
export function overfullShareSum(values: readonly { v: number | null; isPct?: boolean }[], basis: number): number | undefined {
  const shares = values.flatMap((x) => (x.v === null ? [] : [x.isPct ? x.v : basis > 0 ? (x.v / basis) * 100 : 0])).filter((share) => share > 0);
  const sum = shares.reduce((a, share) => a + share, 0);
  return sum > 100 + 0.5 * shares.length + 1e-9 ? sum : undefined;
}

/**
 * The n.m. disclosure of 100% compositions whose parts add past 100%: each
 * category with its sum. An error when no category is left to draw.
 */
export function overfullWarning(rows: readonly { id: Id; sum: number }[], allSuppressed: boolean, suggest: string): LintWarning {
  return {
    code: 'stacked100-over-100',
    severity: allSuppressed ? 'error' : 'warn',
    message: `100% composition is undefined where the parts add past 100%; suppressed and marked n.m.: ${rows.map((row) => `${row.id} (${Math.round(row.sum * 10) / 10}%)`).join(', ')}`,
    suggest,
    ...(rows.length === 1 ? { owner: { categoryId: rows[0]!.id } } : {}),
  };
}

/** The n.m. disclosure of a 100% composition with negative components. */
export function mixedSignsWarning(
  ids: readonly Id[],
  categoryCount: number,
  advice = { tail: " — use variant:'stacked' or a variance/waterfall chart for signed contributions", suggest: "use variant 'stacked', or type 'variance' or 'waterfall' for signed contributions" },
): LintWarning {
  return {
    code: 'stacked100-mixed-signs',
    severity: ids.length === categoryCount ? 'error' : 'warn',
    message: `100% composition is undefined for categories with negative components; suppressed and marked n.m.: ${ids.join(', ')}${advice.tail}`,
    suggest: advice.suggest,
  };
}
