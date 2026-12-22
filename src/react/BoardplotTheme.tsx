import { themeGeometryTokens } from '../core/themeGeometry';
import { mergeLocale } from '../core/normalize/optionShapes';
import type { ResolvedChartRequest } from '../core/request';
import { resolveThemeRequest } from './themeRequest';
import { scenePaint } from './scenePaint';
import { repaintGeometry, repaintScene } from '../core/repaintGeometry';
import { useContext, type ReactNode } from 'react';
import { BoardplotThemeContext, standardThemeMethods, type BoardplotThemeOptions } from './themeContext';
import { useStableValue } from './useStableValue';

export interface BoardplotThemeProps extends BoardplotThemeOptions {
  children?: ReactNode;
}

const requestMethods = standardThemeMethods(resolveThemeRequest, layoutKey);

/** Nested providers inherit omitted settings. Each chart owns its CSS variables. */
export function BoardplotTheme({ children, ...options }: BoardplotThemeProps) {
  const parent = useContext(BoardplotThemeContext);
  const supplied = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  const suppliedStrings = Object.fromEntries(Object.entries(options.strings ?? {}).filter(([, value]) => value !== undefined));
  const strings = useStableValue({ ...parent?.strings, ...suppliedStrings });
  const parentLocale = parent?.locale;
  const locale = typeof parentLocale === 'object' || typeof options.locale === 'object'
    ? mergeLocale(parentLocale, options.locale) : options.locale ?? parentLocale;
  const value = useStableValue({ ...parent, ...supplied, locale, strings, ...requestMethods, repaint: repaintGeometry, repaintScene, scenePaint });
  return <BoardplotThemeContext.Provider value={value}>{children}</BoardplotThemeContext.Provider>;
}

export { useBoardplotTheme } from './themeContext';
export type { BoardplotThemeOptions, BoardplotStrings } from './themeContext';

const byKeyName = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value;

/** A resolved theme's geometry tokens as text, written once per theme object and target. */
const themeKeys = new WeakMap<object, Map<string, string>>();
function themeKey({ theme, target }: ResolvedChartRequest): string {
  let keys = themeKeys.get(theme);
  if (!keys) themeKeys.set(theme, keys = new Map());
  let key = keys.get(target);
  if (key === undefined) keys.set(target, key = JSON.stringify(themeGeometryTokens(theme, target), byKeyName));
  return key;
}

/** Provider-only invalidation inputs stay out of standalone chart bundles. */
function layoutKey(request: ResolvedChartRequest, settings: BoardplotThemeOptions): string {
  const palette = (request.options as { palette?: string }).palette;
  return JSON.stringify({
    theme: themeKey(request),
    palette: palette ? request.theme.color.palettes?.[palette]?.length : undefined,
    locale: request.locale ?? settings.locale,
    strings: settings.strings,
    density: settings.density,
  }, byKeyName);
}
