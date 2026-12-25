/** Render targets share layout pixels. Physical type tables are measured in points. */
import type { Size } from './geometry';
import { NormalizeError } from './normalize/shared';
import type { CanvasSizeInput, LengthUnit, RenderTarget, SizePreset } from './types/options';
import type { TypographyRole } from './types/scene';
import type { PresentationInfo } from './types/sizing';
import type { TypeRoleName } from './types/theme';

export const DEFAULT_TARGET: RenderTarget = 'report';

/** The text roles a theme and a target table set a size for. */
export const TYPE_ROLES = ['title', 'subtitle', 'label', 'axis', 'footnote', 'micro', 'secondary'] as const satisfies readonly TypeRoleName[];

/**
 * The options a registered layout draws with: an unset target is the default
 * target on every surface. The layout entry
 * applies it once, before sizing, the footer or the narrow-share retry read
 * the target, so a direct `layout` call draws what a resolved request draws.
 */
export function withDefaultTarget<O>(options: O): O {
  return (options as { target?: RenderTarget } | undefined)?.target === undefined
    ? { ...options, target: DEFAULT_TARGET } as O : options;
}

// The calls are marked pure so that a page with a theme and no chart drops the presets.
export const SIZE_PRESETS: Record<SizePreset, Size> = {
  'slide-16x9': { width: 720, height: 405 },
  'slide-4x3': { width: 720, height: 540 },
  a4: { width: 1052, height: 744 },
  dashboard: { width: 480, height: 270 },
  'a4-landscape-content': { width: /* @__PURE__ */ toLayoutPx(267, 'mm'), height: /* @__PURE__ */ toLayoutPx(180, 'mm') },
  'a4-portrait-content': { width: /* @__PURE__ */ toLayoutPx(180, 'mm'), height: /* @__PURE__ */ toLayoutPx(267, 'mm') },
};

type TypeColumn = Readonly<Record<TypeRoleName, number>>;
export type TargetTypeClass = 'XS' | 'S' | 'M' | 'L';

/** The chart types that keep their sizes under 400 px: KPI, bullet, sparkline and creative have their own, and table, dimswitch, gantt, slope and grid read the class in their own references and in React, which the next change gives them. */
const NARROW_EXCLUDED = new Set(['kpi', 'bullet', 'sparkline', 'creative', 'table', 'dimswitch']);

export type NarrowMode = 'on' | 'off';
let narrowMode: NarrowMode | undefined;
/** Runs a layout with the narrow dashboard class forced on or off, whatever the width is. `undefined` leaves it to the width. */
export function withNarrow<T>(mode: NarrowMode | undefined, run: () => T): T {
  const outer = narrowMode;
  narrowMode = mode;
  try { return run(); } finally { narrowMode = outer; }
}
/** The theme an author gave a narrow dashboard card, kept next to the card theme that replaced it. */
export const CARD_OWN_THEME = Symbol('boardplot.cardOwnTheme');
/** The theme the author gave: a wide reference and a panel that keeps its own sizes draw with it, not with the card theme. */
export const ownTheme = <T extends { theme?: unknown }>(options: T): T['theme'] => CARD_OWN_THEME in options ? (options as { [CARD_OWN_THEME]?: T['theme'] })[CARD_OWN_THEME] : options.theme;

/** Whether a chart type takes the narrow dashboard class at all. */
export const narrowType = (type: string): boolean => !NARROW_EXCLUDED.has(type);
export const narrowModeKey = (): string => narrowMode ?? '';

/**
 * How an event lane draws: null while a chart draws its plain lane, undefined before it chose. 'held' spreads the rings, names
 * the kinds in the key and holds the places of its texts and rings before the values are solved. 'air' also stands the rings
 * higher. 'spare' spreads the rings only. `fullestLane` (core/eventLane) tries them in this order.
 */
export type LaneForm = 'held' | 'air' | 'spare';
let laneFormNow: LaneForm | null | undefined;
export const laneForm = (): LaneForm | null | undefined => laneFormNow;
/** What the 'held' lane draws differently from the plain one just drawn: 0 nothing, the px of its higher strip where only the rings move, else Infinity. */
export const laneGap = { now: 0 };
export const raiseLaneGap = (gap = 0): void => { laneGap.now = Math.max(laneGap.now, gap); };
/** Only a drawing that needs more room or another form leaves a record. */
export const laneGaps = new WeakMap<object, number>();
export function withLaneGap<T extends object>(draw: () => T): T {
  const outer = laneGap.now;
  laneGap.now = 0;
  try {
    const result = draw();
    if (laneGap.now) laneGaps.set(result, laneGap.now);
    return result;
  } finally { raiseLaneGap(outer); }
}
export function withLaneForm<T>(form: LaneForm | null, run: () => T): T {
  const outer = laneFormNow;
  laneFormNow = form;
  try { return run(); } finally { laneFormNow = outer; }
}

export function narrowDashboard(target: RenderTarget | undefined, width: number, type: string): boolean {
  return target === 'dashboard' && !NARROW_EXCLUDED.has(type) && (narrowMode ? narrowMode === 'on' : width < 400);
}

/** The other class for a refused card of a type that has a narrow class: the usual sizes under 400 px, the narrow sizes from 400 px. */
export function narrowFlip(target: RenderTarget | undefined, width: number, type: string): NarrowMode | undefined {
  if (target !== 'dashboard' || NARROW_EXCLUDED.has(type)) return undefined;
  return width < 400 ? 'off' : 'on';
}

let classCap: TargetTypeClass | undefined;
export function typeClassCap(): TargetTypeClass | undefined {
  return classCap;
}

/** Limit the type class for one synchronous layout, including its font fitting. */
export function withTypeClassCap<T>(cap: TargetTypeClass | undefined, run: () => T): T {
  const outer = classCap;
  classCap = cap;
  try { return run(); } finally { classCap = outer; }
}

type TargetTable = {
  unit: 'px' | 'pt'; S: TypeColumn; M: TypeColumn; L: TypeColumn; floors: TypeColumn; heroMinimum: number;
  XS?: TypeColumn; xsFloors?: TypeColumn;
  /** The headline of each panel in a multi-panel waffle, from 720 px canvas width and below it. */
  panelHero?: { wide: number; narrow: number };
};
/** `secondary` defaults to the axis size: a target without its own secondary step draws that text at the axis size. */
const column = (title: number, subtitle: number, label: number, axis: number, footnote: number, micro: number, secondary = axis): TypeColumn =>
  Object.freeze({ title, subtitle, label, axis, footnote, micro, secondary });

/** type tables. Only this module converts them to layout pixels. */
export const TARGET_TYPE_TABLES: Readonly<Record<RenderTarget, Readonly<TargetTable>>> = Object.freeze({
  dashboard: Object.freeze({ unit: 'px', XS: column(16, 12, 12, 12, 11, 11, 11), S: column(16, 13, 13, 13, 12, 11), M: column(18, 13, 13, 13, 12, 11), L: column(20, 14, 14, 14, 12, 11), floors: column(14, 12, 12, 12, 11, 11), xsFloors: column(14, 11, 11, 11, 11, 11), heroMinimum: 24 }),
  // Report type steps by width. S (< 720 px): title 17, subtitle 13, labels 12, key and secondary 11.
  // M (720-1079 px): title 20, subtitle 14, labels 13, key and secondary 12. Secondary text (ticks, axis titles,
  // AC | FC markers, background series labels) takes the secondary step. The footer draws 11 px (footer.ts
  // FOOTER_TEXT_PX), so the footnote floor is 11 px (8.25 pt on slides). Floor 11 for every role but the title.
  report: Object.freeze({ unit: 'px', S: column(17, 13, 12, 12, 12, 12, 11), M: column(20, 14, 13, 13, 12, 12, 12), L: column(22, 15, 15, 15, 13, 13, 13), floors: column(17, 11, 11, 11, 11, 11, 11), heroMinimum: 28, panelHero: { wide: 22, narrow: 18 } }),
  slide: Object.freeze({ unit: 'pt', S: column(18, 13, 13, 13, 10, 11), M: column(20, 14, 14, 14, 10, 11), L: column(22, 14, 14, 14, 11, 11), floors: column(16, 12, 12, 12, 8.25, 11), heroMinimum: 24 }),
  print: Object.freeze({ unit: 'pt', S: column(14, 10, 10, 10, 9, 9), M: column(16, 11, 11, 11, 9, 9), L: column(18, 11, 11, 11, 9, 9), floors: column(12, 10, 9, 9, 8, 8), heroMinimum: 16 }),
});

export function toLayoutPx(value: number, unit: LengthUnit = 'px'): number {
  return unit === 'pt' ? value / 72 * 96 : unit === 'mm' ? value / 25.4 * 96 : value;
}

interface ResolvedTargetSize {
  sizePx: Size;
  fixed: { width: boolean; height: boolean };
}

export function resolveTargetSize(target: RenderTarget, input?: CanvasSizeInput): ResolvedTargetSize {
  if (!Object.hasOwn(TARGET_TYPE_TABLES, target)) {
    throw new NormalizeError('invalid-target', 'options.target', `unknown render target '${target}'`, Object.keys(TARGET_TYPE_TABLES).join(', '), undefined, ['options', 'target']);
  }
  if (input === undefined) {
    const sizePx = target === 'slide' ? { width: 1184, height: 528 }
      : target === 'print' ? { ...SIZE_PRESETS['a4-landscape-content'] }
      : { ...SIZE_PRESETS[target === 'dashboard' ? 'dashboard' : 'slide-16x9'] };
    const fixed = target === 'slide' || target === 'print';
    return { sizePx, fixed: { width: fixed, height: fixed } };
  }
  if (typeof input === 'string') {
    if (!Object.hasOwn(SIZE_PRESETS, input)) {
      throw new NormalizeError('invalid-size', 'options.size', `unknown size preset '${input}'`, Object.keys(SIZE_PRESETS).join(', '), undefined, ['options', 'size']);
    }
    return { sizePx: { ...SIZE_PRESETS[input] }, fixed: { width: true, height: true } };
  }
  if (!Number.isFinite(input.width) || input.width <= 0
    || (input.height !== undefined && (!Number.isFinite(input.height) || input.height <= 0))
    || (input.unit !== undefined && !['px', 'pt', 'mm'].includes(input.unit))) {
    throw new NormalizeError('invalid-size', 'options.size', 'size needs a width, and a height when it has one, as finite positive numbers in px, pt or mm', undefined, undefined, ['options', 'size']);
  }
  const width = toLayoutPx(input.width, input.unit);
  const height = input.height === undefined ? Math.round(width * (9 / 16)) : toLayoutPx(input.height, input.unit);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new NormalizeError('invalid-size', 'options.size', 'size must remain finite after unit conversion', undefined, undefined, ['options', 'size']);
  }
  return { sizePx: { width, height }, fixed: { width: true, height: input.height !== undefined } };
}

/** The allowed range of the `textScale` option. */
export const TEXT_SCALE_RANGE = Object.freeze({ min: 0.5, max: 2.5 });

/** The allowed range of the `textSize` option, in layout px. */
export const TEXT_SIZE_RANGE = Object.freeze({ min: 6, max: 32 });

/**
 * The factor `textSize` stands for: the pinned primary label size over the
 * target's label size in the middle width column, the column every width class
 * is held to when `textSize` is set. Every role keeps its ratio to the label.
 */
export function textSizeScale(target: RenderTarget, textSize: number): number {
  const table = TARGET_TYPE_TABLES[target];
  return textSize / toLayoutPx(table.M.label, table.unit);
}

/** One text size under `textScale`, to 0.01 px. Floors and theme sizes use the same rounding, so equal sizes stay equal. */
export function scaleTextPx(size: number, textScale = 1): number {
  return textScale === 1 ? size : Math.round(size * textScale * 100) / 100;
}

/**
 * A text size under `textScale`. A scale under 1 stops at `floor`: smaller text
 * never goes under the reader floor, as no layout step takes it there; a size already under it keeps its own.
 */
export function scaleTextAtFloor(size: number, textScale: number, floor: number): number {
  const scaled = scaleTextPx(size, textScale);
  return textScale >= 1 ? scaled : Math.max(scaled, Math.min(size, floor));
}

/**
 * The `textScale` that sets a slide or print label at its reader floor (12 pt over 14 pt, 9 pt over 11 pt),
 * the farthest the type steps down before a size refusal; scaleTextAtFloor holds every other role at its own floor.
 * Report and dashboard have no step: their class sizes are the sizes their canvases are built for.
 */
export function floorTextScale(target: RenderTarget): number | undefined {
  if (target !== 'slide' && target !== 'print') return undefined;
  const { M, floors } = TARGET_TYPE_TABLES[target];
  return floors.label / M.label;
}

/** The target's readability floors, raised with a `textScale` above 1; a smaller scale stops at them (scaleTextAtFloor). */
export function targetFloorsPx(target: RenderTarget, textScale = 1, typeClass = classCap): Readonly<Record<TypographyRole, number>> {
  const table = TARGET_TYPE_TABLES[target];
  const narrow = typeClass === 'XS' ? table.xsFloors : undefined;
  const floors = {
    ...mapColumn(narrow ?? table.floors, table.unit),
    kpiValue: toLayoutPx(narrow?.label ?? table.heroMinimum, table.unit),
    panelValue: toLayoutPx(narrow?.label ?? table.panelHero?.narrow ?? table.heroMinimum, table.unit),
  };
  return Object.freeze(textScale <= 1 ? floors : Object.fromEntries(Object.entries(floors).map(([role, size]) => [role, scaleTextPx(size, textScale)])) as typeof floors);
}

function mapColumn(values: TypeColumn, unit: LengthUnit): Record<TypeRoleName, number> {
  if (unit === 'px') return { ...values };
  return Object.fromEntries(Object.entries(values).map(([role, size]) => [role, toLayoutPx(size, unit)])) as Record<TypeRoleName, number>;
}

export function targetTypeSizesPx(target: RenderTarget, typeClass: TargetTypeClass): TypeColumn {
  const table = TARGET_TYPE_TABLES[target];
  return mapColumn(table[typeClass] ?? table.S, table.unit);
}

/** `resolvedMTitlePx` is the title as resolved, `textScale` included; the hero follows the same scale. */
export function kpiHeroSizesPx(target: RenderTarget, resolvedMTitlePx: number, textScale = 1): { preferred: number; minimum: number } {
  const table = TARGET_TYPE_TABLES[target];
  const minimum = toLayoutPx((classCap === 'XS' ? table.xsFloors?.label : undefined) ?? table.heroMinimum, table.unit);
  const title = resolvedMTitlePx / textScale / toLayoutPx(1, table.unit);
  const preferred = Math.max(table.heroMinimum, Math.round(1.5 * title));
  return { preferred: scaleTextAtFloor(toLayoutPx(preferred, table.unit), textScale, minimum), minimum: scaleTextAtFloor(minimum, textScale, minimum) };
}

/**
 * The headlines of a multi-panel waffle are small
 * panel numbers, not one hero figure. On the report target they take 22 px
 * on a canvas 720 px and wider and 18 px below it (stepping to 18 px when 22
 * does not fit). A single hero number keeps kpiHeroSizesPx, and so does every
 * target without panel sizes.
 */
export function panelHeroSizesPx(target: RenderTarget, resolvedMTitlePx: number, canvasWidthPx: number, textScale = 1): { preferred: number; minimum: number } {
  const table = TARGET_TYPE_TABLES[target];
  if (!table.panelHero) return kpiHeroSizesPx(target, resolvedMTitlePx, textScale);
  const px = (size: number) => scaleTextAtFloor(toLayoutPx(size, table.unit), textScale, toLayoutPx(table.panelHero!.narrow, table.unit));
  return { preferred: px(canvasWidthPx >= 720 ? table.panelHero.wide : table.panelHero.narrow), minimum: px(table.panelHero.narrow) };
}

export function naturalOutputSize(target: RenderTarget, sizePx: Size): PresentationInfo['naturalSize'] {
  return target === 'slide' || target === 'print'
    ? { width: sizePx.width * 72 / 96, height: sizePx.height * 72 / 96, unit: 'pt' }
    : { ...sizePx, unit: 'px' };
}

/** Internal constraints survive option spreads without adding a public JSON key. */
export const TARGET_SIZE = Symbol('targetSize');
export type TargetSizeOptions = { [TARGET_SIZE]?: ResolvedTargetSize };
