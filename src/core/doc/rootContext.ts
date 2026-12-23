/** The theme and the locale at the document root, which every chart of the document inherits. */
import { isRecord } from '../lint/shared';
import { resolveTheme } from '../theme';
import { canonicalLanguage, NormalizeError } from '../normalize/shared';
import { toJsonPointer } from '../diagnostics/jsonPatch';
import type { ThemeRef } from '../types/theme';
import { themeShape } from '../normalize/optionShapes';
import { baseOptionsSchema, diagnosedSafeParse, localeObjectSchema } from '../schema/shared';
import { flattenIssues } from '../schema/flattenIssues';
import { unknownKeys } from '../schema/unknownKeys';
import { wordUnknownKeys } from '../schema/unknownKeyWords';

const localeOptionKeys = { locale: Object.fromEntries(Object.keys(localeObjectSchema.shape).map(key => [key, 0 as const])) };

/** A full theme object has no preset and has keys other than overrides. */
export function isThemeObject(theme: unknown): theme is Record<string, unknown> {
  const ref = themeShape(theme);
  return ref !== null && typeof ref === 'object' && !Array.isArray(ref) && !Object.hasOwn(ref, 'preset');
}

/**
 * The document root's theme and locale, checked once at /theme and /locale.
 * Resolved per chart, their errors named options.theme or
 * options.locale.language, which the spec does not have, once for every chart.
 */
export function rootContextErrors(root: { theme?: unknown; locale?: unknown }): {
  code: string; message: string; path: string; suggest?: string; fix?: NormalizeError['fix']; docs: string;
}[] {
  const errors = [];
  if (typeof root.locale === 'string' && canonicalLanguage(root.locale) === null) {
    errors.push({ code: 'invalid-locale', message: `'${root.locale}' is not a BCP 47 language tag`, path: '/locale', suggest: 'use a tag such as "de" or "de-DE"', docs: 'docs/reference/options.md#options' });
  }
  if (isRecord(root.locale)) {
    const parsed = diagnosedSafeParse(baseOptionsSchema.shape.locale, root.locale);
    if (!parsed.success) {
      for (const issue of flattenIssues(parsed.error.issues)) {
        errors.push({ code: 'invalid-locale', message: issue.message, path: toJsonPointer(['locale', ...issue.path.map(String)]), docs: 'docs/reference/options.md#options' });
      }
    } else {
      for (const key of unknownKeys({ locale: root.locale }, { tree: localeOptionKeys })) {
        errors.push({ ...wordUnknownKeys([key], localeOptionKeys)[0]!, path: toJsonPointer(key.path), docs: 'docs/reference/options.md#options' });
      }
    }
  }
  if (root.theme !== undefined) {
    if (typeof root.theme !== 'string' && !isRecord(root.theme)) {
      errors.push({
        code: 'invalid-theme',
        message: 'theme: expected a preset name, a full theme object, { preset, overrides } or { overrides }',
        path: '/theme',
        suggest: 'Send a preset name, a full theme object, { preset, overrides } or { overrides }, or remove theme.',
        docs: 'docs/reference/theme.md#theme',
      });
    } else {
      try {
        resolveTheme(root.theme as ThemeRef);
      } catch (error) {
        if (!(error instanceof NormalizeError)) throw error;
        // The theme's own errors point into a chart's options; at the root the same field drops that segment.
        errors.push({
          code: error.code, message: error.message, path: `/${error.path.replace(/^options\./, '').split('.').join('/')}`,
          ...(error.suggest ? { suggest: error.suggest } : {}),
          ...(error.fix ? { fix: error.fix.map((operation) => ({ ...operation, path: operation.path.replace(/^\/options/, '') })) } : {}),
          docs: 'docs/reference/theme.md#theme',
        });
      }
    }
  }
  return errors;
}
