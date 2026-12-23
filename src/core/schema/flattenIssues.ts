/**
 * Error-REPORTING helper, deliberately in its own module: `schema/shared.ts` is
 * imported by every chart definition, so anything living there ships in every
 * react entry bundle — this function cost 96 gzip bytes in `react/line`, which
 * had 4 bytes of headroom. Only the CLI/MCP surfaces and their tests need it.
 */

import * as z from 'zod';

/**
 * Flatten a ZodError's issues so a union never swallows the actionable one.
 *
 * Zod reports a failed `z.union` as ONE `invalid_union` issue whose message is
 * the literal string "Invalid input", with the real per-branch issues nested in
 * `errors`. Every option typed `boolean | { … }` — connectors, netLine,
 * averageMarker, anomaly, and more — is such a union, so an agent that sends a
 * bad field inside the object branch got "Invalid input" at the option's root
 * and no way to self-correct. Silence is the worst failure mode.
 *
 * The rule: when a union's branches produced issues with a non-empty path, those
 * matched the shape and failed on a named field, so they are what the caller
 * needs; the wrapper is dropped. When no branch got that far, a strict object
 * branch that failed only on extra keys still matched the shape (a category
 * `{ id, lable }` against `string | { id, label }`), so its unknown-key issue
 * is what the caller needs. Otherwise the input was the wrong shape entirely
 * and the wrapper's own issues are kept. A branch whose only failure is an
 * extra key matched best of all and is reported first.
 *
 * A branch that failed on its own literal string tag (a gantt row without
 * `kind: 'cadence'`) is not the branch the author meant when another branch
 * has no issue at that tag and failed on a present named field, so its issues
 * are dropped. Identical issues (same path and message), as branches that
 * share fields report them, are listed once. When tags failed and exactly one
 * branch fails only on missing fields and extra keys, that branch matched the
 * keys sent and its issues are reported. Without a tag the same holds for the
 * one branch whose required fields are all there.
 */
export function flattenIssues(issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] {
  const seen = new Set<string>();
  return flattenUnions(issues).filter((issue) => {
    const key = `${issue.path.join('\u0000')}\u0001${issue.message}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

function flattenUnions(issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] {
  const out: z.core.$ZodIssue[] = [];
  for (const issue of issues) {
    // A branch that failed on extra keys alone matched the shape: the extra key is the finding,
    // not a field another branch misses (for example `{ domain, typo }` against combo's axis options union).
    // A key that another branch knows is no extra: that branch matched, and its issue inside the key is the finding.
    const known = (branch: readonly z.core.$ZodIssue[]) => issue.code === 'invalid_union' && issue.errors.some((other) => other !== branch
      && other.some((inner) => inner.path.length > 0 && branch.some((own) => own.code === 'unrecognized_keys' && own.path.length === 0 && own.keys.includes(String(inner.path[0])))));
    const extrasOnly = issue.code === 'invalid_union'
      ? issue.errors.find((branch) => branch.length > 0 && branch.every((inner) => inner.code === 'unrecognized_keys') && !known(branch))
      : undefined;
    if (extrasOnly) {
      for (const inner of extrasOnly) out.push({ ...inner, path: [...issue.path, ...inner.path] } as z.core.$ZodIssue);
      continue;
    }
    const branches = issue.code === 'invalid_union' ? issue.errors : [];
    // Only a branch that passed the failed tags and failed on a present named field outranks a tagged one.
    const tags = new Set(branches.flat().filter(tagIssue).map((inner) => inner.path[0]));
    const untagged = branches.filter((branch) => !branch.some((inner) => tags.has(inner.path[0]!))
      && branch.some((inner) => inner.path.length > 0 && !missingIssue(inner)));
    // When a tag failed in some branches, the one branch that fails only on missing fields and extra keys is the one
    // the author keys point at ({ op: 'share' } without its `of`, a gantt row with spans for items): its issues are the finding.
    const keyed = untagged.length === 0 && tags.size > 0
      ? branches.filter((branch) => branch.some(missingIssue) && branch.every((inner) => inner.path.length > 0 ? missingIssue(inner)
        : inner.code === 'unrecognized_keys' && !inner.keys.some((key) => tags.has(key))))
      : [];
    // Without a tag, the one branch whose required fields are all present is the author's when every other
    // branch misses one: a grid with panels and no measures is no metric stack.
    const lacks = (branch: readonly z.core.$ZodIssue[]) => branch.some((inner) => inner.path.length === 1 && missingIssue(inner));
    const complete = tags.size === 0 ? branches.filter((branch) => !lacks(branch)) : [];
    const matched = keyed.length === 1 ? keyed[0]
      : complete.length === 1 && branches.length > 1 && complete[0]!.some((inner) => inner.path.length > 0) ? complete[0] : undefined;
    if (matched) {
      for (const inner of flattenUnions(matched)) out.push({ ...inner, path: [...issue.path, ...inner.path] } as z.core.$ZodIssue);
      continue;
    }
    const nested = flattenUnions((untagged.length > 0 ? untagged : branches).flat());
    const withPath = nested.filter((inner) => inner.path.length > 0);
    const specific = (withPath.length > 0 ? withPath : nested.filter((inner) => inner.code === 'unrecognized_keys'))
      .filter((inner) => !missingIssue(inner));
    // Missing fields from every branch do not identify a matching shape. Keep
    // the union so the diagnostic can describe the accepted shapes once.
    if (specific.length === 0) {
      out.push(discriminatorIssue(issue));
      continue;
    }
    for (const inner of specific) {
      out.push({ ...inner, path: [...issue.path, ...inner.path] } as z.core.$ZodIssue);
    }
  }
  return out;
}

/** A branch's own literal tag failed: `kind` expected exactly 'cadence'. */
function tagIssue(issue: z.core.$ZodIssue): boolean {
  return issue.code === 'invalid_value' && issue.path.length === 1 && issue.values.length === 1 && typeof issue.values[0] === 'string';
}

function missingIssue(issue: z.core.$ZodIssue): boolean {
  return issue.code === 'invalid_type' ? issue.message.endsWith('received undefined')
    : issue.code === 'invalid_union' && issue.errors.length > 0 && issue.errors.every(branch => branch.length > 0 && branch.every(missingIssue));
}

/**
 * Zod words a discriminated union with no matching branch "Invalid
 * discriminator value. Expected 'a' | 'b'": the field is only in the path.
 * The message names the field and its allowed values, for every such union.
 */
function discriminatorIssue(issue: z.core.$ZodIssue): z.core.$ZodIssue {
  const { discriminator, options } = issue as { discriminator?: unknown; options?: unknown };
  if (issue.code !== 'invalid_union' || typeof discriminator !== 'string' || !Array.isArray(options) || options.length === 0) return issue;
  return { ...issue, message: `${discriminator} must be one of ${options.map((option) => `'${String(option)}'`).join(', ')}` };
}
