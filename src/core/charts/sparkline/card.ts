import { resolveSize } from '../../normalize/shared';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { panelTypeClass, themeForWidth } from '../../theme';
import type { CanvasSizeInput, RenderTarget } from '../../types/options';
import type { Theme } from '../../types/theme';

/**
 * the registry gives an unsized chart its target's default width
 * (720 px under report). A card (kpi, bullet, sparkline) keeps its own
 * default width instead, as it keeps its width-class exemption, and the
 * height the fit layer measured for it.
 */
export function cardSize(options: { size?: CanvasSizeInput } & TargetSizeOptions, fallback: { width: number; height: number }): CanvasSizeInput {
  if (options.size === undefined || options[TARGET_SIZE]?.fixed.width !== false) return options.size ?? fallback;
  return { width: fallback.width, height: resolveSize(options.size).height };
}

/**
 * A bullet or a framed sparkline skips the width classes for its own marks, but its title
 * and subtitle follow the size ladder of every other chart: 17/13 px under
 * 720 px on report. kpi keeps 20/14 at every width.
 */
export function cardFrameTheme(theme: Theme, options: { target?: RenderTarget }, width: number): Theme {
  const stepped = themeForWidth(theme, panelTypeClass(options) ?? width).type;
  if (stepped.title.size === theme.type.title.size && stepped.subtitle.size === theme.type.subtitle.size) return theme;
  return {
    ...theme,
    type: {
      ...theme.type,
      title: { ...theme.type.title, size: stepped.title.size },
      subtitle: { ...theme.type.subtitle, size: stepped.subtitle.size },
    },
  };
}
