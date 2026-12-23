import { type SetDeclaration, ruleSetOf, printFace } from './numberSets';

/** One formatter for a set: each value's text by the rule, a value outside the set as a late value. */
export function ruleFormatter(values: Iterable<number | null | undefined>, locale: string | undefined, declared: SetDeclaration = {}, prefix = '', suffix = ''): (value: number, signed?: boolean) => string {
  const rule = ruleSetOf(values, locale, declared);
  const plain = printFace(locale, prefix, suffix, false);
  const signedFace = printFace(locale, prefix, suffix, true);
  return (value, signed = false) => rule.text(value, signed ? signedFace : plain);
}
